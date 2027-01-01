import { render, screen, waitFor } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { LocationProvider } from 'preact-iso';
import { ToastProvider } from '@virtueinitiative/shared-web';
import { CURRENT_API_VERSION } from '@virtueinitiative/shared-web/api-version';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { server } from '../../mocks/server';
import { Auth } from './index';

const BASE = `http://localhost:8787/${CURRENT_API_VERSION}`;

const termsCheckbox = () => screen.getByRole('checkbox', { name: /terms of use/i });
const newsletterCheckbox = () => screen.getByRole('checkbox', { name: /newsletter/i });

function renderAuth(mode: 'login' | 'signup' | 'forgot-password' = 'login') {
  return render(
    <LocationProvider>
      <ToastProvider>
        <Auth mode={mode} />
      </ToastProvider>
    </LocationProvider>,
  );
}

/** API-010, API-014: a 32-byte X25519 pair and a 1,216-byte X-Wing pair. */
function expectBothKeyPairs(body: Record<string, unknown>) {
  expect(Uint8Array.fromBase64(body.pub_key as string)).toHaveLength(32);
  expect(Uint8Array.fromBase64(body.xwing_pub_key as string)).toHaveLength(1216);
  expect(body.encrypted_priv_key).toBeTruthy();
  expect(body.encrypted_xwing_priv_key).toBeTruthy();
}

describe('Auth — login (WEB-029)', () => {
  it('renders email and password fields', () => {
    renderAuth('login');
    expect(screen.getByPlaceholderText('you@example.com')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Enter your password')).toBeInTheDocument();
  });

  it('says exactly this on the login screen', () => {
    const { container } = renderAuth('login');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('The Virtue Initiative');
    expect(container.querySelector('.auth-subtitle')?.textContent).toBe(
      'Accountability starts here.',
    );
    expect(screen.getAllByRole('button', { name: 'Log in' })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Sign up' })).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveAttribute('placeholder', 'you@example.com');
    expect(screen.getByPlaceholderText('Enter your password')).toHaveAccessibleName('Password');
    expect(screen.getByRole('link', { name: 'Forgot your password?' })).toBeInTheDocument();
  });

  it('renders Log in and Sign up tabs in the segmented control', () => {
    renderAuth('login');
    // The tab area has "Log in" and "Sign up" buttons in a SegmentedControl
    const tabs = screen.getAllByRole('button', { name: /^(log in|sign up)$/i });
    const labels = tabs.map((b) => b.textContent?.toLowerCase().trim());
    expect(labels).toContain('log in');
    expect(labels).toContain('sign up');
  });

  it('shows an error when login fails', async () => {
    server.use(
      http.get(`${BASE}/user/login-material`, () =>
        HttpResponse.json({
          password_salt: btoa('testsalt12345678'),
          memory_cost_kib: 2048,
          time_cost: 1,
          parallelism: 1,
        }),
      ),
      http.post(`${BASE}/login`, () =>
        HttpResponse.json({ error: 'Invalid credentials' }, { status: 401 }),
      ),
    );

    const user = userEvent.setup();
    renderAuth('login');

    await user.type(screen.getByPlaceholderText('you@example.com'), 'bad@example.com');
    await user.type(screen.getByPlaceholderText('Enter your password'), 'wrongpassword');
    // Both the tab and form submit have "Log in" text; pick the submit button
    const logInButtons = screen.getAllByRole('button', { name: /^log in$/i });
    const submitBtn = logInButtons.find((b) => b.getAttribute('type') === 'submit')!;
    await user.click(submitBtn);

    await waitFor(() => {
      // An error Alert should appear
      const alerts = screen.getAllByRole('alert');
      const errorAlert = alerts.find((a) => a.className?.includes('error'));
      expect(errorAlert ?? alerts[alerts.length - 1]).toBeInTheDocument();
    });
  });
});

describe('Auth — signup (WEB-030)', () => {
  it('renders email field for signup mode', () => {
    renderAuth('signup');
    expect(screen.getByPlaceholderText('you@example.com')).toBeInTheDocument();
  });

  it('shows "Check your email" dialog after signup request', async () => {
    const user = userEvent.setup();
    renderAuth('signup');

    await user.type(screen.getByPlaceholderText('you@example.com'), 'new@example.com');
    await user.click(screen.getByRole('button', { name: /send verification email/i }));

    await waitFor(() => {
      // The dialog's children render even while it is closed, so assert on the
      // <dialog> itself rather than merely on the presence of its heading.
      expect(screen.getByText('Check your email').closest('dialog')).toHaveAttribute('open');
    });
  });

  it('does not gate the request step on accepting the terms', () => {
    renderAuth('signup');

    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send verification email/i })).toBeEnabled();
  });
});

describe('Auth — finish signup', () => {
  it('renders a read-only email field populated from the signup token (WEB-031)', async () => {
    window.history.pushState({}, '', '/signup?signup_token=test-token');
    renderAuth('signup');

    await waitFor(() => {
      const emailInput = screen.getByPlaceholderText('you@example.com') as HTMLInputElement;
      expect(emailInput.value).toBe('test@example.com');
      expect(emailInput).toHaveAttribute('readonly');
    });

    expect(screen.getByPlaceholderText('Choose a password')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Retype your password')).toBeInTheDocument();

    window.history.pushState({}, '', '/');
  });

  it('blocks account creation until the terms are accepted (WEB-031)', async () => {
    const user = userEvent.setup();
    window.history.pushState({}, '', '/signup?signup_token=test-token');
    renderAuth('signup');

    await waitFor(() => {
      expect(termsCheckbox()).toBeEnabled();
    });

    const submit = screen.getByRole('button', { name: /create account/i });
    expect(submit).toBeDisabled();

    await user.click(termsCheckbox());
    expect(submit).toBeEnabled();

    window.history.pushState({}, '', '/');
  });

  it('rejects a password shorter than 12 characters (WEB-021, WEB-031)', async () => {
    const user = userEvent.setup();
    window.history.pushState({}, '', '/signup?signup_token=test-token');
    renderAuth('signup');

    await waitFor(() => {
      expect(termsCheckbox()).toBeEnabled();
    });

    await user.click(termsCheckbox());
    await user.type(screen.getByPlaceholderText('Choose a password'), 'short');
    await user.type(screen.getByPlaceholderText('Retype your password'), 'short');

    expect(screen.getAllByText('Use at least 12 characters.').length).toBeGreaterThan(0);

    await user.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      const alerts = screen.getAllByRole('alert');
      expect(alerts.some((a) => a.textContent?.includes('Use at least 12 characters.'))).toBe(true);
    });

    window.history.pushState({}, '', '/');
  });

  it('creates the account when the password is long enough (WEB-031, WEB-021)', async () => {
    const user = userEvent.setup();
    window.history.pushState({}, '', '/signup?signup_token=test-token');
    renderAuth('signup');

    await waitFor(() => {
      expect(termsCheckbox()).toBeEnabled();
    });

    let signupCalls = 0;
    let signupBody: Record<string, unknown> = {};
    server.use(
      http.post(`${BASE}/signup`, async ({ request }) => {
        signupCalls += 1;
        signupBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          user: { id: 'test-user-id', email: 'test@example.com', email_verified: true },
        });
      }),
    );

    await user.click(termsCheckbox());
    await user.type(screen.getByPlaceholderText('Choose a password'), 'a-long-enough-password');
    await user.type(screen.getByPlaceholderText('Retype your password'), 'a-long-enough-password');
    await user.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => expect(signupCalls).toBe(1), { timeout: 10000 });
    expectBothKeyPairs(signupBody);
    // The newsletter box starts unchecked, so an untouched form never subscribes.
    expect(signupBody).not.toHaveProperty('newsletter_opt_in');
    expect(
      screen
        .queryAllByRole('alert')
        .some((a) => a.textContent?.includes('Use at least 12 characters.')),
    ).toBe(false);

    window.history.pushState({}, '', '/');
    // The real argon2id derivation runs here, so allow past the default timeout.
  }, 15000);

  it('sends the newsletter opt-in only when the box is ticked (WEB-031)', async () => {
    const user = userEvent.setup();
    window.history.pushState({}, '', '/signup?signup_token=test-token');
    renderAuth('signup');

    await waitFor(() => {
      expect(newsletterCheckbox()).toBeEnabled();
    });
    expect(newsletterCheckbox()).not.toBeChecked();

    let signupBody: Record<string, unknown> = {};
    server.use(
      http.post(`${BASE}/signup`, async ({ request }) => {
        signupBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          user: { id: 'test-user-id', email: 'test@example.com', email_verified: true },
        });
      }),
    );

    await user.click(termsCheckbox());
    await user.click(newsletterCheckbox());
    await user.type(screen.getByPlaceholderText('Choose a password'), 'a-long-enough-password');
    await user.type(screen.getByPlaceholderText('Retype your password'), 'a-long-enough-password');
    await user.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => expect(signupBody.newsletter_opt_in).toBe(true), { timeout: 10000 });

    window.history.pushState({}, '', '/');
  }, 15000);

  it('warns about a breached password without blocking submission (WEB-021)', async () => {
    const password = 'password123456';
    const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(password));
    const hash = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
    server.use(
      http.get('https://api.pwnedpasswords.com/range/:prefix', () =>
        HttpResponse.text(`${hash.slice(5)}:12345`),
      ),
    );

    const user = userEvent.setup();
    window.history.pushState({}, '', '/signup?signup_token=test-token');
    renderAuth('signup');

    await waitFor(() => {
      expect(termsCheckbox()).toBeEnabled();
    });

    await user.click(termsCheckbox());
    await user.type(screen.getByPlaceholderText('Choose a password'), password);
    await user.type(screen.getByPlaceholderText('Retype your password'), password);

    await waitFor(
      () => {
        expect(screen.getByText(/appeared in 12,345 known data breaches/i)).toBeInTheDocument();
      },
      { timeout: 3000 },
    );

    expect(screen.getByRole('button', { name: /create account/i })).toBeEnabled();

    window.history.pushState({}, '', '/');
  });

  it('links to the Terms of Use and Privacy Policy (WEB-031)', async () => {
    window.history.pushState({}, '', '/signup?signup_token=test-token');
    renderAuth('signup');

    await waitFor(() => {
      expect(screen.getByRole('link', { name: /terms of use/i })).toHaveAttribute(
        'href',
        expect.stringContaining('/terms'),
      );
    });
    expect(screen.getByRole('link', { name: /privacy policy/i })).toHaveAttribute(
      'href',
      expect.stringContaining('/privacy'),
    );

    window.history.pushState({}, '', '/');
  });
});

describe('Auth — forgot password (WEB-032)', () => {
  it('creates both key pairs when resetting the password (WEB-032)', async () => {
    const user = userEvent.setup();
    window.history.pushState({}, '', '/forgot-password?token=test-token');
    renderAuth('forgot-password');
    await screen.findByDisplayValue('test@example.com');

    let resetBody: Record<string, unknown> | undefined;
    server.use(
      http.post(`${BASE}/password-reset/finalize`, async ({ request }) => {
        resetBody = (await request.json()) as Record<string, unknown>;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    await user.type(screen.getByPlaceholderText('Choose a new password'), 'a-long-enough-password');
    await user.type(screen.getByPlaceholderText('Retype your password'), 'a-long-enough-password');
    await user.click(screen.getByRole('button', { name: /reset password/i }));

    await waitFor(() => expect(resetBody).toBeDefined(), { timeout: 10000 });
    expectBothKeyPairs(resetBody!);
    window.history.pushState({}, '', '/');
  }, 15000);

  it('renders the forgot password hint', () => {
    renderAuth('forgot-password');
    expect(
      screen.getByText(/enter your email to receive a password reset link/i),
    ).toBeInTheDocument();
  });

  it('says exactly this on the forgot and reset screens (WEB-032)', async () => {
    const user = userEvent.setup();
    const forgot = renderAuth('forgot-password');
    expect(document.title).toBe('Reset Your Virtue Password - The Virtue Initiative');
    expect(forgot.container.querySelector('.auth-flow-hint')?.textContent).toBe(
      'Enter your email to receive a password reset link. A reset makes the logs uploaded before it unreadable to you. If you still know your password, log in and change it in Settings instead.',
    );
    await user.type(screen.getByPlaceholderText('you@example.com'), 'test@example.com');
    await user.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(
      await screen.findByText('If that email exists, a reset link has been sent.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to log in' })).toBeInTheDocument();
    forgot.unmount();

    window.history.pushState({}, '', '/forgot-password?token=test-token');
    const reset = renderAuth('forgot-password');
    await screen.findByDisplayValue('test@example.com');
    expect(reset.container.querySelector('.auth-flow-hint')?.textContent).toBe(
      'Choose a new password to complete the reset for the account below.',
    );
    expect(
      screen.getByText(
        'Resetting your password will generate a new encryption keypair for this account. Previously uploaded batches will remain inaccessible, and you should sign back in on your Virtue clients so future uploads use the new keys. If you still know your password, log in and change it in Settings instead to keep your existing logs.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('New password')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Choose a new password')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reset password' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to log in' })).toBeInTheDocument();
    window.history.pushState({}, '', '/');
  });

  it('shows a status message after submitting', async () => {
    const user = userEvent.setup();
    renderAuth('forgot-password');

    await user.type(screen.getByPlaceholderText('you@example.com'), 'test@example.com');
    await user.click(screen.getByRole('button', { name: /send reset link/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/if that email exists, a reset link has been sent/i),
      ).toBeInTheDocument();
    });
  });
});

describe('Auth — exact wording of sign-up and finish sign-up (WEB-030, WEB-031)', () => {
  it('says exactly this on the sign-up screen (WEB-030)', () => {
    renderAuth('signup');

    expect(
      screen.getByText(
        'During sign-up, Virtue creates an end-to-end encryption key for your account. It protects your uploaded activity, screenshots, and blocks so only you and partners you approve can decrypt them.',
        { exact: true },
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send verification email' })).toBeInTheDocument();
  });

  it('says exactly this on the finish sign-up screen (WEB-031)', async () => {
    window.history.pushState({}, '', '/signup?signup_token=test-token');
    renderAuth('signup');

    expect(
      await screen.findByText('Welcome! Finish creating your account by choosing a password.', {
        exact: true,
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('Name', { exact: true })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Your name (optional)')).toBeInTheDocument();
    expect(screen.getByText('Choose a password', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('Use at least 12 characters.', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('Confirm password', { exact: true })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Retype your password')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Email me the Virtue Initiative newsletter with project news and updates. This is optional, and you can unsubscribe from any email.',
        { exact: true },
      ),
    ).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Create account' })).toBeInTheDocument();

    window.history.pushState({}, '', '/');
  });
});

describe('Auth — exact wording of sentences with links and bold (WEB-029, WEB-030, WEB-031)', () => {
  it('says exactly this in the testing warning (WEB-029)', () => {
    const { container } = renderAuth('login');
    const warning = container.querySelector('.auth-dev-warning')!;
    expect(warning.textContent).toBe(
      'Note: Virtue is still being tested and may have some rough edges. Please report any problems you run into.',
    );
    expect(warning.querySelector('strong')?.textContent).toBe('Note:');
    expect(warning.querySelector('a')?.textContent).toBe('report any problems');
  });

  it('says exactly this beside the terms box (WEB-031)', async () => {
    window.history.pushState({}, '', '/signup?signup_token=test-token');
    const { container } = renderAuth('signup');
    const label = container.querySelector('label[for="accept-terms"]')!;
    expect(label.textContent).toBe('I have read and agree to the Terms of Use and Privacy Policy.');
    expect([...label.querySelectorAll('a')].map((a) => a.textContent)).toEqual([
      'Terms of Use',
      'Privacy Policy',
    ]);
    window.history.pushState({}, '', '/');
  });

  it('says exactly this after asking for the verification email (WEB-030)', async () => {
    const user = userEvent.setup();
    const { container } = renderAuth('signup');
    const sentence = () => container.querySelector('.invite-desc')!;
    expect(sentence().textContent).toBe(
      'We sent a verification link to your email. Open the link from your email to finish setting up your account.',
    );
    await user.type(screen.getByPlaceholderText('you@example.com'), 'new@example.com');
    await user.click(screen.getByRole('button', { name: /send verification email/i }));
    await waitFor(() =>
      expect(sentence().querySelector('strong')?.textContent).toBe('new@example.com'),
    );
  });
});
