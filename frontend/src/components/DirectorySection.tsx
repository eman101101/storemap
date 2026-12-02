import { useState } from 'react';
import { api } from '../api';
import { copyToClipboard } from './ui';
import type { Store } from '../types';

/**
 * "Appear in the directory": the store proves it owns its website by
 * publishing a token we issue — a meta tag on its home page, or a DNS TXT
 * record — then we check. Verified → listed in "maps in your area".
 */
export function DirectorySection({ store, onUpdated }: { store: Store; onUpdated: (s: Store) => void }) {
  const [token, setToken] = useState<{ token: string; website: string } | null>(null);
  const [method, setMethod] = useState<'meta' | 'dns'>('meta');
  const [result, setResult] = useState<{ verified: boolean; detail: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const listed = Boolean(store.directory);
  const hasSite = Boolean(store.website);

  const start = async () => {
    setBusy(true);
    setError('');
    setResult(null);
    try {
      setToken(await api.verifyToken(store.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not get a token');
    } finally {
      setBusy(false);
    }
  };

  const check = async () => {
    if (!token) return;
    setBusy(true);
    setError('');
    try {
      const r = await api.verifySite(store.id, method);
      setResult({ verified: r.verified, detail: r.detail });
      if (r.verified) onUpdated({ ...store, directory: true, verified_at: new Date().toISOString() });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not verify');
    } finally {
      setBusy(false);
    }
  };

  const leave = async () => {
    setBusy(true);
    try {
      await api.leaveDirectory(store.id);
      onUpdated({ ...store, directory: false });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update');
    } finally {
      setBusy(false);
    }
  };

  const metaTag = token ? `<meta name="storemap-verify" content="${token.token}">` : '';
  const txtRecord = token ? `storemap-verify=${token.token}` : '';
  const copy = async (text: string) => {
    if (await copyToClipboard(text)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  return (
    <div className="panel-section">
      <h4>Appear in the directory</h4>
      <p className="muted" style={{ margin: '0 0 8px', fontSize: 12.5 }}>
        Be found in “maps in your area”. To list your store, prove you own its website.
      </p>

      {listed ? (
        <div className="verify-status">
          <span className="badge verified">✓ Verified</span>
          <p className="muted" style={{ fontSize: 12.5, margin: '6px 0' }}>
            Your store is listed in the public directory near its address.
          </p>
          <button className="btn sm" disabled={busy} onClick={leave}>Leave the directory</button>
        </div>
      ) : !hasSite ? (
        <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
          Add your <b>website</b> to the store details above first — verification proves you control it.
        </p>
      ) : !token ? (
        <button className="btn sm" disabled={busy} onClick={start}>Get a verification token</button>
      ) : (
        <>
          <p className="muted" style={{ fontSize: 12.5, margin: '0 0 6px' }}>
            Publish this token on <b>{token.website}</b> — either way works:
          </p>
          <div className="field-row" style={{ marginBottom: 8 }}>
            <label className="radio"><input type="radio" checked={method === 'meta'} onChange={() => setMethod('meta')} /> Meta tag</label>
            <label className="radio"><input type="radio" checked={method === 'dns'} onChange={() => setMethod('dns')} /> DNS TXT record</label>
          </div>
          {method === 'meta' ? (
            <ol className="verify-steps">
              <li>Open your home page's <code>&lt;head&gt;</code>.</li>
              <li>Paste this tag anywhere in it:</li>
              <li><code className="verify-token">{metaTag}</code></li>
              <li><button className="btn sm" onClick={() => copy(metaTag)}>{copied ? 'Copied ✓' : 'Copy tag'}</button></li>
            </ol>
          ) : (
            <ol className="verify-steps">
              <li>Add a TXT record on <b>{new URL(token.website).hostname}</b>:</li>
              <li><code className="verify-token">{txtRecord}</code></li>
              <li><button className="btn sm" onClick={() => copy(txtRecord)}>{copied ? 'Copied ✓' : 'Copy record'}</button></li>
            </ol>
          )}
          <div className="row-between" style={{ marginTop: 10 }}>
            <button className="btn sm primary" disabled={busy} onClick={check}>{busy ? 'Checking…' : 'Check now'}</button>
            {result && (
              <span className={result.verified ? 'muted' : 'error-note'} style={{ fontSize: 12.5 }}>
                {result.verified ? '✓ Verified' : explain(result.detail)}
              </span>
            )}
          </div>
        </>
      )}
      {error && <div className="error-note" style={{ marginTop: 8 }}>{error}</div>}
    </div>
  );
}

/** Why a check failed, in the owner's words. */
function explain(detail: string): string {
  switch (detail) {
    case 'meta-not-found': return 'No verification tag found on the page yet';
    case 'record-not-found': return 'No verification record found yet — DNS can take a while';
    case 'token-mismatch': return 'A different token is published — re-check the copy';
    case 'private-address': return 'The site is on a private address — it must be public';
    case 'does-not-resolve': return 'The site does not resolve — check the address';
    case 'too-many-redirects': return 'The site redirects too many times';
    default:
      if (detail.startsWith('http-')) return `The page answered ${detail.slice(5)}`;
      return `Not verified (${detail})`;
  }
}
