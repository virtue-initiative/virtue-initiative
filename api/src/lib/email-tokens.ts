import { v4 as uuidv4 } from 'uuid';
import { createEmailToken, invalidateEmailTokens } from './db';
import { generateOpaqueToken, hashOpaqueToken } from './tokens';

type Purpose = 'email_change' | 'email_verification' | 'password_reset';
interface IssuedToken {
  id: string;
  token: string;
}

export function issueEmailToken(
  db: D1Database,
  user: { id: string; email: string },
  purpose: 'email_verification',
  ttlMs: number,
): Promise<IssuedToken>;
/**
 * Returns null if `passwordHash` is no longer the user's password (API-020), or for a reset if
 * `user.email` is no longer their address (API-012).
 */
export function issueEmailToken(
  db: D1Database,
  user: { id: string; email: string },
  purpose: Purpose,
  ttlMs: number,
  passwordHash?: string,
): Promise<IssuedToken | null>;
export async function issueEmailToken(
  db: D1Database,
  user: { id: string; email: string },
  purpose: Purpose,
  ttlMs: number,
  passwordHash?: string,
) {
  await invalidateEmailTokens(db, user.id, purpose);
  const token = generateOpaqueToken(purpose);
  const id = uuidv4();
  const now = Date.now();

  const created = await createEmailToken(db, {
    id,
    user_id: user.id,
    email: user.email,
    purpose,
    token_hash: hashOpaqueToken(token),
    expires_at: now + ttlMs,
    created_at: now,
    password_hash: passwordHash,
  });

  return created ? { id, token } : null;
}
