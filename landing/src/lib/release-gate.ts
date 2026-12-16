// LAND-015: holding help pages, blog posts and passages back until a release ships.

export type Version = [number, number, number];

// What a build knows about the stable release. `open` builds (staging and local dev) show
// everything. A `prod` build shows what the stable release has reached.
export type Gate = { kind: 'open' } | { kind: 'prod'; stable: Version | null };

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/;

export function parseVersion(text: string): Version | null {
  const match = VERSION.exec(text.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

// Compares as numbers, so 0.1.10 comes after 0.1.9. Negative when a is older.
export function compareVersions(a: string | Version, b: string | Version): number {
  const left = typeof a === 'string' ? mustParse(a) : a;
  const right = typeof b === 'string' ? mustParse(b) : b;
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

export function mustParse(text: string): Version {
  const parsed = parseVersion(text);
  if (!parsed) throw new Error(`"${text}" is not a version like 0.1.11.`);
  return parsed;
}

// `mode` is the Vite mode: `production` is the prod build, and `staging` and `development`
// show everything. `stable` is the stable release's tag, or null when the build has no release
// data. A prod build with no stable version is not an error until something needs it, so a
// site with no held-back content still builds anywhere.
export function gateFor(mode: string, stable: string | null | undefined): Gate {
  if (mode === 'staging' || mode === 'development') return { kind: 'open' };
  return { kind: 'prod', stable: stable ? mustParse(stable) : null };
}

// Whether the prod site shows what ships in `version`. Staging always does.
export function isReleased(version: string, gate: Gate): boolean {
  const wanted = mustParse(version);
  if (gate.kind === 'open') return true;
  if (!gate.stable) {
    throw new Error(
      `The site needs the stable release version to decide on "${version}", but this production ` +
        'build has none. Run the build with release data (bun run sync-release-data) or set ' +
        'VIRTUE_STABLE_VERSION, for example VIRTUE_STABLE_VERSION=0.1.10.',
    );
  }
  return compareVersions(gate.stable, wanted) >= 0;
}

// For a page or post with an optional `release` field.
export function isVisible(release: string | undefined, gate: Gate): boolean {
  return release === undefined || isReleased(release, gate);
}

export const releaseField = (z: typeof import('astro/zod').z) =>
  z
    .string()
    .regex(/^\d+\.\d+\.\d+$/, 'release must be a version like 0.1.11')
    .optional();

// The stable version a build works from: VIRTUE_STABLE_VERSION when set, else the stable release
// that prepare-release-data wrote to src/data/releases.json.
export function stableTag(releaseData: {
  stableRelease?: { tag_name?: string } | null;
}): string | null {
  return process.env.VIRTUE_STABLE_VERSION || releaseData.stableRelease?.tag_name || null;
}
