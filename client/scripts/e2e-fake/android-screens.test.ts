// The Android app's own screens on the JVM, `just e2e-android-screens`
// (TESTING.md). This half starts the API and web app and reads what the partner
// sees; ScreenStory.kt presses the buttons.

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { PASSWORD } from '../../../scripts/seed/accounts';
import { readableWithoutKey, World } from './world';

const ANDROID = join(import.meta.dir, '..', '..', 'android');

let world: World;
let failed = true;

beforeAll(async () => {
  world = await World.start(1);
}, 120_000);

afterAll(async () => {
  await world?.stop();
  if (!failed) world.removeLogs();
  else if (world) console.log(`Logs of this run: ${world.logs}`);
});

/** Runs the Kotlin half of the story against `env`, and gives its exit code. */
function screenStory(env: Record<string, string>): Promise<number | null> {
  const gradle = spawn(
    './gradlew',
    [':app:testDebugUnitTest', '-PscreenStory', '-x', 'buildRustNative', '--console=plain', '-q'],
    { cwd: ANDROID, env: { ...process.env, ...env }, stdio: 'inherit' },
  );
  return new Promise((resolve, reject) => gradle.on('error', reject).on('close', resolve));
}

test('CLIENT-011 CORE-011 API-038: pausing on the Android screen tells the partner', async () => {
  const device = world.accountsFor(`screens-android-${process.pid}`);

  const code = await screenStory({
    VIRTUE_STORY_SERVER: world.apiUrl,
    VIRTUE_STORY_EMAIL: device.accounts.owner.email,
    VIRTUE_STORY_PASSWORD: PASSWORD,
    VIRTUE_STORY_DEVICE: device.name,
  });
  expect(code).toBe(0);

  expect(world.alertEmails(device)).toHaveLength(1);
  const partner = await world.partnerView(device);
  expect(partner.entries.join('\n')).toContain(`Monitoring stopped by user on ${device.name}`);
  expect(partner.files.filter(readableWithoutKey)).toBeEmpty();
  expect(partner.pictures).toContain('red/blue');
  failed = false;
}, 600_000);
