// Installs the Uint8Array base64/hex methods where the browser lacks them.
// Must come before any module that converts a Uint8Array.
import './utils/uint8array-base64';
import * as preact from 'preact';
import {
  LocationProvider,
  Router,
  Route,
  hydrate,
  prerender as ssr,
  useLocation,
} from 'preact-iso';
import { useEffect, useState } from 'preact/hooks';

import { APIProvider, useAPIContext } from './utils/api';
import { Sidebar } from './components/Sidebar';
import { Devices } from './pages/Devices/index';
import { Partners } from './pages/Partners/index';
import { Passwords } from './pages/Passwords/index';
import { Logs } from './pages/Logs/index';
import { Report } from './pages/Report/index';
import { Auth, sameSitePath } from './pages/Auth/index';
import { InviteAccept } from './pages/InviteAccept/index';
import { Settings } from './pages/Settings/index';
import { Admin } from './pages/Admin/index';
import { VerifyEmail } from './pages/VerifyEmail/index';
import { AlreadySignedIn } from './pages/AlreadySignedIn/index';
import { deviceCodeInPath } from './utils/device-link';
import { LinkDevice } from './pages/LinkDevice/index';
import { ConfirmEmailReminder } from './components/ConfirmEmail';
import { NotFound } from './pages/_404';
import { ToastProvider, useToast } from '@virtueinitiative/shared-web';
import { initToast } from './utils/toast';
import './style.css';

// Dev-only: component preview page. The dynamic import keeps it out of the production bundle.
function DevComponentsPage() {
  const [Comp, setComp] = useState<null | (() => preact.JSX.Element)>(null);
  useEffect(() => {
    import('./pages/Dev/Components/index').then((m) => {
      setComp(() => m.ComponentsPage as () => preact.JSX.Element);
    });
  }, []);
  if (!Comp) return <div class="splash">Loading…</div>;
  return <Comp />;
}

const GLOBAL_MESSAGE_KEY = 'virtue_global_link_message';

function navigate(path: string, replace = false) {
  if (typeof window === 'undefined') {
    return;
  }

  const method = replace ? 'replaceState' : 'pushState';
  window.history[method]({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

function GlobalEmailActionHandler() {
  const { path: currentPath } = useLocation();
  const { push } = useToast();

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const stored = window.sessionStorage.getItem(GLOBAL_MESSAGE_KEY);
    if (!stored) return;
    window.sessionStorage.removeItem(GLOBAL_MESSAGE_KEY);
    try {
      const parsed = JSON.parse(stored) as
        { message: string; isError: boolean } | Array<{ message: string; isError: boolean }>;
      const parsedList = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of parsedList.filter(
        (i) => typeof i.message === 'string' && i.message.trim(),
      )) {
        push(item.message, item.isError ? 'error' : 'success');
      }
    } catch {
      window.sessionStorage.removeItem(GLOBAL_MESSAGE_KEY);
    }
  }, [currentPath, push]);

  return null;
}

function RedirectToLogin() {
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const fullPath = window.location.pathname + window.location.search;
    const target = `/login?to=${encodeURIComponent(fullPath)}`;
    if (window.location.pathname !== '/login') {
      navigate(target, true);
    }
  }, []);

  return <div class="splash">Loading…</div>;
}

function RedirectToDashboard() {
  useEffect(() => {
    navigate('/', true);
  }, []);

  return <div class="splash">Loading…</div>;
}

/** WEB-005: signing up is for signed-out users, unless a device sent them to make an account. */
function SignedInSignup() {
  const to = sameSitePath(new URLSearchParams(window.location.search).get('to'));
  return deviceCodeInPath(to) ? <AlreadySignedIn to={to} /> : <RedirectToDashboard />;
}

function AppShell() {
  const api = useAPIContext();
  const authenticated = api !== null;

  return (
    <LocationProvider>
      {!authenticated && (
        <>
          <GlobalEmailActionHandler />
          <Router>
            <Route path="/login" component={() => <Auth mode="login" />} />
            <Route path="/signup" component={() => <Auth mode="signup" />} />
            <Route path="/forgot-password" component={() => <Auth mode="forgot-password" />} />
            <Route path="/verify-email" component={VerifyEmail} />
            <Route default component={RedirectToLogin} />
          </Router>
        </>
      )}

      {authenticated && (
        <div class="app-shell">
          <Sidebar />
          <main class="app-main">
            <ConfirmEmailReminder />
            <GlobalEmailActionHandler />
            <Router>
              <Route path="/login" component={RedirectToDashboard} />
              <Route path="/signup" component={SignedInSignup} />
              <Route path="/forgot-password" component={RedirectToDashboard} />
              <Route path="/" component={Devices} />
              <Route path="/partners" component={Partners} />
              <Route path="/passwords" component={Passwords} />
              <Route path="/report" component={Report} />
              <Route path="/report/:userId" component={Report} />
              <Route path="/logs" component={Logs} />
              <Route path="/logs/list" component={Logs} />
              <Route path="/logs/gallery" component={Logs} />
              <Route path="/logs/:userId" component={Logs} />
              <Route path="/logs/:userId/list" component={Logs} />
              <Route path="/logs/:userId/gallery" component={Logs} />
              <Route path="/settings" component={Settings} />
              {/* Hidden on purpose: no sidebar link, and non-admins see the 404 page. */}
              <Route path="/admin" component={Admin} />
              <Route path="/verify-email" component={VerifyEmail} />
              <Route path="/invite-accept" component={InviteAccept} />
              <Route path="/link" component={LinkDevice} />
              {import.meta.env.DEV && (
                <Route path="/dev/components" component={DevComponentsPage} />
              )}
              <Route default component={NotFound} />
            </Router>
          </main>
        </div>
      )}
    </LocationProvider>
  );
}

function ToastBridge() {
  const { push } = useToast();
  initToast(push);
  return null;
}

export function App() {
  return (
    <ToastProvider>
      <ToastBridge />
      <APIProvider>
        <AppShell />
      </APIProvider>
    </ToastProvider>
  );
}

if (typeof window !== 'undefined') {
  hydrate(<App />, document.getElementById('app'));
}

export async function prerender(data) {
  return await ssr(<App {...data} />);
}
