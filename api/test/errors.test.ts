import { createExecutionContext, env, SELF } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { deviceNotFound } from '../src/lib/errors';

const BASE = 'https://api.example.com';

function expected(code: string, error: string) {
  return { code, error };
}

function post(path: string, body: string, headers: Record<string, string> = {}) {
  return SELF.fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body,
  });
}

const INVALID_REQUEST = 'The request is not valid. Check what you entered and try again.';

describe('Error responses (API-075)', () => {
  it('answers unknown routes and missing sessions with full sentences (API-075, API-003)', async () => {
    const missing = await SELF.fetch(`${BASE}/nope`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual(
      expected('not_found', "We couldn't find that. It may have been deleted."),
    );

    const anonymous = await SELF.fetch(`${BASE}/user`);
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toEqual(
      expected('invalid_session', 'Your session has expired or is no longer valid. Log in again.'),
    );
  });

  it('answers a device that no longer exists with device_not_found (API-036, API-038)', async () => {
    const reply = deviceNotFound({
      json: (body: unknown, status?: unknown) => Response.json(body, { status: status as number }),
    } as never);
    expect(reply.status).toBe(404);
    expect(await reply.json()).toEqual(
      expected(
        'device_not_found',
        'This device was removed from the account. Log in again to keep monitoring.',
      ),
    );
  });

  it('carries developer details on validation failures and bad JSON (API-075, API-004)', async () => {
    for (const body of ['{}', '{not json']) {
      const res = await post('/login', body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        ...expected('invalid_request', INVALID_REQUEST),
        details: expect.any(Object),
      });
    }
  });

  it.each([
    ['/login', {}, 'The email or password you entered was incorrect.'],
    ['/d/device', { name: 'Laptop', platform: 'linux' }, 'Wrong email or password.'],
  ])(
    'answers a failed sign-in on %s with invalid_credentials (API-075)',
    async (path, extra, message) => {
      const res = await post(
        path,
        JSON.stringify({ email: 'nobody@example.com', password_auth: 'AAAA', ...extra }),
      );
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual(expected('invalid_credentials', message));
    },
  );

  it('builds the unsupported version reply the same way (API-075, API-005)', async () => {
    const res = await SELF.fetch(`${BASE}/v0/user`);
    expect(res.status).toBe(410);
    expect(await res.json()).toEqual(
      expected(
        'version_gone',
        'This API version is no longer supported. Update the app to continue.',
      ),
    );
  });

  it('keeps an unexpected failure out of the error text (API-075)', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failingDb = {
      prepare() {
        throw new Error('D1 is down');
      },
    };
    const res = await worker.fetch(
      new Request(`${BASE}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'nobody@example.com', password_auth: 'AAAA' }),
      }),
      { ...env, DB: failingDb as unknown as D1Database },
      createExecutionContext(),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject(
      expected('internal_error', 'Something went wrong on our side. Try again later.'),
    );
    logged.mockRestore();
  });
});
