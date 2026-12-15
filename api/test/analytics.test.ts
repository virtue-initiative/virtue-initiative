import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import worker from '../src/index';
import { CRONS } from '../src/crons';
import { computeAnalyticsMetrics, snapshotAnalytics } from '../src/lib/analytics';
import { perPersonAverage } from '../../shared-web/types';
import { clearDB, createDeviceForUser, signupAndGetCookie, uuidToBytes } from './helpers';

beforeEach(clearDB);

const DAY_MS = 24 * 60 * 60 * 1000;
const EMPTY_ACCESS_KEYS = JSON.stringify({ keys: {} });

async function insertBatch(userId: string, deviceId: string, createdAt: number) {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO batches (id, user_id, device_id, start_time, end_time, access_keys, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      uuidToBytes(id),
      uuidToBytes(userId),
      uuidToBytes(deviceId),
      createdAt,
      createdAt,
      EMPTY_ACCESS_KEYS,
      createdAt,
    )
    .run();
}

async function insertPartner(
  watchingUserId: string,
  watcherEmail: string,
  status: 'accepted' | 'pending',
  now: number,
  watcherUserId?: string,
) {
  await env.DB.prepare(
    `INSERT INTO partners (id, watching_user_id, watcher_user_id, watcher_email, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      uuidToBytes(crypto.randomUUID()),
      uuidToBytes(watchingUserId),
      watcherUserId ? uuidToBytes(watcherUserId) : null,
      watcherEmail,
      status,
      now,
      now,
    )
    .run();
}

async function setUserCreatedAt(userId: string, createdAt: number) {
  await env.DB.prepare('UPDATE users SET created_at = ? WHERE id = ?')
    .bind(createdAt, uuidToBytes(userId))
    .run();
}

describe('computeAnalyticsMetrics (API-051)', () => {
  it('returns zeros on an empty database', async () => {
    const metrics = await computeAnalyticsMetrics(env.DB, env.DONATE_DB, Date.now());

    expect(metrics.users).toEqual({ total: 0, verified: 0, new_1d: 0, new_7d: 0, new_30d: 0 });
    expect(metrics.active_users).toEqual({ d1: 0, d7: 0, d30: 0 });
    expect(metrics.uploading_users).toEqual({ d1: 0, d7: 0, d30: 0 });
    expect(metrics.active_devices).toEqual({ d1: 0, d7: 0, d30: 0 });
    expect(metrics.devices).toEqual({ total: 0, owners: 0, by_platform: {}, by_version: {} });
    expect(metrics.batches).toEqual({ total: 0, d1: 0, d7: 0 });
    expect(metrics.partners).toEqual({ total: 0, accepted: 0, pending: 0, watched_users: 0 });
    expect(metrics.locked_passwords).toEqual({ total: 0 });
    expect(metrics.newsletter).toEqual({ subscribers: 0 });
  });

  it('counts users, devices, batches, and partners against the windows', async () => {
    const now = Date.now();
    const { userId: aliceId } = await signupAndGetCookie('alice@example.com');
    const { userId: bobId } = await signupAndGetCookie('bob@example.com');
    const { userId: carolId } = await signupAndGetCookie('carol@example.com');
    await setUserCreatedAt(aliceId, now - 2 * DAY_MS);
    await setUserCreatedAt(bobId, now - 10 * DAY_MS);
    await setUserCreatedAt(carolId, now - 40 * DAY_MS);

    const aliceLaptop = await createDeviceForUser('alice@example.com', 'password123', 'L', 'linux');
    const alicePhone = await createDeviceForUser(
      'alice@example.com',
      'password123',
      'P',
      'android',
    );
    const bobLaptop = await createDeviceForUser('bob@example.com', 'password123', 'L', 'linux');
    const bobOld = await createDeviceForUser('bob@example.com', 'password123', 'Old', 'mac');
    await env.DB.prepare('UPDATE devices SET deleted_at = ? WHERE id = ?')
      .bind(now, uuidToBytes(bobOld.id))
      .run();
    // Signup verifies the address (device login needs it), so knock two back after.
    await env.DB.prepare('UPDATE users SET email_verified = 0 WHERE id IN (?, ?)')
      .bind(uuidToBytes(bobId), uuidToBytes(carolId))
      .run();

    await insertBatch(aliceId, aliceLaptop.id, now - 60_000); // 1d, 7d, 30d
    await insertBatch(aliceId, alicePhone.id, now - 3 * DAY_MS); // 7d, 30d
    await insertBatch(bobId, bobLaptop.id, now - 20 * DAY_MS); // 30d only
    await insertBatch(bobId, bobLaptop.id, now - 45 * DAY_MS); // outside every window

    await insertPartner(aliceId, 'w1@example.com', 'accepted', now);
    await insertPartner(aliceId, 'w2@example.com', 'accepted', now);
    await insertPartner(bobId, 'w3@example.com', 'accepted', now);
    await insertPartner(carolId, 'w4@example.com', 'pending', now);

    await env.DB.prepare(
      `INSERT INTO locked_passwords (id, owner_id, label, wrapped_value, deleted_at, created_at)
       VALUES (?, ?, 'a', 'x', NULL, ?), (?, ?, 'b', 'y', ?, ?)`,
    )
      .bind(
        uuidToBytes(crypto.randomUUID()),
        uuidToBytes(aliceId),
        now,
        uuidToBytes(crypto.randomUUID()),
        uuidToBytes(aliceId),
        now,
        now,
      )
      .run();

    const metrics = await computeAnalyticsMetrics(env.DB, env.DONATE_DB, now);

    expect(metrics.users).toEqual({ total: 3, verified: 1, new_1d: 0, new_7d: 1, new_30d: 2 });
    expect(metrics.active_users).toEqual({ d1: 1, d7: 1, d30: 2 });
    expect(metrics.uploading_users).toEqual({ d1: 1, d7: 1, d30: 2 });
    // alice: laptop (1d) + phone (3d); bob: one laptop with uploads at 20d and 45d.
    expect(metrics.active_devices).toEqual({ d1: 1, d7: 2, d30: 3 });
    expect(metrics.devices).toEqual({
      total: 3,
      owners: 2, // carol has no device
      by_platform: { linux: 2, android: 1 },
      by_version: { linux: { unknown: 2 }, android: { unknown: 1 } },
    });
    expect(metrics.batches).toEqual({ total: 4, d1: 1, d7: 2 });
    expect(metrics.partners).toEqual({ total: 4, accepted: 3, pending: 1, watched_users: 2 });
    expect(metrics.locked_passwords).toEqual({ total: 1 });
    expect(metrics.newsletter).toEqual({ subscribers: 0 });
  });

  // API-051
  it('counts live devices per platform and version, with unknown for none', async () => {
    await signupAndGetCookie('alice@example.com');
    const a = await createDeviceForUser('alice@example.com', 'password123', 'A', 'linux');
    const b = await createDeviceForUser('alice@example.com', 'password123', 'B', 'linux');
    const c = await createDeviceForUser('alice@example.com', 'password123', 'C', 'linux');
    const d = await createDeviceForUser('alice@example.com', 'password123', 'D', 'android');
    const gone = await createDeviceForUser('alice@example.com', 'password123', 'E', 'android');
    const set = (id: string, version: string | null, deleted: number | null = null) =>
      env.DB.prepare('UPDATE devices SET app_version = ?, deleted_at = ? WHERE id = ?')
        .bind(version, deleted, uuidToBytes(id))
        .run();
    await set(a.id, '0.1.10');
    await set(b.id, '0.1.10');
    await set(c.id, null);
    await set(d.id, '0.1.9');
    await set(gone.id, '0.1.9', Date.now());

    const metrics = await computeAnalyticsMetrics(env.DB, env.DONATE_DB, Date.now());

    expect(metrics.devices.by_version).toEqual({
      linux: { '0.1.10': 2, unknown: 1 },
      android: { '0.1.9': 1 },
    });
  });

  it('counts accepted watchers of uploaders as active users without double-counting', async () => {
    const now = Date.now();
    const { userId: aliceId } = await signupAndGetCookie('alice@example.com');
    const { userId: bobId } = await signupAndGetCookie('bob@example.com');
    const { userId: carolId } = await signupAndGetCookie('carol@example.com');
    const { userId: daveId } = await signupAndGetCookie('dave@example.com');
    const { userId: eveId } = await signupAndGetCookie('eve@example.com');
    const { userId: frankId } = await signupAndGetCookie('frank@example.com');
    const { userId: graceId } = await signupAndGetCookie('grace@example.com');

    const aliceDevice = await createDeviceForUser('alice@example.com');
    const bobDevice = await createDeviceForUser('bob@example.com');
    const frankDevice = await createDeviceForUser('frank@example.com');

    await insertBatch(aliceId, aliceDevice.id, now - 60_000); // 1d, 7d, 30d
    await insertBatch(bobId, bobDevice.id, now - 3 * DAY_MS); // 7d, 30d
    await insertBatch(frankId, frankDevice.id, now - 20 * DAY_MS); // 30d

    // bob both uploads and watches alice; carol watches both alice and bob.
    await insertPartner(aliceId, 'bob@example.com', 'accepted', now, bobId);
    await insertPartner(aliceId, 'carol@example.com', 'accepted', now, carolId);
    await insertPartner(bobId, 'carol@example.com', 'accepted', now, carolId);
    // Pending partnership does not make dave active.
    await insertPartner(aliceId, 'dave@example.com', 'pending', now, daveId);
    // Reverse direction: alice watches eve, who never uploaded, so eve is not active.
    await insertPartner(eveId, 'alice@example.com', 'accepted', now, aliceId);
    // grace watches frank (30d uploader only).
    await insertPartner(frankId, 'grace@example.com', 'accepted', now, graceId);

    const metrics = await computeAnalyticsMetrics(env.DB, env.DONATE_DB, now);

    expect(metrics.uploading_users).toEqual({ d1: 1, d7: 2, d30: 3 });
    expect(metrics.active_users).toEqual({ d1: 3, d7: 3, d30: 5 });
    expect(metrics.active_devices).toEqual({ d1: 1, d7: 2, d30: 3 });
    expect(perPersonAverage(metrics.active_devices.d7, metrics.uploading_users!.d7)).toBe(1);
  });

  it('counts confirmed newsletter subscribers that have not unsubscribed', async () => {
    await env.DONATE_DB.batch([
      env.DONATE_DB.prepare(
        'INSERT INTO newsletter_signups (email, confirmed_at) VALUES (?, 100)',
      ).bind('one@example.com'),
      env.DONATE_DB.prepare(
        'INSERT INTO newsletter_signups (email, confirmed_at) VALUES (?, 200)',
      ).bind('two@example.com'),
      env.DONATE_DB.prepare('INSERT INTO newsletter_signups (email) VALUES (?)').bind(
        'unconfirmed@example.com',
      ),
      env.DONATE_DB.prepare(
        'INSERT INTO newsletter_signups (email, confirmed_at, unsubscribed_at) VALUES (?, 100, 150)',
      ).bind('unsubscribed@example.com'),
      env.DONATE_DB.prepare(
        'INSERT INTO newsletter_signups (email, confirmed_at, confirmation_sent_at, unsubscribed_at) VALUES (?, 100, 200, 150)',
      ).bind('resubscribing@example.com'),
    ]);

    const metrics = await computeAnalyticsMetrics(env.DB, env.DONATE_DB, Date.now());
    expect(metrics.newsletter).toEqual({ subscribers: 2 });
  });

  it('counts owners and watched users, not users without any', async () => {
    const { userId } = await signupAndGetCookie('one@example.com');
    await signupAndGetCookie('two@example.com');
    await signupAndGetCookie('three@example.com');
    await createDeviceForUser('one@example.com');
    await createDeviceForUser('one@example.com', 'password123', 'Phone', 'android');
    await createDeviceForUser('one@example.com', 'password123', 'Tablet', 'ios');
    await createDeviceForUser('two@example.com');

    const now = Date.now();
    await insertPartner(userId, 'a@example.com', 'accepted', now);
    await insertPartner(userId, 'b@example.com', 'accepted', now);
    await insertPartner(userId, 'c@example.com', 'pending', now);

    const metrics = await computeAnalyticsMetrics(env.DB, env.DONATE_DB);
    expect(metrics.devices.total).toBe(4);
    expect(metrics.devices.owners).toBe(2);
    expect(metrics.partners.accepted).toBe(2);
    expect(metrics.partners.watched_users).toBe(1);
    // Ratios are derived by the client, never stored.
    expect(metrics.devices).not.toHaveProperty('per_user_avg');
    expect(metrics.partners).not.toHaveProperty('per_user_avg');
    expect(perPersonAverage(metrics.devices.total, metrics.devices.owners)).toBe(2);
    expect(perPersonAverage(1, 3)).toBe(0.33);
    expect(perPersonAverage(0, 0)).toBe(0);
  });
});

describe('snapshotAnalytics (API-051)', () => {
  it('stores one row per UTC day and replaces it on rerun', async () => {
    const day = Date.UTC(2026, 8, 18, 3, 0, 0); // 2026-09-18T03:00Z
    const first = await snapshotAnalytics(env, day);
    expect(first.day).toBe('2026-09-18');
    expect(first.metrics.users.total).toBe(0);

    await signupAndGetCookie('later@example.com');
    const second = await snapshotAnalytics(env, day + 60 * 60 * 1000);
    expect(second.day).toBe('2026-09-18');
    expect(second.metrics.users.total).toBe(1);

    const rows = await env.DB.prepare('SELECT day, metrics, created_at FROM analytics_snapshots')
      .all<{ day: string; metrics: string; created_at: number }>()
      .then((r) => r.results);
    expect(rows).toHaveLength(1);
    expect(rows[0].day).toBe('2026-09-18');
    expect(rows[0].created_at).toBe(day + 60 * 60 * 1000);
    expect(JSON.parse(rows[0].metrics).users.total).toBe(1);
  });
});

describe('scheduled handler (API-051)', () => {
  async function snapshotCount() {
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM analytics_snapshots').first<{
      n: number;
    }>();
    return row?.n ?? 0;
  }

  async function fire(cron: string) {
    const ctx = createExecutionContext();
    const controller = {
      cron,
      scheduledTime: Date.now(),
      noRetry() {},
    } as ScheduledController;
    worker.scheduled(controller, env, ctx);
    await waitOnExecutionContext(ctx);
  }

  it('snapshots on the daily cron but not on the hourly one', async () => {
    await fire('5 * * * *');
    expect(await snapshotCount()).toBe(0);

    await fire('59 23 * * *');
    expect(await snapshotCount()).toBe(1);
  });

  it('replaces a refresh stored earlier that day with the 23:59 snapshot (API-051, API-053)', async () => {
    const refreshAt = Date.UTC(2026, 8, 18, 9, 0, 0);
    const cronAt = Date.UTC(2026, 8, 18, 23, 59, 0);
    await snapshotAnalytics(env, refreshAt); // what a refresh stores

    const ctx = createExecutionContext();
    worker.scheduled(
      { cron: '59 23 * * *', scheduledTime: cronAt, noRetry() {} } as ScheduledController,
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);

    const rows = await env.DB.prepare('SELECT day, created_at FROM analytics_snapshots')
      .all<{ day: string; created_at: number }>()
      .then((r) => r.results);
    expect(rows).toEqual([{ day: '2026-09-18', created_at: cronAt }]);
  });

  it('has a branch for every cron in cloudflare.config.ts', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const cron of CRONS) {
        await fire(cron);
      }
      expect(errors).not.toHaveBeenCalledWith(expect.stringMatching(/unhandled cron/i));

      await fire('0 12 * * *');
      expect(errors).toHaveBeenCalledWith('Unhandled cron expression: 0 12 * * *');
    } finally {
      errors.mockRestore();
    }
  });
});
