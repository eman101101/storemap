import { useEffect, useRef, useState } from 'react';
import { register } from '@teamhanko/hanko-elements';
import { api } from '../api';
import { useAuth } from '../contexts';
import { setHankoInstance } from '../lib/hankoSession';

/**
 * The <hanko-auth> widget (hanko.io): passkeys, email passcodes and social
 * sign-in in one embedded flow. Lives in its own module so the ~165 kB of
 * widget code is only downloaded when the sign-in modal opens — shoppers never
 * sign in, and shouldn't pay for it.
 *
 * When the widget creates a session it writes a JWT to a `hanko` cookie; this
 * component exchanges that for an app session (POST /api/auth/hanko).
 */

export default function HankoAuth({ onSignedIn }: { onSignedIn: () => void }) {
  const { providers } = useAuth();
  const [error, setError] = useState('');
  // the callback is a fresh function every parent render — hold it in a ref so
  // the effect (and its register()/subscription) runs once per tenant URL
  const signedInRef = useRef(onSignedIn);
  useEffect(() => {
    signedInRef.current = onSignedIn;
  }, [onSignedIn]);

  useEffect(() => {
    const apiUrl = providers.hankoApiUrl;
    if (!apiUrl) return;
    let cleanup: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      try {
        const { hanko } = await register(apiUrl);
        setHankoInstance(hanko);
        if (cancelled) return;
        cleanup = hanko.onSessionCreated(async () => {
          try {
            await api.hankoExchange();
            signedInRef.current();
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Sign-in could not be completed');
          }
        }, true);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load sign-in');
      }
    })();
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [providers.hankoApiUrl]);

  return (
    <div>
      {error && <div className="error-note" role="alert">{error}</div>}
      {/* the custom element is defined by register() above; React renders the
          tag and the widget upgrades it in place */}
      <hanko-auth />
    </div>
  );
}
