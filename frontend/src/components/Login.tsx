import { Suspense, lazy, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts';
import { Modal } from './ui';
import EmailAuth from './EmailAuth';

/**
 * Sign-in popup. The <hanko-auth> widget (hanko.io) handles passkeys, email
 * passcodes and social sign-in in one embedded flow; it appears once the
 * instance has a Hanko tenant configured. When the widget creates a session
 * it writes a JWT to a `hanko` cookie, and the widget module exchanges it for
 * an app session.
 *
 * An instance can instead keep its own email-and-password sign-in (the
 * Worker's SIGNIN_PROVIDER): then the form here is the way in (EmailAuth.tsx),
 * and where both are offered the visitor is asked which to use. Neither
 * offered, nothing is shown but the word that sign-in is not set up — there is
 * no way in that is not switched on.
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

  // the one sign-in offered needs no choosing; neither does the choice of one of two
  const both = providers.hanko && Boolean(providers.email);
  const neither = !providers.hanko && !providers.email;

  return (
    <Modal title="Sign in" onClose={onClose}>
      <p className="muted" style={{ marginTop: -4 }}>
        Create and publish store maps. Shoppers never need an account.
      </p>
      {error && <div className="error-note">{error}</div>}

      {both && <Ways onHanko={rememberNext} finish={finish} />}
      {providers.hanko && !both && (
        <Suspense fallback={<p className="muted">Loading sign-in…</p>}>
          <HankoAuth
            onSignedIn={() => {
              rememberNext();
              void finish();
            }}
          />
        </Suspense>
      )}
      {providers.email && !both && (
        <EmailAuth
          onSignedIn={() => {
            rememberNext();
            void finish();
          }}
        />
      )}

      {neither && (
        <p className="muted">
          Sign-in isn't configured on this instance yet. The site operator needs to connect a Hanko project, or switch on email sign-in.
        </p>
      )}
    </Modal>
  );
}

/** An instance with both sign-ins: which one this visit uses. The choice is asked for first; either can be left for the other. */
function Ways({ onHanko, finish }: { onHanko: () => void; finish: () => Promise<void> }) {
  const [way, setWay] = useState<'hanko' | 'email' | null>(null);
  // a sign-in made with Hanko may have left the page and come back: its ?next= is parked before the app hears of it
  const signedIn = (park: () => void) => () => {
    park();
    void finish();
  };
  return (
    <div>
      {way === null && (
        <div className="login-ways">
          <button type="button" className="btn block" onClick={() => setWay('hanko')}>Continue with a passkey or a one-time code</button>
          <button type="button" className="btn block" onClick={() => setWay('email')}>Continue with email and password</button>
        </div>
      )}
      {way === 'hanko' && (
        <>
          <Suspense fallback={<p className="muted">Loading sign-in…</p>}>
            <HankoAuth onSignedIn={signedIn(onHanko)} />
          </Suspense>
          <p className="auth-switch">
            <button type="button" className="auth-link" onClick={() => setWay(null)}>Other ways to sign in</button>
          </p>
        </>
      )}
      {way === 'email' && (
        <>
          <EmailAuth onSignedIn={signedIn(() => {})} />
          <p className="auth-switch">
            <button type="button" className="auth-link" onClick={() => setWay(null)}>Other ways to sign in</button>
          </p>
        </>
      )}
    </div>
  );
}
