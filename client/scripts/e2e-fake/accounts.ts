// A watched person and their partner for each story, new on every run.
//
// Stories cannot share an account: the web app downloads and decrypts every
// batch of the person it shows, whichever device the page is filtered to, so a
// shared account makes each story slower by every other story and earlier run.

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { d1DatabaseId, d1Raw } from '../../../scripts/cf-config';
import { deriveAccount } from '../../../scripts/seed/accounts';
import { DEV } from '../../../scripts/seed/scenario';
import { toHex } from '../../../scripts/seed/util';

export interface Pair {
  /** The person on the device, with the password `devpassword`. */
  owner: { id: string; email: string };
  /** Who watches them, with the same password. */
  partner: { email: string };
}

/**
 * Gives the partner a daily digest in `timezone`, and dates the device from when
 * the person signed in: the server dates it by its own clock, which is later
 * than the fake one, and a digest ignores days before a device existed.
 */
export async function askForDailyDigest(
  apiDir: string,
  { accounts, signedInAtMs }: { accounts: Pair; signedInAtMs: number },
  timezone: string,
) {
  await query(
    apiDir,
    `UPDATE devices SET created_at = ${signedInAtMs}
       WHERE owner = X'${accounts.owner.id.replaceAll('-', '')}';
     UPDATE users SET settings = '${JSON.stringify({ email_frequency: 'daily', timezone })}'
       WHERE email = '${accounts.partner.email}'`,
  );
}

async function query(apiDir: string, sql: string) {
  const database = await d1DatabaseId('api', 'staging', 'DB');
  const result = d1Raw('api', database, 'staging', sql, join(apiDir, '.cloudflare', 'state'));
  if (!result.ok) throw new Error(`the database query failed: ${JSON.stringify(result)}`);
}

export async function createPairs(apiDir: string, count: number): Promise<Pair[]> {
  // The password hash and keys do not depend on the email, so every account
  // can have the seeded admin's.
  const key = await deriveAccount(DEV);
  const blob = (bytes: Uint8Array | string) =>
    `X'${typeof bytes === 'string' ? bytes : toHex(bytes)}'`;
  const run = randomUUID().slice(0, 8);
  const now = Date.now();

  const statements: string[] = [];
  const addUser = (email: string) => {
    const id = randomUUID();
    statements.push(
      `INSERT INTO users (id, email, password_hash, password_salt, password_params_version,
         email_verified, pub_key, encrypted_priv_key, xwing_pub_key, encrypted_xwing_priv_key)
       VALUES (${blob(id.replaceAll('-', ''))}, '${email}', '${key.passwordHashHex}',
         ${blob(key.saltHex)}, 'argon2id-v1', 1, ${blob(key.pubKey)},
         ${blob(key.encryptedPrivKeyHex)}, ${blob(key.xwing!.pubKey)},
         ${blob(key.xwing!.encryptedPrivKeyHex)})`,
    );
    return { id, email };
  };

  const pairs = Array.from({ length: count }, (_, i) => {
    const owner = addUser(`owner-${run}-${i}@e2e.test`);
    const partner = addUser(`partner-${run}-${i}@e2e.test`);
    statements.push(
      `INSERT INTO partners (id, watching_user_id, watcher_user_id, watcher_email, status,
         created_at, updated_at, accepted_at)
       VALUES (${blob(randomUUID().replaceAll('-', ''))}, ${blob(owner.id.replaceAll('-', ''))},
         ${blob(partner.id.replaceAll('-', ''))}, '${partner.email}', 'accepted',
         ${now}, ${now}, ${now})`,
    );
    return { owner, partner };
  });

  // D1 limits how long one request may be.
  for (let start = 0; start < statements.length; start += 10) {
    await query(apiDir, statements.slice(start, start + 10).join(';\n'));
  }
  return pairs;
}
