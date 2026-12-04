import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  STATUSES,
  groupRoadmap,
  parseRoadmapFile,
  monthLabel,
  roadmapItemSchema,
  versionSlug,
  type RoadmapItem,
} from './roadmap';

const item = (over: Partial<RoadmapItem> & { id: string }): RoadmapItem => ({
  title: over.id,
  status: 'planned',
  description: 'A thing.',
  ...over,
});

describe('roadmap grouping', () => {
  it('shows statuses in order and leaves out empty ones (LAND-003)', () => {
    const groups = groupRoadmap(
      [
        item({ id: 'a', status: 'shipped', shipped: '2026-01' }),
        item({ id: 'b', status: 'exploring' }),
        item({ id: 'c', status: 'in-progress' }),
      ],
      new Set(),
    );
    expect(groups.map((g) => g.status)).toEqual(['in-progress', 'exploring', 'shipped']);
    expect(STATUSES).toEqual(['in-progress', 'planned', 'exploring', 'shipped']);
  });

  it('keeps file order for open items and sorts shipped newest first (LAND-006)', () => {
    const groups = groupRoadmap(
      [
        item({ id: 'z', status: 'planned' }),
        item({ id: 'a', status: 'planned' }),
        item({ id: 'old', status: 'shipped', shipped: '2026-03' }),
        item({ id: 'new1', status: 'shipped', shipped: '2026-11' }),
        item({ id: 'new2', status: 'shipped', shipped: '2026-11' }),
      ],
      new Set(),
    );
    expect(groups[0].items.map((i) => i.id)).toEqual(['z', 'a']);
    expect(groups[1].items.map((i) => i.id)).toEqual(['new1', 'new2', 'old']);
  });

  it('keeps the order of the file even when the loader sorts by id (LAND-006)', () => {
    const text =
      '- {id: z, title: Z, status: planned, description: D}\n- {id: a, title: A, status: planned, description: D}\n';
    const parsed = parseRoadmapFile(text) as unknown as RoadmapItem[];
    const shuffled = [...parsed].sort((x, y) => x.id.localeCompare(y.id));
    const [group] = groupRoadmap(shuffled, new Set());
    expect(group.items.map((i) => i.id)).toEqual(['z', 'a']);
  });

  it('rejects a repeated item id (LAND-005)', () => {
    expect(() => groupRoadmap([item({ id: 'a' }), item({ id: 'a' })], new Set())).toThrow(
      /used twice/,
    );
  });
});

describe('roadmap release notes links', () => {
  const shipped = { status: 'shipped', shipped: '2026-11' } as const;

  it('finds the post for a version when it exists (LAND-007)', () => {
    const [group] = groupRoadmap(
      [item({ id: 'a', ...shipped, version: '0.1.9' })],
      new Set(['release-0-1-9']),
    );
    expect(group.items[0].notesSlug).toBe('release-0-1-9');
    expect(versionSlug('0.1.9')).toBe('release-0-1-9');
  });

  it('leaves the link off when there is no post for the version (LAND-007)', () => {
    const [group] = groupRoadmap([item({ id: 'a', ...shipped, version: '0.1.5' })], new Set());
    expect(group.items[0].notesSlug).toBeUndefined();
  });

  it('uses a named post, and fails the build when it is missing (LAND-007)', () => {
    const named = item({ id: 'a', ...shipped, notes: 'beta-release' });
    expect(groupRoadmap([named], new Set(['beta-release']))[0].items[0].notesSlug).toBe(
      'beta-release',
    );
    expect(() => groupRoadmap([named], new Set())).toThrow(/does not exist/);
  });

  it('writes the month in words (LAND-007)', () => {
    expect(monthLabel('2026-11')).toBe('November 2026');
    expect(monthLabel('2026-01')).toBe('January 2026');
  });
});

describe('roadmap item schema', () => {
  const base = { title: 'T', status: 'planned', description: 'D' };

  it('accepts an open item with an area and an issue (LAND-004)', () => {
    expect(roadmapItemSchema.safeParse({ ...base, area: 'Mac', issue: 5 }).success).toBe(true);
  });

  it('requires a month on shipped items only (LAND-004)', () => {
    expect(roadmapItemSchema.safeParse({ ...base, status: 'shipped' }).success).toBe(false);
    expect(
      roadmapItemSchema.safeParse({ ...base, status: 'shipped', shipped: '2026-11' }).success,
    ).toBe(true);
    expect(roadmapItemSchema.safeParse({ ...base, shipped: '2026-11' }).success).toBe(false);
  });

  it('rejects an unknown status, an unknown area and a bad month (LAND-005)', () => {
    expect(roadmapItemSchema.safeParse({ ...base, status: 'done' }).success).toBe(false);
    expect(roadmapItemSchema.safeParse({ ...base, area: 'Toaster' }).success).toBe(false);
    expect(
      roadmapItemSchema.safeParse({ ...base, status: 'shipped', shipped: '2026-13' }).success,
    ).toBe(false);
  });

  it('accepts every item in roadmap.yaml (LAND-005)', () => {
    const items = parse(readFileSync(new URL('../content/roadmap.yaml', import.meta.url), 'utf8'));
    expect(items.length).toBeGreaterThan(0);
    for (const entry of items) {
      const { id, ...data } = entry;
      expect(id).toBeTruthy();
      const result = roadmapItemSchema.safeParse(data);
      expect(result.success, `${id}: ${result.error?.message}`).toBe(true);
    }
  });
});
