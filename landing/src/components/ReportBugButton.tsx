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
  hasDescription,
  issueReportPrefill,
  startAtTop,
} from '@virtueinitiative/shared-web';
import { API_URL } from '../lib/api-url';

type ReportBugButtonProps = {
  // Without a variant the trigger is the footer's plain link-style button.
  variant?: 'primary' | 'outline';
  label?: string;
};

export function ReportBugButton({ variant, label = 'Report an issue' }: ReportBugButtonProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [prefill, setPrefill] = useState('');
  const [message, setMessage] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [openCount, setOpenCount] = useState(0);

  // Shown after the prefill has rendered, so the field has it when it takes
  // focus and the cursor can start above the page line.
  useEffect(() => {
    if (openCount > 0) dialogRef.current?.showModal();
  }, [openCount]);

  function open() {
    const next = issueReportPrefill();
    setPrefill(next);
    setMessage(next);
    setContactEmail('');
    setError(null);
    setSent(false);
    setOpenCount((count) => count + 1);
  }

  function close() {
    dialogRef.current?.close();
  }

  async function handleSubmit(e: Event) {
    e.preventDefault();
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
        ) : (
          <form onSubmit={handleSubmit}>
            <Alert variant="info">
              If this is about your monitoring logs or screenshots, report it from the Virtue client
              app on that device instead — it can attach the relevant logs automatically.
            </Alert>
            <Field label="What went wrong?">
              <Textarea
                value={message}
                onInput={(e) => setMessage((e.target as HTMLTextAreaElement).value)}
                onFocus={(e: Event) => startAtTop(e.target as HTMLTextAreaElement, prefill)}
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
              <Button
                variant="primary"
                type="submit"
                disabled={submitting || !hasDescription(message, prefill)}
              >
                {submitting ? 'Sending…' : 'Send report'}
              </Button>
            </DialogActions>
          </form>
        )}
      </Dialog>
    </>
  );
}
