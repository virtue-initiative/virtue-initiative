import { Button } from '@virtueinitiative/shared-web';
import { usePromise } from '../hooks/usePromise';
import { cacheClient } from '../utils/cache/client';
import { t } from '../generated/text';

type ClearCacheButtonProps = {
  variant?: 'outline' | 'danger';
};

// Resets the local decrypted-log cache: every tab drops its cache worker, the OPFS files are
// deleted, and every tab reloads onto a fresh worker. Nothing on the server is lost, so there
// is no confirmation step; the app downloads and decrypts the logs again on the next view.
export function ClearCacheButton({ variant = 'outline' }: ClearCacheButtonProps) {
  const [clearing, setClearing] = usePromise();

  function clear() {
    if (!cacheClient) return;
    const client = cacheClient;
    setClearing(() =>
      client.resetCache().then(() => {
        window.location.reload();
      }),
    );
  }

  return (
    <Button variant={variant} type="button" onClick={clear} disabled={!cacheClient || clearing}>
      {clearing ? t('web.clear_cache.clearing') : t('web.clear_cache.button')}
    </Button>
  );
}
