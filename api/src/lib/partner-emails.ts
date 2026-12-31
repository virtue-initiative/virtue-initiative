import { listAcceptedNotificationTargetsForUser } from './db';
import { sendEmail } from './email';
import { Env } from '../types/bindings';

export type PartnerTarget = Awaited<
  ReturnType<typeof listAcceptedNotificationTargetsForUser>
>[number];

/** What a caller chooses for each partner. The helper fills in who the email goes to. */
type PartnerEmail = Omit<Parameters<typeof sendEmail>[1], 'to' | 'recipientEmailVerified'>;

/**
 * Emails every accepted watcher of `userId` who gets email, one at a time. A failed send
 * does not stop the others.
 * Pass `targets` if they had to be read earlier, such as before the account was deleted.
 */
export async function emailPartners(
  env: Env,
  userId: string,
  compose: (target: PartnerTarget) => PartnerEmail,
  targets?: PartnerTarget[],
) {
  for (const target of targets ?? (await listAcceptedNotificationTargetsForUser(env.DB, userId))) {
    await sendEmail(env, {
      ...compose(target),
      to: target.watcher_email,
      recipientEmailVerified: target.watcher_email_verified,
    });
  }
}
