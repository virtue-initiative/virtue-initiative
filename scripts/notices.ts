#!/usr/bin/env bun
// Writes one third party notices file per client app (CLIENT-038).
//
//   bun scripts/notices.ts                  # every platform
//   bun scripts/notices.ts linux windows    # just these
//   bun scripts/notices.ts --out <dir>      # default client/target-notices
//   bun scripts/notices.ts android --android <dir>  # used by the Android build
//
// Each file is <out>/<platform>/THIRD_PARTY_NOTICES.txt: a header,
// THIRD_PARTY_NOTICES.md, then every Rust crate the app links with the full
// text of the license it is used under. cargo-about (client/about.toml) finds
// the crates for the app's own targets, without build or dev dependencies, and
// fails on a license that is not allowed or can't be found, which fails this
// script. Needs `cargo about` (cargo install --locked cargo-about --features cli).
//
// cargo-about reads every file of every crate, which takes minutes of CPU, so its
// answer is kept in ~/.cache/virtue-notices ($VIRTUE_NOTICES_CACHE) and reused until
// something it depends on changes (see licensesKey). Delete the directory to start over.
//
// Material that is not a Rust crate is added by the platform's packaging
// (client/linux/scripts/build-deb.sh adds the bundled Tesseract libraries;
// client/mac/scripts/bundle-notices.sh, an Xcode build phase, appends Sparkle's
// LICENSE, client/ios/scripts/bundle-notices.sh bundles the iOS file, and
// client/windows/scripts/build-msix.ps1 adds the NuGet packages and the .NET runtime).
// The Android build passes `--android <dir>` instead, so this script adds the
// Android libraries itself (see androidSections below).
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { homedir, tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { reflowNotices } from './reflow-notices';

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

const CACHE =
  process.env.VIRTUE_NOTICES_CACHE ||
  join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'virtue-notices');

// Everything the answer comes from: the tool, its config, this script, and the crates.
// Cargo.lock pins each crate's contents by checksum, and the manifests pick the crates
// an app links. Failures are never kept.
function licensesKey(app: App): string {
  const about = spawnSync('cargo', ['about', '--version'], { cwd: CLIENT, encoding: 'utf8' });
  if (about.status !== 0) throw new Error('cargo-about is needed, see the top of this script');
  const manifests = readdirSync(CLIENT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('target'))
    .flatMap(({ name }) => [`${name}/Cargo.toml`, `${name}/rust/Cargo.toml`])
    .filter((file) => existsSync(join(CLIENT, file)))
    .sort();
  const hash = createHash('sha256').update(JSON.stringify([about.stdout.trim(), app]));
  for (const file of ['about.toml', 'Cargo.lock', 'Cargo.toml', ...manifests]) {
    hash.update(`\0${file}\0`).update(readFileSync(join(CLIENT, file)));
  }
  return hash.update(readFileSync(fileURLToPath(import.meta.url))).digest('hex');
}

function rustLicenses(app: App): AboutLicense[] {
  const file = join(CACHE, `${licensesKey(app)}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const licenses = generateLicenses(app);
  mkdirSync(CACHE, { recursive: true });
  // Renamed into place, so a run that is killed can't leave half a file behind.
  writeFileSync(`${file}.${process.pid}`, JSON.stringify(licenses));
  renameSync(`${file}.${process.pid}`, file);
  return licenses;
}

function generateLicenses(app: App): AboutLicense[] {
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

// Android (CLIENT-038). client/android/app/build.gradle.kts collects these
// into one directory and passes it with --android <dir>:
//
//   aboutlibraries.json  every library on the release runtime classpath, from
//                        the AboutLibraries plugin, which has already failed
//                        the build on a license that isn't allowed
//   bundled/<aar>/third_party_licenses.{json,txt}
//                        the open source notices Google ships inside the ML Kit
//                        and Play services AARs (the same files Google's
//                        oss-licenses plugin reads)
type AndroidLibrary = {
  uniqueId: string;
  artifactVersion: string;
  name?: string;
  website?: string;
  scm?: { url?: string };
  organization?: { name?: string };
  developers?: { name?: string }[];
  licenses?: string[];
};
type AndroidLicense = { name: string; url?: string; spdxId?: string; content?: string };

// Google's own terms carry no license text to copy: the notices link to them.
// build.gradle.kts limits which libraries may use them.
const GOOGLE_TERMS = [
  'https://developer.android.com/studio/terms.html',
  'https://developers.google.com/ml-kit/terms',
];

function androidLibraries(dir: string): string[] {
  const file = join(dir, 'aboutlibraries.json');
  if (!existsSync(file)) throw new Error(`${file} is missing`);
  const json = JSON.parse(readFileSync(file, 'utf8')) as {
    libraries: AndroidLibrary[];
    licenses: Record<string, AndroidLicense>;
  };
  const byLicense = new Map<string, AndroidLibrary[]>();
  for (const library of json.libraries) {
    if (!library.licenses?.length) {
      throw new Error(`Android library ${library.uniqueId} has no license`);
    }
    for (const id of library.licenses) {
      const license = json.licenses[id];
      if (!license) throw new Error(`Android library ${library.uniqueId}: unknown license ${id}`);
      if (!license.content?.trim() && !GOOGLE_TERMS.includes(license.url ?? '')) {
        throw new Error(`Android library ${library.uniqueId}: no text for license ${license.name}`);
      }
      byLicense.set(id, [...(byLicense.get(id) ?? []), library]);
    }
  }
  const count = new Set(json.libraries.map((l) => l.uniqueId)).size;
  const parts = [
    RULE,
    `Android libraries (${count})`,
    '',
    'Each library is listed under its license, with its Maven coordinates and a',
    'link to the project.',
    '',
  ];
  const ids = [...byLicense.keys()].sort((a, b) =>
    json.licenses[a].name.localeCompare(json.licenses[b].name),
  );
  for (const id of ids) {
    const license = json.licenses[id];
    const spdx = license.spdxId && license.spdxId !== license.name ? ` (${license.spdxId})` : '';
    parts.push(THIN_RULE, `${license.name}${spdx}`, '', 'Used by:');
    for (const library of byLicense.get(id)!.sort((a, b) => a.uniqueId.localeCompare(b.uniqueId))) {
      const by =
        library.organization?.name ??
        library.developers
          ?.map((d) => d.name)
          .filter(Boolean)
          .join(', ');
      const link = library.website ?? library.scm?.url;
      parts.push(
        `- ${library.uniqueId} ${library.artifactVersion}` +
          (by ? `, by ${by}` : '') +
          (link ? `: ${link}` : ''),
      );
    }
    parts.push('');
    if (license.content?.trim()) {
      parts.push(license.content.replace(/\s+$/, ''), '');
    } else {
      parts.push(`These libraries are not open source. Google provides them under its`);
      parts.push(`terms at ${license.url}`, '');
    }
  }
  return parts;
}

function bundledNotices(dir: string): string[] {
  const root = join(dir, 'bundled');
  // Keyed by text, so a notice that several AARs ship is listed once, and
  // projects with the same license text share one copy of it.
  const byText = new Map<string, Set<string>>();
  for (const aar of existsSync(root) ? readdirSync(root).sort() : []) {
    const index = JSON.parse(
      readFileSync(join(root, aar, 'third_party_licenses.json'), 'utf8'),
    ) as Record<string, { start: number; length: number }>;
    const bytes = readFileSync(join(root, aar, 'third_party_licenses.txt'));
    for (const [name, { start, length }] of Object.entries(index)) {
      if (start < 0 || length <= 0 || start + length > bytes.length) {
        throw new Error(`${aar}: the notice for ${name} is outside third_party_licenses.txt`);
      }
      const text = bytes
        .subarray(start, start + length)
        .toString('utf8')
        .replace(/^\s*\n/, '')
        .replace(/\s+$/, '');
      if (!text.trim()) throw new Error(`${aar}: the notice for ${name} is empty`);
      byText.set(text, (byText.get(text) ?? new Set()).add(name));
    }
  }
  if (!byText.size) {
    throw new Error(`no notices found in ${root}; ML Kit ships them in its AARs`);
  }
  const groups = [...byText.entries()]
    .map(([text, names]) => ({ text, names: [...names].sort((a, b) => a.localeCompare(b)) }))
    .sort((a, b) => a.names[0].localeCompare(b.names[0]));
  const count = new Set(groups.flatMap((g) => g.names)).size;
  const parts = [
    RULE,
    `Open source software in ML Kit and Google Play services (${count})`,
    '',
    'Google ships these notices inside the ML Kit and Google Play services',
    'libraries listed above, for the open source software they contain.',
    '',
  ];
  for (const { text, names } of groups) {
    parts.push(THIN_RULE, ...names.map((name) => `- ${name}`), '', text, '');
  }
  return parts;
}

function render(app: App, licenses: AboutLicense[], extra: string[] = []): string {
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
  parts.push(...extra);
  return reflowNotices(parts.join('\n')) + '\n';
}

const argv = process.argv.slice(2);
const outArg = argv.indexOf('--out');
const out = outArg >= 0 ? resolve(argv[outArg + 1]) : join(CLIENT, 'target-notices');
const androidArg = argv.indexOf('--android');
const androidDir = androidArg >= 0 ? resolve(argv[androidArg + 1]) : undefined;
const platforms = argv.filter(
  (arg, i) => !arg.startsWith('--') && argv[i - 1] !== '--out' && argv[i - 1] !== '--android',
);
for (const platform of platforms) {
  if (!APPS[platform]) {
    console.error(`Unknown platform ${platform}. Use: ${Object.keys(APPS).join(', ')}`);
    process.exit(1);
  }
}
if (androidDir && (platforms.length !== 1 || platforms[0] !== 'android')) {
  console.error('--android goes with the android platform alone.');
  process.exit(1);
}

for (const platform of platforms.length ? platforms : Object.keys(APPS)) {
  const file = join(out, platform, 'THIRD_PARTY_NOTICES.txt');
  try {
    const extra = androidDir
      ? [...androidLibraries(androidDir), ...bundledNotices(androidDir)]
      : [];
    const text = render(APPS[platform], rustLicenses(APPS[platform]), extra);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  } catch (error) {
    console.error(`${platform}: ${(error as Error).message}`);
    process.exit(1);
  }
  console.log(`Wrote ${file}`);
}
