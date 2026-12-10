import { Context, Next } from 'hono';
import { getCookie } from 'hono/cookie';
import { Env, Variables } from '../types/bindings';
import { findSessionByRefreshTokenHash } from '../lib/db';
import { assertTokenPurpose, hashOpaqueToken } from '../lib/tokens';
import { unauthorized } from '../lib/errors';

export function authenticateWebSession() {
  return async function webSessionMiddleware<P extends string>(
    c: Context<{ Bindings: Env; Variables: Variables }, P>,
    next: Next,
  ) {
    const cookieToken = getCookie(c, 'refresh_token');
    const authHeader = c.req.header('Authorization');
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;
    const refreshToken = cookieToken ?? bearerToken;
    if (!refreshToken) {
      return unauthorized(c);
    }

    try {
      assertTokenPurpose(refreshToken, 'web_session');
    } catch {
      return unauthorized(c);
    }

    const refreshTokenHash = hashOpaqueToken(refreshToken);
    const session = await findSessionByRefreshTokenHash(c.env.DB, refreshTokenHash, 'web');

    if (!session || !session.user_id || session.expires_at < Date.now()) {
      return unauthorized(c);
    }

    c.set('sub', session.user_id);
    c.set('sessionTokenHash', refreshTokenHash);
    await next();
  };
}

export function authenticateDeviceSession() {
  return async function deviceSessionMiddleware<P extends string>(
    c: Context<{ Bindings: Env; Variables: Variables }, P>,
    next: Next,
  ) {
    const authHeader = c.req.header('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return unauthorized(c);
    }

    const token = authHeader.slice(7);
    try {
      assertTokenPurpose(token, 'device_session');
    } catch {
      return unauthorized(c);
    }

    const refreshTokenHash = hashOpaqueToken(token);
    const session = await findSessionByRefreshTokenHash(c.env.DB, refreshTokenHash, 'device');

    if (!session || !session.device_id || session.expires_at < Date.now()) {
      return unauthorized(c);
    }

    c.set('sub', session.device_id);
    c.set('sessionTokenHash', refreshTokenHash);
    await next();
  };
}
