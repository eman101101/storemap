import { Suspense, lazy } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../App';
import { Modal } from './ui';

/**
 * Sign-in popup. The <hanko-auth> widget (hanko.io) handles passkeys, email
 * passcodes and social sign-in in one embedded flow; it appears once the
 * instance has a Hanko tenant configured. When the widget creates a session
 * it writes a JWT to a `hanko` cookie, and the widget module exchanges it for
 * an app session. Hanko is the only way in — there is no built-in local login.
 */

// the widget is ~165 kB — only downloaded when someone actually opens sign-in.
// Nothing here may re-export from that module, or it lands back in the main bundle.
const HankoAuth = lazy(() => import('./HankoAuth'));

export default function LoginModal({
  open, onClose, next, error,
}: {
  open: boolean;
  onClose: () => void;
  next?: string;
  error?: string;
}) {
  const { user, providers, refresh } = useAuth();
  const navigate = useNavigate();

  if (!open) return null;

  // Sign-ins that leave the page and come back drop any ?next= — park it so
  // App can finish the navigation once the signed-in user appears (see App.tsx)
  const rememberNext = () => {
    if (user || !next || !next.startsWith('/')) return;
    try {
      sessionStorage.setItem('storemap:oauth-next', JSON.stringify({ next, ts: Date.now() }));
    } catch { /* storage unavailable */ }
  };

  // a destination is only ever an in-app path — a malformed or external
  // ?next= lands on the dashboard instead of failing the navigation
  const destination = next && next.startsWith('/') ? next : '/dashboard';

  const finish = async () => {
    rememberNext();
    await refresh();
    onClose();
    navigate(destination);
  };

  return (
    <Modal title="Sign in" onClose={onClose}>
      <p className="muted" style={{ marginTop: -4 }}>
        Create and publish store maps. Shoppers never need an account.
      </p>
      {error && <div className="error-note">{error}</div>}

      {providers.hanko && (
        <Suspense fallback={<p className="muted">Loading sign-in…</p>}>
          <HankoAuth
            onSignedIn={() => {
              rememberNext();
              void finish();
            }}
          />
        </Suspense>
      )}

      {!providers.hanko && (
        <p className="muted">
          Sign-in isn't configured on this instance yet. The operator needs to connect a Hanko
          project (see the self-host guide).
        </p>
      )}
    </Modal>
  );
}
