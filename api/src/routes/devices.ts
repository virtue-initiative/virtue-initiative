import { Hono } from 'hono';
import { authenticateWebSession } from '../middleware/auth';
import { validateZ } from '../middleware/validation';
import {
  deleteDeviceById,
  findOwnedDevice,
  findUserById,
  listAcceptedNotificationTargetsForUser,
  listDevicesForOwners,
  listVisibleOwnerIds,
  updateDevice,
} from '../lib/db';
import { batchObject } from '../lib/batch-url';
import { notifyWatchersAboutDnsFilterCheck } from '../lib/dns-filter-alerts';
import { sendEmail } from '../lib/email';
import { renderDeviceDeletedTemplate } from '../lib/email/templates';
import { deleteObject } from '../lib/r2';
import { Env, Variables } from '../types/bindings';
import { updateDeviceSchema } from '../../../shared-web/types';
import { notFound } from '../lib/errors';

const devices = new Hono<{ Bindings: Env; Variables: Variables }>();
const ONLINE_WINDOW_MS = 2 * 60 * 60 * 1000;

devices.get('/', authenticateWebSession(), async (c) => {
  const ownerIds = await listVisibleOwnerIds(c.env.DB, c.get('sub'));
  const rows = await listDevicesForOwners(c.env.DB, ownerIds);

  return c.json(
    rows.map((device) => ({
      id: device.id,
      owner: device.owner,
      name: device.name,
      platform: device.platform,
      dns_filter_disabled: device.dns_filter_disabled === 1,
      last_batch_at: device.last_batch_at,
      // API-029: a device uploads a batch about every hour while it is monitoring.
      status: device.deleted_at
        ? 'logged_out'
        : device.last_batch_at && Date.now() - device.last_batch_at < ONLINE_WINDOW_MS
          ? 'online'
          : 'offline',
    })),
  );
});

devices.patch(
  '/:id',
  authenticateWebSession(),
  validateZ('json', updateDeviceSchema),
  async (c) => {
    const deviceId = c.req.param('id');
    const device = await findOwnedDevice(c.env.DB, deviceId, c.get('sub'));

    if (!device) {
      return notFound(c);
    }

    const { name, dns_filter_disabled } = c.req.valid('json');
    await updateDevice(c.env.DB, deviceId, { name, dns_filter_disabled });

    // API-030: turning the check off for a device alerts partners at once, but only
    // while there is an account domain, since otherwise nothing was being checked.
    if (dns_filter_disabled === true && device.dns_filter_disabled !== 1) {
      const owner = await findUserById(c.env.DB, c.get('sub'));
      if (owner?.dns_filter_domain) {
        await notifyWatchersAboutDnsFilterCheck(c.env.DB, c.env, owner.id, {
          kind: 'device_off',
          domain: owner.dns_filter_domain,
          deviceName: name ?? device.name,
        });
      }
    }

    return c.body(null, 204);
  },
);

devices.delete('/:id', authenticateWebSession(), async (c) => {
  const deviceId = c.req.param('id');
  const device = await findOwnedDevice(c.env.DB, deviceId, c.get('sub'));

  if (!device) {
    return notFound(c);
  }

  const owner = await findUserById(c.env.DB, c.get('sub'));
  const batches = await deleteDeviceById(c.env.DB, deviceId, device.owner);

  await Promise.all(batches.map((batch) => deleteObject(c.env, batchObject(c.env, batch).key)));

  if (owner) {
    const email = renderDeviceDeletedTemplate({
      appName: c.env.APP_NAME,
      appUrl: c.env.APP_URL,
      recipientName: owner.name,
      deviceName: device.name,
      devicePlatform: device.platform,
    });
    await sendEmail({
      env: c.env,
      db: c.env.DB,
      kind: 'device_deleted',
      recipient: owner.email,
      allowUnverified: true,
      subject: email.subject,
      text: email.text,
      html: email.html,
      related_user_id: owner.id,
      metadata: { deviceId: device.id, deviceName: device.name },
    });
  }

  const targets = await listAcceptedNotificationTargetsForUser(c.env.DB, c.get('sub'));
  for (const target of targets) {
    if (target.settings.email_frequency === 'none') {
      continue;
    }

    const email = renderDeviceDeletedTemplate({
      appName: c.env.APP_NAME,
      appUrl: c.env.APP_URL,
      recipientName: target.watcher_name,
      deviceName: device.name,
      devicePlatform: device.platform,
      ownerName: owner?.name,
      ownerEmail: owner?.email,
      forPartner: true,
    });
    await sendEmail({
      env: c.env,
      db: c.env.DB,
      kind: 'device_deleted',
      recipient: target.watcher_email,
      allowUnverified: true,
      subject: email.subject,
      text: email.text,
      html: email.html,
      related_user_id: c.get('sub'),
      related_partnership_id: target.partnership_id,
      metadata: { deviceId: device.id, deviceName: device.name, forPartner: true },
    });
  }

  return c.body(null, 204);
});

export default devices;
