import { listAcceptedNotificationTargetsForUser, listIncomingPartners } from './db';
import { sendEmail } from './email';
import { emailPartners } from './partner-emails';
import { renderAccountDeletedTemplate, renderPartnerRemovedTemplate } from './email/templates';
import { Env } from '../types/bindings';

/**
 * API-021: reads who to tell about an account deletion while its partnerships still exist,
 * and returns the function that emails them. Call that only once the account is deleted.
 * One failed email does not stop the others.
 */
export async function prepareAccountDeletedEmails(
  env: Env,
  user: { id: string; email: string; name?: string | null },
) {
  const [watchers, partnerships] = await Promise.all([
    listAcceptedNotificationTargetsForUser(env.DB, user.id),
    listIncomingPartners(env.DB, user.id),
  ]);
  const base = { appName: env.APP_NAME, appUrl: env.APP_URL };

  const sends = [
    // The same delivery rules as the sign-out email (API-037).
    () =>
      emailPartners(
        env,
        user.id,
        (watcher) => ({
          kind: 'account_deleted',
          email: renderAccountDeletedTemplate({
            ...base,
            recipientName: watcher.watcher_name,
            ownerName: user.name,
            ownerEmail: user.email,
          }),
        }),
        { targets: watchers },
      ),
    // The people this account monitored hear what they would if it removed itself (API-027).
    ...partnerships
      .filter((partnership) => partnership.status === 'accepted')
      .map((partnership) => () => {
        const email = renderPartnerRemovedTemplate({
          ...base,
          recipientName: partnership.watching_user_name,
          otherName: user.name,
          otherEmail: user.email,
          forOwner: true,
        });
        return sendEmail(env, {
          kind: 'partner_removed',
          to: partnership.watching_user_email,
          email,
        });
      }),
  ];

  return async () => {
    for (const send of sends) {
      await send();
    }
  };
}
