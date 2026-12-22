import { beforeEach, describe, expect, it } from 'vitest';
import { env, SELF } from 'cloudflare:test';
import { pruneExpiredDeviceLinks } from '../src/lib/retention';
import type { Env } from '../src/types/bindings';
import {
  BASE,
  clearDB,
  listEmailDeliveries,
  signupAndGetCookie,
  signupUnconfirmed,
} from './helpers';
import { bearer, cookieOnly, postAndSettle, postJson } from './auth-helpers';

beforeEach(clearDB);

interface Link {
  device_code: string;
  user_code: string;
  link_url: string;
  signup_url: string;
  enter_url: string;
  expires_at: number;
  poll_interval_seconds: number;
}

async function startLink(name = 'Desk', platform = 'linux') {
  const res = await postJson('/d/link', { name, platform });
  expect(res.status).toBe(200);
  return (await res.json()) as Link;
}

const getLink = (code: string, cookie?: string) =>
  SELF.fetch(`${BASE}/device/link/${encodeURIComponent(code)}`, {
    headers: cookie ? cookieOnly(cookie) : {},
  });
const approve = (code: string, cookie?: string) =>
  postJson(
    `/device/link/${encodeURIComponent(code)}/approve`,
    {},
    cookie ? cookieOnly(cookie) : {},
  );
const register = (device_code: string, extra: Record<string, unknown> = {}) =>
  postAndSettle('/d/device', { device_code, ...extra });
const registered = async (res: Response) => {
  expect(res.status).toBe(200);
  return (await res.json()) as {
    token: string;
    email: string;
    settings: { id: string; name: string; platform: string };
  };
};
const getDevice = (token: string) => SELF.fetch(`${BASE}/d/device`, { headers: bearer(token) });
const expireLinks = () => env.DB.prepare('UPDATE device_links SET expires_at = 1').run();

async function expectError(res: Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(await res.json()).toEqual({ code, error: expect.any(String) });
}

async function deviceNames(cookie: string) {
  const res = await SELF.fetch(`${BASE}/device`, { headers: cookieOnly(cookie) });
  return ((await res.json()) as { name: string }[]).map((device) => device.name);
}

describe('POST /d/link (API-080)', () => {
  it('returns a code to show, where to enter it, and how long it lasts (API-079, API-080)', async () => {
    const link = await startLink();
    expect(link.user_code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
    expect(link.device_code).toMatch(/^dlt_/);
    expect(link.link_url).toBe(`${env.APP_URL}/link?code=${link.user_code}`);
    expect(link.enter_url).toBe(`${env.APP_URL}/link`);
    const signup = new URL(link.signup_url);
    expect(signup.pathname).toBe('/signup');
    expect(signup.searchParams.get('to')).toBe(`/link?code=${link.user_code}`);
    expect(Math.abs(link.expires_at - Date.now() - 30 * 60 * 1000)).toBeLessThan(60_000);
    expect(link.poll_interval_seconds).toBe(3);
  });

  it('keeps the device code out of every URL and stores only its hash (API-079)', async () => {
    const link = await startLink();
    const { device_code, ...shown } = link;
    expect(JSON.stringify(shown)).not.toContain(device_code);
    const row = await env.DB.prepare('SELECT * FROM device_links').first();
    expect(JSON.stringify(row)).not.toContain(device_code);
  });

  it.each([
    [{ platform: 'linux' }],
    [{ name: 'Desk' }],
    [{ name: '', platform: 'linux' }],
    [{ name: 'x'.repeat(101), platform: 'linux' }],
  ])('answers 400 to %j (API-080)', async (body) => {
    expect((await postJson('/d/link', body)).status).toBe(400);
  });
});

describe('GET /device/link/:code (API-081)', () => {
  it('names the device for a signed-in user, however the code was typed (API-079, API-081)', async () => {
    const { cookie } = await signupAndGetCookie('owner@example.com');
    const { user_code } = await startLink('Work Laptop', 'windows');
    for (const typed of [
      user_code,
      user_code.toLowerCase(),
      user_code.replace('-', ''),
      ` ${user_code.replace('-', ' ')} `,
    ]) {
      const res = await getLink(typed, cookie);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        name: 'Work Laptop',
        platform: 'windows',
        approved: false,
      });
    }
  });

  it('needs a web session (API-081, API-082)', async () => {
    const { user_code } = await startLink();
    expect((await getLink(user_code)).status).toBe(401);
    expect((await approve(user_code)).status).toBe(401);
  });

  it('answers the same 404 for an unknown or expired code and for one another account approved, used or not (API-081, API-082)', async () => {
    const { cookie } = await signupAndGetCookie('owner@example.com');
    const { cookie: other } = await signupAndGetCookie('other@example.com');
    const taken = await startLink();
    expect((await approve(taken.user_code, other)).status).toBe(204);
    const used = await startLink();
    await approve(used.user_code, other);
    expect((await register(used.device_code)).status).toBe(200);

    for (const code of ['BBBB-BBBB', 'nonsense', taken.user_code, used.user_code]) {
      await expectError(await getLink(code, cookie), 404, 'link_not_found');
      await expectError(await approve(code, cookie), 404, 'link_not_found');
    }
    const expired = await startLink();
    await expireLinks();
    await expectError(await getLink(expired.user_code, cookie), 404, 'link_not_found');
    await expectError(await approve(expired.user_code, cookie), 404, 'link_not_found');
  });
});

describe('POST /device/link/:code/approve (API-082)', () => {
  it('can be repeated by the same account, and shows as approved to it (API-082)', async () => {
    const { cookie } = await signupAndGetCookie('owner@example.com');
    const { user_code } = await startLink();
    expect((await approve(user_code, cookie)).status).toBe(204);
    expect((await approve(user_code.toLowerCase(), cookie)).status).toBe(204);
    expect(await (await getLink(user_code, cookie)).json()).toMatchObject({ approved: true });
    expect(await deviceNames(cookie)).toEqual([]);
  });

  it('gives the device to only one of two accounts that approve at once (API-082)', async () => {
    const accounts = [
      await signupAndGetCookie('one@example.com'),
      await signupAndGetCookie('two@example.com'),
    ];
    const { user_code } = await startLink();
    const results = await Promise.all(accounts.map(({ cookie }) => approve(user_code, cookie)));
    expect(results.map((res) => res.status).sort()).toEqual([204, 404]);
  });
});

describe('POST /d/device with a device_code (API-035)', () => {
  it('waits for approval, then registers the device for whoever approved it (API-035)', async () => {
    const { cookie } = await signupAndGetCookie('owner@example.com');
    const link = await startLink();
    await expectError(await register(link.device_code), 409, 'link_pending');

    await approve(link.user_code, cookie);
    const { email, token } = await registered(await register(link.device_code));
    expect(email).toBe('owner@example.com');
    expect((await getDevice(token)).status).toBe(200);
    expect(await deviceNames(cookie)).toEqual(['Desk']);
  });

  it('registers the name and platform its approver was shown, whatever else is sent (API-035, API-079)', async () => {
    const { cookie } = await signupAndGetCookie('owner@example.com');
    const link = await startLink('Desk', 'linux');
    await approve(link.user_code, cookie);
    const sent = { name: 'Renamed', platform: 'windows' };
    const { settings } = await registered(await register(link.device_code, sent));
    expect(settings).toMatchObject({ name: 'Desk', platform: 'linux' });
    expect(await deviceNames(cookie)).toEqual(['Desk']);
  });

  it('gives the same device again when the reply was lost, with only the newest token working (API-035)', async () => {
    const { cookie } = await signupAndGetCookie('owner@example.com');
    const link = await startLink();
    await approve(link.user_code, cookie);
    const lost = await registered(await register(link.device_code));
    const again = await registered(await register(link.device_code));
    expect(again.settings.id).toBe(lost.settings.id);
    expect((await getDevice(lost.token)).status).toBe(401);
    expect((await getDevice(again.token)).status).toBe(200);
    expect(await deviceNames(cookie)).toEqual(['Desk']);
  });

  it('registers one device per link, even when asked twice at once (API-079)', async () => {
    const { cookie } = await signupAndGetCookie('owner@example.com');
    const link = await startLink();
    await approve(link.user_code, cookie);
    const [one, two] = await Promise.all(
      (await Promise.all([register(link.device_code), register(link.device_code)])).map(registered),
    );
    expect(one.settings.id).toBe(two.settings.id);
    expect(await deviceNames(cookie)).toHaveLength(1);
  });

  it('emails about a returning device once, however often its reply was lost (API-035)', async () => {
    const { cookie } = await signupAndGetCookie('owner@example.com');
    const signIn = async (extra: Record<string, unknown>) => {
      const link = await startLink();
      await approve(link.user_code, cookie);
      await register(link.device_code, extra);
      return registered(await register(link.device_code, extra));
    };
    const device_id = (await signIn({})).settings.id;
    const emails = async () =>
      (await listEmailDeliveries()).filter((d) => d.kind === 'device_signed_back_in');
    expect(await emails()).toHaveLength(0);
    expect((await signIn({ device_id })).settings.id).toBe(device_id);
    expect(await emails()).toHaveLength(1);
  });

  it('keeps the token a retry got when the request before it finishes later (API-035)', async () => {
    const { cookie } = await signupAndGetCookie('late@example.com');
    const link = await startLink();
    await approve(link.user_code, cookie);
    const retry = await registered(await register(link.device_code));
    // To the request below, this token was made after it arrived.
    await env.DB.prepare('UPDATE device_sessions SET created_at = created_at + 60000').run();
    await registered(await register(link.device_code));
    expect((await getDevice(retry.token)).status).toBe(200);
  });

  it('still emails about a returning device when the first request broke off (API-035)', async () => {
    const { cookie } = await signupAndGetCookie('broken@example.com');
    const returning = async () =>
      (await listEmailDeliveries()).filter((d) => d.kind === 'device_signed_back_in').length;
    const first = await startLink();
    await approve(first.user_code, cookie);
    const device = await registered(await register(first.device_code));
    await postJson('/d/logout', {}, bearer(device.token));

    const link = await startLink();
    await approve(link.user_code, cookie);
    // As left by a request that stopped right after claiming the link.
    await env.DB.prepare(
      'UPDATE device_links SET device_id = (SELECT id FROM devices) WHERE device_id IS NULL',
    ).run();
    const replies = await Promise.all([register(link.device_code), register(link.device_code)]);
    for (const reply of replies) {
      expect((await registered(reply)).settings.id).toBe(device.settings.id);
    }
    expect(await returning()).toBe(1);
  });

  it('gives nothing more once its device has signed out or been deleted (API-035, API-031, API-037)', async () => {
    const { cookie } = await signupAndGetCookie('owner@example.com');
    const signedIn = async () => {
      const link = await startLink();
      await approve(link.user_code, cookie);
      return { code: link.device_code, ...(await registered(await register(link.device_code))) };
    };
    const out = await signedIn();
    expect((await postJson('/d/logout', {}, bearer(out.token))).status).toBe(204);
    const deleted = await signedIn();
    const res = await SELF.fetch(`${BASE}/device/${deleted.settings.id}`, {
      method: 'DELETE',
      headers: cookieOnly(cookie),
    });
    expect(res.status).toBe(204);
    for (const { code } of [out, deleted]) {
      await expectError(await register(code), 400, 'link_expired');
    }
  });

  it('refuses the code people see, an unknown code and an expired link, approved or not (API-035, API-079)', async () => {
    const { cookie } = await signupAndGetCookie('owner@example.com');
    const waiting = await startLink();
    const approved = await startLink();
    await approve(approved.user_code, cookie);
    await expireLinks();
    for (const code of [
      waiting.device_code,
      approved.device_code,
      approved.user_code,
      'dlt_unknown',
    ]) {
      await expectError(await register(code), 400, 'link_expired');
    }
    expect(await deviceNames(cookie)).toEqual([]);
  });

  it('restores a device its approver owns, and not one of somebody else (API-035)', async () => {
    const { cookie } = await signupAndGetCookie('owner@example.com');
    const { cookie: other } = await signupAndGetCookie('other@example.com');
    const signIn = async (session: string, device_id?: string) => {
      const link = await startLink();
      await approve(link.user_code, session);
      const res = await register(link.device_code, { device_id });
      return ((await res.json()) as { settings: { id: string } }).settings.id;
    };
    const first = await signIn(cookie);
    expect(await signIn(cookie, first)).toBe(first);
    expect(await signIn(other, first)).not.toBe(first);
  });

  it('works for an account made a moment ago whose email is not confirmed (API-077)', async () => {
    const link = await startLink();
    const { cookie } = await signupUnconfirmed('new@example.com');
    await approve(link.user_code, cookie);
    const res = await register(link.device_code);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ settings: { owner_email_verified: false } });
  });
});

describe('Expired device links (API-079)', () => {
  it('are deleted by the hourly job, which keeps the rest', async () => {
    await startLink('Old');
    await expireLinks();
    await startLink('New');
    expect(await pruneExpiredDeviceLinks(env as unknown as Env)).toBe(1);
    const { results } = await env.DB.prepare('SELECT device_name FROM device_links').all();
    expect(results).toEqual([{ device_name: 'New' }]);
  });
});

describe('Per-account rate limiting of device codes (API-081, API-082)', () => {
  it.each([
    ['GET /device/link/:code (API-081)', 'GET', ''],
    ['POST /device/link/:code/approve (API-082)', 'POST', '/approve'],
  ])(
    '%s answers 429 once one account exceeds the rate, from any IP, without limiting others',
    async (_name, method, suffix) => {
      const { cookie } = await signupAndGetCookie('guesser@example.com');
      const { cookie: other } = await signupAndGetCookie('other@example.com');
      const guess = (session: string, ip = crypto.randomUUID()) =>
        SELF.fetch(`${BASE}/device/link/BBBB-BBBB${suffix}`, {
          method,
          headers: { ...cookieOnly(session), 'CF-Connecting-IP': ip },
        });
      // 130 for the reason given in rate-limit.test.ts's per-device test. Last in this file, since
      // the simulated database is slow for a while after such a burst.
      const responses = await Promise.all(Array.from({ length: 130 }, () => guess(cookie)));
      const statuses = responses.map((res: Response) => res.status);
      expect(new Set(statuses)).toEqual(new Set([404, 429]));
      const limited = responses.find((res: Response) => res.status === 429)!;
      expect(await limited.json()).toMatchObject({ code: 'too_many_requests' });
      expect((await guess(other)).status).toBe(404);
    },
    20000,
  );
});
