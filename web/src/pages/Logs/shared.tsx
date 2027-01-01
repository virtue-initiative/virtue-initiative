import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { DataLog } from '../../utils/api/api';
import { formatDate, formatTime } from '../../utils/time';
import { Button, Dialog, DialogHeader } from '@virtueinitiative/shared-web';
import { getRiskLevel } from '@virtueinitiative/shared-web/risk';
import { LANDING_URL } from '../../utils/landing-url';
import {
  ActivityIcon,
  BellAlertIcon,
  CameraIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  DocumentDuplicateIcon,
  ExclamationCircleIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
  MoonIcon,
  SignInIcon,
  SignOutIcon,
  WrenchScrewdriverIcon,
} from './log-icons';

import { loadEventImage } from '../../utils/api/event-image';
import type { FeedLog } from './types';
import { t } from '../../generated/text';
export type { FeedLog };

const CONCERN_BADGE_KEY = {
  alert: 'web.logs.badge_alert',
  high: 'web.logs.badge_high',
  medium: 'web.logs.badge_medium',
} as const;

/** The pill that marks a medium, high or alert concern level. Pass `children` to replace the
 * short level name; alert and high get a warning sign either way. */
/** "92% concern (Alert)", or null for an entry with no rating. */
export function describeConcern(risk: number | null | undefined): string | null {
  if (risk == null || typeof risk !== 'number' || Number.isNaN(risk)) return null;
  const percent = Math.round(Math.max(0, Math.min(1, risk)) * 100);
  return t(`web.concern.title_${getRiskLevel(risk)}`, { percent });
}

export function ConcernBadge({
  level,
  children,
  class: className,
  title,
}: {
  level: 'medium' | 'high' | 'alert';
  children?: ComponentChildren;
  class?: string;
  title?: string;
}) {
  const modifier = level === 'medium' ? 'medium' : 'high';
  return (
    <span
      class={`logs-concern-badge logs-concern-badge--${modifier}${className ? ` ${className}` : ''}`}
      title={title}
    >
      {level !== 'medium' && '⚠ '}
      {children ?? t(CONCERN_BADGE_KEY[level])}
    </span>
  );
}

function getLogMetadata(log: DataLog) {
  return Object.entries(log.data)
    .filter(([key]) => key !== 'image' && key !== 'images')
    .map(([key, value]) => [key, formatMetaValue(value)] as [string, string]);
}

function formatMetaValue(value: unknown) {
  if (typeof value === 'string') return value;
  // Scores arrive as 32-bit floats, so 0.9 would otherwise read 0.8999999761581543.
  if (typeof value === 'number') return String(Number(value.toFixed(3)));
  return JSON.stringify(value);
}

/** One image that per-image scoring found on a screenshot (batch-format/SPEC.md BATCH-003). */
type ScoredImage = {
  x: number;
  y: number;
  width: number;
  height: number;
  skin: number;
  gray?: boolean;
  nsfw?: number;
  mirrored?: number;
  score?: number;
};

/** The screenshot's per-image scoring details, or null when it was scored as a whole, as
 * every screenshot from a client without per-image scoring is. */
function getScoredImages(log: DataLog): ScoredImage[] | null {
  if (!Array.isArray(log.data.images)) return null;
  return log.data.images.filter(
    (image): image is ScoredImage => typeof image === 'object' && image !== null,
  );
}

function formatScore(value: unknown) {
  return typeof value === 'number' ? value.toFixed(2) : '–';
}

function ScoredImages({ images }: { images: ScoredImage[] }) {
  const checked = images.filter((image) => typeof image.nsfw === 'number').length;
  return (
    <section class="logs-images">
      <h3 class="logs-images-title">{t('web.logs.images_title')}</h3>
      <p class="logs-images-summary">
        {images.length === 0
          ? t('web.logs.images_none')
          : t('web.logs.images_summary', { found: images.length, checked })}
      </p>
      {images.length > 0 && (
        <div class="logs-images-scroll">
          <table class="logs-images-table">
            <thead>
              <tr>
                <th>#</th>
                <th>{t('web.logs.images_size')}</th>
                <th>{t('web.logs.images_position')}</th>
                <th>{t('web.logs.images_skin')}</th>
                <th>{t('web.logs.images_model')}</th>
                <th>{t('web.logs.images_mirrored')}</th>
                <th>{t('web.logs.images_score')}</th>
              </tr>
            </thead>
            <tbody>
              {images.map((image, i) => (
                <tr key={i}>
                  <td>{i + 1}</td>
                  <td>
                    {image.width}×{image.height}
                  </td>
                  <td>
                    {image.x}, {image.y}
                  </td>
                  <td>{image.gray ? t('web.logs.images_gray') : formatScore(image.skin)}</td>
                  <td>
                    {typeof image.nsfw === 'number'
                      ? formatScore(image.nsfw)
                      : t('web.logs.images_skipped')}
                  </td>
                  <td>{formatScore(image.mirrored)}</td>
                  <td>{formatScore(image.score)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

type LogCaseKey =
  | 'screenshot'
  | 'screenshot_skipped'
  | 'screenshot_missed'
  | 'system_login'
  | 'system_logout'
  | 'suspend_detected'
  | 'lifecycle_other'
  | 'unexpected_gap'
  | 'unexpected_stop'
  | 'unexpected_start'
  | 'user_stop'
  | 'user_start'
  | 'repeated_restarts'
  | 'lifecycle_alert_other'
  | 'alert'
  | 'capture_failed'
  | 'protected_screen'
  | 'dns_filter_inactive'
  | 'dns_filter_active'
  | 'dns_filter_check_removed'
  | 'dev'
  | 'heartbeat'
  | 'unknown';

/** The only place in the module that branches on a log's `type`/`kind`/`reason`. */
function getLogCaseKey(log: DataLog): LogCaseKey {
  const kind = log.data?.kind as string | undefined;
  const reason = log.data?.reason as string | undefined;
  switch (log.type) {
    case 'screenshot':
      return 'screenshot';
    case 'screenshot_skipped':
      return 'screenshot_skipped';
    case 'screenshot_missed':
      return 'screenshot_missed';
    case 'system_login':
      return 'system_login';
    case 'system_logout':
      return 'system_logout';
    case 'user_stop':
      return 'user_stop';
    case 'user_start':
      return 'user_start';
    case 'repeated_restarts':
      return 'repeated_restarts';
    // `lifecycle`/`lifecycle_alert` are the pre-rewrite client's wire shapes
    // — no longer sent, but kept here so already-stored logs still render.
    case 'lifecycle':
      if (kind === 'system_login') return 'system_login';
      if (kind === 'system_logout') return 'system_logout';
      if (kind === 'suspend_detected') return 'suspend_detected';
      return 'lifecycle_other';
    case 'lifecycle_alert':
      if (reason === 'unexpected_gap') return 'unexpected_gap';
      if (reason === 'unexpected_stop') return 'unexpected_stop';
      if (reason === 'unexpected_start') return 'unexpected_start';
      if (reason === 'user_stop') return 'user_stop';
      return 'lifecycle_alert_other';
    case 'alert':
      return 'alert';
    case 'capture_failed':
      return 'capture_failed';
    case 'protected_screen':
      return 'protected_screen';
    case 'dns_filter_inactive':
      return 'dns_filter_inactive';
    case 'dns_filter_active':
      return 'dns_filter_active';
    case 'dns_filter_check_removed':
      return 'dns_filter_check_removed';
    case 'dev':
      return 'dev';
    case 'heartbeat':
      return 'heartbeat';
    default:
      return 'unknown';
  }
}

const LOG_KIND_TABLE: Record<
  Exclude<LogCaseKey, 'unknown'>,
  {
    category: string;
    icon: () => JSX.Element;
    message: (deviceName: string, data: Record<string, unknown>) => string;
  }
> = {
  screenshot: {
    category: t('web.logs.category_screenshot'),
    icon: CameraIcon,
    message: (d) => t('web.logs.message_screenshot', { device: d }),
  },
  screenshot_skipped: {
    category: t('web.logs.category_screenshot_skipped'),
    icon: DocumentDuplicateIcon,
    message: (d, data) => {
      const reason = data.reason as string | undefined;
      if (reason === 'static_screen') return t('web.logs.message_screenshot_static', { device: d });
      if (reason === 'locked_or_screensaver')
        return t('web.logs.message_screenshot_locked', { device: d });
      return t('web.logs.message_screenshot_skipped', { device: d });
    },
  },
  screenshot_missed: {
    category: t('web.logs.category_screenshot_missed'),
    icon: ClockIcon,
    message: (d) => t('web.logs.message_screenshot_missed', { device: d }),
  },
  system_login: {
    category: t('web.logs.category_system_login'),
    icon: SignInIcon,
    message: (d) => t('web.logs.message_system_login', { device: d }),
  },
  system_logout: {
    category: t('web.logs.category_system_logout'),
    icon: SignOutIcon,
    message: (d) => t('web.logs.message_system_logout', { device: d }),
  },
  suspend_detected: {
    category: t('web.logs.category_suspend_detected'),
    icon: MoonIcon,
    message: (d, data) => {
      const durationMs = typeof data.duration_ms === 'number' ? data.duration_ms : undefined;
      if (durationMs === undefined) return t('web.logs.message_suspend_unknown', { device: d });
      const minutes = Math.round(durationMs / 60_000);
      return minutes >= 1
        ? t('web.logs.message_suspend_minutes', { device: d, minutes })
        : t('web.logs.message_suspend_seconds', {
            device: d,
            seconds: Math.round(durationMs / 1000),
          });
    },
  },
  lifecycle_other: {
    category: t('web.logs.category_activity'),
    icon: ActivityIcon,
    message: (d) => t('web.logs.message_lifecycle_fallback', { device: d }),
  },
  unexpected_gap: {
    category: t('web.logs.category_unexpected_gap'),
    icon: ClockIcon,
    message: (d) => t('web.logs.message_unexpected_gap', { device: d }),
  },
  unexpected_stop: {
    category: t('web.logs.category_unexpected_stop'),
    icon: ExclamationTriangleIcon,
    message: (d) => t('web.logs.message_unexpected_stop', { device: d }),
  },
  unexpected_start: {
    category: t('web.logs.category_unexpected_start'),
    icon: ExclamationTriangleIcon,
    message: (d) => t('web.logs.message_unexpected_start', { device: d }),
  },
  user_stop: {
    category: t('web.logs.category_user_stop'),
    icon: ExclamationTriangleIcon,
    message: (d) => t('web.logs.message_user_stop', { device: d }),
  },
  user_start: {
    category: t('web.logs.category_user_start'),
    icon: SignInIcon,
    message: (d) => t('web.logs.message_user_start', { device: d }),
  },
  repeated_restarts: {
    category: t('web.logs.category_repeated_restarts'),
    icon: ExclamationTriangleIcon,
    message: (d, data) => {
      const count = data.count as number | undefined;
      return count
        ? t('web.logs.message_repeated_restarts', { device: d, count })
        : t('web.logs.message_repeated_restarts_unknown', { device: d });
    },
  },
  lifecycle_alert_other: {
    category: t('web.logs.category_lifecycle_alert'),
    icon: ExclamationTriangleIcon,
    message: (d) => t('web.logs.message_lifecycle_alert', { device: d }),
  },
  alert: {
    category: t('web.logs.category_alert'),
    icon: BellAlertIcon,
    message: (d, data) =>
      (data.message as string | undefined) ?? t('web.logs.message_alert', { device: d }),
  },
  capture_failed: {
    category: t('web.logs.category_capture_failed'),
    icon: ExclamationCircleIcon,
    message: (d) => t('web.logs.message_capture_failed', { device: d }),
  },
  protected_screen: {
    category: t('web.logs.category_protected_screen'),
    icon: ExclamationTriangleIcon,
    message: (d) => t('web.logs.message_protected_screen', { device: d }),
  },
  dns_filter_inactive: {
    category: t('web.logs.category_dns_filter_off'),
    icon: ExclamationTriangleIcon,
    message: (d, data) =>
      typeof data.domain === 'string' && data.domain
        ? t('web.logs.message_dns_off_domain', { device: d, domain: data.domain })
        : t('web.logs.message_dns_off', { device: d }),
  },
  dns_filter_active: {
    category: t('web.logs.category_dns_filter_on'),
    icon: ActivityIcon,
    message: (d, data) =>
      typeof data.domain === 'string' && data.domain
        ? t('web.logs.message_dns_on_domain', { device: d, domain: data.domain })
        : t('web.logs.message_dns_on', { device: d }),
  },
  dns_filter_check_removed: {
    category: t('web.logs.category_dns_check_removed'),
    icon: ExclamationCircleIcon,
    message: (d, data) =>
      typeof data.domain === 'string' && data.domain
        ? t('web.logs.message_dns_removed_domain', { device: d, domain: data.domain })
        : t('web.logs.message_dns_removed', { device: d }),
  },
  dev: {
    category: t('web.logs.category_developer'),
    icon: WrenchScrewdriverIcon,
    message: (d, data) => {
      const title = data.title as string | undefined;
      const details = data.details as string | undefined;
      return title
        ? details
          ? `${title}: ${details}`
          : title
        : t('web.logs.message_developer', { device: d });
    },
  },
  heartbeat: {
    category: t('web.logs.category_daily_check_in'),
    icon: ActivityIcon,
    message: () => t('web.logs.message_heartbeat'),
  },
};

export const LOG_CATEGORIES = [...new Set(Object.values(LOG_KIND_TABLE).map((v) => v.category))];

export function getLogCategory(log: DataLog): string {
  const key = getLogCaseKey(log);
  if (key === 'unknown') return (log.type ?? '').replace(/_/g, ' ');
  return LOG_KIND_TABLE[key].category;
}

export function LogIcon({ log }: { log: DataLog }) {
  const key = getLogCaseKey(log);
  const IconComp = key === 'unknown' ? ActivityIcon : LOG_KIND_TABLE[key].icon;
  return <IconComp />;
}

/** Base URL of the help page documenting every log type. */
export const LOG_TYPES_HELP_URL = `${LANDING_URL}/help/web/log-types`;

/** URL of the help page explaining the concern percentage/levels. */
export const CONCERN_HELP_URL = `${LANDING_URL}/help/web/concern-scores`;

/** Slugified anchor for a log's section on the log-types help page. Mirrors the
 * id markdown generates from the matching heading (the category title). */
export function getLogHelpAnchor(log: DataLog): string {
  return getLogCategory(log)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Deep link to the specific log type's section on the help page. */
export function getLogHelpUrl(log: DataLog): string {
  return `${LOG_TYPES_HELP_URL}#${getLogHelpAnchor(log)}`;
}

export function getLogMessage(log: DataLog, deviceName: string): string {
  const key = getLogCaseKey(log);
  if (key === 'unknown') return t('web.logs.message_unknown', { device: deviceName });
  return LOG_KIND_TABLE[key].message(deviceName, log.data);
}

export const LOG_TYPES = [
  'screenshot',
  'screenshot_skipped',
  'screenshot_missed',
  'system_login',
  'system_logout',
  'user_stop',
  'user_start',
  'repeated_restarts',
  'alert',
  'capture_failed',
  'protected_screen',
  'dns_filter_inactive',
  'dns_filter_active',
  'dns_filter_check_removed',
  'dev',
  'heartbeat',
  // Pre-rewrite wire shapes, kept so already-stored logs still render.
  'lifecycle',
  'lifecycle_alert',
] as const;

const _dayLabelFmt = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
export function formatDayLabel(ms: number): string {
  return _dayLabelFmt.format(new Date(ms));
}

const _dayAndTimeFmt = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});
export function formatDayAndTime(ms: number): string {
  return _dayAndTimeFmt.format(new Date(ms));
}

export function EventImage({
  eventId,
  viewerId,
  onClick,
}: {
  eventId: string;
  viewerId: string;
  onClick?: () => void;
}) {
  const [imgSrc, setImgSrc] = useState<string | null>(null);

  useEffect(() => {
    let url: string | null = null;
    loadEventImage(viewerId, eventId)
      .then((bytes) => {
        if (!bytes) return;
        url = URL.createObjectURL(
          new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/webp' }),
        );
        setImgSrc(url);
      })
      .catch(() => {});
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [viewerId, eventId]);

  if (!imgSrc) return <div class="logs-thumb-placeholder" />;

  if (onClick) {
    return (
      <button
        class="logs-thumb-button"
        type="button"
        onClick={onClick}
        aria-label={t('web.logs.view_screenshot')}
      >
        <img
          class="logs-thumb-image"
          src={imgSrc}
          alt={t('web.logs.screenshot_alt')}
          loading="lazy"
        />
      </button>
    );
  }

  return <img class="logs-thumb-image" src={imgSrc} alt="" loading="lazy" />;
}

export function LogDetailDialog({
  item,
  deviceName,
  onClose,
  viewerId,
  onPrev,
  onNext,
}: {
  item: FeedLog;
  deviceName: (id: string) => string;
  onClose: () => void;
  viewerId: string;
  /** Step to the previous log in the surrounding view; omitted at the start. */
  onPrev?: () => void;
  /** Step to the next log in the surrounding view; omitted at the end. */
  onNext?: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const advancedRef = useRef<HTMLDialogElement>(null);
  const [imgSrc, setImgSrc] = useState<string | null>(null);
  /** Object URL currently held by `imgSrc`, revoked only once it's replaced. */
  const imgUrlRef = useRef<string | null>(null);
  const metadata = getLogMetadata(item);
  const scoredImages = getScoredImages(item);
  const riskLabel = describeConcern(item.risk) ?? t('web.logs.concern_unavailable');
  const riskLevel = getRiskLevel(item.risk);
  const riskBadge =
    riskLevel === 'low' ? (
      <span class="logs-detail-risk-neutral">{riskLabel}</span>
    ) : (
      <ConcernBadge level={riskLevel}>{riskLabel}</ConcernBadge>
    );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    dialog.addEventListener('close', onClose);
    return () => dialog.removeEventListener('close', onClose);
  }, []);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
      // The Advanced dialog sits on top; let it have Escape and the arrows.
      if (advancedRef.current?.open) return;
      if (e.key === 'ArrowLeft' && onPrev) {
        e.preventDefault();
        onPrev();
      } else if (e.key === 'ArrowRight' && onNext) {
        e.preventDefault();
        onNext();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onPrev, onNext]);

  /** The step buttons live in the header, so they hold one spot regardless of
   * the log's type — they're rendered even at the ends of the list, disabled,
   * rather than disappearing and shifting the row. */
  const stepButtons = (
    <div class="logs-detail-step">
      <button
        class="logs-detail-step-button"
        type="button"
        aria-label={t('web.logs.previous_log')}
        disabled={!onPrev}
        onClick={() => onPrev?.()}
      >
        <ChevronLeftIcon />
      </button>
      <button
        class="logs-detail-step-button"
        type="button"
        aria-label={t('web.logs.next_log')}
        disabled={!onNext}
        onClick={() => onNext?.()}
      >
        <ChevronRightIcon />
      </button>
    </div>
  );

  useEffect(
    () => () => {
      if (imgUrlRef.current) URL.revokeObjectURL(imgUrlRef.current);
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;

    // Stepping with the arrows swaps `item` in place. The previous picture stays
    // up until the new one has decoded — clearing it first flashes an empty
    // dialog, and collapses its height, on every step.
    const show = (bytes: Uint8Array) => {
      if (cancelled) return;
      const url = URL.createObjectURL(
        new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/webp' }),
      );
      if (imgUrlRef.current) URL.revokeObjectURL(imgUrlRef.current);
      imgUrlRef.current = url;
      setImgSrc(url);
    };

    const clear = () => {
      if (cancelled) return;
      if (imgUrlRef.current) URL.revokeObjectURL(imgUrlRef.current);
      imgUrlRef.current = null;
      setImgSrc(null);
    };

    if (item.image_w !== undefined) {
      loadEventImage(viewerId, item.id)
        .then((bytes) => (bytes ? show(bytes) : clear()))
        .catch(clear);
    } else {
      clear();
    }

    return () => {
      cancelled = true;
    };
  }, [item.id, viewerId]);

  return (
    <Dialog dialogRef={dialogRef} size="lg" class="logs-detail-dialog">
      <DialogHeader
        actions={
          <>
            {stepButtons}
            {riskBadge}
            <a
              class="logs-detail-help-link"
              href={CONCERN_HELP_URL}
              target="_blank"
              rel="noreferrer"
              aria-label={t('web.logs.concern_help')}
              title={t('web.logs.concern_help')}
            >
              <InformationCircleIcon />
            </a>
          </>
        }
      >
        <span class="logs-detail-title">
          <span class="logs-detail-title-icon">
            <LogIcon log={item} />
          </span>
          {getLogCategory(item)}
        </span>
      </DialogHeader>

      <div class="logs-detail-body">
        <div class="logs-detail-summary">
          <p class="logs-detail-message">{getLogMessage(item, deviceName(item.device_id))}</p>
          <p class="logs-detail-time">
            {t('web.logs.date_at_time', {
              date: formatDate(item.ts),
              time: formatTime(item.ts),
            })}
          </p>
        </div>
        <div class="logs-detail-media">
          {imgSrc ? (
            <img class="logs-detail-image" src={imgSrc} alt={t('web.logs.dialog_screenshot_alt')} />
          ) : (
            /* A log with no picture gets an enlarged echo of its gallery tile,
               so the media area holds the same object you clicked. */
            <div class="logs-detail-preview">
              <span class="logs-detail-preview-icon">
                <LogIcon log={item} />
              </span>
              <span class="logs-detail-preview-type">{getLogCategory(item)}</span>
            </div>
          )}
        </div>
      </div>

      <div class="logs-detail-footer">
        {metadata.length > 0 && (
          <Button variant="ghost" type="button" onClick={() => advancedRef.current?.showModal()}>
            {t('web.logs.advanced')}
          </Button>
        )}
        <Button variant="ghost" href={getLogHelpUrl(item)} target="_blank" rel="noreferrer">
          {t('web.logs.learn_more')}
        </Button>
      </div>

      <Dialog dialogRef={advancedRef} size="md" class="logs-advanced-dialog">
        <DialogHeader>{t('web.logs.advanced_title')}</DialogHeader>
        <dl class="logs-meta logs-detail-meta">
          {metadata.map(([key, value], i) => (
            <>
              <dt key={`k-${i}`}>{key}</dt>
              <dd key={`v-${i}`}>{value}</dd>
            </>
          ))}
        </dl>
        {scoredImages && <ScoredImages images={scoredImages} />}
      </Dialog>
    </Dialog>
  );
}
