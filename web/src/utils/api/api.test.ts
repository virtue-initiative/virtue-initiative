import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, describeError, setUnauthorizedHandler } from './api';

describe('describeError (WEB-010)', () => {
  it('returns the message from a normal Error', () => {
    expect(describeError(new Error('boom'), 'fallback')).toBe('boom');
  });

  it('returns null for a toastHandled error (network error already surfaced)', () => {
    const err = Object.assign(new Error(''), { toastHandled: true });
    expect(describeError(err, 'fallback')).toBeNull();
  });

  it('returns the fallback for a non-Error throw', () => {
    expect(describeError('not an error', 'fallback')).toBe('fallback');
  });

  it('returns the fallback for an Error with an empty message', () => {
    expect(describeError(new Error(''), 'fallback')).toBe('fallback');
  });
});

describe('API error messages (WEB-010)', () => {
  afterEach(() => vi.unstubAllGlobals());

  function replyWith(status: number, body: unknown) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(body), { status })),
    );
    return api.getLoginMaterial('a@example.com').then(
      () => {
        throw new Error('expected the request to fail');
      },
      (err: Error & { code?: string }) => err,
    );
  }

  it("shows the server's sentence as is, without its details", async () => {
    const err = await replyWith(400, {
      code: 'invalid_request',
      error: 'The request is not valid. Check what you entered and try again.',
      details: { properties: { email: { errors: ['Invalid email address'] } } },
    });
    expect(err.message).toBe('The request is not valid. Check what you entered and try again.');
    expect(err.code).toBe('invalid_request');
  });

  it("shows the server's session and not-found sentences as is (WEB-010)", async () => {
    const session = 'Your session has expired or is no longer valid. Log in again.';
    expect((await replyWith(401, { code: 'invalid_session', error: session })).message).toBe(
      session,
    );
    const missing = "We couldn't find that. It may have been deleted.";
    expect((await replyWith(404, { code: 'not_found', error: missing })).message).toBe(missing);
  });
});

describe('API session end (WEB-006)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setUnauthorizedHandler(null);
  });

  async function replyWith(status: number, body: unknown) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(body), { status })),
    );
    await api.getLoginMaterial('a@example.com').catch(() => undefined);
  }

  it('ends the session on code invalid_session (WEB-006)', async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    await replyWith(401, { code: 'invalid_session', error: 'Log in again.' });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('does not end the session on a 401 with another code or none (WEB-006)', async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    await replyWith(401, {
      code: 'invalid_credentials',
      error: 'The email or password you entered was incorrect.',
    });
    await replyWith(401, { error: 'Unauthorized' });
    expect(handler).not.toHaveBeenCalled();
  });
});
