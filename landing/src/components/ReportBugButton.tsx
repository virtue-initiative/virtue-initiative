import { useEffect, useRef, useState } from 'preact/hooks';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogHeader,
  Field,
  Input,
  Textarea,
} from '@virtueinitiative/shared-web';
import { API_URL } from '../lib/api-url';

type ReportBugButtonProps = {
  // Without a variant the trigger is the footer's plain link-style button.
  variant?: 'primary' | 'outline';
  label?: string;
};

export function ReportBugButton({ variant, label = 'Report an issue' }: ReportBugButtonProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [message, setMessage] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  // 'warning' is the step shown in place of the form (LAND-011).
  const [step, setStep] = useState<'form' | 'warning' | 'addEmail'>('form');
  const formRef = useRef<HTMLFormElement>(null);
  const warningRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (step === 'warning')
      warningRef.current?.querySelector<HTMLButtonElement>('button:last-of-type')?.focus();
    if (step === 'addEmail') {
      formRef.current?.querySelector<HTMLInputElement>('input[type="email"]')?.focus();
    }
  }, [step]);

  function open() {
    setMessage('');
    setContactEmail('');
    setError(null);
    setSent(false);
    setStep('form');
    dialogRef.current?.showModal();
  }

  function close() {
    dialogRef.current?.close();
  }

  function handleSubmit(e: Event) {
    e.preventDefault();
    if (!contactEmail.trim()) {
      setStep('warning');
      return;
    }
    void send();
  }

  async function send() {
    setStep('form');
    setError(null);
    setSubmitting(true);
    try {
      const form = new FormData();
      form.set(
        'metadata',
        JSON.stringify({
          message,
          contact_email: contactEmail.trim() || undefined,
          platform: 'web',
          page: window.location.origin + window.location.pathname,
        }),
      );
      const response = await fetch(`${API_URL}/bug-report`, { method: 'POST', body: form });
      if (!response.ok) {
        throw new Error(`Report failed (${response.status})`);
      }
      setSent(true);
    } catch (err) {
      console.error(err);
      setError('Something went wrong sending your report. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      {variant ? (
        <Button variant={variant} type="button" onClick={open}>
          {label}
        </Button>
      ) : (
        <button type="button" class="footer-link-button" onClick={open}>
          {label}
        </button>
      )}
      <Dialog dialogRef={dialogRef}>
        <DialogHeader>Report an issue</DialogHeader>
        {sent ? (
          <>
            <p>Thanks for the report — we’ll take a look.</p>
            <DialogActions>
              <Button variant="primary" type="button" onClick={close}>
                Close
              </Button>
            </DialogActions>
          </>
        ) : null}
        {!sent && step === 'warning' && (
          <div ref={warningRef}>
            <p>We won&apos;t be able to reply to you without your email address.</p>
            <DialogActions>
              <Button variant="ghost" type="button" onClick={send}>
                Send anyway
              </Button>
              <Button variant="primary" type="button" onClick={() => setStep('addEmail')}>
                Add email
              </Button>
            </DialogActions>
          </div>
        )}
        {!sent && (
          <form
            ref={formRef}
            onSubmit={handleSubmit}
            // Not `hidden`: the dialog's styles set `display` on its form.
            style={step === 'warning' ? { display: 'none' } : undefined}
          >
            <Alert variant="info">
              If this is about your monitoring activity or screenshots, report it from the Virtue
              client app on that device instead — it can attach the relevant logs automatically.
            </Alert>
            <Field label="What went wrong?">
              <Textarea
                value={message}
                onInput={(e) => setMessage((e.target as HTMLTextAreaElement).value)}
                placeholder="Describe what happened and what you expected instead."
                rows={5}
                required
                autoFocus
              />
            </Field>
            <Field label="Contact email (optional)" helpText="In case we need more details.">
              <Input
                type="email"
                value={contactEmail}
                onInput={(e) => setContactEmail((e.target as HTMLInputElement).value)}
                placeholder="you@example.com"
              />
            </Field>
            {error && <Alert variant="error">{error}</Alert>}
            <DialogActions>
              <Button variant="ghost" type="button" onClick={close}>
                Cancel
              </Button>
              <Button variant="primary" type="submit" disabled={submitting || !message.trim()}>
                {submitting ? 'Sending…' : 'Send report'}
              </Button>
            </DialogActions>
          </form>
        )}
      </Dialog>
    </>
  );
}
