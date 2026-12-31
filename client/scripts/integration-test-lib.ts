// Shared helpers for the per-platform device -> api integration
// tests: client/linux/scripts/integration-test.ts, client/mac/scripts/
// integration-test.ts, and client/windows/scripts/integration-test.ts.
//
// All three drive the same shape: boot the api worker locally, seed the
// deterministic dev account, build and run the real platform daemon, log it
// in, wait briefly, then assert that a device/batch landed in D1.

import { openSync, closeSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import type { Subprocess } from 'bun';
import { d1DatabaseId, d1Raw } from '../../scripts/cf-config';

export const DEV_EMAIL = 'dev@dev.com';
export const DEV_PASSWORD = 'devpassword';
export const DEVICE_NAME = `ci-integration-test-${process.pid}`;

export function log(message: string): void {
  console.log(`== ${message} ==`);
}

export function fail(message: string): never {
  throw new Error(message);
}

/** Finds a free TCP port the same way the api dev server's own scripts do. */
export async function pickFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

/**
 * Spawns a long-running background process with combined stdout+stderr
 * redirected to `logPath` (truncated first), mirroring `cmd > logPath 2>&1 &`.
 * The caller is responsible for killing it via `stopProcess`.
 */
export function spawnLogged(
  cmd: string[],
  opts: { cwd?: string; env?: Record<string, string>; logPath: string },
): Subprocess {
  const fd = openSync(opts.logPath, 'w');
  try {
    return Bun.spawn(cmd, {
      cwd: opts.cwd,
      env: opts.env ?? (process.env as Record<string, string>),
      stdout: fd,
      stderr: fd,
      stdin: 'ignore',
    });
  } finally {
    // Bun.spawn dup()s the fd for the child; our copy can close immediately.
    closeSync(fd);
  }
}

/** Sends SIGTERM and waits for exit, swallowing errors (process may already be gone). */
export async function stopProcess(proc: Subprocess | undefined): Promise<void> {
  if (!proc) return;
  try {
    proc.kill();
    await proc.exited;
  } catch {
    // already exited
  }
}

export function sleep(seconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, seconds * 1000));
}

/**
 * Windows briefly holds a file lock after a child process exits and its
 * dup'd stdout/stderr fd is closed, so a plain `rmSync` right after
 * `stopProcess` can race an `EBUSY`/`ENOTEMPTY`. Retry with backoff instead
 * of failing cleanup over a lock the OS is about to release on its own.
 */
export async function rmSyncRetry(path: string): Promise<void> {
  const delaysMs = [50, 100, 200, 400, 800];
  for (const delay of delaysMs) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EBUSY' && code !== 'ENOTEMPTY') throw err;
      await sleep(delay / 1000);
    }
  }
  rmSync(path, { recursive: true, force: true });
}

/** Polls `condition` once a second until it returns true or `tries` is exhausted. */
export async function waitUntil(
  tries: number,
  condition: () => boolean | Promise<boolean>,
): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    if (await condition()) return true;
    await sleep(1);
  }
  return false;
}

export async function waitForHttpReady(url: string, label: string, tries = 60): Promise<void> {
  log(`Waiting for ${label} to become ready`);
  const ready = await waitUntil(tries, async () => {
    try {
      const res = await fetch(url);
      return res.ok || res.status < 500;
    } catch {
      return false;
    }
  });
  if (!ready) fail(`${label} did not become ready in time`);
}

export async function setupApiDevEnvironment(apiDir: string): Promise<void> {
  log('Setting up api/ local dev environment');
  const devVarsExample = `${apiDir}/.dev.vars.example`;
  const devVars = `${apiDir}/.dev.vars`;
  if (!(await Bun.file(devVars).exists())) {
    await Bun.write(devVars, await Bun.file(devVarsExample).text());
  }
  if (!(await Bun.file(`${apiDir}/node_modules/cf/package.json`).exists())) {
    run(['bun', 'install'], { cwd: apiDir });
  }
  run(['bun', 'run', 'db:migrate:local'], { cwd: apiDir });
}

export function startApiDevServer(apiDir: string, apiPort: number, logPath: string): Subprocess {
  log('Starting api dev server');
  // `--mode launch` reads .dev.vars.launch in place of .dev.vars (as scripts/launch.sh does).
  writeFileSync(join(apiDir, '.dev.vars.launch'), readFileSync(join(apiDir, '.dev.vars'), 'utf8'));
  return spawnLogged(['bun', 'run', 'cf', 'dev', '--mode', 'launch', '--port', String(apiPort)], {
    cwd: apiDir,
    logPath,
  });
}

export function seedDevUser(rootDir: string): void {
  log('Seeding dev user');
  run(['bun', 'run', `${rootDir}/scripts/seed/index.ts`, '--users-only']);
}

/** Runs a foreground command with inherited stdio, throwing on non-zero exit. */
export function run(
  cmd: string[],
  opts: { cwd?: string; env?: Record<string, string> } = {},
): void {
  const result = Bun.spawnSync(cmd, {
    cwd: opts.cwd,
    env: opts.env ?? (process.env as Record<string, string>),
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (!result.success) {
    fail(`command failed (exit ${result.exitCode}): ${cmd.join(' ')}`);
  }
}

const API_DB_ID = await d1DatabaseId('api', 'staging', 'DB');

/**
 * `cf d1 raw` against the API's local D1. It opens the same local SQLite file as a
 * running API, so it fails with SQLITE_BUSY if that is writing at that moment;
 * that is retried.
 */
export function d1RawRetrying(apiDir: string, database: string, sql: string) {
  for (let attempt = 1; ; attempt++) {
    const result = d1Raw('api', database, 'staging', sql, join(apiDir, '.cloudflare', 'state'));
    if (result.ok || !result.output.includes('SQLITE_BUSY') || attempt >= 5) return result;
    console.log(`integration-test: local D1 busy, retrying (${attempt}/4)`);
    Bun.sleepSync(1000 * attempt);
  }
}

/** Rows from `d1RawRetrying`, one array per statement. */
function d1QueryJson(apiDir: string, sql: string): Array<Record<string, unknown>[]> {
  const result = d1RawRetrying(apiDir, API_DB_ID, sql);
  if (result.ok) {
    process.stderr.write(result.stderr);
    return result.results;
  }
  process.stderr.write(result.output);
  fail(`cf d1 raw failed for: ${sql}`);
}

function d1QueryCount(apiDir: string, sql: string): number {
  return (d1QueryJson(apiDir, sql)[0]?.[0]?.c as number | undefined) ?? 0;
}

function d1Dump(apiDir: string, label: string, sql: string): void {
  console.log(`--- ${label} (raw) ---`);
  console.table(d1QueryJson(apiDir, sql)[0]);
}

/**
 * Asserts a device row and at least one batch row landed in D1, retried for a few
 * seconds since a `cf d1 raw --local` CLI process reading the same on-disk D1 state
 * can lag slightly behind Miniflare's in-process view right after a write.
 */
export async function verifyDeviceBatch(
  apiDir: string,
  deviceName: string,
  tries = 15,
): Promise<void> {
  log('Verifying D1 state');

  let deviceCount = 0;
  let batchCount = 0;

  for (let i = 0; i < tries; i++) {
    deviceCount = d1QueryCount(
      apiDir,
      `SELECT COUNT(*) as c FROM devices WHERE name = '${deviceName}'`,
    );
    batchCount = d1QueryCount(
      apiDir,
      `SELECT COUNT(*) as c FROM batches b JOIN devices d ON d.id = b.device_id WHERE d.name = '${deviceName}'`,
    );

    console.log(`device rows: ${deviceCount}, batch rows: ${batchCount}`);
    if (deviceCount >= 1 && batchCount >= 1) return;
    await sleep(2);
  }

  if (deviceCount < 1)
    console.error(`integration-test: expected a devices row for '${deviceName}'`);
  if (batchCount < 1)
    console.error(`integration-test: expected at least one batch row for '${deviceName}'`);

  d1Dump(apiDir, 'devices', 'SELECT hex(id) as id, name FROM devices');
  d1Dump(
    apiDir,
    'batches',
    'SELECT hex(device_id) as device_id, COUNT(*) as n FROM batches GROUP BY device_id',
  );

  fail('device/batch rows did not land in time');
}

/** Exits 1 immediately (there's nothing to clean up yet) if any command is missing. */
export function requireCommands(cmds: string[]): void {
  for (const cmd of cmds) {
    const found = Bun.spawnSync(['which', cmd], { stdout: 'ignore', stderr: 'ignore' }).success;
    if (!found) {
      console.error(`integration-test: missing required command '${cmd}' on PATH`);
      process.exit(1);
    }
  }
}

/** Runs `main`, printing captured logs and exiting 1 on failure; exits 0 on success. */
export async function runIntegrationTest(
  main: () => Promise<void>,
  dumpLogsOnFailure: () => void | Promise<void>,
): Promise<void> {
  try {
    await main();
    log('Integration test passed');
  } catch (err) {
    console.error(`integration-test: ${err instanceof Error ? err.message : err}`);
    await dumpLogsOnFailure();
    process.exitCode = 1;
  }
}
