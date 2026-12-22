import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { pruneExpiredPasskeyChallenges } from '../src/lib/retention';
import { addPasskey } from '../src/lib/db';
import {
  BASE,
  clearDB,
  extractTokenFromDelivery,
  listEmailDeliveries,
  passwordAuthFor,
  passwordSaltFor,
  signupAndGetCookie,
  signupFieldsFor,
} from './helpers';
import {
  cookieOnly,
  newPasswordMaterial,
  requestPasswordResetToken,
  sendWithRequestInBetween,
} from './auth-helpers';
import {
  GOOGLE_AAGUID,
  SoftPasskey,
  addPasskeyBody,
  appOrigin,
  base64url,
  challenge,
  cookieFrom,
  passkeyCheck,
  passkeySignupBody,
  postJson,
  request,
  signUpWithPasskey,
  useNewClientIp,
} from './passkey-helpers';

beforeEach(async () => {
  useNewClientIp();
  await clearDB();
});

type UserBody = {
  id: string;
  has_password: boolean;
  encrypted_priv_key?: string;
  passkeys: {
    id: string;
    credential_id: string;
    name: string;
    created_at: number;
    last_used_at: number | null;
    backed_up: boolean;
    encrypted_priv_key: string;
    encrypted_xwing_priv_key?: string;
  }[];
};

async function getUser(cookie: string) {
  const res = await request('GET', '/user', undefined, cookie);
  expect(res.status).toBe(200);
  return (await res.json()) as UserBody;
}

async function loginWithPasskey(passkey: SoftPasskey, overrides = {}) {
  const options = await challenge('login');
  return postJson('/login', { passkey: { credential: await passkey.get(options, overrides) } });
}

async function codeOf(res: Response) {
  return ((await res.json()) as { code: string }).code;
}

describe('POST /passkey/challenge (API-084)', () => {
  it('gives sign-up options for a new user ID, labelled with the email (API-084)', async () => {
    const options = await challenge('signup', { email: 'New@Example.com', name: 'Sam' });
    const { rpId } = appOrigin();
    const raw = options as unknown as {
      rp: { id: string };
      user: { id: string; name: string; displayName: string };
      authenticatorSelection: { residentKey: string; userVerification: string };
      attestation: string;
    };
    expect(raw.rp.id).toBe(rpId);
    expect(raw.user.name).toBe('new@example.com');
    expect(raw.user.displayName).toBe('Sam');
    expect(Buffer.from(raw.user.id, 'base64url')).toHaveLength(16);
    expect(raw.authenticatorSelection).toMatchObject({
      residentKey: 'required',
      userVerification: 'required',
    });
    expect(Buffer.from(options.challenge, 'base64url').length).toBeGreaterThanOrEqual(32);
  });

  it('needs an email to sign up (API-084)', async () => {
    const res = await postJson('/passkey/challenge', { purpose: 'signup' });
    expect(res.status).toBe(400);
  });

  it('gives login options that let the browser offer any passkey (API-084)', async () => {
    const options = (await challenge('login')) as unknown as {
      allowCredentials?: unknown[];
      userVerification: string;
    };
    expect(options.allowCredentials ?? []).toEqual([]);
    expect(options.userVerification).toBe('required');
  });

  it('needs a web session to add a passkey or check one (API-084)', async () => {
    for (const purpose of ['add', 'reauth']) {
      const res = await postJson('/passkey/challenge', { purpose });
      expect(res.status).toBe(401);
      expect(await codeOf(res)).toBe('invalid_session');
    }
  });

  it("excludes the account's passkeys when adding, and lists only them to check one (API-084)", async () => {
    const { passkey, cookie } = await signUpWithPasskey('owner@example.com');
    await signUpWithPasskey('other@example.com');

    const add = (await challenge('add', { cookie })) as unknown as {
      excludeCredentials: { id: string }[];
    };
    expect(add.excludeCredentials.map((c) => c.id)).toEqual([passkey.id]);

    const reauth = (await challenge('reauth', { cookie })) as unknown as {
      allowCredentials: { id: string }[];
    };
    expect(reauth.allowCredentials.map((c) => c.id)).toEqual([passkey.id]);
  });

  it('refuses to check a passkey on an account with none (API-084)', async () => {
    const { cookie } = await signupAndGetCookie('plain@example.com');
    const res = await postJson('/passkey/challenge', { purpose: 'reauth' }, cookie);
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe('no_passkeys');
  });

  it('deletes expired challenges in the hourly cleanup (API-084)', async () => {
    await challenge('login');
    await challenge('login');
    const count = async () =>
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM passkey_challenges').first<{ n: number }>())!
        .n;
    expect(await count()).toBe(2);
    await pruneExpiredPasskeyChallenges(env, Date.now());
    expect(await count()).toBe(2);
    await pruneExpiredPasskeyChallenges(env, Date.now() + 5 * 60 * 1000 + 1);
    expect(await count()).toBe(0);
  });
});

describe('Signing up with a passkey (API-010, API-083)', () => {
  it('makes an account with no password, under the user ID the challenge reserved (API-010, API-083)', async () => {
    const passkey = new SoftPasskey();
    const options = await challenge('signup', { email: 'pk@example.com' });
    const res = await postJson(
      '/signup',
      await passkeySignupBody('pk@example.com', await passkey.create(options)),
    );
    expect(res.status).toBe(200);
    const { user } = (await res.json()) as { user: { id: string; email_verified: boolean } };
    expect(Buffer.from(options.user.id, 'base64url').toString('hex')).toBe(
      user.id.replace(/-/g, ''),
    );
    expect(user.email_verified).toBe(false);

    const me = await getUser(cookieFrom(res)!);
    expect(me.has_password).toBe(false);
    expect(me.encrypted_priv_key).toBeUndefined();
    expect(me.passkeys).toHaveLength(1);
    expect(me.passkeys[0]).toMatchObject({
      credential_id: passkey.id,
      name: 'Passkey',
      backed_up: true,
      last_used_at: null,
      encrypted_priv_key: Buffer.from('passkey-priv:pk@example.com').toString('base64'),
      encrypted_xwing_priv_key: Buffer.from('passkey-xwing-priv:pk@example.com').toString('base64'),
    });
  });

  it('names the passkey after a well-known provider, or as the client asks (API-085)', async () => {
    const google = new SoftPasskey({ aaguid: GOOGLE_AAGUID });
    const { cookie } = await signUpWithPasskey('g@example.com', google);
    expect((await getUser(cookie)).passkeys[0]!.name).toBe('Google Password Manager');

    const named = new SoftPasskey();
    const options = await challenge('signup', { email: 'n@example.com' });
    const body = await passkeySignupBody('n@example.com', await named.create(options));
    body.passkey = { ...body.passkey, name: ' Work laptop ' } as typeof body.passkey;
    const res = await postJson('/signup', body);
    expect((await getUser(cookieFrom(res)!)).passkeys[0]!.name).toBe('Work laptop');
  });

  it('refuses both a password and a passkey, or neither (API-010)', async () => {
    const passkey = new SoftPasskey();
    const options = await challenge('signup', { email: 'both@example.com' });
    const both = await postJson('/signup', {
      ...(await passkeySignupBody('both@example.com', await passkey.create(options))),
      ...(await signupFieldsFor('both@example.com')),
    });
    expect(both.status).toBe(400);

    const neither = await passkeySignupBody('both@example.com', {});
    delete (neither as Partial<typeof neither>).passkey;
    expect((await postJson('/signup', neither)).status).toBe(400);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first('n')).toBe(0);
  });

  it('refuses a challenge used twice, issued for another purpose, or expired (API-010, API-083)', async () => {
    const options = await challenge('signup', { email: 'once@example.com' });
    const first = new SoftPasskey();
    expect(
      (
        await postJson(
          '/signup',
          await passkeySignupBody('once@example.com', await first.create(options)),
        )
      ).status,
    ).toBe(200);
    const again = await postJson(
      '/signup',
      await passkeySignupBody('twice@example.com', await new SoftPasskey().create(options)),
    );
    expect(again.status).toBe(400);
    expect(await codeOf(again)).toBe('passkey_invalid');

    const loginOptions = await challenge('login');
    const wrongPurpose = await postJson(
      '/signup',
      await passkeySignupBody(
        'purpose@example.com',
        await new SoftPasskey().create({ ...options, challenge: loginOptions.challenge }),
      ),
    );
    expect(await codeOf(wrongPurpose)).toBe('passkey_invalid');

    const stale = await challenge('signup', { email: 'stale@example.com' });
    await env.DB.prepare('UPDATE passkey_challenges SET expires_at = ?')
      .bind(Date.now() - 1)
      .run();
    const expired = await postJson(
      '/signup',
      await passkeySignupBody('stale@example.com', await new SoftPasskey().create(stale)),
    );
    expect(await codeOf(expired)).toBe('passkey_invalid');
  });

  it('refuses a passkey made for another site (API-083)', async () => {
    const options = await challenge('signup', { email: 'site@example.com' });
    const res = await postJson(
      '/signup',
      await passkeySignupBody(
        'site@example.com',
        await new SoftPasskey().create(options, { origin: 'https://evil.example' }),
      ),
    );
    expect(res.status).toBe(400);
    expect(await codeOf(res)).toBe('passkey_invalid');
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first('n')).toBe(0);
  });

  it('refuses a new passkey for another relying party, or made without user verification (API-083)', async () => {
    for (const overrides of [{ rpId: 'evil.example' }, { userVerified: false }]) {
      const options = await challenge('signup', { email: 'checks@example.com' });
      const res = await postJson(
        '/signup',
        await passkeySignupBody(
          'checks@example.com',
          await new SoftPasskey().create(options, overrides),
        ),
      );
      expect(res.status).toBe(400);
      expect(await codeOf(res)).toBe('passkey_invalid');
    }
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first('n')).toBe(0);
  });

  it('answers account_exists for a taken address without using the challenge (API-010)', async () => {
    await signupAndGetCookie('taken@example.com');
    const options = await challenge('signup', { email: 'taken@example.com' });
    const credential = await new SoftPasskey().create(options);
    const res = await postJson('/signup', await passkeySignupBody('taken@example.com', credential));
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe('account_exists');
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM passkeys').first('n')).toBe(0);
  });

  it('creates nothing when the credential is already stored (API-010, API-083)', async () => {
    const { passkey } = await signUpWithPasskey('first@example.com');
    const options = await challenge('signup', { email: 'second@example.com' });
    const res = await postJson(
      '/signup',
      await passkeySignupBody('second@example.com', await passkey.create(options)),
    );
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe('passkey_exists');
    expect(
      await env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE email = ?')
        .bind('second@example.com')
        .first('n'),
    ).toBe(0);
  });

  it('answers login-material for an account with no password as for any other (API-015, API-083)', async () => {
    await signUpWithPasskey('salt@example.com');
    const get = async () => {
      const res = await request('GET', '/user/login-material?email=salt@example.com');
      return ((await res.json()) as { password_salt: string }).password_salt;
    };
    const salt = await get();
    expect(Buffer.from(salt, 'base64')).toHaveLength(16);
    expect(await get()).toBe(salt);
  });
});

describe('Logging in with a passkey (API-016, API-083)', () => {
  it('signs in with no email, and records when the passkey was used (API-016)', async () => {
    const { passkey } = await signUpWithPasskey('login@example.com');
    const res = await loginWithPasskey(passkey);
    expect(res.status).toBe(204);
    const me = await getUser(cookieFrom(res)!);
    expect(me.passkeys[0]!.last_used_at).toBeGreaterThan(0);
  });

  it('refuses an unknown passkey, another site, or a reused challenge with invalid_credentials (API-016, API-083)', async () => {
    const { passkey } = await signUpWithPasskey('refuse@example.com');

    const unknown = await loginWithPasskey(new SoftPasskey());
    expect(unknown.status).toBe(401);
    expect(await codeOf(unknown)).toBe('invalid_credentials');

    const otherSite = await loginWithPasskey(passkey, { origin: 'https://evil.example' });
    expect(otherSite.status).toBe(401);

    const options = await challenge('login');
    const credential = await passkey.get(options);
    expect((await postJson('/login', { passkey: { credential } })).status).toBe(204);
    const replay = await postJson('/login', { passkey: { credential } });
    expect(replay.status).toBe(401);
    expect(await codeOf(replay)).toBe('invalid_credentials');
  });

  // Each of these differs from a login that works in one way only, so that nothing else refuses it.
  it.each([
    ['a signature from another key', () => ({ signedBy: new SoftPasskey() })],
    ['another relying party', () => ({ rpId: 'evil.example' })],
    ['no user verification', () => ({ userVerified: false })],
  ])('refuses a login with %s (API-083)', async (_, overrides) => {
    const { passkey } = await signUpWithPasskey('forged@example.com');
    const res = await loginWithPasskey(passkey, overrides());
    expect(res.status).toBe(401);
    expect(await codeOf(res)).toBe('invalid_credentials');
    expect(cookieFrom(res)).toBeUndefined();
    expect((await loginWithPasskey(passkey)).status).toBe(204);
  });

  it('refuses a passkey whose user handle names another account (API-083)', async () => {
    const { passkey } = await signUpWithPasskey('handle@example.com');
    const res = await loginWithPasskey(passkey, { userHandle: base64url(new Uint8Array(16)) });
    expect(res.status).toBe(401);
  });

  it('refuses a signature counter that went backwards, unless both are zero (API-083)', async () => {
    const counting = new SoftPasskey({ counter: 5 });
    await signUpWithPasskey('count@example.com', counting);
    expect((await loginWithPasskey(counting)).status).toBe(204);
    expect((await loginWithPasskey(counting, { counter: 3 })).status).toBe(401);

    const synced = new SoftPasskey();
    await signUpWithPasskey('zero@example.com', synced);
    expect((await loginWithPasskey(synced)).status).toBe(204);
    expect((await loginWithPasskey(synced)).status).toBe(204);
  });

  it('refuses a login with both a password and a passkey, or a check meant for re-authentication (API-016)', async () => {
    const { passkey, cookie } = await signUpWithPasskey('mixed@example.com');
    const options = await challenge('login');
    const both = await postJson('/login', {
      email: 'mixed@example.com',
      password_auth: await passwordAuthFor('password123'),
      passkey: { credential: await passkey.get(options) },
    });
    expect(both.status).toBe(400);

    const reauth = await challenge('reauth', { cookie });
    const wrongPurpose = await postJson('/login', {
      passkey: { credential: await passkey.get(reauth) },
    });
    expect(wrongPurpose.status).toBe(401);
  });

  it('never takes a password for an account that has none (API-083)', async () => {
    await signUpWithPasskey('nopass@example.com');
    const res = await postJson('/login', {
      email: 'nopass@example.com',
      password_auth: await passwordAuthFor(''),
    });
    expect(res.status).toBe(401);
  });
});

describe('Changing the email of an account with passkeys (API-020)', () => {
  const EMAIL = 'mover@example.com';
  const NEW_EMAIL = 'moved@example.com';
  const changeEmail = (cookie: string, proof: object) =>
    request('PATCH', '/user', { email: NEW_EMAIL, ...proof }, cookie);
  const linkSent = async () => {
    const sent = (await listEmailDeliveries()).filter((d) => d.recipient_email === NEW_EMAIL);
    return sent.length ? extractTokenFromDelivery(sent.at(-1)!, 'token') : null;
  };
  const jsonRequest = (method: string, path: string, body: unknown, cookie?: string) =>
    new Request(`${BASE}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(cookie ? cookieOnly(cookie) : {}) },
      body: JSON.stringify(body),
    });
  const resetPassword = async () =>
    postJson('/password-reset/finalize', {
      token: await requestPasswordResetToken(EMAIL),
      ...(await newPasswordMaterial(EMAIL, 'brand-new')),
    });

  it('takes a passkey in place of the password, and nothing less (API-020)', async () => {
    const { passkey, cookie } = await signUpWithPasskey(EMAIL);
    const loginCheck = {
      passkey_check: { credential: await passkey.get(await challenge('login')) },
    };
    const strangers = await signUpWithPasskey('stranger@example.com');
    const check = await passkeyCheck(cookie, passkey);
    for (const proof of [
      {},
      { current_password_auth: await passwordAuthFor('') },
      loginCheck,
      await passkeyCheck(strangers.cookie, strangers.passkey),
      { ...check, current_password_auth: await passwordAuthFor('password123') },
    ]) {
      const res = await changeEmail(cookie, proof);
      expect(res.status).toBe(403);
      expect(await codeOf(res)).toBe('incorrect_password');
    }
    expect(await linkSent()).toBeNull();

    expect((await changeEmail(cookie, check)).status).toBe(200);
    const token = await linkSent();
    expect((await postJson('/email-verification/validate', { token })).status).toBe(200);
    expect((await getUser(cookie)).email).toBe(NEW_EMAIL);

    // Each check works once.
    const again = { email: 'third@example.com', ...check };
    expect((await request('PATCH', '/user', again, cookie)).status).toBe(403);
  });

  it('issues no link if the account is reset after the passkey was checked (API-020)', async () => {
    const { passkey, cookie } = await signUpWithPasskey(EMAIL);
    const body = { email: NEW_EMAIL, ...(await passkeyCheck(cookie, passkey)) };
    const res = await sendWithRequestInBetween(
      jsonRequest('PATCH', '/user', body, cookie),
      /INSERT INTO email_tokens/,
      async () => expect((await resetPassword()).status).toBe(204),
    );
    expect(res.status).toBe(403);
    expect(await linkSent()).toBeNull();
  });

  it('a passkey login starts no session if the account is reset after the check (API-016)', async () => {
    const { passkey } = await signUpWithPasskey(EMAIL);
    const credential = await passkey.get(await challenge('login'));
    const res = await sendWithRequestInBetween(
      jsonRequest('POST', '/login', { passkey: { credential } }),
      /INSERT INTO user_sessions/,
      async () => expect((await resetPassword()).status).toBe(204),
    );
    expect(res.status).toBe(401);
    expect(cookieFrom(res)).toBeUndefined();
  });

  it.each([
    ['PATCH', '/user', /INSERT INTO email_tokens/],
    ['POST', '/user/password', /UPDATE users\s+SET password_hash/],
    ['POST', '/passkey', /INSERT INTO passkeys/],
  ])(
    'refuses %s %s if its passkey is removed after the check (API-020, API-050, API-085)',
    async (method, path, write) => {
      const { passkey: thiefs, cookie } = await signUpWithPasskey(EMAIL);
      const owners = new SoftPasskey();
      const proof = await passkeyCheck(cookie, thiefs);
      await postJson('/passkey', await addPasskeyBody(cookie, owners, proof), cookie);
      const { id } = (await getUser(cookie)).passkeys.find((p) => p.credential_id === thiefs.id)!;
      const ownersCookie = cookieFrom(await loginWithPasskey(owners))!;

      const check = await passkeyCheck(cookie, thiefs);
      const added = new SoftPasskey();
      const { password_auth, password_salt, encrypted_priv_key, encrypted_xwing_priv_key } =
        await newPasswordMaterial(EMAIL, 'the-thiefs');
      const bodies: Record<string, object> = {
        '/user': { email: NEW_EMAIL, ...check },
        '/user/password': {
          ...{ password_auth, password_salt, encrypted_priv_key, encrypted_xwing_priv_key },
          ...check,
        },
        '/passkey': await addPasskeyBody(cookie, added, check),
      };
      const res = await sendWithRequestInBetween(
        jsonRequest(method, path, bodies[path], cookie),
        write,
        async () => {
          const removed = await request('DELETE', `/passkey/${id}`, undefined, ownersCookie);
          expect(removed.status).toBe(204);
        },
      );
      expect(res.status).toBe(403);
      expect(await linkSent()).toBeNull();
      const me = await getUser(ownersCookie);
      expect(me).toMatchObject({ email: EMAIL, has_password: false });
      expect(me.passkeys.map((p) => p.credential_id)).toEqual([owners.id]);
    },
  );

  it('says that the passkey failed, not the password, to an account with none (API-020)', async () => {
    const { passkey, cookie } = await signUpWithPasskey(EMAIL);
    const used = await passkeyCheck(cookie, passkey);
    expect((await changeEmail(cookie, used)).status).toBe(200);
    const again = await changeEmail(cookie, used);
    expect(again.status).toBe(403);
    expect(await again.json()).toMatchObject({
      code: 'incorrect_password',
      error: 'Your passkey could not be checked. Try again.',
    });
  });

  it('removes a passkey together with the sessions and links it could leave, or not at all (API-087)', async () => {
    const { passkey, cookie } = await signUpWithPasskey(EMAIL);
    const second = new SoftPasskey();
    const proof = await passkeyCheck(cookie, passkey);
    await postJson('/passkey', await addPasskeyBody(cookie, second, proof), cookie);
    const ownersCookie = cookieFrom(await loginWithPasskey(second))!;
    await changeEmail(cookie, await passkeyCheck(cookie, passkey));
    const { id } = (await getUser(cookie)).passkeys.find((p) => p.credential_id === passkey.id)!;
    const remove = () => request('DELETE', `/passkey/${id}`, undefined, ownersCookie);

    await env.DB.prepare(
      `CREATE TRIGGER fail_link_update BEFORE UPDATE ON email_tokens
       BEGIN SELECT RAISE(ABORT, 'no'); END`,
    ).run();
    try {
      expect((await remove()).status).toBe(500);
    } finally {
      await env.DB.prepare('DROP TRIGGER fail_link_update').run();
    }
    expect((await getUser(cookie)).passkeys).toHaveLength(2);

    expect((await remove()).status).toBe(204);
    expect((await request('GET', '/user', undefined, cookie)).status).toBe(401);
  });

  it('removing a passkey ends an email change still waiting for its link (API-087)', async () => {
    const { passkey, cookie } = await signUpWithPasskey(EMAIL);
    const body = await addPasskeyBody(
      cookie,
      new SoftPasskey(),
      await passkeyCheck(cookie, passkey),
    );
    expect((await postJson('/passkey', body, cookie)).status).toBe(200);
    expect((await changeEmail(cookie, await passkeyCheck(cookie, passkey))).status).toBe(200);
    const token = await linkSent();

    const used = (await getUser(cookie)).passkeys.find((p) => p.credential_id === passkey.id)!;
    expect((await request('DELETE', `/passkey/${used.id}`, undefined, cookie)).status).toBe(204);
    expect((await postJson('/email-verification/validate', { token })).status).toBe(400);
    expect((await getUser(cookie)).email).toBe(EMAIL);
  });
});

describe('POST /passkey (API-085)', () => {
  it('adds a passkey after the current password, and returns it (API-085)', async () => {
    const { cookie } = await signupAndGetCookie('add@example.com');
    const passkey = new SoftPasskey({ aaguid: GOOGLE_AAGUID, backedUp: false });
    const res = await postJson(
      '/passkey',
      await addPasskeyBody(cookie, passkey, {
        current_password_auth: await passwordAuthFor('password123'),
      }),
      cookie,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      credential_id: passkey.id,
      name: 'Google Password Manager',
      backed_up: false,
      last_used_at: null,
    });
    const me = await getUser(cookie);
    expect(me.has_password).toBe(true);
    expect(me.passkeys.map((p) => p.credential_id)).toEqual([passkey.id]);
    expect((await loginWithPasskey(passkey)).status).toBe(204);
  });

  it('adds a passkey after another passkey, on an account with no password (API-085)', async () => {
    const { passkey, cookie } = await signUpWithPasskey('chain@example.com');
    const second = new SoftPasskey();
    const res = await postJson(
      '/passkey',
      await addPasskeyBody(cookie, second, await passkeyCheck(cookie, passkey), { name: 'Phone' }),
      cookie,
    );
    expect(res.status).toBe(200);
    expect((await getUser(cookie)).passkeys.map((p) => p.name)).toEqual(['Passkey', 'Phone']);
  });

  it('emails the user the name of an added passkey, and nothing when none was added (API-085)', async () => {
    const { cookie } = await signupAndGetCookie('notice@example.com');
    const notices = async () =>
      (await listEmailDeliveries()).filter((d) => d.kind === 'passkey_added');
    const add = async (password: string) =>
      postJson(
        '/passkey',
        await addPasskeyBody(
          cookie,
          new SoftPasskey(),
          { current_password_auth: await passwordAuthFor(password) },
          { name: 'Phone <1>' },
        ),
        cookie,
      );

    expect((await add('not it')).status).toBe(403);
    expect(await notices()).toEqual([]);

    expect((await add('password123')).status).toBe(200);
    const sent = await notices();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ recipient_email: 'notice@example.com' });
    expect(sent[0]!.text).toContain('"Phone <1>"');
    expect(sent[0]!.html).toContain('Phone &lt;1&gt;');
    expect(sent[0]!.text).toContain('/settings');
  });

  it('refuses a wrong password or a failed passkey check with 403, and both or neither with 400 (API-085)', async () => {
    const { cookie } = await signupAndGetCookie('proof@example.com');
    const wrong = await postJson(
      '/passkey',
      await addPasskeyBody(cookie, new SoftPasskey(), {
        current_password_auth: await passwordAuthFor('not it'),
      }),
      cookie,
    );
    expect(wrong.status).toBe(403);
    expect(await codeOf(wrong)).toBe('incorrect_password');

    const neither = await postJson(
      '/passkey',
      await addPasskeyBody(cookie, new SoftPasskey(), {}),
      cookie,
    );
    expect(neither.status).toBe(400);

    const other = await signUpWithPasskey('stranger@example.com');
    const othersCheck = await passkeyCheck(other.cookie, other.passkey);
    const borrowed = await postJson(
      '/passkey',
      await addPasskeyBody(cookie, new SoftPasskey(), othersCheck),
      cookie,
    );
    expect(borrowed.status).toBe(403);
    expect((await getUser(cookie)).passkeys).toEqual([]);
  });

  it("refuses a passkey made for another account's challenge (API-085)", async () => {
    const { cookie } = await signupAndGetCookie('mine@example.com');
    const other = await signupAndGetCookie('theirs@example.com');
    const theirOptions = await challenge('add', { cookie: other.cookie });
    const res = await postJson(
      '/passkey',
      {
        credential: await new SoftPasskey().create(theirOptions),
        encrypted_priv_key: Buffer.from('x').toString('base64'),
        encrypted_xwing_priv_key: Buffer.from('y').toString('base64'),
        current_password_auth: await passwordAuthFor('password123'),
      },
      cookie,
    );
    expect(res.status).toBe(400);
    expect(await codeOf(res)).toBe('passkey_invalid');
  });

  it('refuses a stored credential, and a 21st passkey (API-083, API-085)', async () => {
    const { cookie } = await signupAndGetCookie('many@example.com');
    const proof = { current_password_auth: await passwordAuthFor('password123') };
    const first = new SoftPasskey();
    expect(
      (await postJson('/passkey', await addPasskeyBody(cookie, first, proof), cookie)).status,
    ).toBe(200);
    const duplicate = await postJson(
      '/passkey',
      await addPasskeyBody(cookie, first, proof),
      cookie,
    );
    expect(duplicate.status).toBe(409);
    expect(await codeOf(duplicate)).toBe('passkey_exists');

    for (let i = 1; i < 20; i++) {
      const res = await postJson(
        '/passkey',
        await addPasskeyBody(cookie, new SoftPasskey(), proof),
        cookie,
      );
      expect(res.status).toBe(200);
    }
    const tooMany = await postJson(
      '/passkey',
      await addPasskeyBody(cookie, new SoftPasskey(), proof),
      cookie,
    );
    expect(tooMany.status).toBe(409);
    expect(await codeOf(tooMany)).toBe('passkey_limit');
  });

  it('needs the X-Wing private key for an account that has an X-Wing key (API-085)', async () => {
    const { cookie } = await signupAndGetCookie('xw@example.com');
    const res = await postJson(
      '/passkey',
      await addPasskeyBody(
        cookie,
        new SoftPasskey(),
        { current_password_auth: await passwordAuthFor('password123') },
        { encrypted_xwing_priv_key: undefined },
      ),
      cookie,
    );
    expect(res.status).toBe(400);
    expect((await getUser(cookie)).passkeys).toEqual([]);
  });
});

describe('Passkeys and a reset at the same time (API-014, API-085)', () => {
  // The route checks the proof, then stores the passkey. A reset that commits in between must win,
  // so the store is conditional on the password hash the proof was checked against.
  it('stores no passkey once the password hash it was checked against has changed (API-085, API-014)', async () => {
    const { userId } = await signUpWithPasskey('reset-race@example.com');
    const passkey = (id: string) => ({
      id: crypto.randomUUID(),
      user_id: userId,
      credential_id: id,
      public_key: new Uint8Array([1, 2, 3]),
      counter: 0,
      transports: undefined,
      backed_up: false,
      name: 'Passkey',
      encrypted_priv_key: new Uint8Array([4]).buffer,
      encrypted_xwing_priv_key: null,
      created_at: Date.now(),
    });
    // The account has no password, so its hash is empty until a reset gives it one.
    expect(
      await addPasskey(env.DB, passkey('after-reset'), { password_hash: 'a hash from a reset' }),
    ).toBe(false);
    expect(await addPasskey(env.DB, passkey('unchanged'), { password_hash: '' })).toBe(true);
    const ids = await env.DB.prepare(
      'SELECT credential_id FROM passkeys WHERE credential_id IN (?, ?)',
    )
      .bind('after-reset', 'unchanged')
      .all<{ credential_id: string }>();
    expect(ids.results.map((r) => r.credential_id)).toEqual(['unchanged']);
  });
});

describe('PRF output sent to the server (API-083)', () => {
  it('refuses a credential that carries PRF results, at sign-up and at login (API-083)', async () => {
    const prf = { prf: { results: { first: base64url(new Uint8Array(32)) } } };
    const fresh = new SoftPasskey();
    const options = await challenge('signup', { email: 'prf@example.com' });
    const body = await passkeySignupBody('prf@example.com', await fresh.create(options));
    const credential = body.passkey.credential as Record<string, unknown>;
    credential.clientExtensionResults = prf;
    const signup = await postJson('/signup', body);
    expect(signup.status).toBe(400);
    expect(await codeOf(signup)).toBe('passkey_invalid');

    const { passkey } = await signUpWithPasskey('prf-login@example.com');
    const login = await postJson('/login', {
      passkey: {
        credential: {
          ...(await passkey.get(await challenge('login'))),
          clientExtensionResults: prf,
        },
      },
    });
    expect(login.status).toBe(401);
  });
});

describe('Renaming and removing passkeys (API-086, API-087)', () => {
  it('rate limits renaming per account (API-086)', async () => {
    const { cookie } = await signUpWithPasskey('rename-limit@example.com');
    const id = (await getUser(cookie)).passkeys[0]!.id;
    // 130 is over twice the limit of 60 a minute, so a window boundary mid-burst still trips it.
    const statuses = await Promise.all(
      Array.from(
        { length: 130 },
        async () => (await request('PATCH', `/passkey/${id}`, { name: 'Laptop' }, cookie)).status,
      ),
    );
    expect(statuses).toContain(204);
    expect(statuses).toContain(429);
  }, 20000);

  it("renames a passkey of the account, trimmed, and nobody else's (API-086)", async () => {
    const { cookie } = await signUpWithPasskey('rename@example.com');
    const other = await signUpWithPasskey('notmine@example.com');
    const id = (await getUser(cookie)).passkeys[0]!.id;
    const otherId = (await getUser(other.cookie)).passkeys[0]!.id;

    expect((await request('PATCH', `/passkey/${id}`, { name: '  Laptop ' }, cookie)).status).toBe(
      204,
    );
    expect((await getUser(cookie)).passkeys[0]!.name).toBe('Laptop');

    const blank = await request('PATCH', `/passkey/${id}`, { name: '   ' }, cookie);
    expect(blank.status).toBe(400);
    const theirs = await request('PATCH', `/passkey/${otherId}`, { name: 'Mine now' }, cookie);
    expect(theirs.status).toBe(404);
    expect(await codeOf(theirs)).toBe('passkey_not_found');
    const malformed = await request('PATCH', '/passkey/not-a-uuid', { name: 'x' }, cookie);
    expect(await codeOf(malformed)).toBe('passkey_not_found');
  });

  it('keeps the only way in, but removes a passkey when a password remains (API-083, API-087)', async () => {
    const { cookie } = await signUpWithPasskey('only@example.com');
    const id = (await getUser(cookie)).passkeys[0]!.id;
    const res = await request('DELETE', `/passkey/${id}`, undefined, cookie);
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe('last_sign_in_method');

    const withPassword = await signupAndGetCookie('pw@example.com');
    const proof = { current_password_auth: await passwordAuthFor('password123') };
    await postJson(
      '/passkey',
      await addPasskeyBody(withPassword.cookie, new SoftPasskey(), proof),
      withPassword.cookie,
    );
    const pwId = (await getUser(withPassword.cookie)).passkeys[0]!.id;
    expect(
      (await request('DELETE', `/passkey/${pwId}`, undefined, withPassword.cookie)).status,
    ).toBe(204);
    expect((await getUser(withPassword.cookie)).passkeys).toEqual([]);
  });

  it('never lets two removals at once take the last passkey (API-087)', async () => {
    const { passkey, cookie } = await signUpWithPasskey('race@example.com');
    await postJson(
      '/passkey',
      await addPasskeyBody(cookie, new SoftPasskey(), await passkeyCheck(cookie, passkey)),
      cookie,
    );
    const ids = (await getUser(cookie)).passkeys.map((p) => p.id);
    const results = await Promise.all(
      ids.map((id) => request('DELETE', `/passkey/${id}`, undefined, cookie)),
    );
    expect(results.map((r) => r.status).sort()).toEqual([204, 409]);
    expect((await getUser(cookie)).passkeys).toHaveLength(1);
  });

  it("ends the account's other web sessions, keeping this one (API-087)", async () => {
    const { passkey, cookie } = await signUpWithPasskey('sessions@example.com');
    await postJson(
      '/passkey',
      await addPasskeyBody(cookie, new SoftPasskey(), await passkeyCheck(cookie, passkey)),
      cookie,
    );
    const otherBrowser = cookieFrom(await loginWithPasskey(passkey))!;
    const [first] = (await getUser(cookie)).passkeys;
    expect((await request('DELETE', `/passkey/${first!.id}`, undefined, cookie)).status).toBe(204);
    expect((await request('GET', '/user', undefined, cookie)).status).toBe(200);
    expect((await request('GET', '/user', undefined, otherBrowser)).status).toBe(401);
  });

  it("answers 404 for another account's passkey (API-087)", async () => {
    const { cookie } = await signupAndGetCookie('mine2@example.com');
    const other = await signUpWithPasskey('theirs2@example.com');
    const otherId = (await getUser(other.cookie)).passkeys[0]!.id;
    const res = await request('DELETE', `/passkey/${otherId}`, undefined, cookie);
    expect(res.status).toBe(404);
    expect(await codeOf(res)).toBe('passkey_not_found');
  });
});

describe('Passwords on passkey accounts (API-050, API-014)', () => {
  it('adds a password after a passkey check, keeping the passkey (API-050, API-083)', async () => {
    const { passkey, cookie } = await signUpWithPasskey('addpw@example.com');
    const res = await postJson(
      '/user/password',
      {
        ...(await passkeyCheck(cookie, passkey)),
        password_auth: await passwordAuthFor('a new password'),
        password_salt: await passwordSaltFor('addpw'),
        encrypted_priv_key: Buffer.from('pw-priv').toString('base64'),
        encrypted_xwing_priv_key: Buffer.from('pw-xwing').toString('base64'),
      },
      cookie,
    );
    expect(res.status).toBe(204);
    const me = await getUser(cookie);
    expect(me.has_password).toBe(true);
    expect(me.encrypted_priv_key).toBe(Buffer.from('pw-priv').toString('base64'));
    expect(me.passkeys).toHaveLength(1);
    const login = await postJson('/login', {
      email: 'addpw@example.com',
      password_auth: await passwordAuthFor('a new password'),
    });
    expect(login.status).toBe(204);
  });

  it('names the passkeys that still work in the password-changed email (API-050)', async () => {
    const { cookie } = await signupAndGetCookie('stillworks@example.com');
    const change = async (from: string, to: string) => {
      const res = await postJson(
        '/user/password',
        {
          current_password_auth: await passwordAuthFor(from),
          password_auth: await passwordAuthFor(to),
          password_salt: await passwordSaltFor(to),
          encrypted_priv_key: Buffer.from('p').toString('base64'),
          encrypted_xwing_priv_key: Buffer.from('x').toString('base64'),
        },
        cookie,
      );
      expect(res.status).toBe(204);
      return (await listEmailDeliveries()).filter((d) => d.kind === 'password_changed').at(-1)!;
    };
    expect((await change('password123', 'second one')).text).not.toMatch(/passkey/i);

    const passkey = new SoftPasskey();
    const added = await postJson(
      '/passkey',
      await addPasskeyBody(
        cookie,
        passkey,
        { current_password_auth: await passwordAuthFor('second one') },
        { name: 'Work laptop' },
      ),
      cookie,
    );
    expect(added.status).toBe(200);
    const notice = await change('second one', 'third one');
    expect(notice.text).toContain('can still sign in');
    expect(notice.text).toContain('"Work laptop"');
    expect((await loginWithPasskey(passkey)).status).toBe(204);
  });

  it('refuses a failed passkey check like a wrong password, and both proofs with 400 (API-050)', async () => {
    const { passkey, cookie } = await signUpWithPasskey('badcheck@example.com');
    const fields = {
      password_auth: await passwordAuthFor('another password'),
      password_salt: await passwordSaltFor('badcheck'),
      encrypted_priv_key: Buffer.from('p').toString('base64'),
      encrypted_xwing_priv_key: Buffer.from('x').toString('base64'),
    };
    const options = await challenge('reauth', { cookie });
    const forged = await passkey.get(options, { origin: 'https://evil.example' });
    const failed = await postJson(
      '/user/password',
      { ...fields, passkey_check: { credential: forged } },
      cookie,
    );
    expect(failed.status).toBe(403);
    expect(await codeOf(failed)).toBe('incorrect_password');

    const both = await postJson(
      '/user/password',
      {
        ...fields,
        ...(await passkeyCheck(cookie, passkey)),
        current_password_auth: await passwordAuthFor('x'),
      },
      cookie,
    );
    expect(both.status).toBe(400);
    expect((await getUser(cookie)).has_password).toBe(false);
  });

  it('deletes every passkey on a password reset (API-014)', async () => {
    const { passkey, cookie } = await signUpWithPasskey('reset@example.com');
    const token = await requestPasswordResetToken('reset@example.com');
    const res = await postJson('/password-reset/finalize', {
      token,
      ...(await newPasswordMaterial('reset@example.com', 'brand new password')),
    });
    expect(res.status).toBe(204);
    // The reset logged this browser out too.
    expect((await request('GET', '/user', undefined, cookie)).status).toBe(401);
    expect((await loginWithPasskey(passkey)).status).toBe(401);
    const session = await postJson('/login', {
      email: 'reset@example.com',
      password_auth: await passwordAuthFor('brand new password'),
    });
    expect((await getUser(cookieFrom(session)!)).passkeys).toEqual([]);
  });
});
