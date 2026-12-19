import { api } from './api';

const APPROVED_STORAGE = 'virtue_approved_link';

interface ApprovedLink {
  code: string;
  name: string;
}

/**
 * API-082, and remembers the result for this tab: the server forgets a link as soon as its device
 * has signed in, which can be before the page showing the result has loaded (WEB-076).
 */
export async function approveDeviceLink(code: string, name: string): Promise<void> {
  await api.approveDeviceLink(code);
  const approved: ApprovedLink = { code, name };
  window.sessionStorage.setItem(APPROVED_STORAGE, JSON.stringify(approved));
}

/** The name of the device this tab approved with this code, if it did. */
export function approvedDeviceName(code: string): string | null {
  try {
    const stored = window.sessionStorage.getItem(APPROVED_STORAGE);
    const approved = stored ? (JSON.parse(stored) as ApprovedLink) : null;
    return approved?.code === code ? approved.name : null;
  } catch {
    return null;
  }
}

/** The code in a return-to path that leads to a device link, or null for any other path. */
export function deviceCodeInPath(path: string): string | null {
  return paramInPath(path, '/link', 'code');
}

/** The token in a return-to path that leads to a partner invite, or null for any other path. */
export function inviteTokenInPath(path: string): string | null {
  return paramInPath(path, '/invite-accept', 'partner_token');
}

function paramInPath(path: string, pathname: string, param: string): string | null {
  if (!path) return null;
  const url = new URL(path, window.location.origin);
  return url.pathname === pathname ? url.searchParams.get(param) : null;
}
