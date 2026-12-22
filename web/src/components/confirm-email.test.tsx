import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { CURRENT_API_VERSION } from '@virtueinitiative/shared-web/api-version';
import { server } from '../mocks/server';
import { TEST_USER } from '../mocks/fixtures';
import { renderWithClient } from '../test-utils';
import { ConfirmEmailReminder } from './ConfirmEmail';

const API = `http://localhost:8787/${CURRENT_API_VERSION}`;
const HOUR_MS = 60 * 60 * 1000;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState({}, '', '/');
});

function show(fields: Partial<typeof TEST_USER>, path = '/') {
  let user = { ...TEST_USER, email_verified: false, created_at: Date.now(), ...fields };
  server.use(http.get(`${API}/user`, () => HttpResponse.json(user)));
  window.history.replaceState({}, '', path);
  renderWithClient(
    <>
      <h1>Page</h1>
      <ConfirmEmailReminder />
    </>,
  );
  return { change: (next: Partial<typeof TEST_USER>) => (user = { ...user, ...next }) };
}

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const banner = () => screen.findByRole('region', { name: 'Confirm your email' });
const dialog = () => screen.queryByRole('dialog', { name: 'Confirm your email' });

describe('Reminder to confirm the email (WEB-077)', () => {
  it('shows a banner that cannot be dismissed, and no dialog, in the first day (WEB-077)', async () => {
    show({ created_at: Date.now() - 23 * HOUR_MS });
    const region = await banner();
    expect(region).toHaveTextContent(
      `Confirm your email. We sent a link to ${TEST_USER.email}. Until you open it, we can't send you alerts or reports.`,
    );
    expect(
      within(region)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Change email', 'Resend email']);
    expect(dialog()).not.toBeInTheDocument();
  });

  it('also opens a dialog once the account is a day old, and again 10 minutes after it is closed (WEB-077)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show({ created_at: Date.now() - 25 * HOUR_MS });
    await banner();
    await waitFor(() => expect(dialog()).toBeInTheDocument());

    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole('button', { name: 'Close dialog' }));
    await waitFor(() => expect(dialog()).not.toBeInTheDocument());
    await advance(9 * 60 * 1000);
    expect(dialog()).not.toBeInTheDocument();
    await advance(61 * 1000);
    expect(dialog()).toBeInTheDocument();
  });

  it('opens the dialog in an app left open as the account turns a day old, but not over another dialog (WEB-077)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const other = document.createElement('dialog');
    document.body.append(other);
    other.showModal();
    show({ created_at: Date.now() - 23 * HOUR_MS });
    await banner();
    await advance(HOUR_MS + 10_000);
    expect(dialog()).not.toBeInTheDocument();
    other.remove();
    await advance(6_000);
    expect(dialog()).toBeInTheDocument();
  });

  it('shows nothing for a confirmed account, or where it would interrupt (WEB-077)', async () => {
    let loads = 0;
    for (const [fields, path] of [
      [{ email_verified: true }, '/'],
      [{}, '/link'],
      [{}, '/verify-email'],
      [{}, '/invite-accept'],
    ] as const) {
      show({ created_at: 0, ...fields }, path);
      server.events.on('response:mocked', () => void (loads += 1));
      await waitFor(() => expect(loads).toBeGreaterThan(0));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(screen.queryByRole('region', { name: 'Confirm your email' })).toBeNull();
      expect(dialog()).not.toBeInTheDocument();
      server.events.removeAllListeners();
      loads = 0;
    }
  });

  it('resends the email, and shows the server message when that fails (WEB-077)', async () => {
    show({});
    const user = userEvent.setup();
    const resend = within(await banner()).getByRole('button', { name: 'Resend email' });
    await user.click(resend);
    expect(
      await within(await banner()).findByText('Email sent. Check your inbox and spam folder.'),
    ).toBeVisible();

    server.use(
      http.post(`${API}/email-verification/send`, () =>
        HttpResponse.json({ code: 'too_many_requests', error: 'Slow down.' }, { status: 429 }),
      ),
    );
    await user.click(resend);
    expect(await within(await banner()).findByText('Slow down.')).toBeVisible();
  });

  it('asks only for a new address when the old one bounced, and opens the email setting (WEB-077)', async () => {
    show({ email_bounced_at: Date.now() });
    const region = await banner();
    expect(region).toHaveTextContent(`Email to ${TEST_USER.email} bounced`);
    expect(within(region).queryByRole('button', { name: 'Resend email' })).toBeNull();
    await userEvent.setup().click(within(region).getByRole('button', { name: 'Change email' }));
    expect(window.location.pathname + window.location.hash).toBe('/settings#email');
  });

  it('goes away when the user comes back after confirming in another tab (WEB-077)', async () => {
    const { change } = show({});
    await banner();
    change({ email_verified: true });
    // jsdom reports every document as not visible.
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    // Repeated, because the app starts listening just after the banner appears.
    await waitFor(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      expect(screen.queryByRole('region', { name: 'Confirm your email' })).toBeNull();
    });
  });
});
