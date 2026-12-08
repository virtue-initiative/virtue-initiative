import { z } from 'astro/zod';
import { parse } from 'yaml';

// The roadmap page's data rules (LAND-003 to LAND-007). The items live in
// src/content/roadmap.yaml and the page is src/pages/roadmap.astro.

export const STATUSES = ['in-progress', 'planned', 'exploring', 'shipped'] as const;
export type Status = (typeof STATUSES)[number];

// Shown in this order, each with a one-sentence meaning (LAND-003).
export const STATUS_INFO: Record<Status, { heading: string; meaning: string }> = {
  'in-progress': { heading: 'In progress', meaning: 'We are working on these now.' },
  planned: {
    heading: 'Planned',
    meaning: 'We intend to build these, and have not started yet.',
  },
  exploring: {
    heading: 'Exploring',
    meaning: 'We are considering these and have not decided. They are not promises.',
  },
  shipped: { heading: 'Shipped', meaning: 'These are out, and you can use them.' },
};

export const AREAS = [
  'Web app',
  'Windows',
  'Mac',
  'Linux',
  'Android',
  'iPhone',
  'Browser extension',
  'Server',
  'Website',
] as const;

export const roadmapItemSchema = z
  .object({
    title: z.string().min(1),
    status: z.enum(STATUSES),
    description: z.string().min(1),
    area: z.enum(AREAS).optional(),
    issue: z.number().int().positive().optional(),
    // The month it shipped, as YYYY-MM.
    shipped: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'must be a month like 2026-11')
      .optional(),
    version: z.string().min(1).optional(),
    // A blog post slug, for something that shipped without a version.
    notes: z.string().min(1).optional(),
    // Where the item is in the file. Set by parseRoadmapFile, not written by hand.
    position: z.number().int().optional(),
  })
  .superRefine((item, ctx) => {
    if (item.status === 'shipped') {
      if (!item.shipped) {
        ctx.addIssue({ code: 'custom', path: ['shipped'], message: 'shipped items need a month' });
      }
    } else {
      for (const key of ['shipped', 'version', 'notes'] as const) {
        if (item[key] !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `only shipped items can have ${key}`,
          });
        }
      }
    }
  });

// Reads roadmap.yaml. The content collection hands items back sorted by id, so each
// item records its place in the file, which is the order of open items (LAND-006).
export function parseRoadmapFile(text: string): Record<string, unknown>[] {
  const items = parse(text);
  if (!Array.isArray(items)) throw new Error('roadmap.yaml must be a list of items');
  return items.map((item, position) => ({ ...item, position }));
}

export type RoadmapItem = z.infer<typeof roadmapItemSchema> & { id: string };

export const ISSUES_URL = 'https://github.com/virtue-initiative/virtue-initiative/issues';

export function issueUrl(issue: number): string {
  return `${ISSUES_URL}/${issue}`;
}

// The release notes post for a version: 0.1.9 -> release-0-1-9.
export function versionSlug(version: string): string {
  return `release-${version.replaceAll('.', '-')}`;
}

// "2026-11" -> "November 2026".
export function monthLabel(month: string): string {
  const [year, m] = month.split('-').map(Number);
  return new Date(Date.UTC(year, m - 1, 1)).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export type RoadmapEntry = RoadmapItem & { notesSlug?: string };

// The release notes post an item links to, or undefined when there is none. A
// `notes` field naming a missing post is an error, so a typo fails the build.
export function findNotes(item: RoadmapItem, postSlugs: Set<string>): string | undefined {
  if (item.notes !== undefined) {
    if (!postSlugs.has(item.notes)) {
      throw new Error(
        `Roadmap item "${item.id}" names a blog post that does not exist: ${item.notes}`,
      );
    }
    return item.notes;
  }
  if (item.version !== undefined) {
    const slug = versionSlug(item.version);
    return postSlugs.has(slug) ? slug : undefined;
  }
  return undefined;
}

// Groups the items for the page (LAND-003, LAND-006). Items without a position keep the order given.
export function groupRoadmap(
  items: RoadmapItem[],
  postSlugs: Set<string>,
): { status: Status; items: RoadmapEntry[] }[] {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) throw new Error(`Roadmap item id is used twice: ${item.id}`);
    seen.add(item.id);
  }
  const entries: RoadmapEntry[] = [...items]
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((item) => ({ ...item, notesSlug: findNotes(item, postSlugs) }));
  return STATUSES.map((status) => {
    const inStatus = entries.filter((item) => item.status === status);
    if (status === 'shipped') {
      // Array.prototype.sort is stable, so months that tie keep their file order.
      inStatus.sort((a, b) => (b.shipped ?? '').localeCompare(a.shipped ?? ''));
    }
    return { status, items: inStatus };
  }).filter((group) => group.items.length > 0);
}
