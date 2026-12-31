import { listAcceptedNotificationTargetsForUser } from './db';
import { sendEmail } from './email';
import { Env } from '../types/bindings';

export type PartnerTarget = Awaited<
  ReturnType<typeof listAcceptedNotificationTargetsForUser>
>[number];

/** What a caller chooses for each partner. The helper fills in who the email goes to. */
type PartnerEmail = Omit<
  Parameters<typeof sendEmail>[0],
  'env' | 'db' | 'recipient' | 'recipientEmailVerified' | 'related_partnership_id'
>;

/**
 * Emails every accepted watcher of `userId` who gets email, one at a time. Every one is
 * tried even if an earlier send fails; each failure is logged and the first is then thrown.
 * Unverified watchers are skipped unless `compose` sets `allowUnverified`.
 * Pass `targets` if they had to be read earlier, such as before the account was deleted.
 */
export async function emailPartners(
  env: Env,
  userId: string,
  compose: (target: PartnerTarget) => PartnerEmail,
  targets?: PartnerTarget[],
) {
  let failure: { error: unknown } | undefined;
  for (const target of targets ?? (await listAcceptedNotificationTargetsForUser(env.DB, userId))) {
    try {
      await sendEmail({
        ...compose(target),
        env,
        db: env.DB,
        recipient: target.watcher_email,
        recipientEmailVerified: target.watcher_email_verified,
        related_partnership_id: target.partnership_id,
      });
    } catch (error) {
      console.error('partner email failed', error);
      failure ??= { error };
    }
  }
  if (failure) {
    throw failure.error;
  }
}
