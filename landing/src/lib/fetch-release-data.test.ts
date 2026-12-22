import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const writeFile = vi.hoisted(() => vi.fn(async (_path: string, _data: string) => {}));
vi.mock('node:fs/promises', () => ({ mkdir: vi.fn(async () => {}), writeFile }));

const SHA = 'abcdef1234567890abcdef1234567890abcdef12';
const release = {
  tag_name: '0.1.11-dev',
  prerelease: true,
  draft: false,
  published_at: '2026-12-22T00:00:00Z',
  target_commitish: SHA,
  assets: [
    'virtue_abcdef1.deb',
    'Virtue-abcdef1.dmg',
    'virtue-windows-abcdef1-setup.zip',
    'virtue-android-abcdef1.apk',
    'VirtueIOS-abcdef1.zip',
  ].map((name) => ({ name, browser_download_url: `https://example.com/${name}` })),
};
const ready = () => new Response(JSON.stringify([release]));

/** Runs the wait for a release against these answers from GitHub, one for each request. */
async function sync(...answers: (() => Response | Promise<Response>)[]) {
  const fetch = vi.fn(async () =>
    answers[Math.min(fetch.mock.calls.length, answers.length) - 1]!(),
  );
  vi.stubGlobal('fetch', fetch);
  const { syncReleaseData } = await import('../../scripts/fetch-release-data.mjs');
  const result = syncReleaseData().then(
    () => 'done',
    (error: Error) => error.message,
  );
  await vi.runAllTimersAsync();
  return { result: await result, requests: fetch.mock.calls.length };
}

// NO-SPEC: how the deploy waits for a release's files. Nobody using the site sees it, but a deploy
// that gives up leaves the site on the old version.
describe('NO-SPEC waiting for a release', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.stubEnv('GITHUB_SHA', SHA);
    vi.stubEnv('GITHUB_TOKEN', 'token');
    vi.stubEnv('VIRTUE_RELEASE_SYNC_CHANNEL', 'prerelease');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    writeFile.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('asks again after a timeout, a server error and a rate limit', async () => {
    const timeout = () =>
      Promise.reject(new DOMException('The operation timed out.', 'TimeoutError'));
    const { result, requests } = await sync(
      timeout,
      () => new Response('', { status: 502 }),
      () => new Response('', { status: 403 }),
      ready,
    );
    expect(result).toBe('done');
    expect(requests).toBe(4);
    expect(writeFile).toHaveBeenCalledOnce();
  });

  it('waits for the iOS file for a stable release only', async () => {
    const withoutIos = {
      ...release,
      assets: release.assets.filter(({ name }) => !name.startsWith('VirtueIOS')),
    };
    const missingIos = (prerelease: boolean) => () =>
      new Response(JSON.stringify([{ ...withoutIos, prerelease }]));
    expect(await sync(missingIos(true))).toEqual({ result: 'done', requests: 1 });

    vi.resetModules();
    vi.stubEnv('VIRTUE_RELEASE_SYNC_CHANNEL', 'stable');
    const stable = await sync(missingIos(false));
    expect(stable.result).toContain('Missing: iOS');
  });

  it('still waits for every file the site links to', async () => {
    const withoutAndroid = {
      ...release,
      assets: release.assets.filter(({ name }) => !name.includes('android')),
    };
    const { result, requests } = await sync(
      () => new Response(JSON.stringify([withoutAndroid])),
      ready,
    );
    expect(result).toBe('done');
    expect(requests).toBe(2);
  });

  it('stops at once when the token is refused', async () => {
    const { result, requests } = await sync(
      () => new Response('Bad credentials', { status: 401 }),
      ready,
    );
    expect(result).toContain('401');
    expect(requests).toBe(1);
  });

  it('gives up after 45 minutes and says what the last request said', async () => {
    const { result } = await sync(() => new Response('', { status: 503 }));
    expect(result).toContain('Timed out after 45 minutes');
    expect(result).toContain('503');
    expect(writeFile).not.toHaveBeenCalled();
  });
});
