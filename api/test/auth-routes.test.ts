import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fetchMock, SELF, env } from 'cloudflare:test';
import {
  authHeaders,
  BASE,
  TEST_TURNSTILE_TOKEN,
  batchMetadataForm,
  clearDB,
  createDeviceForUser,
  extractTokenFromDelivery,
  latestEmailToken,
  listEmailDeliveries,
  markUserEmailVerified,
  passwordAuthFor,
  passwordSaltFor,
  privateKeyFor,
  publicKeyFor,
  signupAndGetCookie,
  uuidToBytes,
  xwingKeysFor,
} from './helpers';
import { postPasswordReset } from './auth-helpers';
import { installHashServerMock, seedHashState } from './hash-server-mock';
import { CURRENT_HASH_PARAMS, verifyPasswordAuth } from '../src/lib/password';

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
  installHashServerMock();
});

beforeEach(clearDB);

describe('Auth routes', () => {
  it('returns current hash params with no email, and login material in an enumeration-safe shape with one (API-015)', async () => {
    await signupAndGetCookie('alice@example.com', 'correct horse');

    const paramsRes = await SELF.fetch(`${BASE}/user/login-material`);
    expect(paramsRes.status).toBe(200);
    const paramsBody = (await paramsRes.json()) as {
      password_salt?: string;
      params: { salt_length: number };
    };
    expect(paramsBody.password_salt).toBeUndefined();
    expect(paramsBody.params).toMatchObject({
      version: CURRENT_HASH_PARAMS.version,
      algorithm: CURRENT_HASH_PARAMS.algorithm,
      memory_cost_kib: CURRENT_HASH_PARAMS.memory_cost_kib,
      time_cost: CURRENT_HASH_PARAMS.time_cost,
      parallelism: CURRENT_HASH_PARAMS.parallelism,
      salt_length: CURRENT_HASH_PARAMS.salt_length,
      hkdf_hash: CURRENT_HASH_PARAMS.hkdf_hash,
    });

    const existingRes = await SELF.fetch(
      `${BASE}/user/login-material?email=${encodeURIComponent('alice@example.com')}`,
    );
    expect(existingRes.status).toBe(200);
    const existingBody = (await existingRes.json()) as {
      password_salt: string;
      params: { salt_length: number };
    };
    expect(Buffer.from(existingBody.password_salt, 'base64')).toHaveLength(
      CURRENT_HASH_PARAMS.salt_length,
    );

    const unknownRes = await SELF.fetch(
      `${BASE}/user/login-material?email=${encodeURIComponent('nobody@example.com')}`,
    );
    expect(unknownRes.status).toBe(200);
    const unknownBody = (await unknownRes.json()) as {
      password_salt: string;
      params: { salt_length: number };
    };
    expect(Buffer.from(unknownBody.password_salt, 'base64')).toHaveLength(
      CURRENT_HASH_PARAMS.salt_length,
    );
    expect(unknownBody).toHaveProperty('params');
  });

  it('signup-request sends an email with a signup token, and /signup creates a verified user (API-009, API-010)', async () => {
    const password_auth = await passwordAuthFor('client-derived-auth');
    const password_salt = await passwordSaltFor('alice@example.com');
    const pub_key = await publicKeyFor('alice@example.com');
    const priv_key = privateKeyFor('alice@example.com');

    const requestRes = await SELF.fetch(`${BASE}/signup-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', turnstile_token: TEST_TURNSTILE_TOKEN }),
    });
    expect(requestRes.status).toBe(204);

    const deliveries = await listEmailDeliveries();
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      kind: 'email_verification',
      recipient_email: 'alice@example.com',
      status: 'sent',
    });

    const signupToken = await latestEmailToken('signup');
    expect(signupToken?.email).toBe('alice@example.com');
    expect(signupToken?.user_id).toBeNull();

    const verificationToken = extractTokenFromDelivery(deliveries[0]!, 'signup_token');
    expect(verificationToken).toBeTruthy();

    const signupRes = await SELF.fetch(`${BASE}/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        verification_token: verificationToken,
        password_auth,
        password_salt,
        pub_key,
        encrypted_priv_key: priv_key,
        ...(await xwingKeysFor('alice@example.com')),
        name: 'Alice',
      }),
    });
    expect(signupRes.status).toBe(200);
    expect(signupRes.headers.get('set-cookie')).toContain('refresh_token=');

    const signupBody = (await signupRes.json()) as {
      user: { id: string; email: string; email_verified: boolean; name?: string };
    };
    expect(signupBody.user).toMatchObject({
      email: 'alice@example.com',
      email_verified: true,
      name: 'Alice',
    });

    const storedUser = await env.DB.prepare(
      'SELECT id, email_verified, password_hash, password_salt, pub_key, encrypted_priv_key FROM users WHERE email = ?',
    )
      .bind('alice@example.com')
      .first<{
        id: ArrayBuffer;
        email_verified: number;
        password_hash: string;
        password_salt: ArrayBuffer;
        pub_key: ArrayBuffer;
        encrypted_priv_key: ArrayBuffer;
      }>();
    expect(storedUser).toBeTruthy();
    expect(storedUser?.email_verified).toBe(1);
    expect(new Uint8Array(storedUser!.id)).toHaveLength(16);
    expect(
      await verifyPasswordAuth(Buffer.from(password_auth, 'base64'), storedUser!.password_hash),
    ).toBe(true);
    expect(Buffer.from(storedUser!.password_salt).toString('base64')).toBe(password_salt);
    expect(Buffer.from(storedUser!.pub_key).toString('base64')).toBe(pub_key);
    expect(Buffer.from(storedUser!.encrypted_priv_key).toString('base64')).toBe(priv_key);

    const consumedToken = await latestEmailToken('signup');
    expect(consumedToken?.consumed_at).not.toBeNull();
  });

  it('rejects signup with invalid or reused verification token (API-010)', async () => {
    const badRes = await SELF.fetch(`${BASE}/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        verification_token: 'not-a-real-token',
        password_auth: await passwordAuthFor('pw'),
        password_salt: await passwordSaltFor('nope@example.com'),
        pub_key: await publicKeyFor('nope@example.com'),
        encrypted_priv_key: privateKeyFor('nope@example.com'),
        ...(await xwingKeysFor('nope@example.com')),
      }),
    });
    expect(badRes.status).toBe(400);
  });

  it('signup-request for an existing account looks identical to a fresh request but notifies the owner instead (API-009)', async () => {
    await signupAndGetCookie('taken@example.com', 'pw');

    const tokenCountBefore = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM email_tokens WHERE purpose = 'signup' AND email = ?",
    )
      .bind('taken@example.com')
      .first<{ count: number }>();

    const res = await SELF.fetch(`${BASE}/signup-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'taken@example.com', turnstile_token: TEST_TURNSTILE_TOKEN }),
    });
    expect(res.status).toBe(204);

    const deliveries = await listEmailDeliveries();
    const notice = deliveries.find((delivery) => delivery.kind === 'account_exists_notice');
    expect(notice).toMatchObject({
      recipient_email: 'taken@example.com',
      status: 'sent',
    });

    // No new signup token should have been issued for the already-owned email.
    const tokenCountAfter = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM email_tokens WHERE purpose = 'signup' AND email = ?",
    )
      .bind('taken@example.com')
      .first<{ count: number }>();
    expect(tokenCountAfter?.count).toBe(tokenCountBefore?.count);
  });

  it('signup consumes the token and does not leak account existence on a token-redemption race (API-010)', async () => {
    const password_auth = await passwordAuthFor('client-derived-auth');
    const password_salt = await passwordSaltFor('racer@example.com');
    const pub_key = await publicKeyFor('racer@example.com');
    const priv_key = privateKeyFor('racer@example.com');

    const requestRes = await SELF.fetch(`${BASE}/signup-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'racer@example.com', turnstile_token: TEST_TURNSTILE_TOKEN }),
    });
    expect(requestRes.status).toBe(204);

    const deliveries = await listEmailDeliveries();
    const signupDelivery = deliveries.find(
      (delivery) =>
        delivery.kind === 'email_verification' && delivery.recipient_email === 'racer@example.com',
    );
    const verificationToken = extractTokenFromDelivery(signupDelivery!, 'signup_token');

    // Someone else claims the email in the window between /signup-request and /signup.
    await signupAndGetCookie('racer@example.com', 'someone-else');

    const signupRes = await SELF.fetch(`${BASE}/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        verification_token: verificationToken,
        password_auth,
        password_salt,
        pub_key,
        encrypted_priv_key: priv_key,
        ...(await xwingKeysFor('racer@example.com')),
      }),
    });
    expect(signupRes.status).toBe(400);
    expect(await signupRes.json()).toEqual({
      code: 'invalid_token',
      message: 'Invalid or expired verification token. Request a new link and try again.',
      error: 'Invalid or expired verification token. Request a new link and try again.',
    });

    const consumedToken = await latestEmailToken('signup');
    expect(consumedToken?.consumed_at).not.toBeNull();
  });

  it('signup/validate resolves the email for a pending signup token (API-011)', async () => {
    const requestRes = await SELF.fetch(`${BASE}/signup-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'pending@example.com', turnstile_token: TEST_TURNSTILE_TOKEN }),
    });
    expect(requestRes.status).toBe(204);

    const deliveries = await listEmailDeliveries();
    const verificationToken = extractTokenFromDelivery(deliveries[0]!, 'signup_token');

    const validateRes = await SELF.fetch(`${BASE}/signup/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: verificationToken }),
    });
    expect(validateRes.status).toBe(200);
    expect(await validateRes.json()).toEqual({ email: 'pending@example.com' });
  });

  it('signup/validate rejects an invalid, expired, or already-claimed token (API-011)', async () => {
    const badRes = await SELF.fetch(`${BASE}/signup/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'not-a-real-token' }),
    });
    expect(badRes.status).toBe(400);
    expect(await badRes.json()).toEqual({
      code: 'invalid_token',
      message: 'Invalid or expired verification token. Request a new link and try again.',
      error: 'Invalid or expired verification token. Request a new link and try again.',
    });

    const requestRes = await SELF.fetch(`${BASE}/signup-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'claimed@example.com', turnstile_token: TEST_TURNSTILE_TOKEN }),
    });
    expect(requestRes.status).toBe(204);
    const deliveries = await listEmailDeliveries();
    const verificationToken = extractTokenFromDelivery(deliveries[0]!, 'signup_token');

    // Someone else claims the email in the window between /signup-request and /signup/validate.
    await signupAndGetCookie('claimed@example.com', 'someone-else');

    const claimedRes = await SELF.fetch(`${BASE}/signup/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: verificationToken }),
    });
    expect(claimedRes.status).toBe(400);
    expect(await claimedRes.json()).toEqual({
      code: 'invalid_token',
      message: 'Invalid or expired verification token. Request a new link and try again.',
      error: 'Invalid or expired verification token. Request a new link and try again.',
    });
  });

  it('logs in with password_auth and sets a refresh cookie (API-016)', async () => {
    await signupAndGetCookie('bob@example.com', 'pw');

    const loginRes = await SELF.fetch(`${BASE}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'bob@example.com',
        password_auth: await passwordAuthFor('pw'),
      }),
    });
    expect(loginRes.status).toBe(204);
    expect(loginRes.headers.get('set-cookie')).toContain('refresh_token=');

    const badLoginRes = await SELF.fetch(`${BASE}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'bob@example.com',
        password_auth: await passwordAuthFor('wrong'),
      }),
    });
    expect(badLoginRes.status).toBe(401);
  });

  it('sends a reverification email and 403s when logging into an unverified account, and the emailed token verifies it (API-016, API-017)', async () => {
    const { userId } = await signupAndGetCookie('unverified-login@example.com', 'pw');
    await env.DB.prepare('UPDATE users SET email_verified = 0 WHERE id = ?')
      .bind(uuidToBytes(userId))
      .run();

    const loginRes = await SELF.fetch(`${BASE}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'unverified-login@example.com',
        password_auth: await passwordAuthFor('pw'),
      }),
    });
    expect(loginRes.status).toBe(403);
    expect(await loginRes.json()).toEqual({
      code: 'email_unverified',
      message: 'Please verify your email before logging in. A verification email has been sent.',
      error: 'Please verify your email before logging in. A verification email has been sent.',
    });

    const deliveries = await listEmailDeliveries();
    // The signup flow earlier in this test already sent one `email_verification`-kind
    // delivery (the initial signup link); this login attempt sends a second one, so take
    // the most recent match rather than the first.
    const verifyDelivery = [...deliveries]
      .reverse()
      .find(
        (delivery) =>
          delivery.kind === 'email_verification' &&
          delivery.recipient_email === 'unverified-login@example.com',
      );
    expect(verifyDelivery).toBeTruthy();
    const verificationToken = extractTokenFromDelivery(verifyDelivery!, 'token');
    expect(verificationToken).toBeTruthy();

    const verifyRes = await SELF.fetch(`${BASE}/email-verification/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: verificationToken }),
    });
    expect(verifyRes.status).toBe(200);
    expect(await verifyRes.json()).toEqual({
      ok: true,
      email: 'unverified-login@example.com',
      purpose: 'email_verification',
    });
    expect(verifyRes.headers.get('set-cookie')).toContain('refresh_token=');

    const nowVerifiedLoginRes = await SELF.fetch(`${BASE}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'unverified-login@example.com',
        password_auth: await passwordAuthFor('pw'),
      }),
    });
    expect(nowVerifiedLoginRes.status).toBe(204);
  });

  it('stores the timezone sent at signup and falls back to UTC when it is missing or invalid (API-010)', async () => {
    const readTimezone = async (cookie: string) => {
      const res = await SELF.fetch(`${BASE}/user`, { headers: authHeaders(cookie) });
      const body = (await res.json()) as { settings: { timezone: string } };
      return body.settings.timezone;
    };

    const berlin = await signupAndGetCookie(
      'tz-berlin@example.com',
      'pw',
      undefined,
      'Europe/Berlin',
    );
    expect(await readTimezone(berlin.cookie)).toBe('Europe/Berlin');

    const invalid = await signupAndGetCookie('tz-bad@example.com', 'pw', undefined, 'Not/AZone');
    expect(await readTimezone(invalid.cookie)).toBe('UTC');

    const missing = await signupAndGetCookie('tz-none@example.com', 'pw');
    expect(await readTimezone(missing.cookie)).toBe('UTC');
  });

  it('saves a valid timezone sent at login and ignores an invalid one (API-016)', async () => {
    const { cookie } = await signupAndGetCookie('tz-login@example.com', 'pw', undefined, 'UTC');
    const readTimezone = async () => {
      const res = await SELF.fetch(`${BASE}/user`, { headers: authHeaders(cookie) });
      return ((await res.json()) as { settings: { timezone: string } }).settings.timezone;
    };
    const login = async (timezone: string) =>
      SELF.fetch(`${BASE}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'tz-login@example.com',
          password_auth: await passwordAuthFor('pw'),
          timezone,
        }),
      });

    expect((await login('Asia/Tokyo')).status).toBe(204);
    expect(await readTimezone()).toBe('Asia/Tokyo');

    // API-016: the login still succeeds, and the saved timezone is kept.
    expect((await login('Not/AZone')).status).toBe(204);
    expect(await readTimezone()).toBe('Asia/Tokyo');
  });

  it('rejects an invalid timezone in PATCH /user and changes nothing (API-020)', async () => {
    const { cookie } = await signupAndGetCookie('tz-patch@example.com', 'pw', undefined, 'UTC');
    const patch = (settings: Record<string, string>) =>
      SELF.fetch(`${BASE}/user`, {
        method: 'PATCH',
        headers: authHeaders(cookie),
        body: JSON.stringify({ settings }),
      });
    const readSettings = async () => {
      const res = await SELF.fetch(`${BASE}/user`, { headers: authHeaders(cookie) });
      return ((await res.json()) as { settings: Record<string, string> }).settings;
    };

    const bad = await patch({ email_frequency: 'daily', timezone: 'Not/AZone' });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({
      code: 'invalid_request',
      message: 'The request is not valid. Check what you entered and try again.',
      error: 'The request is not valid. Check what you entered and try again.',
    });
    expect(await readSettings()).toMatchObject({ email_frequency: 'weekly', timezone: 'UTC' });

    expect((await patch({ timezone: 'America/Chicago' })).status).toBe(200);
    expect(await readSettings()).toMatchObject({ timezone: 'America/Chicago' });
  });

  it('returns the current user and allows updating profile fields but not key material (API-019, API-020)', async () => {
    const { cookie, userId } = await signupAndGetCookie('carol@example.com', 'pw', 'Carol');

    const originalPubKey = await publicKeyFor('carol@example.com');
    const originalPrivKey = privateKeyFor('carol@example.com');
    const nextPubKey = await publicKeyFor('carol-updated');
    const nextPrivKey = privateKeyFor('carol-updated');

    const patchRes = await SELF.fetch(`${BASE}/user`, {
      method: 'PATCH',
      headers: authHeaders(cookie),
      body: JSON.stringify({
        name: 'Updated Carol',
        pub_key: nextPubKey,
        encrypted_priv_key: nextPrivKey,
      }),
    });
    expect(patchRes.status).toBe(200);

    const getRes = await SELF.fetch(`${BASE}/user`, {
      headers: authHeaders(cookie),
    });
    expect(getRes.status).toBe(200);

    const body = (await getRes.json()) as {
      name: string;
      email_verified: boolean;
      settings: { email_frequency: string; timezone: string };
      pub_key: string;
      encrypted_priv_key: string;
    };
    expect(body.name).toBe('Updated Carol');
    expect(body.email_verified).toBe(true);
    expect(body.settings).toMatchObject({ email_frequency: 'weekly', timezone: 'UTC' });
    // API-020: a web session alone must not be able to swap the key pair.
    expect(body.pub_key).toBe(originalPubKey);
    expect(body.encrypted_priv_key).toBe(originalPrivKey);
    await markUserEmailVerified(userId);
    const updateEmailRes = await SELF.fetch(`${BASE}/user`, {
      method: 'PATCH',
      headers: authHeaders(cookie),
      body: JSON.stringify({ email: 'carol-new@example.com' }),
    });
    expect(updateEmailRes.status).toBe(200);
    expect(await updateEmailRes.json()).toEqual({
      ok: true,
      email_verification_required: true,
      pending_email: 'carol-new@example.com',
    });

    const updatedUserRes = await SELF.fetch(`${BASE}/user`, {
      headers: authHeaders(cookie),
    });
    const updatedBody = (await updatedUserRes.json()) as {
      email: string;
      email_verified: boolean;
      email_bounced_at: number | null;
    };
    expect(updatedBody.email).toBe('carol@example.com');
    expect(updatedBody.email_verified).toBe(true);
    expect(updatedBody.email_bounced_at).toBeNull();

    const updateSettingsRes = await SELF.fetch(`${BASE}/user`, {
      method: 'PATCH',
      headers: authHeaders(cookie),
      body: JSON.stringify({
        settings: { email_frequency: 'weekly' },
      }),
    });
    expect(updateSettingsRes.status).toBe(200);

    const settingsUserRes = await SELF.fetch(`${BASE}/user`, {
      headers: authHeaders(cookie),
    });
    expect(
      (await settingsUserRes.json()) as {
        settings: { email_frequency: string };
      },
    ).toMatchObject({
      settings: { email_frequency: 'weekly' },
    });

    const deliveries = await listEmailDeliveries();
    expect(deliveries.filter((delivery) => delivery.kind === 'email_verification')).toHaveLength(2);
    expect(deliveries[deliveries.length - 1]).toMatchObject({
      kind: 'email_verification',
      recipient_email: 'carol-new@example.com',
      status: 'sent',
    });
    const latestMetadata = JSON.parse(deliveries[deliveries.length - 1]!.metadata) as {
      verifyUrl: string;
    };
    expect(new URL(latestMetadata.verifyUrl).pathname).toBe('/verify-email');
    expect(new URL(latestMetadata.verifyUrl).searchParams.has('token')).toBe(true);

    const latestVerificationToken = await latestEmailToken('email_change');
    expect(latestVerificationToken?.email).toBe('carol-new@example.com');
  });

  it('PATCH /user email change to an in-use address notifies the owner instead of leaking a 409 (API-020)', async () => {
    await signupAndGetCookie('owner@example.com', 'pw');
    const { cookie } = await signupAndGetCookie('requester@example.com', 'pw', 'Requester');

    const patchRes = await SELF.fetch(`${BASE}/user`, {
      method: 'PATCH',
      headers: authHeaders(cookie),
      body: JSON.stringify({ email: 'owner@example.com' }),
    });
    expect(patchRes.status).toBe(200);
    expect(await patchRes.json()).toEqual({
      ok: true,
      email_verification_required: true,
      pending_email: 'owner@example.com',
    });

    const deliveries = await listEmailDeliveries();
    const notice = deliveries.find((delivery) => delivery.kind === 'email_in_use_notice');
    expect(notice).toMatchObject({ recipient_email: 'owner@example.com', status: 'sent' });

    // No email_change token should have been issued for the requester's attempt.
    const tokenCount = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM email_tokens WHERE purpose = 'email_change' AND email = ?",
    )
      .bind('owner@example.com')
      .first<{ count: number }>();
    expect(tokenCount?.count).toBe(0);

    const requesterRes = await SELF.fetch(`${BASE}/user`, {
      headers: authHeaders(cookie),
    });
    expect((await requesterRes.json()) as { email: string }).toMatchObject({
      email: 'requester@example.com',
    });
  });

  it('verifies email-change tokens and sets a new session cookie (API-017)', async () => {
    const { cookie, userId } = await signupAndGetCookie('verifyme@example.com', 'pw', 'Verify Me');

    const updateEmailRes = await SELF.fetch(`${BASE}/user`, {
      method: 'PATCH',
      headers: authHeaders(cookie),
      body: JSON.stringify({ email: 'verifyme-new@example.com' }),
    });
    expect(updateEmailRes.status).toBe(200);
    expect(await updateEmailRes.json()).toMatchObject({
      ok: true,
      email_verification_required: true,
      pending_email: 'verifyme-new@example.com',
    });

    const preChangeVerifyUserRes = await SELF.fetch(`${BASE}/user`, {
      headers: authHeaders(cookie),
    });
    expect(await preChangeVerifyUserRes.json()).toMatchObject({
      email: 'verifyme@example.com',
      email_verified: true,
    });

    const latestDelivery = (await listEmailDeliveries()).at(-1);
    const emailChangeToken = latestDelivery
      ? extractTokenFromDelivery(latestDelivery, 'token')
      : null;
    expect(emailChangeToken).toBeTruthy();

    const verifyChangeRes = await SELF.fetch(`${BASE}/email-verification/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: emailChangeToken }),
    });
    expect(verifyChangeRes.status).toBe(200);
    expect(verifyChangeRes.headers.get('set-cookie')).toContain('refresh_token=');

    const verifyChangeBody = (await verifyChangeRes.json()) as {
      ok: boolean;
      email: string;
      purpose: string;
    };
    expect(verifyChangeBody).toMatchObject({
      ok: true,
      email: 'verifyme-new@example.com',
      purpose: 'email_change',
    });

    const newCookie = (verifyChangeRes.headers.get('set-cookie') ?? '').match(
      /refresh_token=([^;]+)/,
    )?.[1];
    expect(newCookie).toBeTruthy();

    const userRes = await SELF.fetch(`${BASE}/user`, {
      headers: authHeaders(newCookie!),
    });
    const userBody = (await userRes.json()) as {
      id: string;
      email: string;
      email_verified: boolean;
    };
    expect(userBody).toMatchObject({
      email: 'verifyme-new@example.com',
      email_verified: true,
    });
    void userId;
  });

  it('requires matching email confirmation and permanently deletes the account with cascaded D1 cleanup (API-021)', async () => {
    const { cookie, userId } = await signupAndGetCookie('delete-me@example.com', 'pw', 'Delete Me');
    const device = await createDeviceForUser('delete-me@example.com', 'pw', 'Phone', 'ios');

    // Simulates the client having already uploaded a hash directly to the (mocked)
    // hash server — the API itself never POSTs there, so there's no request to make.
    seedHashState(device.id, { hash: '09'.repeat(32), seq: 1, last_received: 500 });

    const form = batchMetadataForm({
      start_time: 1710000000000,
      end_time: 1710003600000,
      access_keys: { [userId]: Buffer.from('owner-envelope').toString('base64') },
      file: new File([new Uint8Array([4, 5, 6])], 'batch.enc'),
    });
    const batchRes = await SELF.fetch(`${BASE}/d/batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${device.refresh_token}` },
      body: form,
    });
    expect(batchRes.status).toBe(200);
    const batch = (await batchRes.json()) as { id: string; url: string };

    expect(await env.BUCKET.head(batch.url.replace(`${env.R2_URL}/`, ''))).toBeTruthy();

    const badDeleteRes = await SELF.fetch(
      `${BASE}/user?confirm_email=${encodeURIComponent('wrong@example.com')}`,
      {
        method: 'DELETE',
        headers: authHeaders(cookie),
      },
    );
    expect(badDeleteRes.status).toBe(400);

    const deleteRes = await SELF.fetch(
      `${BASE}/user?confirm_email=${encodeURIComponent('delete-me@example.com')}`,
      {
        method: 'DELETE',
        headers: authHeaders(cookie),
      },
    );
    expect(deleteRes.status).toBe(204);
    expect(deleteRes.headers.get('set-cookie')).toContain('refresh_token=');

    expect(
      await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(uuidToBytes(userId)).first(),
    ).toBeNull();
    expect(
      await env.DB.prepare('SELECT id FROM devices WHERE id = ?')
        .bind(uuidToBytes(device.id))
        .first(),
    ).toBeNull();
    expect(
      await env.DB.prepare('SELECT id FROM batches WHERE id = ?')
        .bind(uuidToBytes(batch.id))
        .first(),
    ).toBeNull();

    expect(
      await env.DB.prepare('SELECT COUNT(*) AS count FROM user_sessions WHERE user_id = ?')
        .bind(uuidToBytes(userId))
        .first<{ count: number }>(),
    ).toMatchObject({ count: 0 });
    expect(
      await env.DB.prepare('SELECT COUNT(*) AS count FROM email_tokens WHERE user_id = ?')
        .bind(uuidToBytes(userId))
        .first<{ count: number }>(),
    ).toMatchObject({ count: 0 });
    expect(
      await env.DB.prepare('SELECT COUNT(*) AS count FROM device_sessions WHERE device_id = ?')
        .bind(uuidToBytes(device.id))
        .first<{ count: number }>(),
    ).toMatchObject({ count: 0 });
    // R2 batch blobs are no longer deleted inline on account deletion — they age
    // out via the bucket lifecycle rule independent of the D1 row/account lifetime.
    expect(await env.BUCKET.head(batch.url.replace(`${env.R2_URL}/`, ''))).toBeTruthy();
  });

  it('requests and applies password resets with new auth material and keypair bytes (API-012, API-013, API-014)', async () => {
    const { userId } = await signupAndGetCookie('reset@example.com', 'old-password', 'Reset User');
    await markUserEmailVerified(userId);

    const requestRes = await postPasswordReset('reset@example.com');
    expect(requestRes.status).toBe(204);

    const deliveries = await listEmailDeliveries();
    const resetDelivery = deliveries.find((delivery) => delivery.kind === 'password_reset');
    expect(resetDelivery?.recipient_email).toBe('reset@example.com');
    const resetMetadata = JSON.parse(resetDelivery!.metadata) as { resetUrl: string };
    const resetToken = new URL(resetMetadata.resetUrl).searchParams.get('token');

    const validateRes = await SELF.fetch(`${BASE}/password-reset/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: resetToken }),
    });
    expect(validateRes.status).toBe(200);
    expect(await validateRes.json()).toEqual({
      ok: true,
      email: 'reset@example.com',
    });

    const newPasswordAuth = await passwordAuthFor('new-password');
    const newPasswordSalt = await passwordSaltFor('reset@example.com:new');
    const newPubKey = await publicKeyFor('reset@example.com:new');
    const newPrivKey = privateKeyFor('reset@example.com:new');

    const resetRes = await SELF.fetch(`${BASE}/password-reset/finalize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: resetToken,
        password_auth: newPasswordAuth,
        password_salt: newPasswordSalt,
        pub_key: newPubKey,
        encrypted_priv_key: newPrivKey,
        ...(await xwingKeysFor('reset@example.com:new')),
      }),
    });
    expect(resetRes.status).toBe(204);

    const storedUser = await env.DB.prepare(
      'SELECT password_hash, password_salt, pub_key, encrypted_priv_key FROM users WHERE email = ?',
    )
      .bind('reset@example.com')
      .first<{
        password_hash: string;
        password_salt: ArrayBuffer;
        pub_key: ArrayBuffer;
        encrypted_priv_key: ArrayBuffer;
      }>();
    expect(storedUser).toBeTruthy();
    expect(
      await verifyPasswordAuth(Buffer.from(newPasswordAuth, 'base64'), storedUser!.password_hash),
    ).toBe(true);
    expect(Buffer.from(storedUser!.password_salt).toString('base64')).toBe(newPasswordSalt);
    expect(Buffer.from(storedUser!.pub_key).toString('base64')).toBe(newPubKey);
    expect(Buffer.from(storedUser!.encrypted_priv_key).toString('base64')).toBe(newPrivKey);
  });

  describe('POST /user/password (API-050)', () => {
    async function changePassword(cookie: string, body: Record<string, unknown>) {
      return SELF.fetch(`${BASE}/user/password`, {
        method: 'POST',
        headers: authHeaders(cookie),
        body: JSON.stringify(body),
      });
    }

    async function loginCookie(email: string, password: string) {
      const res = await SELF.fetch(`${BASE}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password_auth: await passwordAuthFor(password) }),
      });
      expect(res.status).toBe(204);
      return (res.headers.get('set-cookie') ?? '').match(/refresh_token=([^;]+)/)![1]!;
    }

    it('swaps password and wrapped private key, keeps pub_key, and revokes only other web sessions', async () => {
      const email = 'changer@example.com';
      const { cookie, userId } = await signupAndGetCookie(email, 'old-password', 'Changer');
      const otherCookie = await loginCookie(email, 'old-password');
      const device = await createDeviceForUser(email, 'old-password', 'Laptop', 'linux');

      await postPasswordReset(email);
      const pendingReset = await latestEmailToken('password_reset');
      expect(pendingReset?.consumed_at).toBeNull();

      const newPasswordAuth = await passwordAuthFor('new-password');
      const newSalt = await passwordSaltFor(`${email}:new`);
      const rewrappedPrivKey = privateKeyFor(`${email}:rewrapped`);

      const res = await changePassword(cookie, {
        current_password_auth: await passwordAuthFor('old-password'),
        password_auth: newPasswordAuth,
        password_salt: newSalt,
        encrypted_priv_key: rewrappedPrivKey,
        encrypted_xwing_priv_key: (await xwingKeysFor(`${email}:rewrapped`))
          .encrypted_xwing_priv_key,
      });
      expect(res.status).toBe(204);

      const stored = await env.DB.prepare(
        'SELECT password_hash, password_salt, pub_key, encrypted_priv_key FROM users WHERE id = ?',
      )
        .bind(uuidToBytes(userId))
        .first<{
          password_hash: string;
          password_salt: ArrayBuffer;
          pub_key: ArrayBuffer;
          encrypted_priv_key: ArrayBuffer;
        }>();
      expect(
        await verifyPasswordAuth(Buffer.from(newPasswordAuth, 'base64'), stored!.password_hash),
      ).toBe(true);
      expect(Buffer.from(stored!.password_salt).toString('base64')).toBe(newSalt);
      expect(Buffer.from(stored!.pub_key).toString('base64')).toBe(await publicKeyFor(email));
      expect(Buffer.from(stored!.encrypted_priv_key).toString('base64')).toBe(rewrappedPrivKey);

      // The requesting session survives; the other browser is logged out.
      expect((await SELF.fetch(`${BASE}/user`, { headers: authHeaders(cookie) })).status).toBe(200);
      expect((await SELF.fetch(`${BASE}/user`, { headers: authHeaders(otherCookie) })).status).toBe(
        401,
      );

      // Devices keep monitoring.
      expect(
        (
          await SELF.fetch(`${BASE}/d/device`, {
            headers: { Authorization: `Bearer ${device.refresh_token}` },
          })
        ).status,
      ).toBe(200);

      // A reset link issued before the change no longer works.
      expect(
        (
          await env.DB.prepare('SELECT consumed_at FROM email_tokens WHERE id = ?')
            .bind(uuidToBytes(pendingReset!.id))
            .first<{ consumed_at: number | null }>()
        )?.consumed_at,
      ).not.toBeNull();

      // Only the new password logs in.
      const oldLogin = await SELF.fetch(`${BASE}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password_auth: await passwordAuthFor('old-password') }),
      });
      expect(oldLogin.status).toBe(401);
      await loginCookie(email, 'new-password');

      const notice = (await listEmailDeliveries()).find((d) => d.kind === 'password_changed');
      expect(notice).toMatchObject({ recipient_email: email, status: 'sent' });
    });

    it('rejects a wrong current password without changing anything', async () => {
      const email = 'wrong-current@example.com';
      const { cookie } = await signupAndGetCookie(email, 'old-password');
      const otherCookie = await loginCookie(email, 'old-password');

      const res = await changePassword(cookie, {
        current_password_auth: await passwordAuthFor('not-my-password'),
        password_auth: await passwordAuthFor('new-password'),
        password_salt: await passwordSaltFor(`${email}:new`),
        encrypted_priv_key: privateKeyFor(`${email}:rewrapped`),
        encrypted_xwing_priv_key: (await xwingKeysFor(`${email}:rewrapped`))
          .encrypted_xwing_priv_key,
      });
      expect(res.status).toBe(403);

      await loginCookie(email, 'old-password');
      expect((await SELF.fetch(`${BASE}/user`, { headers: authHeaders(otherCookie) })).status).toBe(
        200,
      );
      expect((await listEmailDeliveries()).some((d) => d.kind === 'password_changed')).toBe(false);
    });

    it('requires a web session and well-formed key material', async () => {
      const email = 'shape@example.com';
      const { cookie } = await signupAndGetCookie(email, 'old-password');
      const valid = {
        current_password_auth: await passwordAuthFor('old-password'),
        password_auth: await passwordAuthFor('new-password'),
        password_salt: await passwordSaltFor(`${email}:new`),
        encrypted_priv_key: privateKeyFor(`${email}:rewrapped`),
        encrypted_xwing_priv_key: (await xwingKeysFor(`${email}:rewrapped`))
          .encrypted_xwing_priv_key,
      };

      const unauthenticated = await SELF.fetch(`${BASE}/user/password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(valid),
      });
      expect(unauthenticated.status).toBe(401);

      const shortSalt = await changePassword(cookie, {
        ...valid,
        password_salt: Buffer.from('short').toString('base64'),
      });
      expect(shortSalt.status).toBe(400);

      const missingKey = await changePassword(cookie, { ...valid, encrypted_priv_key: undefined });
      expect(missingKey.status).toBe(400);
    });
  });

  it('rejects an unprefixed or wrong-purpose refresh token before touching the session table (API-003)', async () => {
    const unprefixedRes = await SELF.fetch(`${BASE}/user`, {
      headers: authHeaders('not-a-prefixed-token'),
    });
    expect(unprefixedRes.status).toBe(401);

    const { id: deviceRefreshToken } = await (async () => {
      await signupAndGetCookie('device-owner@example.com', 'pw');
      const device = await createDeviceForUser('device-owner@example.com', 'pw', 'Laptop', 'linux');
      return { id: device.refresh_token };
    })();

    // A device_session token (dst_...) presented as a web session (wst_...) must
    // be rejected on prefix alone, without a session-table lookup.
    const wrongPurposeRes = await SELF.fetch(`${BASE}/user`, {
      headers: authHeaders(deviceRefreshToken),
    });
    expect(wrongPurposeRes.status).toBe(401);
  });
});
