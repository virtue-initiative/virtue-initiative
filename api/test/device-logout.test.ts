import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchMock, SELF } from 'cloudflare:test';
import {
  BASE,
  acceptPartnerInvite,
  authHeaders,
  clearDB,
  createDeviceForUser,
  fetchWithFailedSend,
  invitePartner,
  listEmailDeliveries,
  markUserEmailVerified,
  signupAndGetCookie,
} from './helpers';

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});

beforeEach(clearDB);

describe('POST /d/logout (API-037)', () => {
  it('revokes the device session, soft-deletes the device', async () => {
    const { cookie } = await signupAndGetCookie('logout@example.com');
    const device = await createDeviceForUser(
      'logout@example.com',
      'password123',
      'Laptop',
      'linux',
    );

    const logoutRes = await SELF.fetch(`${BASE}/d/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${device.refresh_token}` },
    });
    expect(logoutRes.status).toBe(204);

    const staleSessionRes = await SELF.fetch(`${BASE}/d/device`, {
      headers: { Authorization: `Bearer ${device.refresh_token}` },
    });
    expect(staleSessionRes.status).toBe(401);

    const listRes = await SELF.fetch(`${BASE}/device`, {
      headers: authHeaders(cookie),
    });
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as Array<{ id: string; status: string }>;
    expect(list.find((item) => item.id === device.id)).toMatchObject({
      status: 'logged_out',
    });
  });

  it('emails the owner and accepted partners that the device logged out', async () => {
    const { cookie } = await signupAndGetCookie('logout-alert@example.com');
    const { cookie: partnerCookie } = await signupAndGetCookie('logout-alert-partner@example.com');
    const device = await createDeviceForUser(
      'logout-alert@example.com',
      'password123',
      'Alert Laptop',
      'linux',
    );

    const inviteRes = await SELF.fetch(`${BASE}/partner`, {
      method: 'POST',
      headers: authHeaders(cookie),
      body: JSON.stringify({ email: 'logout-alert-partner@example.com' }),
    });
    expect(inviteRes.status).toBe(200);
    await inviteRes.json();
    const inviteDelivery = (await listEmailDeliveries()).find(
      (delivery) =>
        delivery.kind === 'partner_invite' &&
        delivery.recipient_email === 'logout-alert-partner@example.com',
    );
    const inviteMetadata = JSON.parse(inviteDelivery!.metadata) as { inviteToken: string };

    const acceptRes = await SELF.fetch(`${BASE}/partner/accept`, {
      method: 'POST',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ token: inviteMetadata.inviteToken }),
    });
    expect(acceptRes.status).toBe(200);

    const logoutRes = await SELF.fetch(`${BASE}/d/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${device.refresh_token}` },
    });
    expect(logoutRes.status).toBe(204);

    const logoutEmails = (await listEmailDeliveries()).filter(
      (delivery) => delivery.kind === 'device_logout',
    );
    expect(logoutEmails).toHaveLength(2);
    expect(
      logoutEmails.some((delivery) => delivery.recipient_email === 'logout-alert@example.com'),
    ).toBe(true);
    expect(
      logoutEmails.some(
        (delivery) =>
          delivery.recipient_email === 'logout-alert-partner@example.com' &&
          delivery.text.includes('logged out of the device "Alert Laptop"'),
      ),
    ).toBe(true);
  });

  it('emails the other partner when the send to one fails (API-037)', async () => {
    const { cookie } = await signupAndGetCookie('logout-fail@example.com');
    const partners = ['logout-fail-a@example.com', 'logout-fail-b@example.com'];
    for (const email of partners) {
      const partner = await signupAndGetCookie(email);
      await markUserEmailVerified(partner.userId);
      const { token } = await invitePartner(cookie, email);
      expect((await acceptPartnerInvite(partner.cookie, token)).status).toBe(200);
    }
    const device = await createDeviceForUser(
      'logout-fail@example.com',
      'password123',
      'Laptop',
      'linux',
    );

    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { response, recipients } = await fetchWithFailedSend(
      `${BASE}/d/logout`,
      { method: 'POST', headers: { Authorization: `Bearer ${device.refresh_token}` } },
      partners,
    );
    expect(response.status).toBe(204);

    expect(recipients.sort()).toEqual(['logout-fail@example.com', ...partners].sort());
  });

  it('emails every partner when the send to the owner fails (API-037)', async () => {
    const { cookie } = await signupAndGetCookie('owner-fail@example.com');
    const partners = ['owner-fail-a@example.com', 'owner-fail-b@example.com'];
    for (const email of partners) {
      const partner = await signupAndGetCookie(email);
      await markUserEmailVerified(partner.userId);
      const { token } = await invitePartner(cookie, email);
      expect((await acceptPartnerInvite(partner.cookie, token)).status).toBe(200);
    }
    const device = await createDeviceForUser(
      'owner-fail@example.com',
      'password123',
      'Laptop',
      'linux',
    );

    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { response, recipients } = await fetchWithFailedSend(
      `${BASE}/d/logout`,
      { method: 'POST', headers: { Authorization: `Bearer ${device.refresh_token}` } },
      ['owner-fail@example.com'],
    );
    expect(response.status).toBe(204);

    expect(recipients.sort()).toEqual(['owner-fail@example.com', ...partners].sort());
  });

  it('emails every partner of a deleted device when the send to the owner fails (API-031)', async () => {
    const { cookie } = await signupAndGetCookie('delete-fail@example.com');
    const partners = ['delete-fail-a@example.com', 'delete-fail-b@example.com'];
    for (const email of partners) {
      const partner = await signupAndGetCookie(email);
      await markUserEmailVerified(partner.userId);
      const { token } = await invitePartner(cookie, email);
      expect((await acceptPartnerInvite(partner.cookie, token)).status).toBe(200);
    }
    const device = await createDeviceForUser(
      'delete-fail@example.com',
      'password123',
      'Laptop',
      'linux',
    );

    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { response, recipients } = await fetchWithFailedSend(
      `${BASE}/device/${device.id}`,
      { method: 'DELETE', headers: authHeaders(cookie) },
      ['delete-fail@example.com'],
    );
    expect(response.status).toBe(204);

    expect(recipients.sort()).toEqual(['delete-fail@example.com', ...partners].sort());
  });

  it('rejects logout without a valid device session', async () => {
    const res = await SELF.fetch(`${BASE}/d/logout`, {
      method: 'POST',
      headers: { Authorization: 'Bearer not-a-real-token' },
    });
    expect(res.status).toBe(401);
  });
});
