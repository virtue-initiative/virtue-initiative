// LAND-015: reads the help pages and blog posts from disk for the build's link check.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { brokenLinkMessage, brokenReleaseLinks, type SitePage } from './release-directives';
import type { Gate } from './release-gate';

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : /\.mdx?$/.test(entry.name) ? [full] : [];
  });
}

export function readPages(contentDir: string, repoRoot: string): SitePage[] {
  const pages: SitePage[] = [];
  for (const [folder, prefix] of [
    ['help', '/help/'],
    ['blog', '/blog/'],
  ] as const) {
    const base = path.join(contentDir, folder);
    for (const file of filesUnder(base)) {
      const text = readFileSync(file, 'utf8');
      const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
      const data = match ? (parse(match[1]) ?? {}) : {};
      const slug = path
        .relative(base, file)
        .split(path.sep)
        .join('/')
        .replace(/\.mdx?$/, '')
        .replace(/\/index$/, '');
      pages.push({
        file: path.relative(repoRoot, file).split(path.sep).join('/'),
        href: prefix + slug,
        release: data.release === undefined ? undefined : String(data.release),
        markdown: match ? match[2] : text,
      });
    }
  }
  return pages;
}

export function checkReleaseLinks(contentDir: string, repoRoot: string, gate: Gate) {
  const broken = brokenReleaseLinks(readPages(contentDir, repoRoot), gate);
  if (broken.length > 0) throw new Error(brokenLinkMessage(broken));
}
