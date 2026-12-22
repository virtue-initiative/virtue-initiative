import { CURRENT_API_VERSION } from '@virtueinitiative/shared-web/api-version';
import { sendToast } from '../toast';
import '../cache/client';
import type {
  EmailFrequency,
  User,
  HashParams,
  LoginMaterial,
  Device,
  DeviceLink,
  Batch,
  DataLog,
  DataPage,
  WatchingPartner,
  WatcherPartner,
  PartnerRelationships,
  PartnerInviteValidation,
  PasswordResetValidation,
  SignupPayload,
  SignupResponse,
  SignupValidation,
  LoginPayload,
  PasswordResetPayload,
  KeySuite,
  EmailVerifyResponse,
  UpdateUserPayload,
  ChangePasswordPayload,
  UpdateUserResponse,
  CreatePartnerResponse,
  BugReportPayload,
  LockedPassword,
  CreateLockedPasswordPayload,
  CreateLockedPasswordResponse,
  RevealLockedPasswordResponse,
  AnalyticsMetrics,
  AnalyticsSnapshot,
  AdminQueryPreset,
  AdminQueryPayload,
  AdminQueryResult,
  AdminQueryScanDetails,
  FeatureFlag,
  UpsertFeatureFlagPayload,
  SetFeatureFlagOverridePayload,
  Announcement,
  CreateAnnouncementPayload,
  Passkey,
  PasskeyChallengePayload,
  AddPasskeyPayload,
} from '@virtueinitiative/shared-web/types';
export type {
  EmailFrequency,
  User,
  Passkey,
  PasskeyChallengePayload,
  AddPasskeyPayload,
  HashParams,
  LoginMaterial,
  Device,
  DeviceLink,
  Batch,
  DataLog,
  DataPage,
  WatchingPartner,
  WatcherPartner,
  PartnerRelationships,
  PartnerInviteValidation,
  PasswordResetValidation,
  SignupPayload,
  SignupResponse,
  SignupValidation,
  LoginPayload,
  PasswordResetPayload,
  KeySuite,
  EmailVerifyResponse,
  UpdateUserPayload,
  ChangePasswordPayload,
  UpdateUserResponse,
  CreatePartnerResponse,
  BugReportPayload,
  LockedPassword,
  CreateLockedPasswordPayload,
  CreateLockedPasswordResponse,
  RevealLockedPasswordResponse,
  AnalyticsMetrics,
  AnalyticsSnapshot,
  AdminQueryPreset,
  AdminQueryPayload,
  AdminQueryResult,
  AdminQueryScanDetails,
  FeatureFlag,
  UpsertFeatureFlagPayload,
  SetFeatureFlagOverridePayload,
  Announcement,
  CreateAnnouncementPayload,
};

const BASE =
  ((import.meta as any).env?.VITE_API_URL ?? 'http://localhost:8787') + `/${CURRENT_API_VERSION}`;
const NETWORK_ERROR_MESSAGE = "Error: Couldn't connect to the network. Try reloading.";
export const SERVER_ERROR_MESSAGE =
  'Something went wrong, please try again. If this continues, contact help@virtueinitiative.org.';
const NETWORK_TOAST_THROTTLE_MS = 3_000;
let lastNetworkToastAt = 0;

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

/** WEB-006: for requests made outside `req`, such as the cache worker's log sync. */
export function reportUnauthorized() {
  unauthorizedHandler?.();
}

/** WEB-006: the code the API gives a missing, invalid or expired session (API-003). */
export const INVALID_SESSION_CODE = 'invalid_session';

/** The machine-readable code of an API error (API-075), if it has one. */
export function errorCode(err: unknown): string | undefined {
  return (err as { code?: string } | null)?.code;
}

export function describeError(err: unknown, fallback: string): string | null {
  if (err && typeof err === 'object' && 'toastHandled' in err) {
    return null;
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return fallback;
}

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);

  if (!headers.has('Content-Type') && !(init.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      credentials: 'include',
      headers,
    });
  } catch (error) {
    const now = Date.now();
    if (now - lastNetworkToastAt > NETWORK_TOAST_THROTTLE_MS) {
      sendToast(NETWORK_ERROR_MESSAGE, {
        isError: true,
        centered: true,
        dismissible: true,
        durationMs: null,
      });
      lastNetworkToastAt = now;
    }
    throw Object.assign(new Error(''), {
      toastHandled: true,
      cause: error,
    });
  }

  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as {
      code?: unknown;
      error?: unknown;
      details?: unknown;
    };
    const code = typeof body.code === 'string' ? body.code : undefined;
    // WEB-006: end the session on the API's code, not on any 401.
    if (code === INVALID_SESSION_CODE) {
      unauthorizedHandler?.();
    }
    // WEB-010: show the server's sentence as is.
    let message = (typeof body.error === 'string' && body.error) || res.statusText;
    // WEB-071
    if (res.status >= 500) {
      message = SERVER_ERROR_MESSAGE;
    }

    throw Object.assign(new Error(message), {
      status: res.status,
      code,
      details: body.details,
    });
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return res.json();
}

export const api = {
  getCurrentHashParams: () =>
    req<{ params: HashParams }>('/user/login-material').then((res) => res.params),

  getLoginMaterial: (email: string) => {
    const qs = new URLSearchParams({ email });
    return req<LoginMaterial>(`/user/login-material?${qs.toString()}`);
  },

  login: (payload: LoginPayload) =>
    req<void>('/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  signup: (payload: SignupPayload) =>
    req<SignupResponse>('/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  validateSignupToken: (token: string) =>
    req<SignupValidation>('/signup/validate', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),

  logout: () => req<void>('/logout', { method: 'POST' }),

  getUser: () => req<User>('/user'),

  updateUser: (fields: UpdateUserPayload) =>
    req<UpdateUserResponse>('/user', {
      method: 'PATCH',
      body: JSON.stringify(fields),
    }),

  deleteUser: (confirm_email: string) =>
    req<void>(`/user?confirm_email=${encodeURIComponent(confirm_email)}`, {
      method: 'DELETE',
    }),

  verifyEmail: (token: string) =>
    req<EmailVerifyResponse>('/email-verification/validate', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),

  sendConfirmationEmail: () => req<void>('/email-verification/send', { method: 'POST' }),

  getDeviceLink: (code: string) => req<DeviceLink>(`/device/link/${encodeURIComponent(code)}`),

  approveDeviceLink: (code: string) =>
    req<void>(`/device/link/${encodeURIComponent(code)}/approve`, { method: 'POST' }),

  requestPasswordReset: (email: string) =>
    req<void>('/password-reset', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),

  validatePasswordResetToken: (token: string) =>
    req<PasswordResetValidation>('/password-reset/validate', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),

  changePassword: (payload: ChangePasswordPayload) =>
    req<void>('/user/password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // API-084: the options to hand to navigator.credentials, in their JSON form.
  passkeyChallenge: <T>(payload: PasskeyChallengePayload) =>
    req<{ options: T }>('/passkey/challenge', {
      method: 'POST',
      body: JSON.stringify(payload),
    }).then((res) => res.options),

  addPasskey: (payload: AddPasskeyPayload) =>
    req<Passkey>('/passkey', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  renamePasskey: (id: string, name: string) =>
    req<void>(`/passkey/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),

  deletePasskey: (id: string) =>
    req<void>(`/passkey/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  resetPassword: (token: string, payload: Omit<PasswordResetPayload, 'token'>) =>
    req<void>('/password-reset/finalize', {
      method: 'POST',
      body: JSON.stringify({ token, ...payload }),
    }),

  getDevices: () => req<Device[]>('/device'),

  patchDevice: (id: string, patch: { name?: string; dns_filter_disabled?: boolean }) =>
    req<void>(`/device/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteDevice: (id: string) => req<void>(`/device/${id}`, { method: 'DELETE' }),

  getPartners: () => req<PartnerRelationships>('/partner'),

  invitePartner: (email: string, replaceId?: string) =>
    req<CreatePartnerResponse>('/partner', {
      method: 'POST',
      body: JSON.stringify({ email, ...(replaceId ? { replace_id: replaceId } : {}) }),
    }),

  validatePartnerInvite: (inviteToken: string) =>
    req<PartnerInviteValidation>('/partner/validate', {
      method: 'POST',
      body: JSON.stringify({ token: inviteToken }),
    }),

  acceptPartnerInvite: (inviteToken: string) =>
    req<{ id: string }>('/partner/accept', {
      method: 'POST',
      body: JSON.stringify({ token: inviteToken }),
    }),

  // The API exposes a single DELETE /partner/:id that works from either side of the
  // partnership; deleteWatcher/deleteWatching stay as separate names here only because
  // the call sites (removing a watcher vs. leaving a partnership you're watching) read
  // more clearly that way.
  deleteWatcher: (id: string) => req<void>(`/partner/${id}`, { method: 'DELETE' }),

  deleteWatching: (id: string) => req<void>(`/partner/${id}`, { method: 'DELETE' }),

  reportBug: (payload: BugReportPayload) => {
    const form = new FormData();
    form.set('metadata', JSON.stringify(payload));
    return req<void>('/bug-report', { method: 'POST', body: form });
  },

  getLockedPasswords: () => req<LockedPassword[]>('/locked-password'),

  createLockedPassword: (payload: CreateLockedPasswordPayload) =>
    req<CreateLockedPasswordResponse>('/locked-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  revealLockedPassword: (id: string) =>
    req<RevealLockedPasswordResponse>(`/locked-password/${id}/reveal`, { method: 'POST' }),

  deleteLockedPassword: (id: string) => req<void>(`/locked-password/${id}`, { method: 'DELETE' }),

  restoreLockedPassword: (id: string) =>
    req<void>(`/locked-password/${id}/restore`, { method: 'POST' }),

  permanentlyDeleteLockedPassword: (id: string) =>
    req<void>(`/locked-password/${id}/permanent`, { method: 'DELETE' }),

  // api/SPEC.md API-051: admin-only; every call 403s for a non-admin.
  getAdminAnalytics: (days = 90) => req<AnalyticsSnapshot[]>(`/admin/analytics?days=${days}`),

  refreshAdminAnalytics: () =>
    req<AnalyticsSnapshot>('/admin/analytics/refresh', { method: 'POST' }),

  getAdminQueryPresets: () => req<AdminQueryPreset[]>('/admin/query/presets'),

  runAdminQuery: (payload: AdminQueryPayload) =>
    req<AdminQueryResult>('/admin/query', { method: 'POST', body: JSON.stringify(payload) }),

  // api/SPEC.md API-062 to API-065.
  getAdminFlags: () => req<FeatureFlag[]>('/admin/flags'),

  putAdminFlag: (key: string, payload: UpsertFeatureFlagPayload) =>
    req<FeatureFlag>(`/admin/flags/${encodeURIComponent(key)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteAdminFlag: (key: string) =>
    req<void>(`/admin/flags/${encodeURIComponent(key)}`, { method: 'DELETE' }),

  setAdminFlagOverride: (key: string, payload: SetFeatureFlagOverridePayload) =>
    req<FeatureFlag>(`/admin/flags/${encodeURIComponent(key)}/users`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  // api/SPEC.md API-069 to API-074.
  getAdminAnnouncements: () => req<Announcement[]>('/admin/announcements'),

  createAdminAnnouncement: (payload: CreateAnnouncementPayload) =>
    req<Announcement>('/admin/announcements', { method: 'POST', body: JSON.stringify(payload) }),

  updateAdminAnnouncement: (id: string, payload: CreateAnnouncementPayload) =>
    req<Announcement>(`/admin/announcements/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteAdminAnnouncement: (id: string) =>
    req<void>(`/admin/announcements/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};
