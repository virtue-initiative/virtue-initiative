import { getCollection } from 'astro:content';
import { gate } from './site-gate';
import { isVisible } from './release-gate';

// Posts the site being built shows: not a draft, and not held back for a later release (LAND-015).
export const getPublishedPosts = () =>
  getCollection('blog', ({ data }) => !data.draft && isVisible(data.release, gate));
