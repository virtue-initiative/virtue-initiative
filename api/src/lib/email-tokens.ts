import { v4 as uuidv4 } from 'uuid';
import { replaceEmailToken } from './db';
import { generateOpaqueToken, hashOpaqueToken } from './tokens';

/**
 * Replaces the user's earlier token of this purpose. Returns null, changing nothing, when
 * `limited` and the account may not cause another email today (API-077), or when `passwordHash` is
 * no longer the user's password (API-020), or for a reset when `user.email` is no longer their
 * address (API-012).
 */
export async function issueEmailToken(
  db: D1Database,
  user: { id: string; email: string },
  purpose: 'email_change' | 'email_verification' | 'password_reset',
  ttlMs: number,
  { limited = false, passwordHash }: { limited?: boolean; passwordHash?: string } = {},
) {
  const token = generateOpaqueToken(purpose);
  const id = uuidv4();
  const now = Date.now();

  const created = await replaceEmailToken(
    db,
    {
      id,
      user_id: user.id,
      email: user.email,
      purpose,
      token_hash: hashOpaqueToken(token),
      expires_at: now + ttlMs,
      created_at: now,
      password_hash: passwordHash,
    },
    limited,
  );

  return created ? { id, token } : null;
}
