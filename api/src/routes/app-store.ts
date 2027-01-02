import { Hono } from 'hono';
import { z } from 'zod';
import { IOS_BUNDLE_ID, notificationBodySchema, verifyAppStoreJws } from '../lib/app-store';
import { listLiveDeviceIdsByAppTransactionId } from '../lib/db';
import { Env, Variables } from '../types/bindings';
import { logOutDevice } from './device-only';
import { t } from '../generated/text';

const appStore = new Hono<{ Bindings: Env; Variables: Variables }>();

// API-072: Apple retries an unacknowledged notification for about a week.
const MAX_NOTIFICATION_AGE_MS = 10 * 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

// Only a server reached at one of these hosts is local, so only it may pin a test root.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * POST /app-store/notifications - App Store Server Notifications V2 (API-072).
 *
 * Only RESCIND_CONSENT is acted on: a parent or guardian withdrew consent for
 * a minor, so every device signed in from that download is logged out. Apple
 * retries anything but a 200, so every other notification is acknowledged.
 */
appStore.post('/app-store/notifications', async (c) => {
  const parsed = notificationBodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      {
        error: t('api.error.app_store_invalid_request_data'),
        details: z.treeifyError(parsed.error),
      },
      400,
    );
  }

  // A deployed Worker pins Apple's root even if the test override is set.
  const isLocal = LOCAL_HOSTS.has(new URL(c.req.url).hostname);
  const rootSha256 = (isLocal && c.env.APP_STORE_ROOT_SHA256) || undefined;
  const payload = await verifyAppStoreJws(parsed.data.signedPayload, rootSha256);
  if (!payload) {
    return c.json({ error: t('api.error.app_store_signature_invalid') }, 403);
  }

  if (payload.notificationType !== 'RESCIND_CONSENT') {
    return c.json({ ok: true });
  }

  // A stale or replayed notification is ignored, as is one from the other
  // App Store environment or for another app.
  const signedDate = payload.signedDate;
  const now = Date.now();
  if (
    typeof signedDate !== 'number' ||
    signedDate < now - MAX_NOTIFICATION_AGE_MS ||
    signedDate > now + MAX_CLOCK_SKEW_MS
  ) {
    return c.json({ ok: true });
  }

  const appData = payload.appData as
    { bundleId?: unknown; environment?: unknown; signedAppTransactionInfo?: unknown } | undefined;
  if (
    !c.env.APP_STORE_ENVIRONMENT ||
    appData?.environment !== c.env.APP_STORE_ENVIRONMENT ||
    appData.bundleId !== IOS_BUNDLE_ID
  ) {
    return c.json({ ok: true });
  }
  if (typeof appData.signedAppTransactionInfo !== 'string') {
    // Apple retries any other status for days, and a retry cannot add it.
    console.warn('RESCIND_CONSENT without signedAppTransactionInfo', payload.notificationUUID);
    return c.json({ ok: true });
  }

  const appTransaction = await verifyAppStoreJws(appData.signedAppTransactionInfo, rootSha256);
  if (!appTransaction) {
    return c.json({ error: t('api.error.app_store_signature_invalid') }, 403);
  }
  if (
    appTransaction.bundleId !== IOS_BUNDLE_ID ||
    typeof appTransaction.appTransactionId !== 'string'
  ) {
    return c.json({ ok: true });
  }

  // Devices registered after the notification was signed came after consent
  // was given again, so a replay can't reach them.
  const deviceIds = await listLiveDeviceIdsByAppTransactionId(
    c.env.DB,
    appTransaction.appTransactionId,
    signedDate,
  );
  for (const deviceId of deviceIds) {
    await logOutDevice(c.env, deviceId);
  }

  return c.json({ ok: true, devices: deviceIds.length });
});

export default appStore;
