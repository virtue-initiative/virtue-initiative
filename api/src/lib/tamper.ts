import { v4 as uuidv4 } from 'uuid';
import { TamperSeverity } from './email-domain';
import { claimScreenshotAlert, deleteEmailTokenById, findUserById } from './db';
import { emailPartners, type PartnerEmail, type PartnerTarget } from './partner-emails';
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

// API-038: each watcher gets at most one screenshot alert per device in this time.
const SCREENSHOT_ALERT_INTERVAL_MS = 10 * 60 * 1000;

export async function notifyPartnersAboutRiskLog(
  db: D1Database,
  env: Env,
  input: {
    logId: string;
    appUrl?: string;
    userId: string;
    deviceId: string;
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

  const compose = (target: PartnerTarget): PartnerEmail => ({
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
  });

  // API-038: claimed before sending, so that two uploads at once can't both send.
  const claimScreenshot = async (target: PartnerTarget) => {
    const id = uuidv4();
    const claimed = await claimScreenshotAlert(db, {
      id,
      device_id: input.deviceId,
      target,
      now: Date.now(),
      interval_ms: SCREENSHOT_ALERT_INTERVAL_MS,
    });
    return claimed ? () => deleteEmailTokenById(db, id) : null;
  };

  // API-038: one failed send must not keep the other partners from being told.
  await emailPartners(env, input.userId, compose, {
    claim: input.type === 'screenshot' ? claimScreenshot : undefined,
  });
}
