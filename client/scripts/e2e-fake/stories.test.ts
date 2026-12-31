// End-to-end stories on fake operating systems, `just e2e-fake` (TESTING.md).

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { OSES, readableWithoutKey, World } from './world';

let world: World;
let failed = true;

// The OSes that start monitoring again after it dies, and those where the
// person can take away what capture needs.
const RESTARTS_IT = ['linux', 'macos', 'windows'] as const;
const HAS_PERMISSION = ['android', 'macos'] as const;
const STORIES = 4 * OSES.length + RESTARTS_IT.length + HAS_PERMISSION.length;

beforeAll(async () => {
  world = await World.start(STORIES);
}, 120_000);

afterAll(async () => {
  await world?.stop();
  if (!failed) world.removeLogs();
  else if (world) console.log(`Logs of this run: ${world.logs}`);
});

let passed = 0;
const done = () => {
  failed = ++passed < STORIES;
};

describe.each(OSES)('on %s', (os) => {
  test.concurrent(
    'CORE-005 BATCH-002 WEB-038: a screenshot reaches the partner, encrypted',
    async () => {
      const device = world.device(os, 'screenshot');
      await device.signIn();

      await device.show('red/blue');
      await device.use(60);

      const partner = await world.partnerView(device);
      expect(partner.files).not.toBeEmpty();
      expect(partner.files.filter(readableWithoutKey)).toBeEmpty();
      expect(partner.pictures).toContain('red/blue');
      done();
    },
  );

  // Stop is a button on Android and iOS, a command on Linux, and quitting the
  // app on macOS and Windows, where nothing of ours runs afterwards.
  test.concurrent('CORE-011 API-038: pressing Stop tells the partner, once', async () => {
    const device = world.device(os, 'stop');
    await device.signIn();
    await device.use(30);

    await device.stop();
    await device.use(60);
    await device.stop();
    await device.leave(60);

    expect(world.alertEmails(device)).toHaveLength(1);
    const partner = await world.partnerView(device);
    expect(partner.entries.join('\n')).toContain(`Monitoring stopped by user on ${device.name}`);
    done();
  });

  test.concurrent('CORE-033 CORE-022: a reboot does not undo a pause', async () => {
    const device = world.device(os, 'paused');
    await device.signIn();
    await device.show('red/blue');
    await device.use(60);

    await device.stop();
    await device.reboot();
    await device.show('green/yellow');
    await device.use(120);

    expect((await device.status()).monitoring_stopped).toBe(true);
    expect((await world.partnerView(device)).pictures).not.toContain('green/yellow');

    // Resume looks at the screen at once, so change what is on it first.
    await device.show('magenta/cyan');
    await device.resume();
    await device.use(60);

    expect((await device.status()).monitoring_stopped).toBe(false);
    const partner = await world.partnerView(device);
    expect(partner.pictures).toContain('magenta/cyan');
    expect(partner.pictures).not.toContain('green/yellow');
    done();
  });

  // Linux, Android, macOS and Windows each start monitoring by themselves. On
  // iOS nothing runs until the person opens Safari.
  test.concurrent('CORE-016 CORE-015: a reboot brings monitoring back', async () => {
    const device = world.device(os, 'reboot');
    await device.signIn();
    await device.show('red/blue');
    await device.use(60);

    await device.reboot();
    await device.show('green/yellow');
    await device.leave(60);
    const before = (await world.partnerView(device)).pictures;
    expect(before.includes('green/yellow')).toBe(os !== 'ios');

    await device.show('magenta/cyan');
    await device.use(60);
    expect((await world.partnerView(device)).pictures).toContain('magenta/cyan');
    done();
  });
});

describe.each(RESTARTS_IT)('on %s', (os) => {
  // systemd, launchd or the Windows watchdog task.
  test.concurrent('CLIENT-002: monitoring that dies comes back', async () => {
    const device = world.device(os, 'killed');
    await device.signIn();
    await device.use(30);

    await device.kill();
    await device.show('green/yellow');
    await device.leave(30);
    expect((await world.partnerView(device)).pictures).toContain('green/yellow');
    done();
  });
});

describe.each(HAS_PERMISSION)('on %s', (os) => {
  // Turning Accessibility off ends monitoring on Android, as a stop. Without
  // Screen Recording the macOS daemon runs on, and its captures fail.
  test.concurrent('CORE-006 CORE-033: taking the permission away tells the partner', async () => {
    const device = world.device(os, 'revoked');
    await device.signIn();
    await device.use(30);

    await device.revoke();
    await device.use(60);
    const told = {
      android: `Monitoring stopped by user on ${device.name}`,
      macos: `Capture failed repeatedly on ${device.name}`,
    };
    expect((await world.partnerView(device)).entries.join('\n')).toContain(told[os]);

    await device.restore();
    await device.show('green/yellow');
    await device.use(60);
    expect((await world.partnerView(device)).pictures).toContain('green/yellow');
    done();
  });
});
