import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createExecutionContext, env, fetchMock, SELF } from 'cloudflare:test';
import worker from '../src/index';
import {
  acceptPartnerInvite,
  BASE,
  batchMetadataForm,
  clearDB,
  createDeviceForUser,
  invitePartner,
  listEmailDeliveries,
  markUserEmailVerified,
  signupAndGetCookie,
} from './helpers';

beforeEach(clearDB);
afterEach(() => {
  vi.restoreAllMocks();
});

const OWNER = 'limit-owner@example.com';
const MINUTE = 60 * 1000;

async function ownerWithPartners(...emails: string[]) {
  const { cookie } = await signupAndGetCookie(OWNER);
  for (const email of emails) {
    const partner = await signupAndGetCookie(email);
    await markUserEmailVerified(partner.userId);
    const { token } = await invitePartner(cookie, email);
    expect((await acceptPartnerInvite(partner.cookie, token)).status).toBe(200);
  }
}

function batchRequest(
  device: { refresh_token: string },
  ...types: string[]
): [string, RequestInit] {
  const notifications = types.map((type) => ({ ts: Date.now(), type, risk: 0.95 }));
  return [
    `${BASE}/d/batch`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${device.refresh_token}` },
      body: batchMetadataForm({ start_time: 1, end_time: 2, access_keys: {}, notifications }),
    },
  ];
}

async function upload(device: { refresh_token: string }, ...types: string[]) {
  expect((await SELF.fetch(...batchRequest(device, ...types))).status).toBe(200);
}

async function alerts() {
  return (await listEmailDeliveries()).filter(({ kind }) => kind === 'tamper_alert');
}

describe('the limit on screenshot alert emails (API-038)', () => {
  it('emails about one screenshot per 10 minutes, and again once they have passed (API-038)', async () => {
    await ownerWithPartners('limit-a@example.com');
    const device = await createDeviceForUser(OWNER);
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);

    await upload(device, 'screenshot', 'screenshot');
    expect(await alerts()).toHaveLength(1);

    clock.mockReturnValue(start + 10 * MINUTE - 1);
    await upload(device, 'screenshot');
    expect(await alerts()).toHaveLength(1);

    // A held-back alert must not have started the 10 minutes again.
    clock.mockReturnValue(start + 10 * MINUTE);
    await upload(device, 'screenshot');
    expect(await alerts()).toHaveLength(2);

    clock.mockReturnValue(start + 11 * MINUTE);
    await upload(device, 'screenshot');
    expect(await alerts()).toHaveLength(2);
  });

  it('sends one email when uploads arrive at once (API-038)', async () => {
    await ownerWithPartners('limit-a@example.com');
    const device = await createDeviceForUser(OWNER);

    await Promise.all(Array.from({ length: 5 }, () => upload(device, 'screenshot')));

    expect(await alerts()).toHaveLength(1);
  });

  it('limits each device and each partner on its own (API-038)', async () => {
    const partners = ['limit-a@example.com', 'limit-b@example.com'];
    await ownerWithPartners(...partners);
    const laptop = await createDeviceForUser(OWNER, undefined, 'Laptop');
    const phone = await createDeviceForUser(OWNER, undefined, 'Phone');

    for (const device of [laptop, phone, laptop, phone]) await upload(device, 'screenshot');

    const sent = (await alerts()).map(({ recipient_email, metadata }) => {
      const { deviceName } = JSON.parse(metadata) as { deviceName: string };
      return `${deviceName} ${recipient_email}`;
    });
    expect(sent.sort()).toEqual([
      'Laptop limit-a@example.com',
      'Laptop limit-b@example.com',
      'Phone limit-a@example.com',
      'Phone limit-b@example.com',
    ]);
  });

  it('never holds back another type of alert, nor counts it (API-038)', async () => {
    await ownerWithPartners('limit-a@example.com');
    const device = await createDeviceForUser(OWNER);

    await upload(device, 'user_stop');
    await upload(device, 'screenshot');
    await upload(device, 'screenshot', 'user_stop', 'alert');
    await upload(device, 'user_stop');

    expect((await alerts()).map(({ subject }) => subject.split('reported ')[1])).toEqual([
      'user stop.',
      'screenshot.',
      'user stop.',
      'alert.',
      'user stop.',
    ]);
  });

  it('says in a screenshot alert, and in no other, that there may be more (API-038)', async () => {
    await ownerWithPartners('limit-a@example.com');
    const device = await createDeviceForUser(OWNER);

    await upload(device, 'screenshot', 'user_stop');

    const [screenshot, other] = await alerts();
    const note =
      'You get at most one email about screenshots from this device every 10 minutes. There may be more in the activity.';
    expect(screenshot?.text).toContain(note);
    expect(screenshot?.html).toContain(note);
    expect(other?.text).not.toContain('at most one email');
  });

  it('does not count an email that failed, and still emails the other partner (API-038)', async () => {
    await ownerWithPartners('limit-a@example.com', 'limit-b@example.com');
    const device = await createDeviceForUser(OWNER);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const attempts: string[] = [];
    fetchMock.activate();
    fetchMock.disableNetConnect();
    fetchMock
      .get('https://email.us-east-1.amazonaws.com')
      .intercept({ path: '/v2/email/outbound-emails', method: 'POST' })
      .reply((opts) => {
        const body = JSON.parse(String(opts.body)) as { Destination: { ToAddresses: string[] } };
        const recipient = body.Destination.ToAddresses[0]!;
        attempts.push(recipient);
        if (attempts.length === 1) {
          return {
            statusCode: 400,
            data: JSON.stringify({ message: 'Rejected.' }),
            responseOptions: { headers: { 'x-amzn-errortype': 'MessageRejected' } },
          };
        }
        return { statusCode: 200, data: JSON.stringify({ MessageId: `msg-${recipient}` }) };
      })
      .times(3);

    try {
      for (let i = 0; i < 3; i++) {
        const res = await worker.fetch(
          new Request(...batchRequest(device, 'screenshot')),
          { ...env, EMAIL_DELIVERY_MODE: 'ses' },
          createExecutionContext(),
        );
        expect(res.status).toBe(200);
      }
    } finally {
      fetchMock.deactivate();
    }

    // Both on the first upload, then only the one whose email failed.
    expect(attempts).toHaveLength(3);
    expect(new Set(attempts.slice(0, 2)).size).toBe(2);
    expect(attempts[2]).toBe(attempts[0]);
  });

  it('does not count an alert skipped for an unverified address (API-038)', async () => {
    const partner = 'limit-a@example.com';
    await ownerWithPartners(partner);
    const device = await createDeviceForUser(OWNER);
    const setVerified = (verified: number) =>
      env.DB.prepare('UPDATE users SET email_verified = ? WHERE email = ?')
        .bind(verified, partner)
        .run();

    await setVerified(0);
    await upload(device, 'screenshot');
    expect(await alerts()).toHaveLength(0);

    await setVerified(1);
    await upload(device, 'screenshot');
    expect(await alerts()).toHaveLength(1);
  });
});
