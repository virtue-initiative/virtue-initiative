import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { v4 as uuidv4 } from 'uuid';
import type {
  AuthenticationCredential,
  PasskeyPurpose,
  RegistrationCredential,
} from '../../../shared-web/types';
import {
  consumePasskeyChallenge,
  createPasskeyChallenge,
  findPasskeyByCredentialId,
  listPasskeys,
  recordPasskeyUse,
  uuidToBytes,
  type PasskeyRow,
  type PresenceProof,
} from './db';
import { decodeBase64, encodeBase64 } from './encoding';
import { verifyPasswordAuth } from './password';
import { hashOpaqueToken } from './tokens';
import type { Env } from '../types/bindings';

// API-084: how long a challenge works.
export const PASSKEY_CHALLENGE_TTL_MS = 5 * 60 * 1000;

/** API-083: the relying party is the web app, by its exact host. */
function relyingParty(env: Pick<Env, 'APP_URL' | 'APP_NAME'>) {
  const url = new URL(env.APP_URL);
  return { id: url.hostname, origin: url.origin, name: env.APP_NAME };
}

function base64UrlFromBytes(bytes: Uint8Array) {
  return Buffer.from(bytes).toString('base64url');
}

function parseTransports(transports: string | null): string[] | undefined {
  if (!transports) return undefined;
  try {
    const parsed = JSON.parse(transports) as unknown;
    return Array.isArray(parsed) ? parsed.filter((t) => typeof t === 'string') : undefined;
  } catch {
    return undefined;
  }
}

function descriptor(passkey: PasskeyRow) {
  return { id: passkey.credential_id, transports: parseTransports(passkey.transports) };
}

/**
 * Stores a new challenge and returns its bytes. The client data carries it as base64url, which
 * is what the stored hash is of. (Given a string, the library would encode it a second time.)
 */
async function storeChallenge(
  env: Env,
  purpose: PasskeyPurpose,
  userId: string | null,
): Promise<Uint8Array<ArrayBuffer>> {
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  await createPasskeyChallenge(env.DB, {
    challenge_hash: hashOpaqueToken(base64UrlFromBytes(challenge)),
    purpose,
    user_id: userId,
    expires_at: Date.now() + PASSKEY_CHALLENGE_TTL_MS,
  });
  return challenge;
}

/** API-084: options for a new passkey, for an account that exists (`add`) or is about to (`signup`). */
export async function registrationOptions(
  env: Env,
  input:
    | { purpose: 'signup'; email: string; name?: string }
    | { purpose: 'add'; userId: string; email: string; name?: string | null },
) {
  const userId = input.purpose === 'signup' ? uuidv4() : input.userId;
  const existing = input.purpose === 'add' ? await listPasskeys(env.DB, input.userId) : [];
  const challenge = await storeChallenge(env, input.purpose, userId);
  const rp = relyingParty(env);
  return generateRegistrationOptions({
    rpName: rp.name,
    rpID: rp.id,
    userID: new Uint8Array(uuidToBytes(userId)),
    userName: input.email,
    userDisplayName: input.name || input.email,
    challenge,
    attestationType: 'none',
    excludeCredentials: existing.map(descriptor),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
}

/** API-084: options to use a passkey, any of this site's (`login`) or one of the account's (`reauth`). */
export async function authenticationOptions(
  env: Env,
  input: { purpose: 'login' } | { purpose: 'reauth'; userId: string },
) {
  let allowCredentials: ReturnType<typeof descriptor>[] | undefined;
  if (input.purpose === 'reauth') {
    allowCredentials = (await listPasskeys(env.DB, input.userId)).map(descriptor);
    if (allowCredentials.length === 0) return null;
  }
  const challenge = await storeChallenge(
    env,
    input.purpose,
    input.purpose === 'reauth' ? input.userId : null,
  );
  return generateAuthenticationOptions({
    rpID: relyingParty(env).id,
    allowCredentials,
    challenge,
    userVerification: 'required',
  });
}

/**
 * API-083: a challenge read from the response and consumed, so that it works once. The library
 * calls `check` with the challenge it found in the client data.
 */
function challengeConsumer(env: Env, purpose: PasskeyPurpose) {
  let found: { userId: string | null } | null = null;
  const check = async (challenge: string) => {
    const row = await consumePasskeyChallenge(
      env.DB,
      hashOpaqueToken(challenge),
      purpose,
      Date.now(),
    );
    found = row ? { userId: row.user_id } : null;
    return found !== null;
  };
  return { check, found: () => found };
}

export type VerifiedRegistration = {
  /** The account the challenge was for: the reserved ID for `signup`, the account for `add`. */
  userId: string;
  credentialId: string;
  publicKey: Uint8Array;
  counter: number;
  transports: string[] | undefined;
  backedUp: boolean;
  aaguid: string;
};

/** API-083: checks a new passkey against a challenge for `purpose`. Null if it fails. */
/** API-083: PRF output must never reach the server, so a credential carrying it is refused. */
function carriesPrfOutput(credential: { clientExtensionResults?: unknown }) {
  const results = credential.clientExtensionResults as { prf?: { results?: unknown } } | undefined;
  return results?.prf?.results !== undefined;
}

export async function verifyRegistration(
  env: Env,
  credential: RegistrationCredential,
  purpose: 'signup' | 'add',
): Promise<VerifiedRegistration | null> {
  if (carriesPrfOutput(credential)) return null;
  const rp = relyingParty(env);
  const challenge = challengeConsumer(env, purpose);
  try {
    const result = await verifyRegistrationResponse({
      response: credential as unknown as RegistrationResponseJSON,
      expectedChallenge: challenge.check,
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      requireUserVerification: true,
    });
    const found = challenge.found();
    if (!result.verified || !found?.userId) return null;
    const info = result.registrationInfo;
    return {
      userId: found.userId,
      credentialId: info.credential.id,
      publicKey: info.credential.publicKey,
      counter: info.credential.counter,
      transports: info.credential.transports,
      backedUp: info.credentialBackedUp,
      aaguid: info.aaguid,
    };
  } catch (err) {
    console.warn('[passkey] registration failed verification', err);
    return null;
  }
}

/**
 * API-083: checks a passkey's signature against a challenge for `purpose`, and stores its new
 * counter. For `reauth` the passkey must be `userId`'s. Returns the passkey, or null if any
 * check fails.
 */
export async function verifyAuthentication(
  env: Env,
  credential: AuthenticationCredential,
  purpose: 'login' | 'reauth',
  userId?: string,
): Promise<PasskeyRow | null> {
  if (carriesPrfOutput(credential)) return null;
  const passkey = await findPasskeyByCredentialId(env.DB, credential.id);
  if (!passkey) return null;
  if (purpose === 'reauth' && passkey.user_id !== userId) return null;

  const userHandle = credential.response.userHandle;
  if (
    userHandle &&
    userHandle !== base64UrlFromBytes(new Uint8Array(uuidToBytes(passkey.user_id)))
  ) {
    return null;
  }

  const rp = relyingParty(env);
  const challenge = challengeConsumer(env, purpose);
  try {
    const result = await verifyAuthenticationResponse({
      response: credential as unknown as AuthenticationResponseJSON,
      expectedChallenge: challenge.check,
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      credential: {
        id: passkey.credential_id,
        publicKey: new Uint8Array(passkey.public_key),
        counter: passkey.counter,
        transports: parseTransports(passkey.transports),
      },
      requireUserVerification: true,
    });
    const found = challenge.found();
    if (!result.verified || !found) return null;
    // The challenge must have been issued for this account, where it was issued for one.
    if (found.userId && found.userId !== passkey.user_id) return null;
    const now = Date.now();
    const recorded = await recordPasskeyUse(env.DB, {
      id: passkey.id,
      previous_counter: passkey.counter,
      counter: result.authenticationInfo.newCounter,
      backed_up: result.authenticationInfo.credentialBackedUp,
      now,
    });
    if (!recorded) return null;
    return {
      ...passkey,
      counter: result.authenticationInfo.newCounter,
      backed_up: result.authenticationInfo.credentialBackedUp ? 1 : 0,
      last_used_at: now,
    };
  } catch (err) {
    console.warn('[passkey] authentication failed verification', err);
    return null;
  }
}

// API-085: names for the passkey providers most people use, by AAGUID. Anything else is
// "Passkey" until the user renames it.
const PROVIDER_NAMES: Record<string, string> = {
  'ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4': 'Google Password Manager',
  'fbfc3007-154e-4ecc-8c0b-6e020557d7bd': 'iCloud Keychain',
  'dd4ec289-e01d-41c9-bb89-70fa845d4bf2': 'iCloud Keychain',
  '08987058-cadc-4b81-b6e1-30de50dcbe96': 'Windows Hello',
  '9ddd1817-af5a-4672-a2b9-3e3dd95000a9': 'Windows Hello',
  '6028b017-b1d4-4c02-b4b3-afcdafc96bb2': 'Windows Hello',
  'bada5566-a7aa-401f-bd96-45619a55120d': '1Password',
  'd548826e-79b4-db40-a3d8-11116f7e8349': 'Bitwarden',
  '53414d53-554e-4700-0000-000000000000': 'Samsung Pass',
  'adce0002-35bc-c60a-648b-0b25f1f05503': 'Chrome on Mac',
  'fdb141b2-5d84-443e-8a35-4698c205a502': 'KeePassXC',
  '50726f74-6f6e-5061-7373-50726f746f6e': 'Proton Pass',
};

/** API-085: the name a passkey gets when the client sends none. */
export function defaultPasskeyName(aaguid: string) {
  return PROVIDER_NAMES[aaguid.toLowerCase()] ?? 'Passkey';
}

/** API-002: a passkey as `GET /user` lists it. */
export function serializePasskey(passkey: PasskeyRow) {
  return {
    id: passkey.id,
    credential_id: passkey.credential_id,
    name: passkey.name,
    created_at: passkey.created_at,
    last_used_at: passkey.last_used_at,
    backed_up: passkey.backed_up === 1,
    encrypted_priv_key: encodeBase64(passkey.encrypted_priv_key)!,
    ...(passkey.encrypted_xwing_priv_key
      ? { encrypted_xwing_priv_key: encodeBase64(passkey.encrypted_xwing_priv_key) }
      : {}),
  };
}

/**
 * API-050, API-085: the proof that the user is present, by their password or by one of
 * their passkeys answering a `reauth` challenge. `invalid` when it carries both or neither.
 */
export async function checkUserPresence(
  env: Env,
  user: { id: string; password_hash: string },
  proof: {
    current_password_auth?: string;
    passkey_check?: { credential: AuthenticationCredential };
  },
): Promise<PresenceProof | 'failed' | 'invalid'> {
  const hasPassword = proof.current_password_auth !== undefined;
  const hasPasskey = proof.passkey_check !== undefined;
  if (hasPassword === hasPasskey) return 'invalid';
  if (proof.passkey_check) {
    const passkey = await verifyAuthentication(
      env,
      proof.passkey_check.credential,
      'reauth',
      user.id,
    );
    return passkey ? { password_hash: user.password_hash, passkey_id: passkey.id } : 'failed';
  }
  const passwordAuth = decodeBase64(proof.current_password_auth!);
  return new Uint8Array(passwordAuth).byteLength === 32 &&
    (await verifyPasswordAuth(passwordAuth, user.password_hash))
    ? { password_hash: user.password_hash }
    : 'failed';
}
