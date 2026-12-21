import { Context } from 'hono';
import { confirmUserEmail, deleteEmailBouncesByEmail } from './db';
import { sendEmail } from './email';
import { issueEmailToken } from './email-tokens';
import { EMAIL_CONFIRMATION_TTL_MS } from './email-domain';
import {
  renderEmailConfirmationTemplate,
  renderEmailVerificationTemplate,
} from './email/templates';
import { addConfirmedNewsletterSignup, requestLocation } from './newsletter';
import { Env, Variables } from '../types/bindings';

type Recipient = { id: string; email: string; name?: string | null };

/** Emails the link for an email token; `purpose` is the token's own. */
export async function sendVerificationEmail(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  user: Recipient,
  { id: tokenId, token }: { id: string; token: string },
  purpose: 'email_change' | 'email_verification' = 'email_change',
) {
  const verifyUrl = `${c.env.APP_URL}/verify-email?token=${encodeURIComponent(token)}`;
  const fields = { appName: c.env.APP_NAME, appUrl: c.env.APP_URL, verifyUrl };
  const email =
    purpose === 'email_change'
      ? renderEmailVerificationTemplate({ ...fields, recipientName: user.name })
      : renderEmailConfirmationTemplate(fields);

  return sendEmail({
    env: c.env,
    db: c.env.DB,
    kind: 'email_verification',
    recipient: user.email,
    subject: email.subject,
    text: email.text,
    html: email.html,
    related_user_id: user.id,
    email_token_id: tokenId,
    metadata: { purpose, verifyUrl },
  });
}

/**
 * API-078: emails an unconfirmed account its confirmation link, which replaces any earlier one.
 * Returns null, sending nothing, when the account has reached its daily limit (API-077).
 */
export async function sendConfirmationEmail(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  user: { id: string; email: string },
) {
  const token = await issueEmailToken(
    c.env.DB,
    user,
    'email_verification',
    EMAIL_CONFIRMATION_TTL_MS,
    { limited: true },
  );
  return token && sendVerificationEmail(c, user, token, 'email_verification');
}

/**
 * API-077: `email` was proven to reach the account's owner. Returns false, changing nothing, if
 * the account has another address by now.
 */
export async function confirmEmail(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  userId: string,
  email: string,
): Promise<boolean> {
  const confirmed = await confirmUserEmail(c.env.DB, userId, email);
  if (!confirmed) return false;
  // API-056: the address receives mail.
  await deleteEmailBouncesByEmail(c.env.DB, email);
  if (confirmed.newsletterPending) {
    await addConfirmedNewsletterSignup(c.env, email, requestLocation(c.req.raw));
  }
  return true;
}
