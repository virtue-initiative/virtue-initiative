import { findUserById } from './db';
import { emailPartners } from './partner-emails';
import { DnsFilterCheckChange, renderDnsFilterCheckChangedTemplate } from './email/templates';
import { Env } from '../types/bindings';

/**
 * API-020, API-030: emails every accepted watcher at once that the owner weakened their
 * DNS filter check, with the same delivery as a tamper alert. Best-effort: a failure is
 * logged and never fails the request that triggered it, and a failure for one watcher
 * does not keep the others from being emailed.
 */
export async function notifyWatchersAboutDnsFilterCheck(
  db: D1Database,
  env: Env,
  ownerId: string,
  change: DnsFilterCheckChange,
) {
  try {
    const owner = await findUserById(db, ownerId);
    if (!owner) {
      return;
    }

    await emailPartners(env, ownerId, () => ({
      ...renderDnsFilterCheckChangedTemplate({
        appName: env.APP_NAME,
        appUrl: env.APP_URL,
        ownerName: owner.name,
        ownerEmail: owner.email,
        change,
      }),
      kind: 'dns_filter_check_changed',
      related_user_id: ownerId,
      metadata: { ...change },
    }));
  } catch (err) {
    console.error('DNS filter check alert failed', err);
  }
}
