import { sendDeviceEmails } from '../lib/device-emails';
import { Hono } from 'hono';
import { authenticateWebSession } from '../middleware/auth';
import { rateLimitBySubject } from '../middleware/rate-limit';
import { validateZ } from '../middleware/validation';
import {
  approveDeviceLink,
  deleteDeviceById,
  findDeviceLinkForUser,
  findOwnedDevice,
  findUserById,
  listDevicesForOwners,
  listVisibleOwnerIds,
  updateDevice,
} from '../lib/db';
import { batchObject } from '../lib/batch-url';
import { notifyWatchersAboutDnsFilterCheck } from '../lib/dns-filter-alerts';
import { renderDeviceDeletedTemplate } from '../lib/email/templates';
import { deleteObject } from '../lib/r2';
import { Env, Variables } from '../types/bindings';
import { updateDeviceSchema, type DeviceLink } from '../../../shared-web/types';
import { apiError, type ErrorContext, notFound } from '../lib/errors';
import { normalizeUserCode } from '../lib/device-links';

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

function linkNotFound(c: ErrorContext) {
  return apiError(c, {
    code: 'link_not_found',
    error: 'This code is wrong or has expired. Start again on your device to get a new one.',
    status: 404,
  });
}

devices.get('/link/:user_code', authenticateWebSession(), rateLimitBySubject(), async (c) => {
  const code = normalizeUserCode(c.req.param('user_code'));
  const link = await findDeviceLinkForUser(c.env.DB, code, c.get('sub'), Date.now());
  if (!link) {
    return linkNotFound(c);
  }
  return c.json<DeviceLink>({
    name: link.device_name,
    platform: link.platform,
    approved: link.approved === 1,
  });
});

devices.post(
  '/link/:user_code/approve',
  authenticateWebSession(),
  rateLimitBySubject(),
  async (c) => {
    const code = normalizeUserCode(c.req.param('user_code'));
    if (!(await approveDeviceLink(c.env.DB, code, c.get('sub'), Date.now()))) {
      return linkNotFound(c);
    }
    return c.body(null, 204);
  },
);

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

  await sendDeviceEmails(c.env, device, owner, 'device_deleted', (recipient) =>
    renderDeviceDeletedTemplate({
      appName: c.env.APP_NAME,
      appUrl: c.env.APP_URL,
      deviceName: device.name,
      devicePlatform: device.platform,
      ...recipient,
    }),
  );

  return c.body(null, 204);
});

export default devices;
