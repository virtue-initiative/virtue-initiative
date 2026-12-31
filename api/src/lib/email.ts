import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { EmailKind } from './email-domain';
import { findPermanentEmailBounce, findUserByEmail, setEmailTokenBounce } from './db';
import { Env } from '../types/bindings';
import { oneLine } from '../../../shared-web/text';

export interface EmailContent {
  subject: string;
  text: string;
  html: string;
}

export interface EmailAttachment {
  fileName: string;
  contentType: string;
  data: Uint8Array;
}

export interface MockEmailDelivery {
  kind: EmailKind;
  recipient_email: string;
  subject: string;
  text: string;
  html: string;
  status: 'sent';
  metadata: string;
  attachmentFileNames: string[];
  configurationSet?: string;
}

interface SendEmailInput {
  to: string;
  kind: EmailKind;
  email: EmailContent;
  // The email token this message carries, if any. Lets a bounce be recorded
  // against that token (API-056).
  email_token_id?: string;
  // The link or token the message carries, which log mode records for tests.
  metadata?: Record<string, string>;
  replyTo?: string;
  attachments?: EmailAttachment[];
  // SES configuration set to send through instead of the identity's default.
  configurationSet?: string;
  // Pass this when the caller already looked up the recipient (e.g. a fan-out
  // over rows from a single batch query) to avoid a redundant per-call
  // findUserByEmail lookup here.
  recipientEmailVerified?: number;
  // Likewise for the recipient's latest permanent bounce, or null for none.
  recipientPermanentBounce?: { id: string } | null;
}

let sesClient: SESv2Client | null = null;
const mockEmailOutbox: MockEmailDelivery[] = [];
const FROM_DISPLAY_NAME = 'The Virtue Initiative';
// SES message tag carrying the email token id, echoed back in bounce events.
export const EMAIL_TOKEN_TAG = 'email_token_id';

export interface SendEmailResult {
  status: 'sent' | 'skipped' | 'failed';
  // Set when the email was skipped because the recipient has a permanent bounce.
  bounce_id?: string;
  // Set when the send failed.
  error?: unknown;
}

// Whether each kind of email goes to an address whose account has not verified it.
const SENT_TO_UNVERIFIED: Record<EmailKind, boolean> = {
  email_verification: true,
  password_reset: false,
  password_changed: false,
  email_change_requested: false,
  partner_invite: true,
  partner_accepted: false,
  partner_removed: false,
  account_deleted: true,
  device_deleted: true,
  device_logout: true,
  device_signed_back_in: true,
  tamper_alert: false,
  locked_password_accessed: false,
  dns_filter_check_changed: false,
  daily_digest: false,
  weekly_digest: false,
  account_exists_notice: false,
  email_in_use_notice: false,
  bug_report: true,
  bug_report_confirmation: false,
  newsletter_confirmation: true,
};

/** For a caller whose request must fail when its email could not be sent. */
export function throwIfFailed(result: SendEmailResult) {
  if (result.status === 'failed') {
    throw result.error;
  }
  return result;
}

function withDisplayName(fromEmail: string) {
  return fromEmail.includes('<') ? fromEmail : `${FROM_DISPLAY_NAME} <${fromEmail}>`;
}

function getSesClient(env: Env) {
  if (!sesClient) {
    sesClient = new SESv2Client({
      region: env.AWS_SES_REGION,
      credentials: {
        accessKeyId: env.AWS_ACCESS_KEY_ID,
        secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
      },
    });
    // API-067: the SDK only retries 500, 502, 503 and 504. When the connection
    // to SES fails, Cloudflare answers a Worker's fetch with a 520-style status
    // and a plain-text body, which the SDK reports as a JSON parse error and
    // does not retry. Marking every 5xx retryable lets the SDK's own retry
    // middleware, which wraps this one, try again with backoff.
    sesClient.middlewareStack.add(
      (next) => async (args) => {
        try {
          return await next(args);
        } catch (error) {
          markServerErrorRetryable(error);
          throw error;
        }
      },
      { step: 'finalizeRequest', priority: 'low', name: 'retryAnyServerError' },
    );
  }

  return sesClient;
}

function markServerErrorRetryable(error: unknown) {
  if (typeof error !== 'object' || error === null) return;
  const sdkError = error as {
    $metadata?: { httpStatusCode?: number };
    $retryable?: unknown;
  };
  const status = sdkError.$metadata?.httpStatusCode;
  if (status !== undefined && status >= 500 && status <= 599 && !sdkError.$retryable) {
    sdkError.$retryable = {};
  }
}

/** Never throws: a failed send is logged here and returned as `failed`. */
export async function sendEmail(env: Env, input: SendEmailInput): Promise<SendEmailResult> {
  try {
    return await deliver(env, input);
  } catch (error) {
    console.error('email delivery failed', { kind: input.kind, recipient: input.to, error });
    return { status: 'failed', error };
  }
}

async function deliver(env: Env, input: SendEmailInput): Promise<SendEmailResult> {
  // API-077: SES rejects a subject with a line break or other control character.
  const subject = oneLine(input.email.subject, 250);
  const { text, html } = input.email;

  // API-056: never send to an address with a permanent bounce.
  const bounce =
    input.recipientPermanentBounce !== undefined
      ? input.recipientPermanentBounce
      : await findPermanentEmailBounce(env.DB, input.to);
  if (bounce) {
    if (input.email_token_id) {
      await setEmailTokenBounce(env.DB, {
        token_id: input.email_token_id,
        bounce_id: bounce.id,
      });
    }
    console.info('email delivery skipped for permanently bounced recipient', {
      kind: input.kind,
      recipient: input.to,
      subject,
    });
    return { status: 'skipped', bounce_id: bounce.id };
  }

  const recipientEmailVerified =
    input.recipientEmailVerified ?? (await findUserByEmail(env.DB, input.to))?.email_verified;
  if (
    !SENT_TO_UNVERIFIED[input.kind] &&
    recipientEmailVerified !== undefined &&
    recipientEmailVerified !== 1
  ) {
    console.info('email delivery skipped for unverified recipient', {
      kind: input.kind,
      recipient: input.to,
      subject,
    });
    return { status: 'skipped' };
  }

  const attachmentFileNames = (input.attachments ?? []).map((a) => a.fileName);

  if (env.EMAIL_DELIVERY_MODE === 'log') {
    console.info('email delivery logged', {
      kind: input.kind,
      recipient: input.to,
      replyTo: input.replyTo,
      subject,
      text,
      html,
      metadata: input.metadata ?? {},
      attachmentFileNames,
    });
    mockEmailOutbox.push({
      kind: input.kind,
      recipient_email: input.to,
      subject,
      text,
      html,
      status: 'sent',
      metadata: JSON.stringify(input.metadata ?? {}),
      attachmentFileNames,
      configurationSet: input.configurationSet,
    });
    return { status: 'sent' };
  }

  await getSesClient(env).send(
    new SendEmailCommand({
      FromEmailAddress: withDisplayName(env.AWS_SES_FROM_EMAIL),
      Destination: { ToAddresses: [input.to] },
      ReplyToAddresses: input.replyTo ? [input.replyTo] : undefined,
      ConfigurationSetName: input.configurationSet,
      EmailTags: input.email_token_id
        ? [{ Name: EMAIL_TOKEN_TAG, Value: input.email_token_id }]
        : undefined,
      Content: {
        Simple: {
          Subject: { Data: subject },
          Body: {
            Text: { Data: text },
            Html: { Data: html },
          },
          Attachments: input.attachments?.map((a) => ({
            FileName: a.fileName,
            ContentType: a.contentType,
            RawContent: a.data,
          })),
        },
      },
    }),
  );

  return { status: 'sent' };
}

export function listMockEmailDeliveries() {
  return [...mockEmailOutbox];
}

export function clearMockEmailDeliveries() {
  mockEmailOutbox.length = 0;
}
