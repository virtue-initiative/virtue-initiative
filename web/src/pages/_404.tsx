import { Button } from '@virtueinitiative/shared-web';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { t } from '../generated/text';
import './404.css';

export function NotFound() {
  useDocumentTitle(t('web.not_found.document_title'));
  return (
    <div class="not-found">
      <h1 class="not-found-title">{t('web.not_found.heading')}</h1>
      <p class="not-found-message">{t('web.not_found.message')}</p>
      <div class="not-found-actions">
        <Button href="/" variant="primary">
          {t('web.not_found.dashboard_button')}
        </Button>
        <Button href="/settings" variant="ghost">
          {t('web.not_found.settings_button')}
        </Button>
      </div>
    </div>
  );
}
