import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { useLocation } from 'preact-iso';
import { t } from '../../generated/text';
import { LogQueryResult, useAPIContext, useDevices, usePartners } from '../../utils/api';
import { PageHeading } from '../../components/PageHeading';
import { DeviceStatusBadge } from '../../components/DeviceStatusBadge';
import { LogsIcon } from '../../components/icons';
import { LogsGallery } from './LogsGallery';
import { LogsList } from './LogsList';
import { DecryptionStatsButton } from './DecryptionStatsDialog';
import { getRiskRating, type RiskRating } from '@virtueinitiative/shared-web/risk';
import { FeedLog, formatDayLabel, getLogCategory, LOG_CATEGORIES } from './shared';
import './style.css';
import { useUrlState } from '../../hooks/useUrlState';
import {
  Button,
  Checkbox,
  Dialog,
  DialogHeader,
  Field,
  Select,
} from '@virtueinitiative/shared-web';
import { cacheClient, type CacheQueryError } from '../../utils/cache/client';

function dateToBoundsStart(d: string): number {
  return new Date(d + 'T00:00:00').getTime();
}

function dateToBoundsEnd(d: string): number {
  return new Date(d + 'T23:59:59.999').getTime();
}

function shiftDate(dateStr: string, days: number): string {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

type RangeKey = 'day' | 'week' | 'month';

const RANGE_KEYS: readonly RangeKey[] = ['day', 'week', 'month'];
const RISK_KEYS: readonly ('all' | RiskRating)[] = ['all', 'alert', 'high', 'moderate'];

const RANGE_SEGMENTS = [
  { label: t('web.logs.range_past_day'), value: 'day' },
  { label: t('web.logs.range_past_week'), value: 'week' },
  { label: t('web.logs.range_past_month'), value: 'month' },
];

/** Matches `LOG_KIND_TABLE.screenshot_skipped.category` in `shared.tsx` — every
 * "Screenshot Skipped" entry (locked/asleep or duplicate-frame) shares this one
 * category, so hiding it by category hides both skip reasons at once. */
const SKIPPED_SCREENSHOTS_CATEGORY = 'Screenshot Skipped';

function syncErrorMessage(error: CacheQueryError): string {
  switch (error.kind) {
    case 'network':
    case 'timeout':
      return t('web.logs.sync_error_network');
    case 'cache-locked':
      return t('web.logs.sync_error_cache_locked');
    default:
      return t('web.logs.sync_error_generic');
  }
}

export function Logs({ userId: routeUserId }: { userId?: string }) {
  const api = useAPIContext();
  const userId = api?.userId ?? null;
  const { path, url } = useLocation();
  const { devices, loaded: devicesLoaded } = useDevices();
  const { watchings: watching, loaded: partnersLoaded } = usePartners();

  const today = new Date().toISOString().slice(0, 10);
  const oneMonthAgo = (() => {
    const d = new Date();
    d.setMonth(d.getMonth() - 1);
    return d.toISOString().slice(0, 10);
  })();

  const [selectedDevice, setSelectedDevice] = useUrlState<string | null>(
    'device_id',
    'string',
    null,
  );
  const [range, setRange] = useUrlState<RangeKey>('range', 'string', 'day', RANGE_KEYS);
  const [visibleDate, setVisibleDate] = useState<string | null>(null);
  const filterDialogRef = useRef<HTMLDialogElement>(null);
  type RiskFilter = 'all' | RiskRating;
  const [riskFilter, setRiskFilter] = useUrlState<RiskFilter>('risk', 'string', 'all', RISK_KEYS);
  const [typeFilter, setTypeFilter] = useUrlState<string | null>('type', 'string', null, [
    null,
    ...LOG_CATEGORIES,
  ]);
  const [showSkippedScreenshots, setShowSkippedScreenshots] = useUrlState<boolean>(
    'show_skipped',
    'boolean',
    false,
  );

  const endDate = today;
  const startDate =
    range === 'month'
      ? oneMonthAgo
      : range === 'week'
        ? shiftDate(today, -7)
        : shiftDate(today, -1); // 'day'

  const weekStart = dateToBoundsStart(startDate);
  const weekEnd = dateToBoundsEnd(endDate);

  const [logResult, setLogResult] = useState<LogQueryResult>({
    logs: [],
    complete: false,
    processed: 0,
    total: 0,
  });
  // A watched person's page for someone the user doesn't monitor (WEB-038).
  const needsPartnerCheck = !!routeUserId && routeUserId !== userId;
  const unavailable =
    needsPartnerCheck && partnersLoaded && !watching.some((p) => p.user.id === routeUserId);
  // No sync until we know the user may see this person's logs.
  const activeTargetUserId =
    needsPartnerCheck && (!partnersLoaded || unavailable) ? null : (routeUserId ?? userId);
  const scopeKeyRef = useRef<string | null>(null);
  // Bumped by the Retry button to re-run the query after a failed sync.
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    if (!api || !activeTargetUserId) {
      setLogResult({ logs: [], complete: false, processed: 0, total: 0 });
      scopeKeyRef.current = null;
      return;
    }

    const newScopeKey = `${activeTargetUserId}:${selectedDevice}`;
    const scopeChanged = scopeKeyRef.current !== newScopeKey;
    scopeKeyRef.current = newScopeKey;

    let cancelled = false;
    const initial = api.queryLogs(
      {
        userId: activeTargetUserId,
        deviceId: selectedDevice ?? undefined,
        startTime: weekStart,
        endTime: weekEnd,
      },
      (next) => {
        if (!cancelled) setLogResult(next);
      },
    );
    if (scopeChanged) {
      setLogResult(initial);
    }
    return () => {
      cancelled = true;
    };
  }, [api, activeTargetUserId, selectedDevice, weekStart, weekEnd, retryCount]);

  const retrySync = () => {
    setLogResult((prev) => ({ ...prev, complete: false, error: undefined }));
    setRetryCount((n) => n + 1);
  };

  const logs: FeedLog[] = logResult.logs;
  const logsLoading = !logResult.complete;
  const deviceList = devices;
  const watchingList = watching;
  const sidebarLoading = !devicesLoaded || !partnersLoaded;

  const selectedDeviceInfo = selectedDevice
    ? (deviceList.find((d) => d.id === selectedDevice) ?? null)
    : null;

  const activeDevices = useMemo(
    () => deviceList.filter((d) => d.owner === (activeTargetUserId ?? '')),
    [deviceList, activeTargetUserId],
  );

  useEffect(() => {
    if (sidebarLoading) return;
    if (selectedDevice && !activeDevices.some((d) => d.id === selectedDevice)) {
      setSelectedDevice(null, { replace: true });
    }
  }, [activeDevices, selectedDevice, sidebarLoading]);

  const deviceName = (id: string) =>
    deviceList.find((device) => device.id === id)?.name ?? `${id.slice(0, 8)}…`;

  const groupLabel = (ownerId: string) =>
    watchingList.find((partner) => partner.user.id === ownerId)?.user.name ??
    watchingList.find((partner) => partner.user.id === ownerId)?.user.email ??
    `${ownerId.slice(0, 8)}…`;

  const baseTitle =
    sidebarLoading && routeUserId
      ? t('web.logs.title_loading')
      : routeUserId
        ? `${groupLabel(routeUserId)}'s logs`
        : t('web.logs.title_mine');
  const title = selectedDevice ? `${baseTitle} — ${deviceName(selectedDevice)}` : baseTitle;
  // Gallery is the default view; `/logs/gallery` stays valid so old links work.
  const isGallery = !path.endsWith('/list');

  const logsBasePath = routeUserId ? `/logs/${routeUserId}` : '/logs';
  // Derived from the router's URL rather than `window.location` so the switcher
  // links can never disagree with what the router thinks the query string is.
  const search = url.includes('?') ? url.slice(url.indexOf('?')) : '';

  const items = useMemo(
    () =>
      (logs ?? []).filter((item) => {
        if (item.ts < weekStart || item.ts > weekEnd) return false;
        if (typeFilter !== null && getLogCategory(item) !== typeFilter) return false;
        if (
          !showSkippedScreenshots &&
          typeFilter !== SKIPPED_SCREENSHOTS_CATEGORY &&
          getLogCategory(item) === SKIPPED_SCREENSHOTS_CATEGORY
        )
          return false;
        if (riskFilter !== 'all') {
          const rating = getRiskRating(item.risk);
          if (riskFilter === 'alert' && rating !== 'alert') return false;
          if (riskFilter === 'high' && rating !== 'high' && rating !== 'alert') return false;
          if (
            riskFilter === 'moderate' &&
            rating !== 'moderate' &&
            rating !== 'high' &&
            rating !== 'alert'
          )
            return false;
        }
        return true;
      }),
    [logs, riskFilter, typeFilter, weekStart, weekEnd, showSkippedScreenshots],
  );

  if (unavailable) {
    return (
      <div class="logs-page">
        <div class="logs-layout">
          <section class="logs-main">
            <div class="logs-header">
              <PageHeading icon={<LogsIcon />}>{t('web.logs.heading')}</PageHeading>
            </div>
            <p class="empty">
              {t('web.logs.not_available')}
            </p>
          </section>
        </div>
      </div>
    );
  }

  return (
    <div class="logs-page">
      <div class="logs-layout">
        <section class="logs-main">
          <div class="logs-header">
            <PageHeading
              icon={<LogsIcon />}
              after={
                selectedDeviceInfo?.status === 'logged_out' ? (
                  <DeviceStatusBadge status={selectedDeviceInfo.status} />
                ) : undefined
              }
            >
              {title}
            </PageHeading>
            <div class="logs-header-actions">
              <div class="logs-filter-section">
                <div class="logs-inline-filters">
                  <Field label={t('web.logs.filter_date_range')} class="logs-filter-field">
                    <Select
                      size="md"
                      class="logs-filter-select"
                      value={range}
                      onChange={(e) => setRange((e.target as HTMLSelectElement).value as RangeKey)}
                    >
                      {RANGE_SEGMENTS.map((s) => (
                        <option key={s.value} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={t('web.logs.filter_device')} class="logs-filter-field">
                    <Select
                      size="md"
                      class="logs-filter-select"
                      value={selectedDevice ?? ''}
                      onChange={(e) => {
                        const val = (e.target as HTMLSelectElement).value;
                        setSelectedDevice(val || null);
                      }}
                    >
                      <option value="">{t('web.logs.device_all')}</option>
                      {activeDevices.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={t('web.logs.filter_concern')} class="logs-filter-field">
                    <Select
                      size="md"
                      class="logs-filter-select"
                      value={riskFilter}
                      onChange={(e) =>
                        setRiskFilter((e.target as HTMLSelectElement).value as RiskFilter)
                      }
                    >
                      <option value="all">{t('web.logs.concern_all')}</option>
                      <option value="alert">{t('web.logs.concern_alert')}</option>
                      <option value="high">{t('web.logs.concern_high')}</option>
                      <option value="moderate">{t('web.logs.concern_medium')}</option>
                    </Select>
                  </Field>
                  <Field label={t('web.logs.filter_type')} class="logs-filter-field">
                    <Select
                      size="md"
                      class="logs-filter-select"
                      value={typeFilter ?? ''}
                      onChange={(e) => setTypeFilter((e.target as HTMLSelectElement).value || null)}
                    >
                      <option value="">{t('web.logs.type_all')}</option>
                      {LOG_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <div class="logs-filter-field logs-filter-checkbox-field">
                    <Checkbox
                      id="show-skipped-screenshots"
                      label={t('web.logs.show_skipped')}
                      checked={showSkippedScreenshots}
                      onChange={(e) =>
                        setShowSkippedScreenshots((e.target as HTMLInputElement).checked)
                      }
                    />
                  </div>
                </div>
                <Button
                  variant="primary"
                  size="md"
                  class="logs-filter-toggle"
                  type="button"
                  onClick={() => filterDialogRef.current?.showModal()}
                >
                  {t('web.logs.edit_search')}
                </Button>
              </div>
              <div class="logs-header-view-controls">
                <div class="vi-segmented-control logs-view-switcher">
                  <a
                    class={`vi-segmented-control__item${!isGallery ? ' is-active' : ''}`}
                    href={`${logsBasePath}/list${search}`}
                  >
                    {t('web.logs.view_list')}
                  </a>
                  <a
                    class={`vi-segmented-control__item${isGallery ? ' is-active' : ''}`}
                    href={`${logsBasePath}${search}`}
                  >
                    {t('web.logs.view_gallery')}
                  </a>
                </div>
              </div>
            </div>
          </div>

          <p class="logs-summary">
            {logResult.error ? (
              <span class="logs-sync-error" role="alert" title={logResult.error.message}>
                {syncErrorMessage(logResult.error)}
              </span>
            ) : logsLoading ? (
              logResult.total > 0 ? (
                t('web.logs.syncing_blocks', { processed: logResult.processed, total: logResult.total })
              ) : (
                t('web.logs.syncing')
              )
            ) : (
              t('web.logs.synced')
            )}
            {logResult.error && (
              <Button variant="outline" size="sm" type="button" onClick={retrySync}>
                {t('web.logs.sync_retry')}
              </Button>
            )}
            <DecryptionStatsButton
              viewerId={userId ?? ''}
              targetUserId={activeTargetUserId ?? ''}
              deviceId={selectedDevice ?? undefined}
              startTime={weekStart}
              endTime={weekEnd}
            />
          </p>

          <div class="logs-sticky-date" aria-live="polite">
            {visibleDate ?? formatDayLabel(weekEnd)}
          </div>

          {isGallery ? (
            <LogsGallery
              items={items}
              loading={logsLoading}
              hasMore={false}
              onLoadMore={() => {}}
              deviceName={deviceName}
              onVisibleDateChange={setVisibleDate}
              viewerId={userId ?? ''}
            />
          ) : (
            <LogsList
              items={items}
              loading={logsLoading}
              hasMore={false}
              onLoadMore={() => {}}
              deviceName={deviceName}
              onVisibleDateChange={setVisibleDate}
              viewerId={userId ?? ''}
            />
          )}

          <Dialog dialogRef={filterDialogRef} size="lg" class="logs-filter-dialog">
            <DialogHeader>{t('web.logs.dialog_heading')}</DialogHeader>
            <div class="logs-filter-dialog-fields">
              <Field label={t('web.logs.dialog_filter_date_range')} class="logs-filter-field">
                <Select
                  size="md"
                  class="logs-filter-select"
                  value={range}
                  onChange={(e) => setRange((e.target as HTMLSelectElement).value as RangeKey)}
                >
                  {RANGE_SEGMENTS.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t('web.logs.dialog_filter_device')} class="logs-filter-field">
                <Select
                  size="md"
                  class="logs-filter-select"
                  value={selectedDevice ?? ''}
                  onChange={(e) => {
                    const val = (e.target as HTMLSelectElement).value;
                    setSelectedDevice(val || null);
                  }}
                >
                  <option value="">{t('web.logs.dialog_device_all')}</option>
                  {activeDevices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t('web.logs.dialog_filter_concern')} class="logs-filter-field">
                <Select
                  size="md"
                  class="logs-filter-select"
                  value={riskFilter}
                  onChange={(e) =>
                    setRiskFilter((e.target as HTMLSelectElement).value as RiskFilter)
                  }
                >
                  <option value="all">{t('web.logs.dialog_concern_all')}</option>
                  <option value="alert">{t('web.logs.dialog_concern_alert')}</option>
                  <option value="high">{t('web.logs.dialog_concern_high')}</option>
                  <option value="moderate">{t('web.logs.dialog_concern_medium')}</option>
                </Select>
              </Field>
              <Field label={t('web.logs.dialog_filter_type')} class="logs-filter-field">
                <Select
                  size="md"
                  class="logs-filter-select"
                  value={typeFilter ?? ''}
                  onChange={(e) => setTypeFilter((e.target as HTMLSelectElement).value || null)}
                >
                  <option value="">{t('web.logs.dialog_type_all')}</option>
                  {LOG_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </Select>
              </Field>
              <div class="logs-filter-field logs-filter-checkbox-field">
                <Checkbox
                  id="show-skipped-screenshots-dialog"
                  label={t('web.logs.dialog_show_skipped')}
                  checked={showSkippedScreenshots}
                  onChange={(e) =>
                    setShowSkippedScreenshots((e.target as HTMLInputElement).checked)
                  }
                />
              </div>
            </div>
          </Dialog>
        </section>
      </div>
    </div>
  );
}
