import { expect } from 'vitest';
import { createExecutionContext, env, SELF, waitOnExecutionContext } from 'cloudflare:test';
import worker from '../src/index';
import { createEmailToken } from '../src/lib/db';
import { generateOpaqueToken, hashOpaqueToken } from '../src/lib/tokens';
import type { Env } from '../src/types/bindings';
import {
  BASE,
  TEST_TURNSTILE_TOKEN,
  passwordAuthFor,
  passwordSaltFor,
  publicKeyFor,
  privateKeyFor,
  xwingKeysFor,
  uuidToBytes,
  signupFieldsFor,
  listEmailDeliveries,
  extractTokenFromDelivery,
} from './helpers';

// Helpers shared by auth-edge-cases.test.ts and device-auth.test.ts. They only use HTTP, plus
// D1 for setup that has no endpoint (expiring a token, recording a bounce).

export function postJson(path: string, body: unknown, headers: Record<string, string> = {}) {
  return SELF.fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

export function cookieFrom(res: Response): string | undefined {
  return (res.headers.get('set-cookie') ?? '').match(/refresh_token=([^;]*)/)?.[1];
}

export function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

export function cookieOnly(token: string): Record<string, string> {
  return { Cookie: `refresh_token=${token}` };
}

export async function login(email: string, password = 'password123', extra = {}) {
  return postJson('/login', { email, password_auth: await passwordAuthFor(password), ...extra });
}

export async function loginCookie(email: string, password = 'password123') {
  const res = await login(email, password);
  if (res.status !== 204) throw new Error(`login failed: ${res.status}`);
  return cookieFrom(res)!;
}

/**
 * Plants a signup link as emailed by an earlier version (API-010), which no endpoint sends any
 * more, and returns its token.
 */
export async function oldSignupLinkToken(email: string): Promise<string> {
  const token = generateOpaqueToken('signup');
  const now = Date.now();
  await createEmailToken(env.DB, {
    id: crypto.randomUUID(),
    user_id: null,
    email: email.toLowerCase(),
    purpose: 'signup',
    token_hash: hashOpaqueToken(token),
    expires_at: now + 60_000,
    created_at: now,
  });
  return token;
}

/** The body of a POST /signup for an emailed link from an earlier version. */
export async function signupBody(email: string, token: string, extra = {}) {
  return { verification_token: token, ...(await signupFieldsFor(email)), ...extra };
}

/** Sends a one-step POST /signup (API-010). */
export async function signUp(email: string, extra: Record<string, unknown> = {}) {
  return postJson('/signup', {
    email,
    turnstile_token: TEST_TURNSTILE_TOKEN,
    ...(await signupFieldsFor(email)),
    ...extra,
  });
}

/**
 * Sends a POST straight to the worker and waits for the work it does after responding, so the
 * test can check what was sent. `atReply` runs when the response is ready, before that wait.
 */
export async function postAndSettle(
  path: string,
  body: unknown,
  {
    headers = {},
    bindings = {},
    atReply,
  }: {
    headers?: Record<string, string>;
    bindings?: Partial<Env>;
    atReply?: () => Promise<void>;
  } = {},
) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }),
    { ...env, ...bindings },
    ctx,
  );
  await atReply?.();
  await waitOnExecutionContext(ctx);
  return res;
}

/**
 * POST /password-reset, which sends its email after responding (API-012). Each call gets its own
 * IP, because the rate limiter's window outlives a single test.
 */
export function postPasswordReset(
  email: string,
  bindings: Partial<Env> = {},
  ip: string = crypto.randomUUID(),
) {
  return postAndSettle(
    '/password-reset',
    { email },
    { headers: { 'CF-Connecting-IP': ip }, bindings },
  );
}

/** Sends POST /password-reset and returns the token from the reset link, if one was emailed. */
export async function requestPasswordResetToken(email: string): Promise<string> {
  const before = (await listEmailDeliveries()).length;
  const res = await postPasswordReset(email);
  if (res.status !== 204) throw new Error(`password-reset failed: ${res.status}`);
  const delivery = (await listEmailDeliveries())
    .slice(before)
    .find((d) => d.kind === 'password_reset');
  const token = delivery && extractTokenFromDelivery(delivery, 'token');
  if (!token) throw new Error('no reset token delivered');
  return token;
}

export async function newPasswordMaterial(email: string, password: string, tag = 'new') {
  return {
    password_auth: await passwordAuthFor(password),
    password_salt: await passwordSaltFor(`${email}:${tag}`),
    pub_key: await publicKeyFor(`${email}:${tag}`),
    encrypted_priv_key: privateKeyFor(`${email}:${tag}`),
    ...(await xwingKeysFor(`${email}:${tag}`)),
  };
}

/** Makes every email token for `email` already expired. */
export async function expireEmailTokens(email: string) {
  await env.DB.prepare('UPDATE email_tokens SET expires_at = 1 WHERE email = ?').bind(email).run();
}

export async function expireWebSessions(userId: string) {
  await env.DB.prepare('UPDATE user_sessions SET expires_at = 1 WHERE user_id = ?')
    .bind(uuidToBytes(userId))
    .run();
}

export async function expireDeviceSessions(deviceId: string) {
  await env.DB.prepare('UPDATE device_sessions SET expires_at = 1 WHERE device_id = ?')
    .bind(uuidToBytes(deviceId))
    .run();
}

export async function recordBounce(email: string, reason: 'permanent' | 'temporary' = 'permanent') {
  await env.DB.prepare(
    'INSERT INTO email_bounces (id, email, bounced_at, reason) VALUES (?, ?, ?, ?)',
  )
    .bind(uuidToBytes(crypto.randomUUID()), email, Date.now(), reason)
    .run();
}

/** The comparable parts of a response: status, body text and content type. */
export async function snapshot(res: Response) {
  return {
    status: res.status,
    contentType: res.headers.get('content-type'),
    body: await res.text(),
  };
}

/**
 * Sends `request` with `meanwhile` run just before the first statement matching `sql` is
 * executed, which is how a second request lands in the middle of the first.
 */
export async function sendWithRequestInBetween(
  request: Request,
  sql: RegExp,
  meanwhile: () => Promise<void>,
) {
  let pending: (() => Promise<void>) | null = meanwhile;
  const originals = new WeakMap<object, { target: D1PreparedStatement; query: string }>();
  const interrupt = async () => {
    const run = pending;
    pending = null;
    await run?.();
  };
  const hooked = (statement: D1PreparedStatement, query: string): D1PreparedStatement => {
    const proxy = new Proxy(statement, {
      get(target, name) {
        if (name === 'bind') {
          return (...args: unknown[]) => hooked(target.bind(...args), query);
        }
        if (name === 'run' && sql.test(query)) {
          return async () => {
            await interrupt();
            return target.run();
          };
        }
        const value = Reflect.get(target, name);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    originals.set(proxy, { target: statement, query });
    return proxy;
  };
  const db = new Proxy(env.DB, {
    get(target, name) {
      if (name === 'prepare') return (query: string) => hooked(target.prepare(query), query);
      if (name === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          const plain = statements.map((statement) => originals.get(statement)!);
          if (plain.some(({ query }) => sql.test(query))) await interrupt();
          return target.batch(plain.map((statement) => statement.target));
        };
      }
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
