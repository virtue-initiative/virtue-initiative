import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env, fetchMock, SELF } from 'cloudflare:test';
import {
  BASE,
  uuidToBytes,
  signupAndGetCookie,
  authHeaders,
  createDeviceForUser,
  batchMetadataForm,
  listEmailDeliveries,
  markUserEmailVerified,
  clearDB,
  uploadBatch,
} from './helpers';

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});

beforeEach(clearDB);

/** Sets the account-wide DNS check domain through PATCH /user (API-020). */
async function setAccountDomain(cookie: string, domain: string | null) {
  const res = await SELF.fetch(`${BASE}/user`, {
    method: 'PATCH',
    headers: authHeaders(cookie),
    body: JSON.stringify({ dns_filter_domain: domain }),
  });
  expect(res.status).toBe(200);
}

/** The dns_filter_domain a device gets from GET /d/device (API-036). */
async function settingsDomain(refreshToken: string) {
  const res = await SELF.fetch(`${BASE}/d/device`, {
    headers: { Authorization: `Bearer ${refreshToken}` },
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { dns_filter_domain: string | null }).dns_filter_domain;
}

describe('Main device routes', () => {
  it('lists devices owned by the authenticated user (API-029)', async () => {
    const { cookie } = await signupAndGetCookie('alice@example.com');
    await createDeviceForUser('alice@example.com', 'password123', 'Work Laptop', 'linux');

    const res = await SELF.fetch(`${BASE}/device`, {
      headers: authHeaders(cookie),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ name: string; platform: string }>;
    expect(body).toHaveLength(1);
    expect(body[0]).toMatchObject({ name: 'Work Laptop', platform: 'linux' });
  });

  it('reports last_batch_at as null until the device uploads a batch, then as its end_time (API-029)', async () => {
    const { cookie, userId } = await signupAndGetCookie('carol@example.com');
    const device = await createDeviceForUser(
      'carol@example.com',
      'password123',
      'Phone',
      'android',
    );
    const lastBatchAt = async () =>
      (
        (await (
          await SELF.fetch(`${BASE}/device`, { headers: authHeaders(cookie) })
        ).json()) as Array<{
          id: string;
          last_batch_at: number | null;
        }>
      ).find((item) => item.id === device.id)?.last_batch_at;
    expect(await lastBatchAt()).toBeNull();

    const upload = (start_time: number, end_time: number) =>
      uploadBatch(
        device.refresh_token,
        batchMetadataForm({ start_time, end_time, access_keys: { [userId]: btoa('owner-key') } }),
      );
    expect((await upload(1_000, 2_000)).status).toBe(200);
    expect(await lastBatchAt()).toBe(2_000);

    expect((await upload(3_000, 4_000)).status).toBe(200);
    expect(await lastBatchAt()).toBe(4_000);
  });

  it('derives status from the newest batch (API-029)', async () => {
    const { cookie, userId } = await signupAndGetCookie('dave@example.com');
    const recent = await createDeviceForUser('dave@example.com', 'password123', 'Laptop', 'linux');
    const stale = await createDeviceForUser('dave@example.com', 'password123', 'Phone', 'android');
    const silent = await createDeviceForUser('dave@example.com', 'password123', 'Tablet', 'ios');
    const uploadEndingAt = async (device: { refresh_token: string }, end_time: number) =>
      expect(
        (
          await uploadBatch(
            device.refresh_token,
            batchMetadataForm({
              start_time: end_time - 3_600_000,
              end_time,
              access_keys: { [userId]: btoa('owner-key') },
            }),
          )
        ).status,
      ).toBe(200);
    await uploadEndingAt(recent, Date.now() - 600_000);
    await uploadEndingAt(stale, Date.now() - 3 * 60 * 60 * 1000);

    const res = await SELF.fetch(`${BASE}/device`, {
      headers: authHeaders(cookie),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{
      id: string;
      status: string;
      last_batch_at: number | null;
    }>;
    const byId = new Map(body.map((item) => [item.id, item]));
    expect(byId.get(recent.id)?.status).toBe('online');
    expect(byId.get(stale.id)?.status).toBe('offline');
    expect(byId.get(silent.id)).toMatchObject({ status: 'offline', last_batch_at: null });
    for (const removed of ['last_hash_at', 'pending_count', 'last_upload_at']) {
      expect(body[0]).not.toHaveProperty(removed);
    }
  });

  it('updates an owned device (API-030)', async () => {
    const { cookie } = await signupAndGetCookie('bob@example.com');
    const device = await createDeviceForUser('bob@example.com', 'password123', 'Old Name', 'macos');

    const res = await SELF.fetch(`${BASE}/device/${device.id}`, {
      method: 'PATCH',
      headers: authHeaders(cookie),
      body: JSON.stringify({ name: 'New Name' }),
    });

    expect(res.status).toBe(204);

    const listRes = await SELF.fetch(`${BASE}/device`, {
      headers: authHeaders(cookie),
    });
    const list = (await listRes.json()) as Array<{ id: string; name: string }>;
    expect(list.find((item) => item.id === device.id)).toMatchObject({
      name: 'New Name',
    });
  });

  it('forbids patching a device owned by another user (API-030)', async () => {
    await signupAndGetCookie('owner@example.com');
    const { cookie: attackerCookie } = await signupAndGetCookie('attacker@example.com');
    const device = await createDeviceForUser('owner@example.com');

    const res = await SELF.fetch(`${BASE}/device/${device.id}`, {
      method: 'PATCH',
      headers: authHeaders(attackerCookie),
      body: JSON.stringify({ name: 'nope' }),
    });

    expect(res.status).toBe(404);
  });

  it('returns dns_filter_disabled as false for a new device (API-029, API-030)', async () => {
    const { cookie } = await signupAndGetCookie('nodns@example.com');
    await createDeviceForUser('nodns@example.com');

    const res = await SELF.fetch(`${BASE}/device`, { headers: authHeaders(cookie) });

    const body = (await res.json()) as Array<{ dns_filter_disabled: boolean }>;
    expect(body[0]).toHaveProperty('dns_filter_disabled', false);
  });

  it('turns the DNS filter check off and on for one device, keeping the other fields (API-030, API-029)', async () => {
    const { cookie } = await signupAndGetCookie('switch@example.com');
    const device = await createDeviceForUser('switch@example.com', 'password123', 'Desk', 'linux');
    const other = await createDeviceForUser('switch@example.com', 'password123', 'Phone', 'ios');
    const patch = (body: unknown) =>
      SELF.fetch(`${BASE}/device/${device.id}`, {
        method: 'PATCH',
        headers: authHeaders(cookie),
        body: JSON.stringify(body),
      });
    const listed = async () =>
      new Map(
        (
          (await (
            await SELF.fetch(`${BASE}/device`, { headers: authHeaders(cookie) })
          ).json()) as Array<{ id: string; name: string; dns_filter_disabled: boolean }>
        ).map((item) => [item.id, item]),
      );

    expect((await patch({ dns_filter_disabled: true })).status).toBe(204);
    let list = await listed();
    expect(list.get(device.id)).toMatchObject({ name: 'Desk', dns_filter_disabled: true });
    expect(list.get(other.id)).toMatchObject({ dns_filter_disabled: false });

    expect((await patch({ name: 'Renamed' })).status).toBe(204);
    expect((await listed()).get(device.id)).toMatchObject({
      name: 'Renamed',
      dns_filter_disabled: true,
    });

    expect((await patch({ dns_filter_disabled: false })).status).toBe(204);
    expect((await listed()).get(device.id)).toMatchObject({ dns_filter_disabled: false });
  });

  it.each([
    ['a string', 'yes'],
    ['a number', 1],
    ['null', null],
  ])('rejects dns_filter_disabled given as %s (API-030)', async (_name, value) => {
    const { cookie } = await signupAndGetCookie('badswitch@example.com');
    const device = await createDeviceForUser('badswitch@example.com');

    const res = await SELF.fetch(`${BASE}/device/${device.id}`, {
      method: 'PATCH',
      headers: authHeaders(cookie),
      body: JSON.stringify({ dns_filter_disabled: value }),
    });

    expect(res.status).toBe(400);
  });

  it('forbids switching the DNS filter check of a device owned by another user (API-030)', async () => {
    const { cookie: ownerCookie } = await signupAndGetCookie('dnsowner@example.com');
    const { cookie: attackerCookie } = await signupAndGetCookie('dnsattacker@example.com');
    const device = await createDeviceForUser('dnsowner@example.com');
    await setAccountDomain(ownerCookie, 'blocked.example.net');

    const res = await SELF.fetch(`${BASE}/device/${device.id}`, {
      method: 'PATCH',
      headers: authHeaders(attackerCookie),
      body: JSON.stringify({ dns_filter_disabled: true }),
    });

    expect(res.status).toBe(404);
    const list = (await (
      await SELF.fetch(`${BASE}/device`, { headers: authHeaders(ownerCookie) })
    ).json()) as Array<{ dns_filter_disabled: boolean }>;
    expect(list[0]!.dns_filter_disabled).toBe(false);
    expect(await settingsDomain(device.refresh_token)).toBe('blocked.example.net');
  });

  it('lists owner devices to an accepted partner (API-029)', async () => {
    const { cookie: ownerCookie } = await signupAndGetCookie('owner2@example.com');
    const { cookie: partnerCookie, userId: partnerUserId } =
      await signupAndGetCookie('partner2@example.com');
    await markUserEmailVerified(partnerUserId);
    const device = await createDeviceForUser(
      'owner2@example.com',
      'password123',
      'Owner Phone',
      'android',
    );

    const inviteRes = await SELF.fetch(`${BASE}/partner`, {
      method: 'POST',
      headers: authHeaders(ownerCookie),
      body: JSON.stringify({ email: 'partner2@example.com' }),
    });
    expect(inviteRes.status).toBe(200);
    await inviteRes.json();
    const inviteDelivery = (await listEmailDeliveries()).find(
      (delivery) =>
        delivery.kind === 'partner_invite' && delivery.recipient_email === 'partner2@example.com',
    );
    const inviteMetadata = JSON.parse(inviteDelivery!.metadata) as { inviteToken: string };

    const acceptRes = await SELF.fetch(`${BASE}/partner/accept`, {
      method: 'POST',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ token: inviteMetadata.inviteToken }),
    });
    expect(acceptRes.status).toBe(200);

    const beforeConfirmRes = await SELF.fetch(`${BASE}/device`, {
      headers: authHeaders(partnerCookie),
    });
    expect(beforeConfirmRes.status).toBe(200);
    const beforeConfirm = (await beforeConfirmRes.json()) as Array<{ id: string }>;
    expect(beforeConfirm.find((item) => item.id === device.id)).toBeTruthy();
  });

  it("deletes a device's batch objects from R2 along with the device (API-031)", async () => {
    const { cookie, userId } = await signupAndGetCookie('wipe@example.com');
    const device = await createDeviceForUser('wipe@example.com', 'password123', 'Wipe Me', 'linux');

    const batchRes = await SELF.fetch(`${BASE}/d/batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${device.refresh_token}` },
      body: batchMetadataForm({
        start_time: 1_000,
        end_time: 2_000,
        access_keys: { [userId]: Buffer.from('envelope').toString('base64') },
      }),
    });
    expect(batchRes.status).toBe(200);
    const batch = (await batchRes.json()) as { id: string };
    const key = `user/${userId}/batches/${batch.id}.enc`;
    expect(await env.BUCKET.head(key)).not.toBeNull();

    const res = await SELF.fetch(`${BASE}/device/${device.id}`, {
      method: 'DELETE',
      headers: authHeaders(cookie),
    });

    expect(res.status).toBe(204);
    expect(await env.BUCKET.head(key)).toBeNull();
  });

  it('deletes an owned device and sends a notification email (API-031)', async () => {
    const { cookie, userId } = await signupAndGetCookie('delete-device@example.com');
    await markUserEmailVerified(userId);
    const { cookie: partnerCookie, userId: partnerUserId } = await signupAndGetCookie(
      'delete-device-partner@example.com',
    );
    await markUserEmailVerified(partnerUserId);
    const device = await createDeviceForUser(
      'delete-device@example.com',
      'password123',
      'Delete Me',
      'linux',
    );

    const inviteRes = await SELF.fetch(`${BASE}/partner`, {
      method: 'POST',
      headers: authHeaders(cookie),
      body: JSON.stringify({
        email: 'delete-device-partner@example.com',
      }),
    });
    expect(inviteRes.status).toBe(200);
    await inviteRes.json();
    const inviteDelivery = (await listEmailDeliveries()).find(
      (delivery) =>
        delivery.kind === 'partner_invite' &&
        delivery.recipient_email === 'delete-device-partner@example.com',
    );
    const inviteMetadata = JSON.parse(inviteDelivery!.metadata) as { inviteToken: string };

    const acceptRes = await SELF.fetch(`${BASE}/partner/accept`, {
      method: 'POST',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ token: inviteMetadata.inviteToken }),
    });
    expect(acceptRes.status).toBe(200);

    const deleteRes = await SELF.fetch(`${BASE}/device/${device.id}`, {
      method: 'DELETE',
      headers: authHeaders(cookie),
    });
    expect(deleteRes.status).toBe(204);

    const listRes = await SELF.fetch(`${BASE}/device`, {
      headers: authHeaders(cookie),
    });
    const list = (await listRes.json()) as Array<{ id: string }>;
    expect(list.find((item) => item.id === device.id)).toBeUndefined();

    const deliveries = await listEmailDeliveries();
    const deletionEmails = deliveries.filter((delivery) => delivery.kind === 'device_deleted');
    expect(deletionEmails).toHaveLength(2);
    expect(
      deletionEmails.some((delivery) => delivery.recipient_email === 'delete-device@example.com'),
    ).toBe(true);
    expect(
      deletionEmails.some(
        (delivery) => delivery.recipient_email === 'delete-device-partner@example.com',
      ),
    ).toBe(true);
    expect(
      deletionEmails.some(
        (delivery) =>
          delivery.recipient_email === 'delete-device-partner@example.com' &&
          delivery.text.includes('deleted the device "Delete Me"'),
      ),
    ).toBe(true);
  });

  it('sends no deletion notification to a partner whose email is not confirmed (API-031, API-077)', async () => {
    const { cookie } = await signupAndGetCookie('delete-device-unverified@example.com');
    const { cookie: partnerCookie, userId: partnerId } = await signupAndGetCookie(
      'delete-device-unverified-partner@example.com',
    );
    const device = await createDeviceForUser(
      'delete-device-unverified@example.com',
      'password123',
      'Unverified Delete',
      'linux',
    );

    const inviteRes = await SELF.fetch(`${BASE}/partner`, {
      method: 'POST',
      headers: authHeaders(cookie),
      body: JSON.stringify({
        email: 'delete-device-unverified-partner@example.com',
      }),
    });
    expect(inviteRes.status).toBe(200);
    await inviteRes.json();
    const inviteDelivery = (await listEmailDeliveries()).find(
      (delivery) =>
        delivery.kind === 'partner_invite' &&
        delivery.recipient_email === 'delete-device-unverified-partner@example.com',
    );
    const inviteMetadata = JSON.parse(inviteDelivery!.metadata) as { inviteToken: string };

    const acceptRes = await SELF.fetch(`${BASE}/partner/accept`, {
      method: 'POST',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ token: inviteMetadata.inviteToken }),
    });
    expect(acceptRes.status).toBe(200);

    await env.DB.prepare('UPDATE users SET email_verified = 0 WHERE id = ?')
      .bind(uuidToBytes(partnerId))
      .run();

    const deleteRes = await SELF.fetch(`${BASE}/device/${device.id}`, {
      method: 'DELETE',
      headers: authHeaders(cookie),
    });
    expect(deleteRes.status).toBe(204);

    const deletionEmails = (await listEmailDeliveries()).filter(
      (delivery) => delivery.kind === 'device_deleted',
    );
    expect(
      deletionEmails.some(
        (delivery) => delivery.recipient_email === 'delete-device-unverified-partner@example.com',
      ),
    ).toBe(false);
  });
});

describe('DeviceSettings dns_filter_domain', () => {
  async function batchDomain(device: { id: string; refresh_token: string }, userId: string) {
    const res = await uploadBatch(
      device.refresh_token,
      batchMetadataForm({
        start_time: 1_000,
        end_time: 2_000,
        access_keys: { [userId]: btoa('owner-key') },
      }),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { settings: { dns_filter_domain: string | null } }).settings
      .dns_filter_domain;
  }

  it('is null on every device while the account has no domain (API-036, API-038)', async () => {
    const { userId } = await signupAndGetCookie('none@example.com');
    const device = await createDeviceForUser('none@example.com');

    expect(await settingsDomain(device.refresh_token)).toBeNull();
    expect(await batchDomain(device, userId)).toBeNull();
  });

  it("carries the account's domain to every device, including one added later, and follows changes (API-036, API-038, CORE-029)", async () => {
    const { cookie, userId } = await signupAndGetCookie('acct@example.com');
    const first = await createDeviceForUser('acct@example.com', 'password123', 'Desk', 'linux');

    await setAccountDomain(cookie, 'blocked.example.net');
    const later = await createDeviceForUser('acct@example.com', 'password123', 'Phone', 'ios');
    expect(await settingsDomain(first.refresh_token)).toBe('blocked.example.net');
    expect(await settingsDomain(later.refresh_token)).toBe('blocked.example.net');
    expect(await batchDomain(first, userId)).toBe('blocked.example.net');

    await setAccountDomain(cookie, 'other.example.org');
    expect(await settingsDomain(first.refresh_token)).toBe('other.example.org');
    expect(await batchDomain(later, userId)).toBe('other.example.org');

    await setAccountDomain(cookie, null);
    expect(await settingsDomain(first.refresh_token)).toBeNull();
    expect(await batchDomain(first, userId)).toBeNull();
  });

  it('is null for a device with the check turned off, and returns when it is turned back on (API-030, API-036, API-038)', async () => {
    const { cookie, userId } = await signupAndGetCookie('off@example.com');
    const work = await createDeviceForUser('off@example.com', 'password123', 'Work', 'windows');
    const home = await createDeviceForUser('off@example.com', 'password123', 'Home', 'linux');
    await setAccountDomain(cookie, 'blocked.example.net');
    const toggle = (disabled: boolean) =>
      SELF.fetch(`${BASE}/device/${work.id}`, {
        method: 'PATCH',
        headers: authHeaders(cookie),
        body: JSON.stringify({ dns_filter_disabled: disabled }),
      });

    expect((await toggle(true)).status).toBe(204);
    expect(await settingsDomain(work.refresh_token)).toBeNull();
    expect(await batchDomain(work, userId)).toBeNull();
    expect(await settingsDomain(home.refresh_token)).toBe('blocked.example.net');

    expect((await toggle(false)).status).toBe(204);
    expect(await settingsDomain(work.refresh_token)).toBe('blocked.example.net');
    expect(await batchDomain(work, userId)).toBe('blocked.example.net');
  });

  it("does not take another account's domain (API-036)", async () => {
    await signupAndGetCookie('mine@example.com');
    const { cookie: otherCookie } = await signupAndGetCookie('theirs@example.com');
    const device = await createDeviceForUser('mine@example.com');
    await setAccountDomain(otherCookie, 'blocked.example.net');

    expect(await settingsDomain(device.refresh_token)).toBeNull();
  });
});
