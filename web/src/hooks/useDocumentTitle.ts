import { t } from '../generated/text';
import { useEffect } from 'preact/hooks';

/** Names the page in the browser tab (WEB-002). */
export function useDocumentTitle(label: string | null | undefined) {
  useEffect(() => {
    const trimmed = label?.trim();
    if (trimmed) document.title = t('web.app.document_title', { page: trimmed });
  }, [label]);
}
