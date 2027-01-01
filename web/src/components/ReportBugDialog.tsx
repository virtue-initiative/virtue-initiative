import { useState } from 'preact/hooks';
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
  useToast,
} from '@virtueinitiative/shared-web';
import { api, describeDialogError, useUser } from '../utils/api';

type ReportBugDialogProps = {
  dialogRef: { current: HTMLDialogElement | null };
};

export function ReportBugDialog({ dialogRef }: ReportBugDialogProps) {
  const [message, setMessage] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const once = useSingleFlight();
  const { push: pushToast } = useToast();
  const user = useUser();

  function close() {
    dialogRef.current?.close();
  }

  function handleClose() {
    setMessage('');
    setContactEmail('');
    setError('');
  }

  async function handleSubmit(e: Event) {
    e.preventDefault();
    await once(async () => {
      setLoading(true);
      setError('');
      try {
        await api.reportBug({
          message,
          contact_email: contactEmail.trim() || undefined,
          platform: 'web',
          page: window.location.origin + window.location.pathname,
        });
        pushToast('Thanks for the report — we’ll take a look.', 'success');
        close();
      } catch (err) {
        setError(describeDialogError(err, 'Failed to send report'));
      } finally {
        setLoading(false);
      }
    });
  }

  return (
    <Dialog dialogRef={dialogRef} onClose={handleClose} busy={loading}>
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
        {error && <Alert variant="error">{error}</Alert>}
        <DialogActions>
          <Button variant="ghost" type="button" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={loading || !message.trim()}>
            {loading ? 'Sending…' : 'Send report'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
