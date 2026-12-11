import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, describeError } from './api';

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

  it('words unauthorized and not_found by code, not by text', async () => {
    expect((await replyWith(401, { code: 'unauthorized', error: 'Unauthorized' })).message).toBe(
      'Your session is invalid or expired. Please log in again.',
    );
    expect((await replyWith(404, { code: 'not_found', error: 'Not found' })).message).toBe(
      'Requested resource was not found.',
    );
    // Text alone no longer changes the message.
    expect((await replyWith(404, { code: 'user_not_found', error: 'Not found' })).message).toBe(
      'Not found',
    );
  });
});
