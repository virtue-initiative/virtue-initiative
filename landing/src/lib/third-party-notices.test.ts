// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

// LAND-014: the build writes the notices file and the page, so this runs the real site build
// into a temporary folder and reads what it wrote.
describe('third party notices (LAND-014)', () => {
  // Inside the project, because Astro moves files from its own folders into the output.
  const cache = join(process.cwd(), 'node_modules', '.cache');
  mkdirSync(cache, { recursive: true });
  const outDir = mkdtempSync(join(cache, 'notices-build-'));
  afterAll(() => rmSync(outDir, { recursive: true, force: true }));

  const read = (file: string) => readFileSync(join(outDir, file), 'utf8');

  it('builds both notices files, the page, the footer link and the sitemap entry', () => {
    // download.astro imports src/data/releases.json, which is not checked in. `bun run build`
    // makes it in its prebuild step; this test runs astro directly, so it does the same.
    const web = spawnSync('bun', ['./scripts/build-web-notices.mjs'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    expect(web.stderr + web.stdout).toContain('Wrote web app notices');
    expect(web.status).toBe(0);

    const prepare = spawnSync('bun', ['./scripts/prepare-release-data.mjs'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    expect(prepare.stderr + prepare.stdout).toContain('release data');
    expect(prepare.status).toBe(0);

    // A production build needs the stable version once a page holds something back (LAND-015).
    const run = spawnSync('bunx', ['astro', 'build', '--outDir', outDir], {
      cwd: process.cwd(),
      env: { ...process.env, VIRTUE_STABLE_VERSION: '0.1.10' },
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    expect(run.stderr + run.stdout).toContain('Complete!');
    expect(run.status).toBe(0);

    const notices = read('third-party-licenses.txt');
    // A package in the client bundle, and one that is only a transitive dependency of mermaid.
    expect(notices).toMatch(/^preact \d+\.\d+\.\d+\nLicense: MIT$/m);
    expect(notices).toMatch(/^mermaid /m);
    expect(notices).toMatch(/^d3-array /m);
    expect(notices).toContain('Permission is hereby granted, free of charge');
    // The font embedded in security-flow.svg, with its license.
    expect(notices).toMatch(/^Excalifont .*\nLicense: OFL-1.1$/m);
    expect(notices).toContain('SIL OPEN FONT LICENSE Version 1.1');
    expect(notices).toContain('Copyright (c) 2024 by Excalidraw');
    // Not shipped: build tools, server-only packages and the project's own packages.
    expect(notices).not.toMatch(/^(astro|vite|vitest|typescript|preact-render-to-string) /m);
    expect(notices).not.toMatch(/^@virtueinitiative\//m);

    // The web app's notices, from its own build: a package only the web app bundles.
    const appNotices = read('web-app-third-party-licenses.txt');
    expect(appNotices).toMatch(/^preact \d+\.\d+\.\d+\nLicense: MIT$/m);
    expect(appNotices).toMatch(/^@hpke\/core /m);
    expect(appNotices).not.toMatch(/^mermaid /m);
    expect(notices).not.toMatch(/^@hpke\/core /m);

    const page = read('licenses.html');
    expect(page).toMatch(/<h1[^>]*>Third party licenses<\/h1>/);
    // Both sections are on the page, each with its raw file for visitors without JavaScript.
    expect(page).toMatch(/<h2[^>]*>Website<\/h2>/);
    expect(page).toMatch(/<h2[^>]*>Web app<\/h2>/);
    expect(page).toContain('href="/third-party-licenses.txt"');
    expect(page).toContain('href="/web-app-third-party-licenses.txt"');
    expect(read('index.html')).toMatch(/<a href="\/licenses">Third party licenses<\/a>/);
    expect(read('sitemap-0.xml')).toContain('https://virtueinitiative.org/licenses');
  }, 300_000);
});
