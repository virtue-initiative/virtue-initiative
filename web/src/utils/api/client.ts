import {
  api,
  Batch,
  CreatePartnerResponse,
  Device,
  KeySuite,
  LockedPassword,
  PartnerRelationships,
  RevealLockedPasswordResponse,
  User,
  WatcherPartner,
  WatchingPartner,
} from './api';
import type { UpdateUserPayload } from '../../../../shared-web/types';
import { FeedLog } from '../../pages/Logs/types';
import { currentPasswordAuth, Session } from './session';
import { cacheClient, type CacheQueryError } from '../cache/client';

export interface UserSettings {
  email?: string;
  /** API-020: goes with `email`. */
  current_password_auth?: string;
  passkey_check?: UpdateUserPayload['passkey_check'];
  name?: string;
  settings?: { email_frequency?: User['settings']['email_frequency']; timezone?: string };
  dns_filter_domain?: string | null;
}

export interface UpdateSettingsResult {
  email_verification_required?: boolean;
  pending_email?: string;
  email_bounced?: boolean;
}

export interface LogQuery {
  userId: string;
  deviceId?: string;
  startTime?: number;
  endTime?: number;
}

export interface LogQueryResult {
  logs: FeedLog[];
  complete: boolean;
  /** Number of batch blocks decrypted so far in the in-flight sync. */
  processed: number;
  /** Total batch blocks to decrypt in the in-flight sync (0 if unknown). */
  total: number;
  /** Set when the sync ended without completing; `logs` is then only what was cached. */
  error?: CacheQueryError;
}

// Merge an incremental delta into an existing log set: dedupe by id (incoming wins) and keep
// the newest-first (ts desc) ordering that sqlQueryEvents produces.
function mergeLogs(existing: FeedLog[], incoming: FeedLog[]): FeedLog[] {
  const byId = new Map(existing.map((log) => [log.id, log]));
  for (const log of incoming) byId.set(log.id, log);
  return [...byId.values()].sort((a, b) => b.ts - a.ts);
}

type Subscriber<T> = (value: T) => void;

function notify<T>(set: Set<Subscriber<T>>, value: T) {
  for (const cb of set) {
    try {
      cb(value);
    } catch (err) {
      console.error('[api-client] subscriber threw', err);
    }
  }
}

export class APIClient {
  readonly session: Session;
  readonly userId: string;

  private userCache: User | null = null;
  private userSubscribers = new Set<Subscriber<User | null>>();
  private userFetchInFlight: Promise<User | null> | null = null;

  private watchersCache: WatcherPartner[] | null = null;
  private watchersSubscribers = new Set<Subscriber<WatcherPartner[]>>();
  private watchingsCache: WatchingPartner[] | null = null;
  private watchingsSubscribers = new Set<Subscriber<WatchingPartner[]>>();
  private partnersFetchInFlight: Promise<PartnerRelationships | null> | null = null;

  private devicesCache: Device[] | null = null;
  private devicesSubscribers = new Set<Subscriber<Device[]>>();
  private devicesFetchInFlight: Promise<Device[] | null> | null = null;

  private passwordsCache: LockedPassword[] | null = null;
  private passwordsSubscribers = new Set<Subscriber<LockedPassword[]>>();
  private passwordsFetchInFlight: Promise<LockedPassword[] | null> | null = null;

  private logoutSubscribers = new Set<() => void>();
  private loggedOut = false;

  constructor(session: Session) {
    this.session = session;
    this.userId = session.userId;
    this.userCache = session.takeInitialUser();
    cacheClient?.setSession(session.userId, session.privateKey ?? null, session.xwingPrivateKey);
    session.onTokenRefreshFailed(() => {
      this.fireLogoutOnce();
    });
  }

  // ── User ────────────────────────────────────────────────────────────────
  getUser(): User | null {
    if (this.userCache === null) {
      void this.fetchUser();
    }
    return this.userCache;
  }

  subscribeUser(cb: Subscriber<User | null>): { user: User | null; unsubscribe: () => void } {
    if (this.userCache === null) {
      void this.fetchUser();
    }
    this.userSubscribers.add(cb);
    return {
      user: this.userCache,
      unsubscribe: () => this.userSubscribers.delete(cb),
    };
  }

  async updateSettings(settings: UserSettings): Promise<UpdateSettingsResult> {
    const result = await api.updateUser(settings);
    await this.fetchUser(true);
    return {
      email_verification_required: result.email_verification_required,
      pending_email: result.pending_email,
      email_bounced: result.email_bounced,
    };
  }

  /** API-020: asks to change the email, after the current password or, with none, a passkey. */
  async changeEmail(email: string, currentPassword: string | null): Promise<UpdateSettingsResult> {
    if (currentPassword === null) {
      return this.updateSettings({ email, ...(await Session.passkeyCheck()) });
    }
    // The cached email is old if a change was confirmed in another tab, and the password proof is
    // made with that address's salt.
    const user = await api.getUser();
    const current_password_auth = await currentPasswordAuth(user.email, currentPassword);
    return this.updateSettings({ email, current_password_auth });
  }

  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    const user = await api.getUser(); // For the current email, as in changeEmail.
    const hadPrivateKey = this.session.privateKey != null;
    await this.session.changePassword(user.email, currentPassword, newPassword);
    // The key pairs are unchanged, so the cache only needs the keys if it never had them.
    if (!hadPrivateKey) {
      const { userId, privateKey, xwingPrivateKey } = this.session;
      cacheClient?.setSession(userId, privateKey, xwingPrivateKey);
    }
    // The private keys are now wrapped with the new password, so the cached user's copy is stale.
    await this.fetchUser(true);
  }

  /** WEB-061: gives an account with no password one, after one of its passkeys (API-050). */
  async addPassword(newPassword: string): Promise<void> {
    await this.session.addPassword(newPassword);
    await this.fetchUser(true);
  }

  /** WEB-078: adds a passkey after the current password or, with none, a passkey (API-085). */
  async addPasskey(currentPassword: string | null): Promise<void> {
    await this.session.addPasskey(
      currentPassword === null ? { passkey: true } : { currentPassword },
    );
    await this.fetchUser(true);
  }

  async renamePasskey(id: string, name: string): Promise<void> {
    await api.renamePasskey(id, name);
    await this.fetchUser(true);
  }

  /** The credential ID of the passkey this browser logged in with, if it used one (WEB-004). */
  get passkeyCredentialId(): string | null {
    return this.session.passkeyCredentialId ?? null;
  }

  /**
   * WEB-078: removes a passkey, which logs out other browsers (API-087). Removing the one this
   * browser logged in with takes away the key copy it opens, so it logs this browser out too.
   */
  async deletePasskey(passkey: { id: string; credential_id: string }): Promise<void> {
    await api.deletePasskey(passkey.id);
    if (passkey.credential_id === this.passkeyCredentialId) {
      await this.logout();
      return;
    }
    await this.fetchUser(true);
  }

  async deleteUser(confirmEmail: string): Promise<void> {
    await api.deleteUser(confirmEmail);
    this.userCache = null;
    notify(this.userSubscribers, null);
  }

  /** Fetches the user again after something outside this client changed them (WEB-077). */
  async refreshUser(): Promise<void> {
    await this.fetchUser(true);
  }

  private async fetchUser(force = false): Promise<User | null> {
    if (this.userFetchInFlight && !force) return this.userFetchInFlight;
    const p = (async () => {
      try {
        const user = await api.getUser();
        this.userCache = user;
        notify(this.userSubscribers, user);
        return user;
      } catch (err) {
        console.warn('[api-client] failed to fetch user', err);
        return null;
      } finally {
        this.userFetchInFlight = null;
      }
    })();
    this.userFetchInFlight = p;
    return p;
  }

  // ── Auth ─────────────────────────────────────────────────────────────────
  async logout(): Promise<void> {
    await this.session.logout();
    await cacheClient?.clearCache().catch(() => {});
    this.fireLogoutOnce();
  }

  // ── Partners ─────────────────────────────────────────────────────────────
  listWatchers(): WatcherPartner[] {
    if (this.watchersCache === null) {
      void this.fetchPartners();
    }
    return this.watchersCache ?? [];
  }

  subscribeWatchers(cb: Subscriber<WatcherPartner[]>): {
    watchers: WatcherPartner[];
    loaded: boolean;
    unsubscribe: () => void;
  } {
    if (this.watchersCache === null) {
      void this.fetchPartners();
    }
    this.watchersSubscribers.add(cb);
    return {
      watchers: this.watchersCache ?? [],
      loaded: this.watchersCache !== null,
      unsubscribe: () => this.watchersSubscribers.delete(cb),
    };
  }

  listWatchings(): WatchingPartner[] {
    if (this.watchingsCache === null) {
      void this.fetchPartners();
    }
    return this.watchingsCache ?? [];
  }

  subscribeWatchings(cb: Subscriber<WatchingPartner[]>): {
    watchings: WatchingPartner[];
    loaded: boolean;
    unsubscribe: () => void;
  } {
    if (this.watchingsCache === null) {
      void this.fetchPartners();
    }
    this.watchingsSubscribers.add(cb);
    return {
      watchings: this.watchingsCache ?? [],
      loaded: this.watchingsCache !== null,
      unsubscribe: () => this.watchingsSubscribers.delete(cb),
    };
  }

  /**
   * Refetch watchers and watchings in the background. Like `refreshDevices`,
   * the cached lists stay in place until the new ones arrive.
   */
  refreshPartners(): Promise<PartnerRelationships | null> {
    return this.fetchPartners();
  }

  // `replaceId` resends: the server swaps that unaccepted invite for the new one.
  async invitePartner(email: string, replaceId?: string): Promise<CreatePartnerResponse['status']> {
    const { status } = await api.invitePartner(email, replaceId);
    await this.fetchPartners(true);
    return status;
  }

  async acceptInvite(inviteToken: string): Promise<void> {
    await api.acceptPartnerInvite(inviteToken);
    await this.fetchPartners(true);
    await this.fetchDevices(true);
  }

  async removeWatcher(id: string): Promise<void> {
    await api.deleteWatcher(id);
    await this.fetchPartners(true);
    await this.fetchDevices(true);
  }

  async stopWatching(id: string): Promise<void> {
    await api.deleteWatching(id);
    await this.fetchPartners(true);
    await this.fetchDevices(true);
  }

  private async fetchPartners(force = false): Promise<PartnerRelationships | null> {
    if (this.partnersFetchInFlight && !force) return this.partnersFetchInFlight;
    const p = (async () => {
      try {
        const result = await api.getPartners();
        this.watchersCache = result.watchers;
        this.watchingsCache = result.watching;
        notify(this.watchersSubscribers, result.watchers);
        notify(this.watchingsSubscribers, result.watching);
        return result;
      } catch (err) {
        console.warn('[api-client] failed to fetch partners', err);
        return null;
      } finally {
        this.partnersFetchInFlight = null;
      }
    })();
    this.partnersFetchInFlight = p;
    return p;
  }

  // ── Devices ─────────────────────────────────────────────────────────────
  listDevices(): Device[] {
    if (this.devicesCache === null) {
      void this.fetchDevices();
    }
    return this.devicesCache ?? [];
  }

  subscribeDevices(cb: Subscriber<Device[]>): {
    devices: Device[];
    loaded: boolean;
    unsubscribe: () => void;
  } {
    if (this.devicesCache === null) {
      void this.fetchDevices();
    }
    this.devicesSubscribers.add(cb);
    return {
      devices: this.devicesCache ?? [],
      loaded: this.devicesCache !== null,
      unsubscribe: () => this.devicesSubscribers.delete(cb),
    };
  }

  /**
   * Refetch devices in the background. The cached list stays in place (and
   * `loaded` stays true) until the new one arrives, so callers keep rendering
   * the old copy instead of flashing a loading state.
   */
  refreshDevices(): Promise<Device[] | null> {
    return this.fetchDevices();
  }

  async updateDevice(
    id: string,
    patch: { name?: string; dns_filter_disabled?: boolean },
  ): Promise<void> {
    await api.patchDevice(id, patch);
    await this.fetchDevices(true);
  }

  async removeDevice(id: string): Promise<void> {
    await api.deleteDevice(id);
    cacheClient
      ?.deleteDeviceData(this.userId, id)
      .catch((err) => console.warn('[api-client] failed to wipe device data from cache', err));
    await this.fetchDevices(true);
  }

  private async fetchDevices(force = false): Promise<Device[] | null> {
    if (this.devicesFetchInFlight && !force) return this.devicesFetchInFlight;
    const p = (async () => {
      try {
        const devices = await api.getDevices();
        this.devicesCache = devices;
        notify(this.devicesSubscribers, devices);
        return devices;
      } catch (err) {
        console.warn('[api-client] failed to fetch devices', err);
        return null;
      } finally {
        this.devicesFetchInFlight = null;
      }
    })();
    this.devicesFetchInFlight = p;
    return p;
  }

  // ── Locked passwords ────────────────────────────────────────────────────
  listPasswords(): LockedPassword[] {
    if (this.passwordsCache === null) {
      void this.fetchPasswords();
    }
    return this.passwordsCache ?? [];
  }

  subscribePasswords(cb: Subscriber<LockedPassword[]>): {
    passwords: LockedPassword[];
    loaded: boolean;
    unsubscribe: () => void;
  } {
    if (this.passwordsCache === null) {
      void this.fetchPasswords();
    }
    this.passwordsSubscribers.add(cb);
    return {
      passwords: this.passwordsCache ?? [],
      loaded: this.passwordsCache !== null,
      unsubscribe: () => this.passwordsSubscribers.delete(cb),
    };
  }

  async createPassword(label: string, wrappedValue: string, suite: KeySuite): Promise<void> {
    await api.createLockedPassword({ label, wrapped_value: wrappedValue, suite });
    await this.fetchPasswords(true);
  }

  async revealPassword(id: string): Promise<RevealLockedPasswordResponse> {
    const result = await api.revealLockedPassword(id);
    await this.fetchPasswords(true);
    return result;
  }

  async removePassword(id: string): Promise<void> {
    await api.deleteLockedPassword(id);
    await this.fetchPasswords(true);
  }

  async restorePassword(id: string): Promise<void> {
    await api.restoreLockedPassword(id);
    await this.fetchPasswords(true);
  }

  async permanentlyDeletePassword(id: string): Promise<void> {
    await api.permanentlyDeleteLockedPassword(id);
    await this.fetchPasswords(true);
  }

  private async fetchPasswords(force = false): Promise<LockedPassword[] | null> {
    if (this.passwordsFetchInFlight && !force) return this.passwordsFetchInFlight;
    const p = (async () => {
      try {
        const passwords = await api.getLockedPasswords();
        this.passwordsCache = passwords;
        notify(this.passwordsSubscribers, passwords);
        return passwords;
      } catch (err) {
        console.warn('[api-client] failed to fetch locked passwords', err);
        return null;
      } finally {
        this.passwordsFetchInFlight = null;
      }
    })();
    this.passwordsFetchInFlight = p;
    return p;
  }

  // ── Logs ────────────────────────────────────────────────────────────────
  queryLogs(query: LogQuery, cb?: (result: LogQueryResult) => void): LogQueryResult {
    if (cb) {
      // Updates come in three flavours: a `replace` snapshot (cached fast-path, then the
      // final complete result), an `append` delta (logs decrypted in the last interval), and
      // counts-only progress ticks (no logs). Retain the running set so every update — even
      // counts-only — can re-emit a complete LogQueryResult.
      let lastLogs: FeedLog[] = [];
      cacheClient?.cacheQuery(
        {
          userId: query.userId,
          deviceId: query.deviceId,
          startTime: query.startTime,
          endTime: query.endTime,
        },
        (update) => {
          if (update.logs) {
            lastLogs = update.replace ? update.logs : mergeLogs(lastLogs, update.logs);
          }
          cb({
            logs: lastLogs,
            complete: update.done,
            processed: update.processed,
            total: update.total,
            ...(update.error ? { error: update.error } : {}),
          });
        },
      );
    }
    return { logs: [], complete: false, processed: 0, total: 0 };
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────
  onLogout(cb: () => void): () => void {
    this.logoutSubscribers.add(cb);
    return () => this.logoutSubscribers.delete(cb);
  }

  private fireLogoutOnce() {
    if (this.loggedOut) return;
    this.loggedOut = true;
    for (const cb of this.logoutSubscribers) {
      try {
        cb();
      } catch (err) {
        console.error('[api-client] logout subscriber threw', err);
      }
    }
  }
}

export type { Batch };
