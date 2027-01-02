import { useEffect, useState } from 'preact/hooks';
import { api } from '../../utils/api';
import { Card, Button } from '@virtueinitiative/shared-web';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { t } from '../../generated/text';
import '../../styles/email-link.css';

type State = 'loading' | 'success' | 'error';

export function VerifyEmail() {
  const [state, setState] = useState<State>('loading');
  useDocumentTitle(t('web.verify_email.document_title'));

  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get('token');
    if (!token) {
      setState('error');
      return;
    }
    api
      .verifyEmail(token)
      .then(() => setState('success'))
      .catch(() => setState('error'));
  }, []);

  return (
    <div class="email-link-page">
      <Card class="email-link-card">
        {state === 'loading' && <p>{t('web.verify_email.loading')}</p>}
        {state === 'success' && (
          <>
            <h2>{t('web.verify_email.success_heading')}</h2>
            <p>{t('web.verify_email.success_body')}</p>
            <Button variant="primary" onClick={() => (window.location.href = '/settings')}>
              {t('web.verify_email.success_button')}
            </Button>
          </>
        )}
        {state === 'error' && (
          <>
            <h2>{t('web.verify_email.error_heading')}</h2>
            <p>{t('web.verify_email.error_body')}</p>
          </>
        )}
      </Card>
    </div>
  );
}
