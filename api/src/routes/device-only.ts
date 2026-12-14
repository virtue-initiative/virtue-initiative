import { Context, Hono } from 'hono';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { authenticateDeviceSession } from '../middleware/auth';
import { CURRENT_API_VERSION } from '../lib/api-version';
import { rateLimitByDevice } from '../middleware/rate-limit';
import { validateZ } from '../middleware/validation';
import {
  createBatch,
  createDevice,
  createSessionRecord,
  deleteDeviceSessionsByDeviceId,
  findDeviceById,
  findOwnedDeviceForRestore,
  restoreDevice,
  findUserById,
  listAcceptedNotificationTargetsForUser,
  listBatchAccessRecipientsForOwner,
  markDeviceDeleted,
  setDeviceAppVersion,
} from '../lib/db';
import { encodeAccessKeys } from '../lib/access-keys';
import { batchObject } from '../lib/batch-url';
import { sendEmail } from '../lib/email';
import {
  renderDeviceLoggedOutTemplate,
  renderDeviceSignedBackInTemplate,
} from '../lib/email/templates';
import { encodeBase64 } from '../lib/encoding';
import { announcementForDevice, validVersion } from '../lib/announcements';
import { enabledFeatureFlags } from '../lib/feature-flags';
import { jsonField } from '../lib/form-validation';
import { getRequestApiBaseUrl } from '../lib/base-path';
import { deleteObject, putObject } from '../lib/r2';
import { notifyPartnersAboutRiskLog, riskToSeverity } from '../lib/tamper';
import { generateOpaqueToken, hashOpaqueToken } from '../lib/tokens';
import { Env, Variables } from '../types/bindings';
import { verifyUserCredentials } from '../lib/credentials';
import { fillNewsletterLocation, requestLocation } from '../lib/newsletter';
import { unverifiedLoginResponse } from '../lib/email-verification';
import { apiError, deviceNotFound } from '../lib/errors';

const deviceOnly = new Hono<{ Bindings: Env; Variables: Variables }>();

// API-002: clients before 0.1.11 need a non-empty hash_token, and ignore what it says.
const HASH_TOKEN_PLACEHOLDER = 'unused';
const DEVICE_REFRESH_TOKEN_TTL_SECONDS = 1000 * 365 * 24 * 60 * 60;

const registerDeviceSchema = z.object({
  email: z.email(),
  password_auth: z.base64(),
  name: z.string().min(1),
  platform: z.string().min(1),
  // API-035: only an App Store client sends this.
  app_transaction_id: z.string().min(1).max(64).optional(),
  // API-035: any other value is ignored rather than rejected.
  device_id: z.unknown().optional(),
});

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const notifyEntrySchema = z.object({
  ts: z.number().int().nonnegative(),
  type: z.string().min(1),
  risk: z.number().min(0).max(1),
  title: z.string().optional(),
  details: z.string().optional(),
});

const eventCountsSchema = z.object({
  total: z.number().int().nonnegative(),
  high: z.number().int().nonnegative(),
  medium: z.number().int().nonnegative(),
  screenshot: z.number().int().nonnegative(),
});

// API-038: clients before 0.1.11 also send start_seq and end_seq. Like any other unknown
// field they are dropped here, never read.
const batchMetadataSchema = z.object({
  start_time: z.number().int().nonnegative(),
  end_time: z.number().int().nonnegative(),
  access_keys: z.record(z.uuid(), z.base64()),
  event_counts: eventCountsSchema,
  notifications: z.array(notifyEntrySchema).optional().default([]),
});

const uploadBatchSchema = z.object({
  metadata: jsonField(batchMetadataSchema, 'metadata'),
  file: z
    .instanceof(File)
    .refine((file) => file.size > 0, { message: 'File is empty' })
    .refine((file) => file.size <= 100 * 1024 * 1024, { message: 'File exceeds 100MB limit' }),
});

// API-068: the client's version from X-Virtue-Version, or null when it is
// missing or not valid. Stored on the device and used to pick its announcement.
function clientVersion(c: Context<{ Bindings: Env; Variables: Variables }>) {
  return validVersion(c.req.header('X-Virtue-Version'));
}

// API-036: store a changed version on the device. Only a change is written,
// and a failed write must never fail the settings fetch or the batch upload.
async function recordClientVersion(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  device: { id: string; app_version: string | null },
  version: string | null,
) {
  if (!version || version === device.app_version) return;
  try {
    await setDeviceAppVersion(c.env.DB, device.id, version);
  } catch (err) {
    console.error(`[device] failed to store version for device ${device.id}`, err);
  }
}

async function createDeviceSession(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  deviceId: string,
) {
  const refreshToken = generateOpaqueToken('device_session');
  const now = Date.now();

  await createSessionRecord(c.env.DB, {
    session_type: 'device',
    device_id: deviceId,
    refresh_token_hash: hashOpaqueToken(refreshToken),
    expires_at: now + DEVICE_REFRESH_TOKEN_TTL_SECONDS * 1000,
    created_at: now,
  });

  return refreshToken;
}

/**
 * Builds the DeviceSettings embedded in POST /d/device, GET /d/device, and POST /d/batch
 * responses — the one canonical place a device's wrapping keys and its announcement
 * are assembled, along with the address and token clients before 0.1.11 still read (API-002).
 */
async function buildDeviceSettings(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  device: {
    id: string;
    owner: string;
    name: string;
    platform: string;
    dns_filter_disabled: number;
  },
  version: string | null,
) {
  const { recipients, ownerFlagOverrides, ownerDnsFilterDomain } =
    await listBatchAccessRecipientsForOwner(c.env.DB, device.owner);
  const [featureFlags, announcement] = await Promise.all([
    // API-061: a device gets its owner's flags, so all their devices agree.
    enabledFeatureFlags(c.env.DB, device.owner, ownerFlagOverrides),
    // API-068: the device's version comes from the request, not the database.
    announcementForDevice(c.env.DB, { platform: device.platform, version }),
  ]);

  return {
    id: device.id,
    name: device.name,
    platform: device.platform,
    // CORE-029: the owner's domain, unless they turned the check off for this device.
    dns_filter_domain: device.dns_filter_disabled ? null : ownerDnsFilterDomain,
    wrapping_keys: recipients.map((recipient) => ({
      user_id: recipient.id,
      pub_key: encodeBase64(recipient.pub_key!),
      ...(recipient.xwing_pub_key ? { xwing_pub_key: encodeBase64(recipient.xwing_pub_key) } : {}),
    })),
    // API-076: this API's own address, where POST /hash accepts what those clients send.
    hash_base_url: getRequestApiBaseUrl(c.req.url, c.env.API_BASE_PATH),
    hash_token: HASH_TOKEN_PLACEHOLDER,
    feature_flags: featureFlags,
    announcement,
  };
}

/**
 * POST /d/device - Register a device using the owner's email + password_auth
 * (the same credential material POST /login accepts). No web session required —
 * this is the device's first call, made before it has any session of its own.
 */
deviceOnly.post('/device', validateZ('json', registerDeviceSchema), async (c) => {
  const { email, password_auth, name, platform, app_transaction_id, device_id } =
    c.req.valid('json');
  const result = await verifyUserCredentials(c.env.DB, email, password_auth);

  if (result.status === 'invalid') {
    return apiError(c, {
      code: 'invalid_credentials',
      error: 'Wrong email or password.',
      status: 401,
    });
  }

  if (result.status === 'unverified') {
    return unverifiedLoginResponse(c, result.user);
  }

  const owner = result.user.id;

  await fillNewsletterLocation(c.env, result.user.email, requestLocation(c.req.raw));

  const version = clientVersion(c);

  // API-035: an install that remembers its device asks to be that device again.
  const restorable =
    typeof device_id === 'string' && UUID_PATTERN.test(device_id)
      ? await findOwnedDeviceForRestore(c.env.DB, device_id.toLowerCase(), owner)
      : null;
  if (restorable) {
    await restoreDevice(c.env.DB, restorable.id, {
      name,
      platform,
      app_version: version,
      app_transaction_id,
    });
    const refreshToken = await createDeviceSession(c, restorable.id);
    const settings = await buildDeviceSettings(
      c,
      {
        id: restorable.id,
        owner,
        name,
        platform,
        dns_filter_disabled: restorable.dns_filter_disabled,
      },
      version,
    );
    try {
      await notifyAboutDeviceSignedBackIn(
        c,
        { id: restorable.id, owner, name, platform },
        {
          awaySince: restorable.deleted_at ?? restorable.last_batch_at,
          signedOut: restorable.deleted_at != null,
        },
      );
    } catch {
      // Best-effort: the device is already restored.
    }
    return c.json({ token: refreshToken, settings }, 200);
  }

  const id = uuidv4();
  await createDevice(c.env.DB, {
    id,
    owner,
    name,
    platform,
    app_version: version,
    app_transaction_id,
  });
  const refreshToken = await createDeviceSession(c, id);

  const settings = await buildDeviceSettings(
    c,
    { id, owner, name, platform, dns_filter_disabled: 0 },
    version,
  );
  return c.json({ token: refreshToken, settings }, 200);
});

/**
 * GET /d/device - Refresh settings for the authenticated device.
 */
deviceOnly.get('/device', authenticateDeviceSession(), rateLimitByDevice(), async (c) => {
  const device = await findDeviceById(c.env.DB, c.get('sub'));

  if (!device) {
    return deviceNotFound(c);
  }

  // API-036: a client fetches its settings when it starts, so an update
  // usually shows up here.
  const version = clientVersion(c);
  await recordClientVersion(c, device, version);

  const settings = await buildDeviceSettings(c, device, version);
  return c.json(settings);
});

/**
 * POST /d/logout - Revoke the authenticated device's session and soft-delete it.
 *
 * Batches/screenshots and the device row itself are untouched (that's the manual
 * hard-delete flow).
 *
 * A logout takes the device out of monitoring, so the owner and their accepted
 * watchers are emailed about it (API-037). The emails are best-effort: the logout
 * itself is already committed.
 */
deviceOnly.post('/logout', authenticateDeviceSession(), async (c) => {
  await logOutDevice(c.env, c.get('sub'));
  return c.body(null, 204);
});

/**
 * API-037's logout, also run for every device a RESCIND_CONSENT notification
 * names (API-072).
 */
export async function logOutDevice(env: Env, deviceId: string) {
  const now = Date.now();

  const device = await findDeviceById(env.DB, deviceId);

  await deleteDeviceSessionsByDeviceId(env.DB, deviceId);
  await markDeviceDeleted(env.DB, deviceId, now);

  if (device) {
    try {
      await notifyAboutDeviceLogout(env, device);
    } catch {
      // Best-effort — the logout itself already committed successfully.
    }
  }
}

/**
 * API-035: tells the owner and the owner's accepted watchers a device signed back in,
 * and how long it was away.
 */
async function notifyAboutDeviceSignedBackIn(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  device: { id: string; owner: string; name: string; platform: string },
  away: { awaySince: number | null; signedOut: boolean },
) {
  const owner = await findUserById(c.env.DB, device.owner);
  const base = {
    appName: c.env.APP_NAME,
    appUrl: c.env.APP_URL,
    deviceName: device.name,
    devicePlatform: device.platform,
    awaySince: away.awaySince,
    signedOut: away.signedOut,
  };

  if (owner) {
    const email = renderDeviceSignedBackInTemplate({ ...base, recipientName: owner.name });
    await sendEmail({
      env: c.env,
      db: c.env.DB,
      kind: 'device_signed_back_in',
      recipient: owner.email,
      allowUnverified: true,
      subject: email.subject,
      text: email.text,
      html: email.html,
      related_user_id: owner.id,
      metadata: { deviceId: device.id, deviceName: device.name },
    });
  }

  const targets = await listAcceptedNotificationTargetsForUser(c.env.DB, device.owner);
  for (const target of targets) {
    if (target.settings.email_frequency === 'none') {
      continue;
    }

    const email = renderDeviceSignedBackInTemplate({
      ...base,
      recipientName: target.watcher_name,
      ownerName: owner?.name,
      ownerEmail: owner?.email,
      forPartner: true,
    });
    await sendEmail({
      env: c.env,
      db: c.env.DB,
      kind: 'device_signed_back_in',
      recipient: target.watcher_email,
      allowUnverified: true,
      subject: email.subject,
      text: email.text,
      html: email.html,
      related_user_id: device.owner,
      related_partnership_id: target.partnership_id,
      metadata: { deviceId: device.id, deviceName: device.name, forPartner: true },
    });
  }
}

async function notifyAboutDeviceLogout(
  env: Env,
  device: { id: string; owner: string; name: string; platform: string },
) {
  const owner = await findUserById(env.DB, device.owner);

  if (owner) {
    const email = renderDeviceLoggedOutTemplate({
      appName: env.APP_NAME,
      appUrl: env.APP_URL,
      recipientName: owner.name,
      deviceName: device.name,
      devicePlatform: device.platform,
    });
    await sendEmail({
      env,
      db: env.DB,
      kind: 'device_logout',
      recipient: owner.email,
      allowUnverified: true,
      subject: email.subject,
      text: email.text,
      html: email.html,
      related_user_id: owner.id,
      metadata: { deviceId: device.id, deviceName: device.name },
    });
  }

  const targets = await listAcceptedNotificationTargetsForUser(env.DB, device.owner);
  for (const target of targets) {
    if (target.settings.email_frequency === 'none') {
      continue;
    }

    const email = renderDeviceLoggedOutTemplate({
      appName: env.APP_NAME,
      appUrl: env.APP_URL,
      recipientName: target.watcher_name,
      deviceName: device.name,
      devicePlatform: device.platform,
      ownerName: owner?.name,
      ownerEmail: owner?.email,
      forPartner: true,
    });
    await sendEmail({
      env,
      db: env.DB,
      kind: 'device_logout',
      recipient: target.watcher_email,
      allowUnverified: true,
      subject: email.subject,
      text: email.text,
      html: email.html,
      related_user_id: device.owner,
      related_partnership_id: target.partnership_id,
      metadata: { deviceId: device.id, deviceName: device.name, forPartner: true },
    });
  }
}

/**
 * POST /d/batch - Upload an encrypted batch blob for the authenticated device.
 *
 * `metadata.notifications` (if any) trigger the same best-effort partner alert
 * email that POST /d/notify used to send standalone, after the batch is durably
 * persisted.
 */
deviceOnly.post(
  '/batch',
  authenticateDeviceSession(),
  rateLimitByDevice(),
  validateZ('form', uploadBatchSchema),
  async (c) => {
    const device = await findDeviceById(c.env.DB, c.get('sub'));

    if (!device) {
      return deviceNotFound(c);
    }

    const { metadata, file } = c.req.valid('form');
    const { start_time, end_time, access_keys, event_counts, notifications } = metadata;

    const createdAt = Date.now();
    // API-038: the times come from the device clock, and a batch is uploaded after the
    // period it covers, so an end_time past now means the clock runs ahead. Clamping it
    // keeps end_time <= created_at, which listDigestActivity relies on.
    const endTime = Math.min(end_time, createdAt);
    const startTime = Math.min(start_time, endTime);
    if (endTime !== end_time) {
      console.warn(
        `[batch] device ${device.id} sent end_time ${end_time - createdAt} ms in the future; clamped`,
      );
    }
    if (start_time > end_time) {
      console.warn(
        `[batch] device ${device.id} sent start_time ${start_time - end_time} ms after end_time; clamped`,
      );
    }

    const batchId = uuidv4();
    const stored = { id: batchId, user_id: device.owner, version: CURRENT_API_VERSION };
    const { key, url } = batchObject(c.env, stored);

    await putObject(c.env, key, await file.arrayBuffer(), 'application/octet-stream');
    const inserted = await createBatch(c.env.DB, {
      ...stored,
      device_id: device.id,
      start_time: startTime,
      end_time: endTime,
      access_keys: encodeAccessKeys(access_keys),
      high_risk_count: event_counts.high,
      medium_risk_count: event_counts.medium,
      created_at: createdAt,
    });
    if (inserted.meta.changes === 0) {
      // The device was deleted while this upload was in flight.
      await deleteObject(c.env, key);
      return deviceNotFound(c);
    }

    for (const notification of notifications) {
      try {
        const providedTitle = notification.title?.trim();
        const providedDetails = notification.details?.trim();
        await notifyPartnersAboutRiskLog(c.env.DB, c.env, {
          logId: uuidv4(),
          appUrl: c.env.APP_URL,
          userId: device.owner,
          deviceName: device.name,
          severity: riskToSeverity(notification.risk) ?? 'info',
          risk: notification.risk,
          title:
            providedTitle && providedTitle.length > 0
              ? providedTitle
              : `Device reported ${notification.type.replaceAll('_', ' ')}.`,
          details: providedDetails && providedDetails.length > 0 ? providedDetails : null,
          happenedAt: notification.ts,
        });
      } catch {
        // Best-effort — the batch itself already committed successfully.
      }
    }

    // API-036: a client that started offline reports an update here.
    const version = clientVersion(c);
    await recordClientVersion(c, device, version);

    const settings = await buildDeviceSettings(c, device, version);

    return c.json({ id: batchId, start_time: startTime, end_time: endTime, url, settings }, 200);
  },
);

export default deviceOnly;
