import { Context } from 'hono';
import { sendEmail } from './email';
import { issueEmailToken } from './email-tokens';
import { EMAIL_VERIFICATION_TTL_MS } from './email-domain';
import { HELP_EMAIL, renderEmailVerificationTemplate } from './email/templates';
import { apiError } from './errors';
import { Env, Variables } from '../types/bindings';
import { t } from '../generated/text';

export async function sendVerificationEmail(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  user: { id: string; email: string; name?: string | null },
  { id: tokenId, token }: { id: string; token: string },
  purpose: 'email_change' | 'email_verification' = 'email_change',
) {
  const verifyUrl = `${c.env.APP_URL}/verify-email?token=${encodeURIComponent(token)}`;
  const email = renderEmailVerificationTemplate({
    appName: c.env.APP_NAME,
    appUrl: c.env.APP_URL,
    recipientName: user.name,
    verifyUrl,
  });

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

/** API-016, API-035: the answer to correct credentials on an unverified account. */
export async function unverifiedLoginResponse(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  user: { id: string; email: string; name?: string | null },
) {
  const verificationToken = await issueEmailToken(
    c.env.DB,
    user,
    'email_verification',
    EMAIL_VERIFICATION_TTL_MS,
  );
  const sent = await sendVerificationEmail(c, user, verificationToken, 'email_verification');
  if (sent.bounce_id) {
    return apiError(c, {
      code: 'email_bounced',
      error: t('api.error.email_bounced_verification', { email: HELP_EMAIL }),
      status: 403,
    });
  }
  return apiError(c, {
    code: 'email_unverified',
    error: t('api.error.email_unverified'),
    status: 403,
  });
}
