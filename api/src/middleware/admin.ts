import { Context, Next } from 'hono';
import { Env, Variables } from '../types/bindings';
import { isAdmin } from '../lib/db';
import { forbidden } from '../lib/errors';

// api/SPEC.md API-051: runs after authenticateWebSession(); non-admins get 403.
export function requireAdmin() {
  return async function adminMiddleware<P extends string>(
    c: Context<{ Bindings: Env; Variables: Variables }, P>,
    next: Next,
  ) {
    if (!(await isAdmin(c.env.DB, c.get('sub')))) {
      return forbidden(c);
    }
    await next();
  };
}
