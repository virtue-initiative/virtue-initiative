import { beforeEach, describe, expect, it } from 'vitest';
import { SELF } from 'cloudflare:test';
import { cookieOnly, postPasswordReset } from './auth-helpers';
import {
  BASE,
  clearDB,
  createDeviceForUser,
  markUserEmailVerified,
  signupAndGetCookie,
} from './helpers';

beforeEach(clearDB);

const postFrom = (ip: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
  SELF.fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip, ...headers },
    body: JSON.stringify(body),
  });

/**
 * Sends requests in batches of 10 until one is limited, and returns every response.
 *
 * Miniflare's RATE_LIMITER counts in fixed windows of the real clock (60 requests in 60 s, from
 * cloudflare.config.ts), so a window that ends partway starts the count again. 130 is more than
 * twice the limit, so one side of a single such reset still passes it. In batches, because 130 at
 * once has overloaded the test runner's connection to workerd in CI.
 */
async function sendUntilLimited(send: () => Promise<Response>) {
  const responses: Response[] = [];
  while (responses.length < 130 && !responses.some((res) => res.status === 429)) {
    responses.push(...(await Promise.all(Array.from({ length: 10 }, send))));
  }
  return responses;
}

describe('Per-device rate limiting (API-034)', () => {
  it('returns 429 once a device exceeds the configured request rate', async () => {
    await signupAndGetCookie('rate-limited@example.com');
    const device = await createDeviceForUser(
      'rate-limited@example.com',
      'password123',
      'Rate Limited Device',
      'linux',
    );
    const headers = { Authorization: `Bearer ${device.refresh_token}` };

    const responses = await sendUntilLimited(() => SELF.fetch(`${BASE}/d/device`, { headers }));

    const statuses = responses.map((res: Response) => res.status);
    expect(statuses).toContain(200);
    expect(statuses).toContain(429);

    const limited = responses.find((res: Response) => res.status === 429)!;
    expect(await limited.json()).toEqual({
      code: 'too_many_requests',
      error: 'Too many requests. Wait a moment and try again.',
    });
  }, 20000);

  it('does not rate limit two different devices independently of each other', async () => {
    await signupAndGetCookie('two-devices@example.com');
    const deviceA = await createDeviceForUser(
      'two-devices@example.com',
      'password123',
      'Device A',
      'linux',
    );
    const deviceB = await createDeviceForUser(
      'two-devices@example.com',
      'password123',
      'Device B',
      'macos',
    );

    const resA = await SELF.fetch(`${BASE}/d/device`, {
      headers: { Authorization: `Bearer ${deviceA.refresh_token}` },
    });
    const resB = await SELF.fetch(`${BASE}/d/device`, {
      headers: { Authorization: `Bearer ${deviceB.refresh_token}` },
    });

    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
  });
});

describe('Per-IP rate limiting of the account lookup routes (API-012, API-015)', () => {
  it('does not limit GET /user/login-material, which every login calls first (API-015)', async () => {
    // This route is not limited, so nothing here depends on a window: what matters is that 130
    // calls from one IP all succeed. Unlike the limited routes below, every one of these
    // reaches D1 (the 429 tests answer most of their burst before touching it). 130 at once
    // has twice dropped the test runner's connection to workerd ("Network connection lost" from
    // WorkersTestRunner.updateStackedStorage) when CI ran other files alongside, so send them
    // in batches of 10.
    const responses: Response[] = [];
    for (let sent = 0; sent < 130; sent += 10) {
      const batch = await Promise.all(
        Array.from({ length: 10 }, () =>
          SELF.fetch(`${BASE}/user/login-material?email=nobody%40example.com`, {
            headers: { 'CF-Connecting-IP': 'shared-by-many-logins' },
          }),
        ),
      );
      await Promise.all(batch.map((res: Response) => res.arrayBuffer()));
      responses.push(...batch);
    }
    expect(responses.map((res: Response) => res.status)).not.toContain(429);
  }, 20000);

  it.each([
    ['POST /password-reset', (ip: string) => postPasswordReset('nobody@example.com', {}, ip), 204],
    [
      'POST /d/link (API-080)',
      (ip: string) => postFrom(ip, '/d/link', { name: 'Desk', platform: 'linux' }),
      200,
    ],
    [
      'POST /email-verification/send (API-078)',
      (ip: string, cookie: string) =>
        postFrom(ip, '/email-verification/send', {}, cookieOnly(cookie)),
      204,
    ],
  ] as const)(
    '%s answers 429 once one IP exceeds the rate, without limiting other IPs',
    async (name, send, okStatus) => {
      // Confirmed, so that a request for another confirmation email sends none.
      const { cookie, userId } = await signupAndGetCookie('limited@example.com');
      await markUserEmailVerified(userId);
      const ip = `limited-${name}`;
      const responses = await sendUntilLimited(() => send(ip, cookie));
      const statuses = responses.map((res: Response) => res.status);
      expect(statuses).toContain(okStatus);
      expect(statuses).toContain(429);

      const limited = responses.find((res: Response) => res.status === 429)!;
      expect(await limited.json()).toEqual({
        code: 'too_many_requests',
        error: 'Too many requests. Wait a moment and try again.',
      });

      expect((await send(`other-${name}`, cookie)).status).toBe(okStatus);
    },
    20000,
  );
});
