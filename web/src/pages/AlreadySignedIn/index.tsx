import { useState } from 'preact/hooks';
import { Alert, Button, Card } from '@virtueinitiative/shared-web';
import { describeError, useAPIContext, useUser } from '../../utils/api';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import '../../styles/email-link.css';

/**
 * WEB-005: "Create account" on a device opened this browser, which is signed in to an account.
 * Logging out leaves the URL alone, so the sign-up page then opens with the same `to`.
 */
export function AlreadySignedIn({ to }: { to: string }) {
  useDocumentTitle('Already signed in');
  const client = useAPIContext();
  const user = useUser();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function logOut() {
    setBusy(true);
    setError(null);
    try {
      await client!.logout();
    } catch (err) {
      setError(describeError(err, 'Failed to log out.'));
      setBusy(false);
    }
  }

  function useThisAccount() {
    window.history.replaceState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }

  return (
    <div class="email-link-page">
      <Card class="email-link-card">
        <h2>You are already signed in</h2>
        <p>
          This browser is signed in to <strong>{user?.email ?? 'your account'}</strong>. Log out to
          create a new account, or sign in your device to this one.
        </p>
        {error && <Alert variant="error">{error}</Alert>}
        <Button variant="primary" type="button" disabled={busy} onClick={logOut}>
          {busy ? 'Logging out…' : 'Log out and create an account'}
        </Button>
        <Button variant="ghost" type="button" disabled={busy} onClick={useThisAccount}>
          Use this account
        </Button>
      </Card>
    </div>
  );
}
