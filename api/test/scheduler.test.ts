import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, fetchMock, SELF } from 'cloudflare:test';
import { createEmailBounce, listDigestActivity } from '../src/lib/db';
import { createSendPacer, runNotificationSchedule } from '../src/lib/scheduler';
import {
  authHeaders,
  BASE,
  clearDB,
  createDeviceForUser,
  listEmailDeliveries,
  markUserEmailVerified,
  signupAndGetCookie,
  uuidToBytes,
} from './helpers';

beforeEach(clearDB);
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const DAILY_BATCH_ID = '00000000-0000-4000-8000-000000000001';
const WEEKLY_BATCH_ID = '00000000-0000-4000-8000-000000000003';
const OLD_DAILY_BATCH_ID = '00000000-0000-4000-8000-000000000004';
const EMPTY_ACCESS_KEYS = JSON.stringify({ keys: {} });

// Signs up a watcher, verifies their email, has them accept an invite from
// each owner, and saves `settings` (daily digests unless given; new accounts
// default to weekly).
async function addVerifiedWatcher(
  ownerCookies: string | string[],
  email: string,
  settings: Record<string, string> = { email_frequency: 'daily' },
) {
  const { cookie, userId } = await signupAndGetCookie(email, 'pw');
  await markUserEmailVerified(userId);
  for (const ownerCookie of [ownerCookies].flat()) {
    await SELF.fetch(`${BASE}/partner`, {
      method: 'POST',
      headers: authHeaders(ownerCookie),
      body: JSON.stringify({ email }),
    });
    const invite = (await listEmailDeliveries())
      .filter(
        (delivery) => delivery.kind === 'partner_invite' && delivery.recipient_email === email,
      )
      .at(-1);
    const { inviteToken } = JSON.parse(invite!.metadata) as { inviteToken: string };
    await SELF.fetch(`${BASE}/partner/accept`, {
      method: 'POST',
      headers: authHeaders(cookie),
      body: JSON.stringify({ token: inviteToken }),
    });
  }
  await SELF.fetch(`${BASE}/user`, {
    method: 'PATCH',
    headers: authHeaders(cookie),
    body: JSON.stringify({ settings }),
  });
  return userId;
}

// Stores a batch the way POST /d/batch would, with created_at at its end_time
// unless given.
async function insertBatch(input: {
  id: string;
  userId: string;
  deviceId: string;
  start: number;
  end: number;
  high?: number;
  medium?: number;
  createdAt?: number;
}) {
  await env.DB.prepare(
    `INSERT INTO batches (id, user_id, device_id, start_time, end_time, access_keys, high_risk_count, medium_risk_count, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      uuidToBytes(input.id),
      uuidToBytes(input.userId),
      uuidToBytes(input.deviceId),
      input.start,
      input.end,
      EMPTY_ACCESS_KEYS,
      input.high ?? 0,
      input.medium ?? 0,
      input.createdAt ?? input.end,
    )
    .run();
}

// A window of `count` whole UTC days starting at `start`, as the digest query takes it.
function utcDays(start: number, count: number) {
  return {
    start,
    end: start + count * 24 * 60 * 60 * 1000,
    days: Array.from({ length: count }, (_, i) => ({ start: start + i * 24 * 60 * 60 * 1000 })),
  };
}

async function listDailyDigests() {
  return (await listEmailDeliveries()).filter((delivery) => delivery.kind === 'daily_digest');
}

describe('Notification scheduler (API-057)', () => {
  it('sends a daily digest at the configured local hour covering the previous local day', async () => {
    const now = Date.UTC(2026, 0, 6, 11, 5, 0);
    const previousWindowStart = Date.UTC(2026, 0, 5, 11, 0, 0);
    const withinWindowBatchStart = Date.UTC(2026, 0, 5, 10, 0, 0);
    const withinWindowBatchEnd = Date.UTC(2026, 0, 5, 12, 0, 0);
    // Ends at local midnight starting Jan 5 in New York, so it is Jan 4's.
    const oldBatchStart = Date.UTC(2026, 0, 5, 3, 0, 0);
    const oldBatchEnd = Date.UTC(2026, 0, 5, 5, 0, 0);

    const { cookie: ownerCookie, userId: ownerId } = await signupAndGetCookie(
      'digest-owner@example.com',
      'pw',
    );
    const { cookie: partnerCookie, userId: partnerUserId } = await signupAndGetCookie(
      'digest-partner@example.com',
      'pw',
    );
    await markUserEmailVerified(partnerUserId);
    await SELF.fetch(`${BASE}/user`, {
      method: 'PATCH',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ settings: { email_frequency: 'daily' } }),
    });

    const inviteRes = await SELF.fetch(`${BASE}/partner`, {
      method: 'POST',
      headers: authHeaders(ownerCookie),
      body: JSON.stringify({
        email: 'digest-partner@example.com',
      }),
    });
    await inviteRes.json();
    const inviteDelivery = (await listEmailDeliveries()).find(
      (delivery) =>
        delivery.kind === 'partner_invite' &&
        delivery.recipient_email === 'digest-partner@example.com',
    );
    const inviteMetadata = JSON.parse(inviteDelivery!.metadata) as { inviteToken: string };

    await SELF.fetch(`${BASE}/partner/accept`, {
      method: 'POST',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ token: inviteMetadata.inviteToken }),
    });
    await SELF.fetch(`${BASE}/user`, {
      method: 'PATCH',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({
        settings: { timezone: 'America/New_York' },
      }),
    });

    const device = await createDeviceForUser(
      'digest-owner@example.com',
      'pw',
      'Digest Device',
      'linux',
    );
    const silentDevice = await createDeviceForUser(
      'digest-owner@example.com',
      'pw',
      'Silent Device',
      'linux',
    );
    await env.DB.prepare('UPDATE devices SET created_at = ? WHERE id IN (?, ?)')
      .bind(previousWindowStart, uuidToBytes(device.id), uuidToBytes(silentDevice.id))
      .run();

    await env.DB.prepare(
      `INSERT INTO batches (id, user_id, device_id, start_time, end_time, access_keys, high_risk_count, medium_risk_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        uuidToBytes(DAILY_BATCH_ID),
        uuidToBytes(ownerId),
        uuidToBytes(device.id),
        withinWindowBatchStart,
        withinWindowBatchEnd,
        EMPTY_ACCESS_KEYS,
        1,
        0,
        withinWindowBatchEnd,
      )
      .run();

    await env.DB.prepare(
      `INSERT INTO batches (id, user_id, device_id, start_time, end_time, access_keys, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        uuidToBytes(OLD_DAILY_BATCH_ID),
        uuidToBytes(ownerId),
        uuidToBytes(device.id),
        oldBatchStart,
        oldBatchEnd,
        EMPTY_ACCESS_KEYS,
        oldBatchEnd,
      )
      .run();

    await runNotificationSchedule(env, now);

    const deliveries = await listEmailDeliveries();
    const digestDelivery = deliveries.find((delivery) => delivery.kind === 'daily_digest');
    expect(digestDelivery?.recipient_email).toBe('digest-partner@example.com');
    expect(digestDelivery?.status).toBe('sent');
    expect(digestDelivery?.text).toContain('Approximate screenshots available: 24');
    expect(digestDelivery?.text).toContain('High risk alerts and screenshots: 1');
    // Batches count as logs, so only the device without any is reported missing.
    expect(digestDelivery?.text).not.toContain('Digest Device: no logs');
    expect(digestDelivery?.text).toContain('Silent Device: no activity yesterday');
    expect(digestDelivery?.text).toContain(`${env.APP_URL}/settings`);
    // Links to the report for the covered day in the recipient's timezone
    // (06:05 America/New_York on Jan 6 covers Jan 5).
    const reportUrl = `${env.APP_URL}/report/${ownerId}?period=day&date=2026-01-05`;
    expect(digestDelivery?.text).toContain(`Read digest-owner@example.com's report: ${reportUrl}`);
    expect(digestDelivery?.html).toContain(`href="${reportUrl.replace('&', '&amp;')}"`);
    expect(deliveries.some((delivery) => delivery.kind === 'tamper_alert')).toBe(false);
  });

  it('sends one daily digest with separate summaries when a partner monitors multiple people', async () => {
    const now = Date.UTC(2026, 0, 6, 6, 5, 0);
    const previousDayStart = Date.UTC(2026, 0, 5, 0, 0, 0);
    const previousDayMid = Date.UTC(2026, 0, 5, 12, 0, 0);

    const { cookie: ownerOneCookie, userId: ownerOneId } = await signupAndGetCookie(
      'multi-owner-one@example.com',
      'pw',
      'Owner One',
    );
    const { cookie: ownerTwoCookie, userId: ownerTwoId } = await signupAndGetCookie(
      'multi-owner-two@example.com',
      'pw',
      'Owner Two',
    );
    const { cookie: partnerCookie, userId: partnerUserId } = await signupAndGetCookie(
      'multi-partner@example.com',
      'pw',
      'Partner',
    );
    await markUserEmailVerified(partnerUserId);
    await SELF.fetch(`${BASE}/user`, {
      method: 'PATCH',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ settings: { email_frequency: 'daily' } }),
    });

    for (const ownerCookie of [ownerOneCookie, ownerTwoCookie]) {
      const inviteRes = await SELF.fetch(`${BASE}/partner`, {
        method: 'POST',
        headers: authHeaders(ownerCookie),
        body: JSON.stringify({
          email: 'multi-partner@example.com',
        }),
      });
      await inviteRes.json();
    }

    const inviteDeliveries = (await listEmailDeliveries()).filter(
      (delivery) =>
        delivery.kind === 'partner_invite' &&
        delivery.recipient_email === 'multi-partner@example.com',
    );

    for (const delivery of inviteDeliveries) {
      const inviteMetadata = JSON.parse(delivery.metadata) as { inviteToken: string };
      await SELF.fetch(`${BASE}/partner/accept`, {
        method: 'POST',
        headers: authHeaders(partnerCookie),
        body: JSON.stringify({ token: inviteMetadata.inviteToken }),
      });
    }

    const ownerOneDevice = await createDeviceForUser(
      'multi-owner-one@example.com',
      'pw',
      'Owner One Device',
      'linux',
    );
    const ownerTwoDevice = await createDeviceForUser(
      'multi-owner-two@example.com',
      'pw',
      'Owner Two Device',
      'linux',
    );

    await env.DB.prepare(
      `INSERT INTO batches (id, user_id, device_id, start_time, end_time, access_keys, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        uuidToBytes('00000000-0000-4000-8000-000000000011'),
        uuidToBytes(ownerOneId),
        uuidToBytes(ownerOneDevice.id),
        previousDayStart,
        previousDayMid,
        EMPTY_ACCESS_KEYS,
        previousDayMid,
      )
      .run();

    await env.DB.prepare(
      `INSERT INTO batches (id, user_id, device_id, start_time, end_time, access_keys, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        uuidToBytes('00000000-0000-4000-8000-000000000012'),
        uuidToBytes(ownerTwoId),
        uuidToBytes(ownerTwoDevice.id),
        previousDayStart,
        previousDayMid,
        EMPTY_ACCESS_KEYS,
        previousDayMid,
      )
      .run();

    await runNotificationSchedule(env, now);

    const deliveries = await listEmailDeliveries();
    const digestDeliveries = deliveries.filter((delivery) => delivery.kind === 'daily_digest');
    expect(digestDeliveries).toHaveLength(1);
    expect(digestDeliveries[0]?.recipient_email).toBe('multi-partner@example.com');
    expect(digestDeliveries[0]?.text).toContain('summary for 2 monitored accounts');
    expect(digestDeliveries[0]?.text).toContain('Owner One');
    expect(digestDeliveries[0]?.text).toContain('Owner Two');
    for (const id of [ownerOneId, ownerTwoId]) {
      expect(digestDeliveries[0]?.text).toContain(`${env.APP_URL}/report/${id}?period=day`);
    }
  });

  it('sends weekly digests on Monday', async () => {
    const now = Date.UTC(2026, 0, 5, 6, 5, 0);
    const previousWeekStart = Date.UTC(2025, 11, 29, 0, 0, 0);
    const sundayMid = Date.UTC(2026, 0, 4, 12, 0, 0);

    const { cookie: ownerCookie, userId: ownerId } = await signupAndGetCookie(
      'twice-owner@example.com',
      'pw',
    );
    const { cookie: partnerCookie, userId: partnerUserId } = await signupAndGetCookie(
      'twice-partner@example.com',
      'pw',
    );
    await markUserEmailVerified(partnerUserId);

    const inviteRes = await SELF.fetch(`${BASE}/partner`, {
      method: 'POST',
      headers: authHeaders(ownerCookie),
      body: JSON.stringify({
        email: 'twice-partner@example.com',
      }),
    });
    const inviteDelivery = (await listEmailDeliveries()).find(
      (delivery) =>
        delivery.kind === 'partner_invite' &&
        delivery.recipient_email === 'twice-partner@example.com',
    );
    const inviteMetadata = JSON.parse(inviteDelivery!.metadata) as { inviteToken: string };

    await SELF.fetch(`${BASE}/partner/accept`, {
      method: 'POST',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ token: inviteMetadata.inviteToken }),
    });

    await inviteRes.json();
    await SELF.fetch(`${BASE}/user`, {
      method: 'PATCH',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ settings: { email_frequency: 'weekly' } }),
    });

    const device = await createDeviceForUser(
      'twice-owner@example.com',
      'pw',
      'Twice Device',
      'linux',
    );
    await env.DB.prepare(
      `INSERT INTO batches (id, user_id, device_id, start_time, end_time, access_keys, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        uuidToBytes(WEEKLY_BATCH_ID),
        uuidToBytes(ownerId),
        uuidToBytes(device.id),
        previousWeekStart,
        sundayMid,
        EMPTY_ACCESS_KEYS,
        sundayMid,
      )
      .run();

    await runNotificationSchedule(env, now);

    const deliveries = await listEmailDeliveries();
    const digestDelivery = deliveries.find((delivery) => delivery.kind === 'weekly_digest');
    expect(digestDelivery?.recipient_email).toBe('twice-partner@example.com');
    // The Monday 06:00 run covers the week ending Sunday, Jan 4.
    expect(digestDelivery?.text).toContain(
      `${env.APP_URL}/report/${ownerId}?period=week&date=2026-01-04`,
    );
  });

  it('keeps sending digests to other watchers when SES rejects one', async () => {
    const now = Date.UTC(2026, 0, 6, 6, 5, 0);
    const { cookie: ownerCookie } = await signupAndGetCookie('ses-owner@example.com', 'pw');
    const watcherEmails = [
      'ses-watcher-a@example.com',
      'ses-watcher-b@example.com',
      'ses-watcher-c@example.com',
    ];
    for (const email of watcherEmails) {
      await addVerifiedWatcher(ownerCookie, email);
    }

    const rejected = 'ses-watcher-b@example.com';
    const sesRecipients: string[] = [];
    fetchMock.activate();
    fetchMock.disableNetConnect();
    fetchMock
      .get('https://email.us-east-1.amazonaws.com')
      .intercept({ path: '/v2/email/outbound-emails', method: 'POST' })
      .reply((opts) => {
        const body = JSON.parse(String(opts.body)) as {
          Destination: { ToAddresses: string[] };
        };
        const recipient = body.Destination.ToAddresses[0];
        sesRecipients.push(recipient);
        if (recipient === rejected) {
          return {
            statusCode: 400,
            data: JSON.stringify({ message: 'Email address is not verified.' }),
            responseOptions: { headers: { 'x-amzn-errortype': 'MessageRejected' } },
          };
        }
        return { statusCode: 200, data: JSON.stringify({ MessageId: `msg-${recipient}` }) };
      })
      .times(watcherEmails.length);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      await expect(
        runNotificationSchedule({ ...env, EMAIL_DELIVERY_MODE: 'ses' }, now),
      ).rejects.toThrow('1 digest email(s) failed');
    } finally {
      fetchMock.deactivate();
    }

    expect(sesRecipients.sort()).toEqual(watcherEmails);
    expect(errors).toHaveBeenCalledWith('digest email failed', expect.anything());
  });

  it('retries a digest send that Cloudflare answers with a non-JSON 520 (API-067)', async () => {
    const now = Date.UTC(2026, 0, 6, 6, 5, 0);
    const { cookie: ownerCookie } = await signupAndGetCookie('retry-owner@example.com', 'pw');
    await addVerifiedWatcher(ownerCookie, 'retry-watcher@example.com');

    let attempts = 0;
    fetchMock.activate();
    fetchMock.disableNetConnect();
    fetchMock
      .get('https://email.us-east-1.amazonaws.com')
      .intercept({ path: '/v2/email/outbound-emails', method: 'POST' })
      .reply(() => {
        attempts += 1;
        if (attempts === 1) {
          return { statusCode: 520, data: 'error code: 520\n' };
        }
        return { statusCode: 200, data: JSON.stringify({ MessageId: 'msg-retried' }) };
      })
      .times(2);

    try {
      await runNotificationSchedule({ ...env, EMAIL_DELIVERY_MODE: 'ses' }, now);
    } finally {
      fetchMock.deactivate();
    }

    expect(attempts).toBe(2);
    expect(await listDailyDigests()).toEqual([]);
  });

  it('keeps sending digests to other watchers when one fails to build', async () => {
    const now = Date.UTC(2026, 0, 6, 6, 5, 0);
    const { cookie: ownerCookie } = await signupAndGetCookie('build-owner@example.com', 'pw');
    const brokenId = await addVerifiedWatcher(ownerCookie, 'build-broken@example.com');
    await addVerifiedWatcher(ownerCookie, 'build-ok@example.com');
    // An unknown timezone makes Intl throw while working out the window. It is
    // written directly, since the API refuses to save one.
    await env.DB.prepare('UPDATE users SET settings = ? WHERE id = ?')
      .bind(
        JSON.stringify({ email_frequency: 'daily', timezone: 'Not/AZone' }),
        uuidToBytes(brokenId),
      )
      .run();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(runNotificationSchedule(env, now)).rejects.toThrow('1 digest email(s) failed');

    const digests = await listDailyDigests();
    expect(digests.map((digest) => digest.recipient_email)).toEqual(['build-ok@example.com']);
    expect(errors).toHaveBeenCalledWith('digest email failed', expect.anything());
  });

  it('skips watchers whose email is not verified', async () => {
    const now = Date.UTC(2026, 0, 6, 6, 5, 0);
    const { cookie: ownerCookie } = await signupAndGetCookie('unverified-owner@example.com', 'pw');
    const watcherId = await addVerifiedWatcher(ownerCookie, 'unverified-watcher@example.com');
    await env.DB.prepare('UPDATE users SET email_verified = 0 WHERE id = ?')
      .bind(uuidToBytes(watcherId))
      .run();

    await runNotificationSchedule(env, now);

    expect(await listDailyDigests()).toEqual([]);
  });

  it('counts a digest to a permanently bounced address as skipped, not sent (API-056)', async () => {
    const now = Date.UTC(2026, 0, 6, 6, 5, 0);
    const { cookie: ownerCookie } = await signupAndGetCookie('bounce-owner@example.com', 'pw');
    await addVerifiedWatcher(ownerCookie, 'bounce-watcher@example.com');
    await addVerifiedWatcher(ownerCookie, 'bounce-ok@example.com');
    await createEmailBounce(env.DB, {
      id: crypto.randomUUID(),
      email: 'bounce-watcher@example.com',
      bounced_at: now - 60_000,
      reason: 'permanent',
    });
    // A temporary bounce does not stop a send.
    await createEmailBounce(env.DB, {
      id: crypto.randomUUID(),
      email: 'bounce-ok@example.com',
      bounced_at: now - 60_000,
      reason: 'temporary',
    });
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    await runNotificationSchedule(env, now);

    const digests = await listDailyDigests();
    expect(digests.map((digest) => digest.recipient_email)).toEqual(['bounce-ok@example.com']);
    expect(info).toHaveBeenCalledWith('digest run started', { due: 2 });
    expect(info).toHaveBeenCalledWith('digest run finished', {
      due: 2,
      sent: 1,
      skipped: 1,
      failed: 0,
    });
  });

  it('loads digest activity for more watched users than D1 allows bound parameters', async () => {
    const { userId: ownerId } = await signupAndGetCookie('many-owner@example.com', 'pw');
    const device = await createDeviceForUser('many-owner@example.com', 'pw', 'Many', 'linux');
    const batchStart = Date.UTC(2026, 0, 5, 12, 0, 0);
    await insertBatch({
      id: DAILY_BATCH_ID,
      userId: ownerId,
      deviceId: device.id,
      start: batchStart,
      end: batchStart + 60_000,
    });

    // More IDs than D1's 100 bound parameters, with the real user near the end.
    const userIds = Array.from({ length: 150 }, () => crypto.randomUUID());
    userIds[120] = ownerId;
    const rows = await listDigestActivity(
      env.DB,
      userIds,
      utcDays(Date.UTC(2026, 0, 5), 1),
      300_000,
    );

    expect(rows.map((row) => [row.owner, row.screenshots])).toEqual([[ownerId, 1]]);
  });

  it('sums digest activity in SQL and reports the days each device has logs on', async () => {
    const { userId: ownerId } = await signupAndGetCookie('days-owner@example.com', 'pw');
    const device = await createDeviceForUser('days-owner@example.com', 'pw', 'Days', 'linux');
    await env.DB.prepare('UPDATE devices SET created_at = ? WHERE id = ?')
      .bind(Date.UTC(2026, 0, 7, 12, 0, 0), uuidToBytes(device.id))
      .run();
    const batch = (id: string, start: number, end: number, high: number, medium: number) =>
      insertBatch({ id, userId: ownerId, deviceId: device.id, start, end, high, medium });
    // Jan 8 is day 3 of the window (from Jan 5), so this crosses from day 3
    // into day 4: 2 hours, 24 screenshots.
    await batch(
      '00000000-0000-4000-8000-000000000021',
      Date.UTC(2026, 0, 8, 23),
      Date.UTC(2026, 0, 9, 1),
      1,
      2,
    );
    // Jan 10 is day 5: 10 minutes, 2 screenshots.
    await batch(
      '00000000-0000-4000-8000-000000000022',
      Date.UTC(2026, 0, 10, 12, 30),
      Date.UTC(2026, 0, 10, 12, 40),
      0,
      1,
    );
    // Before the device existed: counted in the sums, but on no day.
    await batch(
      '00000000-0000-4000-8000-000000000023',
      Date.UTC(2026, 0, 6, 10),
      Date.UTC(2026, 0, 6, 10, 10),
      3,
      0,
    );

    const rows = await listDigestActivity(
      env.DB,
      [ownerId],
      utcDays(Date.UTC(2026, 0, 5), 7),
      300_000,
    );

    const groups = rows
      .map((row) => [row.first_day, row.last_day, row.screenshots, row.critical, row.warning])
      .sort((a, b) => (a[0] ?? -1) - (b[0] ?? -1));
    expect(groups).toEqual([
      [null, null, 2, 3, 0],
      [3, 4, 24, 1, 2],
      [5, 5, 2, 0, 1],
    ]);
  });

  it('bounds the digest batch query by created_at', async () => {
    const { userId: ownerId } = await signupAndGetCookie('bound-owner@example.com', 'pw');
    const device = await createDeviceForUser('bound-owner@example.com', 'pw', 'Bound', 'linux');
    const windowStart = Date.UTC(2026, 0, 5, 0, 0, 0);
    // POST /d/batch keeps end_time <= created_at, so a batch overlapping the
    // window can't have been stored over a day before it. This row breaks that
    // on purpose: it is only left out if the query bounds created_at.
    await insertBatch({
      id: DAILY_BATCH_ID,
      userId: ownerId,
      deviceId: device.id,
      start: windowStart + 60_000,
      end: windowStart + 120_000,
      createdAt: windowStart - 2 * 24 * 60 * 60 * 1000,
    });

    const rows = await listDigestActivity(env.DB, [ownerId], utcDays(windowStart, 1), 300_000);

    expect(rows.map((row) => row.screenshots)).toEqual([null]);
  });
});

describe('Notification scheduler missing days (API-057)', () => {
  it('names missing days by local date in a week with a clock change', async () => {
    // Monday Nov 2, 06:05 EST. The week is Oct 26 to Nov 1 in New York, and
    // the clocks went back on Nov 1, so its last day has 25 hours.
    const now = Date.UTC(2026, 10, 2, 11, 5);
    const { cookie: ownerCookie, userId: ownerId } = await signupAndGetCookie(
      'dst-owner@example.com',
      'pw',
    );
    await addVerifiedWatcher(ownerCookie, 'dst-watcher@example.com', {
      email_frequency: 'weekly',
      timezone: 'America/New_York',
    });
    const device = await createDeviceForUser('dst-owner@example.com', 'pw', 'Laptop', 'linux');
    await env.DB.prepare('UPDATE devices SET created_at = ? WHERE id = ?')
      .bind(Date.UTC(2026, 9, 1), uuidToBytes(device.id))
      .run();
    // A batch at 23:30 local on every day but Wednesday Oct 28. Oct 26 to 31
    // are EDT (UTC-4); the Nov 1 batch is in EST (UTC-5), the last half hour
    // of the week. Counting 24 hour days from the week's start would put it
    // on a day after the week and call Nov 1 missing.
    const evenings = [
      Date.UTC(2026, 9, 27, 3, 30),
      Date.UTC(2026, 9, 28, 3, 30),
      Date.UTC(2026, 9, 30, 3, 30),
      Date.UTC(2026, 9, 31, 3, 30),
      Date.UTC(2026, 10, 1, 3, 30),
      Date.UTC(2026, 10, 2, 4, 30),
    ];
    for (const [i, start] of evenings.entries()) {
      await insertBatch({
        id: `00000000-0000-4000-8000-0000000001${i}0`,
        userId: ownerId,
        deviceId: device.id,
        start,
        end: start + 20 * 60_000,
      });
    }

    await runNotificationSchedule(env, now);

    const digest = (await listEmailDeliveries()).find(
      (delivery) => delivery.kind === 'weekly_digest',
    );
    expect(digest?.text).toContain('Laptop: no activity on 2026-10-28\n');
  });
});

describe('Notification scheduler D1 use (API-057)', () => {
  // Counts the statements a run prepares.
  function countingEnv() {
    const counts = { statements: 0 };
    const db = new Proxy(env.DB, {
      get(target, prop) {
        const value = Reflect.get(target, prop) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          if (prop === 'prepare') counts.statements++;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    return { counts, env: { ...env, DB: db } };
  }

  it('makes the same D1 queries however many digests are due', async () => {
    const now = Date.UTC(2026, 0, 6, 6, 5, 0);
    const ownerCookies = [];
    for (const email of ['load-owner-a@example.com', 'load-owner-b@example.com']) {
      ownerCookies.push((await signupAndGetCookie(email, 'pw')).cookie);
    }
    // Every watcher watches both owners.
    const watcherEmails = [1, 2, 3, 4, 5].map((n) => `load-watcher-${n}@example.com`);
    for (const email of watcherEmails) {
      await addVerifiedWatcher(ownerCookies, email);
    }
    const { counts, env: countedEnv } = countingEnv();

    await runNotificationSchedule(countedEnv, now);

    const digests = await listDailyDigests();
    expect(digests.map((digest) => digest.recipient_email).sort()).toEqual(watcherEmails);
    for (const digest of digests) {
      expect(digest.text).toContain('summary for 2 monitored accounts');
    }
    // The partnerships (with each recipient's bounce), and the watched users'
    // activity. Per digest, this was 3 statements before.
    expect(counts).toEqual({ statements: 2 });
  });

  it("counts only each digest's own window when one run covers several", async () => {
    // At 01:05 UTC, 06:00 local has just passed in Asia/Kathmandu (00:15 UTC)
    // and Asia/Karachi (01:00 UTC), so both daily digests are due in this run.
    const now = Date.UTC(2026, 0, 6, 1, 5, 0);
    const { cookie: ownerCookie, userId: ownerId } = await signupAndGetCookie(
      'window-owner@example.com',
      'pw',
    );
    for (const timezone of ['Asia/Kathmandu', 'Asia/Karachi']) {
      const email = `window-${timezone.split('/')[1].toLowerCase()}@example.com`;
      await addVerifiedWatcher(ownerCookie, email, { email_frequency: 'daily', timezone });
    }
    const device = await createDeviceForUser('window-owner@example.com', 'pw', 'W', 'linux');
    const MIN = 60_000;
    // Local Jan 5 runs from Jan 4 18:15 UTC to Jan 5 18:15 UTC in Kathmandu
    // and from Jan 4 19:00 UTC to Jan 5 19:00 UTC in Karachi.
    // Only in Kathmandu's window: 2 screenshots.
    await insertBatch({
      id: DAILY_BATCH_ID,
      userId: ownerId,
      deviceId: device.id,
      start: Date.UTC(2026, 0, 4, 18, 30),
      end: Date.UTC(2026, 0, 4, 18, 30) + 10 * MIN,
    });
    // Only in Karachi's window: 4 screenshots.
    await insertBatch({
      id: WEEKLY_BATCH_ID,
      userId: ownerId,
      deviceId: device.id,
      start: Date.UTC(2026, 0, 5, 18, 30),
      end: Date.UTC(2026, 0, 5, 18, 30) + 20 * MIN,
    });

    await runNotificationSchedule(env, now);

    const digests = await listDailyDigests();
    const textFor = (email: string) =>
      digests.find((digest) => digest.recipient_email === email)?.text;
    expect(textFor('window-kathmandu@example.com')).toContain(
      'Approximate screenshots available: 2',
    );
    expect(textFor('window-karachi@example.com')).toContain('Approximate screenshots available: 4');
  });
});

describe('createSendPacer (API-057)', () => {
  it('spaces sends at least the interval apart', async () => {
    vi.useFakeTimers();
    const pace = createSendPacer(100);
    const releasedAt: number[] = [];
    const start = Date.now();

    const waits = [0, 1, 2].map(() => pace().then(() => releasedAt.push(Date.now() - start)));
    await vi.advanceTimersByTimeAsync(99);
    expect(releasedAt).toEqual([0]);
    await vi.advanceTimersByTimeAsync(101);
    await Promise.all(waits);

    expect(releasedAt).toEqual([0, 100, 200]);
  });

  it('does not wait when the last send was long enough ago', async () => {
    vi.useFakeTimers();
    const pace = createSendPacer(100);
    await pace();
    await vi.advanceTimersByTimeAsync(500);

    let released = false;
    void pace().then(() => (released = true));
    await vi.advanceTimersByTimeAsync(0);

    expect(released).toBe(true);
  });
});

describe('Digest failures and huge counts', () => {
  const monday = Date.UTC(2026, 0, 5, 6, 5, 0);

  async function watched(name: string, settings: Record<string, string>) {
    const owner = await signupAndGetCookie(`${name}-owner@example.com`, 'pw');
    await addVerifiedWatcher(owner.cookie, `${name}-watcher@example.com`, settings);
    return owner;
  }

  it('sends digests when stored counts are huge (API-038)', async () => {
    const { userId } = await watched('huge', { email_frequency: 'daily', timezone: 'UTC' });
    const device = await createDeviceForUser('huge-owner@example.com', 'pw', 'Desk', 'linux');
    const start = Date.UTC(2026, 0, 4, 12);
    for (const id of [DAILY_BATCH_ID, WEEKLY_BATCH_ID]) {
      await insertBatch({ id, userId, deviceId: device.id, start, end: start + 1000 });
    }
    await env.DB.prepare('UPDATE batches SET high_risk_count = 9223372036854775807').run();

    await runNotificationSchedule(env, monday);

    const [digest] = await listDailyDigests();
    expect(digest?.text).toContain('High risk alerts and screenshots: 2000000');
  });

  it('still sends other windows when one window fails to load (API-057)', async () => {
    await watched('day', { email_frequency: 'daily', timezone: 'UTC' });
    await watched('week', { email_frequency: 'weekly', timezone: 'UTC' });
    const weekStart = Date.UTC(2025, 11, 29);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = new Proxy(env.DB, {
      get(target, property) {
        if (property !== 'prepare') {
          const value = Reflect.get(target, property);
          return typeof value === 'function' ? value.bind(target) : value;
        }
        return (sql: string) => {
          const statement = target.prepare(sql);
          if (!sql.includes('first_day')) return statement;
          return {
            bind: (...args: unknown[]) => {
              if (args[1] === weekStart) throw new Error('load failed');
              return statement.bind(...args);
            },
          };
        };
      },
    });

    await expect(runNotificationSchedule({ ...env, DB: db }, monday)).rejects.toThrow(
      '1 digest email(s) failed',
    );
    expect(await listDailyDigests()).toHaveLength(1);
  });
});
