import { Context, Next } from 'hono';
import { getCookie } from 'hono/cookie';
import { Env, Variables } from '../types/bindings';
import { findSessionByRefreshTokenHash } from '../lib/db';
import { hasTokenPurpose, hashOpaqueToken } from '../lib/tokens';
import { invalidSession } from '../lib/errors';

type AuthContext<P extends string = string> = Context<{ Bindings: Env; Variables: Variables }, P>;

/** The token in the `Authorization: Bearer` header, if there is one. */
export function bearerToken(c: AuthContext) {
  const authHeader = c.req.header('Authorization');
  return authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;
}

/**
 * The live session for a refresh token of the given kind: its user (web) or device (device) ID and
 * the token's hash. Null when the token has another kind's prefix, is unknown or has expired.
 */
export async function findSession(db: D1Database, token: string, kind: 'web' | 'device') {
  if (!hasTokenPurpose(token, kind === 'web' ? 'web_session' : 'device_session')) {
    return null;
  }
  const tokenHash = hashOpaqueToken(token);
  const session = await findSessionByRefreshTokenHash(db, tokenHash, kind);
  const id = kind === 'web' ? session?.user_id : session?.device_id;
  if (!session || !id || session.expires_at < Date.now()) {
    return null;
  }
  return { id, tokenHash };
}

export function authenticateWebSession() {
  return async function webSessionMiddleware<P extends string>(c: AuthContext<P>, next: Next) {
    const refreshToken = getCookie(c, 'refresh_token') ?? bearerToken(c);
    const session = refreshToken && (await findSession(c.env.DB, refreshToken, 'web'));
    if (!session) {
      return invalidSession(c);
    }

    c.set('sub', session.id);
    c.set('sessionTokenHash', session.tokenHash);
    await next();
  };
}

export function authenticateDeviceSession() {
  return async function deviceSessionMiddleware<P extends string>(c: AuthContext<P>, next: Next) {
    const token = bearerToken(c);
    const session = token && (await findSession(c.env.DB, token, 'device'));
    if (!session) {
      return invalidSession(c);
    }

    c.set('sub', session.id);
    c.set('sessionTokenHash', session.tokenHash);
    await next();
  };
}
