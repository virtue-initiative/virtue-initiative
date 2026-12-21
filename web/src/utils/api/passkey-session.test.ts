import { http, HttpResponse } from 'msw';
import { CURRENT_API_VERSION } from '@virtueinitiative/shared-web/api-version';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { server } from '../../mocks/server';
import { TEST_USER } from '../../mocks/fixtures';
import { FakeWebAuthn, creationOptions, requestOptions } from '../../mocks/webauthn';
import { encryptForPublicKey, generateRandomKeyBytes, unwrapBatchKey } from './crypto';
import { PasskeyWithoutPrf } from '../passkey';
import { Session } from './session';

const cache = vi.hoisted(() => ({ clearCache: vi.fn(async () => {}) }));
vi.mock('../cache/client', () => ({ cacheClient: cache }));

const BASE = `http://localhost:8787/${CURRENT_API_VERSION}`;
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
const PROFILE = { timezone: 'UTC' };

type StoredPasskey = {
  id: string;
  credential_id: string;
  name: string;
  created_at: number;
  last_used_at: number | null;
  backed_up: boolean;
  encrypted_priv_key: string;
  encrypted_xwing_priv_key?: string;
};

// A stand-in for the API, keeping one account in memory.
type Account = {
  pub_key?: string;
  xwing_pub_key?: string;
  encrypted_priv_key?: string;
  encrypted_xwing_priv_key?: string;
  password_salt?: string;
  password_auth?: string;
  passkeys: StoredPasskey[];
};

let account: Account;
let requests: { path: string; body: Record<string, unknown> }[];
let webauthn: FakeWebAuthn;
let signupStatus: number;
// What becomes of the answer to a request the API has already acted on.
let afterStoring: 'answer' | 'lose' | 'fail';
let addRefusal: string | null;

function userBody() {
  return {
    ...TEST_USER,
    pub_key: account.pub_key,
    xwing_pub_key: account.xwing_pub_key,
    encrypted_priv_key: account.encrypted_priv_key,
    encrypted_xwing_priv_key: account.encrypted_xwing_priv_key,
    has_password: account.password_auth !== undefined,
    passkeys: account.passkeys,
  };
}

function storePasskey(credentialId: string, keys: Record<string, unknown>) {
  account.passkeys.push({
    id: `pk-${account.passkeys.length + 1}`,
    credential_id: credentialId,
    name: 'Passkey',
    created_at: Date.now(),
    last_used_at: null,
    backed_up: true,
    encrypted_priv_key: keys.encrypted_priv_key as string,
    encrypted_xwing_priv_key: keys.encrypted_xwing_priv_key as string,
  });
}

function credentialOf(body: Record<string, unknown>, path: string[]) {
  return path.reduce<unknown>((value, key) => (value as Record<string, unknown>)[key], body) as {
    id: string;
    clientExtensionResults: Record<string, unknown>;
  };
}

/** The answer lost on the way, or a 5xx, after the API stored what was asked. */
function brokenAnswer() {
  if (afterStoring === 'lose') return HttpResponse.error();
  if (afterStoring === 'fail') return HttpResponse.json({ error: 'Oops.' }, { status: 500 });
  return null;
}

function installHandlers() {
  const record = async (path: string, request: Request) => {
    const body = (await request.json()) as Record<string, unknown>;
    requests.push({ path, body });
    return body;
  };
  server.use(
    http.get(`${BASE}/user/login-material`, ({ request }) =>
      new URL(request.url).searchParams.has('email')
        ? HttpResponse.json({ password_salt: account.password_salt, params: PARAMS })
        : HttpResponse.json({ params: PARAMS }),
    ),
    http.post(`${BASE}/passkey/challenge`, async ({ request }) => {
      const body = await record('/passkey/challenge', request);
      const purpose = body.purpose as string;
      if (purpose === 'signup' || purpose === 'add') {
        return HttpResponse.json({ options: creationOptions() });
      }
      return HttpResponse.json({
        options: requestOptions(
          purpose === 'reauth' ? account.passkeys.map((p) => p.credential_id) : [],
        ),
      });
    }),
    http.post(`${BASE}/signup`, async ({ request }) => {
      const body = await record('/signup', request);
      if (signupStatus !== 200) {
        return HttpResponse.json({ code: 'account_exists', error: 'Taken.' }, { status: 409 });
      }
      const passkey = body.passkey as Record<string, unknown>;
      account.pub_key = body.pub_key as string;
      account.xwing_pub_key = body.xwing_pub_key as string;
      storePasskey(credentialOf(body, ['passkey', 'credential']).id, passkey);
      const broken = brokenAnswer();
      if (broken) return broken;
      return HttpResponse.json({ user: { id: TEST_USER.id, email: EMAIL, email_verified: false } });
    }),
    http.post(`${BASE}/login`, async ({ request }) => {
      const body = await record('/login', request);
      if (body.passkey) {
        const id = credentialOf(body, ['passkey', 'credential']).id;
        if (!account.passkeys.some((p) => p.credential_id === id)) {
          return HttpResponse.json({ code: 'invalid_credentials', error: 'No.' }, { status: 401 });
        }
      } else if (body.password_auth !== account.password_auth) {
        return HttpResponse.json({ code: 'invalid_credentials', error: 'No.' }, { status: 401 });
      }
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${BASE}/user`, () => HttpResponse.json(userBody())),
    http.post(`${BASE}/passkey`, async ({ request }) => {
      const body = await record('/passkey', request);
      if (addRefusal) {
        return HttpResponse.json({ code: addRefusal, error: 'No.' }, { status: 409 });
      }
      storePasskey(credentialOf(body, ['credential']).id, body);
      const broken = brokenAnswer();
      if (broken) return broken;
      return HttpResponse.json(account.passkeys[account.passkeys.length - 1]);
    }),
    http.post(`${BASE}/user/password`, async ({ request }) => {
      const body = await record('/user/password', request);
      account.password_salt = body.password_salt as string;
      account.password_auth = body.password_auth as string;
      account.encrypted_priv_key = body.encrypted_priv_key as string;
      account.encrypted_xwing_priv_key = body.encrypted_xwing_priv_key as string;
      return new HttpResponse(null, { status: 204 });
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
  account = { passkeys: [] };
  requests = [];
  signupStatus = 200;
  afterStoring = 'answer';
  addRefusal = null;
  webauthn = new FakeWebAuthn().install();
  installHandlers();
});

afterEach(() => FakeWebAuthn.uninstall());

const sent = (path: string) => requests.filter((r) => r.path === path).map((r) => r.body);

/** A batch key wrapped for the account's public key of each suite, as a device sends them. */
async function expectKeysOpen(session: Session) {
  for (const publicKey of [account.pub_key!, account.xwing_pub_key!]) {
    const envelope = await encryptForPublicKey(
      Uint8Array.fromBase64(publicKey),
      generateRandomKeyBytes(),
    );
    await expect(
      unwrapBatchKey(session.privateKey!, envelope, session.xwingPrivateKey),
    ).resolves.toBeTruthy();
  }
}

/** API-083: no PRF output in anything the browser sent. */
function expectNoPrfSent() {
  const text = JSON.stringify(requests);
  expect(text).not.toContain('"results"');
  for (const { body } of requests) {
    for (const path of [
      ['credential'],
      ['passkey', 'credential'],
      ['passkey_check', 'credential'],
    ]) {
      try {
        expect(credentialOf(body, path).clientExtensionResults).not.toHaveProperty('prf');
      } catch (err) {
        if (!(err instanceof TypeError)) throw err;
      }
    }
  }
}

describe('Signing up with a passkey (WEB-030, API-083)', () => {
  it('sends the keys encrypted with the passkey, and no password or PRF output (WEB-030, API-010)', async () => {
    const session = await Session.fromPasskeySignup({ email: EMAIL }, EMAIL, PROFILE);

    const [body] = sent('/signup');
    expect(body).not.toHaveProperty('password_auth');
    expect(body).not.toHaveProperty('password_salt');
    expect(body).not.toHaveProperty('encrypted_priv_key');
    expect(Uint8Array.fromBase64(body!.xwing_pub_key as string)).toHaveLength(1216);
    expect(sent('/passkey/challenge')[0]).toMatchObject({ purpose: 'signup', email: EMAIL });
    expectNoPrfSent();
    await expectKeysOpen(session);
  });

  it('asks the passkey again when it gives PRF output only on use (WEB-030, API-083)', async () => {
    FakeWebAuthn.uninstall();
    webauthn = new FakeWebAuthn({ prf: 'on-get' }).install();
    const session = await Session.fromPasskeySignup({ email: EMAIL }, EMAIL, PROFILE);
    expect(webauthn.calls.map((c) => c.kind)).toEqual(['create', 'get']);
    await expectKeysOpen(session);
  });

  it('makes no account, and has the browser forget the passkey, when it gives no PRF output (WEB-030)', async () => {
    FakeWebAuthn.uninstall();
    webauthn = new FakeWebAuthn({ prf: 'never' }).install();
    await expect(
      Session.fromPasskeySignup({ email: EMAIL }, EMAIL, PROFILE),
    ).rejects.toBeInstanceOf(PasskeyWithoutPrf);
    expect(sent('/signup')).toEqual([]);
    expect(webauthn.forgotten).toHaveLength(1);
  });

  it('has the browser forget the passkey when the account is not made (WEB-030)', async () => {
    signupStatus = 409;
    await expect(Session.fromPasskeySignup({ email: EMAIL }, EMAIL, PROFILE)).rejects.toThrow();
    expect(webauthn.forgotten).toEqual([
      credentialOf(sent('/signup')[0]!, ['passkey', 'credential']).id,
    ]);
  });

  it.each(['lose', 'fail'] as const)(
    'keeps the passkey when the account may have been made (%s the answer), and it signs in (WEB-030)',
    async (outcome) => {
      afterStoring = outcome;
      await expect(Session.fromPasskeySignup({ email: EMAIL }, EMAIL, PROFILE)).rejects.toThrow();
      expect(webauthn.forgotten).toEqual([]);
      await expectKeysOpen(await Session.fromPasskeyLogin());
    },
  );
});

describe('Logging in with a passkey (WEB-029, WEB-004)', () => {
  it("signs in with no email, opens the passkey's copy of the keys, and again after a reload (WEB-029, WEB-004)", async () => {
    await Session.fromPasskeySignup({ email: EMAIL }, EMAIL, PROFILE);
    localStorage.clear();
    requests = [];

    const session = await Session.fromPasskeyLogin();
    expect(sent('/login')[0]).not.toHaveProperty('email');
    expectNoPrfSent();
    await expectKeysOpen(session);

    const restored = await Session.restore();
    await expectKeysOpen(restored!);
  });

  it('treats a reload as logged out once its passkey is gone from the account (WEB-004)', async () => {
    await Session.fromPasskeySignup({ email: EMAIL }, EMAIL, PROFILE);
    // A reset in another browser deletes every passkey (API-014).
    account.passkeys = [];
    expect(await Session.restore()).toBeNull();
  });

  it('does not sign in with a passkey that gives no PRF output (WEB-029)', async () => {
    await Session.fromPasskeySignup({ email: EMAIL }, EMAIL, PROFILE);
    FakeWebAuthn.uninstall();
    const without = new FakeWebAuthn({ prf: 'never' });
    without.passkeys = webauthn.passkeys;
    without.install();
    requests = [];
    await expect(Session.fromPasskeyLogin()).rejects.toBeInstanceOf(PasskeyWithoutPrf);
    expect(sent('/login')).toEqual([]);
  });
});

describe('Adding passkeys and passwords (WEB-078, WEB-061)', () => {
  it('adds a passkey after another, whose own copy then opens the keys (WEB-078, API-085)', async () => {
    const session = await Session.fromPasskeySignup({ email: EMAIL }, EMAIL, PROFILE);
    await session.addPasskey({ passkey: true });

    const [body] = sent('/passkey');
    expect(body).toHaveProperty('passkey_check.credential');
    expect(body).not.toHaveProperty('current_password_auth');
    expectNoPrfSent();

    // The new passkey signs in on its own, with its own copy.
    localStorage.clear();
    webauthn.chosen = 1;
    await expectKeysOpen(await Session.fromPasskeyLogin());
  });

  it.each(['lose', 'fail'] as const)(
    'counts a passkey the account lists as added, though the API %ss the answer (WEB-078)',
    async (outcome) => {
      const session = await Session.fromPasskeySignup({ email: EMAIL }, EMAIL, PROFILE);
      afterStoring = outcome;
      const added = await session.addPasskey({ passkey: true });
      expect(added.credential_id).toBe(account.passkeys[1]!.credential_id);
      expect(webauthn.forgotten).toEqual([]);
    },
  );

  it('keeps the passkey, and reports the error, when it cannot tell whether it was added (WEB-078)', async () => {
    const session = await Session.fromPasskeySignup({ email: EMAIL }, EMAIL, PROFILE);
    server.use(http.post(`${BASE}/passkey`, () => HttpResponse.error()));
    await expect(session.addPasskey({ passkey: true })).rejects.toThrow();
    expect(webauthn.forgotten).toEqual([]);
  });

  it('has the browser forget a passkey the API refused, but not one an account holds (WEB-078)', async () => {
    const session = await Session.fromPasskeySignup({ email: EMAIL }, EMAIL, PROFILE);
    addRefusal = 'passkey_exists';
    await expect(session.addPasskey({ passkey: true })).rejects.toThrow('No.');
    expect(webauthn.forgotten).toEqual([]);

    addRefusal = 'passkey_limit';
    await expect(session.addPasskey({ passkey: true })).rejects.toThrow('No.');
    expect(webauthn.forgotten).toEqual([credentialOf(sent('/passkey')[1]!, ['credential']).id]);
  });

  it('adds a password after a passkey check, which then opens the keys (WEB-061, API-050)', async () => {
    const session = await Session.fromPasskeySignup({ email: EMAIL }, EMAIL, PROFILE);
    await session.addPassword('a long new password');

    const [body] = sent('/user/password');
    expect(body).toHaveProperty('passkey_check.credential');
    expect(body).not.toHaveProperty('current_password_auth');
    expectNoPrfSent();

    localStorage.clear();
    await expectKeysOpen(await Session.fromLogin(EMAIL, 'a long new password'));
  });

  it("adds a passkey after the password, with its copy of the password session's keys (WEB-078, API-085)", async () => {
    const first = await Session.fromPasskeySignup({ email: EMAIL }, EMAIL, PROFILE);
    await first.addPassword('a long new password');
    localStorage.clear();
    const session = await Session.fromLogin(EMAIL, 'a long new password');
    requests = [];

    await session.addPasskey({ email: EMAIL, currentPassword: 'a long new password' });
    expect(sent('/passkey')[0]!.current_password_auth).toBe(account.password_auth);

    localStorage.clear();
    webauthn.chosen = 1;
    await expectKeysOpen(await Session.fromPasskeyLogin());
  });
});
