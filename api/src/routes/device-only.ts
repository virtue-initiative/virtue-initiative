import { Context, Hono } from 'hono';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { authenticateDeviceSession } from '../middleware/auth';
import { CURRENT_API_VERSION } from '../lib/api-version';
import { rateLimitBySubject, rateLimitByIp } from '../middleware/rate-limit';
import { validateZ } from '../middleware/validation';
import {
  claimDeviceLink,
  createBatch,
  createDevice,
  createDeviceLink,
  createSessionRecord,
  deleteDeviceSessionsByDeviceId,
  findDeviceById,
  findDeviceLinkByCode,
  findOwnedDeviceForRestore,
  restoreDevice,
  findUserById,
  listBatchAccessRecipientsForOwner,
  markDeviceDeleted,
  setDeviceAppVersion,
} from '../lib/db';
import { encodeAccessKeys } from '../lib/access-keys';
import { batchObject } from '../lib/batch-url';
import {
  renderDeviceLoggedOutTemplate,
  renderDeviceSignedBackInTemplate,
} from '../lib/email/templates';
import { encodeBase64 } from '../lib/encoding';
import { announcementForDevice, validVersion } from '../lib/announcements';
import { enabledFeatureFlags } from '../lib/feature-flags';
import { jsonField } from '../lib/form-validation';
import { sendDeviceEmails } from '../lib/device-emails';
import { getRequestApiBaseUrl } from '../lib/base-path';
import { deleteObject, putObject } from '../lib/r2';
import { notifyPartnersAboutRiskLog, riskToSeverity } from '../lib/tamper';
import { generateOpaqueToken, hashOpaqueToken } from '../lib/tokens';
import { Env, Variables } from '../types/bindings';
import { verifyUserCredentials } from '../lib/credentials';
import { fillNewsletterLocation, requestLocation } from '../lib/newsletter';
import {
  DEVICE_LINK_POLL_SECONDS,
  DEVICE_LINK_TTL_MS,
  deviceLinkUrls,
  formatUserCode,
  generateUserCode,
} from '../lib/device-links';
import { apiError, deviceNotFound, type ErrorContext } from '../lib/errors';

const deviceOnly = new Hono<{ Bindings: Env; Variables: Variables }>();

// API-002: clients before 0.1.11 need a non-empty hash_token, and ignore what it says.
const HASH_TOKEN_PLACEHOLDER = 'unused';
const DEVICE_REFRESH_TOKEN_TTL_SECONDS = 1000 * 365 * 24 * 60 * 60;

const createLinkSchema = z.object({
  name: z.string().min(1).max(100),
  platform: z.string().min(1).max(32),
});

const registrationSchema = z.object({
  // API-035: only an App Store client sends this.
  app_transaction_id: z.string().min(1).max(64).optional(),
  // API-035: any other value is ignored rather than rejected.
  device_id: z.unknown().optional(),
});

const registerDeviceSchema = z.union([
  // API-079: the link has the name and platform, so any sent here are dropped.
  registrationSchema.extend({ device_code: z.string().min(1) }),
  // API-035: how clients before 0.1.12 sign in.
  registrationSchema.extend({
    email: z.email(),
    password_auth: z.base64(),
    name: z.string().min(1),
    platform: z.string().min(1),
  }),
]);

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
  const { recipients, ownerFlagOverrides, ownerDnsFilterDomain, ownerEmailVerified } =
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
    owner_email_verified: ownerEmailVerified,
    feature_flags: featureFlags,
    announcement,
  };
}

/** API-080: starts a sign-in that the user finishes in a browser. */
deviceOnly.post('/link', rateLimitByIp(), validateZ('json', createLinkSchema), async (c) => {
  const { name, platform } = c.req.valid('json');
  const deviceCode = generateOpaqueToken('device_link');
  const userCode = generateUserCode();
  const now = Date.now();
  const expiresAt = now + DEVICE_LINK_TTL_MS;

  await createDeviceLink(c.env.DB, {
    id: uuidv4(),
    device_code_hash: hashOpaqueToken(deviceCode),
    user_code: userCode,
    device_name: name,
    platform,
    expires_at: expiresAt,
    created_at: now,
  });

  return c.json({
    device_code: deviceCode,
    user_code: formatUserCode(userCode),
    ...deviceLinkUrls(c.env.APP_URL, userCode),
    expires_at: expiresAt,
    poll_interval_seconds: DEVICE_LINK_POLL_SECONDS,
  });
});

function linkExpired(c: ErrorContext) {
  return apiError(c, {
    code: 'link_expired',
    error: 'The sign-in code expired. Start again.',
    status: 400,
  });
}

interface Registration {
  account: { id: string; email: string };
  name: string;
  platform: string;
  /** The link it signs in with, if it isn't an older client's email and password. */
  linkId?: string;
}

/** Who a registration signs in as what (API-035), or the error to answer with. */
async function registrationFor(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  body: z.infer<typeof registerDeviceSchema>,
): Promise<Registration | Response> {
  if (!('device_code' in body)) {
    const result = await verifyUserCredentials(c.env.DB, body.email, body.password_auth);
    return result.status === 'ok'
      ? { account: result.user, name: body.name, platform: body.platform }
      : apiError(c, {
          code: 'invalid_credentials',
          error: 'Wrong email or password.',
          status: 401,
        });
  }

  const link = await findDeviceLinkByCode(c.env.DB, hashOpaqueToken(body.device_code), Date.now());
  if (link && !link.approved_by) {
    return apiError(c, {
      code: 'link_pending',
      error: 'Finish signing in in your browser.',
      status: 409,
    });
  }
  const account = link?.approved_by && (await findUserById(c.env.DB, link.approved_by));
  return link && account
    ? { account, name: link.device_name, platform: link.platform, linkId: link.id }
    : linkExpired(c);
}

/**
 * POST /d/device - Register a device for the account that approved its link, or for an email and
 * password from an older client. No web session required: this is made before the device has any
 * session of its own.
 */
deviceOnly.post('/device', validateZ('json', registerDeviceSchema), async (c) => {
  const requestedAt = Date.now();
  const body = c.req.valid('json');
  const registration = await registrationFor(c, body);
  if (registration instanceof Response) {
    return registration;
  }

  const { account, name, platform, linkId } = registration;
  const { id: owner, email } = account;
  const { app_transaction_id, device_id } = body;

  await fillNewsletterLocation(c.env, email, requestLocation(c.req.raw));

  // API-035: an install that remembers its device asks to be that device again.
  let restorable =
    typeof device_id === 'string' && UUID_PATTERN.test(device_id)
      ? await findOwnedDeviceForRestore(c.env.DB, device_id.toLowerCase(), owner)
      : null;
  let id = restorable?.id ?? uuidv4();

  // API-035: a link whose reply was lost asks again, and gets the device it already registered.
  let repeated = false;
  if (linkId) {
    const claim = await claimDeviceLink(c.env.DB, linkId, id);
    if (!claim) {
      return linkExpired(c);
    }
    repeated = !claim.first;
    if (claim.deviceId !== id) {
      id = claim.deviceId;
      restorable = await findOwnedDeviceForRestore(c.env.DB, id, owner);
    }
  }

  const version = clientVersion(c);
  const fields = { name, platform, app_version: version, app_transaction_id };
  if (restorable) {
    const undeleted = await restoreDevice(c.env.DB, id, fields, requestedAt);
    // API-035: of the requests made with one link, the one that brought the device back says so.
    const { deleted_at, last_batch_at } = restorable;
    if (deleted_at != null ? undeleted : !repeated) {
      // The reply doesn't wait for it, and it starts here so that a failure below can't lose it.
      c.executionCtx.waitUntil(
        notifyAboutDeviceSignedBackIn(
          c.env,
          { id, owner, name, platform },
          { awaySince: deleted_at ?? last_batch_at, signedOut: deleted_at != null },
        ).catch((err) => console.error(`[device] failed to email about device ${id}`, err)),
      );
    }
  } else {
    await createDevice(c.env.DB, { id, owner, ...fields });
  }
  const refreshToken = await createDeviceSession(c, id);
  const settings = await buildDeviceSettings(
    c,
    { id, owner, name, platform, dns_filter_disabled: restorable?.dns_filter_disabled ?? 0 },
    version,
  );
  return c.json({ token: refreshToken, email, settings }, 200);
});

/**
 * GET /d/device - Refresh settings for the authenticated device.
 */
deviceOnly.get('/device', authenticateDeviceSession(), rateLimitBySubject(), async (c) => {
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
  env: Env,
  device: { id: string; owner: string; name: string; platform: string },
  away: { awaySince: number | null; signedOut: boolean },
) {
  const owner = await findUserById(env.DB, device.owner);
  await sendDeviceEmails(env, device, owner, 'device_signed_back_in', (recipient) =>
    renderDeviceSignedBackInTemplate({
      appName: env.APP_NAME,
      appUrl: env.APP_URL,
      deviceName: device.name,
      devicePlatform: device.platform,
      awaySince: away.awaySince,
      signedOut: away.signedOut,
      ...recipient,
    }),
  );
}

async function notifyAboutDeviceLogout(
  env: Env,
  device: { id: string; owner: string; name: string; platform: string },
) {
  const owner = await findUserById(env.DB, device.owner);
  await sendDeviceEmails(env, device, owner, 'device_logout', (recipient) =>
    renderDeviceLoggedOutTemplate({
      appName: env.APP_NAME,
      appUrl: env.APP_URL,
      deviceName: device.name,
      devicePlatform: device.platform,
      ...recipient,
    }),
  );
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
  rateLimitBySubject(),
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
