import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createExecutionContext, fetchMock, SELF, env } from 'cloudflare:test';
import worker from '../src/index';
import type { Env } from '../src/types/bindings';
import {
  BASE,
  passwordAuthFor,
  passwordSaltFor,
  publicKeyFor,
  privateKeyFor,
  uuidToBytes,
  signupUnconfirmed,
  confirmationTokenFor,
  signupAndGetCookie,
  authHeaders,
  createDeviceForUser,
  listEmailDeliveries,
  latestEmailToken,
  extractTokenFromDelivery,
  clearDB,
} from './helpers';
import {
  postJson,
  cookieFrom,
  bearer,
  cookieOnly,
  login,
  loginCookie,
  oldSignupLinkToken,
  signupBody,
  signUp,
  postPasswordReset,
  requestPasswordResetToken,
  newPasswordMaterial,
  expireEmailTokens,
  recordBounce,
  snapshot,
} from './auth-helpers';

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});

beforeEach(clearDB);

async function deliveriesOfKind(kind: string) {
  return (await listEmailDeliveries()).filter((d) => d.kind === kind);
}

async function canLogIn(email: string, password = 'password123') {
  return (await login(email, password)).status === 204;
}

/** Token-making steps for tokens that must be refused wherever a given kind is required. */
type TokenCase = [name: string, make: () => Promise<string>];

const unknownTokens: TokenCase[] = [
  ['an unknown token', async () => 'not-a-real-token'],
  ['an unknown token with a real prefix', async () => `sut_${'x'.repeat(40)}`],
];

const resetLinkToken = async (email: string) => {
  await signupAndGetCookie(email);
  return requestPasswordResetToken(email);
};

describe('POST /signup in one step (API-010)', () => {
  it('signs the account in with its email unconfirmed, and omits name when none was given (API-010)', async () => {
    const res = await signUp('Fresh.Person@Example.COM');
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toMatch(/refresh_token=wst_.*HttpOnly/i);
    const body = (await res.json()) as { user: Record<string, unknown> };
    expect(body).toEqual({
      user: {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        email: 'fresh.person@example.com',
        email_verified: false,
      },
    });

    const me = await SELF.fetch(`${BASE}/user`, { headers: authHeaders(cookieFrom(res)!) });
    expect(await me.json()).toMatchObject({
      id: body.user.id,
      email_verified: false,
      settings: { email_frequency: 'weekly', timezone: 'UTC' },
    });
    expect(await canLogIn('FRESH.person@example.com')).toBe(true);
  });

  it('refuses a missing or failed Turnstile token before looking at the address (API-010)', async () => {
    await signupAndGetCookie('taken@example.com');
    await recordBounce('bounced@example.com');
    const before = (await listEmailDeliveries()).length;

    for (const email of ['taken@example.com', 'bounced@example.com', 'new@example.com']) {
      for (const turnstile_token of [undefined, '', 'not-the-test-token']) {
        const res = await signUp(email, { turnstile_token });
        expect(res.status).toBe(403);
        expect(res.headers.get('set-cookie')).toBeNull();
        expect(await res.json()).toMatchObject({ code: 'turnstile_failed' });
      }
    }
    expect(await listEmailDeliveries()).toHaveLength(before);
    expect(await canLogIn('new@example.com')).toBe(false);
  });

  it('answers 409 account_exists for an address with an account, changes nothing and sends nothing (API-010)', async () => {
    await signupAndGetCookie('taken@example.com');
    const before = (await listEmailDeliveries()).length;
    const res = await signUp('TAKEN@Example.com', { password_auth: await passwordAuthFor('evil') });
    expect(res.status).toBe(409);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await res.json()).toMatchObject({ code: 'account_exists', error: expect.any(String) });
    expect(await canLogIn('taken@example.com')).toBe(true);
    expect(await canLogIn('taken@example.com', 'evil')).toBe(false);
    expect(await listEmailDeliveries()).toHaveLength(before);
  });

  it('makes one account when the same address signs up twice at once (API-010)', async () => {
    const statuses = (
      await Promise.all([signUp('twice@example.com'), signUp('twice@example.com')])
    ).map((res) => res.status);
    expect(statuses.sort()).toEqual([200, 409]);
  });

  it('answers a permanently bounced address identically whether or not it has an account (API-010)', async () => {
    await signupAndGetCookie('taken@example.com');
    await recordBounce('taken@example.com');
    await recordBounce('fresh@example.com');
    const before = (await listEmailDeliveries()).length;

    const fresh = await snapshot(await signUp('fresh@example.com'));
    expect(fresh.status).toBe(422);
    expect(JSON.parse(fresh.body)).toMatchObject({ code: 'email_bounced' });
    expect(await snapshot(await signUp('taken@example.com'))).toEqual(fresh);
    expect(await listEmailDeliveries()).toHaveLength(before);
    expect(await canLogIn('fresh@example.com')).toBe(false);
  });

  it('does not treat a temporary bounce as permanent (API-010)', async () => {
    await recordBounce('flaky@example.com', 'temporary');
    expect((await signUp('flaky@example.com')).status).toBe(200);
  });

  describe('with a partner invite', () => {
    async function inviteTo(email: string) {
      const { cookie } = await signupAndGetCookie('owner@example.com');
      const res = await postJson('/partner', { email }, cookieOnly(cookie));
      expect(res.status).toBe(200);
      const delivery = (await deliveriesOfKind('partner_invite')).at(-1)!;
      return (JSON.parse(delivery.metadata) as { inviteToken: string }).inviteToken;
    }

    const verified = async (res: Response) =>
      ((await res.json()) as { user: { email_verified: boolean } }).user.email_verified;

    it('confirms the email at once when the invite was sent to it (API-010)', async () => {
      const partner_invite_token = await inviteTo('friend@example.com');
      const before = (await listEmailDeliveries()).length;
      const res = await signUp('Friend@Example.com', { partner_invite_token });
      expect(await verified(res)).toBe(true);
      expect(await listEmailDeliveries()).toHaveLength(before);
    });

    it('leaves another address, a withdrawn or expired invite, and a made-up token unconfirmed (API-010)', async () => {
      const partner_invite_token = await inviteTo('friend@example.com');
      expect(await verified(await signUp('other@example.com', { partner_invite_token }))).toBe(
        false,
      );
      expect(
        await verified(
          await signUp('another@example.com', { partner_invite_token: 'pit_whatever' }),
        ),
      ).toBe(false);
      await expireEmailTokens('friend@example.com');
      expect(await verified(await signUp('friend@example.com', { partner_invite_token }))).toBe(
        false,
      );
    });
  });
});

describe('POST /signup with a link from an earlier version (API-010)', () => {
  it('returns a session cookie that works, and omits name when none was given (API-010)', async () => {
    const token = await oldSignupLinkToken('cookie@example.com');
    const res = await postJson('/signup', await signupBody('cookie@example.com', token));
    expect(res.status).toBe(200);

    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(/refresh_token=wst_/);
    expect(setCookie).toMatch(/HttpOnly/i);

    const body = (await res.json()) as { user: Record<string, unknown> };
    expect(Object.keys(body)).toEqual(['user']);
    expect(body.user).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      email: 'cookie@example.com',
      email_verified: true,
    });

    const me = await SELF.fetch(`${BASE}/user`, { headers: authHeaders(cookieFrom(res)!) });
    expect(await me.json()).toMatchObject({ id: body.user.id, email: 'cookie@example.com' });
  });

  it('creates the account with weekly email frequency and the stored key material (API-010)', async () => {
    const token = await oldSignupLinkToken('fresh@example.com');
    const res = await postJson('/signup', await signupBody('fresh@example.com', token));
    const me = await SELF.fetch(`${BASE}/user`, { headers: authHeaders(cookieFrom(res)!) });
    expect(await me.json()).toMatchObject({
      email_verified: true,
      settings: { email_frequency: 'weekly', timezone: 'UTC' },
      pub_key: await publicKeyFor('fresh@example.com'),
      encrypted_priv_key: privateKeyFor('fresh@example.com'),
    });
    expect(await canLogIn('fresh@example.com')).toBe(true);
  });

  it('accepts the optional email_digest_minutes_utc field (API-010)', async () => {
    const token = await oldSignupLinkToken('digest@example.com');
    const res = await postJson(
      '/signup',
      await signupBody('digest@example.com', token, { email_digest_minutes_utc: 480 }),
    );
    expect(res.status).toBe(200);
  });

  it('signs up the lowercase form of the requested address (API-010)', async () => {
    const token = await oldSignupLinkToken('Mixed.Case@Example.COM');
    const res = await postJson('/signup', await signupBody('mixed.case@example.com', token));
    expect(((await res.json()) as { user: { email: string } }).user.email).toBe(
      'mixed.case@example.com',
    );
    expect(await canLogIn('MIXED.CASE@example.com')).toBe(true);
  });

  const tokenCases: TokenCase[] = [
    ...unknownTokens,
    ['a password-reset token', async () => resetLinkToken('someone@example.com')],
    [
      'an expired token',
      async () => {
        const token = await oldSignupLinkToken('new@example.com');
        await expireEmailTokens('new@example.com');
        return token;
      },
    ],
    [
      'a token whose email has since registered',
      async () => {
        const token = await oldSignupLinkToken('new@example.com');
        await signupAndGetCookie('new@example.com', 'someone-else');
        return token;
      },
    ],
    [
      'an already used token',
      async () => {
        const token = await oldSignupLinkToken('new@example.com');
        const first = await postJson('/signup', await signupBody('new@example.com', token));
        expect(first.status).toBe(200);
        return token;
      },
    ],
  ];

  it.each(tokenCases)(
    'rejects %s with 400 and creates no account (API-010)',
    async (_name, make) => {
      const token = await make();
      const res = await postJson(
        '/signup',
        await signupBody('new@example.com', token, {
          password_auth: await passwordAuthFor('mine'),
        }),
      );
      expect(res.status).toBe(400);
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(await canLogIn('new@example.com', 'mine')).toBe(false);
    },
  );

  it('burns a token used on a successful signup so a second signup cannot take over the account (API-010)', async () => {
    const token = await oldSignupLinkToken('once@example.com');
    expect((await postJson('/signup', await signupBody('once@example.com', token))).status).toBe(
      200,
    );
    const second = await postJson(
      '/signup',
      await signupBody('once@example.com', token, { password_auth: await passwordAuthFor('evil') }),
    );
    expect(second.status).toBeGreaterThanOrEqual(400);
    expect(await canLogIn('once@example.com')).toBe(true);
    expect(await canLogIn('once@example.com', 'evil')).toBe(false);
  });

  it.each([
    ['password_auth that is not 32 bytes', { password_auth: Buffer.alloc(16).toString('base64') }],
    ['password_auth that is not base64', { password_auth: '***' }],
    ['password_salt of the wrong length', { password_salt: Buffer.alloc(8).toString('base64') }],
    ['pub_key of the wrong length', { pub_key: Buffer.alloc(31).toString('base64') }],
    ['pub_key of small order', { pub_key: Buffer.alloc(32).toString('base64') }],
    ['an empty encrypted_priv_key', { encrypted_priv_key: '' }],
  ])('rejects %s with 400 and creates no account (API-010)', async (_name, override) => {
    const token = await oldSignupLinkToken('badkeys@example.com');
    const res = await postJson('/signup', await signupBody('badkeys@example.com', token, override));
    expect(res.status).toBe(400);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await canLogIn('badkeys@example.com')).toBe(false);
  });
});

describe('POST /signup/validate (API-011)', () => {
  const validate = (token: string) => postJson('/signup/validate', { token });

  it('returns the lowercase email and does not consume the token (API-011)', async () => {
    const token = await oldSignupLinkToken('Pending@Example.com');
    for (let i = 0; i < 2; i += 1) {
      const res = await validate(token);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ email: 'pending@example.com' });
    }
    const signup = await postJson('/signup', await signupBody('pending@example.com', token));
    expect(signup.status).toBe(200);
  });

  it.each([
    ...unknownTokens,
    ['a password-reset token', async () => resetLinkToken('someone@example.com')],
    [
      'an expired token',
      async () => {
        const token = await oldSignupLinkToken('new@example.com');
        await expireEmailTokens('new@example.com');
        return token;
      },
    ],
    [
      'an already used token',
      async () => {
        const token = await oldSignupLinkToken('new@example.com');
        await postJson('/signup', await signupBody('new@example.com', token));
        return token;
      },
    ],
  ] as TokenCase[])('answers %s with 400 (API-011)', async (_name, make) => {
    const res = await validate(await make());
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.any(String) });
  });
});

describe('POST /password-reset (API-012)', () => {
  it('emails a reset link to an existing account, matching the address case-insensitively (API-012)', async () => {
    await signupAndGetCookie('reset@example.com');
    const res = await postPasswordReset('RESET@Example.com');
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    const sent = await deliveriesOfKind('password_reset');
    expect(sent.map((d) => d.recipient_email)).toEqual(['reset@example.com']);
  });

  it('answers an unknown address with the same response and sends no reset link (API-012)', async () => {
    await signupAndGetCookie('reset@example.com');
    const known = await postPasswordReset('reset@example.com');
    const unknown = await postPasswordReset('nobody@example.com');
    expect(await snapshot(unknown)).toEqual(await snapshot(known));
    expect(
      (await deliveriesOfKind('password_reset')).map((delivery) => delivery.recipient_email),
    ).toEqual(['reset@example.com']);
  });

  it('sends no email of any kind to an unknown address (API-012)', async () => {
    await postPasswordReset('nobody@example.com');
    expect(await listEmailDeliveries()).toEqual([]);
  });

  it('answers the same when the reset email cannot be sent, and logs the failure (API-012)', async () => {
    await signupAndGetCookie('reset@example.com');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    // There is no network in tests, so a real SES send fails.
    const failed = await postPasswordReset('reset@example.com', { EMAIL_DELIVERY_MODE: 'ses' });
    const unknown = await postPasswordReset('nobody@example.com');
    expect(await snapshot(failed)).toEqual(await snapshot(unknown));
    expect(logged).toHaveBeenCalledWith(
      '[password-reset] failed to send reset email',
      expect.anything(),
    );
    logged.mockRestore();
  });
});

/** Tokens that must not work as a password-reset token. */
const notResetTokens: TokenCase[] = [
  ...unknownTokens,
  ['an unknown token with the reset prefix', async () => `prt_${'x'.repeat(40)}`],
  ['a signup token', async () => oldSignupLinkToken('new@example.com')],
  ['an email-verification token', async () => (await unconfirmedAccount()).token],
  [
    'an expired token',
    async () => {
      await signupAndGetCookie('reset@example.com');
      const token = await requestPasswordResetToken('reset@example.com');
      await expireEmailTokens('reset@example.com');
      return token;
    },
  ],
  [
    'a token for an account that was deleted',
    async () => {
      const { cookie } = await signupAndGetCookie('reset@example.com');
      const token = await requestPasswordResetToken('reset@example.com');
      await SELF.fetch(`${BASE}/user?confirm_email=reset%40example.com`, {
        method: 'DELETE',
        headers: authHeaders(cookie),
      });
      return token;
    },
  ],
];

describe('POST /password-reset/validate (API-013)', () => {
  const validate = (token: string) => postJson('/password-reset/validate', { token });

  it('returns the account email and does not consume the token (API-013)', async () => {
    await signupAndGetCookie('reset@example.com');
    const token = await requestPasswordResetToken('reset@example.com');
    for (let i = 0; i < 2; i += 1) {
      const res = await validate(token);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ email: 'reset@example.com' });
    }
  });

  const usedToken: TokenCase = [
    'a token that was already used',
    async () => {
      await signupAndGetCookie('reset@example.com');
      const token = await requestPasswordResetToken('reset@example.com');
      const done = await postJson('/password-reset/finalize', {
        token,
        ...(await newPasswordMaterial('reset@example.com', 'brand-new')),
      });
      expect(done.status).toBeLessThan(300);
      return token;
    },
  ];

  it.each([...notResetTokens, usedToken])('answers %s with 400 (API-013)', async (_name, make) => {
    const res = await validate(await make());
    expect(res.status).toBe(400);
    expect(await res.json()).not.toHaveProperty('email');
  });
});

describe('POST /password-reset/finalize (API-014)', () => {
  const finalize = async (token: string, email = 'reset@example.com', password = 'brand-new') =>
    postJson('/password-reset/finalize', {
      token,
      ...(await newPasswordMaterial(email, password)),
    });

  it('sets the new password, salt and key pair, and the old password stops working (API-014)', async () => {
    await signupAndGetCookie('reset@example.com', 'old-password');
    const token = await requestPasswordResetToken('reset@example.com');
    const res = await finalize(token);
    expect(res.status).toBeLessThan(300);

    expect(await canLogIn('reset@example.com', 'old-password')).toBe(false);
    expect(await canLogIn('reset@example.com', 'brand-new')).toBe(true);

    const material = await SELF.fetch(`${BASE}/user/login-material?email=reset%40example.com`);
    expect(((await material.json()) as { password_salt: string }).password_salt).toBe(
      (await newPasswordMaterial('reset@example.com', 'brand-new')).password_salt,
    );
    const me = await SELF.fetch(`${BASE}/user`, {
      headers: authHeaders(await loginCookie('reset@example.com', 'brand-new')),
    });
    expect(await me.json()).toMatchObject({
      pub_key: await publicKeyFor('reset@example.com:new'),
      encrypted_priv_key: privateKeyFor('reset@example.com:new'),
    });
  });

  it('responds 204 with no body (API-014)', async () => {
    await signupAndGetCookie('reset@example.com');
    const res = await finalize(await requestPasswordResetToken('reset@example.com'));
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
  });

  it('can be used once: a second finalize with the same token changes nothing (API-014)', async () => {
    await signupAndGetCookie('reset@example.com', 'old-password');
    const token = await requestPasswordResetToken('reset@example.com');
    expect((await finalize(token, 'reset@example.com', 'first-reset')).status).toBe(204);

    const second = await finalize(token, 'reset@example.com', 'attacker');
    expect(second.status).toBe(400);
    expect(await canLogIn('reset@example.com', 'first-reset')).toBe(true);
    expect(await canLogIn('reset@example.com', 'attacker')).toBe(false);
  });

  it.each(notResetTokens)(
    'answers %s with 400 and changes nothing (API-014)',
    async (_name, make) => {
      await signupAndGetCookie('victim@example.com', 'old-password');
      const res = await postJson('/password-reset/finalize', {
        token: await make(),
        ...(await newPasswordMaterial('victim@example.com', 'attacker')),
      });
      expect(res.status).toBe(400);
      expect(await canLogIn('victim@example.com', 'old-password')).toBe(true);
      expect(await canLogIn('victim@example.com', 'attacker')).toBe(false);
    },
  );

  it.each([
    ['password_auth that is not 32 bytes', { password_auth: Buffer.alloc(16).toString('base64') }],
    ['password_salt of the wrong length', { password_salt: Buffer.alloc(8).toString('base64') }],
    ['pub_key of the wrong length', { pub_key: Buffer.alloc(31).toString('base64') }],
    ['pub_key of small order', { pub_key: Buffer.alloc(32).toString('base64') }],
    ['an empty encrypted_priv_key', { encrypted_priv_key: '' }],
  ])('rejects %s with 400 and changes nothing (API-014)', async (_name, override) => {
    await signupAndGetCookie('reset@example.com', 'old-password');
    const token = await requestPasswordResetToken('reset@example.com');
    const res = await postJson('/password-reset/finalize', {
      token,
      ...(await newPasswordMaterial('reset@example.com', 'brand-new')),
      ...override,
    });
    expect(res.status).toBe(400);
    expect(await canLogIn('reset@example.com', 'old-password')).toBe(true);
    expect(await canLogIn('reset@example.com', 'brand-new')).toBe(false);
  });
});

describe('GET /user/login-material (API-015)', () => {
  const material = (email?: string) =>
    SELF.fetch(
      `${BASE}/user/login-material${email === undefined ? '' : `?email=${encodeURIComponent(email)}`}`,
    );

  it('returns the stored salt for an existing account, matching the email case-insensitively (API-015)', async () => {
    await signupAndGetCookie('alice@example.com');
    const salt = await passwordSaltFor('alice@example.com');
    for (const email of ['alice@example.com', 'ALICE@Example.COM']) {
      const body = (await (await material(email)).json()) as { password_salt: string };
      expect(body.password_salt).toBe(salt);
    }
  });

  it('gives an existing and an unknown email the same status, shape and parameters (API-015)', async () => {
    await signupAndGetCookie('alice@example.com');
    const existing = await material('alice@example.com');
    const unknown = await material('nobody@example.com');
    const bare = await material();

    expect(unknown.status).toBe(existing.status);
    expect(unknown.headers.get('content-type')).toBe(existing.headers.get('content-type'));
    const a = (await existing.json()) as { password_salt: string; params: object };
    const b = (await unknown.json()) as { password_salt: string; params: object };
    expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort());
    expect(b.params).toEqual(a.params);
    expect(b.password_salt).toHaveLength(a.password_salt.length);
    expect(((await bare.json()) as { params: object }).params).toEqual(a.params);
  });

  const saltOf = async (res: Response) =>
    ((await res.json()) as { password_salt: string }).password_salt;

  /** GET /user/login-material straight to the worker, with some env vars overridden. */
  const materialWith = (email: string, bindings: Partial<Env>) =>
    worker.fetch(
      new Request(`${BASE}/user/login-material?email=${encodeURIComponent(email)}`),
      { ...env, ...bindings },
      createExecutionContext(),
    );

  it('returns the same made-up salt each time for an unknown email (API-015)', async () => {
    const first = await saltOf(await material('nobody@example.com'));
    expect(await saltOf(await material('nobody@example.com'))).toBe(first);
  });

  it('matches an unknown email case-insensitively, as for a real account (API-015)', async () => {
    const salt = await saltOf(await material('nobody@example.com'));
    expect(await saltOf(await material('NOBODY@Example.COM'))).toBe(salt);
  });

  it('gives different unknown emails different made-up salts (API-015)', async () => {
    expect(await saltOf(await material('nobody@example.com'))).not.toBe(
      await saltOf(await material('someone@example.com')),
    );
  });

  it('derives the made-up salt from the normalized email and LOGIN_SALT_SECRET (API-015)', async () => {
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode('secret-a'),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const mac = await crypto.subtle.sign(
      'HMAC',
      key,
      new TextEncoder().encode('nobody@example.com'),
    );
    const salt = await saltOf(
      await materialWith('NOBODY@example.com', { LOGIN_SALT_SECRET: 'secret-a' }),
    );
    expect(salt).toBe(Buffer.from(mac).subarray(0, 16).toString('base64'));
    expect(
      await saltOf(await materialWith('nobody@example.com', { LOGIN_SALT_SECRET: 'secret-b' })),
    ).not.toBe(salt);
  });

  it('still answers and logs an error when LOGIN_SALT_SECRET is not configured (API-015)', async () => {
    await signupAndGetCookie('alice@example.com');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const unconfigured = { LOGIN_SALT_SECRET: undefined };

    const unknown = await materialWith('nobody@example.com', unconfigured);
    expect(unknown.status).toBe(200);
    expect(Buffer.from(await saltOf(unknown), 'base64')).toHaveLength(16);

    const existing = await materialWith('alice@example.com', unconfigured);
    expect(existing.status).toBe(200);
    expect(await saltOf(existing)).toBe(await passwordSaltFor('alice@example.com'));

    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it('rejects an email that is not an email address with 400 (API-015)', async () => {
    expect((await material('not-an-email')).status).toBe(400);
  });
});

describe('POST /login (API-016)', () => {
  it('answers an unknown email, a wrong password and a malformed password_auth identically (API-016)', async () => {
    await signupAndGetCookie('bob@example.com');
    const wrongPassword = await snapshot(await login('bob@example.com', 'wrong'));
    const unknownEmail = await snapshot(await login('nobody@example.com'));
    const shortAuth = await snapshot(
      await postJson('/login', {
        email: 'bob@example.com',
        password_auth: Buffer.alloc(8).toString('base64'),
      }),
    );
    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail).toEqual(wrongPassword);
    expect(shortAuth).toEqual(wrongPassword);
  });

  it('sets no cookie when the login fails (API-016)', async () => {
    await signupAndGetCookie('bob@example.com');
    expect((await login('bob@example.com', 'wrong')).headers.get('set-cookie')).toBeNull();
  });

  it('matches the email case-insensitively (API-016)', async () => {
    await signupAndGetCookie('bob@example.com');
    expect((await login('BOB@Example.COM')).status).toBe(204);
  });

  it('returns an empty 204 with a fresh HttpOnly web session cookie each time (API-016)', async () => {
    const { cookie: signupCookie } = await signupAndGetCookie('bob@example.com');
    const first = await login('bob@example.com');
    const second = await login('bob@example.com');
    expect(first.status).toBe(204);
    expect(await first.text()).toBe('');
    expect(first.headers.get('set-cookie')).toMatch(/HttpOnly/i);

    const cookies = [signupCookie, cookieFrom(first)!, cookieFrom(second)!];
    expect(cookies[1]).toMatch(/^wst_/);
    expect(new Set(cookies).size).toBe(3);
    for (const cookie of cookies) {
      expect((await SELF.fetch(`${BASE}/user`, { headers: authHeaders(cookie) })).status).toBe(200);
    }
  });

  it('does not save the timezone when the password is wrong (API-016)', async () => {
    const { cookie } = await signupAndGetCookie('tz@example.com', 'password123', undefined, 'UTC');
    await login('tz@example.com', 'wrong', { timezone: 'Asia/Tokyo' });
    const me = await SELF.fetch(`${BASE}/user`, { headers: authHeaders(cookie) });
    expect(((await me.json()) as { settings: { timezone: string } }).settings.timezone).toBe('UTC');
  });

  it('signs in an unconfirmed account and sends it no email (API-016, API-077)', async () => {
    await signupUnconfirmed('unconfirmed@example.com');
    const before = (await listEmailDeliveries()).length;
    expect(await canLogIn('unconfirmed@example.com')).toBe(true);
    expect(await listEmailDeliveries()).toHaveLength(before);
  });
});

async function unconfirmedAccount() {
  const account = await signupUnconfirmed('unconfirmed@example.com');
  return { ...account, token: confirmationTokenFor('unconfirmed@example.com') };
}

describe('POST /email-verification/validate (API-017)', () => {
  const verify = (token: string, cookie?: string) =>
    postJson('/email-verification/validate', { token }, cookie ? cookieOnly(cookie) : {});

  async function emailChangeToken(from: string, to: string) {
    const { cookie } = await signupAndGetCookie(from);
    const res = await SELF.fetch(`${BASE}/user`, {
      method: 'PATCH',
      headers: authHeaders(cookie),
      body: JSON.stringify({
        email: to,
        current_password_auth: await passwordAuthFor('password123'),
      }),
    });
    expect(res.status).toBe(200);
    return extractTokenFromDelivery(
      (await deliveriesOfKind('email_verification')).at(-1)!,
      'token',
    )!;
  }

  const refused: TokenCase[] = [
    ['an unknown token', async () => 'not-a-real-token'],
    ['an unknown email-verification token', async () => `evt_${'x'.repeat(40)}`],
    ['an unknown email-change token', async () => `ect_${'x'.repeat(40)}`],
    ['a signup token', async () => oldSignupLinkToken('new@example.com')],
    ['a password-reset token', async () => resetLinkToken('someone@example.com')],
    [
      'an expired email-verification token',
      async () => {
        const token = (await unconfirmedAccount()).token;
        await expireEmailTokens('unconfirmed@example.com');
        return token;
      },
    ],
    [
      'an expired email-change token',
      async () => {
        const token = await emailChangeToken('old@example.com', 'next@example.com');
        await expireEmailTokens('next@example.com');
        return token;
      },
    ],
    [
      'an already used email-verification token',
      async () => {
        const { token, cookie } = await unconfirmedAccount();
        expect((await verify(token, cookie)).status).toBe(200);
        return token;
      },
    ],
    [
      'an already used email-change token',
      async () => {
        const token = await emailChangeToken('old@example.com', 'next@example.com');
        expect((await verify(token)).status).toBe(200);
        return token;
      },
    ],
  ];

  it.each(refused)('answers %s with 400 and issues no session (API-017)', async (_name, make) => {
    const res = await verify(await make());
    expect(res.status).toBe(400);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('moves the account to the new address on an email change, and only the new one logs in (API-017)', async () => {
    const token = await emailChangeToken('old@example.com', 'New.Address@Example.com');
    const res = await verify(token);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      email: 'new.address@example.com',
      purpose: 'email_change',
    });
    expect(await canLogIn('new.address@example.com')).toBe(true);
    expect(await canLogIn('old@example.com')).toBe(false);
  });

  it('does not change the address when someone registered it after the change was requested (API-017)', async () => {
    const token = await emailChangeToken('old@example.com', 'contested@example.com');
    await signupAndGetCookie('contested@example.com', 'their-password');

    const res = await verify(token);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(await canLogIn('old@example.com')).toBe(true);
    expect(await canLogIn('contested@example.com', 'their-password')).toBe(true);
    expect(await canLogIn('contested@example.com')).toBe(false);
  });

  it('confirms the account that is signed in, keeps its session and opens no new one (API-017, API-077)', async () => {
    const { token, cookie } = await unconfirmedAccount();
    const res = await verify(token, cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await res.json()).toEqual({
      ok: true,
      email: 'unconfirmed@example.com',
      purpose: 'email_verification',
    });
    const me = await SELF.fetch(`${BASE}/user`, { headers: authHeaders(cookie) });
    expect(await me.json()).toMatchObject({ email_verified: true });
  });

  it('refuses a good link without a session for that account, and leaves it usable (API-017, API-077)', async () => {
    const { token, cookie } = await unconfirmedAccount();
    const other = await signupAndGetCookie('other@example.com');
    const device = await createDeviceForUser('unconfirmed@example.com');

    for (const session of [undefined, other.cookie, device.refresh_token, 'wst_made-up']) {
      const res = await verify(token, session);
      expect(res.status).toBe(403);
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(await res.json()).toMatchObject({ code: 'sign_in_to_confirm' });
    }
    const me = await SELF.fetch(`${BASE}/user`, { headers: authHeaders(cookie) });
    expect(await me.json()).toMatchObject({ email_verified: false });
    expect((await verify(token, cookie)).status).toBe(200);
  });

  it('refuses a link for an address the account no longer has (API-077)', async () => {
    const { token, cookie, userId } = await unconfirmedAccount();
    await env.DB.prepare("UPDATE users SET email = 'moved@example.com' WHERE id = ?")
      .bind(uuidToBytes(userId))
      .run();
    expect((await verify(token, cookie)).status).toBe(400);
    const me = await SELF.fetch(`${BASE}/user`, { headers: authHeaders(cookie) });
    expect(await me.json()).toMatchObject({ email_verified: false });
  });
});

describe('POST /email-verification/send (API-078)', () => {
  const send = (cookie?: string) =>
    postJson('/email-verification/send', {}, cookie ? cookieOnly(cookie) : {});

  it('emails a new link that replaces the last one and works for 7 days (API-078)', async () => {
    const { token, cookie } = await unconfirmedAccount();
    expect((await send(cookie)).status).toBe(204);
    const newer = confirmationTokenFor('unconfirmed@example.com');
    expect(newer).not.toBe(token);

    const stored = await latestEmailToken('email_verification');
    const days = (stored!.expires_at - stored!.created_at) / (24 * 60 * 60 * 1000);
    expect(days).toBe(7);

    const validate = (value: string) =>
      postJson('/email-verification/validate', { token: value }, cookieOnly(cookie));
    expect((await validate(token)).status).toBe(400);
    expect((await validate(newer)).status).toBe(200);
  });

  it('leaves exactly one link working when several are sent at once (API-078)', async () => {
    const { cookie } = await unconfirmedAccount();
    // Enough to overlap, and within the day's limit (API-077).
    await Promise.all(Array.from({ length: 8 }, () => send(cookie)));
    const unused = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM email_tokens WHERE purpose = 'email_verification' AND consumed_at IS NULL",
    ).first<{ count: number }>();
    expect(unused?.count).toBe(1);
  });

  it('does not repeat the name typed at signup, which may reach a stranger (API-078)', async () => {
    const { cookie } = await signupUnconfirmed('stranger@example.com', 'password123', {
      name: 'Buy at evil.example',
    });
    expect((await send(cookie)).status).toBe(204);
    const sent = (await deliveriesOfKind('email_verification')).filter(
      (d) => d.recipient_email === 'stranger@example.com',
    );
    expect(sent).toHaveLength(2);
    for (const { subject, text, html } of sent) {
      expect(subject + text + html).not.toContain('evil.example');
    }
  });

  it('sends nothing for an account that is already confirmed, and needs a session (API-078)', async () => {
    const { cookie } = await signupAndGetCookie('done@example.com');
    const before = (await listEmailDeliveries()).length;
    expect((await send(cookie)).status).toBe(204);
    expect((await send()).status).toBe(401);
    expect(await listEmailDeliveries()).toHaveLength(before);
  });
});

describe('An unconfirmed account (API-077)', () => {
  const resend = (cookie: string) =>
    postJson(
      '/email-verification/send',
      {},
      {
        ...cookieOnly(cookie),
        'CF-Connecting-IP': crypto.randomUUID(),
      },
    );
  const invite = (cookie: string, email: string, replace_id?: string) =>
    postJson('/partner', { email, replace_id }, cookieOnly(cookie));
  const changeUser = async (cookie: string, fields: Record<string, unknown>) =>
    SELF.fetch(`${BASE}/user`, {
      method: 'PATCH',
      headers: authHeaders(cookie),
      body: JSON.stringify({
        ...fields,
        current_password_auth: await passwordAuthFor('password123'),
      }),
    });
  const ageTokens = (ms: number) =>
    env.DB.prepare('UPDATE email_tokens SET created_at = created_at - ?').bind(ms).run();
  async function expectLimited(res: Response) {
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ code: 'email_limit_reached' });
  }

  it('can cause 10 emails a day of every kind together, and one past that changes nothing (API-020, API-023, API-077, API-078)', async () => {
    await signupAndGetCookie('taken@example.com');
    const before = (await listEmailDeliveries()).length;
    const { cookie } = await unconfirmedAccount(); // 1
    for (let i = 0; i < 3; i++) expect((await resend(cookie)).status).toBe(204); // 4
    expect((await changeUser(cookie, { email: 'next@example.com' })).status).toBe(200); // 5
    expect((await changeUser(cookie, { email: 'taken@example.com' })).status).toBe(200); // 6
    const first = await invite(cookie, 'one@example.com'); // 7
    const { id } = (await first.json()) as { id: string };
    const second = await invite(cookie, 'one@example.com', id); // 8, which replaces the first
    const { id: current } = (await second.json()) as { id: string };
    const withdrawn = await invite(cookie, 'two@example.com'); // 9
    const { id: gone } = (await withdrawn.json()) as { id: string };
    await SELF.fetch(`${BASE}/partner/${gone}`, {
      method: 'DELETE',
      headers: cookieOnly(cookie),
    });
    expect((await resend(cookie)).status).toBe(204); // 10
    expect(await listEmailDeliveries()).toHaveLength(before + 10);

    await expectLimited(await resend(cookie));
    await expectLimited(await invite(cookie, 'three@example.com'));
    await expectLimited(await invite(cookie, 'one@example.com', current));
    for (const email of ['third@example.com', 'taken@example.com']) {
      await expectLimited(await changeUser(cookie, { email, name: 'Changed' }));
    }
    expect(await listEmailDeliveries()).toHaveLength(before + 10);
    const me = await SELF.fetch(`${BASE}/user`, { headers: authHeaders(cookie) });
    expect(await me.json()).not.toMatchObject({ name: 'Changed' });
    const partners = await SELF.fetch(`${BASE}/partner`, { headers: authHeaders(cookie) });
    expect(await partners.json()).toMatchObject({ watchers: [{ id: current }] });

    // What sends no email still works, and so does everything a day later.
    expect((await changeUser(cookie, { name: 'Changed' })).status).toBe(200);
    await ageTokens(24 * 60 * 60 * 1000);
    expect((await resend(cookie)).status).toBe(204);
  });

  it('keeps its newest confirmation link when another one is refused, and has no limit once confirmed (API-077)', async () => {
    const { cookie } = await unconfirmedAccount();
    // All at once, which must not get past the limit either.
    const results = await Promise.all(Array.from({ length: 15 }, () => resend(cookie)));
    expect(results.filter((res) => res.status === 204)).toHaveLength(9);

    await ageTokens(24 * 60 * 60 * 1000);
    for (let i = 0; i < 10; i++) expect((await resend(cookie)).status).toBe(204);
    await expectLimited(await resend(cookie));
    const token = confirmationTokenFor('unconfirmed@example.com');
    const confirm = await postJson('/email-verification/validate', { token }, cookieOnly(cookie));
    expect(confirm.status).toBe(200);
    for (let i = 0; i < 12; i++) {
      expect((await invite(cookie, `friend${i}@example.com`)).status).toBe(200);
    }
  });

  it('can reset its password, which confirms the email, logs out every browser and keeps its devices and partners (API-012, API-014, API-077)', async () => {
    const { cookie } = await unconfirmedAccount();
    const { cookie: other } = await signupAndGetCookie('other@example.com');
    const device = await createDeviceForUser('unconfirmed@example.com');
    await postJson('/partner', { email: 'other@example.com' }, cookieOnly(cookie));
    const res = await postJson('/password-reset/finalize', {
      token: await requestPasswordResetToken('unconfirmed@example.com'),
      ...(await newPasswordMaterial('unconfirmed@example.com', 'brand-new')),
    });
    expect(res.status).toBe(204);

    const get = (path: string, headers: Record<string, string>) =>
      SELF.fetch(`${BASE}${path}`, { headers });
    expect((await get('/user', authHeaders(cookie))).status).toBe(401);
    expect((await get('/user', authHeaders(other))).status).toBe(200);
    expect((await get('/d/device', bearer(device.refresh_token))).status).toBe(200);

    const again = authHeaders(await loginCookie('unconfirmed@example.com', 'brand-new'));
    expect(await (await get('/user', again)).json()).toMatchObject({ email_verified: true });
    const devices = (await (await get('/device', again)).json()) as { id: string }[];
    expect(devices.map((d) => d.id)).toEqual([device.id]);
    const { watchers } = (await (await get('/partner', again)).json()) as { watchers: unknown[] };
    expect(watchers).toHaveLength(1);
  });

  it('sends invites that say its address is not confirmed, and a confirmed one does not (API-023, API-077)', async () => {
    const { cookie } = await unconfirmedAccount();
    await postJson('/partner', { email: 'friend@example.com' }, cookieOnly(cookie));
    const warned = (await deliveriesOfKind('partner_invite')).at(-1)!;
    expect(warned.text).toContain('unconfirmed@example.com but has not confirmed');

    const { cookie: confirmed } = await signupAndGetCookie('confirmed@example.com');
    await postJson('/partner', { email: 'friend@example.com' }, cookieOnly(confirmed));
    expect((await deliveriesOfKind('partner_invite')).at(-1)!.text).not.toContain('not confirmed');
  });

  it('is confirmed by accepting an invite sent to its address, but not one sent elsewhere (API-025, API-077)', async () => {
    const { cookie: owner } = await signupAndGetCookie('owner@example.com');
    const { cookie } = await unconfirmedAccount();
    const { cookie: elsewhere } = await signupUnconfirmed('elsewhere@example.com');
    const invite = async (from: string, email: string) => {
      await postJson('/partner', { email }, cookieOnly(from));
      const { metadata } = (await deliveriesOfKind('partner_invite')).at(-1)!;
      return (JSON.parse(metadata) as { inviteToken: string }).inviteToken;
    };
    const verified = async (session: string) => {
      const me = await SELF.fetch(`${BASE}/user`, { headers: authHeaders(session) });
      return ((await me.json()) as { email_verified: boolean }).email_verified;
    };

    const forwarded = await invite(owner, 'alias@example.com');
    await postJson('/partner/accept', { token: forwarded }, cookieOnly(elsewhere));
    expect(await verified(elsewhere)).toBe(false);

    const direct = await invite(owner, 'unconfirmed@example.com');
    await postJson('/partner/accept', { token: direct }, cookieOnly(cookie));
    expect(await verified(cookie)).toBe(true);
  });

  it('tells its owner when it was created (API-019)', async () => {
    const { cookie } = await unconfirmedAccount();
    const me = await SELF.fetch(`${BASE}/user`, { headers: authHeaders(cookie) });
    const { created_at } = (await me.json()) as { created_at: number };
    expect(Math.abs(Date.now() - created_at)).toBeLessThan(60_000);
  });
});
