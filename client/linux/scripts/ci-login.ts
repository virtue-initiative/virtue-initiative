#!/usr/bin/env bun
// Runs `virtue login` with nobody at the browser: reads the code it prints and approves it
// over the API, as the web app would (CLIENT-004, API-079).
//
// Exports `ciLogin()` for use from integration-test.ts; also runnable standalone:
//   bun ci-login.ts --bin <path-to-virtue> --email <email> --password <password> \
//     [--device-name <name>]
// It signs in to the server the client was built with.

import { hostname } from 'os';
import { parseArgs } from 'util';
import { approveDeviceLink } from '../../../scripts/approve-device-link.ts';

const LOGIN_TIMEOUT_MS = 60_000;
const CODE = /enter the code ([A-Z]{4}-[A-Z]{4})\b/;
// The client paints the code when it thinks it is on a terminal.
const ANSI = /\x1b\[[0-9;]*m/g;

export interface CiLoginArgs {
  bin: string;
  email: string;
  password: string;
  deviceName: string;
  env?: Record<string, string>;
}

/** The API the client was built to use. */
function apiUrl(bin: string, env: Record<string, string>): string {
  const status = Bun.spawnSync([bin, 'status', '--json'], { env });
  if (!status.success) throw new Error(`ci-login: ${bin} status failed: ${status.stderr}`);
  return JSON.parse(status.stdout.toString()).base_api_url;
}

/** Runs `<bin> login` and approves the code it prints. Throws on failure. */
export async function ciLogin(args: CiLoginArgs): Promise<void> {
  const env = args.env ?? (process.env as Record<string, string>);
  const api = apiUrl(args.bin, env);
  const proc = Bun.spawn([args.bin, 'login', '--no-browser', '--device-name', args.deviceName], {
    env,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const timeout = setTimeout(() => proc.kill(), LOGIN_TIMEOUT_MS);

  try {
    const decoder = new TextDecoder();
    let output = '';
    let approved = false;
    for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
      const text = decoder.decode(chunk, { stream: true });
      process.stdout.write(text);
      output += text;
      const code = output.replace(ANSI, '').match(CODE)?.[1];
      if (code && !approved) {
        approved = true;
        await approveDeviceLink({ api, email: args.email, password: args.password, code });
      }
    }
    const exitCode = await proc.exited;
    if (exitCode !== 0) throw new Error(`ci-login: virtue login exited with code ${exitCode}`);
  } finally {
    clearTimeout(timeout);
    proc.kill();
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      bin: { type: 'string', default: 'virtue' },
      email: { type: 'string' },
      password: { type: 'string' },
      'device-name': { type: 'string' },
    },
  });
  const { bin, email, password } = values;
  if (!email || !password) {
    console.error('ci-login: --email and --password are required');
    process.exit(2);
  }
  await ciLogin({
    bin,
    email,
    password,
    deviceName: values['device-name'] || hostname(),
  }).catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
