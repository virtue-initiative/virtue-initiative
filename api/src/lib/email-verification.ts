import { Context } from 'hono';
import { sendEmail, throwIfFailed } from './email';
import { issueEmailToken } from './email-tokens';
import { EMAIL_VERIFICATION_TTL_MS } from './email-domain';
import { HELP_EMAIL, renderEmailVerificationTemplate } from './email/templates';
import { apiError } from './errors';
import { Env, Variables } from '../types/bindings';

export async function sendVerificationEmail(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  user: { id: string; email: string; name?: string | null },
  { id: tokenId, token }: { id: string; token: string },
) {
  const verifyUrl = `${c.env.APP_URL}/verify-email?token=${encodeURIComponent(token)}`;
  const email = renderEmailVerificationTemplate({
    appName: c.env.APP_NAME,
    appUrl: c.env.APP_URL,
    recipientName: user.name,
    verifyUrl,
  });

  return sendEmail(c.env, {
    kind: 'email_verification',
    to: user.email,
    email,
    email_token_id: tokenId,
    metadata: { verifyUrl },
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
  const sent = throwIfFailed(await sendVerificationEmail(c, user, verificationToken));
  if (sent.bounce_id) {
    return apiError(c, {
      code: 'email_bounced',
      error: `Email to your address bounced, so we could not send a verification email. Email ${HELP_EMAIL} for help.`,
      status: 403,
    });
  }
  return apiError(c, {
    code: 'email_unverified',
    error: 'Please verify your email before logging in. A verification email has been sent.',
    status: 403,
  });
}
