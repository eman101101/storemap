/**
 * Email-and-password sign-in — the instance's own, where it has switched that
 * on instead of Hanko (SIGNIN_PROVIDER, on the Worker). A sign-up is finished
 * by a link sent to the address; a forgotten password is set again by one;
 * both open on their own pages (EmailLinkPage.tsx).
 *
 * Nothing here says whether an address has an account: the server answers the
 * same either way, and so do these words.
 */
import { useState, type FormEvent } from 'react';
import { api } from '../api';

type Screen = 'signin' | 'signup' | 'forgot' | 'sent';

/** What the "sent" screen says: whether a mail went, and which words it carried. */
type Sent = 'confirm' | 'link' | 'none';

export const MIN_PASSWORD = 8;

export default function EmailAuth({ onSignedIn }: { onSignedIn: () => void }) {
  const [screen, setScreen] = useState<Screen>('signin');
  const [sent, setSent] = useState<Sent>('none');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const go = (to: Screen) => {
    setError('');
    setScreen(to);
  };

  /** One asking of the server: its refusal is shown, never thrown on. */
  const ask = async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  /** A link, asked for because none arrived: the words stay the ones the first mail carried. */
  const sendAgain = () =>
    ask(async () => {
      await api.emailLink(email);
      setSent((was) => (was === 'confirm' ? 'confirm' : 'link'));
    });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void ask(async () => {
      if (screen === 'signup') {
        setSent((await api.emailSignup(email, password)).sent ? 'confirm' : 'none');
        setScreen('sent');
      } else if (screen === 'forgot') {
        await api.emailLink(email);
        setSent('link');
        setScreen('sent');
      } else if (screen === 'signin') {
        await api.emailSignin(email, password);
        onSignedIn();
      }
    });
  };

  const submitWords = busy ? 'One moment…' : screen === 'signup' ? 'Create account' : screen === 'forgot' ? 'Send me a link' : 'Sign in';

  return (
    <form className="email-auth" onSubmit={submit}>
      {error && <div className="error-note" role="alert">{error}</div>}
      {screen === 'sent' ? (
        <>
          {sent === 'confirm' && (
            <p className="auth-note">
              We’ve sent a link to <b>{email}</b>. Open it to confirm your email and finish signing up — or, if that
              email already has an account, to set its password. It works once, for 24 hours.
            </p>
          )}
          {sent === 'link' && (
            <p className="auth-note">
              If <b>{email}</b> has an account, a link is on its way. It sets a new password, and works once, for half an hour.
            </p>
          )}
          {sent === 'none' && <p className="auth-note">Nothing was sent just now. Wait a minute, then ask for it again.</p>}
          <button type="button" className="btn block" disabled={busy} onClick={sendAgain}>
            {busy ? 'One moment…' : 'Send it again'}
          </button>
          <p className="auth-switch">
            <button type="button" className="auth-link" onClick={() => go('signin')}>Back to sign in</button>
          </p>
        </>
      ) : (
        <>
          <label className="field">
            <span>Email</span>
            <input className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          {screen !== 'forgot' && (
            <label className="field">
              <span>Password</span>
              <input
                className="input"
                type="password"
                minLength={MIN_PASSWORD}
                autoComplete={screen === 'signup' ? 'new-password' : 'current-password'}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
          )}
          <button className="btn primary block" disabled={busy}>{submitWords}</button>
          <div className="auth-switch auth-links">
            {screen === 'signin' && (
              <>
                <button type="button" className="auth-link" onClick={() => go('signup')}>Create an account</button>
                <span aria-hidden>·</span>
                <button type="button" className="auth-link" onClick={() => go('forgot')}>Forgot password?</button>
              </>
            )}
            {screen === 'signup' && (
              <button type="button" className="auth-link" onClick={() => go('signin')}>I have an account — sign in</button>
            )}
            {screen === 'forgot' && (
              <button type="button" className="auth-link" onClick={() => go('signin')}>Back to sign in</button>
            )}
          </div>
        </>
      )}
    </form>
  );
}
