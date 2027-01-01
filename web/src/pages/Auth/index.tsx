import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  api,
  describeError,
  finishSignup,
  login,
  requestSignup,
  useSetAPIClient,
} from '../../utils/api';
import { newAccountMaterial } from '../../utils/api/session';
import { t, tx } from '../../generated/text';
import { plainText } from '../../utils/formatting';
import './style.css';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Dialog,
  DialogActions,
  DialogHeader,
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
function sameSitePath(to: string | null): string {
  if (!to || !to.startsWith('/') || to.startsWith('//') || to.startsWith('/\\')) return '';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(to)) return '';
  return to;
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
        ? t('web.auth.doc_title_signup')
        : mode === 'forgot-password'
          ? t('web.reset.page_title')
          : t('web.auth.doc_title_login');
    document.title = plainText(t('web.app.document_title', { page: label }));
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
  // Gated on the finish step rather than the request step: this is where the
  // account is actually created, and the emailed link may be opened on a
  // different device than the one that requested it.
  const requiresTermsAcceptance = authMode === 'finish-signup';
  // The two flows where the user picks a password. Login only checks an
  // existing one, so the policy must not apply there.
  const isNewPassword = authMode === 'finish-signup' || authMode === 'reset';
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [resetTokenValid, setResetTokenValid] = useState(!resetToken);
  const [signupTokenValid, setSignupTokenValid] = useState(!signupToken);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  // Opt-in only: starts unchecked and never gates the submit button.
  const [newsletterOptIn, setNewsletterOptIn] = useState(false);
  const [signupVerificationEmail, setSignupVerificationEmail] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  // Bumped after each signup request to remount the widget, since a token works only once.
  const [turnstileKey, setTurnstileKey] = useState(0);
  const pwnedCount = usePwnedPasswordCount(password, isNewPassword);
  const signupVerificationDialogRef = useRef<HTMLDialogElement>(null);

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
        setError(describeError(err, t('web.reset.token_invalid')));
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
        setError(describeError(err, t('web.auth.signup_token_invalid')));
      })
      .finally(() => setLoading(false));
  }, [authMode, signupToken]);

  async function handleSubmit(e: Event) {
    e.preventDefault();
    setError(null);
    setStatus(null);
    setLoading(true);

    try {
      if (requiresTermsAcceptance && !acceptedTerms) {
        throw new Error(t('web.auth.accept_terms_error'));
      }

      if (authMode === 'login') {
        const client = await login(email, password);
        navigate(toParam || '/', true);
        setClient(client);
      } else if (authMode === 'signup') {
        await requestSignup(email, toParam || undefined, turnstileToken);
        setStatus(null);
        setSignupVerificationEmail(email);
        signupVerificationDialogRef.current?.showModal();
        setPassword('');
        setConfirm('');
      } else if (authMode === 'finish-signup') {
        if (!signupToken) {
          throw new Error(t('web.auth.signup_token_missing'));
        }
        if (!signupTokenValid) {
          throw new Error(t('web.auth.signup_token_invalid_or_expired'));
        }
        if (password !== confirm) {
          throw new Error(t('web.auth.finish_passwords_mismatch'));
        }
        const lengthError = passwordLengthError(password);
        if (lengthError) {
          throw new Error(lengthError);
        }
        const client = await finishSignup(
          signupToken,
          name.trim() || undefined,
          password,
          newsletterOptIn,
        );
        setClient(client);
        setName('');
        setPassword('');
        setConfirm('');
        navigate(toParam || '/', true);
      } else if (authMode === 'forgot') {
        await api.requestPasswordReset(email);
        setStatus(t('web.forgot.status_sent'));
      } else {
        if (!resetToken) {
          throw new Error(t('web.reset.token_missing'));
        }
        if (!resetTokenValid) {
          throw new Error(t('web.reset.token_invalid_or_expired'));
        }
        if (password !== confirm) {
          throw new Error(t('web.auth.reset_passwords_mismatch'));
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
              message: t('web.reset.success'),
              isError: false,
            }),
          );
        }
        setPassword('');
        setConfirm('');
        navigate('/', true);
      }
    } catch (err: unknown) {
      setError(
        describeError(
          err,
          authMode === 'login'
            ? t('web.login.error_fallback')
            : authMode === 'forgot'
              ? t('web.forgot.error_fallback')
              : authMode === 'reset'
                ? t('web.reset.error_fallback')
                : t('web.auth.error_fallback'),
        ),
      );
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
          <h1 class="auth-title">{t('web.auth.title')}</h1>
        </div>
        <p class="auth-subtitle">{t('web.auth.subtitle')}</p>

        <Alert variant="info" class="auth-dev-warning">
          {tx('web.auth.dev_warning', {
            link: (words) => <a href={`${LANDING_URL}/help/reporting-an-issue`}>{words}</a>,
          })}
        </Alert>

        {(authMode === 'login' || authMode === 'signup') && (
          <SegmentedControl
            segments={[
              { label: t('web.auth.tab_log_in'), value: 'login' },
              { label: t('web.auth.tab_sign_up'), value: 'signup' },
            ]}
            value={authMode}
            onChange={(value) => navigate(value === 'login' ? loginUrl : signupUrl)}
            class="auth-tabs"
          />
        )}

        {authMode === 'forgot' && <p class="hint-text auth-flow-hint">{t('web.forgot.hint')}</p>}
        {authMode === 'reset' && (
          <>
            <p class="hint-text auth-flow-hint">{t('web.reset.hint')}</p>
            <Alert variant="warning" class="auth-flow-hint">
              {t('web.reset.warning')}
            </Alert>
          </>
        )}
        {authMode === 'finish-signup' && (
          <p class="hint-text auth-flow-hint">{t('web.auth.finish_welcome')}</p>
        )}

        <form class="auth-form" method="post" onSubmit={handleSubmit}>
          <Field label={t('web.auth.email_label')} id="email">
            <Input
              id="email"
              name="email"
              type="email"
              value={email}
              onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
              placeholder={t('web.auth.email_placeholder')}
              autoComplete={authMode === 'login' ? 'email' : 'username'}
              required
              readOnly={authMode === 'reset' || authMode === 'finish-signup'}
              tabIndex={authMode === 'reset' || authMode === 'finish-signup' ? -1 : undefined}
            />
          </Field>

          {authMode === 'finish-signup' && (
            <Field label={t('web.auth.name_label')} id="name">
              <Input
                id="name"
                name="name"
                type="text"
                value={name}
                onInput={(e) => setName((e.target as HTMLInputElement).value)}
                placeholder={t('web.auth.name_placeholder')}
                autoComplete="name"
              />
            </Field>
          )}

          {authMode !== 'forgot' && authMode !== 'signup' && (
            <PasswordField
              label={
                authMode === 'reset'
                  ? t('web.reset.password_label')
                  : authMode === 'finish-signup'
                    ? t('web.auth.new_password_label')
                    : t('web.login.password_label')
              }
              id="password"
              name="password"
              value={password}
              onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
              placeholder={
                authMode === 'login'
                  ? t('web.login.password_placeholder')
                  : authMode === 'reset'
                    ? t('web.reset.password_placeholder')
                    : t('web.auth.new_password_placeholder')
              }
              autoComplete={authMode === 'login' ? 'current-password' : 'new-password'}
              required
              disabled={
                (authMode === 'reset' && !resetTokenValid) ||
                (authMode === 'finish-signup' && !signupTokenValid)
              }
              helpText={
                isNewPassword
                  ? authMode === 'reset'
                    ? t('web.reset.password_help', { count: MIN_PASSWORD_LENGTH })
                    : t('web.auth.password_help', { count: MIN_PASSWORD_LENGTH })
                  : undefined
              }
              error={
                isNewPassword && password.length > 0 && password.length < MIN_PASSWORD_LENGTH
                  ? (passwordLengthError(password) ?? undefined)
                  : undefined
              }
            />
          )}

          <PwnedPasswordWarning count={pwnedCount} class="auth-flow-hint" linkClass="auth-link" />

          {(authMode === 'reset' || authMode === 'finish-signup') && (
            <PasswordField
              label={
                authMode === 'reset' ? t('web.reset.confirm_label') : t('web.auth.confirm_label')
              }
              id="password-confirm"
              name="password-confirm"
              value={confirm}
              onInput={(e) => setConfirm((e.target as HTMLInputElement).value)}
              placeholder={
                authMode === 'reset'
                  ? t('web.reset.confirm_placeholder')
                  : t('web.auth.confirm_placeholder')
              }
              autoComplete="new-password"
              required
              disabled={
                (authMode === 'reset' && !resetTokenValid) ||
                (authMode === 'finish-signup' && !signupTokenValid)
              }
            />
          )}

          {requiresTermsAcceptance && (
            <div class="auth-terms">
              <Checkbox
                id="accept-terms"
                name="accept-terms"
                checked={acceptedTerms}
                onChange={(e) => setAcceptedTerms((e.target as HTMLInputElement).checked)}
                disabled={authMode === 'finish-signup' && !signupTokenValid}
              />
              <label class="hint-text auth-terms-label" for="accept-terms">
                {tx('web.auth.accept_terms_label', {
                  terms: (words) => (
                    <a
                      class="auth-link"
                      href={`${LANDING_URL}/terms`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {words}
                    </a>
                  ),
                  privacy: (words) => (
                    <a
                      class="auth-link"
                      href={`${LANDING_URL}/privacy`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {words}
                    </a>
                  ),
                })}
              </label>
            </div>
          )}

          {authMode === 'finish-signup' && (
            <div class="auth-terms">
              <Checkbox
                id="newsletter-opt-in"
                name="newsletter-opt-in"
                checked={newsletterOptIn}
                onChange={(e) => setNewsletterOptIn((e.target as HTMLInputElement).checked)}
                disabled={!signupTokenValid}
              />
              <label class="hint-text auth-terms-label" for="newsletter-opt-in">
                {t('web.auth.newsletter_label')}
              </label>
            </div>
          )}

          {(authMode === 'signup' || authMode === 'finish-signup') && (
            <p class="hint-text">{t('web.auth.encryption_hint')}</p>
          )}

          {authMode === 'signup' && <Turnstile key={turnstileKey} onToken={setTurnstileToken} />}

          {status && <Alert variant="success">{status}</Alert>}
          {error && <Alert variant="error">{error}</Alert>}

          <Button
            variant="primary"
            type="submit"
            class="auth-submit"
            disabled={
              loading ||
              (requiresTermsAcceptance && !acceptedTerms) ||
              (authMode === 'signup' && TURNSTILE_SITE_KEY !== '' && !turnstileToken)
            }
          >
            {loading
              ? authMode === 'login'
                ? t('web.login.please_wait')
                : authMode === 'signup'
                  ? t('web.auth.signup_please_wait')
                  : authMode === 'finish-signup'
                    ? t('web.auth.please_wait')
                    : authMode === 'forgot'
                      ? t('web.forgot.please_wait')
                      : t('web.reset.please_wait')
              : authMode === 'login'
                ? t('web.login.submit')
                : authMode === 'signup'
                  ? t('web.auth.submit_signup')
                  : authMode === 'finish-signup'
                    ? t('web.auth.submit_finish_signup')
                    : authMode === 'forgot'
                      ? t('web.forgot.submit')
                      : t('web.reset.submit')}
          </Button>
        </form>

        <div class="auth-links">
          {authMode === 'login' && (
            <a class="auth-link" href={forgotUrl}>
              {t('web.login.forgot_password')}
            </a>
          )}
          {(authMode === 'forgot' || authMode === 'reset') && (
            <a class="auth-link" href={loginUrl}>
              {t('web.auth.back_to_login')}
            </a>
          )}
        </div>

        <Dialog dialogRef={signupVerificationDialogRef}>
          <DialogHeader>{t('web.auth.signup_dialog_heading')}</DialogHeader>
          <p class="invite-desc">
            {t('web.auth.signup_dialog_sent', {
              email: signupVerificationEmail || t('web.auth.signup_dialog_your_email'),
            })}
          </p>
          <DialogActions>
            <Button
              variant="primary"
              type="button"
              onClick={() => signupVerificationDialogRef.current?.close()}
            >
              {t('web.auth.signup_dialog_close')}
            </Button>
          </DialogActions>
        </Dialog>
      </Card>
    </div>
  );
}
