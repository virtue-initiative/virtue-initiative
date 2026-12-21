import { api, errorCode, setUnauthorizedHandler, type KeySuite, type User } from './api';
import { cacheClient } from '../cache/client';
import {
  decryptBatch,
  derivePasswordMaterial,
  encryptData,
  generateRandomKeyBytes,
  generateUserKeyPair,
  importUserPrivateKey,
  privateKeyMatchesPublicKey,
} from './crypto';
import { createPasskey, forgetPasskey, PasskeyWithoutPrf, usePasskey } from '../passkey';
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';

const WRAPPING_KEY_STORAGE = 'virtue_wrapping_key';
// WEB-004: after a passkey sign-in, which passkey's copy of the private keys the saved key opens.
const PASSKEY_STORAGE = 'virtue_passkey_credential';

function savePasskeyCredential(credentialId: string | null): void {
  if (credentialId) localStorage.setItem(PASSKEY_STORAGE, credentialId);
  else localStorage.removeItem(PASSKEY_STORAGE);
}

function loadPasskeyCredential(): string | null {
  return localStorage.getItem(PASSKEY_STORAGE);
}

async function saveWrappingKey(wk: CryptoKey): Promise<void> {
  const raw = await crypto.subtle.exportKey('raw', wk);
  localStorage.setItem(WRAPPING_KEY_STORAGE, btoa(String.fromCharCode(...new Uint8Array(raw))));
}

async function loadWrappingKey(): Promise<CryptoKey | null> {
  const stored = localStorage.getItem(WRAPPING_KEY_STORAGE);
  if (!stored) return null;
  try {
    const raw = Uint8Array.from(atob(stored), (c) => c.charCodeAt(0));
    return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM', length: 256 }, true, [
      'encrypt',
      'decrypt',
    ]);
  } catch {
    return null;
  }
}

/**
 * WEB-030, WEB-078: whether the API refused a new passkey for certain, so no account holds it. A
 * lost answer or a 5xx may come after the passkey was stored, and `passkey_exists` says one is.
 */
function passkeyWasRefused(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status ?? 0;
  return status >= 400 && status < 500 && errorCode(err) !== 'passkey_exists';
}

const CACHE_OWNER_STORAGE = 'virtue_cache_owner';

/**
 * WEB-013: the log cache is keyed by batch id alone, so what one account left in it must not
 * outlive that account. A session that ended without a logout never emptied it, so the next
 * account to sign in empties it unless it is the one that filled it.
 */
async function claimCache(userId: string): Promise<void> {
  if (localStorage.getItem(CACHE_OWNER_STORAGE) === userId) return;
  // Record the owner only once the old data is gone, so a failed wipe is tried again.
  try {
    await cacheClient?.clearCache();
  } catch {
    return;
  }
  localStorage.setItem(CACHE_OWNER_STORAGE, userId);
}

function clearWrappingKey(): void {
  localStorage.removeItem(WRAPPING_KEY_STORAGE);
  localStorage.removeItem(PASSKEY_STORAGE);
}

/** A new key pair of `suite`, the private key encrypted under `wrappingKey` (API-002). */
async function newEncryptedKeyPair(wrappingKey: CryptoKey, suite: KeySuite) {
  const keyPair = await generateUserKeyPair(suite);
  return {
    publicKey: keyPair.publicKey.toBase64(),
    encryptedPrivateKey: (await encryptData(wrappingKey, keyPair.privateKey)).toBase64(),
    privateKey: keyPair.privateKeyHandle,
  };
}

/** The key fields of a new X-Wing pair, as signup, reset and login send them. */
async function newXWingKeys(wrappingKey: CryptoKey) {
  const pair = await newEncryptedKeyPair(wrappingKey, 'xwing');
  return {
    fields: {
      xwing_pub_key: pair.publicKey,
      encrypted_xwing_priv_key: pair.encryptedPrivateKey,
    },
    privateKey: pair.privateKey,
  };
}

/** Both new key pairs an account is created or reset with (API-010, API-014). */
export async function newAccountKeys(wrappingKey: CryptoKey) {
  const x25519 = await newEncryptedKeyPair(wrappingKey, 'x25519');
  const xwing = await newXWingKeys(wrappingKey);
  return {
    fields: {
      pub_key: x25519.publicKey,
      encrypted_priv_key: x25519.encryptedPrivateKey,
      ...xwing.fields,
    },
    privateKey: x25519.privateKey,
    xwingPrivateKey: xwing.privateKey,
  };
}

/** Proof of an account's current password, for a change that needs it (API-020). */
export async function currentPasswordAuth(email: string, password: string): Promise<string> {
  const material = await api.getLoginMaterial(email);
  const { passwordAuth } = await derivePasswordMaterial(
    password,
    Uint8Array.fromBase64(material.password_salt),
    material.params,
  );
  return passwordAuth.toBase64();
}

/** The password material and key pairs a new account, or a password reset, is created with. */
export async function newAccountMaterial(password: string) {
  const params = await api.getCurrentHashParams();
  const passwordSalt = generateRandomKeyBytes(params.salt_length);
  const { passwordAuth, wrappingKey } = await derivePasswordMaterial(
    password,
    passwordSalt,
    params,
  );
  const keys = await newAccountKeys(wrappingKey);
  return {
    wrappingKey,
    keys,
    fields: {
      password_auth: passwordAuth.toBase64(),
      password_salt: passwordSalt.toBase64(),
      ...keys.fields,
    },
  };
}

/** Whose account a signup makes: an address, or a link emailed by an earlier version (API-010). */
export type SignupProof =
  | { email: string; turnstile_token?: string; partner_invite_token?: string }
  | { verification_token: string };

type PrivateKeys = { privateKey: CryptoKey | null; xwingPrivateKey: CryptoKey | null };

/** The account's private keys, as stored for the password or for one passkey (API-002). */
type KeyCopy = { encrypted_priv_key?: string; encrypted_xwing_priv_key?: string };

/** WEB-004: the copy the saved key opens: a passkey's, after a passkey sign-in, else the password's. */
function keyCopyFor(user: User, passkeyCredentialId: string | null): KeyCopy {
  if (!passkeyCredentialId) return user;
  return user.passkeys.find((p) => p.credential_id === passkeyCredentialId) ?? {};
}

export class Session {
  userId: string;
  wrappingKey: CryptoKey;
  /** The passkey this browser signed in with, whose copy of the keys `wrappingKey` opens. */
  passkeyCredentialId: string | null = null;
  /** The X25519 private key. */
  privateKey: CryptoKey | null;
  xwingPrivateKey: CryptoKey | null;
  /** The user as fetched while opening the session; see takeInitialUser. */
  private initialUser: User | null;
  private invalidated = false;
  private onInvalidate: (() => void) | null = null;

  private constructor(
    userId: string,
    wrappingKey: CryptoKey,
    keys: PrivateKeys,
    initialUser: User | null = null,
  ) {
    this.userId = userId;
    this.wrappingKey = wrappingKey;
    this.privateKey = keys.privateKey;
    this.xwingPrivateKey = keys.xwingPrivateKey;
    this.initialUser = initialUser;
  }

  /**
   * The user fetched while opening this session, handed out once so the first APIClient
   * needn't fetch it again. Any later client gets null and fetches its own, so none is
   * seeded with a copy older than the moment the session opened.
   */
  takeInitialUser(): User | null {
    const user = this.initialUser;
    this.initialUser = null;
    return user;
  }

  static async fromLogin(email: string, password: string): Promise<Session> {
    const material = await api.getLoginMaterial(email);
    const { passwordAuth, wrappingKey } = await derivePasswordMaterial(
      password,
      Uint8Array.fromBase64(material.password_salt),
      material.params,
    );
    // API-016: the server keeps this pair only if the account has no X-Wing key yet.
    const xwing = await newXWingKeys(wrappingKey);
    await api.login({
      email,
      password_auth: passwordAuth.toBase64(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...xwing.fields,
    });
    await saveWrappingKey(wrappingKey);
    savePasskeyCredential(null);
    const user = await api.getUser();
    const keys = await decryptStoredPrivateKeys(user, wrappingKey);
    await claimCache(user.id);
    const session = new Session(user.id, wrappingKey, keys, user);
    session.installUnauthorizedHandler();
    return session;
  }

  static async fromSignup(
    proof: SignupProof,
    password: string,
    profile: { name?: string; newsletter_opt_in?: true; timezone: string },
  ): Promise<Session> {
    const { wrappingKey, keys, fields } = await newAccountMaterial(password);
    const res = await api.signup({ ...proof, ...fields, ...profile });
    await saveWrappingKey(wrappingKey);
    savePasskeyCredential(null);
    await claimCache(res.user.id);
    const session = new Session(res.user.id, wrappingKey, keys);
    session.installUnauthorizedHandler();
    return session;
  }

  /**
   * WEB-029, API-016: signs in with a passkey, with no email. Throws PasskeyWithoutPrf, before
   * signing in, when the passkey can't unlock the account's keys.
   */
  static async fromPasskeyLogin(): Promise<Session> {
    const options = await api.passkeyChallenge<PublicKeyCredentialRequestOptionsJSON>({
      purpose: 'login',
    });
    const used = await usePasskey(options);
    if (!used.wrappingKey) throw new PasskeyWithoutPrf(used.credentialId);
    await api.login({
      passkey: { credential: used.credential },
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    await saveWrappingKey(used.wrappingKey);
    savePasskeyCredential(used.credentialId);
    const user = await api.getUser();
    const keys = await decryptStoredPrivateKeys(user, used.wrappingKey, used.credentialId);
    await claimCache(user.id);
    const session = new Session(user.id, used.wrappingKey, keys, user);
    session.passkeyCredentialId = used.credentialId;
    session.installUnauthorizedHandler();
    return session;
  }

  /**
   * WEB-030, API-010: makes an account with a new passkey and no password. If the server
   * refuses it, tells the browser to forget the passkey it just made.
   */
  static async fromPasskeySignup(
    proof: SignupProof,
    email: string,
    profile: { name?: string; newsletter_opt_in?: true; timezone: string },
  ): Promise<Session> {
    const options = await api.passkeyChallenge<PublicKeyCredentialCreationOptionsJSON>({
      purpose: 'signup',
      email,
      ...(profile.name ? { name: profile.name } : {}),
    });
    const created = await createPasskey(options).catch(async (err: unknown) => {
      if (err instanceof PasskeyWithoutPrf) await forgetPasskey(options.rp.id!, err.credentialId);
      throw err;
    });
    const keys = await newAccountKeys(created.wrappingKey);
    let res;
    try {
      res = await api.signup({
        ...proof,
        pub_key: keys.fields.pub_key,
        xwing_pub_key: keys.fields.xwing_pub_key,
        passkey: {
          credential: created.credential,
          encrypted_priv_key: keys.fields.encrypted_priv_key,
          encrypted_xwing_priv_key: keys.fields.encrypted_xwing_priv_key,
        },
        ...profile,
      });
    } catch (err) {
      if (passkeyWasRefused(err)) await forgetPasskey(created.rpId, created.credentialId);
      throw err;
    }
    await saveWrappingKey(created.wrappingKey);
    savePasskeyCredential(created.credentialId);
    await claimCache(res.user.id);
    const session = new Session(res.user.id, created.wrappingKey, keys);
    session.passkeyCredentialId = created.credentialId;
    session.installUnauthorizedHandler();
    return session;
  }

  static async restore(): Promise<Session | null> {
    const wrappingKey = await loadWrappingKey().catch(() => null);
    if (!wrappingKey) return null;
    let user: User;
    try {
      user = await api.getUser();
    } catch {
      return null;
    }
    const passkeyCredentialId = loadPasskeyCredential();
    // WEB-004: the passkey this browser used is gone (removed, or a reset deleted it), and with it
    // the only copy of the keys its wrapping key opens.
    if (
      passkeyCredentialId &&
      !user.passkeys.some((p) => p.credential_id === passkeyCredentialId)
    ) {
      clearWrappingKey();
      return null;
    }
    const keys = await decryptStoredPrivateKeys(user, wrappingKey, passkeyCredentialId);
    await claimCache(user.id);
    const session = new Session(user.id, wrappingKey, keys, user);
    session.passkeyCredentialId = passkeyCredentialId;
    session.installUnauthorizedHandler();
    return session;
  }

  onTokenRefreshFailed(cb: () => void) {
    this.onInvalidate = cb;
  }

  isInvalidated(): boolean {
    return this.invalidated;
  }

  /** WEB-007: retries a failed logout, and throws if the server session is still valid. */
  async logout(): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await api.logout();
        break;
      } catch (err) {
        if (attempt === 3) throw err;
      }
    }
    await this.invalidate();
  }

  /**
   * API-050: changes the password but keeps the key pairs, re-encrypting the existing
   * private keys under the new password so batches already sealed to them stay readable.
   */
  async changePassword(email: string, currentPassword: string, newPassword: string) {
    const [material, user] = await Promise.all([api.getLoginMaterial(email), api.getUser()]);
    if (!user.encrypted_priv_key || !user.pub_key) {
      throw new Error('Your account has no encryption key to keep. Reset your password instead.');
    }

    const current = await derivePasswordMaterial(
      currentPassword,
      Uint8Array.fromBase64(material.password_salt),
      material.params,
    );
    let rawPrivateKey: Uint8Array<ArrayBuffer>;
    try {
      rawPrivateKey = await decryptBatch(
        current.wrappingKey,
        Uint8Array.fromBase64(user.encrypted_priv_key),
      );
    } catch {
      throw new Error('Current password is incorrect.');
    }
    const privateKey = await checkedPrivateKey(rawPrivateKey, user.pub_key, 'x25519');
    let xwing: { raw: Uint8Array<ArrayBuffer>; key: CryptoKey } | null = null;
    if (user.xwing_pub_key && user.encrypted_xwing_priv_key) {
      // The password is proven above, so a failure here means the stored key is wrong.
      const raw = await decryptBatch(
        current.wrappingKey,
        Uint8Array.fromBase64(user.encrypted_xwing_priv_key),
      ).catch(() => {
        throw new Error(KEY_MISMATCH);
      });
      xwing = { raw, key: await checkedPrivateKey(raw, user.xwing_pub_key, 'xwing') };
    }

    const passwordSalt = generateRandomKeyBytes(material.params.salt_length);
    const next = await derivePasswordMaterial(newPassword, passwordSalt, material.params);
    const rewrap = async (raw: Uint8Array) => (await encryptData(next.wrappingKey, raw)).toBase64();

    await api.changePassword({
      current_password_auth: current.passwordAuth.toBase64(),
      password_auth: next.passwordAuth.toBase64(),
      password_salt: passwordSalt.toBase64(),
      encrypted_priv_key: await rewrap(rawPrivateKey),
      ...(xwing ? { encrypted_xwing_priv_key: await rewrap(xwing.raw) } : {}),
    });

    await saveWrappingKey(next.wrappingKey);
    savePasskeyCredential(null);
    this.wrappingKey = next.wrappingKey;
    this.passkeyCredentialId = null;
    this.privateKey = privateKey;
    this.xwingPrivateKey = xwing?.key ?? null;
  }

  /**
   * The raw private keys, opened from the copy this session's key opens (WEB-004), each checked
   * against its public key on the account.
   */
  private async rawPrivateKeys(user: User) {
    const copy = keyCopyFor(user, this.passkeyCredentialId);
    if (!copy.encrypted_priv_key || !user.pub_key) {
      throw new Error('Your encryption key could not be opened in this browser. Log in again.');
    }
    const open = async (encrypted: string, publicKey: string, suite: KeySuite) => {
      const raw = await decryptBatch(this.wrappingKey, Uint8Array.fromBase64(encrypted)).catch(
        () => {
          throw new Error(KEY_MISMATCH);
        },
      );
      await checkedPrivateKey(raw, publicKey, suite);
      return raw;
    };
    return {
      x25519: await open(copy.encrypted_priv_key, user.pub_key, 'x25519'),
      xwing:
        user.xwing_pub_key && copy.encrypted_xwing_priv_key
          ? await open(copy.encrypted_xwing_priv_key, user.xwing_pub_key, 'xwing')
          : null,
    };
  }

  /** API-020, API-050, API-085: one of the account's passkeys, answering a new `reauth` challenge. */
  static async passkeyCheck() {
    const options = await api.passkeyChallenge<PublicKeyCredentialRequestOptionsJSON>({
      purpose: 'reauth',
    });
    const used = await usePasskey(options);
    return { passkey_check: { credential: used.credential } };
  }

  /**
   * WEB-078, API-085: adds a passkey, after the current password or, for an account with none,
   * one of its passkeys. Its copy of the private keys is the ones this session holds.
   */
  async addPasskey(proof: { email: string; currentPassword: string } | { passkey: true }) {
    const user = await api.getUser();
    const raw = await this.rawPrivateKeys(user);
    let presence:
      { current_password_auth: string } | Awaited<ReturnType<typeof Session.passkeyCheck>>;
    if ('passkey' in proof) {
      presence = await Session.passkeyCheck();
    } else {
      const material = await api.getLoginMaterial(proof.email);
      const current = await derivePasswordMaterial(
        proof.currentPassword,
        Uint8Array.fromBase64(material.password_salt!),
        material.params,
      );
      presence = { current_password_auth: current.passwordAuth.toBase64() };
    }

    const options = await api.passkeyChallenge<PublicKeyCredentialCreationOptionsJSON>({
      purpose: 'add',
    });
    const created = await createPasskey(options).catch(async (err: unknown) => {
      if (err instanceof PasskeyWithoutPrf) await forgetPasskey(options.rp.id!, err.credentialId);
      throw err;
    });
    const seal = async (bytes: Uint8Array) =>
      (await encryptData(created.wrappingKey, bytes)).toBase64();
    try {
      return await api.addPasskey({
        credential: created.credential,
        encrypted_priv_key: await seal(raw.x25519),
        ...(raw.xwing ? { encrypted_xwing_priv_key: await seal(raw.xwing) } : {}),
        ...presence,
      });
    } catch (err) {
      if (passkeyWasRefused(err)) {
        await forgetPasskey(created.rpId, created.credentialId);
        throw err;
      }
      const current = await api.getUser().catch(() => null);
      const added = current?.passkeys.find((p) => p.credential_id === created.credentialId);
      if (added) return added;
      throw err;
    }
  }

  /**
   * WEB-061, API-050: gives an account with no password one, after one of its passkeys. The
   * private keys are re-encrypted under the new password; the passkeys keep their copies.
   */
  async addPassword(newPassword: string) {
    const user = await api.getUser();
    const raw = await this.rawPrivateKeys(user);
    const check = await Session.passkeyCheck();
    const params = await api.getCurrentHashParams();
    const passwordSalt = generateRandomKeyBytes(params.salt_length);
    const next = await derivePasswordMaterial(newPassword, passwordSalt, params);
    const seal = async (bytes: Uint8Array) =>
      (await encryptData(next.wrappingKey, bytes)).toBase64();
    await api.changePassword({
      ...check,
      password_auth: next.passwordAuth.toBase64(),
      password_salt: passwordSalt.toBase64(),
      encrypted_priv_key: await seal(raw.x25519),
      ...(raw.xwing ? { encrypted_xwing_priv_key: await seal(raw.xwing) } : {}),
    });
  }

  private async invalidate(): Promise<void> {
    this.invalidated = true;
    setUnauthorizedHandler(null);
    await cacheClient?.clearCache().catch(() => {});
    clearWrappingKey();
    this.onInvalidate?.();
  }

  private installUnauthorizedHandler() {
    setUnauthorizedHandler(() => {
      void this.invalidate();
    });
  }
}

const KEY_MISMATCH =
  "Your encryption key doesn't match your account. Your password was not changed.";

async function checkedPrivateKey(
  raw: Uint8Array<ArrayBuffer>,
  publicKey: string,
  suite: KeySuite,
): Promise<CryptoKey> {
  const privateKey = await importUserPrivateKey(raw, suite);
  if (!(await privateKeyMatchesPublicKey(privateKey, Uint8Array.fromBase64(publicKey)))) {
    throw new Error(KEY_MISMATCH);
  }
  return privateKey;
}

async function decryptStoredPrivateKeys(
  user: User,
  wrappingKey: CryptoKey,
  passkeyCredentialId: string | null = null,
): Promise<PrivateKeys> {
  const copy = keyCopyFor(user, passkeyCredentialId);
  const open = async (encrypted: string | undefined, suite: KeySuite) => {
    if (!encrypted) return null;
    try {
      const raw = await decryptBatch(wrappingKey, Uint8Array.fromBase64(encrypted));
      return await importUserPrivateKey(raw, suite);
    } catch (err) {
      console.error(`Failed to restore the ${suite} private key`, err);
      return null;
    }
  };
  return {
    privateKey: await open(copy.encrypted_priv_key, 'x25519'),
    xwingPrivateKey: await open(copy.encrypted_xwing_priv_key, 'xwing'),
  };
}
