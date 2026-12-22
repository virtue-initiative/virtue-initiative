import { Context, Next } from 'hono';
import { Env, Variables } from '../types/bindings';
import { rateLimited } from '../lib/errors';

/** Per signed-in device or account. Must run after an auth middleware that calls `c.set('sub', ...)`. */
export function rateLimitBySubject() {
  return async function rateLimitMiddleware<P extends string>(
    c: Context<{ Bindings: Env; Variables: Variables }, P>,
    next: Next,
  ) {
    const { success } = await c.env.RATE_LIMITER.limit({ key: c.get('sub') });
    if (!success) {
      return rateLimited(c);
    }
    await next();
  };
}

/** For routes that may be called without authentication. */
export function rateLimitByIp() {
  return async function rateLimitMiddleware<P extends string>(
    c: Context<{ Bindings: Env; Variables: Variables }, P>,
    next: Next,
  ) {
    const ip = c.req.header('CF-Connecting-IP') ?? 'unknown';
    const { success } = await c.env.RATE_LIMITER.limit({ key: `ip:${ip}` });
    if (!success) {
      return rateLimited(c);
    }
    await next();
  };
}
