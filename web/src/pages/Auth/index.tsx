import { useEffect, useMemo, useState } from 'preact/hooks';
import {
  api,
  describeError,
  errorCode,
  login,
  loginWithPasskey,
  signUp,
  signUpWithPasskey,
  useSetAPIClient,
} from '../../utils/api';
import { PasskeyCancelled, PasskeyWithoutPrf, passkeySupport } from '../../utils/passkey';
import { newAccountMaterial } from '../../utils/api/session';
import { approveDeviceLink, deviceCodeInPath, inviteTokenInPath } from '../../utils/device-link';
import './style.css';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Field,
  Input,
  SegmentedControl,
} from '@virtueinitiative/shared-web';
import { LANDING_URL } from '../../utils/landing-url';
import { MIN_PASSWORD_LENGTH, passwordLengthError } from '../../utils/password-policy';
import { PasswordField, PwnedPasswordWarning } from '../../components/PasswordField';
import { Turnstile, TURNSTILE_SITE_KEY } from '../../components/Turnstile';
import { usePwnedPasswordCount } from '../../hooks/usePwnedPasswordCount';

type AuthMode = 'login' | 'signup' | 'forgot' | 'reset' | 'finish-signup';

function navigate(path: string, replace = false) {
  if (typeof window === 'undefined') {
    return;
  }

  const method = replace ? 'replaceState' : 'pushState';
  window.history[method]({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

/**
 * WEB-005: `to` comes from `URLSearchParams`, which has already decoded it once, so it is
 * used as given. Only a path on this site is allowed: a single leading `/`, not `//` or
 * `/\`, and no control characters (browsers strip them, which could turn `/\t/x` into `//x`).
 * Anything else is dropped, which sends the user to `/`.
 */
export function sameSitePath(to: string | null): string {
  if (!to || !to.startsWith('/') || to.startsWith('//') || to.startsWith('/\\')) return '';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(to)) return '';
  return to;
}

/**
 * WEB-030: the account was just made to sign in this device, so it is approved without asking
 * again. A failure is left to the page the user goes to next, which looks the link up itself.
 */
async function signInDevice(code: string): Promise<void> {
  try {
    const { name } = await api.getDeviceLink(code);
    await approveDeviceLink(code, name);
  } catch (err) {
    console.warn('[signup] could not approve the device link', err);
  }
}

export function Auth({ mode }: { mode: 'login' | 'signup' | 'forgot-password' }) {
  const setClient = useSetAPIClient();
  const toParam = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return sameSitePath(new URLSearchParams(window.location.search).get('to'));
  }, []);
  const signupToken = useMemo(() => {
    if (typeof window === 'undefined') return '';
    if (mode !== 'signup') return '';
    return new URLSearchParams(window.location.search).get('signup_token') ?? '';
  }, [mode]);
  useEffect(() => {
    const label =
      mode === 'signup'
        ? 'Sign Up for Virtue'
        : mode === 'forgot-password'
          ? 'Reset Your Virtue Password'
          : 'Log In to Virtue';
    document.title = `${label} - The Virtue Initiative`;
  }, [mode]);
  const resetToken = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('token') ?? '';
  }, []);
  const authMode: AuthMode =
    mode === 'forgot-password'
      ? resetToken
        ? 'reset'
        : 'forgot'
      : mode === 'signup' && signupToken
        ? 'finish-signup'
        : mode;
  const isSignup = authMode === 'signup' || authMode === 'finish-signup';
  const deviceCode = authMode === 'signup' ? deviceCodeInPath(toParam) : null;
  // The two flows where the user picks a password. Login only checks an
  // existing one, so the policy must not apply there.
  const isNewPassword = isSignup || authMode === 'reset';
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [accountExists, setAccountExists] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [resetTokenValid, setResetTokenValid] = useState(!resetToken);
  const [signupTokenValid, setSignupTokenValid] = useState(!signupToken);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  // Opt-in only: starts unchecked and never gates the submit button.
  const [newsletterOptIn, setNewsletterOptIn] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState('');
  // Bumped after each signup attempt to remount the widget, since a token works only once.
  const [turnstileKey, setTurnstileKey] = useState(0);
  // WEB-029, WEB-030: null until the browser has said whether it can use passkeys.
  const [passkeysSupported, setPasskeysSupported] = useState<boolean | null>(null);
  // WEB-030: sign-up starts with a passkey where the browser supports one.
  const [signupWithPasskey, setSignupWithPasskey] = useState(true);
  const usingPasskey = isSignup && passkeysSupported === true && signupWithPasskey;
  const pwnedCount = usePwnedPasswordCount(password, isNewPassword && !usingPasskey);

  useEffect(() => {
    let cancelled = false;
    void passkeySupport().then((support) => {
      if (!cancelled) setPasskeysSupported(support !== 'no');
    });
    return () => {
      cancelled = true;
    };
  }, []);

  /** WEB-029: a passkey sign-in, which asks for no email. */
  async function handlePasskeyLogin() {
    setError(null);
    setStatus(null);
    setLoading(true);
    try {
      const client = await loginWithPasskey();
      navigate(toParam || '/', true);
      setClient(client);
    } catch (err: unknown) {
      if (err instanceof PasskeyCancelled) return;
      setError(
        err instanceof PasskeyWithoutPrf
          ? "This passkey can't unlock your account in this browser. Log in with your password instead."
          : describeError(err, 'Something went wrong'),
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!resetToken || authMode !== 'reset') return;
    setLoading(true);
    api
      .validatePasswordResetToken(resetToken)
      .then((result) => {
        setEmail(result.email);
        setResetTokenValid(true);
        setError(null);
      })
      .catch((err: unknown) => {
        setResetTokenValid(false);
        setError(describeError(err, 'Reset token is invalid'));
      })
      .finally(() => setLoading(false));
  }, [authMode, resetToken]);

  useEffect(() => {
    if (!signupToken || authMode !== 'finish-signup') return;
    setLoading(true);
    api
      .validateSignupToken(signupToken)
      .then((result) => {
        setEmail(result.email);
        setSignupTokenValid(true);
        setError(null);
      })
      .catch((err: unknown) => {
        setSignupTokenValid(false);
        setError(describeError(err, 'Signup token is invalid'));
      })
      .finally(() => setLoading(false));
  }, [authMode, signupToken]);

  async function handleSubmit(e: Event) {
    e.preventDefault();
    setError(null);
    setAccountExists(false);
    setStatus(null);
    setLoading(true);

    try {
      if (isSignup && !acceptedTerms) {
        throw new Error('Please accept the Terms of Use and Privacy Policy to continue.');
      }

      if (authMode === 'login') {
        const client = await login(email, password);
        navigate(toParam || '/', true);
        setClient(client);
      } else if (isSignup) {
        if (!signupTokenValid) {
          throw new Error('Signup token is invalid or expired');
        }
        if (!usingPasskey) {
          if (password !== confirm) {
            throw new Error('Passwords do not match');
          }
          const lengthError = passwordLengthError(password);
          if (lengthError) {
            throw new Error(lengthError);
          }
        }
        const inviteToken = inviteTokenInPath(toParam);
        const proof = signupToken
          ? { verification_token: signupToken }
          : {
              email: email.trim(),
              ...(turnstileToken ? { turnstile_token: turnstileToken } : {}),
              ...(inviteToken ? { partner_invite_token: inviteToken } : {}),
            };
        const profile = { name: name.trim() || undefined, newsletterOptIn };
        const client = usingPasskey
          ? await signUpWithPasskey(proof, email.trim(), profile)
          : await signUp(proof, password, profile);
        if (deviceCode) {
          await signInDevice(deviceCode);
        }
        navigate(toParam || '/', true);
        setClient(client);
      } else if (authMode === 'forgot') {
        await api.requestPasswordReset(email);
        setStatus('If that email exists, a reset link has been sent.');
      } else {
        if (!resetToken) {
          throw new Error('Reset token is missing');
        }
        if (!resetTokenValid) {
          throw new Error('Reset token is invalid or expired');
        }
        if (password !== confirm) {
          throw new Error('Passwords do not match');
        }
        const lengthError = passwordLengthError(password);
        if (lengthError) {
          throw new Error(lengthError);
        }
        await api.resetPassword(resetToken, (await newAccountMaterial(password)).fields);
        const client = await login(email, password);
        setClient(client);
        if (typeof window !== 'undefined') {
          window.sessionStorage.setItem(
            'virtue_global_link_message',
            JSON.stringify({
              message: 'Password reset successfully.',
              isError: false,
            }),
          );
        }
        setPassword('');
        setConfirm('');
        navigate('/', true);
      }
    } catch (err: unknown) {
      if (err instanceof PasskeyCancelled) return;
      if (err instanceof PasskeyWithoutPrf) {
        // WEB-030: the account can't be made with this passkey, so offer the password fields.
        setSignupWithPasskey(false);
        setError("This passkey can't unlock your account. Use a password instead.");
        return;
      }
      setError(describeError(err, 'Something went wrong'));
      setAccountExists(errorCode(err) === 'account_exists');
    } finally {
      setLoading(false);
      if (authMode === 'signup') {
        setTurnstileToken('');
        setTurnstileKey((key) => key + 1);
      }
    }
  }

  const loginUrl = toParam ? `/login?to=${encodeURIComponent(toParam)}` : '/login';
  const signupUrl = toParam ? `/signup?to=${encodeURIComponent(toParam)}` : '/signup';
  const forgotUrl = toParam
    ? `/forgot-password?to=${encodeURIComponent(toParam)}`
    : '/forgot-password';

  return (
    <div class="auth-page">
      <Card class="auth-card">
        <div class="auth-header">
          <h1 class="auth-title">The Virtue Initiative</h1>
        </div>
        <p class="auth-subtitle">Accountability starts here.</p>

        <Alert variant="info" class="auth-dev-warning">
          <strong>Note:</strong> Virtue is still being tested and may have some rough edges. Please{' '}
          <a href={`${LANDING_URL}/help/reporting-an-issue`}>report any problems</a> you run into.
        </Alert>

        {(authMode === 'login' || authMode === 'signup') && (
          <SegmentedControl
            segments={[
              { label: 'Log in', value: 'login' },
              { label: 'Sign up', value: 'signup' },
            ]}
            value={authMode}
            onChange={(value) => navigate(value === 'login' ? loginUrl : signupUrl)}
            class="auth-tabs"
          />
        )}

        {authMode === 'forgot' && (
          <p class="hint-text auth-flow-hint">
            Enter your email to receive a password reset link. A reset makes the logs uploaded
            before it unreadable to you. If you still know your password, log in and change it in
            Settings instead.
          </p>
        )}
        {authMode === 'reset' && (
          <>
            <p class="hint-text auth-flow-hint">
              Choose a new password to complete the reset for the account below.
            </p>
            <Alert variant="warning" class="auth-flow-hint">
              Resetting your password will generate a new encryption keypair for this account.
              Previously uploaded batches will remain inaccessible, and you should sign back in on
              your Virtue clients so future uploads use the new keys. A reset also removes any
              passkeys on the account, and you can add them again in Settings. If you still know
              your password, log in and change it in Settings instead to keep your existing logs.
            </Alert>
          </>
        )}
        {authMode === 'finish-signup' && (
          <p class="hint-text auth-flow-hint">
            Welcome! Finish creating your account by choosing a password.
          </p>
        )}
        {deviceCode && (
          <p class="hint-text auth-flow-hint">Creating your account also signs in your device.</p>
        )}

        {authMode === 'login' && passkeysSupported && (
          <div class="auth-passkey">
            <Button
              variant="outline"
              type="button"
              class="auth-submit"
              disabled={loading}
              onClick={() => void handlePasskeyLogin()}
            >
              Log in with a passkey
            </Button>
            <p class="auth-divider hint-text">or log in with your email and password</p>
          </div>
        )}

        <form class="auth-form" method="post" onSubmit={handleSubmit}>
          <Field label="Email" id="email">
            <Input
              id="email"
              name="email"
              type="email"
              value={email}
              onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
              placeholder="you@example.com"
              autoComplete={authMode === 'login' ? 'email' : 'username'}
              required
              readOnly={authMode === 'reset' || authMode === 'finish-signup'}
              tabIndex={authMode === 'reset' || authMode === 'finish-signup' ? -1 : undefined}
            />
          </Field>

          {isSignup && (
            <Field label="Name" id="name">
              <Input
                id="name"
                name="name"
                type="text"
                value={name}
                onInput={(e) => setName((e.target as HTMLInputElement).value)}
                placeholder="Your name (optional)"
                autoComplete="name"
              />
            </Field>
          )}

          {usingPasskey && (
            <div class="auth-flow-hint">
              <p class="hint-text">
                You will create a passkey for this account. Your passkey signs you in and unlocks
                your logs, so you don't need a password. Your phone, computer or password manager
                keeps it.
              </p>
              <button
                type="button"
                class="auth-link auth-link-button"
                onClick={() => setSignupWithPasskey(false)}
              >
                Use a password instead
              </button>
            </div>
          )}
          {isSignup && passkeysSupported && !signupWithPasskey && (
            <button
              type="button"
              class="auth-link auth-link-button auth-flow-hint"
              onClick={() => {
                setSignupWithPasskey(true);
                setError(null);
              }}
            >
              Use a passkey instead
            </button>
          )}

          {authMode !== 'forgot' && !usingPasskey && (
            <PasswordField
              label={
                authMode === 'reset' ? 'New password' : isSignup ? 'Choose a password' : 'Password'
              }
              id="password"
              name="password"
              value={password}
              onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
              placeholder={
                authMode === 'login'
                  ? 'Enter your password'
                  : authMode === 'reset'
                    ? 'Choose a new password'
                    : 'Choose a password'
              }
              autoComplete={authMode === 'login' ? 'current-password' : 'new-password'}
              required
              disabled={
                (authMode === 'reset' && !resetTokenValid) ||
                (authMode === 'finish-signup' && !signupTokenValid)
              }
              helpText={
                isNewPassword ? `Use at least ${MIN_PASSWORD_LENGTH} characters.` : undefined
              }
              error={
                isNewPassword && password.length > 0 && password.length < MIN_PASSWORD_LENGTH
                  ? (passwordLengthError(password) ?? undefined)
                  : undefined
              }
            />
          )}

          <PwnedPasswordWarning count={pwnedCount} class="auth-flow-hint" linkClass="auth-link" />

          {isNewPassword && !usingPasskey && (
            <PasswordField
              label="Confirm password"
              id="password-confirm"
              name="password-confirm"
              value={confirm}
              onInput={(e) => setConfirm((e.target as HTMLInputElement).value)}
              placeholder="Retype your password"
              autoComplete="new-password"
              required
              disabled={
                (authMode === 'reset' && !resetTokenValid) ||
                (authMode === 'finish-signup' && !signupTokenValid)
              }
            />
          )}

          {isSignup && (
            <div class="auth-terms">
              <Checkbox
                id="accept-terms"
                name="accept-terms"
                checked={acceptedTerms}
                onChange={(e) => setAcceptedTerms((e.target as HTMLInputElement).checked)}
                disabled={!signupTokenValid}
              />
              <label class="hint-text auth-terms-label" for="accept-terms">
                I have read and agree to the{' '}
                <a class="auth-link" href={`${LANDING_URL}/terms`} target="_blank" rel="noreferrer">
                  Terms of Use
                </a>{' '}
                and{' '}
                <a
                  class="auth-link"
                  href={`${LANDING_URL}/privacy`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Privacy Policy
                </a>
                .
              </label>
            </div>
          )}

          {isSignup && (
            <div class="auth-terms">
              <Checkbox
                id="newsletter-opt-in"
                name="newsletter-opt-in"
                checked={newsletterOptIn}
                onChange={(e) => setNewsletterOptIn((e.target as HTMLInputElement).checked)}
                disabled={!signupTokenValid}
              />
              <label class="hint-text auth-terms-label" for="newsletter-opt-in">
                Email me the Virtue Initiative newsletter with project news and updates. This is
                optional, and you can unsubscribe from any email.
              </label>
            </div>
          )}

          {isSignup && (
            <p class="hint-text">
              During sign-up, Virtue creates an end-to-end encryption key for your account. It
              protects your uploaded logs, screenshots, and blocks so only you and partners you
              approve can decrypt them.
            </p>
          )}

          {authMode === 'signup' && <Turnstile key={turnstileKey} onToken={setTurnstileToken} />}

          {status && <Alert variant="success">{status}</Alert>}
          {error && (
            <Alert variant="error">
              {error}
              {accountExists && (
                <>
                  {' '}
                  <a class="auth-link" href={loginUrl}>
                    Log in
                  </a>{' '}
                  or{' '}
                  <a class="auth-link" href={forgotUrl}>
                    reset your password
                  </a>
                  .
                </>
              )}
            </Alert>
          )}

          <Button
            variant="primary"
            type="submit"
            class="auth-submit"
            disabled={
              loading ||
              (isSignup && !acceptedTerms) ||
              (authMode === 'signup' && TURNSTILE_SITE_KEY !== '' && !turnstileToken)
            }
          >
            {loading
              ? 'Please wait…'
              : authMode === 'login'
                ? 'Log in'
                : isSignup
                  ? 'Create account'
                  : authMode === 'forgot'
                    ? 'Send reset link'
                    : 'Reset password'}
          </Button>
        </form>

        <div class="auth-links">
          {authMode === 'login' && (
            <a class="auth-link" href={forgotUrl}>
              Forgot your password?
            </a>
          )}
          {(authMode === 'forgot' || authMode === 'reset') && (
            <a class="auth-link" href={loginUrl}>
              Back to log in
            </a>
          )}
        </div>
      </Card>
    </div>
  );
}
