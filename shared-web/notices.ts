// Third party notices for a web build (WEB-075, LAND-014).
//
// Used by web/vite.config.ts and landing/astro.config.mjs. `rollup-plugin-license`
// finds every npm package that has code in a JavaScript chunk the build writes, so
// build and dev tools never appear. This file collects them across the build's
// bundles, checks each license against an allowlist, and emits one text file next
// to the build output.
import licensePlugin, { type Dependency } from 'rollup-plugin-license';
import satisfies from 'spdx-satisfies';

// A Rollup plugin. shared-web has no bundler of its own, so the type comes from the plugin.
type Plugin = ReturnType<typeof licensePlugin>;

export const NOTICES_FILE = 'third-party-licenses.txt';

// SPDX ids a package may be used under (WEB-075, LAND-014). Matches the Rust allowlist in
// client/about.toml where the two overlap. A package that offers a choice
// ("MIT OR GPL-3.0") passes when any one of its options is on this list.
export const ALLOWED_LICENSES = [
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'Zlib',
  'Unlicense',
  'OFL-1.1',
  'CC0-1.0',
];

/** Material that is not an npm package but ships in the build, such as a font. */
export type ExtraNotice = { name: string; license: string; source?: string; text: string };

/** What a package's own files leave out, by package name. */
export type Override = {
  /** The license, for a package whose package.json does not name one. */
  license?: string;
  /** The license text, for a package whose npm tarball has no license file. */
  text?: string;
};

const rule = '='.repeat(78);

function packageNotice(
  dep: Dependency,
  license: string,
  overrides: Record<string, Override>,
): string {
  const repo = typeof dep.repository === 'string' ? dep.repository : dep.repository?.url;
  const lines = [`${dep.name} ${dep.version}`, `License: ${license}`];
  const source = dep.homepage || repo;
  if (source) lines.push(`Source: ${source.replace(/^git\+/, '')}`);
  const body = (dep.licenseText || overrides[dep.name ?? '']?.text || '').trim();
  const notice = dep.noticeText?.trim();
  return [lines.join('\n'), body, ...(notice ? [`NOTICE\n${notice}`] : [])].join('\n\n');
}

export type Found = { dep: Dependency; license: string };

export function renderNotices(
  title: string,
  found: Found[],
  extras: ExtraNotice[],
  overrides: Record<string, Override> = {},
): string {
  const sorted = [...found].sort(
    (a, b) =>
      (a.dep.name ?? '').localeCompare(b.dep.name ?? '') ||
      (a.dep.version ?? '').localeCompare(b.dep.version ?? ''),
  );
  const parts = [
    `${title}: third party notices`,
    `The ${extras.length ? 'software and fonts' : 'software'} below ${extras.length ? 'are' : 'is'} made by other people. Each is listed with its license.`,
    ...extras.map(
      (x) =>
        `${x.name}\nLicense: ${x.license}${x.source ? `\nSource: ${x.source}` : ''}\n\n${x.text.trim()}`,
    ),
    ...sorted.map((f) => packageNotice(f.dep, f.license, overrides)),
  ];
  return parts.join(`\n\n${rule}\n\n`) + '\n';
}

/** Throws unless `license` is an SPDX expression the allowlist covers. */
export function checkLicense(name: string, license: string | null | undefined): string {
  if (!license) throw new Error(`Third party package "${name}" does not name a license.`);
  let ok = false;
  try {
    ok = satisfies(license, ALLOWED_LICENSES);
  } catch {
    // Not a valid SPDX expression (a custom or misspelled license), so not allowed.
  }
  if (!ok) {
    throw new Error(
      `Third party package "${name}" has the license "${license}", which is not allowed. ` +
        `Allowed: ${ALLOWED_LICENSES.join(', ')}.`,
    );
  }
  return license;
}

/**
 * Two kinds of plugin share one set of findings. `collect()` goes in every bundle that
 * ships to visitors (the main build and any worker build). `emit()` goes in the main
 * build, after `collect()`, and writes the file.
 */
export function thirdPartyNotices(options: {
  title: string;
  /** Fonts and other material that is not an npm package. */
  extras?: ExtraNotice[];
  /** Fixes for packages whose own files leave out their license or its text. */
  overrides?: Record<string, Override>;
}) {
  const found = new Map<string, Found>();
  const overrides = options.overrides ?? {};

  function collect(): Plugin {
    return licensePlugin({
      thirdParty: {
        multipleVersions: true,
        output: (deps) => {
          const problems: string[] = [];
          for (const dep of deps) {
            const name = dep.name ?? '(unnamed)';
            try {
              const license = checkLicense(name, overrides[name]?.license ?? dep.license);
              if (!dep.licenseText?.trim() && !overrides[name]?.text?.trim()) {
                throw new Error(`Third party package "${name}" has no license text.`);
              }
              found.set(`${name}@${dep.version}`, { dep, license });
            } catch (error) {
              problems.push((error as Error).message);
            }
          }
          if (problems.length) throw new Error(problems.join('\n'));
        },
      },
    });
  }

  function emit(): Plugin {
    return {
      name: 'virtue-third-party-notices',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: NOTICES_FILE,
          source: renderNotices(
            options.title,
            [...found.values()],
            options.extras ?? [],
            overrides,
          ),
        });
      },
    };
  }

  return { collect, emit };
}
