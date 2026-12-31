import { TamperSeverity } from './email-domain';
import { findUserById } from './db';
import { emailPartners } from './partner-emails';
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

  // API-038: one failed send must not keep the other partners from being told.
  await emailPartners(env, input.userId, (target) => ({
    ...renderTamperAlertTemplate({
      type: input.type,
      appName: env.APP_NAME,
      severity: input.severity,
      ownerName: owner.name,
      ownerEmail: owner.email,
      deviceName: input.deviceName,
      title: input.title,
      details: input.details ?? null,
      appUrl: input.appUrl ?? env.APP_URL,
    }),
    kind: 'tamper_alert',
    related_user_id: input.userId,
    metadata: {
      email_frequency: target.settings.email_frequency,
      logId: input.logId,
      deviceName: input.deviceName,
      risk: input.risk,
      severity: input.severity,
      happenedAt: input.happenedAt,
    },
  }));
}
