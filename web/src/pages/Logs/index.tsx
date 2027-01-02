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

type RangeKey = 'day' | 'week' | 'month';

const RANGE_KEYS: readonly RangeKey[] = ['day', 'week', 'month'];

/** The range's first and last moment, in whole days of the browser's time zone (WEB-039). */
function rangeBounds(range: RangeKey): [start: number, end: number] {
  const start = new Date();
  const end = new Date(start);
  end.setHours(23, 59, 59, 999);
  if (range === 'month') start.setMonth(start.getMonth() - 1);
  else start.setDate(start.getDate() - (range === 'week' ? 7 : 1));
  start.setHours(0, 0, 0, 0);
  return [start.getTime(), end.getTime()];
}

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
      return `${error.message} ${t('web.error.code', { code: 'SYNC' })}`;
  }
}

export function Logs({ userId: routeUserId }: { userId?: string }) {
  const api = useAPIContext();
  const userId = api?.userId ?? null;
  const { path, url } = useLocation();
  const { devices, loaded: devicesLoaded } = useDevices();
  const { watchings: watching, loaded: partnersLoaded } = usePartners();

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

  const [weekStart, weekEnd] = rangeBounds(range);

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
  // Bumped by the Try again button to re-run the query after a failed sync.
  const [retryCount, setRetryCount] = useState(0);
  const [showSyncReason, setShowSyncReason] = useState(false);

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
      ? t('common.loading')
      : routeUserId
        ? t('web.logs.title_theirs', { name: groupLabel(routeUserId) })
        : t('web.logs.title_mine');
  const title = selectedDevice
    ? t('web.logs.title_device', { title: baseTitle, device: deviceName(selectedDevice) })
    : baseTitle;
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
                  <Field label={t('web.common.filter_date_range')} class="logs-filter-field">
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
                  <Field label={t('web.common.filter_device')} class="logs-filter-field">
                    <Select
                      size="md"
                      class="logs-filter-select"
                      value={selectedDevice ?? ''}
                      onChange={(e) => {
                        const val = (e.target as HTMLSelectElement).value;
                        setSelectedDevice(val || null);
                      }}
                    >
                      <option value="">{t('web.common.all_devices')}</option>
                      {activeDevices.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={t('web.common.filter_concern')} class="logs-filter-field">
                    <Select
                      size="md"
                      class="logs-filter-select"
                      value={riskFilter}
                      onChange={(e) =>
                        setRiskFilter((e.target as HTMLSelectElement).value as RiskFilter)
                      }
                    >
                      <option value="all">{t('web.common.filter_all')}</option>
                      <option value="alert">{t('web.common.concern_alert')}</option>
                      <option value="high">{t('web.common.concern_high')}</option>
                      <option value="moderate">{t('web.common.concern_medium')}</option>
                    </Select>
                  </Field>
                  <Field label={t('web.common.filter_type')} class="logs-filter-field">
                    <Select
                      size="md"
                      class="logs-filter-select"
                      value={typeFilter ?? ''}
                      onChange={(e) => setTypeFilter((e.target as HTMLSelectElement).value || null)}
                    >
                      <option value="">{t('web.common.filter_all')}</option>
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
                      label={t('web.common.show_skipped')}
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
            {logResult.error ? null : logsLoading ? (
              logResult.total > 0 ? (
                t('web.logs.syncing_blocks', { processed: logResult.processed, total: logResult.total })
              ) : (
                t('web.logs.syncing')
              )
            ) : (
              t('web.logs.synced')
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

          {logResult.error && (
            <div class="logs-sync-error" role="alert">
              <p class="logs-sync-error-title">
                {needsPartnerCheck
                  ? t('web.logs.sync_error_title_theirs')
                  : t('web.logs.sync_error_title')}
              </p>
              {showSyncReason && (
                <p class="logs-sync-error-reason">{syncErrorMessage(logResult.error)}</p>
              )}
              <div class="logs-sync-error-actions">
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  aria-expanded={showSyncReason}
                  onClick={() => setShowSyncReason((shown) => !shown)}
                >
                  {t('web.logs.sync_more')}
                </Button>
                <Button variant="primary" size="sm" type="button" onClick={retrySync}>
                  {t('web.logs.sync_retry')}
                </Button>
              </div>
            </div>
          )}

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
              <Field label={t('web.common.filter_date_range')} class="logs-filter-field">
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
              <Field label={t('web.common.filter_device')} class="logs-filter-field">
                <Select
                  size="md"
                  class="logs-filter-select"
                  value={selectedDevice ?? ''}
                  onChange={(e) => {
                    const val = (e.target as HTMLSelectElement).value;
                    setSelectedDevice(val || null);
                  }}
                >
                  <option value="">{t('web.common.all_devices')}</option>
                  {activeDevices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t('web.common.filter_concern')} class="logs-filter-field">
                <Select
                  size="md"
                  class="logs-filter-select"
                  value={riskFilter}
                  onChange={(e) =>
                    setRiskFilter((e.target as HTMLSelectElement).value as RiskFilter)
                  }
                >
                  <option value="all">{t('web.common.filter_all')}</option>
                  <option value="alert">{t('web.common.concern_alert')}</option>
                  <option value="high">{t('web.common.concern_high')}</option>
                  <option value="moderate">{t('web.common.concern_medium')}</option>
                </Select>
              </Field>
              <Field label={t('web.common.filter_type')} class="logs-filter-field">
                <Select
                  size="md"
                  class="logs-filter-select"
                  value={typeFilter ?? ''}
                  onChange={(e) => setTypeFilter((e.target as HTMLSelectElement).value || null)}
                >
                  <option value="">{t('web.common.filter_all')}</option>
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
                  label={t('web.common.show_skipped')}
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
