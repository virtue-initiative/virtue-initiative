import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';

/** The helper only needs `c.json`, so it works with every middleware context. */
export type ErrorContext = Pick<Context, 'json'>;

interface ApiErrorOptions {
  code: string;
  error: string;
  status: ContentfulStatusCode;
  details?: unknown;
}

/**
 * API-075: the single place every API error response is built. `details` keeps
 * the shape each endpoint has always returned.
 */
export function apiError(c: ErrorContext, options: ApiErrorOptions) {
  const { code, error, status, details } = options;
  return c.json(
    {
      code,
      error,
      ...(details === undefined ? {} : { details }),
    },
    status,
  );
}

/** API-075: an unknown or inaccessible resource, or an unknown route. */
export function notFound(c: ErrorContext) {
  return apiError(c, {
    code: 'not_found',
    error: "We couldn't find that. It may have been deleted.",
    status: 404,
  });
}

/** API-075, API-003: a missing, invalid, expired or wrong-type session token. */
export function invalidSession(c: ErrorContext) {
  return apiError(c, {
    code: 'invalid_session',
    error: 'Your session has expired or is no longer valid. Log in again.',
    status: 401,
  });
}

/** API-075, API-036, API-038: the device behind a valid session no longer exists. */
export function deviceNotFound(c: ErrorContext) {
  return apiError(c, {
    code: 'device_not_found',
    error: 'This device was removed from the account. Log in again to keep monitoring.',
    status: 404,
  });
}

/** API-075: an authenticated caller without permission. */
export function forbidden(c: ErrorContext) {
  return apiError(c, {
    code: 'forbidden',
    error: 'You do not have permission to do that. Ask an administrator for access.',
    status: 403,
  });
}

/** API-075: too many requests from one caller. */
export function rateLimited(c: ErrorContext) {
  return apiError(c, {
    code: 'too_many_requests',
    error: 'Too many requests. Wait a moment and try again.',
    status: 429,
  });
}

/** API-077: an unconfirmed account has caused as many emails as it may in a day. */
export function emailLimitReached(c: ErrorContext) {
  return apiError(c, {
    code: 'email_limit_reached',
    error:
      'We can send only 10 emails a day for you until you confirm your email address. Open the link we sent you, or try again tomorrow.',
    status: 429,
  });
}

export const INVALID_REQUEST_MESSAGE =
  'The request is not valid. Check what you entered and try again.';

/** API-075: a schema validation failure. */
export function invalidRequest(c: ErrorContext, error: z.core.$ZodError) {
  return apiError(c, {
    code: 'invalid_request',
    error: INVALID_REQUEST_MESSAGE,
    status: 400,
    details: z.treeifyError(error),
  });
}

/** API-075: an unexpected failure, whose details are for developers only. */
export function internalError(c: ErrorContext, error?: unknown) {
  return apiError(c, {
    code: 'internal_error',
    error: 'Something went wrong on our side. Try again later.',
    status: 500,
    details:
      error === undefined
        ? undefined
        : { message: error instanceof Error ? error.message : String(error) },
  });
}

/** API-075: a version prefix the server no longer supports. */
export function versionGone(c: ErrorContext) {
  return apiError(c, {
    code: 'version_gone',
    error: 'This API version is no longer supported. Update the app to continue.',
    status: 410,
  });
}
