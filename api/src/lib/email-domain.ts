import { emailFrequencies, emailFrequencySchema } from '../../../shared-web/types';
import type { EmailFrequency } from '../../../shared-web/types';

export { emailFrequencies, emailFrequencySchema };
export type { EmailFrequency };

export const emailTokenPurposes = [
  'email_change',
  'email_verification',
  'password_reset',
  'partner_invite',
] as const;

export type EmailTokenPurpose = (typeof emailTokenPurposes)[number];

export const tamperSeverities = ['info', 'warning', 'critical'] as const;

export type TamperSeverity = (typeof tamperSeverities)[number];

export type DigestFrequency = Extract<(typeof emailFrequencies)[number], 'daily' | 'weekly'>;

export const emailKinds = [
  'email_verification',
  'password_reset',
  'password_changed',
  'partner_invite',
  'partner_accepted',
  'partner_removed',
  'device_deleted',
  'device_logout',
  'device_signed_back_in',
  'tamper_alert',
  'locked_password_accessed',
  'dns_filter_check_changed',
  'daily_digest',
  'weekly_digest',
  'account_exists_notice',
  'email_in_use_notice',
  'bug_report',
  'bug_report_confirmation',
  'newsletter_confirmation',
] as const;

export type EmailKind = (typeof emailKinds)[number];

export const EMAIL_VERIFICATION_TTL_MS = 1000 * 60 * 60 * 24;
export const PASSWORD_RESET_TTL_MS = 1000 * 60 * 60;
export const PARTNER_INVITE_TTL_MS = 1000 * 60 * 60 * 24 * 7;
