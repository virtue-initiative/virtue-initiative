import { useEffect, useRef, useState } from 'preact/hooks';
import { useLocation } from 'preact-iso';
import { Button, Dialog, DialogActions, DialogHeader } from '@virtueinitiative/shared-web';
import { api, describeError, useAPIContext, useUser, type User } from '../utils/api';
import './confirm-email.css';

const DAY_MS = 24 * 60 * 60 * 1000;
const REOPEN_MS = 10 * 60 * 1000;
const RETRY_MS = 5_000;

// Pages that a link or a device sent the user to, which a reminder would interrupt.
const QUIET_PATHS = ['/link', '/verify-email', '/invite-accept'];

/** WEB-077: reminds the user to confirm their email, harder once the account is a day old. */
export function ConfirmEmailReminder() {
  const client = useAPIContext();
  const user = useUser();
  const { path } = useLocation();
  const unconfirmed = user !== null && !user.email_verified;

  // The link in the email opens in another tab, so look again when the user comes back here.
  useEffect(() => {
    if (!client || !unconfirmed) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void client.refreshUser();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [client, unconfirmed]);

  if (!unconfirmed || QUIET_PATHS.includes(path)) return null;
  return <Reminder user={user} />;
}

function Reminder({ user }: { user: User }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [dialogDueAt, setDialogDueAt] = useState(() => user.created_at + DAY_MS);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const openWhenDue = () => {
      if (document.querySelector('dialog[open]')) {
        timer = setTimeout(openWhenDue, RETRY_MS);
      } else {
        dialogRef.current?.showModal();
      }
    };
    timer = setTimeout(openWhenDue, Math.max(0, dialogDueAt - Date.now()));
    return () => clearTimeout(timer);
  }, [dialogDueAt]);

  async function resend() {
    setSending(true);
    setResult(null);
    try {
      await api.sendConfirmationEmail();
      setResult('Email sent. Check your inbox and spam folder.');
    } catch (err) {
      setResult(describeError(err, 'Failed to send the email.'));
    } finally {
      setSending(false);
    }
  }

  function changeEmail() {
    dialogRef.current?.close();
    window.history.pushState({}, '', '/settings#email');
    window.dispatchEvent(new PopStateEvent('popstate'));
  }

  const bounced = user.email_bounced_at !== null;
  const message = bounced ? (
    <>
      Email to <strong>{user.email}</strong> bounced, so we can't send you alerts or reports. Change
      it to an address that works.
    </>
  ) : (
    <>
      We sent a link to <strong>{user.email}</strong>. Until you open it, we can't send you alerts
      or reports.
    </>
  );
  const actions = (
    <>
      <Button variant="ghost" type="button" onClick={changeEmail}>
        Change email
      </Button>
      {!bounced && (
        <Button variant="primary" type="button" disabled={sending} onClick={resend}>
          {sending ? 'Sending…' : 'Resend email'}
        </Button>
      )}
    </>
  );

  return (
    <>
      <section
        class="confirm-email-banner vi-alert vi-alert--warning"
        aria-label="Confirm your email"
      >
        <p class="confirm-email-text">
          <strong>Confirm your email.</strong> {message}
        </p>
        <div class="confirm-email-actions">{actions}</div>
        {result && (
          <p class="confirm-email-result" role="status">
            {result}
          </p>
        )}
      </section>
      <Dialog
        dialogRef={dialogRef}
        aria-label="Confirm your email"
        onClose={() => setDialogDueAt(Date.now() + REOPEN_MS)}
      >
        <DialogHeader>Confirm your email</DialogHeader>
        <p class="confirm-email-text">{message}</p>
        {result && <p role="status">{result}</p>}
        <DialogActions>{actions}</DialogActions>
      </Dialog>
    </>
  );
}
