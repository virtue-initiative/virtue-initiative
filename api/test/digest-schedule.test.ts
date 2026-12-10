import { describe, expect, it } from 'vitest';
import { getDigestWindowForRun, reportDateForWindow } from '../src/lib/digest-schedule';

const HOUR = 60 * 60 * 1000;

describe('Digest windows (API-057)', () => {
  it('covers the calendar day, so a 12:56 am screenshot is in the next day digest', () => {
    // 06:05 New York on Jan 9 (EST, UTC-5) covers Jan 8, midnight to midnight.
    const now = Date.UTC(2026, 0, 9, 11, 5);
    const window = getDigestWindowForRun({ cadence: 'daily', now, timezone: 'America/New_York' })!;
    expect(window).toMatchObject({ start: Date.UTC(2026, 0, 8, 5), end: Date.UTC(2026, 0, 9, 5) });
    // 12:56 am on Jan 9 local is not in Jan 8's digest, and links to Jan 9's report.
    const screenshot = Date.UTC(2026, 0, 9, 5, 56);
    expect(screenshot >= window.end).toBe(true);
    expect(reportDateForWindow(window, 'America/New_York')).toBe('2026-01-08');
  });

  it('covers Monday to Sunday in a weekly digest sent on Monday morning', () => {
    const now = Date.UTC(2026, 0, 5, 6, 5);
    const window = getDigestWindowForRun({ cadence: 'weekly', now, timezone: 'UTC' })!;
    expect(window).toMatchObject({ start: Date.UTC(2025, 11, 29), end: Date.UTC(2026, 0, 5) });
    expect(reportDateForWindow(window, 'UTC')).toBe('2026-01-04');
    expect(
      getDigestWindowForRun({ cadence: 'weekly', now: now + 24 * HOUR, timezone: 'UTC' }),
    ).toBeNull();
  });

  it('still sends only during the hour starting at 06:00 local', () => {
    const at = (h: number, m: number) =>
      getDigestWindowForRun({ cadence: 'daily', now: Date.UTC(2026, 0, 6, h, m), timezone: 'UTC' });
    expect(at(5, 59)).toBeNull();
    expect(at(6, 0)).not.toBeNull();
    expect(at(6, 59)).not.toBeNull();
    expect(at(7, 0)).toBeNull();
  });

  it('gives a 23 hour window on the spring-forward day', () => {
    // US clocks went forward on Mar 8, 2026. The digest sent Mar 9 covers it.
    const now = Date.UTC(2026, 2, 9, 10, 5); // 06:05 EDT
    const window = getDigestWindowForRun({ cadence: 'daily', now, timezone: 'America/New_York' })!;
    expect(window).toMatchObject({ start: Date.UTC(2026, 2, 8, 5), end: Date.UTC(2026, 2, 9, 4) });
    expect(window.end - window.start).toBe(23 * HOUR);
    expect(reportDateForWindow(window, 'America/New_York')).toBe('2026-03-08');
  });

  it('gives a 25 hour window on the fall-back day', () => {
    // US clocks went back on Nov 1, 2026.
    const now = Date.UTC(2026, 10, 2, 11, 5); // 06:05 EST
    const window = getDigestWindowForRun({ cadence: 'daily', now, timezone: 'America/New_York' })!;
    expect(window).toMatchObject({
      start: Date.UTC(2026, 10, 1, 4),
      end: Date.UTC(2026, 10, 2, 5),
    });
    expect(window.end - window.start).toBe(25 * HOUR);
    expect(reportDateForWindow(window, 'America/New_York')).toBe('2026-11-01');
  });

  it('starts a week that spans a clock change at local midnight', () => {
    // The week of Mar 2 to Mar 8, 2026 in New York is 167 hours long.
    const now = Date.UTC(2026, 2, 9, 10, 5);
    const window = getDigestWindowForRun({ cadence: 'weekly', now, timezone: 'America/New_York' })!;
    expect(window).toMatchObject({ start: Date.UTC(2026, 2, 2, 5), end: Date.UTC(2026, 2, 9, 4) });
    expect(reportDateForWindow(window, 'America/New_York')).toBe('2026-03-08');
    // Each day starts at its own local midnight, and the last one has 23 hours.
    expect(window.days.map((day) => day.date)).toEqual([
      '2026-03-02',
      '2026-03-03',
      '2026-03-04',
      '2026-03-05',
      '2026-03-06',
      '2026-03-07',
      '2026-03-08',
    ]);
    expect(window.days[6].start).toBe(Date.UTC(2026, 2, 8, 5));
    expect(window.end - window.days[6].start).toBe(23 * HOUR);
  });

  it('handles a timezone ahead of UTC', () => {
    // Sydney is UTC+11 on Jan 6. 06:05 there is Jan 5, 19:05 UTC.
    const now = Date.UTC(2026, 0, 5, 19, 5);
    const window = getDigestWindowForRun({ cadence: 'daily', now, timezone: 'Australia/Sydney' })!;
    expect(window).toMatchObject({
      start: Date.UTC(2026, 0, 4, 13),
      end: Date.UTC(2026, 0, 5, 13),
    });
    expect(reportDateForWindow(window, 'Australia/Sydney')).toBe('2026-01-05');
  });

  it('starts the day at the jump where the clocks skip midnight', () => {
    // Beirut, 2024-03-31: clocks went from 00:00 straight to 01:00 (UTC+2 to UTC+3).
    const tz = 'Asia/Beirut';
    const mar30 = getDigestWindowForRun({
      cadence: 'daily',
      now: Date.UTC(2024, 2, 31, 3, 5),
      timezone: tz,
    })!;
    const mar31 = getDigestWindowForRun({
      cadence: 'daily',
      now: Date.UTC(2024, 3, 1, 3, 5),
      timezone: tz,
    })!;
    expect(mar30.end).toBe(Date.UTC(2024, 2, 30, 22));
    expect(mar31).toMatchObject({
      start: Date.UTC(2024, 2, 30, 22),
      end: Date.UTC(2024, 2, 31, 21),
    });
    expect(reportDateForWindow(mar31, tz)).toBe('2024-03-31');
  });
});
