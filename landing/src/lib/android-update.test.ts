import { describe, expect, it } from 'vitest';
import { feedFor } from '../../scripts/build-android-update.mjs';

const sha = 'a'.repeat(64);
const asset = {
  name: 'virtue-android-0.1.11-2027-01-01-abc1234.apk',
  browser_download_url: 'https://github.com/example/virtue.apk',
  digest: `sha256:${sha}`,
};
const release = { tag_name: '0.1.11', assets: [asset] };

describe('Android update feed', () => {
  it('LAND-012 offers the APK of the newest stable release', () => {
    expect(feedFor({ stableRelease: release })).toEqual({
      version: '0.1.11',
      url: asset.browser_download_url,
      sha256: sha,
    });
  });

  it('LAND-012 offers nothing when a part is unknown', () => {
    expect(feedFor({})).toEqual({});
    expect(feedFor({ stableRelease: { ...release, assets: [] } })).toEqual({});
    expect(
      feedFor({ stableRelease: { ...release, assets: [{ ...asset, digest: null }] } }),
    ).toEqual({});
  });
});
