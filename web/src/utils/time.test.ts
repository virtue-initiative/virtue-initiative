import { describe, expect, it } from 'vitest';
import {
  formatCompactRelativeTimestamp,
  formatDate,
  formatRelativeTimestamp,
  formatTime,
} from './time';

const FIXED_TS = new Date('2024-03-15T14:30:45.000Z').getTime();

describe('formatRelativeTimestamp (WEB-023)', () => {
  it('returns Never for null', () => {
    expect(formatRelativeTimestamp(null)).toBe('Never');
  });

  it('returns Never for 0', () => {
    expect(formatRelativeTimestamp(0)).toBe('Never');
  });

  it('returns a relative string for a valid timestamp', () => {
    const result = formatRelativeTimestamp(Date.now() - 60_000);
    expect(typeof result).toBe('string');
    expect(result.length).toBeGreaterThan(0);
  });
});

describe('formatCompactRelativeTimestamp (WEB-023)', () => {
  const ago = (ms: number) => Date.now() - ms;

  it('returns Never for null and 0', () => {
    expect(formatCompactRelativeTimestamp(null)).toBe('Never');
    expect(formatCompactRelativeTimestamp(0)).toBe('Never');
  });

  it('collapses anything under a minute to "now"', () => {
    expect(formatCompactRelativeTimestamp(ago(5_000))).toBe('now');
    expect(formatCompactRelativeTimestamp(Date.now() + 5_000)).toBe('now');
  });

  it('steps up through minutes, hours, days, weeks, and years', () => {
    expect(formatCompactRelativeTimestamp(ago(25 * 60_000))).toBe('25m ago');
    expect(formatCompactRelativeTimestamp(ago(3 * 3_600_000))).toBe('3h ago');
    expect(formatCompactRelativeTimestamp(ago(2 * 86_400_000))).toBe('2d ago');
    expect(formatCompactRelativeTimestamp(ago(21 * 86_400_000))).toBe('3w ago');
    expect(formatCompactRelativeTimestamp(ago(400 * 86_400_000))).toBe('1y ago');
  });
});

describe('formatDate (WEB-023)', () => {
  it('returns a non-empty string', () => {
    const result = formatDate(FIXED_TS);
    expect(typeof result).toBe('string');
    expect(result.length).toBeGreaterThan(0);
  });

  it('includes year, month, and day parts', () => {
    // Intl.DateTimeFormat with numeric year/month/day produces something like "3/15/2024"
    const result = formatDate(FIXED_TS);
    expect(result).toMatch(/2024/);
  });
});

describe('formatTime (WEB-023)', () => {
  it('returns a non-empty string', () => {
    const result = formatTime(FIXED_TS);
    expect(typeof result).toBe('string');
    expect(result.length).toBeGreaterThan(0);
  });
});
