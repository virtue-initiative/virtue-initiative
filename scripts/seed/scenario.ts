// The sample people, devices and activity the seeder writes. Activity covers
// the last DAYS days up to "now", so both the daily and the weekly report
// have something to show right after seeding.
import type { SeedUser } from './accounts';
import type { SeedEvent } from './batch';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { rng, type Rng } from './util';

const IMAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), 'images');
const imageCache = new Map<string, Uint8Array>();
function image(name: string): Uint8Array {
  let bytes = imageCache.get(name);
  if (!bytes) {
    bytes = new Uint8Array(readFileSync(join(IMAGE_DIR, `${name}.webp`)));
    imageCache.set(name, bytes);
  }
  return bytes;
}

export const DAYS = 8;

const bytes = (length: number, fill: number) => new Uint8Array(length).fill(fill);

// dev@dev.com keeps the id, salt and key pair the old single-user seed script
// used, so existing local databases and the client integration tests still work.
export const DEV: SeedUser = {
  idHex: '0123456789ab4def8123456789abcdef',
  email: 'dev@dev.com',
  name: 'Dev',
  salt: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]),
  keyIkm: bytes(32, 0x42),
  keyNonce: new Uint8Array([17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28]),
  // Sam and Jordan have none, like accounts that haven't logged in since X-Wing.
  xwing: { seed: bytes(32, 0x77), nonce: bytes(12, 0x22) },
};

export const SAM: SeedUser = {
  idHex: 'a0000000000040008000000000000002',
  email: 'sam@dev.com',
  name: 'Sam Rivera',
  salt: bytes(16, 0x02),
  keyIkm: bytes(32, 0x52),
  keyNonce: bytes(12, 0x12),
};

export const JORDAN: SeedUser = {
  idHex: 'a0000000000040008000000000000003',
  email: 'jordan@dev.com',
  name: 'Jordan Lee',
  salt: bytes(16, 0x03),
  keyIkm: bytes(32, 0x53),
  keyNonce: bytes(12, 0x13),
};

export const USERS = [DEV, SAM, JORDAN];

// The feature flag for per-image NSFW scoring (API-061, CORE-004), with a per-user override
// for each user below. The number is how many days ago it was turned on: their screenshots
// from that day carry per-image details (BATCH-003), while older ones, and everyone else's,
// carry only the whole-frame skin and NSFW scores. Sam's devices therefore show both kinds.
export const PER_IMAGE_FLAG = 'per_image_nsfw';
export const PER_IMAGE_SINCE = new Map<SeedUser, number>([
  [DEV, DAYS],
  [SAM, 2],
]);

// Each watcher can decrypt the watched user's batches (access_keys) and sees
// them in the Logs and Report tabs.
export const PARTNERSHIPS: { idHex: string; watching: SeedUser; watcher: SeedUser }[] = [
  { idHex: 'b0000000000040008000000000000001', watching: SAM, watcher: DEV },
  { idHex: 'b0000000000040008000000000000002', watching: JORDAN, watcher: DEV },
];

type FormFactor = 'desktop' | 'phone';

export interface SeedDevice {
  idHex: string;
  owner: SeedUser;
  name: string;
  platform: 'linux' | 'windows' | 'macos' | 'android' | 'ios';
  form: FormFactor;
  // How flagged this person's week is. 0 = nothing concerning at all.
  riskiness: number;
  // Days ago (0 = today) the device uploaded nothing, e.g. left at home.
  quietDays: number[];
  // The client version it last reported (API-036), or null for an old client.
  // Mixes 0.9.x and 0.10.x so the "Devices by version" preset's sort shows.
  appVersion: string | null;
  // True for a client that wraps batch keys for X-Wing where the reader has such a key
  // (BATCH-005). The others stand for older clients, which wrap for X25519 only.
  xwing?: boolean;
}

export const DEVICES: SeedDevice[] = [
  {
    idHex: 'd0000000000040008000000000000001',
    owner: DEV,
    name: 'Dev Laptop',
    platform: 'linux',
    form: 'desktop',
    riskiness: 0.15,
    quietDays: [],
    appVersion: '0.10.0',
    xwing: true,
  },
  {
    idHex: 'd0000000000040008000000000000002',
    owner: DEV,
    name: 'Dev Phone',
    platform: 'android',
    form: 'phone',
    riskiness: 0.15,
    quietDays: [3],
    appVersion: '0.9.2',
  },
  {
    idHex: 'd0000000000040008000000000000003',
    owner: SAM,
    name: 'Sam’s ThinkPad',
    platform: 'linux',
    form: 'desktop',
    riskiness: 1,
    quietDays: [],
    appVersion: '0.10.0',
    xwing: true,
  },
  {
    idHex: 'd0000000000040008000000000000004',
    owner: SAM,
    name: 'Gaming PC',
    platform: 'windows',
    form: 'desktop',
    riskiness: 1,
    quietDays: [2, 5],
    appVersion: '0.9.2',
  },
  {
    idHex: 'd0000000000040008000000000000005',
    owner: SAM,
    name: 'Pixel 8',
    platform: 'android',
    form: 'phone',
    riskiness: 1,
    quietDays: [],
    appVersion: '0.10.1-dev',
  },
  {
    idHex: 'd0000000000040008000000000000006',
    owner: SAM,
    name: 'iPad',
    platform: 'ios',
    form: 'phone',
    riskiness: 1,
    // Not seen for the last couple of days, so it shows as offline.
    quietDays: [0, 1],
    appVersion: null,
  },
  {
    idHex: 'd0000000000040008000000000000007',
    owner: JORDAN,
    name: 'Jordan’s MacBook',
    platform: 'macos',
    form: 'desktop',
    riskiness: 0,
    quietDays: [],
    appVersion: '0.9.0',
  },
];

const SAFE_IMAGES: Record<FormFactor, string[]> = {
  desktop: ['docs', 'code', 'chat', 'email', 'video', 'news', 'search'],
  phone: ['phone-home', 'phone-feed'],
};
const HIGH_IMAGE: Record<FormFactor, string> = { desktop: 'flagged', phone: 'flagged-phone' };
const MEDIUM_IMAGE: Record<FormFactor, string> = {
  desktop: 'questionable',
  phone: 'questionable-phone',
};

export interface SeedBatch {
  device: SeedDevice;
  events: SeedEvent[];
  startTime: number;
  endTime: number;
}

const MINUTE = 60_000;
const SCREENSHOT_INTERVAL = 4 * MINUTE;

function screenshot(
  ts: number,
  name: string,
  risk: number,
  r: Rng,
  form: FormFactor,
  perImage: boolean,
): SeedEvent {
  const skin = risk > 0.3 ? Math.min(1, risk + r.range(0, 0.1)) : r.range(0, 0.2);
  return {
    ts,
    risk,
    type: 'screenshot',
    data: {
      image: image(name),
      content_type: 'image/webp',
      ...(perImage ? perImageData(risk, skin, form) : wholeFrameData(risk, skin)),
    },
  };
}

// Whole-frame scoring, as clients without the flag send it: the frame's skin score, and the
// model's score unless the skin gate skipped the model (CORE-004).
function wholeFrameData(risk: number, skin: number) {
  const gated = risk === 0 && skin * 0.3 <= 0.05;
  return gated ? { skin_detection: skin } : { skin_detection: skin, nsfw_detection: risk };
}

// Per-image scoring (BATCH-003), as clients with the flag send it: the frame's skin score, the
// best image's score as nsfw_detection, and every image found. Worked out from the risk alone,
// so it doesn't shift the random sequence.
function perImageData(risk: number, skin: number, form: FormFactor) {
  const phone = form === 'phone';
  if (risk < 0.4) {
    const images: Record<string, unknown>[] = [
      phone
        ? { x: 0, y: 360, width: 1080, height: 608, skin: 0.05 }
        : { x: 200, y: 300, width: 640, height: 360, skin: 0.05 },
    ];
    if (risk === 0) return { skin_detection: skin, model_runs: 0, images };
    images.push({
      ...(phone
        ? { x: 40, y: 1100, width: 480, height: 360 }
        : { x: 900, y: 300, width: 320, height: 240 }),
      skin: 0.4,
      nsfw: risk,
      score: 0,
    });
    return { skin_detection: skin, nsfw_detection: 0, model_runs: 1, images };
  }
  // The flagged image: a first pass, a mirrored pass, and a score rescaled above the 0.7 floor.
  const raw = 0.7 + 0.3 * risk;
  const flagged = { skin: 0.7, nsfw: Math.min(1, raw + 0.02), mirrored: raw, score: risk };
  const others = [{ skin: 0.08 }, { skin: 0.4, nsfw: 0.22, score: 0 }];
  const bounds = phone
    ? [
        { x: 0, y: 300, width: 1080, height: 1350 },
        { x: 40, y: 1720, width: 480, height: 480 },
        { x: 560, y: 1720, width: 480, height: 480 },
      ]
    : [
        { x: 320, y: 160, width: 960, height: 540 },
        { x: 1320, y: 160, width: 400, height: 300 },
        { x: 1320, y: 500, width: 400, height: 300 },
      ];
  return {
    skin_detection: skin,
    nsfw_detection: risk,
    model_runs: 3,
    images: [flagged, ...others].map((scores, i) => ({ ...bounds[i], ...scores })),
  };
}

// One or more usage sessions per device per day; each session becomes a batch,
// like a client uploading after a stretch of activity.
function sessionsFor(device: SeedDevice, dayStart: number, now: number, r: Rng) {
  const sessions: { start: number; end: number }[] = [];
  const starts =
    device.form === 'phone' ? [8, 12.5, 17.5, 21] : r.chance(0.5) ? [9, 14, 20] : [10, 19.5];
  for (const hour of starts) {
    if (r.chance(0.2)) continue;
    // Whole milliseconds, like a real client's Date.now(). A fractional timestamp ends up in
    // batch created_at, and the web cache sends that back as /data's `since`, which must be
    // an integer.
    const start = Math.round(dayStart + (hour + r.range(-0.5, 0.5)) * 60 * MINUTE);
    const length = (device.form === 'phone' ? r.int(15, 45) : r.int(40, 110)) * MINUTE;
    const end = Math.min(start + length, now - MINUTE);
    if (end - start > 5 * MINUTE) sessions.push({ start, end });
  }
  return sessions;
}

export function generateBatches(now: number): SeedBatch[] {
  const batches: SeedBatch[] = [];
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);

  for (let daysAgo = DAYS - 1; daysAgo >= 0; daysAgo--) {
    const dayStart = new Date(today);
    dayStart.setDate(today.getDate() - daysAgo);
    // Seed on the calendar date so re-running on the same day reproduces it.
    const dateSeed = dayStart.getFullYear() * 1000 + dayStart.getMonth() * 40 + dayStart.getDate();

    for (const device of DEVICES) {
      if (device.quietDays.includes(daysAgo)) continue;
      const r = rng(dateSeed * 31 + parseInt(device.idHex.slice(-4), 16));
      const sessions = sessionsFor(device, dayStart.getTime(), now, r);
      const perImage = daysAgo <= (PER_IMAGE_SINCE.get(device.owner) ?? -1);

      for (const [index, session] of sessions.entries()) {
        const events: SeedEvent[] = [];
        if (index === 0) {
          events.push({
            ts: session.start - MINUTE,
            type: 'system_login',
            data: { utc_ms: session.start - MINUTE },
          });
        }

        for (
          let ts = session.start;
          ts <= session.end;
          ts += SCREENSHOT_INTERVAL + r.int(-40, 40) * 1000
        ) {
          const roll = r.next();
          const risky = device.riskiness;
          const shot = (name: string, risk: number) =>
            screenshot(ts, name, risk, r, device.form, perImage);
          if (roll < 0.035 * risky) {
            events.push(shot(HIGH_IMAGE[device.form], r.range(0.72, 0.97)));
          } else if (roll < 0.14 * risky) {
            events.push(shot(MEDIUM_IMAGE[device.form], r.range(0.41, 0.68)));
          } else if (roll < 0.2) {
            events.push({ ts, type: 'screenshot_skipped', data: { reason: 'static_screen' } });
          } else {
            events.push(
              shot(r.pick(SAFE_IMAGES[device.form]), r.chance(0.6) ? 0 : r.range(0.01, 0.3)),
            );
          }
        }

        // Tamper-style alerts, mostly on the higher-risk person's devices.
        const mid = session.start + Math.round((session.end - session.start) / 2);
        if (r.chance(0.12 * device.riskiness)) {
          events.push({ ts: mid, risk: 0.8, type: 'screenshot_missed' });
        }
        if (r.chance(0.08 * device.riskiness)) {
          events.push({
            ts: mid + MINUTE,
            risk: 0.9,
            type: 'repeated_restarts',
            data: { count: r.int(3, 6), window_ms: 10 * MINUTE },
          });
        }
        if (r.chance(0.12 * device.riskiness)) {
          events.push({ ts: mid + 2 * MINUTE, risk: 0.8, type: 'capture_failed' });
        }
        if (index === sessions.length - 1 && r.chance(0.35 * device.riskiness)) {
          // Stopped monitoring early, then turned it back on later.
          events.push({ ts: session.end, risk: 0.9, type: 'user_stop' });
          events.push({ ts: session.end + r.int(10, 50) * MINUTE, risk: 0, type: 'user_start' });
        } else if (index === sessions.length - 1 && daysAgo > 0) {
          events.push({
            ts: session.end + MINUTE,
            type: 'system_logout',
            data: { utc_ms: session.end + MINUTE },
          });
        }

        // Anything scheduled past "now" hasn't happened yet.
        const kept = events.filter((e) => e.ts < now).sort((a, b) => a.ts - b.ts);
        if (kept.length === 0) continue;
        batches.push({
          device,
          events: kept,
          startTime: kept[0].ts,
          endTime: kept[kept.length - 1].ts,
        });
      }
    }
  }
  return batches;
}
