#!/usr/bin/env bun
// Approves a device link (API-079) the way the web app does, for tests and dev tools that
// sign a device in with nobody at the browser.
//
//   bun scripts/approve-device-link.ts --api <url> --email <email> --password <password> <code>

import { parseArgs } from 'util';
import { CURRENT_API_VERSION } from '../shared-web/api-version';
import { derivePasswordMaterial } from '../web/src/utils/api/crypto';

export interface ApproveArgs {
  /** The API's address, without the version. */
  api: string;
  email: string;
  password: string;
  /** The code the device shows, such as `WDJB-MJHT`. */
  code: string;
}

/** Signs in to the account, approves the link and signs out again. Throws on failure. */
export async function approveDeviceLink({
  api,
  email,
  password,
  code,
}: ApproveArgs): Promise<void> {
  const base = `${api.replace(/\/+$/, '')}/${CURRENT_API_VERSION}`;
  let cookie = '';

  async function call(path: string, init: RequestInit = {}): Promise<Response> {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    });
    if (!response.ok) {
      const route = path.split('?')[0];
      throw new Error(`${route} failed: HTTP ${response.status} ${await response.text()}`);
    }
    return response;
  }

  const material = await (
    await call(`/user/login-material?email=${encodeURIComponent(email)}`)
  ).json();
  const salt = Buffer.from(material.password_salt, 'base64');
  const { passwordAuth } = await derivePasswordMaterial(password, salt, material.params);
  const login = await call('/login', {
    method: 'POST',
    body: JSON.stringify({ email, password_auth: Buffer.from(passwordAuth).toString('base64') }),
  });
  cookie = login.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');

  try {
    await call(`/device/link/${encodeURIComponent(code)}/approve`, { method: 'POST' });
  } finally {
    await call('/logout', { method: 'POST' });
  }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    options: {
      api: { type: 'string' },
      email: { type: 'string' },
      password: { type: 'string' },
    },
    allowPositionals: true,
  });
  const { api, email, password } = values;
  const [code] = positionals;
  if (!api || !email || !password || !code) {
    console.error(
      'Usage: approve-device-link.ts --api <url> --email <email> --password <password> <code>',
    );
    process.exit(2);
  }
  try {
    await approveDeviceLink({ api, email, password, code });
    console.log(`Approved ${code} for ${email}.`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
