import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createExecutionContext, env, fetchMock, SELF } from 'cloudflare:test';
import worker from '../src/index';
import {
  acceptPartnerInvite,
  authHeaders,
  BASE,
  clearDB,
  invitePartner,
  listEmailDeliveries,
  markUserEmailVerified,
  signupAndGetCookie,
  uuidToBytes,
} from './helpers';

beforeEach(clearDB);
afterEach(() => {
  vi.restoreAllMocks();
  fetchMock.deactivate();
});

async function account(email: string, name?: string) {
  const created = await signupAndGetCookie(email, 'password123', name);
  await markUserEmailVerified(created.userId);
  return created;
}

async function partner(ownerCookie: string, watcherEmail: string) {
  const watcher = await account(watcherEmail);
  const { token } = await invitePartner(ownerCookie, watcherEmail);
  expect((await acceptPartnerInvite(watcher.cookie, token)).status).toBe(200);
  return watcher;
}

function deleteRequest(cookie: string, email: string) {
  return new Request(`${BASE}/user?confirm_email=${encodeURIComponent(email)}`, {
    method: 'DELETE',
    headers: authHeaders(cookie),
  });
}

/** Deletes the account and returns the emails that the deletion sent. */
async function deleteAccount(cookie: string, email: string) {
  const before = (await listEmailDeliveries()).length;
  const res = await SELF.fetch(deleteRequest(cookie, email));
  expect(res.status).toBe(204);
  return (await listEmailDeliveries()).slice(before);
}

describe('Account deletion emails (API-021)', () => {
  it('tells each accepted partner, and nobody who only has a pending invite (API-021)', async () => {
    const { cookie } = await account('sam@example.com', 'Sam');
    await partner(cookie, 'a@example.com');
    await partner(cookie, 'b@example.com');
    await account('pending@example.com');
    await invitePartner(cookie, 'pending@example.com');

    const sent = await deleteAccount(cookie, 'sam@example.com');

    expect(sent.map((d) => d.recipient_email).sort()).toEqual(['a@example.com', 'b@example.com']);
    expect(sent[0]?.kind).toBe('account_deleted');
    expect(sent[0]?.subject).toBe('Sam deleted their account');
    expect(sent[0]?.text).toContain('Monitoring has ended');
  });

  it('follows the sign-out email rules for no emails, unverified and bounced (API-021, API-037)', async () => {
    const { cookie } = await account('sam@example.com');
    const quiet = await partner(cookie, 'quiet@example.com');
    const unverified = await partner(cookie, 'unverified@example.com');
    await partner(cookie, 'bounced@example.com');
    const patched = await SELF.fetch(`${BASE}/user`, {
      method: 'PATCH',
      headers: authHeaders(quiet.cookie),
      body: JSON.stringify({ settings: { email_frequency: 'none' } }),
    });
    expect(patched.status).toBe(200);
    await env.DB.prepare('UPDATE users SET email_verified = 0 WHERE id = ?')
      .bind(uuidToBytes(unverified.userId))
      .run();
    await env.DB.prepare(
      "INSERT INTO email_bounces (id, email, bounced_at, reason) VALUES (?, ?, ?, 'permanent')",
    )
      .bind(uuidToBytes(crypto.randomUUID()), 'bounced@example.com', Date.now())
      .run();

    const sent = await deleteAccount(cookie, 'sam@example.com');

    expect(sent.map((d) => d.recipient_email)).toEqual(['unverified@example.com']);
  });

  it('tells the people the account monitored that it is no longer their partner (API-021, API-027)', async () => {
    const owner = await account('alex@example.com');
    const watcher = await partner(owner.cookie, 'jordan@example.com');

    const sent = await deleteAccount(watcher.cookie, 'jordan@example.com');

    expect(sent).toHaveLength(1);
    expect(sent[0]?.kind).toBe('partner_removed');
    expect(sent[0]?.recipient_email).toBe('alex@example.com');
    expect(sent[0]?.text).toContain('jordan@example.com is no longer your accountability partner');
  });

  it('deletes the account and tries every partner when an email fails (API-021)', async () => {
    const { cookie } = await account('sam@example.com');
    await partner(cookie, 'a@example.com');
    await partner(cookie, 'b@example.com');
    let attempts = 0;
    fetchMock.activate();
    fetchMock.disableNetConnect();
    fetchMock
      .get('https://email.us-east-1.amazonaws.com')
      .intercept({ path: '/v2/email/outbound-emails', method: 'POST' })
      .reply(() => {
        attempts += 1;
        return {
          statusCode: 400,
          data: JSON.stringify({ message: 'Rejected.' }),
          responseOptions: { headers: { 'x-amzn-errortype': 'MessageRejected' } },
        };
      })
      .persist();
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await worker.fetch(
      deleteRequest(cookie, 'sam@example.com'),
      { ...env, EMAIL_DELIVERY_MODE: 'ses' },
      createExecutionContext(),
    );

    expect(res.status).toBe(204);
    expect(attempts).toBe(2);
    const left = await env.DB.prepare(
      "SELECT 1 FROM users WHERE email = 'sam@example.com'",
    ).first();
    expect(left).toBeNull();
  });
});
