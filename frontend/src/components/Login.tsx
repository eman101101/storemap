import { Suspense, lazy, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../App';
import { Modal } from './ui';

/**
 * Sign-in popup. The <hanko-auth> widget (hanko.io) handles passkeys, email
 * passcodes and social sign-in in one embedded flow; it appears once the
 * instance has a Hanko tenant configured. When the widget creates a session
 * it writes a JWT to a `hanko` cookie, and the widget module exchanges it for
 * an app session. The unrestricted dev form stays available on instances that
 * enabled it (private/self-host).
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
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState('');
  // the dev login signs in as whatever address is typed here (empty = the
  // demo owner) — so a self-hoster can open their own account, not just the demo
  const [devEmail, setDevEmail] = useState('');

  if (!open) return null;

  // Sign-ins that leave the page and come back drop any ?next= — park it so
  // App can finish the navigation once the signed-in user appears (see App.tsx)
  const rememberNext = () => {
    if (user || !next || !next.startsWith('/')) return;
    try {
      sessionStorage.setItem('storemap:oauth-next', JSON.stringify({ next, ts: Date.now() }));
    } catch { /* storage unavailable */ }
  };

  const finish = async () => {
    rememberNext();
    await refresh();
    onClose();
    navigate(next || '/dashboard');
  };

  const devLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setLocalError('');
    try {
      await api.devLogin(devEmail.trim() || 'owner@example.com');
      await refresh();
      onClose();
      navigate(next || '/dashboard');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Sign in" onClose={onClose}>
      <p className="muted" style={{ marginTop: -4 }}>
        Create and publish store maps. Shoppers never need an account.
      </p>
      {(error || localError) && <div className="error-note">{error || localError}</div>}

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

      {!providers.hanko && !providers.dev && (
        <p className="muted">
          Sign-in isn't configured on this instance yet. The operator needs to connect a Hanko
          project (see the self-host guide).
        </p>
      )}

      {providers.dev && (
        <form onSubmit={devLogin}>
          {providers.hanko && <div className="divider">or local instance login</div>}
          <label className="field">
            <span>Email <span className="muted">(local instance — no code needed)</span></span>
            <input
              className="input"
              type="email"
              placeholder="owner@example.com"
              value={devEmail}
              onChange={(e) => setDevEmail(e.target.value)}
            />
          </label>
          <button className="btn block" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in without a code'}
          </button>
        </form>
      )}
    </Modal>
  );
}
