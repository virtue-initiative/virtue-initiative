import { randomInt } from 'node:crypto';

// API-079: no vowels, so a code never spells a word, and no digits to confuse with letters.
const USER_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
const USER_CODE_LENGTH = 8;

export const DEVICE_LINK_TTL_MS = 30 * 60 * 1000;
export const DEVICE_LINK_POLL_SECONDS = 3;

/** A new code in its stored form, without the hyphen. */
export function generateUserCode() {
  return Array.from(
    { length: USER_CODE_LENGTH },
    () => USER_CODE_ALPHABET[randomInt(USER_CODE_ALPHABET.length)],
  ).join('');
}

/** What a person is shown: `WDJB-MJHT`. */
export function formatUserCode(code: string) {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** API-079: a typed code in its stored form, whatever its case, spaces and hyphens. */
export function normalizeUserCode(typed: string) {
  return typed.replace(/[\s-]/g, '').toUpperCase();
}

/** The pages a device's app opens or names (API-080). */
export function deviceLinkUrls(appUrl: string, userCode: string) {
  const path = `/link?code=${formatUserCode(userCode)}`;
  return {
    link_url: `${appUrl}${path}`,
    signup_url: `${appUrl}/signup?to=${encodeURIComponent(path)}`,
    enter_url: `${appUrl}/link`,
  };
}
