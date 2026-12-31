import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { SegmentedControl } from '@virtueinitiative/shared-web';
import { describeRiskLevel, getRiskLevel } from '@virtueinitiative/shared-web/risk';
import { LogQueryResult, useAPIContext, useDevices, usePartners } from '../../utils/api';
import { PageHeading } from '../../components/PageHeading';
import { t, tx } from '../../generated/text';
import { ReportIcon } from '../../components/icons';
import { useUrlState } from '../../hooks/useUrlState';
import {
  ConcernBadge,
  EventImage,
  FeedLog,
  getLogCategory,
  LogDetailDialog,
  LogIcon,
} from '../Logs/shared';
import { ChevronLeftIcon, ChevronRightIcon } from '../Logs/log-icons';
import {
  buildReport,
  explainAlert,
  isRealDateString,
  parseDateString,
  reportWindow,
  shiftDateString,
  toDateString,
  type ReportPeriod,
} from './report-model';
import { ScrollRow } from './ScrollRow';
import '../Logs/style.css';
import './style.css';

const PERIOD_SEGMENTS = [
  { label: t('web.report.period_daily'), value: 'day' },
  { label: t('web.report.period_weekly'), value: 'week' },
];

function ordinal(n: number): string {
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suffix}`;
}

/** "September 24th, 2026" */
function longDate(date: string): string {
  const d = parseDateString(date);
  const month = d.toLocaleDateString(undefined, { month: 'long' });
  return `${month} ${ordinal(d.getDate())}, ${d.getFullYear()}`;
}

function shortDate(date: string): string {
  return parseDateString(date).toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** "3 high risk alerts and 5 high risk screenshots", leaving out zero counts. */
function describeCounts(level: string, alerts: number, screenshots: number): string | null {
  const parts = [
    alerts > 0 && plural(alerts, `${level} risk alert`),
    screenshots > 0 && plural(screenshots, `${level} risk screenshot`),
  ].filter(Boolean);
  return parts.length ? parts.join(' and ') : null;
}

function RiskBadge({ log }: { log: FeedLog }) {
  const level = getRiskLevel(log.risk);
  if (level === 'low') return null;
  return <ConcernBadge level={level} title={describeRiskLevel(log.risk) ?? undefined} />;
}

export function Report({ userId: routeUserId }: { userId?: string }) {
  const api = useAPIContext();
  const viewerId = api?.userId ?? '';
  const targetUserId = routeUserId ?? viewerId;
  const isOwn = !routeUserId || routeUserId === viewerId;
  const { devices, loaded: devicesLoaded } = useDevices();
  const { watchings, loaded: partnersLoaded } = usePartners();

  const today = toDateString(new Date());
  const [period, setPeriod] = useUrlState<ReportPeriod>('period', 'string', 'day');
  const [rawDate, setDate] = useUrlState<string | null>('date', 'string', null);
  const date = rawDate && isRealDateString(rawDate) && rawDate <= today ? rawDate : today;
  const range = reportWindow(period, date);

  const [result, setResult] = useState<LogQueryResult>({
    logs: [],
    complete: false,
    processed: 0,
    total: 0,
  });

  useEffect(() => {
    if (!api || !targetUserId) return;
    let cancelled = false;
    setResult(
      api.queryLogs(
        { userId: targetUserId, startTime: range.start, endTime: range.end },
        (next) => {
          if (!cancelled) setResult(next);
        },
      ),
    );
    return () => {
      cancelled = true;
    };
  }, [api, targetUserId, range.start, range.end]);

  const report = useMemo(() => buildReport(result.logs, range), [result.logs, range.start]);
  const [selected, setSelected] = useState<{ list: FeedLog[]; index: number } | null>(null);

  const partner = watchings.find((p) => p.user.id === targetUserId);
  const fullName = partner?.user.name ?? partner?.user.email ?? '';
  const firstName = partner?.user.name?.split(' ')[0] ?? fullName;
  const monitoredDevices = devices.filter(
    (d) => d.owner === targetUserId && d.status !== 'logged_out',
  );
  const deviceName = (id: string) => devices.find((d) => d.id === id)?.name ?? `${id.slice(0, 8)}…`;

  const title =
    !isOwn && !partnersLoaded
      ? t('web.report.title_loading')
      : isOwn
        ? t('web.report.title_mine')
        : t('web.report.title_theirs', { name: fullName });
  const isCurrent = date === today;
  const when =
    period === 'week'
      ? isCurrent
        ? 'this week'
        : 'that week'
      : isCurrent
        ? 'today'
        : date === shiftDateString(today, -1)
          ? 'yesterday'
          : `on ${shortDate(date)}`;
  const heading =
    period === 'week'
      ? t('web.report.heading_week', { date: longDate(range.firstDate) })
      : t('web.report.heading_day', { date: longDate(date) });

  const highCounts = describeCounts(
    'high',
    report.high.alerts.length,
    report.high.screenshots.length,
  );
  const mediumTotal = report.medium.alerts.length + report.medium.screenshots.length;
  const nothingFlagged = !highCounts && mediumTotal === 0;
  const loading = !result.complete;
  // No screenshots at all (not even unchanged-screen skips): there's nothing to
  // report on, which isn't the same as a clean report.
  const noData = report.captureCount === 0;
  // A finished window's logs stop at its end, so later events aren't in view.
  const periodEnded = range.end < Date.now();

  const deviceCount = monitoredDevices.length;
  const deviceSentence = isOwn
    ? deviceCount
      ? t('web.report.your_devices', { count: deviceCount })
      : t('web.report.your_devices_none')
    : deviceCount
      ? t('web.report.their_devices', { count: deviceCount, name: firstName })
      : t('web.report.their_devices_none', { name: firstName });
  const highSentence = highCounts
    ? `There ${/^1 /.test(highCounts) ? 'was' : 'were'} ${highCounts} ${when}.`
    : `There were no high risk alerts or screenshots ${when}.`;
  const mediumSentence =
    mediumTotal === 0
      ? t('web.report.no_medium')
      : `There ${mediumTotal === 1 ? 'was' : 'were'}${highCounts ? ' also' : ''} ${mediumTotal} medium risk ${mediumTotal === 1 ? 'alert or screenshot' : 'alerts and screenshots'}.`;

  const timeLabel = (ts: number) =>
    new Date(ts).toLocaleString(
      undefined,
      period === 'week'
        ? { weekday: 'short', hour: 'numeric', minute: '2-digit' }
        : { hour: 'numeric', minute: '2-digit' },
    );

  const open = (list: FeedLog[], index: number) => setSelected({ list, index });

  const dateLabel =
    period === 'week'
      ? t('web.report.date_range', { first: shortDate(range.firstDate), last: shortDate(date) })
      : shortDate(date);
  const dateInputRef = useRef<HTMLInputElement>(null);
  const openDatePicker = () => {
    const input = dateInputRef.current;
    if (!input) return;
    try {
      input.showPicker();
    } catch {
      // Older browsers without showPicker(): focusing still lets the date be typed.
      input.focus();
    }
  };

  const alertRow = (label: string, list: FeedLog[]) =>
    list.length > 0 && (
      <ScrollRow label={label} count={list.length}>
        {list.map((log, i) => (
          <button
            key={log.id}
            type="button"
            class={`report-alert-card report-alert-card--${getRiskLevel(log.risk)}`}
            onClick={() => open(list, i)}
          >
            <span class="report-alert-card-top">
              <span class="report-alert-card-icon">
                <LogIcon log={log} />
              </span>
              <span class="report-alert-card-title">{getLogCategory(log)}</span>
              <RiskBadge log={log} />
            </span>
            <span class="report-alert-card-body">
              {explainAlert(log, result.logs, { periodEnded })}
            </span>
            <span class="report-meta">
              {deviceName(log.device_id)} · {timeLabel(log.ts)}
            </span>
          </button>
        ))}
      </ScrollRow>
    );

  const screenshotRow = (label: string, list: FeedLog[]) =>
    list.length > 0 && (
      <ScrollRow label={label} count={list.length}>
        {list.map((log, i) => (
          <figure
            key={log.id}
            class={`report-shot report-shot--${getRiskLevel(log.risk)}${(log.image_h ?? 0) > (log.image_w ?? 0) ? ' report-shot--portrait' : ''}`}
          >
            <div class="report-shot-frame">
              <span class="report-shot-badge">
                <RiskBadge log={log} />
              </span>
              <EventImage eventId={log.id} viewerId={viewerId} onClick={() => open(list, i)} />
            </div>
            <figcaption class="report-meta">
              {deviceName(log.device_id)} · {timeLabel(log.ts)}
            </figcaption>
          </figure>
        ))}
      </ScrollRow>
    );

  if (!isOwn && partnersLoaded && !partner) {
    return (
      <div class="dashboard report-page">
        <PageHeading icon={<ReportIcon />}>{t('web.report.heading')}</PageHeading>
        <p class="report-lede">{t('web.report.unavailable')}</p>
      </div>
    );
  }

  return (
    <div class="dashboard report-page">
      <PageHeading icon={<ReportIcon />}>{title}</PageHeading>

      <div class="report-toolbar">
        <SegmentedControl
          segments={PERIOD_SEGMENTS}
          value={period}
          onChange={(value) => setPeriod(value as ReportPeriod)}
        />
        <div class="report-date-nav">
          <button
            type="button"
            class="report-row-nav-button"
            aria-label={period === 'week' ? t('web.report.prev_week') : t('web.report.prev_day')}
            onClick={() => setDate(shiftDateString(date, period === 'week' ? -7 : -1))}
          >
            <ChevronLeftIcon />
          </button>
          <span class="report-date-center">
            <button
              type="button"
              class="report-date-button"
              aria-label={t('web.report.date_button', { date: dateLabel })}
              onClick={openDatePicker}
            >
              {dateLabel}
            </button>
            {/* The native picker, opened by the button above. Visually hidden but
                kept in the layout so the browser anchors the picker to the date. */}
            <input
              ref={dateInputRef}
              class="report-date-input"
              type="date"
              tabIndex={-1}
              aria-hidden="true"
              value={date}
              max={today}
              onChange={(e) => {
                const picked = (e.target as HTMLInputElement).value;
                if (picked) setDate(picked >= today ? null : picked);
              }}
            />
          </span>
          <button
            type="button"
            class="report-row-nav-button"
            aria-label={period === 'week' ? t('web.report.next_week') : t('web.report.next_day')}
            disabled={isCurrent}
            onClick={() => {
              const next = shiftDateString(date, period === 'week' ? 7 : 1);
              setDate(next >= today ? null : next);
            }}
          >
            <ChevronRightIcon />
          </button>
        </div>
      </div>

      <article class="report">
        <h2 class="report-title">{heading}</h2>

        {isCurrent && (
          <p class="report-syncing">
            {tx(period === 'week' ? 'web.report.incomplete_week' : 'web.report.incomplete_day', {
              link: (words) => (
                <a
                  href="#"
                  onClick={(e) => {
                    e.preventDefault();
                    setDate(shiftDateString(date, period === 'week' ? -7 : -1));
                  }}
                >
                  {words}
                </a>
              ),
            })}
          </p>
        )}

        {loading && (
          <p class="report-syncing" role="status">
            {result.total > 0
              ? t('web.report.syncing_progress', {
                  processed: result.processed,
                  total: result.total,
                })
              : t('web.report.syncing')}
          </p>
        )}

        <p class="report-lede">
          {devicesLoaded && deviceSentence} {!nothingFlagged && highSentence}
        </p>

        {alertRow(t('web.report.high_alerts'), report.high.alerts)}
        {screenshotRow(t('web.report.high_screenshots'), report.high.screenshots)}

        {!nothingFlagged && <p class="report-lede">{mediumSentence}</p>}

        {alertRow(t('web.report.medium_alerts'), report.medium.alerts)}
        {screenshotRow(t('web.report.medium_screenshots'), report.medium.screenshots)}

        {noData && !loading && (
          <div class="report-no-data">
            <p>
              No screen activity was recorded {when}. Devices don't send anything while they're off,
              asleep, locked or not being used, so this is often expected.
            </p>
            {!isOwn && (
              <p>
                If you know {firstName} was using a device during this time, reach out and ask them
                about it.
              </p>
            )}
          </div>
        )}

        {nothingFlagged && !noData && !loading && (
          <div class="report-all-clear">
            <p>
              Nothing concerning was flagged {when}.{' '}
              {report.screenshotCount > 0 &&
                t('web.report.captured', { count: report.screenshotCount })}{' '}
              {report.protectedCount > 0 &&
                t('web.report.blocked', { count: report.protectedCount })}
            </p>
            {!isOwn && <p>Consider sending {firstName} a note of encouragement.</p>}
          </div>
        )}

        {!nothingFlagged && (
          <p class="report-closing">
            {isOwn
              ? t('web.report.partners_see')
              : `If any of this activity looks questionable, reach out to ${firstName} and talk with them about it. Remember, the goal isn't to cause shame. It's to build them up and encourage them to avoid the things they've said they don't want to do.`}
          </p>
        )}

        <p class="report-footer">
          <a href={`${routeUserId ? `/logs/${routeUserId}` : '/logs'}?range=${period}`}>
            {t('web.report.see_logs')}
          </a>
        </p>
      </article>

      {selected && (
        <LogDetailDialog
          item={selected.list[selected.index]}
          deviceName={deviceName}
          viewerId={viewerId}
          onClose={() => setSelected(null)}
          onPrev={
            selected.index > 0
              ? () => setSelected({ ...selected, index: selected.index - 1 })
              : undefined
          }
          onNext={
            selected.index < selected.list.length - 1
              ? () => setSelected({ ...selected, index: selected.index + 1 })
              : undefined
          }
        />
      )}
    </div>
  );
}
