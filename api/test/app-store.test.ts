import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env, fetchMock, SELF } from 'cloudflare:test';
import {
  TEST_APP_STORE_FORGED_LEAF_CERT,
  TEST_APP_STORE_FORGED_LEAF_PRIVATE_KEY,
  TEST_APP_STORE_INTERMEDIATE_CERT,
  TEST_APP_STORE_LEAF_CERT,
  TEST_APP_STORE_LEAF_PRIVATE_KEY,
  TEST_APP_STORE_LEAF_UNDER_UNMARKED_CERT,
  TEST_APP_STORE_LEAF_UNDER_UNMARKED_PRIVATE_KEY,
  TEST_APP_STORE_ROOT_CERT,
  TEST_APP_STORE_UNMARKED_INTERMEDIATE_CERT,
  TEST_APP_STORE_UNMARKED_LEAF_CERT,
  TEST_APP_STORE_UNMARKED_LEAF_PRIVATE_KEY,
} from './app-store-test-keys';
import { authHeaders, BASE, clearDB, createDeviceForUser, signupAndGetCookie } from './helpers';

const BUNDLE_ID = 'org.virtueinitiative.virtueios';
const APP_TRANSACTION_ID = '2000000123456789';

function base64Url(bytes: Uint8Array) {
  return Buffer.from(bytes).toString('base64url');
}

async function signJws(
  payload: Record<string, unknown>,
  {
    leafCert = TEST_APP_STORE_LEAF_CERT,
    privateKey = TEST_APP_STORE_LEAF_PRIVATE_KEY,
    intermediateCert = TEST_APP_STORE_INTERMEDIATE_CERT,
    alg = 'ES256',
    x5c = [leafCert, intermediateCert, TEST_APP_STORE_ROOT_CERT],
  }: {
    leafCert?: string;
    privateKey?: string;
    intermediateCert?: string;
    alg?: string;
    x5c?: string[];
  } = {},
) {
  const header = base64Url(new TextEncoder().encode(JSON.stringify({ alg, x5c })));
  const body = base64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey(
    'pkcs8',
    Buffer.from(privateKey.replace(/-----[A-Z ]+-----|\s/g, ''), 'base64'),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    new TextEncoder().encode(`${header}.${body}`),
  );
  return `${header}.${body}.${base64Url(new Uint8Array(signature))}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

async function rescindConsentPayload({
  appTransactionId = APP_TRANSACTION_ID,
  bundleId = BUNDLE_ID,
  appTransactionDate = { signedDate: Date.now() } as Record<string, number>,
  // The environment this deployment acts on (staging's bindings: Sandbox).
  environment = env.APP_STORE_ENVIRONMENT as string,
  signedDate = Date.now(),
  appTransactionSigning = {} as Parameters<typeof signJws>[1],
} = {}) {
  const signedAppTransactionInfo = await signJws(
    { appTransactionId, bundleId, receiptType: environment, ...appTransactionDate },
    appTransactionSigning,
  );
  return {
    notificationType: 'RESCIND_CONSENT',
    notificationUUID: crypto.randomUUID(),
    version: '2.0',
    signedDate,
    appData: { bundleId, environment, signedAppTransactionInfo },
  };
}

function postNotification(signedPayload: string, base = BASE) {
  return SELF.fetch(`${base}/app-store/notifications`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ signedPayload }),
  });
}

async function deviceStatus(cookie: string, deviceId: string) {
  const res = await SELF.fetch(`${BASE}/device`, { headers: authHeaders(cookie) });
  const devices = (await res.json()) as Array<{ id: string; status: string }>;
  return devices.find((device) => device.id === deviceId)?.status;
}

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});

beforeEach(clearDB);

describe('POST /app-store/notifications (API-072)', () => {
  it('logs out every device from the download a RESCIND_CONSENT names', async () => {
    const { cookie } = await signupAndGetCookie('teen@example.com');
    const iphone = await createDeviceForUser(
      'teen@example.com',
      'password123',
      'iPhone',
      'ios',
      APP_TRANSACTION_ID,
    );
    const laptop = await createDeviceForUser('teen@example.com', 'password123', 'Laptop', 'linux');

    const res = await postNotification(await signJws(await rescindConsentPayload()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, devices: 1 });

    const staleSession = await SELF.fetch(`${BASE}/d/device`, {
      headers: { Authorization: `Bearer ${iphone.refresh_token}` },
    });
    expect(staleSession.status).toBe(401);
    expect(await deviceStatus(cookie, iphone.id)).toBe('logged_out');
    expect(await deviceStatus(cookie, laptop.id)).not.toBe('logged_out');
  });

  it('accepts an app transaction that has a receiptCreationDate instead of a signedDate', async () => {
    const { cookie } = await signupAndGetCookie('receipt-date@example.com');
    const iphone = await createDeviceForUser(
      'receipt-date@example.com',
      'password123',
      'iPhone',
      'ios',
      APP_TRANSACTION_ID,
    );

    const res = await postNotification(
      await signJws(
        await rescindConsentPayload({
          appTransactionDate: { receiptCreationDate: Date.now() },
        }),
      ),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, devices: 1 });
    expect(await deviceStatus(cookie, iphone.id)).toBe('logged_out');
  });

  it('acknowledges notification types it does not act on', async () => {
    const res = await postNotification(
      await signJws({ notificationType: 'TEST', signedDate: Date.now(), version: '2.0' }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('ignores RESCIND_CONSENT for another bundle', async () => {
    const { cookie } = await signupAndGetCookie('other-bundle@example.com');
    const iphone = await createDeviceForUser(
      'other-bundle@example.com',
      'password123',
      'iPhone',
      'ios',
      APP_TRANSACTION_ID,
    );

    const res = await postNotification(
      await signJws(await rescindConsentPayload({ bundleId: 'com.example.other' })),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await deviceStatus(cookie, iphone.id)).not.toBe('logged_out');
  });

  it('rejects a payload signed by a key outside the pinned chain', async () => {
    const res = await postNotification(
      await signJws(await rescindConsentPayload(), {
        leafCert: TEST_APP_STORE_FORGED_LEAF_CERT,
        privateKey: TEST_APP_STORE_FORGED_LEAF_PRIVATE_KEY,
      }),
    );
    expect(res.status).toBe(403);
  });

  it('rejects a payload changed after signing', async () => {
    const [header, , signature] = (await signJws(await rescindConsentPayload())).split('.');
    const forgedBody = base64Url(
      new TextEncoder().encode(
        JSON.stringify({ notificationType: 'RESCIND_CONSENT', signedDate: Date.now() }),
      ),
    );
    const res = await postNotification(`${header}.${forgedBody}.${signature}`);
    expect(res.status).toBe(403);
  });

  it('rejects a payload signed outside the certificates validity', async () => {
    const res = await postNotification(
      await signJws({ notificationType: 'TEST', signedDate: Date.UTC(2020, 0, 1) }),
    );
    expect(res.status).toBe(403);
  });

  it('rejects a body that is not a notification', async () => {
    const res = await SELF.fetch(`${BASE}/app-store/notifications`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hello: 'world' }),
    });
    expect(res.status).toBe(400);
  });
  async function registerIphone(email: string) {
    const { cookie } = await signupAndGetCookie(email);
    const iphone = await createDeviceForUser(
      email,
      'password123',
      'iPhone',
      'ios',
      APP_TRANSACTION_ID,
    );
    return { cookie, iphone };
  }

  it("pins Apple's root for a request to a deployed host, even with the test root set", async () => {
    const { cookie, iphone } = await registerIphone('deployed-host@example.com');
    const res = await postNotification(
      await signJws(await rescindConsentPayload()),
      'https://api.virtueinitiative.org',
    );
    expect(res.status).toBe(403);
    expect(await deviceStatus(cookie, iphone.id)).not.toBe('logged_out');
  });

  it('ignores a RESCIND_CONSENT signed more than 10 days ago', async () => {
    const { cookie, iphone } = await registerIphone('stale@example.com');
    const res = await postNotification(
      await signJws(await rescindConsentPayload({ signedDate: Date.now() - 11 * DAY_MS })),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await deviceStatus(cookie, iphone.id)).not.toBe('logged_out');
  });

  it('accepts a RESCIND_CONSENT Apple is still retrying a week later', async () => {
    const { cookie, iphone } = await registerIphone('retry@example.com');
    // Registered before the notification was signed, so it backdates the device too.
    await env.DB.prepare('UPDATE devices SET created_at = ?')
      .bind(Date.now() - 8 * DAY_MS)
      .run();
    const res = await postNotification(
      await signJws(await rescindConsentPayload({ signedDate: Date.now() - 7 * DAY_MS })),
    );
    expect(await res.json()).toEqual({ ok: true, devices: 1 });
    expect(await deviceStatus(cookie, iphone.id)).toBe('logged_out');
  });

  it('ignores a RESCIND_CONSENT signed in the future', async () => {
    const { cookie, iphone } = await registerIphone('future@example.com');
    const res = await postNotification(
      await signJws(await rescindConsentPayload({ signedDate: Date.now() + DAY_MS })),
    );
    expect(await res.json()).toEqual({ ok: true });
    expect(await deviceStatus(cookie, iphone.id)).not.toBe('logged_out');
  });

  it('ignores a RESCIND_CONSENT without a signedDate', async () => {
    const { cookie, iphone } = await registerIphone('no-date@example.com');
    const { signedDate: _, ...payload } = await rescindConsentPayload();
    const res = await postNotification(await signJws(payload));
    expect(await res.json()).toEqual({ ok: true });
    expect(await deviceStatus(cookie, iphone.id)).not.toBe('logged_out');
  });

  it('does not let a replayed RESCIND_CONSENT log out a device registered after it', async () => {
    const { cookie, iphone } = await registerIphone('replay@example.com');
    const signedPayload = await signJws(await rescindConsentPayload());
    expect(await (await postNotification(signedPayload)).json()).toEqual({ ok: true, devices: 1 });
    expect(await deviceStatus(cookie, iphone.id)).toBe('logged_out');

    // Consent is given again and the person signs in again from the same download.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const again = await createDeviceForUser(
      'replay@example.com',
      'password123',
      'iPhone',
      'ios',
      APP_TRANSACTION_ID,
    );
    const replay = await postNotification(signedPayload);
    expect(await replay.json()).toEqual({ ok: true, devices: 0 });
    expect(await deviceStatus(cookie, again.id)).not.toBe('logged_out');
  });

  it('acknowledges a RESCIND_CONSENT with no app transaction instead of making Apple retry', async () => {
    const { cookie, iphone } = await registerIphone('no-transaction@example.com');
    const payload = await rescindConsentPayload();
    delete (payload.appData as { signedAppTransactionInfo?: string }).signedAppTransactionInfo;
    const res = await postNotification(await signJws(payload));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await deviceStatus(cookie, iphone.id)).not.toBe('logged_out');
  });

  it('ignores a RESCIND_CONSENT from the other App Store environment', async () => {
    const { cookie, iphone } = await registerIphone('other-env@example.com');
    const other = env.APP_STORE_ENVIRONMENT === 'Production' ? 'Sandbox' : 'Production';
    const res = await postNotification(
      await signJws(await rescindConsentPayload({ environment: other })),
    );
    expect(await res.json()).toEqual({ ok: true });
    expect(await deviceStatus(cookie, iphone.id)).not.toBe('logged_out');
  });

  it('rejects a RESCIND_CONSENT whose app transaction is forged', async () => {
    const { cookie, iphone } = await registerIphone('forged-inner@example.com');
    const res = await postNotification(
      await signJws(
        await rescindConsentPayload({
          appTransactionSigning: {
            leafCert: TEST_APP_STORE_FORGED_LEAF_CERT,
            privateKey: TEST_APP_STORE_FORGED_LEAF_PRIVATE_KEY,
          },
        }),
      ),
    );
    expect(res.status).toBe(403);
    expect(await deviceStatus(cookie, iphone.id)).not.toBe('logged_out');
  });

  it('rejects a leaf certificate without the App Store marker', async () => {
    const res = await postNotification(
      await signJws(await rescindConsentPayload(), {
        leafCert: TEST_APP_STORE_UNMARKED_LEAF_CERT,
        privateKey: TEST_APP_STORE_UNMARKED_LEAF_PRIVATE_KEY,
      }),
    );
    expect(res.status).toBe(403);
  });

  it('rejects an intermediate certificate without the Apple marker', async () => {
    const res = await postNotification(
      await signJws(await rescindConsentPayload(), {
        leafCert: TEST_APP_STORE_LEAF_UNDER_UNMARKED_CERT,
        privateKey: TEST_APP_STORE_LEAF_UNDER_UNMARKED_PRIVATE_KEY,
        intermediateCert: TEST_APP_STORE_UNMARKED_INTERMEDIATE_CERT,
      }),
    );
    expect(res.status).toBe(403);
  });

  it('rejects a JWS whose alg is not ES256', async () => {
    const res = await postNotification(
      await signJws(await rescindConsentPayload(), { alg: 'ES384' }),
    );
    expect(res.status).toBe(403);
  });

  it('rejects an x5c header that does not hold exactly three certificates', async () => {
    const res = await postNotification(
      await signJws(await rescindConsentPayload(), {
        x5c: [
          TEST_APP_STORE_LEAF_CERT,
          TEST_APP_STORE_INTERMEDIATE_CERT,
          TEST_APP_STORE_ROOT_CERT,
          TEST_APP_STORE_ROOT_CERT,
        ],
      }),
    );
    expect(res.status).toBe(403);
  });
});
