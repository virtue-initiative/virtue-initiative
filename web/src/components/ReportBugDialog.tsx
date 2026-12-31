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
import { api, describeError, useUser } from '../utils/api';
import { t } from '../generated/text';

type ReportBugDialogProps = {
  dialogRef: { current: HTMLDialogElement | null };
};

export function ReportBugDialog({ dialogRef }: ReportBugDialogProps) {
  const [message, setMessage] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const once = useSingleFlight();
  const { push: pushToast } = useToast();
  const user = useUser();

  function close() {
    dialogRef.current?.close();
  }

  function handleClose() {
    setMessage('');
    setContactEmail('');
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
          page: window.location.origin + window.location.pathname,
        });
        pushToast(t('web.report_bug.thanks'), 'success');
        close();
      } catch (err) {
        const message = describeError(err, t('web.report_bug.failed'));
        if (message) pushToast(message, 'error');
      } finally {
        setLoading(false);
      }
    });
  }

  return (
    <Dialog dialogRef={dialogRef} onClose={handleClose} busy={loading}>
      <DialogHeader>{t('web.report_bug.title')}</DialogHeader>
      <form onSubmit={handleSubmit}>
        <Alert variant="info">{t('web.report_bug.info')}</Alert>
        <Field label={t('web.report_bug.message_label')}>
          <Textarea
            value={message}
            onInput={(e) => setMessage((e.target as HTMLTextAreaElement).value)}
            placeholder={t('web.report_bug.message_placeholder')}
            rows={5}
            required
            autoFocus
          />
        </Field>
        <Field
          label={t('web.report_bug.email_label')}
          helpText={
            user?.email
              ? t('web.report_bug.email_help_with_account', { email: user.email })
              : t('web.report_bug.email_help')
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
            {t('web.report_bug.cancel')}
          </Button>
          <Button variant="primary" type="submit" disabled={loading || !message.trim()}>
            {loading ? t('web.report_bug.sending') : t('web.report_bug.send')}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
