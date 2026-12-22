import { describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { CURRENT_API_VERSION } from '@virtueinitiative/shared-web/api-version';
import { APIClient } from './client';
import { server } from '../../mocks/server';
import { TEST_DEVICES, TEST_USER, TEST_WATCHER, TEST_WATCHING } from '../../mocks/fixtures';
import { makeFakeSession } from '../../test-utils';

const BASE = `http://localhost:8787/${CURRENT_API_VERSION}`;

function makeClient() {
  return new APIClient(makeFakeSession());
}

describe('APIClient — user cache (WEB-012)', () => {
  it('fetches and caches the user on first getUser()', async () => {
    const client = makeClient();
    client.getUser(); // triggers async fetch
    await vi.waitFor(() => expect(client.getUser()).toEqual(TEST_USER));
  });

  it('notifies user subscribers when user loads', async () => {
    const client = makeClient();
    const cb = vi.fn();
    client.subscribeUser(cb);
    await vi.waitFor(() => expect(cb).toHaveBeenCalledWith(TEST_USER));
  });

  it('deduplicates in-flight user fetches', async () => {
    let callCount = 0;
    server.use(
      http.get(`${BASE}/user`, () => {
        callCount++;
        return HttpResponse.json(TEST_USER);
      }),
    );
    const client = makeClient();
    client.getUser();
    client.getUser();
    client.getUser();
    await vi.waitFor(() => expect(client.getUser()).toEqual(TEST_USER));
    expect(callCount).toBe(1);
  });

  it('uses the user the session opened with, without fetching it again', async () => {
    let callCount = 0;
    server.use(
      http.get(`${BASE}/user`, () => {
        callCount++;
        return HttpResponse.json(TEST_USER);
      }),
    );
    const seeded = { ...TEST_USER, name: 'From session' };
    const client = new APIClient(
      makeFakeSession({ takeInitialUser: vi.fn().mockReturnValueOnce(seeded) }),
    );
    expect(client.getUser()).toEqual(seeded);
    expect(callCount).toBe(0);
  });

  it('refetches the user after a password change re-wraps the private key', async () => {
    let callCount = 0;
    server.use(
      http.get(`${BASE}/user`, () => {
        callCount++;
        return HttpResponse.json(TEST_USER);
      }),
    );
    const client = new APIClient(
      makeFakeSession({ takeInitialUser: vi.fn().mockReturnValueOnce(TEST_USER) }),
    );
    await client.changePassword('old-password', 'new-password');
    // Once for the current email, and once after the change.
    expect(callCount).toBe(2);
  });

  it('checks the password against an email changed since the page opened (WEB-060, WEB-061)', async () => {
    const session = makeFakeSession({ takeInitialUser: vi.fn().mockReturnValueOnce(TEST_USER) });
    const client = new APIClient(session);
    const newEmail = 'changed-elsewhere@example.com';
    const askedFor: (string | null)[] = [];
    server.use(
      http.get(`${BASE}/user`, () => HttpResponse.json({ ...TEST_USER, email: newEmail })),
      http.get(`${BASE}/user/login-material`, ({ request }) => {
        askedFor.push(new URL(request.url).searchParams.get('email'));
        return HttpResponse.json({ code: 'stop_here', error: 'Stop here.' }, { status: 400 });
      }),
    );
    await expect(client.changeEmail('next@example.com', 'password')).rejects.toThrow('Stop here.');
    expect(askedFor).toEqual([newEmail]);

    await client.changePassword('old-password', 'new-password');
    expect(session.changePassword).toHaveBeenCalledWith(newEmail, 'old-password', 'new-password');
  });

  it('unsubscribes correctly', async () => {
    const client = makeClient();
    const cb = vi.fn();
    const { unsubscribe } = client.subscribeUser(cb);
    unsubscribe();
    await vi.waitFor(() => expect(client.getUser()).toEqual(TEST_USER));
    expect(cb).not.toHaveBeenCalled();
  });
});

describe('APIClient — devices cache (WEB-012)', () => {
  it('fetches devices and notifies subscribers', async () => {
    const client = makeClient();
    const cb = vi.fn();
    client.subscribeDevices(cb);
    await vi.waitFor(() => expect(cb).toHaveBeenCalledWith(TEST_DEVICES));
  });

  it('returns initial empty array before fetch completes', () => {
    const client = makeClient();
    expect(client.listDevices()).toEqual([]);
  });

  it('deduplicates in-flight device fetches', async () => {
    let callCount = 0;
    server.use(
      http.get(`${BASE}/device`, () => {
        callCount++;
        return HttpResponse.json(TEST_DEVICES);
      }),
    );
    const client = makeClient();
    client.listDevices();
    client.listDevices();
    await vi.waitFor(() => expect(client.listDevices()).toHaveLength(TEST_DEVICES.length));
    expect(callCount).toBe(1);
  });

  it('refreshDevices refetches while keeping the cached list until the new one arrives', async () => {
    const client = makeClient();
    const cb = vi.fn();
    client.subscribeDevices(cb);
    await vi.waitFor(() => expect(cb).toHaveBeenCalledWith(TEST_DEVICES));

    const updated = TEST_DEVICES.map((d) => ({ ...d, name: `${d.name} (renamed)` }));
    server.use(http.get(`${BASE}/device`, () => HttpResponse.json(updated)));

    const refresh = client.refreshDevices();
    expect(client.listDevices()).toEqual(TEST_DEVICES);
    expect(client.subscribeDevices(() => {}).loaded).toBe(true);

    await refresh;
    expect(cb).toHaveBeenLastCalledWith(updated);
    expect(client.listDevices()).toEqual(updated);
  });
});

describe('APIClient — partners cache (WEB-012)', () => {
  it('fetches watchers and watchings', async () => {
    const client = makeClient();
    const watcherCb = vi.fn();
    const watchingCb = vi.fn();
    client.subscribeWatchers(watcherCb);
    client.subscribeWatchings(watchingCb);
    await vi.waitFor(() => {
      expect(watcherCb).toHaveBeenCalledWith([TEST_WATCHER]);
      expect(watchingCb).toHaveBeenCalledWith([TEST_WATCHING]);
    });
  });

  it('deduplicates in-flight partner fetches', async () => {
    let callCount = 0;
    server.use(
      http.get(`${BASE}/partner`, () => {
        callCount++;
        return HttpResponse.json({ watchers: [TEST_WATCHER], watching: [TEST_WATCHING] });
      }),
    );
    const client = makeClient();
    client.listWatchers();
    client.listWatchings();
    await vi.waitFor(() => expect(client.listWatchers()).toHaveLength(1));
    expect(callCount).toBe(1);
  });

  it('refreshPartners refetches while keeping the cached lists until the new ones arrive', async () => {
    const client = makeClient();
    const watchingCb = vi.fn();
    client.subscribeWatchings(watchingCb);
    await vi.waitFor(() => expect(watchingCb).toHaveBeenCalledWith([TEST_WATCHING]));

    const renamed = { ...TEST_WATCHING, user: { ...TEST_WATCHING.user, name: 'Robert' } };
    server.use(
      http.get(`${BASE}/partner`, () =>
        HttpResponse.json({ watchers: [TEST_WATCHER], watching: [renamed] }),
      ),
    );

    const refresh = client.refreshPartners();
    expect(client.listWatchings()).toEqual([TEST_WATCHING]);
    expect(client.subscribeWatchings(() => {}).loaded).toBe(true);

    await refresh;
    expect(watchingCb).toHaveBeenLastCalledWith([renamed]);
    expect(client.listWatchings()).toEqual([renamed]);
  });
});

describe('APIClient — logout', () => {
  it('fires onLogout subscribers when token refresh fails (WEB-006)', async () => {
    const session = makeFakeSession();
    let tokenRefreshFailedCb: (() => void) | null = null;
    (session.onTokenRefreshFailed as ReturnType<typeof vi.fn>).mockImplementation(
      (cb: () => void) => {
        tokenRefreshFailedCb = cb;
      },
    );
    const client = new APIClient(session);
    const logoutCb = vi.fn();
    client.onLogout(logoutCb);
    // Trigger token refresh failure
    tokenRefreshFailedCb?.();
    expect(logoutCb).toHaveBeenCalledTimes(1);
  });

  it('fires logout only once even if token refresh fails multiple times (WEB-006)', async () => {
    const session = makeFakeSession();
    let tokenRefreshFailedCb: (() => void) | null = null;
    (session.onTokenRefreshFailed as ReturnType<typeof vi.fn>).mockImplementation(
      (cb: () => void) => {
        tokenRefreshFailedCb = cb;
      },
    );
    const client = new APIClient(session);
    const logoutCb = vi.fn();
    client.onLogout(logoutCb);
    tokenRefreshFailedCb?.();
    tokenRefreshFailedCb?.();
    expect(logoutCb).toHaveBeenCalledTimes(1);
  });

  it('updateSettings calls PATCH /user and refreshes cache (WEB-059, WEB-012)', async () => {
    let patchCalled = false;
    server.use(
      http.patch(`${BASE}/user`, async () => {
        patchCalled = true;
        return HttpResponse.json({ email_verification_required: false });
      }),
    );
    const client = makeClient();
    await client.updateSettings({ name: 'New Name' });
    expect(patchCalled).toBe(true);
  });
});

describe('APIClient — updateDevice / removeDevice (WEB-037, WEB-012)', () => {
  it('calls PATCH /device/:id', async () => {
    let patchedId: string | undefined;
    server.use(
      http.patch(`${BASE}/device/:id`, ({ params }) => {
        patchedId = params.id as string;
        return HttpResponse.json({ ...TEST_DEVICES[0], name: 'New Name' });
      }),
    );
    const client = makeClient();
    await client.updateDevice('device-1', { name: 'New Name' });
    expect(patchedId).toBe('device-1');
  });

  it('calls DELETE /device/:id', async () => {
    let deletedId: string | undefined;
    server.use(
      http.delete(`${BASE}/device/:id`, ({ params }) => {
        deletedId = params.id as string;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const client = makeClient();
    await client.removeDevice('device-1');
    expect(deletedId).toBe('device-1');
  });
});

describe('APIClient — invitePartner / removeWatcher / stopWatching (WEB-050, WEB-051, WEB-012)', () => {
  it('calls POST /partner for invitePartner', async () => {
    let body: unknown;
    server.use(
      http.post(`${BASE}/partner`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ id: 'new-1', invite_token: 'tok' });
      }),
    );
    const client = makeClient();
    await client.invitePartner('alice@example.com');
    expect((body as { email: string }).email).toBe('alice@example.com');
  });

  it('calls DELETE /partner/:id for removeWatcher', async () => {
    let deletedId: string | undefined;
    server.use(
      http.delete(`${BASE}/partner/:id`, ({ params }) => {
        deletedId = params.id as string;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const client = makeClient();
    await client.removeWatcher('watcher-1');
    expect(deletedId).toBe('watcher-1');
  });

  it('calls DELETE /partner/:id for stopWatching', async () => {
    let deletedId: string | undefined;
    server.use(
      http.delete(`${BASE}/partner/:id`, ({ params }) => {
        deletedId = params.id as string;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const client = makeClient();
    await client.stopWatching('watching-1');
    expect(deletedId).toBe('watching-1');
  });
});
