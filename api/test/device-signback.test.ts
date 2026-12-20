import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fetchMock, SELF } from 'cloudflare:test';
import {
  BASE,
  passwordAuthFor,
  signupAndGetCookie,
  authHeaders,
  createDeviceForUser,
  batchMetadataForm,
  listEmailDeliveries,
  markUserEmailVerified,
  clearDB,
  invitePartner,
  acceptPartnerInvite,
  uploadBatch,
} from './helpers';
import { postAndSettle } from './auth-helpers';

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});

beforeEach(clearDB);

/**
 * POST /d/device with an optional `device_id`, as a client signing in again. Waits for the emails
 * the reply does not wait for.
 */
async function signIn(
  email: string,
  extra: Record<string, unknown> = {},
  fields: { name?: string; platform?: string } = {},
) {
  const res = await postAndSettle('/d/device', {
    email,
    password_auth: await passwordAuthFor('password123'),
    name: fields.name ?? 'Laptop',
    platform: fields.platform ?? 'linux',
    ...extra,
  });
  const body = (await res.json()) as { token: string; settings: { id: string } };
  return { status: res.status, token: body.token, id: body.settings?.id };
}

const logout = (token: string) =>
  SELF.fetch(`${BASE}/d/logout`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });

const deviceStatuses = async (cookie: string) =>
  (await (await SELF.fetch(`${BASE}/device`, { headers: authHeaders(cookie) })).json()) as Array<{
    id: string;
    name: string;
    status: string;
  }>;

const signedBackInEmails = async () =>
  (await listEmailDeliveries()).filter((d) => d.kind === 'device_signed_back_in');

describe('POST /d/device with device_id (API-035)', () => {
  it('restores the account own signed-out device instead of creating one', async () => {
    const { cookie } = await signupAndGetCookie('back@example.com');
    const device = await createDeviceForUser('back@example.com');
    expect((await logout(device.refresh_token)).status).toBe(204);

    const again = await signIn(
      'back@example.com',
      { device_id: device.id },
      { name: 'Renamed', platform: 'windows' },
    );
    expect(again.status).toBe(200);
    expect(again.id).toBe(device.id);

    const devices = await deviceStatuses(cookie);
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({ id: device.id, name: 'Renamed', status: 'offline' });

    const settings = await SELF.fetch(`${BASE}/d/device`, {
      headers: { Authorization: `Bearer ${again.token}` },
    });
    expect(settings.status).toBe(200);
  });

  it('takes over a device that is still signed in, and revokes its old sessions', async () => {
    await signupAndGetCookie('takeover@example.com');
    const device = await createDeviceForUser('takeover@example.com');

    const again = await signIn('takeover@example.com', { device_id: device.id });
    expect(again.id).toBe(device.id);

    const old = await SELF.fetch(`${BASE}/d/device`, {
      headers: { Authorization: `Bearer ${device.refresh_token}` },
    });
    expect(old.status).toBe(401);
    const current = await SELF.fetch(`${BASE}/d/device`, {
      headers: { Authorization: `Bearer ${again.token}` },
    });
    expect(current.status).toBe(200);
  });

  it('creates a new device for another account device id and leaves that device alone', async () => {
    const { cookie: otherCookie } = await signupAndGetCookie('other@example.com');
    await signupAndGetCookie('me@example.com');
    const theirs = await createDeviceForUser('other@example.com');
    expect((await logout(theirs.refresh_token)).status).toBe(204);

    const mine = await signIn('me@example.com', { device_id: theirs.id });
    expect(mine.status).toBe(200);
    expect(mine.id).not.toBe(theirs.id);

    const theirDevices = await deviceStatuses(otherCookie);
    expect(theirDevices).toMatchObject([{ id: theirs.id, status: 'logged_out' }]);
    expect(await signedBackInEmails()).toHaveLength(0);
  });

  it.each([
    ['an unknown id', '11111111-2222-4333-8444-555555555555'],
    ['a malformed id', 'not-a-uuid'],
    ['an id that is not a string', 42],
  ])('creates a new device for %s, never an error', async (_label, deviceId) => {
    await signupAndGetCookie('fresh@example.com');
    const result = await signIn('fresh@example.com', { device_id: deviceId });
    expect(result.status).toBe(200);
    expect(result.id).not.toBe(deviceId);
    expect(await signedBackInEmails()).toHaveLength(0);
  });

  it('keeps the device batches and DNS filter setting', async () => {
    const { cookie, userId } = await signupAndGetCookie('keeps@example.com');
    const device = await createDeviceForUser('keeps@example.com');
    const upload = await uploadBatch(
      device.refresh_token,
      batchMetadataForm({
        start_time: 1_000,
        end_time: 2_000,
        access_keys: { [userId]: btoa('owner-key') },
      }),
    );
    expect(upload.status).toBe(200);
    const patch = await SELF.fetch(`${BASE}/device/${device.id}`, {
      method: 'PATCH',
      headers: authHeaders(cookie),
      body: JSON.stringify({ dns_filter_disabled: true }),
    });
    expect(patch.status).toBe(204);
    await logout(device.refresh_token);

    await signIn('keeps@example.com', { device_id: device.id });

    const [listed] = (await (
      await SELF.fetch(`${BASE}/device`, { headers: authHeaders(cookie) })
    ).json()) as Array<{ last_batch_at: number; dns_filter_disabled: boolean }>;
    expect(listed).toMatchObject({ last_batch_at: 2_000, dns_filter_disabled: true });
  });

  it('sets the devices app_transaction_id to the one sent, or clears it', async () => {
    const { env } = await import('cloudflare:test');
    await signupAndGetCookie('txn@example.com');
    const first = await signIn('txn@example.com', { app_transaction_id: 'txn-1' });
    const stored = async () =>
      (await env.DB.prepare('SELECT app_transaction_id AS t FROM devices').first<{
        t: string | null;
      }>())!.t;
    expect(await stored()).toBe('txn-1');

    await signIn('txn@example.com', { device_id: first.id, app_transaction_id: 'txn-2' });
    expect(await stored()).toBe('txn-2');

    await signIn('txn@example.com', { device_id: first.id });
    expect(await stored()).toBeNull();
  });
});

describe('device signed back in email (API-035)', () => {
  async function ownerWithPartner(email: string, partnerEmail: string) {
    const { cookie } = await signupAndGetCookie(email);
    const partner = await signupAndGetCookie(partnerEmail);
    await markUserEmailVerified(partner.userId);
    const invite = await invitePartner(cookie, partnerEmail);
    expect((await acceptPartnerInvite(partner.cookie, invite.token)).status).toBe(200);
    return { cookie, partnerCookie: partner.cookie };
  }

  it('tells the owner and partners when a signed-out device returns, and when it signed out', async () => {
    await ownerWithPartner('mail-owner@example.com', 'mail-partner@example.com');
    const device = await createDeviceForUser('mail-owner@example.com', 'password123', 'Den PC');
    await logout(device.refresh_token);

    await signIn('mail-owner@example.com', { device_id: device.id }, { name: 'Den PC' });

    const emails = await signedBackInEmails();
    expect(emails.map((e) => e.recipient_email).sort()).toEqual([
      'mail-owner@example.com',
      'mail-partner@example.com',
    ]);
    const ownerMail = emails.find((e) => e.recipient_email === 'mail-owner@example.com')!;
    expect(ownerMail.text).toContain('Your device "Den PC" (linux) signed back in');
    expect(ownerMail.text).toContain('It signed out on');
    const partnerMail = emails.find((e) => e.recipient_email === 'mail-partner@example.com')!;
    expect(partnerMail.text).toContain('signed the device "Den PC" (linux) back in');
    expect(partnerMail.text).toContain('It signed out on');
  });

  it('does not hold up the reply when the mail service is slow (API-035)', async () => {
    await signupAndGetCookie('mail-late@example.com');
    const device = await createDeviceForUser('mail-late@example.com');
    fetchMock
      .get('https://email.us-east-1.amazonaws.com')
      .intercept({ path: '/v2/email/outbound-emails', method: 'POST' })
      .reply(200, JSON.stringify({ MessageId: 'slow' }), {
        headers: { 'Content-Type': 'application/json' },
      })
      .delay(1000);
    let repliedAt = 0;
    const res = await postAndSettle(
      '/d/device',
      {
        email: 'mail-late@example.com',
        password_auth: await passwordAuthFor('password123'),
        name: 'Laptop',
        platform: 'linux',
        device_id: device.id,
      },
      {
        bindings: { EMAIL_DELIVERY_MODE: 'ses' },
        atReply: async () => {
          repliedAt = Date.now();
        },
      },
    );
    expect(res.status).toBe(200);
    expect(Date.now() - repliedAt).toBeGreaterThan(500);
    fetchMock.assertNoPendingInterceptors();
  });

  it('says when the device last uploaded if it was never signed out', async () => {
    const { userId } = await signupAndGetCookie('mail-active@example.com');
    const device = await createDeviceForUser('mail-active@example.com');
    await uploadBatch(
      device.refresh_token,
      batchMetadataForm({
        start_time: 1_000,
        end_time: 2_000,
        access_keys: { [userId]: btoa('owner-key') },
      }),
    );

    await signIn('mail-active@example.com', { device_id: device.id });

    const [mail] = await signedBackInEmails();
    expect(mail.text).toContain('Its last report to');
    expect(mail.text).not.toContain('It signed out on');
  });

  it('skips partners whose email_frequency is none', async () => {
    const { partnerCookie } = await ownerWithPartner(
      'quiet-owner@example.com',
      'quiet-partner@example.com',
    );
    const patch = await SELF.fetch(`${BASE}/user`, {
      method: 'PATCH',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ settings: { email_frequency: 'none' } }),
    });
    expect(patch.status).toBe(200);
    const device = await createDeviceForUser('quiet-owner@example.com');
    await logout(device.refresh_token);

    const result = await signIn('quiet-owner@example.com', { device_id: device.id });
    expect(result.status).toBe(200);
    const recipients = (await signedBackInEmails()).map((e) => e.recipient_email);
    expect(recipients).toEqual(['quiet-owner@example.com']);
  });
});
