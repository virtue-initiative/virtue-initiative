import {
  SELF,
  createExecutionContext,
  env,
  fetchMock,
  waitOnExecutionContext,
} from 'cloudflare:test';
import worker from '../src/index';
import { clearMockEmailDeliveries, listMockEmailDeliveries } from '../src/lib/email';
import { clearAnnouncementCache } from '../src/lib/announcements';
import { clearFeatureFlagCache } from '../src/lib/feature-flags';

export const BASE = 'http://localhost';

// Cloudflare's documented dummy Turnstile token. test/setup.ts stubs siteverify to accept only it.
export const TEST_TURNSTILE_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

async function sha256Bytes(input: string) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input)));
}

export async function passwordAuthFor(password: string) {
  return Buffer.from(await sha256Bytes(`auth:${password}`)).toString('base64');
}

export async function passwordSaltFor(seed: string) {
  return Buffer.from((await sha256Bytes(`salt:${seed}`)).slice(0, 16)).toString('base64');
}

export async function publicKeyFor(seed: string) {
  return Buffer.from(await sha256Bytes(`pub:${seed}`)).toString('base64');
}

export function privateKeyFor(seed: string) {
  return Buffer.from(`priv:${seed}`).toString('base64');
}

// An X-Wing public key is 1,216 bytes (BATCH-005). Its first 1,152 are ML-KEM coefficients, two in
// every three bytes, which the API checks are below 3329. Clearing the top bit of each keeps them so.
export async function xwingPublicKeyFor(seed: string) {
  const block = await sha256Bytes(`xwing-pub:${seed}`);
  const byteAt = (i: number) => {
    const byte = block[i % 32]!;
    if (i >= 1152 || i % 3 === 0) return byte;
    return i % 3 === 1 ? byte & 0xf7 : byte & 0x7f;
  };
  return Buffer.from(Array.from({ length: 1216 }, (_, i) => byteAt(i))).toString('base64');
}

/** The X-Wing fields of a signup, password reset or login request. */
export async function xwingKeysFor(seed: string) {
  return {
    xwing_pub_key: await xwingPublicKeyFor(seed),
    encrypted_xwing_priv_key: Buffer.from(`xwing-priv:${seed}`).toString('base64'),
  };
}

/** Makes an account from before X-Wing, which no endpoint can create any more. */
export async function removeXWingKey(userId: string) {
  await env.DB.prepare(
    'UPDATE users SET xwing_pub_key = NULL, encrypted_xwing_priv_key = NULL WHERE id = ?',
  )
    .bind(uuidToBytes(userId))
    .run();
}

export function uuidToBytes(uuid: string): ArrayBuffer {
  const normalized = normalizeUuidString(uuid);
  const hex = normalized.replace(/-/g, '');

  if (!hex) {
    throw new Error(`Invalid UUID: ${uuid}`);
  }

  const bytes = new Uint8Array(16);

  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }

  return bytes.buffer;
}

function normalizeUuidString(uuid: string): string {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid)) {
    return uuid.toLowerCase();
  }

  if (/^[0-9a-f]{32}$/i.test(uuid)) {
    const hex = uuid.toLowerCase();
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  throw new Error(`Invalid UUID: ${uuid}`);
}

function bytesToUuid(value: ArrayBuffer) {
  const bytes = new Uint8Array(value);

  if (bytes.byteLength !== 16) {
    return normalizeUuidString(new TextDecoder().decode(bytes));
  }

  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return normalizeUuidString(hex);
}

export async function signupAndGetCookie(
  email: string,
  password = 'password123',
  name?: string,
  timezone?: string,
): Promise<{ cookie: string; userId: string }> {
  const password_auth = await passwordAuthFor(password);
  const password_salt = await passwordSaltFor(email);
  const pub_key = await publicKeyFor(email);
  const priv_key = privateKeyFor(email);

  const requestRes = await SELF.fetch(`${BASE}/signup-request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, turnstile_token: TEST_TURNSTILE_TOKEN }),
  });

  if (!requestRes.ok) {
    throw new Error(`signup-request failed: ${requestRes.status} ${await requestRes.text()}`);
  }

  const deliveries = listMockEmailDeliveries();
  const signupDelivery = [...deliveries]
    .reverse()
    .find(
      (delivery) => delivery.kind === 'email_verification' && delivery.recipient_email === email,
    );

  if (!signupDelivery) {
    throw new Error(`signup verification delivery not found for ${email}`);
  }

  const verificationToken = extractTokenFromDelivery(signupDelivery, 'signup_token');
  if (!verificationToken) {
    throw new Error(`signup verification token not found for ${email}`);
  }

  const signupRes = await SELF.fetch(`${BASE}/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      verification_token: verificationToken,
      password_auth,
      password_salt,
      pub_key,
      encrypted_priv_key: priv_key,
      ...(await xwingKeysFor(email)),
      ...(name ? { name } : {}),
      ...(timezone ? { timezone } : {}),
    }),
  });

  if (!signupRes.ok) {
    throw new Error(`signup failed: ${signupRes.status} ${await signupRes.text()}`);
  }

  const signupBody = (await signupRes.json()) as { user: { id: string } };
  const setCookie = signupRes.headers.get('Set-Cookie') ?? '';
  const match = setCookie.match(/refresh_token=([^;]+)/);
  if (!match) {
    throw new Error('No refresh_token cookie in signup response');
  }
  return { cookie: match[1], userId: signupBody.user.id };
}

export function authHeaders(cookie: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Cookie: `refresh_token=${cookie}`,
  };
}

export async function createDeviceForUser(
  email: string,
  password = 'password123',
  name = 'Laptop',
  platform = 'linux',
  app_transaction_id?: string,
) {
  const password_auth = await passwordAuthFor(password);
  const res = await SELF.fetch(`${BASE}/d/device`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password_auth, name, platform, app_transaction_id }),
  });

  if (!res.ok) {
    throw new Error(`device creation failed: ${res.status} ${await res.text()}`);
  }

  const body = (await res.json()) as {
    token: string;
    settings: { id: string };
  };

  return { id: body.settings.id, refresh_token: body.token };
}

export function batchMetadataForm(input: {
  start_time: number;
  end_time: number;
  access_keys: Record<string, string>;
  event_counts?: { total?: number; high?: number; medium?: number; screenshot?: number };
  notifications?: unknown[];
  file?: File;
}): FormData {
  const form = new FormData();
  form.set(
    'metadata',
    JSON.stringify({
      start_time: input.start_time,
      end_time: input.end_time,
      access_keys: input.access_keys,
      event_counts: {
        total: input.event_counts?.total ?? 0,
        high: input.event_counts?.high ?? 0,
        medium: input.event_counts?.medium ?? 0,
        screenshot: input.event_counts?.screenshot ?? 0,
      },
      ...(input.notifications ? { notifications: input.notifications } : {}),
    }),
  );
  form.set('file', input.file ?? new File([new Uint8Array([1, 2, 3])], 'batch.enc'));
  return form;
}

export async function listEmailDeliveries() {
  return listMockEmailDeliveries();
}

export async function latestEmailToken(
  purpose: 'email_verification' | 'email_change' | 'password_reset' | 'signup',
) {
  const token = await env.DB.prepare(
    `SELECT id, user_id, email, purpose, token_hash, expires_at, consumed_at, created_at
     FROM email_tokens
     WHERE purpose = ?
     ORDER BY created_at DESC
     LIMIT 1`,
  )
    .bind(purpose)
    .first<{
      id: ArrayBuffer;
      user_id: ArrayBuffer | null;
      email: string;
      purpose: string;
      token_hash: string;
      expires_at: number;
      consumed_at: number | null;
      created_at: number;
    }>();

  if (!token) {
    return token;
  }

  return {
    ...token,
    id: bytesToUuid(token.id),
    user_id: token.user_id ? bytesToUuid(token.user_id) : null,
  };
}

export async function markUserEmailVerified(userId: string) {
  await env.DB.prepare('UPDATE users SET email_verified = 1 WHERE id = ?')
    .bind(uuidToBytes(userId))
    .run();
}

export async function markUserAdmin(userId: string) {
  await env.DB.prepare('INSERT OR IGNORE INTO admins (user_id, created_at) VALUES (?, ?)')
    .bind(uuidToBytes(userId), Math.floor(Date.now() / 1000))
    .run();
}

export function extractTokenFromDelivery(
  delivery: { metadata: string; text: string },
  param: string,
) {
  const metadata = JSON.parse(delivery.metadata) as Record<string, string>;
  const url = Object.values(metadata).find((value) => {
    if (typeof value !== 'string' || !value.includes('://')) {
      return false;
    }

    try {
      return new URL(value).searchParams.has(param);
    } catch {
      return false;
    }
  });
  if (url) {
    return new URL(url).searchParams.get(param);
  }

  const match = delivery.text.match(new RegExp(`[?&]${param}=([^\\s&]+)`));
  return match ? decodeURIComponent(match[1] ?? '') : null;
}

/**
 * How `https://<domain>/` answers the website check PATCH /user makes for a new DNS check
 * domain (API-020): an HTTP status, `'unreachable'` for a failed lookup, connection or
 * certificate, or `'hangs'` for no answer until the request is aborted. A domain not set
 * here answers 200. test/setup.ts serves these in place of the network.
 */
type WebsiteAnswer = number | 'unreachable' | 'hangs';
const websites = new Map<string, WebsiteAnswer>();
const websiteChecks: { domain: string; redirect?: RequestRedirect }[] = [];

export function setWebsite(domain: string, answer: WebsiteAnswer): void {
  websites.set(domain, answer);
}

/** Every website check made since the last clearDB(), oldest first. */
export function listWebsiteChecks(): { domain: string; redirect?: RequestRedirect }[] {
  return [...websiteChecks];
}

/** Answers a website check, or returns undefined for any other request. */
export function answerWebsiteCheck(url: string, init?: RequestInit): Promise<Response> | undefined {
  const match = /^https:\/\/([^/]+)\/$/.exec(url);
  if (!match || init?.method !== 'HEAD') return undefined;
  const domain = match[1]!;
  websiteChecks.push({ domain, redirect: init.redirect });
  const answer = websites.get(domain) ?? 200;
  if (answer === 'unreachable') {
    return Promise.reject(new TypeError(`${domain}: could not connect`));
  }
  if (answer === 'hangs') {
    return new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    });
  }
  return Promise.resolve(new Response(null, { status: answer }));
}

export async function clearDB(): Promise<void> {
  clearMockEmailDeliveries();
  websites.clear();
  websiteChecks.length = 0;
  clearFeatureFlagCache();
  clearAnnouncementCache();
  await env.DB.prepare('DELETE FROM feature_flags').run();
  await env.DB.prepare('DELETE FROM announcements').run();
  await env.DB.prepare('DELETE FROM analytics_snapshots').run();
  await env.DB.prepare('DELETE FROM admins').run();
  await env.DB.prepare('DELETE FROM email_tokens').run();
  await env.DB.prepare('DELETE FROM email_bounces').run();
  await env.DB.prepare('DELETE FROM user_sessions').run();
  await env.DB.prepare('DELETE FROM device_sessions').run();
  await env.DB.prepare('DELETE FROM batches').run();
  await env.DB.prepare('DELETE FROM locked_passwords').run();
  await env.DB.prepare('DELETE FROM partners').run();
  await env.DB.prepare('DELETE FROM devices').run();
  await env.DB.prepare('DELETE FROM users').run();
  await env.DONATE_DB.prepare('DELETE FROM newsletter_signups').run();
}

/** Sends a partner invite and returns the partnership id and the invite token from the logged email. */
export async function invitePartner(ownerCookie: string, email: string) {
  const res = await SELF.fetch(`${BASE}/partner`, {
    method: 'POST',
    headers: authHeaders(ownerCookie),
    body: JSON.stringify({ email }),
  });
  if (!res.ok) {
    throw new Error(`partner invite failed: ${res.status} ${await res.text()}`);
  }
  const { id } = (await res.json()) as { id: string };

  const delivery = [...listMockEmailDeliveries()]
    .reverse()
    .find((item) => item.kind === 'partner_invite' && item.recipient_email === email);
  if (!delivery) {
    throw new Error(`partner invite delivery not found for ${email}`);
  }
  const { inviteToken } = JSON.parse(delivery.metadata) as { inviteToken: string };
  return { id, token: inviteToken };
}

/** Accepts a partner invite as the user with `cookie` and returns the raw response. */
export function acceptPartnerInvite(cookie: string, token: string) {
  return SELF.fetch(`${BASE}/partner/accept`, {
    method: 'POST',
    headers: authHeaders(cookie),
    body: JSON.stringify({ token }),
  });
}

/** Uploads a batch as a device and returns the raw response. */
export function uploadBatch(deviceRefreshToken: string, form: FormData) {
  return SELF.fetch(`${BASE}/d/batch`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${deviceRefreshToken}` },
    body: form,
  });
}

/**
 * Calls the worker sending through SES, mocked, with the first send to a `refused` address
 * failing. Returns the response and the addresses tried. `fetchMock` must be active.
 */
export async function fetchWithFailedSend(url: string, init: RequestInit, refused: string[]) {
  const recipients: string[] = [];
  let failed = false;
  // Interceptors outlive the call, so this one stops matching once the call is over.
  let done = false;
  fetchMock
    .get('https://email.us-east-1.amazonaws.com')
    .intercept({ path: '/v2/email/outbound-emails', method: 'POST', body: () => !done })
    .reply((opts) => {
      const body = JSON.parse(String(opts.body)) as { Destination: { ToAddresses: string[] } };
      const to = body.Destination.ToAddresses[0];
      recipients.push(to);
      if (!failed && refused.includes(to)) {
        failed = true;
        return {
          statusCode: 400,
          data: JSON.stringify({ message: 'Refused.' }),
          responseOptions: { headers: { 'x-amzn-errortype': 'MessageRejected' } },
        };
      }
      return { statusCode: 200, data: JSON.stringify({ MessageId: 'sent' }) };
    })
    .persist();
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    new Request(url, init),
    { ...env, EMAIL_DELIVERY_MODE: 'ses' },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  done = true;
  return { response, recipients };
}
