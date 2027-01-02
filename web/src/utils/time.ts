import { t } from '../generated/text';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';

dayjs.extend(relativeTime);

const agoFormatter = new Intl.RelativeTimeFormat('en', { style: 'narrow' });

const fullDateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'full',
  timeStyle: 'medium',
});

const durationFormatter = (unit: 'minute' | 'hour') =>
  new Intl.NumberFormat('en', { style: 'unit', unit, unitDisplay: 'long' });

/** A length of time in words: "1 minute", "25 minutes", "1.5 hours". */
export function formatDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return durationFormatter('minute').format(minutes);
  return durationFormatter('hour').format(Math.round(minutes / 6) / 10);
}

export function formatFullDateTime(timestamp: number): string {
  return fullDateTimeFormatter.format(new Date(timestamp));
}

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

export function formatRelativeTimestamp(timestamp: number | null): string {
  if (!timestamp) return t('web.time.never');
  return dayjs(timestamp).fromNow();
}

/**
 * Compact relative time ("Now", "25m ago", "3h ago", "2d ago", "6w ago",
 * "1y ago") for dense rows where the prose form of `formatRelativeTimestamp`
 * would blow out the column.
 */
export function formatCompactRelativeTimestamp(timestamp: number | null): string {
  if (!timestamp) return t('web.time.never');

  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return t('web.time.now');

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return agoFormatter.format(-minutes, 'minute');

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return agoFormatter.format(-hours, 'hour');

  const days = Math.floor(hours / 24);
  if (days < 7) return agoFormatter.format(-days, 'day');
  if (days < 365) return agoFormatter.format(-Math.floor(days / 7), 'week');

  return agoFormatter.format(-Math.floor(days / 365), 'year');
}

export function formatDate(timestamp: number): string {
  return dateFormatter.format(new Date(timestamp));
}

export function formatTime(timestamp: number): string {
  return timeFormatter.format(new Date(timestamp));
}
