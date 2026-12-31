import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, fetchMock, SELF } from 'cloudflare:test';
import { notifyPartnersAboutRiskLog } from '../src/lib/tamper';
import {
  acceptPartnerInvite,
  authHeaders,
  BASE,
  batchMetadataForm,
  clearDB,
  createDeviceForUser,
  invitePartner,
  listEmailDeliveries,
  markUserEmailVerified,
  signupAndGetCookie,
  uuidToBytes,
} from './helpers';

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});

beforeEach(clearDB);

async function uploadBatchWithNotification(
  deviceRefreshToken: string,
  ownerUserId: string,
  notification: Record<string, unknown>,
) {
  const form = batchMetadataForm({
    start_time: 1710000000000,
    end_time: 1710003600000,
    access_keys: { [ownerUserId]: Buffer.from('owner-envelope').toString('base64') },
    notifications: [notification],
  });

  return SELF.fetch(`${BASE}/d/batch`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${deviceRefreshToken}` },
    body: form,
  });
}

describe('Notification routes and tamper alerts', () => {
  it('stores notification frequency on the user and lists partnerships without a per-partner cadence (API-020, API-026)', async () => {
    const { cookie: ownerCookie } = await signupAndGetCookie('notify-owner@example.com', 'pw');
    const { cookie: partnerCookie, userId: partnerUserId } = await signupAndGetCookie(
      'notify-partner@example.com',
      'pw',
    );
    await markUserEmailVerified(partnerUserId);

    const createRes = await SELF.fetch(`${BASE}/partner`, {
      method: 'POST',
      headers: authHeaders(ownerCookie),
      body: JSON.stringify({
        email: 'notify-partner@example.com',
      }),
    });
    const created = (await createRes.json()) as { id: string };
    const inviteDelivery = (await listEmailDeliveries()).find(
      (delivery) =>
        delivery.kind === 'partner_invite' &&
        delivery.recipient_email === 'notify-partner@example.com',
    );
    const inviteMetadata = JSON.parse(inviteDelivery!.metadata) as { inviteToken: string };

    await SELF.fetch(`${BASE}/partner/accept`, {
      method: 'POST',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ token: inviteMetadata.inviteToken }),
    });

    const listRes = await SELF.fetch(`${BASE}/partner`, {
      headers: authHeaders(partnerCookie),
    });
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as {
      watching: Array<{ id: string; user: { email: string } }>;
    };
    expect(list.watching[0]).toMatchObject({
      id: created.id,
      user: { email: 'notify-owner@example.com' },
    });
    expect(list.watching[0]).not.toHaveProperty('digest_cadence');

    // Notification cadence is a per-user setting (PATCH /user), not a per-partnership one.
    const patchRes = await SELF.fetch(`${BASE}/user`, {
      method: 'PATCH',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({
        settings: { email_frequency: 'alerts-only' },
      }),
    });
    expect(patchRes.status).toBe(200);

    const userRes = await SELF.fetch(`${BASE}/user`, {
      headers: authHeaders(partnerCookie),
    });
    expect(userRes.status).toBe(200);
    expect((await userRes.json()) as { settings: { email_frequency: string } }).toMatchObject({
      settings: { email_frequency: 'alerts-only' },
    });
  });

  it('sends immediate tamper alerts for high-risk device log events (API-038)', async () => {
    const { cookie: ownerCookie, userId: ownerUserId } = await signupAndGetCookie(
      'alerts-owner@example.com',
      'pw',
    );
    const { cookie: partnerCookie, userId: partnerUserId } = await signupAndGetCookie(
      'alerts-partner@example.com',
      'pw',
    );
    await markUserEmailVerified(partnerUserId);

    const inviteRes = await SELF.fetch(`${BASE}/partner`, {
      method: 'POST',
      headers: authHeaders(ownerCookie),
      body: JSON.stringify({
        email: 'alerts-partner@example.com',
      }),
    });
    await inviteRes.json();
    const inviteDelivery = (await listEmailDeliveries()).find(
      (delivery) =>
        delivery.kind === 'partner_invite' &&
        delivery.recipient_email === 'alerts-partner@example.com',
    );
    const inviteMetadata = JSON.parse(inviteDelivery!.metadata) as { inviteToken: string };

    await SELF.fetch(`${BASE}/partner/accept`, {
      method: 'POST',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ token: inviteMetadata.inviteToken }),
    });

    const device = await createDeviceForUser(
      'alerts-owner@example.com',
      'pw',
      'Workstation',
      'linux',
    );
    const logRes = await uploadBatchWithNotification(device.refresh_token, ownerUserId, {
      ts: Date.now(),
      type: 'service_stop',
      risk: 0.7,
    });

    expect(logRes.status).toBe(200);

    const deliveries = await listEmailDeliveries();
    expect(deliveries.some((delivery) => delivery.kind === 'tamper_alert')).toBe(true);
    expect(
      deliveries.some((delivery) => delivery.recipient_email === 'alerts-partner@example.com'),
    ).toBe(true);
    const tamperDelivery = deliveries.find((delivery) => delivery.kind === 'tamper_alert');
    expect(tamperDelivery?.text).toContain('Device: Workstation');
  });

  it('passes custom title/details through to the rendered tamper alert email (API-038)', async () => {
    const { cookie: ownerCookie, userId: ownerUserId } = await signupAndGetCookie(
      'custom-owner@example.com',
      'pw',
    );
    const { cookie: partnerCookie, userId: partnerUserId } = await signupAndGetCookie(
      'custom-partner@example.com',
      'pw',
    );
    await markUserEmailVerified(partnerUserId);

    const inviteRes = await SELF.fetch(`${BASE}/partner`, {
      method: 'POST',
      headers: authHeaders(ownerCookie),
      body: JSON.stringify({
        email: 'custom-partner@example.com',
      }),
    });
    await inviteRes.json();
    const inviteDelivery = (await listEmailDeliveries()).find(
      (delivery) =>
        delivery.kind === 'partner_invite' &&
        delivery.recipient_email === 'custom-partner@example.com',
    );
    const inviteMetadata = JSON.parse(inviteDelivery!.metadata) as { inviteToken: string };

    await SELF.fetch(`${BASE}/partner/accept`, {
      method: 'POST',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ token: inviteMetadata.inviteToken }),
    });

    const device = await createDeviceForUser(
      'custom-owner@example.com',
      'pw',
      'Workstation',
      'linux',
    );
    const logRes = await uploadBatchWithNotification(device.refresh_token, ownerUserId, {
      ts: Date.now(),
      type: 'service_stop',
      risk: 0.7,
      title: 'Custom alert title',
      details: 'Custom alert details',
    });

    expect(logRes.status).toBe(200);

    const tamperDelivery = (await listEmailDeliveries()).find(
      (delivery) => delivery.kind === 'tamper_alert',
    );
    expect(tamperDelivery?.subject).toContain('Custom alert title');
    expect(tamperDelivery?.text).toContain('Custom alert title');
    expect(tamperDelivery?.text).toContain('Custom alert details');
  });

  it('says why each alert was sent: a blocked screenshot is not a finding (API-038, CORE-038)', async () => {
    const { cookie: ownerCookie, userId: ownerUserId } = await signupAndGetCookie(
      'blocked-owner@example.com',
      'pw',
    );
    const { cookie: partnerCookie, userId: partnerUserId } = await signupAndGetCookie(
      'blocked-partner@example.com',
      'pw',
    );
    await markUserEmailVerified(partnerUserId);
    await SELF.fetch(`${BASE}/partner`, {
      method: 'POST',
      headers: authHeaders(ownerCookie),
      body: JSON.stringify({ email: 'blocked-partner@example.com' }),
    });
    const invite = (await listEmailDeliveries()).find(({ kind }) => kind === 'partner_invite');
    const { inviteToken } = JSON.parse(invite!.metadata) as { inviteToken: string };
    await SELF.fetch(`${BASE}/partner/accept`, {
      method: 'POST',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ token: inviteToken }),
    });
    const device = await createDeviceForUser('blocked-owner@example.com', 'pw', 'Pixel', 'android');

    for (const type of ['protected_screen', 'service_stop']) {
      const res = await uploadBatchWithNotification(device.refresh_token, ownerUserId, {
        ts: Date.now(),
        type,
        risk: 0.9,
        title: `Title for ${type}`,
      });
      expect(res.status).toBe(200);
    }

    const alerts = (await listEmailDeliveries()).filter(({ kind }) => kind === 'tamper_alert');
    const textFor = (type: string) =>
      alerts.find(({ subject }) => subject.includes(`Title for ${type}`))?.text;
    expect(textFor('protected_screen')).toContain(
      'This email was sent because an app blocked screenshots.',
    );
    expect(textFor('protected_screen')).not.toContain('automated checks');
    expect(textFor('service_stop')).toContain('our automated checks found something');
  });

  it('sends immediate tamper alerts for moderate-risk device log events (API-038)', async () => {
    const { cookie: ownerCookie, userId: ownerUserId } = await signupAndGetCookie(
      'moderate-owner@example.com',
      'pw',
    );
    const { cookie: partnerCookie, userId: partnerUserId } = await signupAndGetCookie(
      'moderate-partner@example.com',
      'pw',
    );
    await markUserEmailVerified(partnerUserId);

    const inviteRes = await SELF.fetch(`${BASE}/partner`, {
      method: 'POST',
      headers: authHeaders(ownerCookie),
      body: JSON.stringify({
        email: 'moderate-partner@example.com',
      }),
    });
    await inviteRes.json();
    const inviteDelivery = (await listEmailDeliveries()).find(
      (delivery) =>
        delivery.kind === 'partner_invite' &&
        delivery.recipient_email === 'moderate-partner@example.com',
    );
    const inviteMetadata = JSON.parse(inviteDelivery!.metadata) as { inviteToken: string };

    await SELF.fetch(`${BASE}/partner/accept`, {
      method: 'POST',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ token: inviteMetadata.inviteToken }),
    });

    const device = await createDeviceForUser('moderate-owner@example.com', 'pw', 'Laptop', 'linux');
    const logRes = await uploadBatchWithNotification(device.refresh_token, ownerUserId, {
      ts: Date.now(),
      type: 'service_stop',
      risk: 0.69,
    });

    expect(logRes.status).toBe(200);
    expect((await listEmailDeliveries()).some((delivery) => delivery.kind === 'tamper_alert')).toBe(
      true,
    );
  });

  it('sends an immediate tamper alert even for zero risk; requires the risk field (API-038)', async () => {
    const { cookie: ownerCookie, userId: ownerUserId } = await signupAndGetCookie(
      'non-tamper-owner@example.com',
      'pw',
    );
    const { cookie: partnerCookie, userId: partnerUserId } = await signupAndGetCookie(
      'non-tamper-partner@example.com',
      'pw',
    );
    await markUserEmailVerified(partnerUserId);

    const inviteRes = await SELF.fetch(`${BASE}/partner`, {
      method: 'POST',
      headers: authHeaders(ownerCookie),
      body: JSON.stringify({
        email: 'non-tamper-partner@example.com',
      }),
    });
    await inviteRes.json();
    const inviteDelivery = (await listEmailDeliveries()).find(
      (delivery) =>
        delivery.kind === 'partner_invite' &&
        delivery.recipient_email === 'non-tamper-partner@example.com',
    );
    const inviteMetadata = JSON.parse(inviteDelivery!.metadata) as { inviteToken: string };

    await SELF.fetch(`${BASE}/partner/accept`, {
      method: 'POST',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ token: inviteMetadata.inviteToken }),
    });

    const device = await createDeviceForUser(
      'non-tamper-owner@example.com',
      'pw',
      'Desktop',
      'linux',
    );

    // The notify path doesn't re-filter by risk — the client's uploader only
    // includes a notification for high-risk events, so any entry here should send an alert.
    const zeroRiskRes = await uploadBatchWithNotification(device.refresh_token, ownerUserId, {
      ts: Date.now(),
      type: 'heartbeat',
      risk: 0,
    });
    expect(zeroRiskRes.status).toBe(200);
    expect((await listEmailDeliveries()).some((delivery) => delivery.kind === 'tamper_alert')).toBe(
      true,
    );

    // Risk is still a required field on each notification entry.
    const missingRiskRes = await uploadBatchWithNotification(device.refresh_token, ownerUserId, {
      ts: Date.now(),
      type: 'heartbeat',
    });
    expect(missingRiskRes.status).toBe(400);
  });

  it('stops all partner emails when receive emails is disabled (API-038)', async () => {
    const { cookie: ownerCookie, userId: ownerUserId } = await signupAndGetCookie(
      'mute-owner@example.com',
      'pw',
    );
    const { cookie: partnerCookie, userId: partnerUserId } = await signupAndGetCookie(
      'mute-partner@example.com',
      'pw',
    );
    await markUserEmailVerified(partnerUserId);

    const createRes = await SELF.fetch(`${BASE}/partner`, {
      method: 'POST',
      headers: authHeaders(ownerCookie),
      body: JSON.stringify({
        email: 'mute-partner@example.com',
      }),
    });
    await createRes.json();
    const inviteDelivery = (await listEmailDeliveries()).find(
      (delivery) =>
        delivery.kind === 'partner_invite' &&
        delivery.recipient_email === 'mute-partner@example.com',
    );
    const inviteMetadata = JSON.parse(inviteDelivery!.metadata) as { inviteToken: string };

    await SELF.fetch(`${BASE}/partner/accept`, {
      method: 'POST',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ token: inviteMetadata.inviteToken }),
    });
    await SELF.fetch(`${BASE}/user`, {
      method: 'PATCH',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ settings: { email_frequency: 'none' } }),
    });

    const device = await createDeviceForUser(
      'mute-owner@example.com',
      'pw',
      'Muted Device',
      'linux',
    );
    const baselineCount = (await listEmailDeliveries()).length;
    const logRes = await uploadBatchWithNotification(device.refresh_token, ownerUserId, {
      ts: Date.now(),
      type: 'service_stop',
      risk: 1,
    });

    expect(logRes.status).toBe(200);
    const deliveries = await listEmailDeliveries();
    expect(deliveries).toHaveLength(baselineCount);
    expect(deliveries.some((delivery) => delivery.kind === 'tamper_alert')).toBe(false);
  });

  it('suppresses tamper alerts to unverified recipient accounts (API-038)', async () => {
    const { cookie: ownerCookie, userId: ownerUserId } = await signupAndGetCookie(
      'unverified-owner@example.com',
      'pw',
    );
    const { cookie: partnerCookie, userId: partnerUserId } = await signupAndGetCookie(
      'unverified-partner@example.com',
      'pw',
    );

    const inviteRes = await SELF.fetch(`${BASE}/partner`, {
      method: 'POST',
      headers: authHeaders(ownerCookie),
      body: JSON.stringify({
        email: 'unverified-partner@example.com',
      }),
    });
    await inviteRes.json();
    const inviteDelivery = (await listEmailDeliveries()).find(
      (delivery) =>
        delivery.kind === 'partner_invite' &&
        delivery.recipient_email === 'unverified-partner@example.com',
    );
    const inviteMetadata = JSON.parse(inviteDelivery!.metadata) as { inviteToken: string };

    await SELF.fetch(`${BASE}/partner/accept`, {
      method: 'POST',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ token: inviteMetadata.inviteToken }),
    });
    await env.DB.prepare('UPDATE users SET email_verified = 0 WHERE id = ?')
      .bind(uuidToBytes(partnerUserId))
      .run();

    const device = await createDeviceForUser(
      'unverified-owner@example.com',
      'pw',
      'Quiet Device',
      'linux',
    );
    const baselineCount = (await listEmailDeliveries()).length;
    const logRes = await uploadBatchWithNotification(device.refresh_token, ownerUserId, {
      ts: Date.now(),
      type: 'service_stop',
      risk: 1,
    });

    expect(logRes.status).toBe(200);
    expect(await listEmailDeliveries()).toHaveLength(baselineCount);
  });

  it('delivers an alert with a one-line subject for a name with a line break (API-077)', async () => {
    const { cookie: ownerCookie, userId: ownerUserId } = await signupAndGetCookie(
      'break-owner@example.com',
      'pw',
    );
    const { cookie: partnerCookie, userId: partnerUserId } = await signupAndGetCookie(
      'break-partner@example.com',
      'pw',
    );
    await markUserEmailVerified(partnerUserId);
    await SELF.fetch(`${BASE}/partner`, {
      method: 'POST',
      headers: authHeaders(ownerCookie),
      body: JSON.stringify({ email: 'break-partner@example.com' }),
    });
    const invite = (await listEmailDeliveries()).find(({ kind }) => kind === 'partner_invite');
    const { inviteToken } = JSON.parse(invite!.metadata) as { inviteToken: string };
    await SELF.fetch(`${BASE}/partner/accept`, {
      method: 'POST',
      headers: authHeaders(partnerCookie),
      body: JSON.stringify({ token: inviteToken }),
    });
    // A name stored before new names were cleaned.
    await env.DB.prepare('UPDATE users SET name = ? WHERE id = ?')
      .bind(`Sam\r\n\t${'x'.repeat(400)}`, uuidToBytes(ownerUserId))
      .run();
    const device = await createDeviceForUser('break-owner@example.com', 'pw', 'Desk', 'linux');

    await uploadBatchWithNotification(device.refresh_token, ownerUserId, {
      ts: Date.now(),
      type: 'service_stop',
      risk: 0.7,
      title: 'Monitoring\nstopped',
    });

    const alert = (await listEmailDeliveries()).find(({ kind }) => kind === 'tamper_alert');
    expect(alert?.subject).toMatch(/^High risk alert: Sam x+\u2026: Monitoring stopped$/);
  });

  it('cleans new names instead of rejecting them (API-077)', async () => {
    const { cookie, userId } = await signupAndGetCookie(
      'clean-name@example.com',
      'pw',
      'Sam\nSmith',
    );
    const nameOf = () =>
      env.DB.prepare('SELECT name FROM users WHERE id = ?')
        .bind(uuidToBytes(userId))
        .first<string>('name');
    expect(await nameOf()).toBe('Sam Smith');

    await SELF.fetch(`${BASE}/user`, {
      method: 'PATCH',
      headers: authHeaders(cookie),
      body: JSON.stringify({ name: 'Sam\ud800' }),
    });
    expect(await nameOf()).toBe('Sam\ufffd');

    const res = await SELF.fetch(`${BASE}/user`, {
      method: 'PATCH',
      headers: authHeaders(cookie),
      body: JSON.stringify({ name: 'y'.repeat(300) }),
    });
    expect(res.ok).toBe(true);
    expect(Array.from((await nameOf())!)).toHaveLength(100);

    const device = await createDeviceForUser('clean-name@example.com', 'pw', 'host\n', 'linux');
    const stored = await env.DB.prepare('SELECT name FROM devices WHERE id = ?')
      .bind(uuidToBytes(device.id))
      .first<string>('name');
    expect(stored).toBe('host');
  });
});

describe('Tamper alert delivery failures (API-038)', () => {
  it('still emails the second partner when the first send fails (API-038)', async () => {
    const { cookie, userId } = await signupAndGetCookie('tamper-fail@example.com', 'pw');
    const partners = ['tamper-fail-a@example.com', 'tamper-fail-b@example.com'];
    for (const email of partners) {
      const partner = await signupAndGetCookie(email, 'pw');
      await markUserEmailVerified(partner.userId);
      const { token } = await invitePartner(cookie, email);
      expect((await acceptPartnerInvite(partner.cookie, token)).status).toBe(200);
    }

    const recipients: string[] = [];
    fetchMock
      .get('https://email.us-east-1.amazonaws.com')
      .intercept({ path: '/v2/email/outbound-emails', method: 'POST' })
      .reply((opts) => {
        const body = JSON.parse(String(opts.body)) as {
          Destination: { ToAddresses: string[] };
        };
        recipients.push(body.Destination.ToAddresses[0]);
        if (recipients.length === 1) {
          return {
            statusCode: 400,
            data: JSON.stringify({ message: 'Email address is not verified.' }),
            responseOptions: { headers: { 'x-amzn-errortype': 'MessageRejected' } },
          };
        }
        return { statusCode: 200, data: JSON.stringify({ MessageId: 'sent' }) };
      })
      .times(partners.length);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(
      notifyPartnersAboutRiskLog(
        env.DB,
        { ...env, EMAIL_DELIVERY_MODE: 'ses' },
        {
          logId: 'log-1',
          userId,
          deviceName: 'Desk PC',
          type: 'service_stopped',
          severity: 'critical',
          risk: 1,
          title: 'Device reported service stopped.',
          happenedAt: 1710000000000,
        },
      ),
    ).rejects.toThrow('Email address is not verified.');

    expect(recipients.sort()).toEqual(partners);
  });
});
