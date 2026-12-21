import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createExecutionContext,
  env,
  fetchMock,
  SELF,
  waitOnExecutionContext,
} from 'cloudflare:test';
import worker from '../src/index';
import endWebSessions from '../src/schema/migrations/0026_end_web_sessions.sql?raw';
import {
  BASE,
  acceptPartnerInvite,
  clearDB,
  createDeviceForUser,
  invitePartner,
  passwordAuthFor,
  passwordSaltFor,
  privateKeyFor,
  publicKeyFor,
  removeXWingKey,
  signupAndGetCookie,
  xwingKeysFor,
  xwingPublicKeyFor,
} from './helpers';
import {
  bearer,
  cookieOnly,
  login,
  loginCookie,
  newPasswordMaterial,
  postJson,
  requestPasswordResetToken,
  requestSignupToken,
  signupBody,
} from './auth-helpers';

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});

beforeEach(clearDB);

/**
 * Sends `request` with `meanwhile` run just before the first statement matching `sql` is
 * executed, which is how a second request lands in the middle of the first.
 */
async function sendWithRequestInBetween(
  request: Request,
  sql: RegExp,
  meanwhile: () => Promise<void>,
) {
  let pending: (() => Promise<void>) | null = meanwhile;
  const hooked = (statement: D1PreparedStatement, query: string): D1PreparedStatement =>
    new Proxy(statement, {
      get(target, name) {
        if (name === 'bind') {
          return (...args: unknown[]) => hooked(target.bind(...args), query);
        }
        if (name === 'run' && sql.test(query)) {
          return async () => {
            const run = pending;
            pending = null;
            await run?.();
            return target.run();
          };
        }
        const value = Reflect.get(target, name);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  const db = new Proxy(env.DB, {
    get(target, name) {
      if (name === 'prepare') return (query: string) => hooked(target.prepare(query), query);
      const value = Reflect.get(target, name);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const ctx = createExecutionContext();
  const res = await worker.fetch(request, { ...env, DB: db }, ctx);
  await waitOnExecutionContext(ctx);
  expect(pending).toBeNull();
  return res;
}

const jsonRequest = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

const EMAIL = 'user@example.com';
const XWING_FIELDS = ['xwing_pub_key', 'encrypted_xwing_priv_key'] as const;

const badXWingFields: Array<[string, Record<string, string | undefined>]> = [
  ['no xwing_pub_key', { xwing_pub_key: undefined }],
  ['no encrypted_xwing_priv_key', { encrypted_xwing_priv_key: undefined }],
  ['an X25519-sized xwing_pub_key', { xwing_pub_key: Buffer.alloc(32, 1).toString('base64') }],
  ['an empty encrypted_xwing_priv_key', { encrypted_xwing_priv_key: '' }],
  [
    'an xwing_pub_key with ML-KEM coefficients out of range',
    { xwing_pub_key: Buffer.alloc(1216, 0xff).toString('base64') },
  ],
];

async function getUser(cookie: string) {
  const res = await SELF.fetch(`${BASE}/user`, { headers: cookieOnly(cookie) });
  return (await res.json()) as Record<string, unknown>;
}

async function getWrappingKeys(deviceRefreshToken: string) {
  const res = await SELF.fetch(`${BASE}/d/device`, { headers: bearer(deviceRefreshToken) });
  return ((await res.json()) as { wrapping_keys: Array<Record<string, string>> }).wrapping_keys;
}

/** An account from before X-Wing, with a live web session. */
async function legacyAccount(email = EMAIL) {
  const account = await signupAndGetCookie(email);
  await removeXWingKey(account.userId);
  return account;
}

describe('User and DeviceSettings key fields (API-002)', () => {
  it('returns both key pairs of an account, with pub_key still the X25519 key (API-002)', async () => {
    const { cookie } = await signupAndGetCookie(EMAIL);
    expect(await getUser(cookie)).toMatchObject({
      pub_key: await publicKeyFor(EMAIL),
      encrypted_priv_key: privateKeyFor(EMAIL),
      ...(await xwingKeysFor(EMAIL)),
    });
  });

  it('leaves the X-Wing fields out for an account with no X-Wing key (API-002)', async () => {
    const { cookie } = await legacyAccount();
    const user = await getUser(cookie);
    for (const field of XWING_FIELDS) expect(user).not.toHaveProperty(field);
  });

  it('gives a device xwing_pub_key only for the readers who have one (API-002)', async () => {
    const owner = await signupAndGetCookie(EMAIL);
    const partner = await signupAndGetCookie('partner@example.com');
    const { token } = await invitePartner(owner.cookie, 'partner@example.com');
    expect((await acceptPartnerInvite(partner.cookie, token)).status).toBe(200);
    await removeXWingKey(partner.userId);
    const device = await createDeviceForUser(EMAIL);

    expect(await getWrappingKeys(device.refresh_token)).toEqual([
      {
        user_id: owner.userId,
        pub_key: await publicKeyFor(EMAIL),
        xwing_pub_key: await xwingPublicKeyFor(EMAIL),
      },
      { user_id: partner.userId, pub_key: await publicKeyFor('partner@example.com') },
    ]);
  });
});

describe('POST /signup X-Wing fields (API-010)', () => {
  it.each(badXWingFields)(
    'rejects %s with 400 and creates no account (API-010)',
    async (_name, override) => {
      const token = await requestSignupToken(EMAIL);
      const res = await postJson('/signup', await signupBody(EMAIL, token, override));
      expect(res.status).toBe(400);
      expect((await login(EMAIL)).status).toBe(401);
    },
  );
});

describe('POST /password-reset/finalize X-Wing fields (API-014)', () => {
  it('replaces both key pairs (API-014)', async () => {
    await signupAndGetCookie(EMAIL);
    const res = await postJson('/password-reset/finalize', {
      token: await requestPasswordResetToken(EMAIL),
      ...(await newPasswordMaterial(EMAIL, 'brand-new')),
    });
    expect(res.status).toBe(204);
    expect(await getUser(await loginCookie(EMAIL, 'brand-new'))).toMatchObject({
      pub_key: await publicKeyFor(`${EMAIL}:new`),
      ...(await xwingKeysFor(`${EMAIL}:new`)),
    });
  });

  it.each(badXWingFields)(
    'rejects %s with 400 and changes nothing (API-014)',
    async (_name, override) => {
      await signupAndGetCookie(EMAIL);
      const res = await postJson('/password-reset/finalize', {
        token: await requestPasswordResetToken(EMAIL),
        ...(await newPasswordMaterial(EMAIL, 'brand-new')),
        ...override,
      });
      expect(res.status).toBe(400);
      expect((await login(EMAIL, 'brand-new')).status).toBe(401);
      expect(await getUser(await loginCookie(EMAIL))).toMatchObject({
        pub_key: await publicKeyFor(EMAIL),
        ...(await xwingKeysFor(EMAIL)),
      });
    },
  );
});

describe('POST /login X-Wing fields (API-016)', () => {
  it('stores the pair on an account with no X-Wing key (API-016)', async () => {
    const { cookie } = await legacyAccount();
    expect((await login(EMAIL, 'password123', await xwingKeysFor('first'))).status).toBe(204);
    expect(await getUser(cookie)).toMatchObject({
      pub_key: await publicKeyFor(EMAIL),
      ...(await xwingKeysFor('first')),
    });
  });

  it('ignores the pair when the account already has an X-Wing key (API-016)', async () => {
    const { cookie } = await signupAndGetCookie(EMAIL);
    expect((await login(EMAIL, 'password123', await xwingKeysFor('second'))).status).toBe(204);
    expect(await getUser(cookie)).toMatchObject(await xwingKeysFor(EMAIL));
  });

  it.each(XWING_FIELDS)('stores nothing when only %s is sent (API-016)', async (field) => {
    const { cookie } = await legacyAccount();
    const keys = await xwingKeysFor('half');
    expect((await login(EMAIL, 'password123', { [field]: keys[field] })).status).toBe(204);
    const user = await getUser(cookie);
    for (const name of XWING_FIELDS) expect(user).not.toHaveProperty(name);
  });

  it.each([
    ['a wrong password', 'not-my-password', 1, 401],
    ['an unverified email', 'password123', 0, 403],
  ])(
    'stores nothing from a login that fails with %s (API-016)',
    async (_name, password, verified, status) => {
      const { cookie } = await legacyAccount();
      await env.DB.prepare('UPDATE users SET email_verified = ? WHERE email = ?')
        .bind(verified, EMAIL)
        .run();
      expect((await login(EMAIL, password, await xwingKeysFor('failed'))).status).toBe(status);
      const user = await getUser(cookie);
      for (const name of XWING_FIELDS) expect(user).not.toHaveProperty(name);
    },
  );

  it.each([
    ['of the wrong length', Buffer.alloc(32, 1)],
    ['that no device could seal to', Buffer.alloc(1216, 0xff)],
  ])('rejects an xwing_pub_key %s with 400 (API-016)', async (_name, key) => {
    const { cookie } = await legacyAccount();
    const res = await login(EMAIL, 'password123', {
      ...(await xwingKeysFor('bad')),
      xwing_pub_key: key.toString('base64'),
    });
    expect(res.status).toBe(400);
    expect(await getUser(cookie)).not.toHaveProperty('xwing_pub_key');
  });

  it('the release ends the web sessions of accounts with no X-Wing key and keeps the rest (API-016)', async () => {
    const { cookie } = await legacyAccount();
    const keyed = await signupAndGetCookie('keyed@example.com');
    const device = await createDeviceForUser(EMAIL);

    const statements = endWebSessions
      .replace(/^--.*$/gm, '')
      .split(';')
      .map((statement: string) => statement.trim())
      .filter(Boolean);
    for (const statement of statements) await env.DB.prepare(statement).run();

    const user = await SELF.fetch(`${BASE}/user`, { headers: cookieOnly(cookie) });
    expect(user.status).toBe(401);
    expect(await getUser(keyed.cookie)).toMatchObject(await xwingKeysFor('keyed@example.com'));
    expect(await getWrappingKeys(device.refresh_token)).toHaveLength(1);
    expect((await login(EMAIL)).status).toBe(204);
  });
});

describe('PATCH /user X-Wing fields (API-020)', () => {
  it('does not change the X-Wing key pair (API-020)', async () => {
    const { cookie } = await signupAndGetCookie(EMAIL);
    await SELF.fetch(`${BASE}/user`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...cookieOnly(cookie) },
      body: JSON.stringify({ name: 'Changed', ...(await xwingKeysFor('attacker')) }),
    });
    expect(await getUser(cookie)).toMatchObject({
      name: 'Changed',
      ...(await xwingKeysFor(EMAIL)),
    });
  });
});

describe('POST /user/password with an X-Wing key (API-050)', () => {
  const rewrapped = Buffer.from('xwing-priv:rewrapped').toString('base64');
  const body = async (extra: Record<string, unknown> = {}) => ({
    current_password_auth: await passwordAuthFor('password123'),
    password_auth: await passwordAuthFor('new-password'),
    password_salt: await passwordSaltFor(`${EMAIL}:new`),
    encrypted_priv_key: privateKeyFor(`${EMAIL}:new`),
    ...extra,
  });
  const change = async (cookie: string, payload: unknown) =>
    postJson('/user/password', payload, cookieOnly(cookie));

  it('stores both re-encrypted private keys and keeps both public keys (API-050)', async () => {
    const { cookie } = await signupAndGetCookie(EMAIL);
    const res = await change(
      cookie,
      await body({
        encrypted_xwing_priv_key: rewrapped,
        xwing_pub_key: await xwingPublicKeyFor('attacker'),
      }),
    );
    expect(res.status).toBe(204);
    expect(await getUser(cookie)).toMatchObject({
      pub_key: await publicKeyFor(EMAIL),
      encrypted_priv_key: privateKeyFor(`${EMAIL}:new`),
      xwing_pub_key: await xwingPublicKeyFor(EMAIL),
      encrypted_xwing_priv_key: rewrapped,
    });
  });

  it.each([
    ['without encrypted_xwing_priv_key, as from an older client', {}],
    ['with an empty encrypted_xwing_priv_key', { encrypted_xwing_priv_key: '' }],
  ])('rejects a change %s and changes nothing (API-050)', async (_name, extra) => {
    const { cookie } = await signupAndGetCookie(EMAIL);
    const res = await change(cookie, await body(extra));
    expect(res.status).toBe(400);
    expect(await getUser(cookie)).toMatchObject({
      encrypted_priv_key: privateKeyFor(EMAIL),
      ...(await xwingKeysFor(EMAIL)),
    });
    expect((await login(EMAIL)).status).toBe(204);
    expect((await login(EMAIL, 'new-password')).status).toBe(401);
  });

  it.each([
    ['without', {}],
    ['with', { encrypted_xwing_priv_key: rewrapped }],
  ])(
    'changes the password of an account with no X-Wing key %s the field, and adds no key (API-050)',
    async (_name, extra) => {
      const { cookie } = await legacyAccount();
      expect((await change(cookie, await body(extra))).status).toBe(204);
      const user = await getUser(cookie);
      for (const name of XWING_FIELDS) expect(user).not.toHaveProperty(name);
      expect((await login(EMAIL, 'new-password')).status).toBe(204);
    },
  );
});

describe('a password change and a first X-Wing login at the same time', () => {
  const changeBody = async () => ({
    current_password_auth: await passwordAuthFor('password123'),
    password_auth: await passwordAuthFor('new-password'),
    password_salt: await passwordSaltFor(`${EMAIL}:new`),
    encrypted_priv_key: privateKeyFor(`${EMAIL}:new`),
  });
  const loginBody = async () => ({
    email: EMAIL,
    password_auth: await passwordAuthFor('password123'),
    ...(await xwingKeysFor('other-browser')),
  });

  it('refuses the change if a login added a key after the account was read (API-050)', async () => {
    const { cookie } = await legacyAccount();
    const res = await sendWithRequestInBetween(
      jsonRequest('/user/password', await changeBody(), cookieOnly(cookie)),
      /UPDATE users\s+SET password_hash/,
      async () => {
        expect((await postJson('/login', await loginBody())).status).toBe(204);
      },
    );
    expect(res.status).toBe(403);
    expect(await getUser(cookie)).toMatchObject({
      encrypted_priv_key: privateKeyFor(EMAIL),
      ...(await xwingKeysFor('other-browser')),
    });
  });

  it('stores no key from a login whose password was changed before the key was saved (API-016)', async () => {
    const { cookie } = await legacyAccount();
    await sendWithRequestInBetween(
      jsonRequest('/login', await loginBody()),
      /UPDATE users SET xwing_pub_key/,
      async () => {
        expect(
          (await postJson('/user/password', await changeBody(), cookieOnly(cookie))).status,
        ).toBe(204);
      },
    );
    const user = await getUser(cookie);
    for (const name of XWING_FIELDS) expect(user).not.toHaveProperty(name);
  });
});
