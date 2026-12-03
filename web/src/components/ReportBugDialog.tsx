import { useEffect, useState } from 'preact/hooks';
import { useLocation } from 'preact-iso';
import { useSingleFlight } from '../hooks/usePromise';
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
  useToast,
} from '@virtueinitiative/shared-web';
import { api, describeError, useUser } from '../utils/api';

type ReportBugDialogProps = {
  dialogRef: { current: HTMLDialogElement | null };
};

export function ReportBugDialog({ dialogRef }: ReportBugDialogProps) {
  const [prefill, setPrefill] = useState(issueReportPrefill);
  const [message, setMessage] = useState(prefill);
  const [contactEmail, setContactEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const once = useSingleFlight();
  const { push: pushToast } = useToast();
  const user = useUser();
  const { path } = useLocation();

  // A fresh description for the page now showing (WEB-064).
  function reset() {
    const next = issueReportPrefill();
    setPrefill(next);
    setMessage(next);
    setContactEmail('');
  }

  useEffect(reset, [path]);

  function close() {
    dialogRef.current?.close();
  }

  async function handleSubmit(e: Event) {
    e.preventDefault();
    await once(async () => {
      setLoading(true);
      try {
        await api.reportBug({
          message,
          contact_email: contactEmail.trim() || undefined,
          platform: 'web',
        });
        pushToast('Thanks for the report — we’ll take a look.', 'success');
        close();
      } catch (err) {
        const message = describeError(err, 'Failed to send report');
        if (message) pushToast(message, 'error');
      } finally {
        setLoading(false);
      }
    });
  }

  return (
    <Dialog dialogRef={dialogRef} onClose={reset} busy={loading}>
      <DialogHeader>Report an issue</DialogHeader>
      <form onSubmit={handleSubmit}>
        <Alert variant="info">
          If this is about your monitoring logs or screenshots, report it from the Virtue client app
          on that device instead — it can attach the relevant logs automatically.
        </Alert>
        <Field label="What went wrong?">
          <Textarea
            value={message}
            onInput={(e) => setMessage((e.target as HTMLTextAreaElement).value)}
            onFocus={(e) => startAtTop(e.target as HTMLTextAreaElement, prefill)}
            placeholder="Describe what happened and what you expected instead."
            rows={5}
            required
            autoFocus
          />
        </Field>
        <Field
          label="Contact email (optional)"
          helpText={
            user?.email
              ? `Leave blank to use your account email (${user.email}).`
              : 'In case we need more details.'
          }
        >
          <Input
            type="email"
            value={contactEmail}
            onInput={(e) => setContactEmail((e.target as HTMLInputElement).value)}
            placeholder="you@example.com"
          />
        </Field>
        <DialogActions>
          <Button variant="ghost" type="button" onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            disabled={loading || !hasDescription(message, prefill)}
          >
            {loading ? 'Sending…' : 'Send report'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
