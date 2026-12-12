import { useEffect, useState } from 'preact/hooks';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import './style.css';

/** Written into every build by shared-web/notices.ts (WEB-075). */
const NOTICES_URL = '/third-party-licenses.txt';

type Notices = { status: 'loading' } | { status: 'failed' } | { status: 'loaded'; text: string };

/** Third party licenses (WEB-075). Open to signed-in and signed-out users. */
export function Licenses() {
  useDocumentTitle('Third party licenses');
  const [notices, setNotices] = useState<Notices>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch(NOTICES_URL);
        // A server that answers an unknown path with the app's own page is not the file.
        const isText = response.headers.get('content-type')?.startsWith('text/plain');
        if (!response.ok || !isText) throw new Error(`Unexpected response ${response.status}`);
        const text = await response.text();
        if (!cancelled) setNotices({ status: 'loaded', text });
      } catch {
        if (!cancelled) setNotices({ status: 'failed' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div class="licenses">
      <h1 class="licenses-title">Third party licenses</h1>
      <p class="licenses-intro">
        Virtue is built on software made by other people, and these are their licenses.
      </p>
      {notices.status === 'loading' && <p class="licenses-status">Loading…</p>}
      {notices.status === 'failed' && (
        <p class="licenses-status" role="alert">
          We couldn't load the licenses. You can open <a href={NOTICES_URL}>the file</a> directly.
        </p>
      )}
      {notices.status === 'loaded' && (
        <pre class="licenses-text" tabIndex={0}>
          {notices.text}
        </pre>
      )}
    </div>
  );
}
