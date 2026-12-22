import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/browser';
import type {
  AuthenticationCredential,
  RegistrationCredential,
} from '@virtueinitiative/shared-web/types';
import { derivePasskeyWrappingKey, passkeyPrfInput } from './api/crypto';

// WebAuthn in the browser, for signing in with a passkey and unlocking the private keys with its
// PRF output (API-083). Nothing here sends the PRF output anywhere.

/** The user closed the browser's passkey prompt, or it timed out. */
export class PasskeyCancelled extends Error {
  constructor() {
    super('The passkey prompt was closed.');
  }
}

/** The passkey gave no PRF output, so it can't unlock the account (API-083). */
export class PasskeyWithoutPrf extends Error {
  constructor(readonly credentialId: string) {
    super('This passkey cannot unlock your account.');
  }
}

/** The browser already has this passkey on the account (`excludeCredentials`). */
export class PasskeyAlreadyAdded extends Error {
  constructor() {
    super('This passkey is already on your account.');
  }
}

/**
 * WEB-029, WEB-030, WEB-078: `no` when the browser has no WebAuthn or says it lacks PRF, `yes`
 * when it says it has PRF, and `maybe` when it doesn't say, which counts as supported.
 */
export async function passkeySupport(): Promise<'yes' | 'no' | 'maybe'> {
  if (!browserSupportsWebAuthn()) return 'no';
  try {
    const getCapabilities = (
      PublicKeyCredential as unknown as {
        getClientCapabilities?: () => Promise<Record<string, boolean | undefined>>;
      }
    ).getClientCapabilities;
    const capabilities = await getCapabilities?.call(PublicKeyCredential);
    const prf = capabilities?.['extension:prf'];
    if (prf === false) return 'no';
    if (prf === true) return 'yes';
  } catch {
    // An error says nothing about PRF either way.
  }
  return 'maybe';
}

function isCancel(err: unknown) {
  const names = [err, (err as { cause?: unknown } | null)?.cause].map(
    (e) => (e as { name?: string } | null)?.name,
  );
  return names.includes('NotAllowedError') || names.includes('AbortError');
}

function isExcluded(err: unknown) {
  return (
    (err as { code?: string } | null)?.code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED' ||
    (err as { cause?: { name?: string } } | null)?.cause?.name === 'InvalidStateError'
  );
}

type ExtensionResults = { prf?: { enabled?: boolean; results?: { first?: BufferSource } } };

function prfOutput(results: unknown): BufferSource | undefined {
  return (results as ExtensionResults | undefined)?.prf?.results?.first;
}

/** API-083: the response without its PRF output, which must not leave the browser. */
function withoutPrf<T extends { clientExtensionResults: object }>(credential: T): T {
  const { prf: _prf, ...rest } = credential.clientExtensionResults as ExtensionResults &
    Record<string, unknown>;
  void _prf;
  return { ...credential, clientExtensionResults: rest };
}

function base64UrlToBytes(value: string) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

async function prfExtension() {
  return { prf: { eval: { first: await passkeyPrfInput() } } };
}

/**
 * Makes a new passkey from creation options (API-084) and returns it with its wrapping key. When
 * the authenticator gives no PRF output at creation, as some do only on use, it asks for the new
 * passkey once more to get it. Throws PasskeyWithoutPrf when there is none.
 */
export async function createPasskey(optionsJSON: PublicKeyCredentialCreationOptionsJSON) {
  const extensions = await prfExtension();
  let credential: RegistrationResponseJSON;
  try {
    credential = await startRegistration({
      optionsJSON,
      overrideCreateOptions: (options) => ({
        ...options,
        publicKey: {
          ...options.publicKey!,
          extensions: { ...options.publicKey!.extensions, ...extensions },
        },
      }),
    });
  } catch (err) {
    if (isExcluded(err)) throw new PasskeyAlreadyAdded();
    if (isCancel(err)) throw new PasskeyCancelled();
    throw err;
  }

  let output = prfOutput(credential.clientExtensionResults);
  const enabled = (credential.clientExtensionResults as ExtensionResults).prf?.enabled;
  if (!output && enabled !== false) {
    try {
      const assertion = (await navigator.credentials.get({
        publicKey: {
          // Only for the PRF output: the server never sees this answer.
          challenge: crypto.getRandomValues(new Uint8Array(32)),
          rpId: optionsJSON.rp.id,
          allowCredentials: [{ type: 'public-key', id: base64UrlToBytes(credential.rawId) }],
          userVerification: 'required',
          extensions,
        },
      })) as PublicKeyCredential | null;
      output = prfOutput(assertion?.getClientExtensionResults());
    } catch (err) {
      if (!isCancel(err)) throw err;
    }
  }
  if (!output) throw new PasskeyWithoutPrf(credential.id);

  return {
    credential: withoutPrf(credential) as unknown as RegistrationCredential,
    credentialId: credential.id,
    rpId: optionsJSON.rp.id,
    wrappingKey: await derivePasskeyWrappingKey(output),
  };
}

/**
 * Uses a passkey with request options (API-084). `wrappingKey` is null when the passkey gave no
 * PRF output.
 */
export async function usePasskey(optionsJSON: PublicKeyCredentialRequestOptionsJSON) {
  const extensions = await prfExtension();
  let credential: AuthenticationResponseJSON;
  try {
    credential = await startAuthentication({
      optionsJSON,
      overrideGetOptions: (options) => ({
        ...options,
        publicKey: {
          ...options.publicKey!,
          extensions: { ...options.publicKey!.extensions, ...extensions },
        },
      }),
    });
  } catch (err) {
    if (isCancel(err)) throw new PasskeyCancelled();
    throw err;
  }
  const output = prfOutput(credential.clientExtensionResults);
  return {
    credential: withoutPrf(credential) as unknown as AuthenticationCredential,
    credentialId: credential.id,
    wrappingKey: output ? await derivePasskeyWrappingKey(output) : null,
  };
}

/**
 * WEB-030, WEB-078: tells the browser a passkey it just made belongs to no account, where it
 * supports that, so it doesn't stay in the user's password manager.
 */
export async function forgetPasskey(rpId: string, credentialId: string) {
  const signal = (
    PublicKeyCredential as unknown as {
      signalUnknownCredential?: (options: { rpId: string; credentialId: string }) => Promise<void>;
    }
  ).signalUnknownCredential;
  try {
    await signal?.call(PublicKeyCredential, { rpId, credentialId });
  } catch {
    // Best effort: the passkey just stays unused.
  }
}
