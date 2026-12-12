#!/usr/bin/env bun
// Writes one third party notices file per client app (CLIENT-038).
//
//   bun scripts/notices.ts                  # every platform
//   bun scripts/notices.ts linux windows    # just these
//   bun scripts/notices.ts --out <dir>      # default client/target-notices
//
// Each file is <out>/<platform>/THIRD_PARTY_NOTICES.txt: a header,
// THIRD_PARTY_NOTICES.md, then every Rust crate the app links with the full
// text of the license it is used under. cargo-about (client/about.toml) finds
// the crates for the app's own targets, without build or dev dependencies, and
// fails on a license that is not allowed or can't be found, which fails this
// script. Needs `cargo about` (cargo install --locked cargo-about --features cli).
//
// Material that is not a Rust crate is added by the platform's packaging
// (client/linux/scripts/build-deb.sh adds the bundled Tesseract libraries;
// client/windows/scripts/build-msix.ps1 adds the NuGet packages and the .NET runtime).
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT = join(ROOT, 'client');

type App = { name: string; crates: { manifest: string; targets: string[] }[] };

const MAC = ['aarch64-apple-darwin', 'x86_64-apple-darwin'];
const APPS: Record<string, App> = {
  linux: {
    name: 'Virtue for Linux',
    crates: [{ manifest: 'linux/Cargo.toml', targets: ['x86_64-unknown-linux-gnu'] }],
  },
  windows: {
    name: 'Virtue for Windows',
    crates: [{ manifest: 'windows/Cargo.toml', targets: ['x86_64-pc-windows-msvc'] }],
  },
  macos: {
    name: 'Virtue for macOS',
    // The app links virtue-mac-ffi and runs the virtue-mac daemon binary.
    crates: [
      { manifest: 'mac/rust/Cargo.toml', targets: MAC },
      { manifest: 'mac/Cargo.toml', targets: MAC },
    ],
  },
  ios: {
    name: 'Virtue for iOS',
    crates: [{ manifest: 'ios/rust/Cargo.toml', targets: ['aarch64-apple-ios'] }],
  },
  android: {
    name: 'Virtue for Android',
    // The ABIs client/android/app/build.gradle.kts builds.
    crates: [
      {
        manifest: 'android/rust/Cargo.toml',
        targets: ['aarch64-linux-android', 'x86_64-linux-android'],
      },
    ],
  },
};

type AboutCrate = { name: string; version: string };
type AboutLicense = { id: string; name: string; text: string; used_by: { crate: AboutCrate }[] };

function rustLicenses(app: App): AboutLicense[] {
  // Keyed by license text, so a crate shared by two of the app's binaries is
  // listed once, and crates with the same license text share one copy of it.
  const byText = new Map<string, { license: AboutLicense; crates: Map<string, AboutCrate> }>();
  for (const { manifest, targets } of app.crates) {
    const args = ['about', 'generate', '--format', 'json', '--fail', '--locked'];
    args.push('-c', join(CLIENT, 'about.toml'), '-m', join(CLIENT, manifest));
    // cargo-about refuses redirected output in PowerShell, so it writes to a file with -o.
    const outDir = mkdtempSync(join(tmpdir(), 'cargo-about-'));
    const outFile = join(outDir, 'licenses.json');
    args.push('-o', outFile);
    for (const target of targets) args.push('--target', target);
    const run = spawnSync('cargo', args, {
      cwd: CLIENT,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    let json = '';
    try {
      if (run.status === 0) json = readFileSync(outFile, 'utf8');
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
    if (run.status !== 0) {
      throw new Error(`cargo about failed for ${manifest} (see above)`);
    }
    for (const license of JSON.parse(json).licenses as AboutLicense[]) {
      const key = `${license.id}\n${license.text.trim()}`;
      const entry = byText.get(key) ?? { license, crates: new Map() };
      for (const { crate } of license.used_by) {
        entry.crates.set(`${crate.name}@${crate.version}`, crate);
      }
      byText.set(key, entry);
    }
  }
  return [...byText.values()]
    .map(({ license, crates }) => ({
      ...license,
      used_by: [...crates.values()]
        .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
        .map((crate) => ({ crate })),
    }))
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name) ||
        a.used_by[0].crate.name.localeCompare(b.used_by[0].crate.name),
    );
}

const RULE = '='.repeat(80);
const THIN_RULE = '-'.repeat(80);

function render(app: App, licenses: AboutLicense[]): string {
  const crateCount = new Set(
    licenses.flatMap((l) => l.used_by.map(({ crate }) => `${crate.name}@${crate.version}`)),
  ).size;
  const parts = [
    `Third party notices for ${app.name}`,
    '',
    'Virtue is free software under the GNU Affero General Public License, version 3.',
    'Its source code is at https://github.com/virtue-initiative/virtue-initiative.',
    'This file lists the material from other projects that is distributed with',
    'this app, with the copyright and license text each one requires.',
    '',
    RULE,
    readFileSync(join(ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8').trim(),
    '',
    RULE,
    `Rust crates (${crateCount})`,
    '',
    'Each crate is listed under the license it is used under here, with a link to',
    'its source code on crates.io.',
    '',
  ];
  for (const license of licenses) {
    parts.push(THIN_RULE, `${license.name} (${license.id})`, '', 'Used by:');
    for (const { crate } of license.used_by) {
      parts.push(
        `- ${crate.name} ${crate.version}: https://crates.io/crates/${crate.name}/${crate.version}`,
      );
    }
    parts.push('', license.text.replace(/\s+$/, ''), '');
  }
  return parts.join('\n') + '\n';
}

const argv = process.argv.slice(2);
const outArg = argv.indexOf('--out');
const out = outArg >= 0 ? resolve(argv[outArg + 1]) : join(CLIENT, 'target-notices');
const platforms = argv.filter((arg, i) => !arg.startsWith('--') && argv[i - 1] !== '--out');
for (const platform of platforms) {
  if (!APPS[platform]) {
    console.error(`Unknown platform ${platform}. Use: ${Object.keys(APPS).join(', ')}`);
    process.exit(1);
  }
}

for (const platform of platforms.length ? platforms : Object.keys(APPS)) {
  const file = join(out, platform, 'THIRD_PARTY_NOTICES.txt');
  try {
    const text = render(APPS[platform], rustLicenses(APPS[platform]));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  } catch (error) {
    console.error(`${platform}: ${(error as Error).message}`);
    process.exit(1);
  }
  console.log(`Wrote ${file}`);
}
