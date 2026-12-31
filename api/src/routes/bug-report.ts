import { Context, Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import { rateLimitByIp } from '../middleware/rate-limit';
import { validateZ } from '../middleware/validation';
import { findDeviceById, findUserById } from '../lib/db';
import { bearerToken, findSession } from '../middleware/auth';
import {
  renderBugReportConfirmationTemplate,
  renderBugReportTemplate,
} from '../lib/email/templates';
import { sendEmail, throwIfFailed } from '../lib/email';
import { jsonField } from '../lib/form-validation';
import { bugReportSchema } from '../../../shared-web/types';
import { Env, Variables } from '../types/bindings';

const bugReport = new Hono<{ Bindings: Env; Variables: Variables }>();

// SES's Simple-content attachment limit tracks its ~10MB total-message quota;
// stay comfortably under that once the text/HTML body and MIME overhead are added.
const MAX_LOG_ATTACHMENT_BYTES = 8 * 1024 * 1024;

const bugReportFormSchema = z.object({
  metadata: jsonField(bugReportSchema, 'metadata'),
  log_file: z
    .instanceof(File)
    .refine((file) => file.size <= MAX_LOG_ATTACHMENT_BYTES, {
      message: `log_file exceeds the ${MAX_LOG_ATTACHMENT_BYTES} byte limit`,
    })
    .optional(),
});

type ReporterIdentity =
  | { kind: 'user'; id: string; email?: string }
  | { kind: 'device'; id: string; name?: string; platform?: string; ownerEmail?: string };

/** Best-effort auth: reports are accepted with or without a token, so failures here just mean "anonymous". */
async function resolveReporterIdentity(
  c: Context<{ Bindings: Env; Variables: Variables }>,
): Promise<ReporterIdentity | null> {
  const token = getCookie(c, 'refresh_token') ?? bearerToken(c);
  if (!token) return null;

  try {
    const webSession = await findSession(c.env.DB, token, 'web');
    if (webSession) {
      const user = await findUserById(c.env.DB, webSession.id);
      return { kind: 'user', id: webSession.id, email: user?.email };
    }

    const deviceSession = await findSession(c.env.DB, token, 'device');
    if (deviceSession) {
      const device = await findDeviceById(c.env.DB, deviceSession.id);
      const owner = device?.owner ? await findUserById(c.env.DB, device.owner) : undefined;
      return {
        kind: 'device',
        id: deviceSession.id,
        name: device?.name,
        platform: device?.platform,
        ownerEmail: owner?.email,
      };
    }
  } catch {
    // Treat the report as anonymous.
  }

  return null;
}

bugReport.post(
  '/bug-report',
  rateLimitByIp(),
  validateZ('form', bugReportFormSchema),
  async (c) => {
    const { metadata: body, log_file: logFile } = c.req.valid('form');
    const identity = await resolveReporterIdentity(c);

    const reporter =
      identity?.kind === 'user'
        ? `User ${identity.email ?? identity.id}`
        : identity?.kind === 'device'
          ? `Device "${identity.name ?? identity.id}" (${identity.platform ?? 'unknown platform'})` +
            (identity.ownerEmail ? ` owned by ${identity.ownerEmail}` : '')
          : 'Anonymous (no session)';

    const identityEmail =
      identity?.kind === 'user'
        ? identity.email
        : identity?.kind === 'device'
          ? identity.ownerEmail
          : undefined;
    const contactEmail = body.contact_email ?? identityEmail;

    // The client MAY supply richer platform_details (e.g. the Linux client sends
    // kernel/os-release info); when it doesn't, fall back to the User-Agent the
    // request itself carried, which is the best a browser can offer.
    const platformDetails = body.platform_details ?? c.req.header('User-Agent') ?? undefined;

    const template = renderBugReportTemplate({
      message: body.message,
      contactEmail,
      reporter,
      platform: body.platform ?? (identity?.kind === 'device' ? identity.platform : undefined),
      appVersion: body.app_version,
      platformDetails,
      page: body.page,
      hasLogAttachment: Boolean(logFile),
    });

    const attachments = logFile
      ? [
          {
            fileName: 'recent-logs.txt',
            contentType: 'text/plain',
            data: new Uint8Array(await logFile.arrayBuffer()),
          },
        ]
      : undefined;

    throwIfFailed(
      await sendEmail(c.env, {
        kind: 'bug_report',
        to: c.env.BUG_REPORT_EMAIL,
        email: template,
        replyTo: contactEmail,
        attachments,
      }),
    );

    if (contactEmail) {
      // API-042: the report itself is already delivered, so a failed
      // confirmation is not surfaced to the reporter.
      const confirmation = renderBugReportConfirmationTemplate({
        appName: c.env.APP_NAME,
        appUrl: c.env.APP_URL,
      });
      await sendEmail(c.env, {
        kind: 'bug_report_confirmation',
        to: contactEmail,
        email: confirmation,
        replyTo: c.env.BUG_REPORT_EMAIL,
      });
    }

    return c.body(null, 204);
  },
);

export default bugReport;
