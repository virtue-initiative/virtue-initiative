import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { SegmentedControl } from '@virtueinitiative/shared-web';
import { getRiskLevel } from '@virtueinitiative/shared-web/risk';
import { LogQueryResult, useAPIContext, useDevices, usePartners } from '../../utils/api';
import { PageHeading } from '../../components/PageHeading';
import { t, tx } from '../../generated/text';
import { ReportIcon } from '../../components/icons';
import { useUrlState } from '../../hooks/useUrlState';
import {
  ConcernBadge,
  describeConcern,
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

/** "There were 3 high risk alerts and 1 high risk screenshot today.", leaving out zero counts. */
function describeHigh(alerts: number, screenshots: number, when: string): string {
  if (!alerts && !screenshots) return t('web.report.high_none', { when });
  const alertCount = t('web.report.high_alert_count', { count: alerts });
  const screenshotCount = t('web.report.high_screenshot_count', { count: screenshots });
  const found =
    alerts && screenshots
      ? t('web.report.high_both', { alerts: alertCount, screenshots: screenshotCount })
      : alerts
        ? alertCount
        : screenshotCount;
  // The verb agrees with the count that comes first.
  return t('web.report.high_found', { count: alerts || screenshots, found, when });
}

function RiskBadge({ log }: { log: FeedLog }) {
  const level = getRiskLevel(log.risk);
  if (level === 'low') return null;
  return <ConcernBadge level={level} title={describeConcern(log.risk) ?? undefined} />;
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
    !result.complete || (!isOwn && !partnersLoaded)
      ? t('web.report.loading')
      : isOwn
        ? t('web.report.title_mine')
        : t('web.report.title_theirs', { name: fullName });
  const isCurrent = date === today;
  const when =
    period === 'week'
      ? isCurrent
        ? t('web.report.when_this_week')
        : t('web.report.when_that_week')
      : isCurrent
        ? t('web.report.when_today')
        : date === shiftDateString(today, -1)
          ? t('web.report.when_yesterday')
          : t('web.report.when_date', { date: shortDate(date) });
  const heading =
    period === 'week'
      ? t('web.report.heading_week', { date: longDate(range.firstDate) })
      : t('web.report.heading_day', { date: longDate(date) });

  const highCount = report.high.alerts.length + report.high.screenshots.length;
  const mediumTotal = report.medium.alerts.length + report.medium.screenshots.length;
  const nothingFlagged = highCount === 0 && mediumTotal === 0;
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
  const highSentence = describeHigh(
    report.high.alerts.length,
    report.high.screenshots.length,
    when,
  );
  const mediumSentence =
    mediumTotal === 0
      ? t('web.report.no_medium')
      : highCount
        ? t('web.report.medium_also', { count: mediumTotal })
        : t('web.report.medium_found', { count: mediumTotal });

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
              {explainAlert(log, result.logs, {
                periodEnded,
                deviceName: deviceName(log.device_id),
              })}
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
        {loading ? (
          <div role="status">
            <h2 class="report-title">{t('web.report.loading')}</h2>
            <p class="report-syncing">
              {result.total > 0
                ? t('web.report.syncing_progress', {
                    percent: new Intl.NumberFormat('en', {
                      style: 'percent',
                      maximumFractionDigits: 0,
                    }).format(result.processed / result.total),
                  })
                : t('web.report.syncing')}
            </p>
          </div>
        ) : (
          <>
            <h2 class="report-title">{heading}</h2>

            {isOwn && isCurrent && (
              <p class="report-syncing">
                {tx(
                  period === 'week' ? 'web.report.incomplete_week' : 'web.report.incomplete_day',
                  {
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
                  },
                )}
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

            {noData && (
              <div class="report-no-data">
                <p>{t('web.report.no_data', { when })}</p>
              </div>
            )}

            {nothingFlagged && !noData && (
              <div class="report-all-clear">
                <p>
                  {t('web.report.nothing_flagged', { when })}{' '}
                  {report.screenshotCount > 0 &&
                    t('web.report.captured', { count: report.screenshotCount })}{' '}
                  {report.protectedCount > 0 &&
                    t('web.report.blocked', { count: report.protectedCount })}
                </p>
              </div>
            )}

            {!nothingFlagged && (
              <p class="report-closing">
                {isOwn
                  ? t('web.report.partners_see')
                  : t('web.report.closing_theirs', { name: firstName })}
              </p>
            )}

            <p class="report-footer">
              <a href={`${routeUserId ? `/logs/${routeUserId}` : '/logs'}?range=${period}`}>
                {t('web.report.see_logs')}
              </a>
            </p>
          </>
        )}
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
