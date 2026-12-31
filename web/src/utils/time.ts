import { t } from '../generated/text';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';

dayjs.extend(relativeTime);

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
 * Compact relative time ("now", "25m ago", "3h ago", "2d ago", "6w ago",
 * "1y ago") for dense rows where the prose form of `formatRelativeTimestamp`
 * would blow out the column.
 */
export function formatCompactRelativeTimestamp(timestamp: number | null): string {
  if (!timestamp) return t('web.time.never');

  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return t('web.time.now');

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return t('web.time.minutes_ago', { minutes });

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('web.time.hours_ago', { hours });

  const days = Math.floor(hours / 24);
  if (days < 7) return t('web.time.days_ago', { days });

  const weeks = Math.floor(days / 7);
  if (days < 365) return t('web.time.weeks_ago', { weeks });

  return t('web.time.years_ago', { years: Math.floor(days / 365) });
}

export function formatDate(timestamp: number): string {
  return dateFormatter.format(new Date(timestamp));
}

export function formatTime(timestamp: number): string {
  return timeFormatter.format(new Date(timestamp));
}
