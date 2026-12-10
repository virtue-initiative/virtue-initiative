import { DigestFrequency } from './email-domain';

export const DAY_MS = 24 * 60 * 60 * 1000;
const DIGEST_RUN_TOLERANCE_MS = 60 * 60 * 1000;

function get6amUtcMs(timezone: string, referenceMs: number): number {
  const dateStr = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(
    new Date(referenceMs),
  );
  const noonUtcMs = new Date(`${dateStr}T12:00:00Z`).getTime();
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date(noonUtcMs));

  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  const localMs = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  const offsetMs = localMs - noonUtcMs;
  return new Date(`${dateStr}T06:00:00Z`).getTime() - offsetMs;
}

// Offset of `timezone` from UTC at `ms`, in ms.
function offsetMsAt(timezone: string, ms: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  // Some engines print midnight as hour 24.
  const localMs = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour') % 24,
    get('minute'),
    get('second'),
  );
  return localMs - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant local midnight starts `dateStr` (YYYY-MM-DD) in `timezone`. It
 * uses the offset in force at that midnight, so a 23 or 25 hour day gets the
 * right start rather than 24 hours after the last one. Where the clocks jump
 * over midnight (Beirut, Cairo), the day starts at the jump.
 */
function localMidnightMs(timezone: string, dateStr: string): number {
  const utcMs = new Date(`${dateStr}T00:00:00Z`).getTime();
  const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
  // Midnight under the offset a day before and a day after: one of them is right,
  // and in a gap the earliest that falls on `dateStr` is the jump itself.
  const candidates = [
    utcMs - offsetMsAt(timezone, utcMs - DAY_MS),
    utcMs - offsetMsAt(timezone, utcMs + DAY_MS),
  ].filter((ms) => localDate.format(new Date(ms)) === dateStr);
  return candidates.length > 0 ? Math.min(...candidates) : utcMs - offsetMsAt(timezone, utcMs);
}

function shiftDate(dateStr: string, days: number): string {
  return new Date(new Date(`${dateStr}T12:00:00Z`).getTime() + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/**
 * The window a digest sent at `now` covers (API-057), or null if none is due.
 * Digests go out during the hour starting 06:00 local. A daily one covers the
 * local calendar day before; a weekly one, sent on Monday, the seven local
 * days Monday to Sunday before. The window runs from local midnight up to,
 * not including, the next local midnight. `days` lists each local day in it
 * with its start, since days are not always 24 hours.
 */
export function getDigestWindowForRun(input: {
  cadence: DigestFrequency;
  now: number;
  timezone: string;
}) {
  let sendAt = get6amUtcMs(input.timezone, input.now);

  if (input.now < sendAt) {
    sendAt = get6amUtcMs(input.timezone, input.now - DAY_MS);
  }

  if (input.now < sendAt || input.now >= sendAt + DIGEST_RUN_TOLERANCE_MS) {
    return null;
  }

  if (input.cadence === 'weekly') {
    const weekday = new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      timeZone: input.timezone,
    }).format(new Date(sendAt));
    if (weekday !== 'Mon') {
      return null;
    }
  }

  const sendDate = new Intl.DateTimeFormat('en-CA', { timeZone: input.timezone }).format(
    new Date(sendAt),
  );
  // The local days the window covers, oldest first.
  const dayCount = input.cadence === 'weekly' ? 7 : 1;
  const days = Array.from({ length: dayCount }, (_, i) => {
    const date = shiftDate(sendDate, i - dayCount);
    return { date, start: localMidnightMs(input.timezone, date) };
  });
  return { start: days[0].start, end: localMidnightMs(input.timezone, sendDate), days };
}

/**
 * The date the web app's report should open on for a digest window, as
 * YYYY-MM-DD in the recipient's timezone. Windows end at local midnight, so
 * the day (or last day of the week) they cover is the day of the last
 * millisecond before `end`, which is what the web app's report window ends on.
 */
export function reportDateForWindow(window: { end: number }, timezone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date(window.end - 1));
}
