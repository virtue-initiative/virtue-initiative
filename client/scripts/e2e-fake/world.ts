// What the stories in stories.test.ts act on: the real api and web app, fake
// devices (client/core/src/testing/fake_os) and the partner's browser.
//
// Everything this starts is in its own process group, and `stop` ends only those.

import { spawn, type ChildProcess } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { PASSWORD } from '../../../scripts/seed/accounts';
import {
  pickFreePort,
  run,
  setupApiDevEnvironment,
  waitForHttpReady,
} from '../integration-test-lib';
import { createPairs, type Pair } from './accounts';

const ROOT = join(import.meta.dir, '..', '..', '..');
const API_DIR = join(ROOT, 'api');
// Read by `--mode e2e` in place of .dev.vars, so the file of a dev stack open in
// this checkout is not touched. The database is the one that stack uses.
const E2E_VARS = join(API_DIR, '.dev.vars.e2e');
const DRIVER = join(ROOT, 'client', 'target', 'debug', 'examples', 'fake_device');
const WEB_DIR = join(ROOT, 'web');
// The web app is built and then served. A dev server optimizes dependencies as
// pages ask for them and reloads those pages, which empties a form being filled
// in, and it shares that cache with a dev stack.
const WEB_BUILD = join(WEB_DIR, 'node_modules', '.e2e-fake-build');

/** Every group started here, so they can be ended even if setup never finished. */
const groups: ChildProcess[] = [];

/** Ends every started group and removes the vars file. */
export async function cleanUp(): Promise<void> {
  await Promise.all(groups.map(stopGroup));
  rmSync(E2E_VARS, { force: true });
}

for (const [signal, code] of [
  ['SIGINT', 130],
  ['SIGTERM', 143],
] as const) {
  process.on(signal, async () => {
    await cleanUp();
    process.exit(code);
  });
}

export const OSES = ['linux', 'ios'] as const;
export type Os = (typeof OSES)[number];

/** The pictures a device can show, each two colored halves. */
const COLORS = {
  red: [220, 20, 20],
  green: [20, 180, 20],
  blue: [20, 20, 220],
  yellow: [230, 220, 20],
  magenta: [210, 20, 210],
  cyan: [20, 210, 210],
  // What a device shows before a story puts something else there.
  white: [255, 255, 255],
  black: [0, 0, 0],
} as const;
export type Picture = `${keyof typeof COLORS}/${keyof typeof COLORS}`;

interface Status {
  monitoring_stopped: boolean;
  headline: string;
}

/** One fake device, driven through its process's stdin and stdout. */
export class Device {
  private replies: AsyncIterator<string>;

  constructor(
    readonly os: Os,
    readonly name: string,
    readonly accounts: Pair,
    private process: ChildProcess,
  ) {
    this.replies = lines(process.stdout!);
  }

  private async send(command: object): Promise<any> {
    this.process.stdin!.write(`${JSON.stringify(command)}\n`);
    const { value, done } = await this.replies.next();
    if (done) throw new Error(`the fake ${this.os} device exited, see its log`);
    const reply = JSON.parse(value);
    if (reply.error) throw new Error(`${JSON.stringify(command)}: ${reply.error}`);
    return reply;
  }

  signIn = () =>
    this.send({ cmd: 'sign_in', email: this.accounts.owner.email, password: PASSWORD });
  show(picture: Picture) {
    const [left, right] = picture.split('/') as (keyof typeof COLORS)[];
    return this.send({ cmd: 'show', left: COLORS[left], right: COLORS[right] });
  }
  use = (minutes: number) => this.send({ cmd: 'use', minutes });
  leave = (minutes: number) => this.send({ cmd: 'leave', minutes });
  sleep = (minutes: number) => this.send({ cmd: 'sleep', minutes });
  reboot = () => this.send({ cmd: 'reboot' });
  stop = () => this.send({ cmd: 'stop' });
  resume = () => this.send({ cmd: 'resume' });
  status = async (): Promise<Status> => (await this.send({ cmd: 'status' })).status;
}

async function* lines(stream: NodeJS.ReadableStream): AsyncGenerator<string> {
  let buffer = '';
  for await (const chunk of stream) {
    buffer += chunk;
    let end: number;
    while ((end = buffer.indexOf('\n')) >= 0) {
      yield buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
    }
  }
}

/** What the partner sees for one device. */
export interface PartnerView {
  /** The text of each entry in the log. */
  entries: string[];
  /** The picture in each screenshot, read from the image on the page. */
  pictures: string[];
  /** Every encrypted file the web app downloaded to show them. */
  files: Buffer[];
}

export class World {
  private constructor(
    private dir: string,
    private pairs: Pair[],
    private browser: Browser,
    readonly apiUrl: string,
    private webUrl: string,
  ) {}

  /** `stories` is how many devices will be asked for. */
  static async start(stories: number): Promise<World> {
    if (!existsSync(DRIVER)) throw new Error(`build the driver first: just e2e-fake`);
    const dir = mkdtempSync(join(tmpdir(), 'virtue-e2e-fake-'));
    const [apiPort, webPort] = [await pickFreePort(), await pickFreePort()];
    const apiUrl = `http://localhost:${apiPort}`;
    const webUrl = `http://localhost:${webPort}`;

    await setupApiDevEnvironment(API_DIR);
    const pairs = await createPairs(API_DIR, stories);
    const webEnv = { VITE_API_URL: apiUrl, VITE_API_PROXY_TARGET: apiUrl };
    run(['bun', 'run', 'build', '--', '--outDir', WEB_BUILD, '--emptyOutDir'], {
      cwd: WEB_DIR,
      env: { ...process.env, ...webEnv },
    });

    const devVars = ['.dev.vars', '.dev.vars.example'].map((name) => join(API_DIR, name));
    writeFileSync(
      E2E_VARS,
      `${readFileSync(devVars.find(existsSync)!, 'utf8')}
APP_URL="${webUrl}"
R2_URL="${apiUrl}/r2"
DEV_R2_ROUTE="true"
EMAIL_DELIVERY_MODE="log"
`,
    );
    startGroup(
      ['bun', 'run', 'cf', 'dev', '--mode', 'e2e', '--port', `${apiPort}`],
      API_DIR,
      join(dir, 'api.log'),
    );
    startGroup(
      [
        'bun',
        'run',
        'preview',
        '--',
        '--outDir',
        WEB_BUILD,
        '--port',
        `${webPort}`,
        '--strictPort',
      ],
      WEB_DIR,
      join(dir, 'web.log'),
      webEnv,
    );
    try {
      await waitForHttpReady(`${apiUrl}/`, 'api');
      await waitForHttpReady(`${webUrl}/`, 'web');
      const browser = await chromium.launch({
        // An installed browser if there is one, else Playwright's own.
        executablePath: ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync),
        // Never ask the system keyring for anything.
        args: ['--password-store=basic'],
        // Playwright's own handlers would exit before `cleanUp` finished.
        handleSIGINT: false,
        handleSIGTERM: false,
      });
      return new World(dir, pairs, browser, apiUrl, webUrl);
    } catch (error) {
      await cleanUp();
      console.log(`Logs of this run: ${dir}`);
      throw error;
    }
  }

  /** A new device with accounts of its own for one story, not yet signed in. */
  device(os: Os, story: string): Device {
    const name = `${story}-${os}-${process.pid}`;
    const stateDir = join(this.dir, name);
    const accounts = this.pairs.pop();
    if (!accounts) throw new Error('more devices than stories, see STORIES in stories.test.ts');
    mkdirSync(stateDir);
    const child = startGroup(
      [DRIVER, os, this.apiUrl, stateDir, name],
      this.dir,
      join(this.dir, `${name}.log`),
      {},
      'pipe',
    );
    return new Device(os, name, accounts, child);
  }

  /** Accounts for a device that is not a fake one (android-screens.test.ts). */
  accountsFor(name: string): Pick<Device, 'name' | 'accounts'> {
    const accounts = this.pairs.pop();
    if (!accounts) throw new Error('more devices than stories, see World.start');
    return { name, accounts };
  }

  /** The alert emails sent to the partner about `device`. */
  alertEmails(device: Pick<Device, 'name' | 'accounts'>): string[] {
    return readFileSync(join(this.dir, 'api.log'), 'utf8')
      .split('email delivery logged')
      .filter(
        (email) =>
          email.includes(`recipient: '${device.accounts.partner.email}'`) &&
          email.includes(`kind: 'tamper_alert'`) &&
          email.includes(device.name),
      );
  }

  /** The partner signs in to the web app and reads the device's log. */
  async partnerView(device: Pick<Device, 'name' | 'accounts'>): Promise<PartnerView> {
    const context = await this.browser.newContext({ viewport: { width: 1400, height: 4000 } });
    try {
      const page = await context.newPage();
      return await this.readLog(context, page, device.accounts);
    } finally {
      await context.close();
    }
  }

  private async readLog(context: BrowserContext, page: Page, { owner, partner }: Pair) {
    const files: Promise<Buffer>[] = [];
    context.on('response', (response) => {
      if (!response.url().includes('/r2/')) return;
      files.push(response.body());
      // Awaited below. If the story fails first, this is not a second failure.
      files.at(-1)!.catch(() => {});
    });
    await page.goto(`${this.webUrl}/login`);
    await page.locator('#email').fill(partner.email);
    await page.locator('#password').fill(PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL((url) => url.pathname !== '/login');
    // A week, because the default day view would cut off a device that ran 24 hours ago.
    await page.goto(`${this.webUrl}/logs/${owner.id}/list?range=week`);
    await page.getByText('Activity synced').waitFor();
    // Every thumbnail has been decrypted and drawn.
    await page.waitForFunction(
      () =>
        !document.querySelector('.logs-thumb-placeholder:not(.logs-thumb-icon)') &&
        [...document.querySelectorAll<HTMLImageElement>('.logs-thumb-image')].every(
          (image) => image.complete,
        ),
    );
    const pictures = await page.evaluate((colors) => {
      return [...document.querySelectorAll<HTMLImageElement>('.logs-thumb-image')].map((image) => {
        const canvas = document.createElement('canvas');
        [canvas.width, canvas.height] = [image.naturalWidth, image.naturalHeight];
        const draw = canvas.getContext('2d')!;
        draw.drawImage(image, 0, 0);
        // The color nearest the middle of each half.
        return [0.25, 0.75]
          .map((x) => {
            const pixel = draw.getImageData(canvas.width * x, canvas.height / 2, 1, 1).data;
            const distance = (rgb: readonly number[]) =>
              rgb.reduce((sum, value, i) => sum + Math.abs(value - pixel[i]), 0);
            return Object.entries(colors).sort((a, b) => distance(a[1]) - distance(b[1]))[0][0];
          })
          .join('/');
      });
    }, COLORS);
    return {
      entries: await page.locator('.logs-vrow').allInnerTexts(),
      pictures,
      files: await Promise.all(files),
    };
  }

  async stop(): Promise<void> {
    await this.browser.close();
    await cleanUp();
  }

  /** Where the logs are kept, for a failed run. */
  get logs(): string {
    return this.dir;
  }

  /** Deletes this run's logs and state files. */
  removeLogs(): void {
    for (const entry of readdirSync(this.dir, { withFileTypes: true })) {
      const path = join(this.dir, entry.name);
      if (!entry.isDirectory()) {
        unlinkSync(path);
        continue;
      }
      // A device's directory holds only files.
      for (const file of readdirSync(path)) unlinkSync(join(path, file));
      rmdirSync(path);
    }
    rmdirSync(this.dir);
  }
}

/** Starts `command` in a process group of its own, so all of it can be ended. */
function startGroup(
  command: string[],
  cwd: string,
  log: string,
  env: Record<string, string> = {},
  stdio: 'log' | 'pipe' = 'log',
): ChildProcess {
  const fd = openSync(log, 'w');
  try {
    const child = spawn(command[0], command.slice(1), {
      cwd,
      env: { ...process.env, ...env },
      // With 'pipe', the caller talks over stdin and stdout.
      stdio: stdio === 'pipe' ? ['pipe', 'pipe', fd] : ['ignore', fd, fd],
      detached: true,
    });
    groups.push(child);
    return child;
  } finally {
    closeSync(fd);
  }
}

async function stopGroup(child: ChildProcess): Promise<void> {
  const signal = (name: NodeJS.Signals | 0) => {
    try {
      process.kill(-child.pid!, name);
      return true;
    } catch {
      return false; // The group is gone.
    }
  };
  signal('SIGTERM');
  for (let i = 0; i < 100 && signal(0); i++) await Bun.sleep(50);
  signal('SIGKILL');
}

/** Whether the server's file shows its contents to someone without the key. */
export function readableWithoutKey(file: Buffer): boolean {
  // A batch is nonce(12) then AES-GCM of gzip (BATCH-002).
  const gunzips = [0, 12].some((from) => {
    try {
      gunzipSync(file.subarray(from));
      return true;
    } catch {
      return false;
    }
  });
  return gunzips || ['PNG', 'WEBP'].some((magic) => file.includes(magic));
}
