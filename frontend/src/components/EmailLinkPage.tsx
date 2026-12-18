/**
 * The two pages a mailed link opens (emailauth.ts, on the Worker). /verify
 * confirms an address: the sign-up is finished, and the browser signed in.
 * /reset sets a password — a forgotten one, or the first one. A link works
 * once: one that has been used, or has run out, says so, and sends the visitor
 * to the sign-in window, where another can be asked for.
 */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../contexts';
import { MIN_PASSWORD } from './EmailAuth';

/** The server's words for a link that will not open again — the one refusal that ends the page rather than asks again. */
export const LINK_SPENT = 'That link has expired or has been used. Ask for another one.';
/** What a page of this sign-in says on an instance that does not offer it. */
const OFF = 'Email sign-in isn’t on for this site.';

/** The token in the address, as the mail wrote it. */
const useToken = (): string => useSearchParams()[0].get('token') ?? '';

/** The frame of both pages: a card, a heading, and what is going on in it. */
function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="auth-wrap">
      <div className="card auth-card">
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}

/** A link that will not open: said, with the way to another one. */
function SpentLink() {
  return (
    <>
      <div className="error-note" role="alert">{LINK_SPENT}</div>
      <p className="auth-note">Ask for another from the sign-in window — “Forgot password?” — and open that one instead.</p>
      <Link className="btn primary block" to="/login">Back to sign in</Link>
    </>
  );
}

/** Once the account is known, where a signed-in visitor goes. */
const DASHBOARD = '/dashboard';

export function ConfirmEmailPage() {
  const token = useToken();
  const { loading, providers, refresh } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  // the link is opened once, however many times this effect runs (twice, in development)
  const opened = useRef(false);

  useEffect(() => {
    document.title = 'Confirm your email · item.place';
  }, []);

  useEffect(() => {
    if (loading || opened.current) return;
    opened.current = true;
    if (!providers.email) {
      setError(OFF);
      return;
    }
    api
      .emailVerify(token)
      .then(async () => {
        await refresh();
        navigate(DASHBOARD, { replace: true });
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'The link could not be opened.'));
  }, [loading, providers.email, token, refresh, navigate]);

  return (
    <Card title="Confirm your email">
      {error === OFF ? (
        <>
          <div className="error-note" role="alert">{OFF}</div>
          <Link className="btn block" to="/">Back to the start</Link>
        </>
      ) : error ? (
        // the server's one refusal of a link — spent, or none in the address — in the words kept for it
        <SpentLink />
      ) : (
        <p className="muted" role="status">Confirming your email…</p>
      )}
    </Card>
  );
}

export function SetPasswordPage() {
  const token = useToken();
  const { loading, providers, refresh } = useAuth();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [spent, setSpent] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    document.title = 'Set your password · item.place';
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (password !== again) {
      setError('The two passwords don’t match.');
      return;
    }
    setBusy(true);
    api
      .emailReset(token, password)
      .then(async () => {
        await refresh();
        navigate(DASHBOARD, { replace: true });
      })
      .catch((e: unknown) => {
        const message = e instanceof Error ? e.message : 'The password could not be set.';
        setError(message);
        setSpent(message === LINK_SPENT);
      })
      .finally(() => setBusy(false));
  };

  const off = !loading && !providers.email;
  return (
    <Card title="Set your password">
      {off ? (
        <>
          <div className="error-note" role="alert">{OFF}</div>
          <Link className="btn block" to="/">Back to the start</Link>
        </>
      ) : spent ? (
        <SpentLink />
      ) : (
        <form onSubmit={submit}>
          <p className="auth-note">Choose a password for your account — at least {MIN_PASSWORD} characters. Setting it signs you out everywhere else.</p>
          {error && <div className="error-note" role="alert">{error}</div>}
          <label className="field">
            <span>New password</span>
            <input className="input" type="password" autoComplete="new-password" minLength={MIN_PASSWORD} required value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <label className="field">
            <span>Again</span>
            <input className="input" type="password" autoComplete="new-password" minLength={MIN_PASSWORD} required value={again} onChange={(e) => setAgain(e.target.value)} />
          </label>
          <button className="btn primary block" disabled={busy}>{busy ? 'One moment…' : 'Set password'}</button>
        </form>
      )}
    </Card>
  );
}
