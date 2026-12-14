import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { checkLicense } from '@virtueinitiative/shared-web/notices';

// WEB-075: the build writes the notices file, so this runs the real production build into a
// temporary folder and reads what it wrote.
describe('third party notices file (WEB-075)', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'virtue-web-build-'));
  afterAll(() => rmSync(outDir, { recursive: true, force: true }));

  let notices = '';
  it('is written to the build output and names every shipped package with its license text', () => {
    // A child process, because the prerender step does not run inside the test's fake browser.
    const run = spawnSync('bunx', ['vite', 'build', '--outDir', outDir, '--emptyOutDir'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    expect(run.stderr + run.stdout).toContain('built in');
    expect(run.status).toBe(0);
    notices = readFileSync(join(outDir, 'third-party-licenses.txt'), 'utf8');

    // Packages in the main bundle, and the cache worker's.
    expect(notices).toMatch(/^preact \d+\.\d+\.\d+\nLicense: MIT$/m);
    expect(notices).toMatch(/^@hpke\/core /m);
    expect(notices).toMatch(/^@sqlite\.org\/sqlite-wasm /m);
    // The text of the license, not only its name.
    expect(notices).toContain('Permission is hereby granted, free of charge');
    expect(notices).toContain('Apache License');
    // Whatever the allowlist let through is on it.
    for (const [, license] of notices.matchAll(/^License: (.+)$/gm)) {
      expect(() => checkLicense('x', license)).not.toThrow();
    }
  }, 120_000);

  it('leaves out build and test tools and the product itself', () => {
    expect(notices).not.toMatch(/^vitest /m);
    expect(notices).not.toMatch(/^vite /m);
    expect(notices).not.toMatch(/^typescript /m);
    expect(notices).not.toMatch(/^@virtueinitiative\//m);
  });
});

describe('license allowlist (WEB-075)', () => {
  it.each([
    'MIT',
    'Apache-2.0',
    'BSD-3-Clause',
    'ISC',
    '0BSD',
    'OFL-1.1',
    'CC0-1.0',
    '(MIT OR Apache-2.0)',
  ])('allows %s', (license) => {
    expect(checkLicense('pkg', license)).toBe(license);
  });

  it('allows a package that offers a choice when one option is allowed', () => {
    expect(() => checkLicense('pkg', '(MPL-2.0 OR Apache-2.0)')).not.toThrow();
  });

  it.each([
    'GPL-3.0-only',
    'AGPL-3.0-or-later',
    'MIT AND GPL-3.0-only',
    'SEE LICENSE IN LICENSE.txt',
  ])('fails the build for %s', (license) => {
    expect(() => checkLicense('pkg', license)).toThrow(/pkg.*not allowed/);
  });

  it.each([undefined, null, ''])(
    'fails the build when a package names no license (%s)',
    (license) => {
      expect(() => checkLicense('pkg', license)).toThrow(/pkg.*does not name a license/);
    },
  );
});
