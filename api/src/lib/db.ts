import type { Announcement, KeySuite } from '../../../shared-web/types';

type SqlValue = string | number | ArrayBuffer | Uint8Array | null;

// API-061: a user's flag overrides, stored as {"flag_key": true | false}.
// Anything that isn't a boolean is dropped rather than failing the request.
function parseFlagOverrides(json: string | null): Map<string, boolean> {
  try {
    const parsed = JSON.parse(json ?? '{}') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return new Map();
    return new Map(
      Object.entries(parsed).filter((entry): entry is [string, boolean] => {
        return typeof entry[1] === 'boolean';
      }),
    );
  } catch {
    return new Map();
  }
}

// Account settings the API never returns, kept in the same JSON column: whether a signup
// asked for the newsletter and is waiting for its email to be confirmed (API-010).
const NEWSLETTER_PENDING = 'newsletter_pending';

function parseUserSettings(json: string | null): { email_frequency: string; timezone: string } {
  try {
    const parsed = JSON.parse(json ?? '{}') as Record<string, unknown>;
    return {
      email_frequency:
        typeof parsed.email_frequency === 'string' ? parsed.email_frequency : 'daily',
      timezone: typeof parsed.timezone === 'string' ? parsed.timezone : 'UTC',
    };
  } catch {
    return { email_frequency: 'daily', timezone: 'UTC' };
  }
}

/** API-004: `onError` answers this as an unknown ID when `uuid` came from the path. */
export class InvalidUuidError extends Error {
  constructor(readonly uuid: string) {
    super(`Invalid UUID: ${uuid}`);
  }
}

export function uuidToBytes(uuid: string): ArrayBuffer {
  const normalized = normalizeUuidString(uuid);
  const hex = normalized.replace(/-/g, '');

  if (!hex) {
    throw new InvalidUuidError(uuid);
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

  throw new InvalidUuidError(uuid);
}

export function bytesToUuid(value: unknown): string {
  if (typeof value === 'string') {
    return normalizeUuidString(value);
  }

  const bytes =
    value instanceof ArrayBuffer
      ? new Uint8Array(value)
      : ArrayBuffer.isView(value)
        ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
        : Array.isArray(value)
          ? Uint8Array.from(value)
          : null;

  if (!bytes) {
    throw new Error('Expected a UUID BLOB from the database');
  }

  if (bytes.byteLength !== 16) {
    const text = new TextDecoder().decode(bytes);
    return normalizeUuidString(text);
  }

  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

  return normalizeUuidString(hex);
}

function decodeUuidFields<T extends Record<string, unknown>>(row: T, fields: string[]) {
  const mutableRow: Record<string, unknown> = row;

  for (const field of fields) {
    const value = mutableRow[field];

    if (value !== null && value !== undefined) {
      mutableRow[field] = bytesToUuid(value);
    }
  }

  return row;
}

async function firstWithUuidFields<T extends Record<string, unknown>>(
  statement: D1PreparedStatement,
  fields: string[],
) {
  const row = await statement.first<T>();
  return row ? decodeUuidFields(row, fields) : null;
}

async function allWithUuidFields<T extends Record<string, unknown>>(
  statement: D1PreparedStatement,
  fields: string[],
) {
  const result = await statement.all<T>();
  return result.results.map((row) => decodeUuidFields(row, fields));
}

function placeholders(count: number) {
  return Array.from({ length: count }, () => '?').join(', ');
}

export type SessionType = 'web' | 'device';

export async function findUserByEmail(db: D1Database, email: string) {
  const raw = await firstWithUuidFields<{
    id: string;
    email: string;
    password_hash: string;
    password_salt: ArrayBuffer;
    password_params_version: string;
    name: string | null;
    email_verified: number;
    email_bounced_at: number | null;
    settings: string;
    pub_key: ArrayBuffer | null;
    encrypted_priv_key: ArrayBuffer | null;
    xwing_pub_key: ArrayBuffer | null;
  }>(
    db
      .prepare(
        `SELECT id, email, password_hash, password_salt, password_params_version,
                name, email_verified, email_bounced_at, settings,
                pub_key, encrypted_priv_key, xwing_pub_key
         FROM users
         WHERE email = ?`,
      )
      .bind(email),
    ['id'],
  );
  if (!raw) return null;
  return { ...raw, settings: parseUserSettings(raw.settings) };
}

/** What `POST /user/password` needs: the stored hash to check, and the fields its reply and email use. */
export async function findUserForPasswordChange(db: D1Database, userId: string) {
  return firstWithUuidFields<{
    id: string;
    email: string;
    name: string | null;
    password_hash: string;
    xwing_pub_key: ArrayBuffer | null;
  }>(
    db
      .prepare('SELECT id, email, name, password_hash, xwing_pub_key FROM users WHERE id = ?')
      .bind(uuidToBytes(userId)),
    ['id'],
  );
}

export async function findUserById(db: D1Database, userId: string) {
  const raw = await firstWithUuidFields<{
    id: string;
    email: string;
    name: string | null;
    email_verified: number;
    email_bounced_at: number | null;
    created_at: number;
    settings: string;
    pub_key: ArrayBuffer | null;
    encrypted_priv_key: ArrayBuffer | null;
    xwing_pub_key: ArrayBuffer | null;
    encrypted_xwing_priv_key: ArrayBuffer | null;
    feature_flags: string;
    dns_filter_domain: string | null;
    has_password: number;
  }>(
    db
      .prepare(
        `SELECT id, email, name, email_verified, email_bounced_at, created_at, settings,
                pub_key, encrypted_priv_key, xwing_pub_key, encrypted_xwing_priv_key,
                feature_flags, dns_filter_domain, password_hash != '' AS has_password
         FROM users
         WHERE id = ?`,
      )
      .bind(uuidToBytes(userId)),
    ['id'],
  );
  if (!raw) return null;
  return {
    ...raw,
    settings: parseUserSettings(raw.settings),
    feature_flags: parseFlagOverrides(raw.feature_flags),
  };
}

export async function markUsersUnverifiedByEmails(db: D1Database, emails: string[]) {
  const normalized = Array.from(
    new Set(emails.map((email) => email.trim().toLowerCase()).filter(Boolean)),
  );
  if (normalized.length === 0) {
    return null;
  }

  return db
    .prepare(
      `UPDATE users SET email_verified = 0 WHERE email IN (${placeholders(normalized.length)})`,
    )
    .bind(...normalized)
    .run();
}

export async function markUsersEmailBouncedByEmails(db: D1Database, emails: string[]) {
  const normalized = Array.from(
    new Set(emails.map((email) => email.trim().toLowerCase()).filter(Boolean)),
  );
  if (normalized.length === 0) {
    return null;
  }

  return db
    .prepare(
      `UPDATE users
       SET email_bounced_at = ?
       WHERE email IN (${placeholders(normalized.length)})`,
    )
    .bind(Date.now(), ...normalized)
    .run();
}

export type EmailBounceReason = 'permanent' | 'temporary';

// API-056
export async function createEmailBounce(
  db: D1Database,
  input: { id: string; email: string; bounced_at: number; reason: EmailBounceReason },
) {
  return db
    .prepare('INSERT INTO email_bounces (id, email, bounced_at, reason) VALUES (?, ?, ?, ?)')
    .bind(uuidToBytes(input.id), input.email, input.bounced_at, input.reason)
    .run();
}

export async function findPermanentEmailBounce(db: D1Database, email: string) {
  return firstWithUuidFields<{ id: string; bounced_at: number }>(
    db
      .prepare(
        `SELECT id, bounced_at FROM email_bounces
         WHERE email = ? AND reason = 'permanent'
         ORDER BY bounced_at DESC
         LIMIT 1`,
      )
      .bind(email.trim().toLowerCase()),
    ['id'],
  );
}

export async function deleteEmailBouncesByEmail(db: D1Database, email: string) {
  return db.prepare('DELETE FROM email_bounces WHERE email = ?').bind(email).run();
}

export async function setEmailTokenBounce(
  db: D1Database,
  input: { token_id: string; email?: string; bounce_id: string },
) {
  // The optional email guard keeps a bounce from landing on a token that was
  // sent to someone else.
  const query = input.email
    ? 'UPDATE email_tokens SET bounce_id = ? WHERE id = ? AND email = ?'
    : 'UPDATE email_tokens SET bounce_id = ? WHERE id = ?';
  const prepared = db.prepare(query);
  return (
    input.email
      ? prepared.bind(uuidToBytes(input.bounce_id), uuidToBytes(input.token_id), input.email)
      : prepared.bind(uuidToBytes(input.bounce_id), uuidToBytes(input.token_id))
  ).run();
}

export async function setBounceOnOutstandingEmailTokens(
  db: D1Database,
  email: string,
  bounceId: string,
) {
  return db
    .prepare(
      `UPDATE email_tokens SET bounce_id = ?
       WHERE email = ? AND consumed_at IS NULL AND bounce_id IS NULL`,
    )
    .bind(uuidToBytes(bounceId), email)
    .run();
}

type NewUser = {
  id: string;
  email: string;
  passwordHash: string;
  passwordSalt: ArrayBuffer | Uint8Array;
  passwordParamsVersion: string;
  pub_key: ArrayBuffer;
  // null for an account made with a passkey, whose keys are on the passkey (API-083).
  encrypted_priv_key: ArrayBuffer | null;
  xwing_pub_key: ArrayBuffer;
  encrypted_xwing_priv_key: ArrayBuffer | null;
  name?: string;
  email_verified?: boolean;
  newsletter_pending?: boolean;
  timezone?: string;
};

export async function createUser(db: D1Database, input: NewUser) {
  const result = await createUserStatement(db, input).run();
  return result.meta.changes > 0;
}

/**
 * API-010, API-083: an account made with a passkey, created together with that passkey or not
 * at all. Returns false, creating nothing, if the email already has an account.
 */
export async function createUserWithPasskey(db: D1Database, input: NewUser, passkey: NewPasskey) {
  const [user] = await db.batch([
    createUserStatement(db, input),
    // Not ON CONFLICT: a stored credential ID fails the batch, so no account is left without
    // its only way in.
    db
      .prepare(
        `INSERT INTO passkeys (${PASSKEY_INSERT_COLUMNS})
         SELECT ${placeholders(PASSKEY_INSERT_COLUMN_COUNT)}
         WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND email = ?)`,
      )
      .bind(...passkeyInsertValues(passkey), uuidToBytes(input.id), input.email),
  ]);
  return user.meta.changes > 0;
}

function createUserStatement(db: D1Database, input: NewUser) {
  return db
    .prepare(
      `INSERT INTO users (
        id, email, password_hash, password_salt, password_params_version,
        name, email_verified, settings,
        pub_key, encrypted_priv_key, xwing_pub_key, encrypted_xwing_priv_key, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (email) DO NOTHING`,
    )
    .bind(
      uuidToBytes(input.id),
      input.email,
      input.passwordHash,
      input.passwordSalt,
      input.passwordParamsVersion,
      input.name ?? null,
      input.email_verified ? 1 : 0,
      JSON.stringify({
        email_frequency: 'weekly',
        timezone: input.timezone ?? 'UTC',
        ...(input.newsletter_pending ? { [NEWSLETTER_PENDING]: true } : {}),
      }),
      input.pub_key,
      input.encrypted_priv_key,
      input.xwing_pub_key,
      input.encrypted_xwing_priv_key,
      Date.now(),
    );
}

/**
 * API-077: marks the account's email as confirmed, as long as it is still the address that was
 * proven. Returns null if it is not, and otherwise whether its signup asked for the newsletter
 * and has been waiting for this (API-010), which is true only once.
 */
export async function confirmUserEmail(db: D1Database, userId: string, email: string) {
  const id = uuidToBytes(userId);
  const [pending, updated] = await db.batch<{ pending: number | null }>([
    db
      .prepare(
        `SELECT json_extract(settings, '$.${NEWSLETTER_PENDING}') AS pending FROM users WHERE id = ?`,
      )
      .bind(id),
    db
      .prepare(
        `UPDATE users SET email_verified = 1, email_bounced_at = NULL,
                settings = json_remove(settings, '$.${NEWSLETTER_PENDING}')
         WHERE id = ? AND email = ?`,
      )
      .bind(id, email),
  ]);
  if (updated.meta.changes === 0) return null;
  return { newsletterPending: pending.results[0]?.pending === 1 };
}

export async function updateUser(
  db: D1Database,
  userId: string,
  fields: {
    email?: string;
    name?: string;
    password_hash?: string;
    password_salt?: ArrayBuffer;
    password_params_version?: string;
    email_verified?: boolean;
    email_bounced_at?: number | null;
    settings?: { email_frequency?: string; timezone?: string };
    pub_key?: ArrayBuffer;
    encrypted_priv_key?: ArrayBuffer;
    xwing_pub_key?: ArrayBuffer;
    encrypted_xwing_priv_key?: ArrayBuffer;
    dns_filter_domain?: string | null;
  },
) {
  const updates: string[] = [];
  const params: (string | number | ArrayBuffer | null)[] = [];

  if (fields.email !== undefined) {
    updates.push('email = ?');
    params.push(fields.email);
  }

  if (fields.name !== undefined) {
    updates.push('name = ?');
    params.push(fields.name);
  }

  if (fields.password_hash !== undefined) {
    updates.push('password_hash = ?');
    params.push(fields.password_hash);
  }

  if (fields.password_salt !== undefined) {
    updates.push('password_salt = ?');
    params.push(fields.password_salt);
  }

  if (fields.password_params_version !== undefined) {
    updates.push('password_params_version = ?');
    params.push(fields.password_params_version);
  }

  if (fields.email_verified !== undefined) {
    updates.push('email_verified = ?');
    params.push(fields.email_verified ? 1 : 0);
  }

  if (fields.email_bounced_at !== undefined) {
    updates.push('email_bounced_at = ?');
    params.push(fields.email_bounced_at);
  }

  if (fields.settings !== undefined) {
    const patch: Record<string, string> = {};
    if (fields.settings.email_frequency !== undefined)
      patch.email_frequency = fields.settings.email_frequency;
    if (fields.settings.timezone !== undefined) patch.timezone = fields.settings.timezone;
    if (Object.keys(patch).length > 0) {
      updates.push('settings = json_patch(settings, ?)');
      params.push(JSON.stringify(patch));
    }
  }

  if (fields.pub_key !== undefined) {
    updates.push('pub_key = ?');
    params.push(fields.pub_key);
  }

  if (fields.encrypted_priv_key !== undefined) {
    updates.push('encrypted_priv_key = ?');
    params.push(fields.encrypted_priv_key);
  }

  if (fields.xwing_pub_key !== undefined) {
    updates.push('xwing_pub_key = ?');
    params.push(fields.xwing_pub_key);
  }

  if (fields.encrypted_xwing_priv_key !== undefined) {
    updates.push('encrypted_xwing_priv_key = ?');
    params.push(fields.encrypted_xwing_priv_key);
  }

  if (fields.dns_filter_domain !== undefined) {
    updates.push('dns_filter_domain = ?');
    params.push(fields.dns_filter_domain);
  }

  if (updates.length === 0) {
    return null;
  }

  params.push(uuidToBytes(userId));
  return db
    .prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`)
    .bind(...params)
    .run();
}

// API-016: stores the pair only if the account has none, so a login can't replace a key.
// Nothing is stored if the password changed since the login checked it, because the
// private key is encrypted under that password.
export async function addXWingKeyIfMissing(
  db: D1Database,
  userId: string,
  expectedPasswordHash: string,
  keys: { xwing_pub_key: ArrayBuffer; encrypted_xwing_priv_key: ArrayBuffer },
) {
  return db
    .prepare(
      `UPDATE users SET xwing_pub_key = ?, encrypted_xwing_priv_key = ?
       WHERE id = ? AND password_hash = ? AND xwing_pub_key IS NULL`,
    )
    .bind(
      keys.xwing_pub_key,
      keys.encrypted_xwing_priv_key,
      uuidToBytes(userId),
      expectedPasswordHash,
    )
    .run();
}

// API-050: swaps the password and re-wrapped private keys in one statement,
// conditioned on the hash the caller just verified so a concurrent change
// can't be silently overwritten, and on the account still having or lacking an X-Wing
// key, so a key a login just added isn't left without its private half. Returns false if
// either no longer holds.
// On success, revokes every other web session and any pending reset link.
/**
 * What proved that the user is present: the password hash the account had then and, if it was a
 * passkey, its ID. A write that needs the proof checks again that both are still the account's.
 */
export interface PresenceProof {
  password_hash: string;
  passkey_id?: string;
}

/** Whether the proof's password and passkey are both still the account's. */
export async function proofHolds(db: D1Database, userId: string, proof: PresenceProof) {
  const account = await findUserForPasswordChange(db, userId);
  if (account?.password_hash !== proof.password_hash) return false;
  return (
    !proof.passkey_id ||
    (await listPasskeys(db, userId)).some((passkey) => passkey.id === proof.passkey_id)
  );
}

export async function changeUserPassword(
  db: D1Database,
  userId: string,
  input: {
    proof: PresenceProof;
    password_hash: string;
    password_salt: ArrayBuffer;
    password_params_version: string;
    encrypted_priv_key: ArrayBuffer;
    // null for an account with no X-Wing key.
    encrypted_xwing_priv_key: ArrayBuffer | null;
    keep_refresh_token_hash: string;
  },
) {
  const userIdBytes = uuidToBytes(userId);
  // One transaction. The rest runs only if the first statement set the new password.
  const changed = 'EXISTS (SELECT 1 FROM users WHERE id = ? AND password_hash = ?)';
  const [updated] = await db.batch([
    db
      .prepare(
        `UPDATE users
         SET password_hash = ?, password_salt = ?, password_params_version = ?, encrypted_priv_key = ?,
             encrypted_xwing_priv_key = ?
         WHERE id = ? AND password_hash = ? AND (xwing_pub_key IS NOT NULL) = ?
           AND (? IS NULL OR EXISTS (SELECT 1 FROM passkeys WHERE id = ? AND user_id = users.id))`,
      )
      .bind(
        input.password_hash,
        input.password_salt,
        input.password_params_version,
        input.encrypted_priv_key,
        input.encrypted_xwing_priv_key,
        userIdBytes,
        input.proof.password_hash,
        input.encrypted_xwing_priv_key ? 1 : 0,
        input.proof.passkey_id ? uuidToBytes(input.proof.passkey_id) : null,
        input.proof.passkey_id ? uuidToBytes(input.proof.passkey_id) : null,
      ),
    db
      .prepare(
        `DELETE FROM user_sessions WHERE user_id = ? AND refresh_token_hash != ? AND ${changed}`,
      )
      .bind(userIdBytes, input.keep_refresh_token_hash, userIdBytes, input.password_hash),
    db
      .prepare(
        `UPDATE email_tokens SET consumed_at = ?
         WHERE user_id = ? AND purpose IN ('password_reset', 'email_change') AND consumed_at IS NULL
           AND ${changed}`,
      )
      .bind(Date.now(), userIdBytes, userIdBytes, input.password_hash),
  ]);
  return updated.meta.changes > 0;
}

/** Does nothing if the device exists, which is a link's second request overtaking its first. */
export async function createDevice(
  db: D1Database,
  input: {
    id: string;
    owner: string;
    name: string;
    platform: string;
    app_version: string | null;
    app_transaction_id?: string | null;
  },
) {
  return db
    .prepare(
      `INSERT INTO devices (id, owner, name, platform, app_version, app_transaction_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO NOTHING`,
    )
    .bind(
      uuidToBytes(input.id),
      uuidToBytes(input.owner),
      input.name,
      input.platform,
      input.app_version,
      input.app_transaction_id ?? null,
      Date.now(),
    )
    .run();
}

/**
 * API-072: the devices still signed in from one App Store download that were
 * registered no later than `registeredBy` (ms).
 */
export async function listLiveDeviceIdsByAppTransactionId(
  db: D1Database,
  appTransactionId: string,
  registeredBy: number,
) {
  const rows = await allWithUuidFields<{ id: string }>(
    db
      .prepare(
        `SELECT id FROM devices
         WHERE app_transaction_id = ? AND deleted_at IS NULL AND created_at <= ?`,
      )
      .bind(appTransactionId, registeredBy),
    ['id'],
  );
  return rows.map((row) => row.id);
}

export async function findDeviceById(db: D1Database, deviceId: string) {
  return firstWithUuidFields<{
    id: string;
    owner: string;
    name: string;
    platform: string;
    app_version: string | null;
    dns_filter_disabled: number;
    created_at: number;
  }>(
    db
      .prepare(
        'SELECT id, owner, name, platform, app_version, dns_filter_disabled, created_at FROM devices WHERE id = ?',
      )
      .bind(uuidToBytes(deviceId)),
    ['id', 'owner'],
  );
}

/**
 * API-035: the device a sign-in asks to restore, if the account owns it (soft-deleted or
 * not). `last_batch_at` is when it last uploaded, the gap an email reports for a device
 * that was never signed out. batches has no index on device_id, so the subquery reads
 * the owner's primary key range, as the device list does.
 */
export async function findOwnedDeviceForRestore(db: D1Database, deviceId: string, ownerId: string) {
  return firstWithUuidFields<{
    id: string;
    owner: string;
    name: string;
    platform: string;
    dns_filter_disabled: number;
    deleted_at: number | null;
    last_batch_at: number | null;
  }>(
    db
      .prepare(
        `SELECT d.id, d.owner, d.name, d.platform, d.dns_filter_disabled, d.deleted_at,
                (SELECT b.created_at FROM batches b
                 WHERE b.user_id = d.owner AND b.device_id = d.id
                 ORDER BY b.created_at DESC LIMIT 1) AS last_batch_at
         FROM devices d WHERE d.id = ? AND d.owner = ?`,
      )
      .bind(uuidToBytes(deviceId), uuidToBytes(ownerId)),
    ['id', 'owner'],
  );
}

// API-035: a restored device is signed in again as a new registration would sign it in.
// One batch, so a failure cannot leave it with its old sessions or still signed out.
export async function restoreDevice(
  db: D1Database,
  deviceId: string,
  input: {
    name: string;
    platform: string;
    app_version: string | null;
    app_transaction_id?: string | null;
  },
  requestedAt: number,
): Promise<boolean> {
  const id = uuidToBytes(deviceId);
  const [undeleted] = await db.batch([
    db
      .prepare('UPDATE devices SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL')
      .bind(id),
    db
      .prepare('DELETE FROM device_sessions WHERE device_id = ? AND created_at <= ?')
      .bind(id, requestedAt),
    db
      .prepare(
        `UPDATE devices SET name = ?, platform = ?, app_version = ?, app_transaction_id = ?
         WHERE id = ?`,
      )
      .bind(input.name, input.platform, input.app_version, input.app_transaction_id ?? null, id),
  ]);
  return undeleted.meta.changes > 0;
}

// API-036: callers write only when the version changed, so a settings fetch
// or batch upload usually costs no write.
export async function setDeviceAppVersion(db: D1Database, deviceId: string, appVersion: string) {
  await db
    .prepare('UPDATE devices SET app_version = ? WHERE id = ?')
    .bind(appVersion, uuidToBytes(deviceId))
    .run();
}

export async function findOwnedDevice(db: D1Database, deviceId: string, ownerId: string) {
  return firstWithUuidFields<{
    id: string;
    owner: string;
    name: string;
    platform: string;
    dns_filter_disabled: number;
    created_at: number;
  }>(
    db
      .prepare(
        'SELECT id, owner, name, platform, dns_filter_disabled, created_at FROM devices WHERE id = ? AND owner = ?',
      )
      .bind(uuidToBytes(deviceId), uuidToBytes(ownerId)),
    ['id', 'owner'],
  );
}

export async function updateDevice(
  db: D1Database,
  deviceId: string,
  fields: { name?: string; dns_filter_disabled?: boolean },
) {
  const updates: string[] = [];
  const params: SqlValue[] = [];

  if (fields.name !== undefined) {
    updates.push('name = ?');
    params.push(fields.name);
  }

  if (fields.dns_filter_disabled !== undefined) {
    updates.push('dns_filter_disabled = ?');
    params.push(fields.dns_filter_disabled ? 1 : 0);
  }

  if (updates.length === 0) {
    return null;
  }

  params.push(uuidToBytes(deviceId));
  return db
    .prepare(`UPDATE devices SET ${updates.join(', ')} WHERE id = ?`)
    .bind(...params)
    .run();
}

/** Signs a device out, and ends the link that could sign it in again (API-035, API-037). */
export async function markDeviceDeleted(db: D1Database, deviceId: string, deletedAt: number) {
  const id = uuidToBytes(deviceId);
  await db.batch([
    db.prepare('DELETE FROM device_links WHERE device_id = ?').bind(id),
    db.prepare('UPDATE devices SET deleted_at = ? WHERE id = ?').bind(deletedAt, id),
  ]);
}

export async function deleteDeviceSessionsByDeviceId(db: D1Database, deviceId: string) {
  return db
    .prepare('DELETE FROM device_sessions WHERE device_id = ?')
    .bind(uuidToBytes(deviceId))
    .run();
}

// batches has no index on device_id. These two name the owner as well, so they
// read the owner's primary key range instead of the whole table.
// batches.device_id has no foreign key, so nothing cascades from the device row:
// the device's batches are deleted here, in one transaction with the device. Returns
// the batches it deleted, so the caller can remove their R2 objects once that commits.
export async function deleteDeviceById(db: D1Database, deviceId: string, ownerId: string) {
  const deviceIdBytes = uuidToBytes(deviceId);
  const [deleted] = await db.batch([
    db
      .prepare(
        'DELETE FROM batches WHERE user_id = ? AND device_id = ? RETURNING id, user_id, version',
      )
      .bind(uuidToBytes(ownerId), deviceIdBytes),
    db.prepare('DELETE FROM device_links WHERE device_id = ?').bind(deviceIdBytes),
    db.prepare('DELETE FROM devices WHERE id = ?').bind(deviceIdBytes),
  ]);
  return (deleted.results as { id: unknown; user_id: unknown; version: string }[]).map((row) => ({
    id: bytesToUuid(row.id),
    user_id: bytesToUuid(row.user_id),
    version: row.version,
  }));
}

export async function deleteUserById(db: D1Database, userId: string) {
  return db.prepare('DELETE FROM users WHERE id = ?').bind(uuidToBytes(userId)).run();
}

export async function listVisibleOwnerIds(db: D1Database, requesterId: string) {
  const partnerships = await allWithUuidFields<{ watching_user_id: string }>(
    db
      .prepare(
        "SELECT watching_user_id FROM partners WHERE watcher_user_id = ? AND status = 'accepted'",
      )
      .bind(uuidToBytes(requesterId)),
    ['watching_user_id'],
  );

  return [requesterId, ...partnerships.map((row) => row.watching_user_id)];
}

export async function listDevicesForOwners(db: D1Database, ownerIds: string[]) {
  if (ownerIds.length === 0) {
    return [];
  }

  return allWithUuidFields<{
    id: string;
    owner: string;
    name: string;
    platform: string;
    dns_filter_disabled: number;
    last_batch_at: number | null;
    created_at: number;
    deleted_at: number | null;
  }>(
    db
      .prepare(
        // No batch list here (API-029): last_batch_at is the end_time of the device's most
        // recently stored batch. batches has no index on device_id (it cost a write per
        // batch), so the subquery walks the owner's primary key range, newest first, and
        // stops at the device's first row.
        `SELECT d.id, d.owner, d.name, d.platform, d.dns_filter_disabled,
                (SELECT b.end_time FROM batches b
                 WHERE b.user_id = d.owner AND b.device_id = d.id
                 ORDER BY b.created_at DESC LIMIT 1) AS last_batch_at,
                d.created_at, d.deleted_at
         FROM devices d
         WHERE d.owner IN (${placeholders(ownerIds.length)})
         ORDER BY d.created_at DESC`,
      )
      .bind(...ownerIds.map(uuidToBytes)),
    ['id', 'owner'],
  );
}

export async function createBatch(
  db: D1Database,
  input: {
    id: string;
    user_id: string;
    device_id: string;
    start_time: number;
    end_time: number;
    access_keys: Uint8Array;
    version: string;
    high_risk_count?: number;
    medium_risk_count?: number;
    created_at: number;
  },
) {
  const deviceIdBytes = uuidToBytes(input.device_id);
  return db
    .prepare(
      // batches.device_id has no foreign key, so the insert checks the device still
      // exists itself; otherwise a device deleted mid-upload would leave an orphan row.
      `INSERT INTO batches (
         id, user_id, device_id, start_time, end_time, end_hash, access_keys,
         version, high_risk_count, medium_risk_count, created_at
       )
       SELECT ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM devices WHERE id = ?)`,
    )
    .bind(
      uuidToBytes(input.id),
      uuidToBytes(input.user_id),
      deviceIdBytes,
      input.start_time,
      input.end_time,
      input.access_keys,
      input.version,
      input.high_risk_count ?? 0,
      input.medium_risk_count ?? 0,
      input.created_at,
      deviceIdBytes,
    )
    .run();
}

export async function listBatches(db: D1Database, ownerIds: string[], filters: { since?: number }) {
  if (ownerIds.length === 0) {
    return [];
  }

  const params: SqlValue[] = ownerIds.map(uuidToBytes);
  // D1 returns a BLOB as an array of numbers, which for every batch's wrapped keys can
  // exhaust the Worker's memory, so access_keys is read as one hex string.
  let query = `SELECT id, user_id, device_id, start_time, end_time,
                 CASE typeof(access_keys) WHEN 'blob' THEN hex(access_keys) ELSE access_keys END
                   AS access_keys,
                 version, created_at
               FROM batches
               WHERE user_id IN (${placeholders(ownerIds.length)})`;

  if (filters.since !== undefined) {
    query += ' AND created_at > ?';
    params.push(filters.since);
  }

  query += ' ORDER BY created_at ASC';

  return allWithUuidFields<{
    id: string;
    user_id: string;
    device_id: string;
    start_time: number;
    end_time: number;
    // The msgpack BLOB in hex, or JSON text on rows from before it became msgpack.
    access_keys: string;
    version: string;
    created_at: number;
  }>(db.prepare(query).bind(...params), ['id', 'user_id', 'device_id']);
}

// The next ?2 user ids after ?1 that have batches, in id order. SQLite can't list the
// distinct values of an index's first column without reading every row, so each step
// seeks to the first batch past the previous user, one row read per user. Users without
// batches, who haven't uploaded in 30 days, are never visited.
const NEXT_USERS_WITH_BATCHES = `WITH RECURSIVE next_user(id, n) AS (
  SELECT (SELECT user_id FROM batches WHERE user_id > ?1 ORDER BY user_id LIMIT 1), 1
  UNION ALL
  SELECT (SELECT user_id FROM batches WHERE user_id > next_user.id ORDER BY user_id LIMIT 1), n + 1
  FROM next_user WHERE next_user.id IS NOT NULL AND n < ?2
)`;

// Deletes the expired batches of the next `userLimit` users after `afterUserId` that have
// any, and returns the id to continue after (null once every user is covered).
export async function deleteExpiredBatchesForUsers(
  db: D1Database,
  afterUserId: Uint8Array,
  userLimit: number,
  cutoff: number,
) {
  const [next, deleted] = await db.batch([
    // Taken before the delete, which can remove a user's last batch.
    db
      .prepare(`${NEXT_USERS_WITH_BATCHES} SELECT max(id) AS id, count(id) AS users FROM next_user`)
      .bind(afterUserId, userLimit),
    db
      .prepare(
        // batches has no created_at index, since one cost a written row per batch.
        // Each user's batches sit in created_at order under the (user_id, created_at,
        // id) primary key, so their expired ones are the front of that range and the
        // delete seeks straight to them.
        `${NEXT_USERS_WITH_BATCHES}
         DELETE FROM batches WHERE user_id IN (SELECT id FROM next_user WHERE id IS NOT NULL)
           AND created_at < ?3`,
      )
      .bind(afterUserId, userLimit, cutoff),
  ]);
  const row = (next.results as { id: ArrayBuffer | number[] | null; users: number }[])[0];
  return {
    deleted: deleted.meta.changes,
    nextUserId:
      row?.id && row.users === userLimit
        ? row.id instanceof ArrayBuffer
          ? new Uint8Array(row.id)
          : Uint8Array.from(row.id)
        : null,
  };
}

export async function deleteExpiredEmailTokensChunk(db: D1Database, cutoff: number, limit: number) {
  const result = await db
    .prepare(
      `DELETE FROM email_tokens WHERE id IN (
         SELECT id FROM email_tokens WHERE expires_at < ? ORDER BY expires_at ASC LIMIT ?
       )`,
    )
    .bind(cutoff, limit)
    .run();
  return result.meta.changes;
}

export async function createDeviceLink(
  db: D1Database,
  input: {
    id: string;
    device_code_hash: string;
    user_code: string;
    device_name: string;
    platform: string;
    expires_at: number;
    created_at: number;
  },
) {
  return db
    .prepare(
      `INSERT INTO device_links
         (id, device_code_hash, user_code, device_name, platform, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      uuidToBytes(input.id),
      input.device_code_hash,
      input.user_code,
      input.device_name,
      input.platform,
      input.expires_at,
      input.created_at,
    )
    .run();
}

/** API-081: an unexpired link that nobody else has approved. */
export async function findDeviceLinkForUser(
  db: D1Database,
  userCode: string,
  userId: string,
  now: number,
) {
  return db
    .prepare(
      `SELECT device_name, platform, approved_by IS NOT NULL AS approved FROM device_links
       WHERE user_code = ? AND expires_at > ? AND (approved_by IS NULL OR approved_by = ?)`,
    )
    .bind(userCode, now, uuidToBytes(userId))
    .first<{ device_name: string; platform: string; approved: number }>();
}

/** API-082: one statement, so two accounts can't both approve a link. False if it can't be. */
export async function approveDeviceLink(
  db: D1Database,
  userCode: string,
  userId: string,
  now: number,
) {
  const result = await db
    .prepare(
      `UPDATE device_links SET approved_by = ?1
       WHERE user_code = ?2 AND expires_at > ?3 AND (approved_by IS NULL OR approved_by = ?1)`,
    )
    .bind(uuidToBytes(userId), userCode, now)
    .run();
  return result.meta.changes > 0;
}

/** API-035: the unexpired link with this device code. `approved_by` is null until it is approved. */
export async function findDeviceLinkByCode(db: D1Database, deviceCodeHash: string, now: number) {
  return firstWithUuidFields<{
    id: string;
    device_name: string;
    platform: string;
    approved_by: string | null;
  }>(
    db
      .prepare(
        `SELECT id, device_name, platform, approved_by FROM device_links
         WHERE device_code_hash = ? AND expires_at > ?`,
      )
      .bind(deviceCodeHash, now),
    ['id', 'approved_by'],
  );
}

/**
 * API-079: gives a link the one device it registers, which is `deviceId` unless an earlier request
 * chose another. `first` is whether this request chose it. Null if the link is gone by now.
 */
export async function claimDeviceLink(db: D1Database, linkId: string, deviceId: string) {
  const id = uuidToBytes(linkId);
  const claimed = await db
    .prepare('UPDATE device_links SET device_id = ? WHERE id = ? AND device_id IS NULL')
    .bind(uuidToBytes(deviceId), id)
    .run();
  if (claimed.meta.changes > 0) return { deviceId, first: true };
  const link = await firstWithUuidFields<{ device_id: string }>(
    db.prepare('SELECT device_id FROM device_links WHERE id = ?').bind(id),
    ['device_id'],
  );
  return link && { deviceId: link.device_id, first: false };
}

// ── Passkeys (API-083) ─────────────────────────────────────────────────────

/** API-083: the `password_hash` of an account with no password, which no `password_auth` matches. */
export const NO_PASSWORD_HASH = '';

/** API-083: the most passkeys one account may have. */
export const MAX_PASSKEYS = 20;

export type NewPasskey = {
  id: string;
  user_id: string;
  credential_id: string;
  public_key: Uint8Array;
  counter: number;
  transports: string[] | undefined;
  backed_up: boolean;
  name: string;
  encrypted_priv_key: ArrayBuffer;
  encrypted_xwing_priv_key: ArrayBuffer | null;
  created_at: number;
};

const PASSKEY_INSERT_COLUMNS =
  'id, user_id, credential_id, public_key, counter, transports, backed_up, name, ' +
  'encrypted_priv_key, encrypted_xwing_priv_key, created_at';
const PASSKEY_INSERT_COLUMN_COUNT = 11;

function passkeyInsertValues(passkey: NewPasskey): SqlValue[] {
  return [
    uuidToBytes(passkey.id),
    uuidToBytes(passkey.user_id),
    passkey.credential_id,
    passkey.public_key,
    passkey.counter,
    passkey.transports ? JSON.stringify(passkey.transports) : null,
    passkey.backed_up ? 1 : 0,
    passkey.name,
    passkey.encrypted_priv_key,
    passkey.encrypted_xwing_priv_key,
    passkey.created_at,
  ];
}

export type PasskeyRow = {
  id: string;
  user_id: string;
  credential_id: string;
  public_key: ArrayBuffer;
  counter: number;
  transports: string | null;
  backed_up: number;
  name: string;
  encrypted_priv_key: ArrayBuffer;
  encrypted_xwing_priv_key: ArrayBuffer | null;
  created_at: number;
  last_used_at: number | null;
};

const PASSKEY_COLUMNS = `${PASSKEY_INSERT_COLUMNS}, last_used_at`;

export async function createPasskeyChallenge(
  db: D1Database,
  input: { challenge_hash: string; purpose: string; user_id: string | null; expires_at: number },
) {
  await db
    .prepare(
      'INSERT INTO passkey_challenges (challenge_hash, purpose, user_id, expires_at) VALUES (?, ?, ?, ?)',
    )
    .bind(
      input.challenge_hash,
      input.purpose,
      input.user_id ? uuidToBytes(input.user_id) : null,
      input.expires_at,
    )
    .run();
}

/** API-083: deletes the challenge as it reads it, so that only one request can use it. */
export async function consumePasskeyChallenge(
  db: D1Database,
  challengeHash: string,
  purpose: string,
  now: number,
) {
  return firstWithUuidFields<{ user_id: string | null }>(
    db
      .prepare(
        `DELETE FROM passkey_challenges
         WHERE challenge_hash = ? AND purpose = ? AND expires_at > ?
         RETURNING user_id`,
      )
      .bind(challengeHash, purpose, now),
    ['user_id'],
  );
}

export async function deleteExpiredPasskeyChallengesChunk(
  db: D1Database,
  cutoff: number,
  limit: number,
) {
  const result = await db
    .prepare(
      `DELETE FROM passkey_challenges WHERE challenge_hash IN (
         SELECT challenge_hash FROM passkey_challenges WHERE expires_at < ?
         ORDER BY expires_at ASC LIMIT ?
       )`,
    )
    .bind(cutoff, limit)
    .run();
  return result.meta.changes;
}

export async function listPasskeys(db: D1Database, userId: string) {
  return allWithUuidFields<PasskeyRow>(
    db
      .prepare(
        `SELECT ${PASSKEY_COLUMNS} FROM passkeys WHERE user_id = ? ORDER BY created_at ASC, id ASC`,
      )
      .bind(uuidToBytes(userId)),
    ['id', 'user_id'],
  );
}

export async function findPasskeyByCredentialId(db: D1Database, credentialId: string) {
  return firstWithUuidFields<PasskeyRow>(
    db
      .prepare(`SELECT ${PASSKEY_COLUMNS} FROM passkeys WHERE credential_id = ?`)
      .bind(credentialId),
    ['id', 'user_id'],
  );
}

/**
 * API-085: stores the passkey unless its account already has MAX_PASSKEYS or its credential ID is
 * stored. Returns whether it was stored.
 */
/**
 * API-085: stores a passkey unless the account is at its limit, the credential ID is taken, or the
 * password hash is no longer `expectedPasswordHash`, the one the request's proof was checked
 * against. That last condition keeps a passkey added during a reset from outliving it (API-014).
 */
export async function addPasskey(db: D1Database, passkey: NewPasskey, proof: PresenceProof) {
  const result = await db
    .prepare(
      `INSERT INTO passkeys (${PASSKEY_INSERT_COLUMNS})
       SELECT ${placeholders(PASSKEY_INSERT_COLUMN_COUNT)}
       WHERE (SELECT COUNT(*) FROM passkeys WHERE user_id = ?) < ?
         AND (SELECT password_hash FROM users WHERE id = ?) = ?
         AND (? IS NULL OR EXISTS (SELECT 1 FROM passkeys WHERE id = ? AND user_id = ?))
       ON CONFLICT (credential_id) DO NOTHING`,
    )
    .bind(
      ...passkeyInsertValues(passkey),
      uuidToBytes(passkey.user_id),
      MAX_PASSKEYS,
      uuidToBytes(passkey.user_id),
      proof.password_hash,
      proof.passkey_id ? uuidToBytes(proof.passkey_id) : null,
      proof.passkey_id ? uuidToBytes(proof.passkey_id) : null,
      uuidToBytes(passkey.user_id),
    )
    .run();
  return result.meta.changes > 0;
}

/**
 * API-083: stores the counter of a verified use. Returns false if another use stored a counter
 * since this one was read, which the caller treats as a failed check.
 */
export async function recordPasskeyUse(
  db: D1Database,
  input: { id: string; previous_counter: number; counter: number; backed_up: boolean; now: number },
) {
  const result = await db
    .prepare(
      `UPDATE passkeys SET counter = ?, backed_up = ?, last_used_at = ?
       WHERE id = ? AND counter = ?`,
    )
    .bind(
      input.counter,
      input.backed_up ? 1 : 0,
      input.now,
      uuidToBytes(input.id),
      input.previous_counter,
    )
    .run();
  return result.meta.changes > 0;
}

export async function renamePasskey(db: D1Database, userId: string, id: string, name: string) {
  const result = await db
    .prepare('UPDATE passkeys SET name = ? WHERE id = ? AND user_id = ?')
    .bind(name, uuidToBytes(id), uuidToBytes(userId))
    .run();
  return result.meta.changes > 0;
}

/**
 * API-087: deletes the passkey unless it is the account's only way to sign in, checked in the
 * same transaction so that two requests at once can't remove the last one, then ends the
 * account's other web sessions and any email change still waiting for its link.
 */
export async function deletePasskey(
  db: D1Database,
  userId: string,
  id: string,
  keepRefreshTokenHash: string,
): Promise<'deleted' | 'not_found' | 'last_sign_in_method'> {
  const userIdBytes = uuidToBytes(userId);
  const idBytes = uuidToBytes(id);
  const removable = `EXISTS (
    SELECT 1 FROM passkeys WHERE id = ? AND user_id = ?
      AND ((SELECT password_hash FROM users WHERE id = ?) != ?
           OR (SELECT COUNT(*) FROM passkeys WHERE user_id = ?) > 1))`;
  const ifRemovable = [idBytes, userIdBytes, userIdBytes, NO_PASSWORD_HASH, userIdBytes];
  // Deletes the passkey last, since the others look at whether it can be.
  const results = await db.batch([
    db
      .prepare(
        `DELETE FROM user_sessions WHERE user_id = ? AND refresh_token_hash != ? AND ${removable}`,
      )
      .bind(userIdBytes, keepRefreshTokenHash, ...ifRemovable),
    db
      .prepare(
        `UPDATE email_tokens SET consumed_at = ?
         WHERE user_id = ? AND purpose = 'email_change' AND consumed_at IS NULL AND ${removable}`,
      )
      .bind(Date.now(), userIdBytes, ...ifRemovable),
    db.prepare(`DELETE FROM passkeys WHERE id = ? AND ${removable}`).bind(idBytes, ...ifRemovable),
  ]);
  if (results[2]!.meta.changes === 0) {
    const exists = await db
      .prepare('SELECT 1 FROM passkeys WHERE id = ? AND user_id = ?')
      .bind(idBytes, userIdBytes)
      .first();
    return exists ? 'last_sign_in_method' : 'not_found';
  }
  return 'deleted';
}

export async function deleteExpiredDeviceLinksChunk(db: D1Database, cutoff: number, limit: number) {
  const result = await db
    .prepare(
      `DELETE FROM device_links WHERE id IN (
         SELECT id FROM device_links WHERE expires_at < ? ORDER BY expires_at ASC LIMIT ?
       )`,
    )
    .bind(cutoff, limit)
    .run();
  return result.meta.changes;
}

export async function deleteExpiredUserSessionsChunk(
  db: D1Database,
  cutoff: number,
  limit: number,
) {
  const result = await db
    .prepare(
      `DELETE FROM user_sessions WHERE refresh_token_hash IN (
         SELECT refresh_token_hash FROM user_sessions WHERE expires_at < ? ORDER BY expires_at ASC LIMIT ?
       )`,
    )
    .bind(cutoff, limit)
    .run();
  return result.meta.changes;
}

export async function deleteExpiredDeviceSessionsChunk(
  db: D1Database,
  cutoff: number,
  limit: number,
) {
  const result = await db
    .prepare(
      `DELETE FROM device_sessions WHERE refresh_token_hash IN (
         SELECT refresh_token_hash FROM device_sessions WHERE expires_at < ? ORDER BY expires_at ASC LIMIT ?
       )`,
    )
    .bind(cutoff, limit)
    .run();
  return result.meta.changes;
}

// Margin on listDigestActivity's created_at bound. POST /d/batch clamps
// end_time to created_at (API-038), so new batches need none; it covers rows
// stored before that clamp, from devices whose clock ran ahead.
const BATCH_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

/**
 * Sums up, in SQL, what digests need about a set of watched users over one
 * window (API-057), so no batch rows come back however many there are. There
 * is one row per device and run of days its batches cover:
 *
 * - screenshots: each batch counts its overlap with the window in capture
 *   intervals, rounded, and at least 1. With critical and warning (the
 *   batches' high and medium risk counts), these add up to the user's totals.
 * - first_day, last_day: the indexes in `window.days` of the local days the
 *   batches overlap, after the device's created_at, which is how a digest
 *   reports missing days. Both are null for batches from before the device
 *   existed, and the sums are null too for a device with no batches.
 *
 * The statement is driven from devices because most users have one, and the
 * batches primary key can't seek on device_id: each device reads the user's
 * batches in the window once. The user IDs are bound as one JSON array, since
 * D1 allows only 100 bound parameters, so one statement covers any number.
 */
export async function listDigestActivity(
  db: D1Database,
  userIds: string[],
  window: { start: number; end: number; days: Array<{ start: number }> },
  captureIntervalMs: number,
) {
  return allWithUuidFields<{
    id: string;
    owner: string;
    name: string;
    created_at: number;
    screenshots: number | null;
    critical: number | null;
    warning: number | null;
    first_day: number | null;
    last_day: number | null;
  }>(
    db
      .prepare(
        // A batch is stored after the period it covers ends, and POST /d/batch clamps
        // end_time to the time it was stored, so created_at >= end_time. The created_at
        // bound lets the (user_id, created_at, id) primary key skip everything well
        // before the window instead of reading each user's whole retention period.
        // ?1 window end, ?2 window start, ?3 capture interval, ?4 the start of each local day in the window as a JSON array,
        // ?5 created_at bound, ?6 the user IDs as a JSON array of hex strings.
        `SELECT d.id, d.owner, d.name, d.created_at,
                CAST(SUM(MAX(1, ROUND((MIN(b.end_time, ?1) - MAX(b.start_time, ?2)) * 1.0 / ?3)))
                     AS INTEGER) AS screenshots,
                SUM(b.high_risk_count) AS critical,
                SUM(b.medium_risk_count) AS warning,
                CASE WHEN b.end_time > MAX(?2, d.created_at)
                     THEN (SELECT COUNT(*) FROM json_each(?4)
                           WHERE value <= MAX(b.start_time, ?2, d.created_at)) - 1
                END AS first_day,
                CASE WHEN b.end_time > MAX(?2, d.created_at)
                     THEN (SELECT COUNT(*) FROM json_each(?4)
                           WHERE value <= MIN(b.end_time, ?1) - 1) - 1
                END AS last_day
         FROM devices d
         LEFT JOIN batches b
           ON b.user_id = d.owner AND b.device_id = d.id
          AND b.created_at > ?5 AND b.end_time > ?2 AND b.start_time < ?1
         WHERE d.owner IN (SELECT unhex(value) FROM json_each(?6))
         GROUP BY d.id, first_day, last_day
         ORDER BY d.created_at DESC, d.id`,
      )
      .bind(
        window.end,
        window.start,
        captureIntervalMs,
        JSON.stringify(window.days.map((day) => day.start)),
        window.start - BATCH_CLOCK_SKEW_MS,
        JSON.stringify(userIds.map((id) => normalizeUuidString(id).replace(/-/g, ''))),
      ),
    ['id', 'owner'],
  );
}

export async function findPartnerInviteForOwner(db: D1Database, ownerId: string, email: string) {
  return firstWithUuidFields<{ id: string }>(
    db
      .prepare('SELECT id FROM partners WHERE watching_user_id = ? AND watcher_email = ?')
      .bind(uuidToBytes(ownerId), email),
    ['id'],
  );
}

export async function createPartner(
  db: D1Database,
  input: {
    id: string;
    watching_user_id: string;
    watcher_email: string;
    invite_token_id: string;
    created_at: number;
  },
) {
  return db
    .prepare(
      `INSERT INTO partners (
        id, watching_user_id, watcher_user_id, watcher_email, invite_token_id, status, created_at, updated_at
      ) VALUES (?, ?, NULL, ?, ?, 'pending', ?, ?)`,
    )
    .bind(
      uuidToBytes(input.id),
      uuidToBytes(input.watching_user_id),
      input.watcher_email,
      uuidToBytes(input.invite_token_id),
      input.created_at,
      input.created_at,
    )
    .run();
}

export async function findPartnerById(db: D1Database, partnerId: string) {
  return firstWithUuidFields<{
    id: string;
    watching_user_id: string;
    watcher_user_id: string | null;
    watcher_email: string;
    invite_token_id: string | null;
    invite_expires_at: number | null;
    invite_consumed_at: number | null;
    status: string;
    created_at: number;
    updated_at: number;
  }>(
    db
      .prepare(
        `SELECT p.id,
                p.watching_user_id,
                p.watcher_user_id,
                p.watcher_email,
                p.invite_token_id,
                et.expires_at AS invite_expires_at,
                et.consumed_at AS invite_consumed_at,
                p.status,
                p.created_at,
                p.updated_at
         FROM partners p
         LEFT JOIN email_tokens et ON et.id = p.invite_token_id
         WHERE p.id = ?`,
      )
      .bind(uuidToBytes(partnerId)),
    ['id', 'watching_user_id', 'watcher_user_id', 'invite_token_id'],
  );
}

export async function findPartnerByInviteTokenHash(db: D1Database, tokenHash: string) {
  return firstWithUuidFields<{
    id: string;
    watching_user_id: string;
    watcher_user_id: string | null;
    watcher_email: string;
    invite_token_id: string | null;
    invite_expires_at: number | null;
    invite_consumed_at: number | null;
    status: string;
    created_at: number;
    updated_at: number;
  }>(
    db
      .prepare(
        `SELECT p.id,
                p.watching_user_id,
                p.watcher_user_id,
                p.watcher_email,
                p.invite_token_id,
                et.expires_at AS invite_expires_at,
                et.consumed_at AS invite_consumed_at,
                p.status,
                p.created_at,
                p.updated_at
         FROM partners p
         JOIN email_tokens et ON et.id = p.invite_token_id
         WHERE et.token_hash = ? AND et.purpose = 'partner_invite'`,
      )
      .bind(tokenHash),
    ['id', 'watching_user_id', 'watcher_user_id', 'invite_token_id'],
  );
}

export async function findPartnerForOwnerAndUser(
  db: D1Database,
  ownerId: string,
  partnerUserId: string,
  excludeId?: string,
) {
  const query = excludeId
    ? 'SELECT id FROM partners WHERE watching_user_id = ? AND watcher_user_id = ? AND id != ?'
    : 'SELECT id FROM partners WHERE watching_user_id = ? AND watcher_user_id = ?';
  const prepared = db.prepare(query);
  return firstWithUuidFields<{ id: string }>(
    excludeId
      ? prepared.bind(uuidToBytes(ownerId), uuidToBytes(partnerUserId), uuidToBytes(excludeId))
      : prepared.bind(uuidToBytes(ownerId), uuidToBytes(partnerUserId)),
    ['id'],
  );
}

export async function acceptPartner(
  db: D1Database,
  input: { id: string; watcherUserId: string; watcherEmail: string; updated_at: number },
) {
  return db
    .prepare(
      `UPDATE partners
       SET watcher_user_id = ?, watcher_email = ?,
           status = 'accepted', accepted_at = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      uuidToBytes(input.watcherUserId),
      input.watcherEmail,
      input.updated_at,
      input.updated_at,
      uuidToBytes(input.id),
    )
    .run();
}

export async function listOwnedPartners(db: D1Database, ownerId: string) {
  return allWithUuidFields<{
    id: string;
    status: string;
    created_at: number;
    accepted_at: number | null;
    watcher_email: string;
    watcher_id: string | null;
    watcher_name: string | null;
    invite_bounced: number;
  }>(
    db
      .prepare(
        `SELECT p.id, p.status, p.created_at, p.accepted_at, p.watcher_email,
                 u.id AS watcher_id, u.name AS watcher_name,
                 et.bounce_id IS NOT NULL AS invite_bounced
           FROM partners p
           LEFT JOIN users u ON u.id = p.watcher_user_id
           LEFT JOIN email_tokens et ON et.id = p.invite_token_id
           WHERE p.watching_user_id = ?
           ORDER BY p.created_at DESC`,
      )
      .bind(uuidToBytes(ownerId)),
    ['id', 'watcher_id'],
  );
}

export async function listIncomingPartners(db: D1Database, partnerUserId: string) {
  return allWithUuidFields<{
    id: string;
    status: string;
    created_at: number;
    accepted_at: number | null;
    watching_user_id: string;
    watching_user_email: string;
    watching_user_name: string | null;
  }>(
    db
      .prepare(
        `SELECT p.id, p.status, p.created_at, p.accepted_at,
                u.id AS watching_user_id, u.email AS watching_user_email, u.name AS watching_user_name
          FROM partners p
          JOIN users u ON u.id = p.watching_user_id
          WHERE p.watcher_user_id = ?
          ORDER BY p.created_at DESC`,
      )
      .bind(uuidToBytes(partnerUserId)),
    ['id', 'watching_user_id'],
  );
}

export async function deletePartnerById(db: D1Database, partnerId: string) {
  return db.prepare('DELETE FROM partners WHERE id = ?').bind(uuidToBytes(partnerId)).run();
}

type AccessRecipientRow = {
  id: string;
  pub_key: ArrayBuffer | null;
  xwing_pub_key: ArrayBuffer | null;
};

// Also returns the owner's flag overrides (API-061), DNS check domain (CORE-029) and
// whether their email is confirmed (API-077), since the owner's row is already being read here for their public key.
export async function listBatchAccessRecipientsForOwner(db: D1Database, ownerId: string) {
  const [owner, partners] = await Promise.all([
    firstWithUuidFields<
      AccessRecipientRow & {
        feature_flags: string;
        dns_filter_domain: string | null;
        email_verified: number;
      }
    >(
      db
        .prepare(
          'SELECT id, pub_key, xwing_pub_key, feature_flags, dns_filter_domain, email_verified FROM users WHERE id = ?',
        )
        .bind(uuidToBytes(ownerId)),
      ['id'],
    ),
    allWithUuidFields<AccessRecipientRow>(
      db
        .prepare(
          `SELECT recipient.id AS id, recipient.pub_key, recipient.xwing_pub_key
           FROM partners p
           JOIN users recipient ON recipient.id = p.watcher_user_id
           WHERE p.watching_user_id = ? AND p.status = 'accepted'`,
        )
        .bind(uuidToBytes(ownerId)),
      ['id'],
    ),
  ]);

  return {
    recipients: [
      ...(owner?.pub_key ? [owner] : []),
      ...partners.filter((partner) => partner.pub_key),
    ],
    ownerFlagOverrides: parseFlagOverrides(owner?.feature_flags ?? null),
    ownerDnsFilterDomain: owner?.dns_filter_domain ?? null,
    ownerEmailVerified: owner?.email_verified === 1,
  };
}

/** The user's accepted watchers who get email: those whose email frequency is not `none`. */
export async function listAcceptedNotificationTargetsForUser(db: D1Database, userId: string) {
  const rows = await allWithUuidFields<{
    partnership_id: string;
    watcher_email: string;
    watcher_user_id: string | null;
    watcher_name: string | null;
    watcher_email_verified: number;
    settings: string;
  }>(
    db
      .prepare(
        `SELECT p.id AS partnership_id,
                recipient.email AS watcher_email,
                recipient.id AS watcher_user_id,
                recipient.name AS watcher_name,
                recipient.email_verified AS watcher_email_verified,
                recipient.settings
          FROM partners p
          JOIN users recipient ON recipient.id = p.watcher_user_id
          WHERE p.watching_user_id = ? AND p.status = 'accepted'`,
      )
      .bind(uuidToBytes(userId)),
    ['partnership_id', 'watcher_user_id'],
  );
  return rows
    .map((row) => ({ ...row, settings: parseUserSettings(row.settings) }))
    .filter((row) => row.settings.email_frequency !== 'none');
}

/** API-077: how many emails an unconfirmed account may cause in 24 hours. */
const UNCONFIRMED_DAILY_EMAILS = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Stores a token. With `limited`, it stores nothing and returns false once the user has caused as
 * many emails as an unconfirmed account may (API-077). Every token lasts at least a day, so the
 * rows are the count, and one statement keeps requests sent at once from passing it together.
 */
export async function createEmailToken(
  db: D1Database,
  input: EmailTokenInput,
  limited = false,
): Promise<boolean> {
  const result = await insertEmailToken(db, input, limited).run();
  return result.meta.changes > 0;
}

/**
 * Creates a token as createEmailToken does, and ends the user's earlier ones of its purpose. One
 * transaction, so that of two made at once the later one stays valid.
 */
export async function replaceEmailToken(
  db: D1Database,
  input: EmailTokenInput & { user_id: string },
  limited = false,
): Promise<boolean> {
  const id = uuidToBytes(input.id);
  const [created] = await db.batch([
    insertEmailToken(db, input, limited),
    db
      .prepare(
        `UPDATE email_tokens SET consumed_at = ?1
         WHERE user_id = ?2 AND purpose = ?3 AND consumed_at IS NULL AND id <> ?4
           AND EXISTS (SELECT 1 FROM email_tokens WHERE id = ?4)`,
      )
      .bind(input.created_at, uuidToBytes(input.user_id), input.purpose, id),
  ]);
  return created.meta.changes > 0;
}

interface EmailTokenInput {
  id: string;
  user_id?: string | null;
  email: string;
  purpose: string;
  token_hash: string;
  expires_at: number;
  created_at: number;
  /** Creates nothing if this is no longer the account's password and passkey. */
  proof?: PresenceProof;
}

function insertEmailToken(db: D1Database, input: EmailTokenInput, limited: boolean) {
  return db
    .prepare(
      `INSERT INTO email_tokens (id, user_id, email, purpose, token_hash, expires_at, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
       WHERE (?8 = 0 OR (
         SELECT COUNT(*) FROM email_tokens
         WHERE user_id = ?2 AND created_at > ?9
           AND purpose IN ('email_verification', 'email_change', 'partner_invite')
       ) < ?10)
         AND (?11 IS NULL OR EXISTS (SELECT 1 FROM users WHERE id = ?2 AND password_hash = ?11))
         AND (?12 IS NULL OR EXISTS (SELECT 1 FROM passkeys WHERE id = ?12 AND user_id = ?2))
         AND (?4 <> 'password_reset' OR EXISTS (SELECT 1 FROM users WHERE id = ?2 AND email = ?3))`,
    )
    .bind(
      uuidToBytes(input.id),
      input.user_id ? uuidToBytes(input.user_id) : null,
      input.email,
      input.purpose,
      input.token_hash,
      input.expires_at,
      input.created_at,
      limited ? 1 : 0,
      input.created_at - DAY_MS,
      UNCONFIRMED_DAILY_EMAILS,
      input.proof?.password_hash ?? null,
      input.proof?.passkey_id ? uuidToBytes(input.proof.passkey_id) : null,
    );
}

/**
 * API-014: gives the account the new password and key pairs, deletes its passkeys, whose copies hold
 * only the old keys, ends its web sessions, and uses up the reset link with any other reset or email
 * change link. One transaction, and only while the link is unused, so that nothing begun with the
 * old password outlives the reset. False if it was used.
 */
export async function resetUserPassword(
  db: D1Database,
  token: { id: string; user_id: string },
  input: {
    password_hash: string;
    password_salt: ArrayBuffer;
    password_params_version: string;
    pub_key: ArrayBuffer;
    encrypted_priv_key: ArrayBuffer;
    xwing_pub_key: ArrayBuffer;
    encrypted_xwing_priv_key: ArrayBuffer;
  },
): Promise<boolean> {
  const userId = uuidToBytes(token.user_id);
  const [updated] = await db.batch([
    db
      .prepare(
        `UPDATE users
         SET password_hash = ?, password_salt = ?, password_params_version = ?, pub_key = ?,
             encrypted_priv_key = ?, xwing_pub_key = ?, encrypted_xwing_priv_key = ?
         WHERE id = ?
           AND EXISTS (SELECT 1 FROM email_tokens WHERE id = ? AND consumed_at IS NULL)`,
      )
      .bind(
        input.password_hash,
        input.password_salt,
        input.password_params_version,
        input.pub_key,
        input.encrypted_priv_key,
        input.xwing_pub_key,
        input.encrypted_xwing_priv_key,
        userId,
        uuidToBytes(token.id),
      ),
    db
      .prepare(
        `DELETE FROM user_sessions
         WHERE user_id = ?
           AND EXISTS (SELECT 1 FROM email_tokens WHERE id = ? AND consumed_at IS NULL)`,
      )
      .bind(userId, uuidToBytes(token.id)),
    db
      .prepare(
        `DELETE FROM passkeys
         WHERE user_id = ?
           AND EXISTS (SELECT 1 FROM email_tokens WHERE id = ? AND consumed_at IS NULL)`,
      )
      .bind(userId, uuidToBytes(token.id)),
    useAccountLinks(db, token),
  ]);
  return updated.meta.changes > 0;
}

/**
 * API-017: moves the account to the address its email change link was sent to, and uses up that link
 * with any reset link, which went to the old address. False if the link was already used.
 */
export async function changeUserEmail(
  db: D1Database,
  token: { id: string; user_id: string; email: string },
): Promise<boolean> {
  const [updated] = await db.batch([
    db
      .prepare(
        `UPDATE users SET email = ?, email_verified = 1, email_bounced_at = NULL
         WHERE id = ?
           AND EXISTS (SELECT 1 FROM email_tokens WHERE id = ? AND consumed_at IS NULL)`,
      )
      .bind(token.email, uuidToBytes(token.user_id), uuidToBytes(token.id)),
    useAccountLinks(db, token),
  ]);
  return updated.meta.changes > 0;
}

/** Uses up every link that can take over the account, if `token`, one of them, is still unused. */
function useAccountLinks(db: D1Database, token: { id: string; user_id: string }) {
  return db
    .prepare(
      `UPDATE email_tokens SET consumed_at = ?1
       WHERE user_id = ?2 AND purpose IN ('password_reset', 'email_change') AND consumed_at IS NULL
         AND EXISTS (SELECT 1 FROM email_tokens WHERE id = ?3 AND consumed_at IS NULL)`,
    )
    .bind(Date.now(), uuidToBytes(token.user_id), uuidToBytes(token.id));
}

/** Ends a user's tokens of one purpose. */
export async function invalidateEmailTokens(db: D1Database, userId: string, purpose: string) {
  return db
    .prepare(
      `UPDATE email_tokens SET consumed_at = ?
       WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL`,
    )
    .bind(Date.now(), uuidToBytes(userId), purpose)
    .run();
}

export async function findEmailTokenByHash(db: D1Database, tokenHash: string, purpose?: string) {
  const query = purpose
    ? `SELECT id, user_id, email, purpose, token_hash, expires_at, consumed_at, created_at
       FROM email_tokens
       WHERE token_hash = ? AND purpose = ?`
    : `SELECT id, user_id, email, purpose, token_hash, expires_at, consumed_at, created_at
       FROM email_tokens
       WHERE token_hash = ?`;
  const prepared = db.prepare(query);
  return firstWithUuidFields<{
    id: string;
    user_id: string | null;
    email: string;
    purpose: string;
    token_hash: string;
    expires_at: number;
    consumed_at: number | null;
    created_at: number;
  }>(purpose ? prepared.bind(tokenHash, purpose) : prepared.bind(tokenHash), ['id', 'user_id']);
}

export async function consumeEmailToken(
  db: D1Database,
  token: { id: string; user_id: string | null; purpose: string },
  consumedAt: number,
) {
  await db
    .prepare('UPDATE email_tokens SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL')
    .bind(consumedAt, uuidToBytes(token.id))
    .run();
  if (token.user_id) {
    await invalidateEmailTokens(db, token.user_id, token.purpose);
  }
}

export async function createSessionRecord(
  db: D1Database,
  input: {
    session_type: SessionType;
    user_id?: string;
    device_id?: string;
    refresh_token_hash: string;
    expires_at: number;
    created_at: number;
    /** Creates no web session if this is no longer the user's password. */
    password_hash?: string;
    /** Creates no web session if the account no longer has this passkey. */
    passkey_id?: string;
  },
) {
  if (input.session_type === 'web') {
    return db
      .prepare(
        `INSERT INTO user_sessions (refresh_token_hash, user_id, expires_at, created_at)
         SELECT ?1, ?2, ?3, ?4
         WHERE (?5 IS NULL OR EXISTS (SELECT 1 FROM users WHERE id = ?2 AND password_hash = ?5))
           AND (?6 IS NULL OR EXISTS (SELECT 1 FROM passkeys WHERE id = ?6 AND user_id = ?2))`,
      )
      .bind(
        input.refresh_token_hash,
        uuidToBytes(input.user_id!),
        input.expires_at,
        input.created_at,
        input.password_hash ?? null,
        input.passkey_id ? uuidToBytes(input.passkey_id) : null,
      )
      .run();
  }

  return db
    .prepare(
      `INSERT INTO device_sessions (refresh_token_hash, device_id, expires_at, created_at)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(
      input.refresh_token_hash,
      uuidToBytes(input.device_id!),
      input.expires_at,
      input.created_at,
    )
    .run();
}

export async function findSessionByRefreshTokenHash(
  db: D1Database,
  refreshTokenHash: string,
  sessionType: SessionType,
) {
  if (sessionType === 'web') {
    return firstWithUuidFields<{
      user_id: string;
      device_id: null;
      refresh_token_hash: string;
      expires_at: number;
      created_at: number;
    }>(
      db
        .prepare(
          `SELECT user_id, NULL AS device_id, refresh_token_hash, expires_at, created_at
           FROM user_sessions
           WHERE refresh_token_hash = ?`,
        )
        .bind(refreshTokenHash),
      ['user_id'],
    );
  }

  return firstWithUuidFields<{
    user_id: null;
    device_id: string;
    refresh_token_hash: string;
    expires_at: number;
    created_at: number;
  }>(
    db
      .prepare(
        `SELECT NULL AS user_id, device_id, refresh_token_hash, expires_at, created_at
         FROM device_sessions
         WHERE refresh_token_hash = ?`,
      )
      .bind(refreshTokenHash),
    ['device_id'],
  );
}

export async function deleteSessionByRefreshTokenHash(db: D1Database, refreshTokenHash: string) {
  return db
    .prepare('DELETE FROM user_sessions WHERE refresh_token_hash = ?')
    .bind(refreshTokenHash)
    .run();
}

export async function createLockedPassword(
  db: D1Database,
  input: {
    id: string;
    owner_id: string;
    label: string;
    wrapped_value: string;
    suite: KeySuite;
    created_at: number;
  },
) {
  return db
    .prepare(
      `INSERT INTO locked_passwords (id, owner_id, label, wrapped_value, suite, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      uuidToBytes(input.id),
      uuidToBytes(input.owner_id),
      input.label,
      input.wrapped_value,
      input.suite,
      input.created_at,
    )
    .run();
}

export async function findOwnedLockedPassword(db: D1Database, id: string, ownerId: string) {
  return firstWithUuidFields<{
    id: string;
    owner_id: string;
    label: string;
    wrapped_value: string;
    suite: KeySuite;
    accessed_at: number | null;
    deleted_at: number | null;
    created_at: number;
  }>(
    db
      .prepare(
        `SELECT id, owner_id, label, wrapped_value, suite, accessed_at, deleted_at, created_at
         FROM locked_passwords
         WHERE id = ? AND owner_id = ?`,
      )
      .bind(uuidToBytes(id), uuidToBytes(ownerId)),
    ['id', 'owner_id'],
  );
}

export async function listLockedPasswordsForOwner(db: D1Database, ownerId: string) {
  return allWithUuidFields<{
    id: string;
    label: string;
    accessed_at: number | null;
    deleted_at: number | null;
    created_at: number;
  }>(
    db
      .prepare(
        `SELECT id, label, accessed_at, deleted_at, created_at
         FROM locked_passwords
         WHERE owner_id = ?
         ORDER BY created_at DESC`,
      )
      .bind(uuidToBytes(ownerId)),
    ['id'],
  );
}

export async function markLockedPasswordAccessed(db: D1Database, id: string, accessedAt: number) {
  return db
    .prepare('UPDATE locked_passwords SET accessed_at = ? WHERE id = ? AND accessed_at IS NULL')
    .bind(accessedAt, uuidToBytes(id))
    .run();
}

export async function markLockedPasswordDeleted(db: D1Database, id: string, deletedAt: number) {
  return db
    .prepare('UPDATE locked_passwords SET deleted_at = ? WHERE id = ?')
    .bind(deletedAt, uuidToBytes(id))
    .run();
}

export async function restoreLockedPassword(db: D1Database, id: string) {
  return db
    .prepare('UPDATE locked_passwords SET deleted_at = NULL WHERE id = ?')
    .bind(uuidToBytes(id))
    .run();
}

export async function deleteLockedPasswordById(db: D1Database, id: string) {
  return db.prepare('DELETE FROM locked_passwords WHERE id = ?').bind(uuidToBytes(id)).run();
}

export async function deleteExpiredLockedPasswordsChunk(
  db: D1Database,
  cutoff: number,
  limit: number,
) {
  const result = await db
    .prepare(
      `DELETE FROM locked_passwords WHERE id IN (
         SELECT id FROM locked_passwords
         WHERE deleted_at IS NOT NULL AND deleted_at < ?
         ORDER BY deleted_at ASC LIMIT ?
       )`,
    )
    .bind(cutoff, limit)
    .run();
  return result.meta.changes;
}

// Unverified watchers are left out, since sendEmail would skip their digest
// anyway (API-057), and this saves building it. watcher_email_verified and
// watcher_permanent_bounce_id are still returned so sendEmail can make both of
// its checks (API-056) without looking the watcher up again.
export async function listDigestEligiblePartnerships(db: D1Database) {
  const rows = await allWithUuidFields<{
    partnership_id: string;
    watching_user_id: string;
    watcher_user_id: string;
    watcher_email: string;
    watcher_email_verified: number;
    watcher_permanent_bounce_id: string | null;
    watching_user_email: string;
    watching_user_name: string | null;
    settings: string;
  }>(
    db.prepare(
      `SELECT p.id AS partnership_id,
              p.watching_user_id,
              recipient.id AS watcher_user_id,
              recipient.email AS watcher_email,
              recipient.email_verified AS watcher_email_verified,
              (SELECT b.id FROM email_bounces b
               WHERE b.email = lower(trim(recipient.email)) AND b.reason = 'permanent'
               ORDER BY b.bounced_at DESC
               LIMIT 1) AS watcher_permanent_bounce_id,
              recipient.settings,
              owner.email AS watching_user_email,
              owner.name AS watching_user_name
        FROM partners p
        JOIN users owner ON owner.id = p.watching_user_id
        JOIN users recipient ON recipient.id = p.watcher_user_id
        WHERE p.status = 'accepted' AND recipient.email_verified = 1`,
    ),
    ['partnership_id', 'watching_user_id', 'watcher_user_id', 'watcher_permanent_bounce_id'],
  );
  return rows.map((row) => ({ ...row, settings: parseUserSettings(row.settings) }));
}

// api/SPEC.md API-051: admin status is read from the admins table only; nothing
// in this module writes to it.
export async function isAdmin(db: D1Database, userId: string) {
  const row = await db
    .prepare('SELECT 1 AS present FROM admins WHERE user_id = ?')
    .bind(uuidToBytes(userId))
    .first<{ present: number }>();
  return row !== null;
}

export async function upsertAnalyticsSnapshot(
  db: D1Database,
  input: { day: string; metrics: string; created_at: number },
) {
  return db
    .prepare(
      `INSERT OR REPLACE INTO analytics_snapshots (day, metrics, created_at)
       VALUES (?, ?, ?)`,
    )
    .bind(input.day, input.metrics, input.created_at)
    .run();
}

export async function listAnalyticsSnapshots(db: D1Database, limit: number) {
  const result = await db
    .prepare(
      `SELECT day, metrics, created_at
       FROM analytics_snapshots
       ORDER BY day DESC
       LIMIT ?`,
    )
    .bind(limit)
    .all<{ day: string; metrics: string; created_at: number }>();
  return result.results;
}

// ── Feature flags (API-061) ──────────────────────────────────────────────────

export async function listFeatureFlags(db: D1Database) {
  const result = await db
    .prepare(
      `SELECT key, rollout_percent, description, created_at, updated_at
       FROM feature_flags
       ORDER BY key`,
    )
    .all<{
      key: string;
      rollout_percent: number;
      description: string | null;
      created_at: number;
      updated_at: number;
    }>();
  return result.results;
}

// Reads every user row: only the admin flag routes call this, and rarely.
export async function listUserFlagOverrides(db: D1Database) {
  const rows = await allWithUuidFields<{ id: string; email: string; feature_flags: string }>(
    db.prepare(
      `SELECT id, email, feature_flags
       FROM users
       WHERE feature_flags != '{}'
       ORDER BY email`,
    ),
    ['id'],
  );
  return rows.map((row) => ({ ...row, feature_flags: parseFlagOverrides(row.feature_flags) }));
}

export async function upsertFeatureFlag(
  db: D1Database,
  input: { key: string; rollout_percent: number; description?: string | null; now: number },
) {
  // A missing description leaves the stored one alone (API-063).
  const keepDescription = input.description === undefined ? 1 : 0;
  await db
    .prepare(
      `INSERT INTO feature_flags (key, rollout_percent, description, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?4)
       ON CONFLICT (key) DO UPDATE SET
         rollout_percent = excluded.rollout_percent,
         description = CASE WHEN ?5 THEN feature_flags.description ELSE excluded.description END,
         updated_at = excluded.updated_at`,
    )
    .bind(input.key, input.rollout_percent, input.description ?? null, input.now, keepDescription)
    .run();
}

// JSON path for a flag key. Keys match ^[a-z0-9_]{1,64}$, so quoting is enough.
function flagJsonPath(key: string) {
  return `$."${key}"`;
}

export async function deleteFeatureFlag(db: D1Database, key: string) {
  const path = flagJsonPath(key);
  const [deleted] = await db.batch([
    db.prepare('DELETE FROM feature_flags WHERE key = ?').bind(key),
    // Only rows that hold the key are written.
    db
      .prepare(
        `UPDATE users SET feature_flags = json_remove(feature_flags, ?1)
         WHERE json_type(feature_flags, ?1) IS NOT NULL`,
      )
      .bind(path),
  ]);
  return (deleted?.meta.changes ?? 0) > 0;
}

export async function setUserFlagOverride(
  db: D1Database,
  email: string,
  key: string,
  enabled: boolean | null,
) {
  const path = flagJsonPath(key);
  const statement =
    enabled === null
      ? db
          .prepare('UPDATE users SET feature_flags = json_remove(feature_flags, ?) WHERE email = ?')
          .bind(path, email)
      : db
          .prepare(
            'UPDATE users SET feature_flags = json_set(feature_flags, ?, json(?)) WHERE email = ?',
          )
          .bind(path, enabled ? 'true' : 'false', email);
  const result = await statement.run();
  return result.meta.changes > 0;
}

// ── Announcements (API-068) ──────────────────────────────────────────────────

type AnnouncementRow = Omit<Announcement, 'platforms'> & { platforms: string | null };

// Platforms are stored as a JSON array. Anything else counts as every platform
// rather than failing a device's settings request.
function parseAnnouncementPlatforms(json: string | null): string[] | null {
  if (json === null) return null;
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === 'string') : null;
  } catch {
    return null;
  }
}

// Newest first, which is the order API-069 returns and API-068 picks from.
export async function listAnnouncements(db: D1Database): Promise<Announcement[]> {
  const rows = await allWithUuidFields<AnnouncementRow>(
    db.prepare(
      `SELECT id, message, url, level, platforms, below_version, created_at
       FROM announcements
       ORDER BY created_at DESC, id DESC`,
    ),
    ['id'],
  );
  return rows.map((row) => ({ ...row, platforms: parseAnnouncementPlatforms(row.platforms) }));
}

export async function createAnnouncement(db: D1Database, input: Announcement) {
  await db
    .prepare(
      `INSERT INTO announcements (id, message, url, level, platforms, below_version, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      uuidToBytes(input.id),
      input.message,
      input.url,
      input.level,
      input.platforms === null ? null : JSON.stringify(input.platforms),
      input.below_version,
      input.created_at,
    )
    .run();
}

// API-074: reading one announcement so an edit can keep its id and created_at.
export async function getAnnouncement(db: D1Database, id: string): Promise<Announcement | null> {
  const statement = db
    .prepare(
      `SELECT id, message, url, level, platforms, below_version, created_at
       FROM announcements WHERE id = ?`,
    )
    .bind(uuidToBytes(id));
  const row = await firstWithUuidFields<AnnouncementRow>(statement, ['id']);
  return row ? { ...row, platforms: parseAnnouncementPlatforms(row.platforms) } : null;
}

// API-074: created_at is deliberately not updated.
export async function updateAnnouncement(db: D1Database, input: Announcement) {
  const result = await db
    .prepare(
      `UPDATE announcements
       SET message = ?, url = ?, level = ?, platforms = ?, below_version = ?
       WHERE id = ?`,
    )
    .bind(
      input.message,
      input.url,
      input.level,
      input.platforms === null ? null : JSON.stringify(input.platforms),
      input.below_version,
      uuidToBytes(input.id),
    )
    .run();
  return result.meta.changes > 0;
}

export async function deleteAnnouncement(db: D1Database, id: string) {
  const result = await db
    .prepare('DELETE FROM announcements WHERE id = ?')
    .bind(uuidToBytes(id))
    .run();
  return result.meta.changes > 0;
}
