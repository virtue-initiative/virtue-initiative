// End-to-end stories on fake operating systems, `just e2e-fake` (TESTING.md).

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { cleanUp, OSES, readableWithoutKey, World } from './world';

let world: World;
let failed = true;

const STORIES = 4 * OSES.length;

beforeAll(async () => {
  world = await World.start(STORIES);
  // Above migrations, the web build and two 60-second waits together.
}, 600_000);

afterAll(async () => {
  // `world` is not set if setup failed or timed out.
  if (world) await world.stop();
  else await cleanUp();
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
    const paused = await world.partnerView(device);
    expect(paused.pictures).not.toContain('green/yellow');
    expect(paused.entries.join('\n')).toContain(`Monitoring stopped by user on ${device.name}`);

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
});
