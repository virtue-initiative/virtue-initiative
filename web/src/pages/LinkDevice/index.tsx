import { useEffect, useState } from 'preact/hooks';
import { api, describeError, useUser } from '../../utils/api';
import { approveDeviceLink, approvedDeviceName } from '../../utils/device-link';
import { Alert, Button, Card, Field, Input } from '@virtueinitiative/shared-web';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import '../../styles/email-link.css';

function navigate(path: string, replace = false) {
  window.history[replace ? 'replaceState' : 'pushState']({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

const PLATFORM_NAMES: Record<string, string> = {
  android: 'Android',
  ios: 'iOS',
  linux: 'Linux',
  macos: 'macOS',
  windows: 'Windows',
};

type LinkState =
  | { status: 'enter'; error: string | null }
  | { status: 'loading' }
  | { status: 'ask'; name: string; platform: string }
  | { status: 'done'; name: string };

/** The code as devices show it, whichever way it was typed. */
function displayCode(code: string) {
  return code
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .replace(/^(.{4})(.+)$/, '$1-$2');
}

/** WEB-076: signs in the device that shows this code. */
export function LinkDevice() {
  useDocumentTitle('Sign in a device');
  const user = useUser();
  const [code, setCode] = useState(
    () => new URLSearchParams(window.location.search).get('code')?.trim() ?? '',
  );
  const [typed, setTyped] = useState('');
  const [state, setState] = useState<LinkState>(
    code ? { status: 'loading' } : { status: 'enter', error: null },
  );
  const [approving, setApproving] = useState(false);
  const [approveError, setApproveError] = useState<string | null>(null);

  useEffect(() => {
    if (!code) return;
    const approved = approvedDeviceName(code);
    if (approved !== null) {
      setState({ status: 'done', name: approved });
      return;
    }
    let cancelled = false;
    setState({ status: 'loading' });
    api
      .getDeviceLink(code)
      .then((link) => {
        if (cancelled) return;
        setState(
          link.approved
            ? { status: 'done', name: link.name }
            : { status: 'ask', name: link.name, platform: link.platform },
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setCode('');
        setState({ status: 'enter', error: describeError(err, 'Failed to look up this code.') });
      });
    return () => {
      cancelled = true;
    };
  }, [code]);

  function submitCode(e: Event) {
    e.preventDefault();
    const next = typed.trim();
    if (!next) return;
    navigate(`/link?code=${encodeURIComponent(next)}`, true);
    setCode(next);
  }

  async function approve(name: string) {
    setApproving(true);
    setApproveError(null);
    try {
      await approveDeviceLink(code, name);
      setState({ status: 'done', name });
    } catch (err) {
      setApproveError(describeError(err, 'Failed to sign in this device.'));
    } finally {
      setApproving(false);
    }
  }

  return (
    <div class="email-link-page">
      <Card class="email-link-card">
        {state.status === 'loading' && <p>Loading…</p>}
        {state.status === 'enter' && (
          <form class="email-link-form" onSubmit={submitCode}>
            <h2>Sign in a device</h2>
            <p>Enter the code that Virtue shows on your device.</p>
            <Field label="Code" id="device-code">
              <Input
                id="device-code"
                value={typed}
                onInput={(e) => setTyped((e.target as HTMLInputElement).value)}
                placeholder="XXXX-XXXX"
                autoComplete="off"
                autoCapitalize="characters"
                spellcheck={false}
                required
              />
            </Field>
            {state.error && <Alert variant="error">{state.error}</Alert>}
            <Button variant="primary" type="submit">
              Continue
            </Button>
          </form>
        )}
        {state.status === 'ask' && (
          <>
            <h2>Sign in {state.name}?</h2>
            <p>
              This {PLATFORM_NAMES[state.platform] ?? state.platform} device will be signed in to{' '}
              <strong>{user?.email ?? 'your account'}</strong>, and its activity will be shared with
              your partners.
            </p>
            <p>
              Check that your device shows the code{' '}
              <strong class="email-link-code">{displayCode(code)}</strong>. Only continue if you
              have this device and just started signing in on it.
            </p>
            {approveError && <Alert variant="error">{approveError}</Alert>}
            <Button
              variant="primary"
              type="button"
              disabled={approving}
              onClick={() => approve(state.name)}
            >
              {approving ? 'Signing in…' : 'Sign in this device'}
            </Button>
          </>
        )}
        {state.status === 'done' && (
          <>
            <h2>Device signed in</h2>
            <p>
              {state.name} is signed in. Go back to Virtue on that device to finish setting it up.
            </p>
            <Button variant="primary" type="button" onClick={() => navigate('/partners')}>
              Invite a partner
            </Button>
          </>
        )}
      </Card>
    </div>
  );
}
