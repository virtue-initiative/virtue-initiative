// LAND-014: the licenses page shows the web app's notices next to the website's, so the
// site build needs the file the web app's own build writes (WEB-075). This runs that build
// into a temporary folder, which takes a few seconds, and copies the file to
// src/data/web-third-party-licenses.txt. It exits with an error when the web build fails,
// including when a package there has no license or a license that is not allowed.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webDir = path.resolve(root, '..', 'web');
const target = path.join(root, 'src', 'data', 'web-third-party-licenses.txt');

const outDir = mkdtempSync(path.join(tmpdir(), 'virtue-web-notices-'));
try {
  const run = spawnSync('bunx', ['vite', 'build', '--outDir', outDir, '--emptyOutDir'], {
    cwd: webDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const file = path.join(outDir, 'third-party-licenses.txt');
  if (run.status !== 0 || !existsSync(file)) {
    process.stderr.write(run.stdout + run.stderr);
    throw new Error('The web app build did not produce third-party-licenses.txt.');
  }
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(file, target);
  console.log(`Wrote web app notices to ${path.relative(root, target)}`);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
