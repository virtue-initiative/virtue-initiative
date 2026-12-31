// End-to-end stories on fake operating systems, `just e2e-fake` (TESTING.md).

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { OSES, readableWithoutKey, World } from './world';

let world: World;
let failed = true;

// An iPhone cannot tell that it was kept from running (CORE-002).
const TELLS_A_GAP = OSES.filter((os) => os !== 'ios');
const STORIES = 8 * OSES.length + TELLS_A_GAP.length;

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

  // Linux starts its daemon with the session. On iOS nothing runs until the
  // person opens Safari.
  test.concurrent('CORE-016 CORE-015: a reboot brings monitoring back', async () => {
    const device = world.device(os, 'reboot');
    await device.signIn();
    await device.show('red/blue');
    await device.use(60);

    await device.reboot();
    await device.show('green/yellow');
    await device.leave(60);
    const before = (await world.partnerView(device)).pictures;
    expect(before.includes('green/yellow')).toBe(os === 'linux');

    await device.show('magenta/cyan');
    await device.use(60);
    expect((await world.partnerView(device)).pictures).toContain('magenta/cyan');
    done();
  });

  test.concurrent('CORE-002: a night asleep is not tampering', async () => {
    const device = world.device(os, 'sleep');
    await device.signIn();
    await device.use(60);

    await device.sleep(8 * 60);
    await device.show('red/blue');
    await device.use(60);

    expect(world.alertEmails(device)).toBeEmpty();
    const partner = await world.partnerView(device);
    expect(partner.pictures).toContain('red/blue');
    expect(partner.entries.join('\n')).not.toContain('missed a scheduled screenshot');
    done();
  });

  if (TELLS_A_GAP.includes(os)) {
    test.concurrent('CORE-002: the app kept from running shows as a gap', async () => {
      const device = world.device(os, 'held');
      await device.signIn();
      await device.use(60);

      await device.hold(8 * 60);
      await device.use(60);

      const partner = await world.partnerView(device);
      expect(partner.entries.join('\n')).toContain(`${device.name} missed a scheduled screenshot`);
      done();
    });
  }

  test.concurrent('API-029 WEB-019 API-057: a removed app is noticed', async () => {
    // Removed after an hour, which leaves between two and a half and three and a
    // half hours since it was last heard from.
    const device = world.device(os, 'removed', { hoursAgo: 3.5 });
    await device.signIn();
    await device.use(60);

    device.remove();

    expect(await world.deviceStatus(device)).toBe('Offline');
    const missing = `${device.name}: no logs`;
    expect(await world.dailyDigest(device)).not.toContain(missing);
    expect(await world.dailyDigest(device, { daysLater: 1 })).toContain(missing);
    done();
  });

  test.concurrent('CORE-004 CORE-005 API-038: an explicit screen is emailed at once', async () => {
    const device = world.device(os, 'explicit');
    await device.signIn();
    await device.use(60);

    await device.show('red/blue', { detectorSays: 90 });
    await device.use(60);

    expect(world.alertEmails(device)).toHaveLength(1);
    const partner = await world.partnerView(device);
    expect(partner.entries.filter((entry) => /alert/i.test(entry))).toEqual([
      expect.stringContaining(`Screenshot captured on ${device.name}`),
    ]);
    done();
  });

  test.concurrent('CORE-004 CORE-005 API-038: below 90% is only reported', async () => {
    const device = world.device(os, 'suggestive');
    await device.signIn();
    await device.use(60);

    await device.show('red/blue', { detectorSays: 89 });
    await device.use(60);

    expect(world.alertEmails(device)).toBeEmpty();
    const partner = await world.partnerView(device);
    expect(partner.entries.filter((entry) => /high/i.test(entry))).toEqual([
      expect.stringContaining(`Screenshot captured on ${device.name}`),
    ]);
    expect(await world.dailyDigest(device)).toContain('High risk alerts and screenshots: 1');
    done();
  });
});
