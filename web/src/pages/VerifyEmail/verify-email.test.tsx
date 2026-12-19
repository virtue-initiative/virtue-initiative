import { afterEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { CURRENT_API_VERSION } from '@virtueinitiative/shared-web/api-version';
import { server } from '../../mocks/server';
import { TEST_USER } from '../../mocks/fixtures';
import { makeFakeSession, renderWithClient } from '../../test-utils';
import { VerifyEmail } from './index';

const API = `http://localhost:8787/${CURRENT_API_VERSION}`;

afterEach(() => {
  window.history.replaceState({}, '', '/');
});

function openLink(search: string) {
  window.history.replaceState({}, '', `/verify-email${search}`);
  return render(<VerifyEmail />);
}

describe('Email verification (WEB-033)', () => {
  it('shows "Verifying…" until the server answers (WEB-033)', async () => {
    let answer: () => void = () => {};
    const gate = new Promise<void>((resolve) => (answer = resolve));
    server.use(
      http.post(`${API}/email-verification/validate`, async () => {
        await gate;
        return HttpResponse.json({ ok: true });
      }),
    );
    openLink('?token=abc');

    expect(screen.getByText('Verifying…')).toBeInTheDocument();
    expect(screen.queryByText('Email updated')).not.toBeInTheDocument();
    expect(
      screen.queryByText('This verification link is invalid or has expired.'),
    ).not.toBeInTheDocument();

    answer();
    expect(await screen.findByText('Email updated')).toBeInTheDocument();
    expect(screen.queryByText('Verifying…')).not.toBeInTheDocument();
  });

  it('sends the token from the link and then says the email was updated, with a button to Settings (WEB-033)', async () => {
    let body: unknown;
    server.use(
      http.post(`${API}/email-verification/validate`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ ok: true });
      }),
    );
    openLink('?token=tok-123');

    expect(await screen.findByText('Email updated')).toBeInTheDocument();
    expect(body).toEqual({ token: 'tok-123' });
    expect(screen.getByText('Your email address has been successfully updated.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Go to settings' })).toBeEnabled();
  });

  it.each([
    ['rejects the token', () => HttpResponse.json({ error: 'Invalid token' }, { status: 400 })],
    ['cannot be reached', () => HttpResponse.error()],
  ])('says the link is invalid or expired when the server %s (WEB-033)', async (_name, respond) => {
    server.use(http.post(`${API}/email-verification/validate`, respond));
    openLink('?token=bad');

    expect(
      await screen.findByText('This verification link is invalid or has expired.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Verification failed' })).toBeInTheDocument();
    expect(screen.queryByText('Email updated')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Go to settings' })).not.toBeInTheDocument();
  });

  it.each(['', '?token='])(
    'shows the error without asking the server for a link with no token (%j) (WEB-033)',
    async (search) => {
      let asked = false;
      server.use(
        http.post(`${API}/email-verification/validate`, () => {
          asked = true;
          return HttpResponse.json({ ok: true });
        }),
      );
      openLink(search);

      expect(
        await screen.findByText('This verification link is invalid or has expired.'),
      ).toBeInTheDocument();
      expect(asked).toBe(false);
    },
  );
});

describe('Confirming a new account (WEB-033, WEB-077)', () => {
  const unconfirmed = { ...TEST_USER, email_verified: false };
  const refuse = () =>
    HttpResponse.json({ code: 'sign_in_to_confirm', error: 'Sign in.' }, { status: 403 });

  function openSignedIn(search: string, session = makeFakeSession()) {
    window.history.replaceState({}, '', `/verify-email${search}`);
    renderWithClient(<VerifyEmail />, undefined, session);
  }

  it('says the email is confirmed (WEB-033)', async () => {
    server.use(
      http.post(`${API}/email-verification/validate`, () =>
        HttpResponse.json({ ok: true, purpose: 'email_verification' }),
      ),
    );
    openSignedIn('?token=abc');
    expect(await screen.findByRole('heading', { name: 'Email confirmed' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to Virtue' })).toBeEnabled();
  });

  it('asks a signed-out reader to log in, and says others can ignore the email (WEB-033)', async () => {
    server.use(http.post(`${API}/email-verification/validate`, refuse));
    openLink('?token=abc');
    expect(
      await screen.findByRole('heading', { name: 'Sign in to confirm your email' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Log in' })).toBeEnabled();
    expect(screen.getByText(/you can ignore the email/)).toBeInTheDocument();
  });

  it('names the other account that is signed in and offers to log out (WEB-033)', async () => {
    server.use(http.post(`${API}/email-verification/validate`, refuse));
    const session = makeFakeSession();
    openSignedIn('?token=abc', session);
    expect(await screen.findByText(TEST_USER.email)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Log out' }));
    await waitFor(() => expect(session.logout).toHaveBeenCalled());
  });

  it('offers a new link to an unconfirmed account whose link expired (WEB-033)', async () => {
    let sent = 0;
    server.use(
      http.get(`${API}/user`, () => HttpResponse.json(unconfirmed)),
      http.post(`${API}/email-verification/validate`, () =>
        HttpResponse.json({ code: 'invalid_token', error: 'Invalid.' }, { status: 400 }),
      ),
      http.post(`${API}/email-verification/send`, () => {
        sent += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    openSignedIn('?token=old');
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Resend email' }));
    expect(
      await screen.findByText('Email sent. Check your inbox and spam folder.'),
    ).toBeInTheDocument();
    expect(sent).toBe(1);
  });
});
