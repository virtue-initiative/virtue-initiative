import { getRiskLevel } from '@virtueinitiative/shared-web/risk';
import type { FeedLog } from '../Logs/types';
import { t } from '../../generated/text';

export type ReportPeriod = 'day' | 'week';

export interface ReportWindow {
  start: number;
  end: number;
  /** First day in the window, as YYYY-MM-DD in local time. */
  firstDate: string;
}

/** Local-time YYYY-MM-DD (unlike toISOString, which is UTC). */
export function toDateString(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(d.getFullYear()).padStart(4, '0')}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function parseDateString(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const result = new Date(2000, 0, 1);
  // setFullYear, unlike the Date constructor, keeps years 0-99 as written.
  result.setFullYear(y, m - 1, d);
  result.setHours(0, 0, 0, 0);
  return result;
}

/** True for a YYYY-MM-DD that names a real calendar day (not 2026-02-30). */
export function isRealDateString(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && toDateString(parseDateString(date)) === date;
}

export function shiftDateString(date: string, days: number): string {
  const d = parseDateString(date);
  d.setDate(d.getDate() + days);
  return toDateString(d);
}

/** A day report covers `date`; a week report covers the seven days ending on `date`. */
export function reportWindow(period: ReportPeriod, date: string): ReportWindow {
  const firstDate = period === 'week' ? shiftDateString(date, -6) : date;
  const end = parseDateString(date);
  end.setDate(end.getDate() + 1);
  return {
    start: parseDateString(firstDate).getTime(),
    end: end.getTime() - 1,
    firstDate,
  };
}

export interface RiskGroup {
  /** Flagged events other than screenshots (monitoring stopped, missed captures…). */
  alerts: FeedLog[];
  screenshots: FeedLog[];
}

export interface Report {
  high: RiskGroup;
  medium: RiskGroup;
  /** Every screenshot captured in the window, flagged or not. */
  screenshotCount: number;
  /** Captures an app blocked (CORE-038), flagged or not. */
  protectedCount: number;
  /**
   * Screenshots, captures skipped because the screen hadn't changed and captures
   * an app blocked. Zero
   * means the window has no screen activity to report on at all.
   */
  captureCount: number;
}

export function isScreenshot(log: FeedLog): boolean {
  return log.type === 'screenshot';
}

/** A capture the client skipped because the screen looked the same as the last one. */
function isUnchangedScreenSkip(log: FeedLog): boolean {
  return log.type === 'screenshot_skipped' && log.data?.reason === 'static_screen';
}

// Most concerning first; ties go to the most recent.
function byConcern(a: FeedLog, b: FeedLog): number {
  return (b.risk ?? 0) - (a.risk ?? 0) || b.ts - a.ts;
}

/** Buckets a window's logs by concern level, the way the report presents them. */
export function buildReport(logs: FeedLog[], window: ReportWindow): Report {
  const report: Report = {
    high: { alerts: [], screenshots: [] },
    medium: { alerts: [], screenshots: [] },
    screenshotCount: 0,
    protectedCount: 0,
    captureCount: 0,
  };

  for (const log of logs) {
    if (log.ts < window.start || log.ts > window.end) continue;
    if (isScreenshot(log)) report.screenshotCount++;
    const isProtected = log.type === 'protected_screen';
    if (isProtected) report.protectedCount++;
    if (isScreenshot(log) || isUnchangedScreenSkip(log) || isProtected) report.captureCount++;

    const level = getRiskLevel(log.risk);
    const group =
      level === 'alert' || level === 'high'
        ? report.high
        : level === 'medium'
          ? report.medium
          : null;
    if (!group) continue;
    (isScreenshot(log) ? group.screenshots : group.alerts).push(log);
  }

  for (const group of [report.high, report.medium]) {
    group.alerts.sort(byConcern);
    group.screenshots.sort(byConcern);
  }
  return report;
}

function minutesLabel(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return t('web.report.duration_minutes', { count: minutes });
  const hours = Math.round(minutes / 6) / 10;
  return t('web.report.duration_hours', { count: hours });
}

/**
 * Plain-language context for a flagged alert: what it means and why a partner
 * might want to ask about it. `allLogs` lets a "monitoring stopped" alert say
 * when monitoring came back on. `periodEnded` is true when the report's window
 * is over: `allLogs` then stops at its end, so a missing restart only means
 * monitoring wasn't back on before then, not that it's still off now.
 */
export function explainAlert(
  log: FeedLog,
  allLogs: FeedLog[],
  { periodEnded = false }: { periodEnded?: boolean } = {},
): string {
  const data = log.data ?? {};
  switch (log.type) {
    case 'user_stop': {
      const resumed = allLogs
        .filter((l) => l.type === 'user_start' && l.device_id === log.device_id && l.ts > log.ts)
        .sort((a, b) => a.ts - b.ts)[0];
      if (resumed) {
        return t('web.report.explain_off_resumed', {
          duration: minutesLabel(resumed.ts - log.ts),
        });
      }
      return periodEnded ? t('web.report.explain_off_ended') : t('web.report.explain_off_ongoing');
    }
    case 'repeated_restarts': {
      const count = typeof data.count === 'number' ? data.count : null;
      const window = typeof data.window_ms === 'number' ? data.window_ms : null;
      if (!window) {
        return count
          ? t('web.report.explain_restarts_count', { times: count })
          : t('web.report.explain_restarts');
      }
      const duration = minutesLabel(window);
      return count
        ? t('web.report.explain_restarts_count_within', { times: count, duration })
        : t('web.report.explain_restarts_within', { duration });
    }
    case 'screenshot_missed':
      return t('web.report.explain_screenshot_missed');
    case 'capture_failed':
      return t('web.report.explain_capture_failed');
    case 'protected_screen':
      return t('web.report.explain_protected_screen');
    case 'dns_filter_inactive':
      return typeof data.domain === 'string' && data.domain
        ? t('web.report.explain_dns_off_domain', { domain: data.domain })
        : t('web.report.explain_dns_off');
    case 'dns_filter_check_removed':
      return typeof data.domain === 'string' && data.domain
        ? t('web.report.explain_dns_removed_domain', { domain: data.domain })
        : t('web.report.explain_dns_removed');
    case 'alert':
      return typeof data.message === 'string' && data.message
        ? data.message
        : t('web.report.explain_alert');
    default:
      return t('web.report.explain_default');
  }
}
