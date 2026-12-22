import { v4 as uuidv4 } from 'uuid';
import { replaceEmailToken, type PresenceProof } from './db';
import { generateOpaqueToken, hashOpaqueToken } from './tokens';

/**
 * Replaces the user's earlier token of this purpose. Returns null, changing nothing, when
 * `limited` and the account may not cause another email today (API-077), or when `proof` no
 * longer holds (API-020), or for a reset when `user.email` is no longer their
 * address (API-012).
 */
export async function issueEmailToken(
  db: D1Database,
  user: { id: string; email: string },
  purpose: 'email_change' | 'email_verification' | 'password_reset',
  ttlMs: number,
  { limited = false, proof }: { limited?: boolean; proof?: PresenceProof } = {},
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
      proof,
    },
    limited,
  );

  return created ? { id, token } : null;
}
