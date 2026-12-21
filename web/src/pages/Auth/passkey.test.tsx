import { render, screen, waitFor } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { LocationProvider } from 'preact-iso';
import { ToastProvider } from '@virtueinitiative/shared-web';
import { CURRENT_API_VERSION } from '@virtueinitiative/shared-web/api-version';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { server } from '../../mocks/server';
import { FakeWebAuthn, creationOptions, requestOptions } from '../../mocks/webauthn';
import { Auth } from './index';

vi.mock('../../utils/cache/client', () => ({
  cacheClient: { clearCache: vi.fn(async () => {}), setSession: vi.fn() },
}));

const BASE = `http://localhost:8787/${CURRENT_API_VERSION}`;

function renderAuth(mode: 'login' | 'signup') {
  return render(
    <LocationProvider>
      <ToastProvider>
        <Auth mode={mode} />
      </ToastProvider>
    </LocationProvider>,
  );
}

let requests: { path: string; body: Record<string, unknown> }[];

beforeEach(() => {
  requests = [];
  localStorage.clear();
  window.history.pushState({}, '', '/');
  server.use(
    http.post(`${BASE}/passkey/challenge`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      requests.push({ path: '/passkey/challenge', body });
      return HttpResponse.json({
        options: body.purpose === 'signup' ? creationOptions() : requestOptions(),
      });
    }),
    http.post(`${BASE}/login`, async ({ request }) => {
      requests.push({ path: '/login', body: (await request.json()) as Record<string, unknown> });
      return HttpResponse.json(
        { code: 'invalid_credentials', error: 'Stop here.' },
        { status: 401 },
      );
    }),
    http.post(`${BASE}/signup`, async ({ request }) => {
      requests.push({ path: '/signup', body: (await request.json()) as Record<string, unknown> });
      return HttpResponse.json({ code: 'x', error: 'Stop here.' }, { status: 400 });
    }),
  );
});

afterEach(() => FakeWebAuthn.uninstall());

const sent = (path: string) => requests.filter((r) => r.path === path).map((r) => r.body);

describe('Logging in with a passkey (WEB-029)', () => {
  it('offers a passkey only where the browser has WebAuthn (WEB-029)', async () => {
    renderAuth('login');
    // No WebAuthn here until a fake is installed.
    await waitFor(() =>
      expect(screen.getByPlaceholderText('Enter your password')).toBeInTheDocument(),
    );
    expect(screen.queryByRole('button', { name: /log in with a passkey/i })).toBeNull();
  });

  it('sends the passkey with no email (WEB-029)', async () => {
    const webauthn = new FakeWebAuthn().install();
    webauthn.passkeys.push({
      id: new Uint8Array(16).fill(7),
      secret: new Uint8Array(32).fill(1),
      userId: new Uint8Array(16).buffer,
    });
    const user = userEvent.setup();
    renderAuth('login');
    await user.click(await screen.findByRole('button', { name: /log in with a passkey/i }));
    await waitFor(() => expect(sent('/login')).toHaveLength(1));
    expect(sent('/login')[0]).toHaveProperty('passkey.credential');
    expect(sent('/login')[0]).not.toHaveProperty('email');
    expect(await screen.findByText('Stop here.')).toBeInTheDocument();
  });

  it('says nothing when the user closes the passkey prompt (WEB-029)', async () => {
    const webauthn = new FakeWebAuthn().install();
    webauthn.cancelNext = true;
    const user = userEvent.setup();
    renderAuth('login');
    await user.click(await screen.findByRole('button', { name: /log in with a passkey/i }));
    await waitFor(() => expect(webauthn.calls).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /log in with a passkey/i })).toBeEnabled(),
    );
    // Only the page's standing note, no error.
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual([
      expect.stringContaining('still being tested'),
    ]);
    expect(sent('/login')).toEqual([]);
  });

  it('does not sign in, and says why, when the passkey gives no PRF output (WEB-029)', async () => {
    const webauthn = new FakeWebAuthn({ prf: 'never' }).install();
    webauthn.passkeys.push({
      id: new Uint8Array(16).fill(7),
      secret: new Uint8Array(32).fill(1),
      userId: new Uint8Array(16).buffer,
    });
    const user = userEvent.setup();
    renderAuth('login');
    await user.click(await screen.findByRole('button', { name: /log in with a passkey/i }));
    expect(
      await screen.findByText(
        "This passkey can't unlock your account in this browser. Log in with your password instead.",
      ),
    ).toBeInTheDocument();
    expect(sent('/login')).toEqual([]);
  });
});

describe('Signing up with a passkey (WEB-030)', () => {
  async function acceptTerms(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByPlaceholderText('you@example.com'), 'new@example.com');
    await user.click(screen.getByRole('checkbox', { name: /terms of use/i }));
  }

  it('starts with a passkey, and offers a password instead (WEB-030)', async () => {
    new FakeWebAuthn().install();
    const user = userEvent.setup();
    renderAuth('signup');
    const instead = await screen.findByRole('button', { name: /use a password instead/i });
    expect(screen.queryByPlaceholderText('Choose a password')).toBeNull();
    await user.click(instead);
    expect(screen.getByPlaceholderText('Choose a password')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Retype your password')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /use a passkey instead/i }));
    expect(screen.queryByPlaceholderText('Choose a password')).toBeNull();
  });

  it('starts with a password where the browser says it lacks PRF (WEB-030)', async () => {
    new FakeWebAuthn({ prfCapability: false }).install();
    renderAuth('signup');
    expect(await screen.findByPlaceholderText('Choose a password')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /use a password instead/i })).toBeNull();
  });

  it('creates the account with the passkey and no password (WEB-030)', async () => {
    new FakeWebAuthn().install();
    const user = userEvent.setup();
    renderAuth('signup');
    await screen.findByRole('button', { name: /use a password instead/i });
    await acceptTerms(user);
    await user.click(screen.getByRole('button', { name: /create account/i }));
    await waitFor(() => expect(sent('/signup')).toHaveLength(1));
    expect(sent('/passkey/challenge')[0]).toMatchObject({
      purpose: 'signup',
      email: 'new@example.com',
    });
    const [body] = sent('/signup');
    expect(body).toHaveProperty('passkey.credential');
    expect(body).not.toHaveProperty('password_auth');
    expect(await screen.findByText('Stop here.')).toBeInTheDocument();
  });

  it('switches to a password, sending nothing, when the passkey gives no PRF output (WEB-030)', async () => {
    new FakeWebAuthn({ prf: 'never' }).install();
    const user = userEvent.setup();
    renderAuth('signup');
    await screen.findByRole('button', { name: /use a password instead/i });
    await acceptTerms(user);
    await user.click(screen.getByRole('button', { name: /create account/i }));
    expect(
      await screen.findByText("This passkey can't unlock your account. Use a password instead."),
    ).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Choose a password')).toBeInTheDocument();
    expect(sent('/signup')).toEqual([]);
  });
});
