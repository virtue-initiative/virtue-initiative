import { useEffect, useState } from 'preact/hooks';
import { api, describeError, errorCode, useAPIContext, useUser } from '../../utils/api';
import { Alert, Button, Card } from '@virtueinitiative/shared-web';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import '../../styles/email-link.css';

type State = 'loading' | 'changed' | 'confirmed' | 'sign-in' | 'error';

/** WEB-033 */
export function VerifyEmail() {
  const client = useAPIContext();
  const user = useUser();
  const [state, setState] = useState<State>('loading');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  useDocumentTitle('Verify email');

  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get('token');
    if (!token) {
      setState('error');
      return;
    }
    api
      .verifyEmail(token)
      .then((result) => {
        setState(result.purpose === 'email_verification' ? 'confirmed' : 'changed');
        void client?.refreshUser();
      })
      .catch((err: unknown) =>
        setState(errorCode(err) === 'sign_in_to_confirm' ? 'sign-in' : 'error'),
      );
  }, []);

  async function run(action: () => Promise<void>, fallback: string) {
    setBusy(true);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setNotice(describeError(err, fallback));
    } finally {
      setBusy(false);
    }
  }

  const logOut = () => run(() => client!.logout(), 'Failed to log out');
  const resend = () =>
    run(async () => {
      await api.sendConfirmationEmail();
      setNotice('Email sent. Check your inbox and spam folder.');
    }, 'Failed to send the email.');

  const loginUrl = `/login?to=${encodeURIComponent(window.location.pathname + window.location.search)}`;

  return (
    <div class="email-link-page">
      <Card class="email-link-card">
        {state === 'loading' && <p>Verifying…</p>}
        {state === 'changed' && (
          <>
            <h2>Email updated</h2>
            <p>Your email address has been successfully updated.</p>
            <Button variant="primary" onClick={() => (window.location.href = '/settings')}>
              Go to settings
            </Button>
          </>
        )}
        {state === 'confirmed' && (
          <>
            <h2>Email confirmed</h2>
            <p>Thanks, your email address is confirmed.</p>
            <Button variant="primary" onClick={() => (window.location.href = '/')}>
              Go to Virtue
            </Button>
          </>
        )}
        {state === 'sign-in' && (
          <>
            <h2>Sign in to confirm your email</h2>
            <p>Sign in to the account you made with this email address.</p>
            {client ? (
              <>
                <p>
                  You are signed in to <strong>{user?.email ?? 'another account'}</strong>.
                </p>
                <Button variant="primary" type="button" disabled={busy} onClick={logOut}>
                  Log out
                </Button>
              </>
            ) : (
              <Button variant="primary" onClick={() => (window.location.href = loginUrl)}>
                Log in
              </Button>
            )}
            <p>If you did not make an account, you can ignore the email.</p>
          </>
        )}
        {state === 'error' && (
          <>
            <h2>Verification failed</h2>
            <p>This verification link is invalid or has expired.</p>
            {user && !user.email_verified && (
              <Button variant="primary" type="button" disabled={busy} onClick={resend}>
                Resend email
              </Button>
            )}
          </>
        )}
        {notice && <Alert variant="info">{notice}</Alert>}
      </Card>
    </div>
  );
}
