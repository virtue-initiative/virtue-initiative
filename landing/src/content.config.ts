import { defineCollection } from 'astro:content';
import { file, glob } from 'astro/loaders';
import { z } from 'astro/zod';
import { releaseField } from './lib/release-gate';
import { parseRoadmapFile, roadmapItemSchema } from './lib/roadmap';

const blog = defineCollection({
  loader: glob({ pattern: '**/*.{md,mdx}', base: './src/content/blog' }),
  schema: z.object({
    title: z.string(),
    // The newsletter's email subject, when it shouldn't be the title (api-donate/README.md).
    subject: z.string().optional(),
    description: z.string(),
    // How the newsletter email ends, instead of "Thanks for reading," and the author. The blog page
    // does not show it (api-donate/README.md).
    signature: z.string().optional(),
    // Fun trick to set time to 00:00:00, so that the date is actually correct
    pubDate: z.coerce.date().transform((date) => new Date(date.toISOString().split('T')[0] + ' ')),
    author: z.string().optional(),
    draft: z.boolean().default(false),
    // Held back from the production site until this version is the stable release (LAND-015).
    release: releaseField(z),
  }),
});

// The roadmap page's items (LAND-005). A bad item fails the build.
const roadmap = defineCollection({
  loader: file('src/content/roadmap.yaml', { parser: parseRoadmapFile }),
  schema: roadmapItemSchema,
});

export const collections = { blog, roadmap };
