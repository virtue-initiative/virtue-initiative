import { screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { CURRENT_API_VERSION } from '@virtueinitiative/shared-web/api-version';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { server } from '../../mocks/server';
import { TEST_USER } from '../../mocks/fixtures';
import { FakeWebAuthn } from '../../mocks/webauthn';
import { makeFakeSession, renderWithClient } from '../../test-utils';
import type { Passkey } from '../../utils/api/api';
import { Session } from '../../utils/api/session';
import { PasskeyAlreadyAdded, PasskeyCancelled, PasskeyWithoutPrf } from '../../utils/passkey';
import { Settings } from './index';

vi.mock('../../utils/cache/client', () => ({
  cacheClient: {
    setSession: vi.fn(),
    clearCache: vi.fn(() => Promise.resolve()),
    resetCache: vi.fn(() => Promise.resolve()),
    getDecryptionStats: vi.fn(),
  },
}));

const BASE = `http://localhost:8787/${CURRENT_API_VERSION}`;

function passkey(overrides: Partial<Passkey> = {}): Passkey {
  return {
    id: 'pk-1',
    credential_id: 'cred-1',
    name: 'iCloud Keychain',
    created_at: Date.UTC(2026, 11, 1),
    last_used_at: null,
    backed_up: true,
    encrypted_priv_key: 'AAAA',
    encrypted_xwing_priv_key: 'BBBB',
    ...overrides,
  };
}

describe('Settings: change email with no password (WEB-060)', () => {
  async function verifyNewEmail() {
    serveUser({ has_password: false, passkeys: [passkey()] });
    const user = userEvent.setup();
    renderWithClient(<Settings />);
    const field = await screen.findByPlaceholderText('you@example.com');
    await waitFor(() => expect(field).toHaveValue(TEST_USER.email));
    await user.clear(field);
    await user.type(field, 'new@example.com');
    const form = within(field.closest('form')!);
    expect(form.getByText('Your browser will ask for one of your passkeys.')).toBeInTheDocument();
    expect(form.queryByLabelText('Current password')).toBeNull();
    await user.click(form.getByRole('button', { name: 'Verify' }));
    return form;
  }

  afterEach(() => vi.restoreAllMocks());

  it('asks for a passkey and sends its check (WEB-060, API-020)', async () => {
    const check = { passkey_check: { credential: { id: 'cred-1' } } };
    vi.spyOn(Session, 'passkeyCheck').mockResolvedValue(check as never);
    let body: unknown;
    server.use(
      http.patch(`${BASE}/user`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({
          ok: true,
          email_verification_required: true,
          pending_email: 'new@example.com',
        });
      }),
    );
    await verifyNewEmail();
    expect(await screen.findByText(/We sent a verification link to/)).toBeInTheDocument();
    expect(body).toEqual({ email: 'new@example.com', ...check });
  });

  it('shows and sends nothing when the user closes the passkey prompt (WEB-060)', async () => {
    const check = vi.spyOn(Session, 'passkeyCheck').mockRejectedValue(new PasskeyCancelled());
    const patched = vi.fn();
    server.use(http.patch(`${BASE}/user`, () => (patched(), HttpResponse.json({ ok: true }))));
    const form = await verifyNewEmail();
    await waitFor(() => expect(check).toHaveBeenCalled());
    await waitFor(() => expect(form.getByRole('button', { name: 'Verify' })).toBeEnabled());
    expect(form.queryByRole('alert')).toBeNull();
    expect(patched).not.toHaveBeenCalled();
  });
});

function serveUser(fields: { has_password: boolean; passkeys: Passkey[] }) {
  server.use(http.get(`${BASE}/user`, () => HttpResponse.json({ ...TEST_USER, ...fields })));
}

afterEach(() => FakeWebAuthn.uninstall());

// jsdom's dialog has no accessible name, so find it by its heading.
const dialogOf = (title: string) => screen.getByRole('heading', { name: title }).closest('dialog')!;

const section = async () =>
  within((await screen.findByRole('heading', { name: 'Passkeys' })).closest('.settings-section')!);

describe('Settings — passkeys (WEB-078)', () => {
  it('lists each passkey with when it was added and used, and whether it syncs (WEB-078)', async () => {
    serveUser({
      has_password: true,
      passkeys: [
        passkey(),
        passkey({
          id: 'pk-2',
          name: 'YubiKey',
          backed_up: false,
          last_used_at: Date.UTC(2026, 11, 10),
        }),
      ],
    });
    renderWithClient(<Settings />);
    const list = await section();
    expect(await list.findByText('iCloud Keychain')).toBeInTheDocument();
    expect(list.getByText(/Never used\. Synced\./)).toBeInTheDocument();
    expect(list.getByText('YubiKey')).toBeInTheDocument();
    expect(list.getByText(/Last used .*\.$/)).toBeInTheDocument();
  });

  it('keeps the only way in: Remove is disabled with a note (WEB-078, API-087)', async () => {
    serveUser({ has_password: false, passkeys: [passkey()] });
    renderWithClient(<Settings />);
    const list = await section();
    expect(await list.findByRole('button', { name: 'Remove' })).toBeDisabled();
    expect(list.getByText(/only way into your account/)).toBeInTheDocument();
  });

  it('asks before removing, then removes it (WEB-078, WEB-020)', async () => {
    serveUser({ has_password: true, passkeys: [passkey()] });
    let deleted: string | undefined;
    server.use(
      http.delete(`${BASE}/passkey/:id`, ({ params }) => {
        deleted = params.id as string;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    renderWithClient(<Settings />);
    await user.click(await (await section()).findByRole('button', { name: 'Remove' }));
    const dialog = dialogOf('Remove passkey');
    expect(
      within(dialog).getByText(/Other browsers signed in to your account are logged out/),
    ).toBeInTheDocument();
    expect(deleted).toBeUndefined();
    await user.click(within(dialog).getByRole('button', { name: 'Remove passkey' }));
    await waitFor(() => expect(deleted).toBe('pk-1'));
  });

  it('logs this browser out after removing the passkey it logged in with, and says so first (WEB-078)', async () => {
    serveUser({ has_password: true, passkeys: [passkey()] });
    let deleted = false;
    let loggedOut = false;
    server.use(
      http.delete(`${BASE}/passkey/:id`, () => {
        deleted = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const logout = vi.fn(async () => {
      loggedOut = true;
    });
    const user = userEvent.setup();
    renderWithClient(
      <Settings />,
      undefined,
      makeFakeSession({ passkeyCredentialId: 'cred-1', logout }),
    );
    await user.click(await (await section()).findByRole('button', { name: 'Remove' }));
    const dialog = dialogOf('Remove passkey');
    expect(within(dialog).getByText(/This browser logged in with it/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Remove passkey' }));
    await waitFor(() => expect(loggedOut).toBe(true));
    expect(deleted).toBe(true);
  });

  it('keeps this browser signed in after removing a passkey it did not log in with (WEB-078)', async () => {
    serveUser({ has_password: true, passkeys: [passkey()] });
    server.use(http.delete(`${BASE}/passkey/:id`, () => new HttpResponse(null, { status: 204 })));
    const logout = vi.fn(async () => {});
    const user = userEvent.setup();
    renderWithClient(
      <Settings />,
      undefined,
      makeFakeSession({ passkeyCredentialId: 'another', logout }),
    );
    await user.click(await (await section()).findByRole('button', { name: 'Remove' }));
    const dialog = dialogOf('Remove passkey');
    expect(within(dialog).queryByText(/This browser logged in with it/)).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Remove passkey' }));
    expect(await screen.findByText('The passkey was removed.')).toBeInTheDocument();
    expect(logout).not.toHaveBeenCalled();
  });

  it('renames a passkey (WEB-078, API-086)', async () => {
    serveUser({ has_password: true, passkeys: [passkey()] });
    let body: unknown;
    server.use(
      http.patch(`${BASE}/passkey/:id`, async ({ request }) => {
        body = await request.json();
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    renderWithClient(<Settings />);
    await user.click(await (await section()).findByRole('button', { name: 'Rename' }));
    const dialog = dialogOf('Rename passkey');
    const input = within(dialog).getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'Work laptop');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(body).toEqual({ name: 'Work laptop' }));
  });

  it('asks for the current password before adding a passkey (WEB-078, API-085)', async () => {
    new FakeWebAuthn().install();
    serveUser({ has_password: true, passkeys: [] });
    const addPasskey = vi.fn().mockResolvedValue({});
    const user = userEvent.setup();
    renderWithClient(<Settings />, undefined, makeFakeSession({ addPasskey }));
    await user.click(await (await section()).findByRole('button', { name: 'Add a passkey' }));
    const dialog = dialogOf('Add a passkey');
    await user.type(within(dialog).getByLabelText('Current password'), 'my password');
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));
    await waitFor(() =>
      expect(addPasskey).toHaveBeenCalledWith({
        email: TEST_USER.email,
        currentPassword: 'my password',
      }),
    );
  });

  it('adds a passkey after another passkey on an account with no password (WEB-078)', async () => {
    new FakeWebAuthn().install();
    serveUser({ has_password: false, passkeys: [passkey()] });
    const addPasskey = vi.fn().mockResolvedValue({});
    const user = userEvent.setup();
    renderWithClient(<Settings />, undefined, makeFakeSession({ addPasskey }));
    await user.click(await (await section()).findByRole('button', { name: 'Add a passkey' }));
    await waitFor(() => expect(addPasskey).toHaveBeenCalledWith({ passkey: true }));
    expect(await screen.findByText('Your passkey was added.')).toBeInTheDocument();
  });

  it.each([
    [
      new PasskeyWithoutPrf('cred-2'),
      "This passkey can't unlock your account, so it was not added.",
    ],
    [new PasskeyAlreadyAdded(), 'This passkey is already on your account.'],
  ])('says why a passkey was not added: %s (WEB-078)', async (error, message) => {
    new FakeWebAuthn().install();
    serveUser({ has_password: false, passkeys: [passkey()] });
    const addPasskey = vi.fn().mockRejectedValue(error);
    const user = userEvent.setup();
    renderWithClient(<Settings />, undefined, makeFakeSession({ addPasskey }));
    await user.click(await (await section()).findByRole('button', { name: 'Add a passkey' }));
    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  it('shows nothing when the user closes the passkey prompt while adding (WEB-078)', async () => {
    new FakeWebAuthn().install();
    serveUser({ has_password: false, passkeys: [passkey()] });
    const addPasskey = vi.fn().mockRejectedValue(new PasskeyCancelled());
    const user = userEvent.setup();
    renderWithClient(<Settings />, undefined, makeFakeSession({ addPasskey }));
    const list = await section();
    await user.click(await list.findByRole('button', { name: 'Add a passkey' }));
    await waitFor(() => expect(addPasskey).toHaveBeenCalled());
    await waitFor(() => expect(list.getByRole('button', { name: 'Add a passkey' })).toBeEnabled());
    expect(list.queryByRole('alert')).toBeNull();
  });

  it('disables adding where the browser lacks WebAuthn, and says why (WEB-078)', async () => {
    serveUser({ has_password: true, passkeys: [] });
    renderWithClient(<Settings />);
    const list = await section();
    await waitFor(() =>
      expect(list.getByText(/This browser can't make a passkey/)).toBeInTheDocument(),
    );
    expect(list.getByRole('button', { name: 'Add a passkey' })).toBeDisabled();
  });
});

describe('Settings — add a password (WEB-061)', () => {
  it('asks only for a new password on an account with none, then adds it (WEB-061)', async () => {
    serveUser({ has_password: false, passkeys: [passkey()] });
    const addPassword = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderWithClient(<Settings />, undefined, makeFakeSession({ addPassword }));
    const heading = await screen.findByRole('heading', { name: 'Add a password' });
    const card = within(heading.closest('.settings-section')!);
    expect(card.queryByLabelText('Current password')).toBeNull();
    await user.type(card.getByLabelText('New password'), 'a long new password');
    await user.type(card.getByLabelText('Confirm new password'), 'a long new password');
    await user.click(card.getByRole('button', { name: 'Add password' }));
    await waitFor(() => expect(addPassword).toHaveBeenCalledWith('a long new password'));
    expect(await screen.findByText('Your password was added.')).toBeInTheDocument();
  });
});
