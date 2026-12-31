import { listAcceptedNotificationTargetsForUser } from './db';
import { sendEmail } from './email';
import { Env } from '../types/bindings';

export type PartnerTarget = Awaited<
  ReturnType<typeof listAcceptedNotificationTargetsForUser>
>[number];

/** What a caller chooses for each partner. The helper fills in who the email goes to. */
export type PartnerEmail = Omit<Parameters<typeof sendEmail>[1], 'to' | 'recipientEmailVerified'>;

/**
 * Emails every accepted watcher of `userId` who gets email, one at a time. A failed send
 * does not stop the others.
 * Pass `targets` if they had to be read earlier, such as before the account was deleted.
 * Pass `claim` to limit who gets this email: it returns null to skip a partner, or a function
 * that gives the claim back, which is called if the send is skipped or fails.
 */
export async function emailPartners(
  env: Env,
  userId: string,
  compose: (target: PartnerTarget) => PartnerEmail,
  {
    targets,
    claim,
  }: {
    targets?: PartnerTarget[];
    claim?: (target: PartnerTarget) => Promise<(() => Promise<unknown>) | null>;
  } = {},
) {
  for (const target of targets ?? (await listAcceptedNotificationTargetsForUser(env.DB, userId))) {
    let release: (() => Promise<unknown>) | undefined;
    if (claim) {
      try {
        const claimed = await claim(target);
        if (!claimed) continue;
        release = claimed;
      } catch (error) {
        console.error('partner email not claimed', error);
        continue;
      }
    }
    const result = await sendEmail(env, {
      ...compose(target),
      to: target.watcher_email,
      recipientEmailVerified: target.watcher_email_verified,
    });
    if (result.status !== 'sent') {
      await release?.().catch((error) => console.error('claim not released', error));
    }
  }
}
