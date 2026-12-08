#!/usr/bin/env bun
// Seeds the local dev database (D1) and bucket (R2) with sample accounts,
// devices, partnerships and a week of encrypted activity, so the web app has
// something realistic to show without a real device.
//
//   bun scripts/seed/index.ts               # accounts + devices + sample batches
//   bun scripts/seed/index.ts --users-only  # just the accounts (fast)
//
// Idempotent: accounts, devices and partnerships are upserted by fixed ids, and
// every batch belonging to a seeded device is deleted and regenerated relative
// to the current time. Re-run it (`just seed`) whenever the sample week gets
// stale, then use "Clear cache" in the web app so it drops the old batches.
//
// Writes go straight to the same local state `cf dev --mode staging` reads
// (api/.cloudflare/state/v3), through wrangler's platform proxy, so no servers
// need to be running.
import type { D1Database, D1PreparedStatement, R2Bucket } from '@cloudflare/workers-types';
import { getPlatformProxy } from 'wrangler';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { encodeAccessKeys } from '../../api/src/lib/access-keys';
import { batchObject } from '../../api/src/lib/batch-url';
import { CURRENT_API_VERSION } from '../../shared-web/api-version';
import { writeWranglerConfig } from '../cf-config';
import { deriveAccount, PASSWORD, type AccountMaterial } from './accounts';
import { buildBatch } from './batch';
import {
  DEV,
  DEVICES,
  generateBatches,
  PARTNERSHIPS,
  PER_IMAGE_FLAG,
  PER_IMAGE_SINCE,
  USERS,
  type SeedDevice,
} from './scenario';
import { hexToBytes, hexToUuid } from './util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const usersOnly = process.argv.includes('--users-only');

type Env = { DB: D1Database; BUCKET: R2Bucket; R2_URL: string };

const accounts = new Map<string, AccountMaterial>();
for (const user of USERS) {
  accounts.set(user.idHex, await deriveAccount(user));
}

const proxy = await getPlatformProxy<Env>({
  configPath: await writeWranglerConfig('api', 'staging'),
  persist: { path: join(ROOT, 'api', '.cloudflare', 'state', 'v3') },
});
const { DB, BUCKET } = proxy.env;
const blob = (hex: string) => hexToBytes(hex);
const now = Date.now();

try {
  const statements: D1PreparedStatement[] = [];

  for (const user of USERS) {
    const account = accounts.get(user.idHex)!;
    statements.push(
      DB.prepare(
        `INSERT INTO users (id, email, name, password_hash, password_salt, password_params_version,
                            email_verified, pub_key, encrypted_priv_key,
                            xwing_pub_key, encrypted_xwing_priv_key)
         VALUES (?, ?, ?, ?, ?, 'argon2id-v1', 1, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           email = excluded.email, name = excluded.name, password_hash = excluded.password_hash,
           password_salt = excluded.password_salt, password_params_version = 'argon2id-v1',
           email_verified = 1, pub_key = excluded.pub_key,
           encrypted_priv_key = excluded.encrypted_priv_key,
           xwing_pub_key = excluded.xwing_pub_key,
           encrypted_xwing_priv_key = excluded.encrypted_xwing_priv_key`,
      ).bind(
        blob(user.idHex),
        user.email,
        user.name,
        account.passwordHashHex,
        blob(account.saltHex),
        account.pubKey,
        blob(account.encryptedPrivKeyHex),
        account.xwing?.pubKey ?? null,
        account.xwing ? blob(account.xwing.encryptedPrivKeyHex) : null,
      ),
    );
  }

  // The dev account is an admin so /admin works out of the box locally (API-051).
  statements.push(
    DB.prepare('INSERT OR IGNORE INTO admins (user_id, created_at) VALUES (?, ?)').bind(
      blob(DEV.idHex),
      now,
    ),
  );

  // The per-image scoring flag, off by default, with overrides that match the seeded
  // screenshots. An existing flag keeps its rollout, and other overrides are left alone.
  statements.push(
    DB.prepare(
      `INSERT INTO feature_flags (key, rollout_percent, description, created_at, updated_at)
       VALUES (?, 0, ?, ?, ?) ON CONFLICT(key) DO NOTHING`,
    ).bind(PER_IMAGE_FLAG, 'Score each image on a screenshot on its own (CORE-004).', now, now),
  );
  for (const user of USERS) {
    statements.push(
      PER_IMAGE_SINCE.has(user)
        ? DB.prepare(
            `UPDATE users SET feature_flags = json_set(feature_flags, '$.' || ?, json('true'))
             WHERE id = ?`,
          ).bind(PER_IMAGE_FLAG, blob(user.idHex))
        : DB.prepare(
            `UPDATE users SET feature_flags = json_remove(feature_flags, '$.' || ?) WHERE id = ?`,
          ).bind(PER_IMAGE_FLAG, blob(user.idHex)),
    );
  }

  if (!usersOnly) {
    for (const device of DEVICES) {
      statements.push(
        DB.prepare(
          `INSERT INTO devices (id, owner, name, platform, app_version, enabled, created_at, deleted_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, NULL)
           ON CONFLICT(id) DO UPDATE SET
             owner = excluded.owner, name = excluded.name, platform = excluded.platform,
             app_version = excluded.app_version, enabled = 1, deleted_at = NULL`,
        ).bind(
          blob(device.idHex),
          blob(device.owner.idHex),
          device.name,
          device.platform,
          device.appVersion,
          now,
        ),
      );
    }

    for (const { idHex, watching, watcher } of PARTNERSHIPS) {
      // Clear any hand-made invite between the same two people first, since
      // (watching_user_id, watcher_email) is unique.
      statements.push(
        DB.prepare('DELETE FROM partners WHERE watching_user_id = ? AND watcher_email = ?').bind(
          blob(watching.idHex),
          watcher.email,
        ),
        DB.prepare(
          `INSERT INTO partners (id, watching_user_id, watcher_user_id, watcher_email, status, created_at, updated_at, accepted_at)
           VALUES (?, ?, ?, ?, 'accepted', ?, ?, ?)`,
        ).bind(
          blob(idHex),
          blob(watching.idHex),
          blob(watcher.idHex),
          watcher.email,
          now,
          now,
          now,
        ),
      );
    }
  }

  await DB.batch(statements);

  if (!usersOnly) {
    // Drop the previous run's batches (D1 rows and R2 blobs) for seeded devices.
    const deviceIds = DEVICES.map((d) => blob(d.idHex));
    const placeholders = deviceIds.map(() => '?').join(', ');
    const old = await DB.prepare(
      `SELECT lower(hex(id)) AS id, lower(hex(user_id)) AS user_id, version
       FROM batches WHERE device_id IN (${placeholders})`,
    )
      .bind(...deviceIds)
      .all<{ id: string; user_id: string; version: string }>();
    const oldKeys = old.results.map(
      (row) =>
        batchObject(proxy.env, { ...row, id: hexToUuid(row.id), user_id: hexToUuid(row.user_id) })
          .key,
    );
    for (let i = 0; i < oldKeys.length; i += 500) {
      await BUCKET.delete(oldKeys.slice(i, i + 500));
    }
    await DB.prepare(`DELETE FROM batches WHERE device_id IN (${placeholders})`)
      .bind(...deviceIds)
      .run();

    // Each owner's batches are readable by the owner and everyone watching them.
    const recipientsFor = (device: SeedDevice) => {
      const ownerHex = device.owner.idHex;
      return [
        ownerHex,
        ...PARTNERSHIPS.filter((p) => p.watching.idHex === ownerHex).map((p) => p.watcher.idHex),
      ].map((hex) => {
        const account = accounts.get(hex)!;
        const pubKey = (device.xwing && account.xwing?.pubKey) || account.pubKey;
        return { uuid: hexToUuid(hex), pubKey };
      });
    };

    const batches = generateBatches(now);
    const inserts: D1PreparedStatement[] = [];
    let eventCount = 0;
    for (const batch of batches) {
      const owner = batch.device.owner.idHex;
      const built = await buildBatch(batch.events, recipientsFor(batch.device));
      const id = crypto.randomUUID();
      const { key } = batchObject(proxy.env, {
        id,
        user_id: hexToUuid(owner),
        version: CURRENT_API_VERSION,
      });
      await BUCKET.put(key, built.blob, {
        httpMetadata: { contentType: 'application/octet-stream' },
      });
      inserts.push(
        DB.prepare(
          `INSERT INTO batches (id, user_id, device_id, start_time, end_time, end_hash, access_keys,
                                version, high_risk_count, medium_risk_count, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          blob(id.replace(/-/g, '')),
          blob(owner),
          blob(batch.device.idHex),
          batch.startTime,
          batch.endTime,
          blob(built.endHashHex),
          encodeAccessKeys(built.accessKeys),
          CURRENT_API_VERSION,
          built.highRiskCount,
          built.mediumRiskCount,
          // Uploaded shortly after the last event, like a real client.
          Math.min(now, batch.endTime + 60_000),
        ),
      );
      eventCount += batch.events.length;
    }
    for (let i = 0; i < inserts.length; i += 50) {
      await DB.batch(inserts.slice(i, i + 50));
    }
    console.log(
      `Seeded ${DEVICES.length} devices, ${batches.length} batches, ${eventCount} events ` +
        `(replaced ${old.results.length} old batches).`,
    );
  }

  console.log('Accounts (all use password "' + PASSWORD + '"):');
  for (const user of USERS) console.log(`  ${user.email}${user === DEV ? ' (admin)' : ''}`);
  if (!usersOnly) {
    for (const { watching, watcher } of PARTNERSHIPS) {
      console.log(`  ${watcher.email} watches ${watching.email}`);
    }
    console.log('If the web app was already open, use "Clear cache" so it drops the old batches.');
  }
} finally {
  await proxy.dispose();
}
