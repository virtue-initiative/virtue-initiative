import { TamperSeverity } from './email-domain';
import { findUserById, listAcceptedNotificationTargetsForUser } from './db';
import { sendEmail } from './email';
import { renderTamperAlertTemplate } from './email/templates';
import { Env } from '../types/bindings';
import { getRiskRating, type RiskRating } from '../../../shared-web/risk';

const riskRatingToSeverity: Record<RiskRating, TamperSeverity> = {
  marginal: 'info',
  moderate: 'warning',
  high: 'critical',
  alert: 'critical',
};

export function riskToSeverity(risk: number | null | undefined): TamperSeverity | null {
  const rating = getRiskRating(risk);
  return rating ? riskRatingToSeverity[rating] : null;
}

export async function notifyPartnersAboutRiskLog(
  db: D1Database,
  env: Env,
  input: {
    logId: string;
    appUrl?: string;
    userId: string;
    deviceName: string;
    type: string;
    severity: TamperSeverity;
    risk: number;
    title: string;
    details?: string | null;
    happenedAt: number;
  },
) {
  const owner = await findUserById(db, input.userId);
  if (!owner) {
    return;
  }

  const targets = await listAcceptedNotificationTargetsForUser(db, input.userId);
  // API-038: one failed send must not keep the other partners from being told.
  let failure: { error: unknown } | undefined;
  for (const target of targets) {
    const email = renderTamperAlertTemplate({
      type: input.type,
      appName: env.APP_NAME,
      severity: input.severity,
      ownerName: owner.name,
      ownerEmail: owner.email,
      deviceName: input.deviceName,
      title: input.title,
      details: input.details ?? null,
      appUrl: input.appUrl ?? env.APP_URL,
    });

    try {
      await sendEmail({
        env,
        db,
        kind: 'tamper_alert',
        recipient: target.watcher_email,
        recipientEmailVerified: target.watcher_email_verified,
        subject: email.subject,
        text: email.text,
        html: email.html,
        related_user_id: input.userId,
        related_partnership_id: target.partnership_id,
        metadata: {
          email_frequency: target.settings.email_frequency,
          logId: input.logId,
          deviceName: input.deviceName,
          risk: input.risk,
          severity: input.severity,
          happenedAt: input.happenedAt,
        },
      });
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure) {
    throw failure.error;
  }
}
