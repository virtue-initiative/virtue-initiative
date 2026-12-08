import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';

/** The helper only needs `c.json`, so it works with every middleware context. */
export type ErrorContext = Pick<Context, 'json'>;

interface ApiErrorOptions {
  code: string;
  message: string;
  status: ContentfulStatusCode;
  details?: unknown;
  /** Extra top-level fields an endpoint has always included in its error body. */
  fields?: Record<string, unknown>;
}

/**
 * API-075: the single place every API error response is built. `error` repeats
 * `message` because released clients read it; `details` and `fields` keep the
 * shape each endpoint has always returned.
 */
export function apiError(c: ErrorContext, options: ApiErrorOptions) {
  const { code, message, status, details, fields } = options;
  return c.json(
    {
      code,
      message,
      error: message,
      ...(details === undefined ? {} : { details }),
      ...fields,
    },
    status,
  );
}

/** API-075: an unknown or inaccessible resource, or an unknown route. */
export function notFound(c: ErrorContext) {
  return apiError(c, {
    code: 'not_found',
    // Released web clients match this exact string (API-075).
    message: 'Not found',
    status: 404,
  });
}

/** API-075: a missing or invalid session. */
export function unauthorized(c: ErrorContext) {
  return apiError(c, {
    code: 'unauthorized',
    // Released web clients match this exact string (API-075).
    message: 'Unauthorized',
    status: 401,
  });
}

/** API-075: an authenticated caller without permission. */
export function forbidden(c: ErrorContext) {
  return apiError(c, {
    code: 'forbidden',
    message: 'You do not have permission to do that. Ask an administrator for access.',
    status: 403,
  });
}

/** API-075: too many requests from one caller. */
export function rateLimited(c: ErrorContext) {
  return apiError(c, {
    code: 'too_many_requests',
    message: 'Too many requests. Wait a moment and try again.',
    status: 429,
  });
}

export const INVALID_REQUEST_MESSAGE =
  'The request is not valid. Check what you entered and try again.';

/** API-075: a schema validation failure. */
export function invalidRequest(c: ErrorContext, error: z.core.$ZodError) {
  return apiError(c, {
    code: 'invalid_request',
    message: INVALID_REQUEST_MESSAGE,
    status: 400,
    details: z.treeifyError(error),
  });
}

/** API-075: an unexpected failure, whose details are for developers only. */
export function internalError(c: ErrorContext, error?: unknown) {
  return apiError(c, {
    code: 'internal_error',
    message: 'Something went wrong on our side. Try again later.',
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
    message: 'This API version is no longer supported. Update the app to continue.',
    status: 410,
  });
}
