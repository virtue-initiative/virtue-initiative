import { v4 as uuidv4 } from 'uuid';
import { createEmailToken, invalidateEmailTokens } from './db';
import { generateOpaqueToken, hashOpaqueToken } from './tokens';

/**
 * Replaces the user's earlier token of this purpose. Returns null, changing nothing, when
 * `limited` and the account may not cause another email today (API-077).
 */
export async function issueEmailToken(
  db: D1Database,
  user: { id: string; email: string },
  purpose: 'email_change' | 'email_verification' | 'password_reset',
  ttlMs: number,
  limited = false,
) {
  const token = generateOpaqueToken(purpose);
  const id = uuidv4();
  const now = Date.now();

  const created = await createEmailToken(
    db,
    {
      id,
      user_id: user.id,
      email: user.email,
      purpose,
      token_hash: hashOpaqueToken(token),
      expires_at: now + ttlMs,
      created_at: now,
    },
    limited,
  );
  if (!created) return null;
  await invalidateEmailTokens(db, user.id, purpose, id);

  return { id, token };
}
