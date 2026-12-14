import { http, HttpResponse } from 'msw';
import { CURRENT_API_VERSION } from '@virtueinitiative/shared-web/api-version';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { server } from '../../mocks/server';
import { TEST_USER } from '../../mocks/fixtures';
import {
  derivePasswordMaterial,
  encryptData,
  encryptForPublicKey,
  generateRandomKeyBytes,
  generateUserKeyPair,
  unwrapBatchKey,
} from './crypto';
import type { LoginPayload } from '@virtueinitiative/shared-web/types';
import { Session } from './session';

const cache = vi.hoisted(() => ({ clearCache: vi.fn(async () => {}) }));
vi.mock('../cache/client', () => ({ cacheClient: cache }));

const BASE = `http://localhost:8787/${CURRENT_API_VERSION}`;
// Real argon2id, but cheap enough to run several derivations per test.
const PARAMS = {
  version: 'argon2id-v1',
  algorithm: 'argon2id',
  salt_length: 16,
  memory_cost_kib: 1024,
  time_cost: 1,
  parallelism: 1,
  hkdf_hash: 'sha256',
};
const EMAIL = TEST_USER.email;
const OLD_PASSWORD = 'old-password-123';
const NEW_PASSWORD = 'new-password-456';

type ServerState = {
  salt: string;
  passwordAuth: string;
  encryptedPrivKey: string;
  pubKey: string;
  // Absent for an account from before X-Wing.
  xwingPubKey?: string;
  encryptedXWingPrivKey?: string;
};

let state: ServerState;
let changeRequests: Array<Record<string, string>>;
let loginRequests: LoginPayload[];

async function seedAccount(password: string): Promise<ServerState> {
  const salt = generateRandomKeyBytes(PARAMS.salt_length);
  const { passwordAuth, wrappingKey } = await derivePasswordMaterial(password, salt, PARAMS);
  const keyPair = await generateUserKeyPair();
  return {
    salt: salt.toBase64(),
    passwordAuth: passwordAuth.toBase64(),
    encryptedPrivKey: (await encryptData(wrappingKey, keyPair.privateKey)).toBase64(),
    pubKey: keyPair.publicKey.toBase64(),
  };
}

// A stand-in for the API that keeps the account's key material in memory.
function installAccountHandlers() {
  server.use(
    http.get(`${BASE}/user/login-material`, () =>
      HttpResponse.json({ password_salt: state.salt, params: PARAMS }),
    ),
    http.post(`${BASE}/login`, async ({ request }) => {
      const body = (await request.json()) as LoginPayload;
      loginRequests.push(body);
      if (body.password_auth !== state.passwordAuth) {
        return HttpResponse.json({ error: 'Invalid email or password' }, { status: 401 });
      }
      // API-016: kept only for an account that has no X-Wing key.
      if (!state.xwingPubKey) {
        state = {
          ...state,
          xwingPubKey: body.xwing_pub_key,
          encryptedXWingPrivKey: body.encrypted_xwing_priv_key,
        };
      }
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${BASE}/user`, () =>
      HttpResponse.json({
        ...TEST_USER,
        pub_key: state.pubKey,
        encrypted_priv_key: state.encryptedPrivKey,
        xwing_pub_key: state.xwingPubKey,
        encrypted_xwing_priv_key: state.encryptedXWingPrivKey,
      }),
    ),
    http.post(`${BASE}/user/password`, async ({ request }) => {
      const body = (await request.json()) as Record<string, string>;
      changeRequests.push(body);
      if (body.current_password_auth !== state.passwordAuth) {
        return HttpResponse.json({ error: 'Current password is incorrect' }, { status: 403 });
      }
      state = {
        ...state,
        salt: body.password_salt!,
        passwordAuth: body.password_auth!,
        encryptedPrivKey: body.encrypted_priv_key!,
        encryptedXWingPrivKey: body.encrypted_xwing_priv_key,
      };
      return new HttpResponse(null, { status: 204 });
    }),
  );
}

beforeEach(async () => {
  localStorage.clear();
  cache.clearCache.mockClear();
  changeRequests = [];
  loginRequests = [];
  state = await seedAccount(OLD_PASSWORD);
  installAccountHandlers();
});

/** A batch key wrapped for `publicKey` (Base64), as a device would send it. */
function wrapBatchKeyFor(publicKey: string) {
  return encryptForPublicKey(Uint8Array.fromBase64(publicKey), generateRandomKeyBytes());
}

async function opens(session: Session, envelope: Uint8Array<ArrayBuffer>) {
  await expect(
    unwrapBatchKey(session.privateKey!, envelope, session.xwingPrivateKey),
  ).resolves.toBeTruthy();
}

describe('Session.fromLogin (WEB-029)', () => {
  it('sends a newly made X-Wing pair on every login (WEB-029)', async () => {
    await Session.fromLogin(EMAIL, OLD_PASSWORD);
    await Session.fromLogin(EMAIL, OLD_PASSWORD);

    const sent = loginRequests.map((body) => body.xwing_pub_key!);
    expect(sent.map((key) => Uint8Array.fromBase64(key).length)).toEqual([1216, 1216]);
    expect(sent[0]).not.toBe(sent[1]);
    for (const body of loginRequests) expect(body.encrypted_xwing_priv_key).toBeTruthy();
  });

  it('opens batch keys of both suites, with the X-Wing key the server kept, after a reload too (WEB-004, WEB-016, WEB-029)', async () => {
    await Session.fromLogin(EMAIL, OLD_PASSWORD);
    const kept = state.xwingPubKey!;
    // A later login's pair is discarded, so the session must use the stored one.
    const session = await Session.fromLogin(EMAIL, OLD_PASSWORD);
    const restored = await Session.restore();

    for (const opened of [session, restored!]) {
      await opens(opened, await wrapBatchKeyFor(kept));
      await opens(opened, await wrapBatchKeyFor(state.pubKey));
    }
  });
});

describe('Session.changePassword (WEB-061)', () => {
  it('keeps the X-Wing pair too, re-encrypted under the new password', async () => {
    const session = await Session.fromLogin(EMAIL, OLD_PASSWORD);
    const { xwingPubKey, encryptedXWingPrivKey } = state;
    const sealedBefore = await wrapBatchKeyFor(xwingPubKey!);

    await session.changePassword(EMAIL, OLD_PASSWORD, NEW_PASSWORD);

    expect(changeRequests[0]).not.toHaveProperty('xwing_pub_key');
    expect(state.encryptedXWingPrivKey).not.toBe(encryptedXWingPrivKey);
    await opens(session, sealedBefore);
    await opens(await Session.fromLogin(EMAIL, NEW_PASSWORD), sealedBefore);
  });

  it('refuses when the X-Wing private key does not match its public key, and changes nothing', async () => {
    const session = await Session.fromLogin(EMAIL, OLD_PASSWORD);
    state = { ...state, xwingPubKey: (await generateUserKeyPair('xwing')).publicKey.toBase64() };

    await expect(session.changePassword(EMAIL, OLD_PASSWORD, NEW_PASSWORD)).rejects.toThrow(
      /doesn't match/,
    );
    expect(changeRequests).toHaveLength(0);
  });

  it('keeps the key pair so batches sealed before the change still open after it', async () => {
    const session = await Session.fromLogin(EMAIL, OLD_PASSWORD);
    const originalPubKey = state.pubKey;
    const sealedBefore = await encryptForPublicKey(
      Uint8Array.fromBase64(originalPubKey),
      generateRandomKeyBytes(),
    );

    await session.changePassword(EMAIL, OLD_PASSWORD, NEW_PASSWORD);

    expect(changeRequests).toHaveLength(1);
    expect(changeRequests[0]).not.toHaveProperty('pub_key');
    expect(state.pubKey).toBe(originalPubKey);

    // Logging in fresh with the new password recovers a key that opens the old envelope.
    const relogin = await Session.fromLogin(EMAIL, NEW_PASSWORD);
    expect(relogin.privateKey).not.toBeNull();
    await expect(unwrapBatchKey(relogin.privateKey!, sealedBefore)).resolves.toBeTruthy();

    // The old password no longer works.
    await expect(Session.fromLogin(EMAIL, OLD_PASSWORD)).rejects.toThrow();
  });

  it('persists the new wrapping key so a reload restores the private key', async () => {
    const session = await Session.fromLogin(EMAIL, OLD_PASSWORD);
    await session.changePassword(EMAIL, OLD_PASSWORD, NEW_PASSWORD);

    const restored = await Session.restore();
    expect(restored?.privateKey).not.toBeNull();
  });

  it('rejects a wrong current password before contacting the server', async () => {
    const session = await Session.fromLogin(EMAIL, OLD_PASSWORD);
    const before = { ...state };

    await expect(session.changePassword(EMAIL, 'not-my-password', NEW_PASSWORD)).rejects.toThrow(
      'Current password is incorrect.',
    );

    expect(changeRequests).toHaveLength(0);
    expect(state).toEqual(before);
  });

  it('refuses to re-wrap a private key that does not match the stored public key', async () => {
    const session = await Session.fromLogin(EMAIL, OLD_PASSWORD);
    state = { ...state, pubKey: (await generateUserKeyPair()).publicKey.toBase64() };

    await expect(session.changePassword(EMAIL, OLD_PASSWORD, NEW_PASSWORD)).rejects.toThrow(
      /doesn't match/,
    );
    expect(changeRequests).toHaveLength(0);
  });
});

describe('Session.logout (WEB-007, WEB-071)', () => {
  it('retries a failed logout and signs out once the server accepts it', async () => {
    const session = await Session.fromLogin(EMAIL, OLD_PASSWORD);
    let calls = 0;
    server.use(
      http.post(`${BASE}/logout`, () => {
        calls += 1;
        return calls < 3
          ? HttpResponse.json({ error: 'Internal server error' }, { status: 500 })
          : new HttpResponse(null, { status: 204 });
      }),
    );

    await session.logout();

    expect(calls).toBe(3);
    expect(localStorage.getItem('virtue_wrapping_key')).toBeNull();
  });

  it('stays signed in and reports the support message when every attempt fails', async () => {
    const session = await Session.fromLogin(EMAIL, OLD_PASSWORD);
    let calls = 0;
    server.use(
      http.post(`${BASE}/logout`, () => {
        calls += 1;
        return HttpResponse.json({ error: 'Internal server error' }, { status: 500 });
      }),
    );

    await expect(session.logout()).rejects.toThrow(
      'Something went wrong, please try again. If this continues, contact help@virtueinitiative.org.',
    );
    expect(calls).toBe(3);
    expect(localStorage.getItem('virtue_wrapping_key')).not.toBeNull();
  });
});

describe('Session and the log cache owner (WEB-013)', () => {
  // The server's answer for GET /user as another account.
  function signInAs(id: string) {
    server.use(
      http.get(`${BASE}/user`, () =>
        HttpResponse.json({
          ...TEST_USER,
          id,
          pub_key: state.pubKey,
          encrypted_priv_key: state.encryptedPrivKey,
          xwing_pub_key: state.xwingPubKey,
          encrypted_xwing_priv_key: state.encryptedXWingPrivKey,
        }),
      ),
    );
  }

  it('empties the cache when a different account signs in after a session that ended without logout', async () => {
    signInAs('user-a');
    await Session.fromLogin(EMAIL, OLD_PASSWORD);
    cache.clearCache.mockClear();

    // The first account's session was deleted on the server, so nothing cleared the cache.
    signInAs('user-b');
    await Session.fromLogin(EMAIL, OLD_PASSWORD);

    expect(cache.clearCache).toHaveBeenCalledTimes(1);
  });

  it('keeps the cache when the same account signs in again, and when the app restarts with its session', async () => {
    signInAs('user-a');
    await Session.fromLogin(EMAIL, OLD_PASSWORD);
    cache.clearCache.mockClear();

    await Session.fromLogin(EMAIL, OLD_PASSWORD);
    await Session.restore();

    expect(cache.clearCache).not.toHaveBeenCalled();
  });

  it('empties the cache on app start when its session belongs to another account', async () => {
    signInAs('user-a');
    await Session.fromLogin(EMAIL, OLD_PASSWORD);
    cache.clearCache.mockClear();

    signInAs('user-b');
    await Session.restore();

    expect(cache.clearCache).toHaveBeenCalledTimes(1);
  });

  it('empties a cache whose account was never recorded', async () => {
    signInAs('user-a');
    await Session.fromLogin(EMAIL, OLD_PASSWORD);
    localStorage.removeItem('virtue_cache_owner');
    cache.clearCache.mockClear();

    await Session.restore();

    expect(cache.clearCache).toHaveBeenCalledTimes(1);
  });
});
