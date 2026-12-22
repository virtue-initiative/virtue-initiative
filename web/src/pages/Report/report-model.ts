import { getRiskLevel } from '@virtueinitiative/shared-web/risk';
import type { FeedLog } from '../Logs/types';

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

function dnsDomainLabel(data: Record<string, unknown>): string {
  return typeof data.domain === 'string' && data.domain ? ` ${data.domain}` : '';
}

function minutesLabel(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.round(minutes / 6) / 10;
  return `${hours} hour${hours === 1 ? '' : 's'}`;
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
        return `Monitoring was turned off, then turned back on ${minutesLabel(resumed.ts - log.ts)} later. Nothing was recorded in between.`;
      }
      return periodEnded
        ? 'Monitoring was turned off and was not turned back on before the end of this report. Nothing was recorded on this device after that.'
        : 'Monitoring was turned off and has not been turned back on yet. Nothing is being recorded on this device.';
    }
    case 'repeated_restarts': {
      const count = typeof data.count === 'number' ? data.count : null;
      const window = typeof data.window_ms === 'number' ? data.window_ms : null;
      const what = count ? `restarted ${count} times` : 'restarted several times';
      const within = window ? ` within ${minutesLabel(window)}` : '';
      return `The monitoring app ${what}${within}. A crash loop can cause this, but so can someone trying to stop it.`;
    }
    case 'screenshot_missed':
      return 'Scheduled screenshots were taken late or not at all while the device was awake. The monitoring app may have been stopped, killed or frozen, or the device may have been too busy to run it on time.';
    case 'capture_failed':
      return 'The device failed to take several screenshots in a row. This often follows a permissions or settings change.';
    case 'protected_screen':
      return 'A web browser blocked screenshots, so this screen could not be captured. Private browsing does this, and some password and payment screens do too.';
    case 'dns_filter_inactive':
      return `The device resolved its DNS check domain${dnsDomainLabel(data)} normally, so its DNS filter is not blocking it. The filter may be turned off or bypassed.`;
    case 'dns_filter_check_removed':
      return `The DNS check domain${dnsDomainLabel(data)} was removed from this device, so its DNS filter is no longer checked.`;
    case 'alert':
      return typeof data.message === 'string' && data.message
        ? data.message
        : 'The monitoring app raised an alert on this device.';
    default:
      return 'This activity was flagged as unusual for this device.';
  }
}
