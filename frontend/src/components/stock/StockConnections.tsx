/**
 * Connections to other stock systems: a stock file another system keeps —
 * read every hour, and now, on request — and an address told of every change
 * to the shop's counts, signed so the other end can be sure who sent it.
 * Shopify has its own panel on the store tab; the API keys are on the Stock tab. (D5)
 */
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../api';
import { Modal, copyToClipboard } from '../ui';
import { usePlanModal } from '../../contexts';
import type { StockSourceStatus, StockWebhookStatus } from '../../types';

type Note = { kind: 'ok' | 'error'; text: string; needPlan?: boolean } | null;
const failed = (err: unknown, fallback: string): Note => ({ kind: 'error', text: err instanceof Error ? err.message : fallback, needPlan: err instanceof ApiError && err.status === 402 });

const when = (sql: string | null | undefined) => (sql ? new Date(sql.replace(' ', 'T') + 'Z').toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');

/** A note from the server, with the plans offered where the membership's gate was met. */
function Notice({ note, onPlans }: { note: Exclude<Note, null>; onPlans: (why: string) => void }) {
  return (
    <div className={note.kind === 'error' ? 'error-note' : 'ok-note'} role="status" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
      <span style={{ flex: 1, minWidth: 180 }}>{note.text}</span>
      {note.needPlan && <button type="button" className="btn sm" onClick={() => onPlans(note.text)}>See plans</button>}
    </div>
  );
}

/** The file another system keeps: its counts become the shop's. */
function StockSource({ storeId }: { storeId: string }) {
  const { openPlan } = usePlanModal();
  const [status, setStatus] = useState<StockSourceStatus | null>(null);
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);

  const load = useCallback(() => {
    api.stockSource(storeId)
      .then((s) => { setStatus(s); setUrl(s.url ?? ''); setEditing(!s.connected); })
      .catch((e) => setNote(failed(e, 'Could not load the stock source')));
  }, [storeId]);
  useEffect(() => { load(); }, [load]);

  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setNote(null);
    try {
      setStatus(await api.saveStockSource(storeId, { url: url.trim(), token: token.trim() }));
      setToken('');
      setEditing(false);
      setNote({ kind: 'ok', text: 'Connected. Read it now to check it says what you expect.' });
    } catch (err) {
      setNote(failed(err, 'Could not connect the stock source'));
    } finally {
      setBusy(false);
    }
  };
  const sync = async () => {
    setBusy(true);
    setNote(null);
    try {
      const s = await api.syncStockSource(storeId);
      setNote({ kind: 'ok', text: `Read: ${s.rows} rows, ${s.matched} matched to items, ${s.changed} counts moved.` });
    } catch (err) {
      setNote(failed(err, 'The file could not be read'));
    } finally {
      setBusy(false);
      load();
    }
  };
  const disconnect = async () => {
    if (!window.confirm('Stop reading this stock file? The counts stay as they are.')) return;
    await api.disconnectStockSource(storeId).catch((err) => setNote(failed(err, 'Could not disconnect')));
    setNote(null);
    load();
  };

  return (
    <div className="card" data-testid="stock-source">
      <div className="row-between">
        <h3 style={{ margin: 0 }}>Stock from a file</h3>
        {status?.connected && !editing && (
          <div className="row-between" style={{ gap: 6 }}>
            <button type="button" className="btn sm ghost" disabled={busy} onClick={() => setEditing(true)}>Change</button>
            <button type="button" className="btn sm ghost" disabled={busy} onClick={disconnect}>Disconnect</button>
            <button type="button" className="btn sm primary" disabled={busy} onClick={sync}>{busy ? 'Reading…' : 'Read now'}</button>
          </div>
        )}
      </div>
      <p className="muted" style={{ fontSize: 13, margin: '6px 0 10px' }}>
        The CSV, tab-separated or JSON file another system keeps up to date — the till&rsquo;s export, a published sheet, an inventory
        app&rsquo;s feed — read every hour. Each row&rsquo;s count (by SKU or barcode) becomes the item&rsquo;s. A file never makes an item.
      </p>
      {note && <Notice note={note} onPlans={openPlan} />}
      {status === null && !note && <p className="muted">Loading…</p>}
      {editing && (
        <form onSubmit={connect} className="stack">
          <label className="field">
            <span>The file&rsquo;s address</span>
            <input className="input" type="url" required placeholder="https://…/stock.csv" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="Stock file address" autoComplete="off" />
          </label>
          <label className="field">
            <span>A token, if the address asks for one <span className="muted">(optional — sent as a Bearer)</span></span>
            <input className="input" type="password" value={token} onChange={(e) => setToken(e.target.value)} aria-label="Stock file token" autoComplete="off" />
          </label>
          <div className="row-between">
            {status?.connected && <button type="button" className="btn sm" onClick={() => { setEditing(false); setUrl(status.url ?? ''); }}>Cancel</button>}
            <button type="submit" className="btn sm primary" disabled={busy || !url.trim()}>{busy ? 'Saving…' : status?.connected ? 'Save' : 'Connect'}</button>
          </div>
        </form>
      )}
      {status?.connected && !editing && (
        <>
          <p style={{ fontSize: 13, margin: '0 0 6px', overflowWrap: 'anywhere' }}>
            <code>{status.url}</code>
            {status.has_token && <span className="muted"> · with a token</span>}
          </p>
          <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
            {status.last_sync_at ? `Last read ${when(status.last_sync_at)}` : 'Not read yet'}
            {status.last_summary ? ` — ${status.last_summary.matched} of ${status.last_summary.rows} rows matched, ${status.last_summary.changed} counts moved` : ''}
            {status.last_error ? <span className="error-note" style={{ display: 'block', marginTop: 6 }}>Last read failed: {status.last_error}</span> : null}
          </p>
        </>
      )}
    </div>
  );
}

/** The address told of every change: signed with a secret both sides hold. */
function StockWebhook({ storeId }: { storeId: string }) {
  const { openPlan } = usePlanModal();
  const [status, setStatus] = useState<StockWebhookStatus | null>(null);
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(() => {
    api.stockWebhook(storeId)
      .then((s) => { setStatus(s); setUrl(s.url ?? ''); setEditing(!s.connected); })
      .catch((e) => setNote(failed(e, 'Could not load the stock webhook')));
  }, [storeId]);
  useEffect(() => { load(); }, [load]);

  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setNote(null);
    try {
      const on = await api.saveStockWebhook(storeId, { url: url.trim() });
      setStatus(on);
      setEditing(false);
      // the secret is shown this once: the server keeps only a sealed copy, and never sends it again
      setSecret(on.secret);
    } catch (err) {
      setNote(failed(err, 'Could not turn the webhook on'));
    } finally {
      setBusy(false);
    }
  };
  const send = async () => {
    setBusy(true);
    setNote(null);
    try {
      const out = await api.sendStockWebhook(storeId);
      setStatus(out.status);
      setNote(out.error ? { kind: 'error', text: `${out.error}${out.waiting ? ` — ${out.waiting} still waiting` : ''}` } : { kind: 'ok', text: `Sent: ${out.delivered} ${out.delivered === 1 ? 'change' : 'changes'} delivered.` });
    } catch (err) {
      setNote(failed(err, 'Could not send'));
    } finally {
      setBusy(false);
      load();
    }
  };
  const disconnect = async () => {
    if (!window.confirm('Stop telling this address of stock changes?')) return;
    await api.disconnectStockWebhook(storeId).catch((err) => setNote(failed(err, 'Could not disconnect')));
    setNote(null);
    load();
  };

  return (
    <div className="card" data-testid="stock-webhook">
      <div className="row-between">
        <h3 style={{ margin: 0 }}>Tell another system of every change</h3>
        {status?.connected && !editing && (
          <div className="row-between" style={{ gap: 6 }}>
            <button type="button" className="btn sm ghost" disabled={busy} onClick={() => setEditing(true)}>Change</button>
            <button type="button" className="btn sm ghost" disabled={busy} onClick={disconnect}>Disconnect</button>
            <button type="button" className="btn sm primary" disabled={busy || status.pending === 0} onClick={send}>{busy ? 'Sending…' : `Send ${status.pending} now`}</button>
          </div>
        )}
      </div>
      <p className="muted" style={{ fontSize: 13, margin: '6px 0 10px' }}>
        When a count changes — a sale put in by hand, a delivery received, a count applied, a file read, Shopify — the other system is told
        at once. Each delivery is signed with a secret you give it, and tried again each hour until it is taken.
      </p>
      {note && <Notice note={note} onPlans={openPlan} />}
      {status === null && !note && <p className="muted">Loading…</p>}
      {editing && (
        <form onSubmit={connect} className="stack">
          <label className="field">
            <span>The address to tell</span>
            <input className="input" type="url" required placeholder="https://…/storemap" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="Webhook address" autoComplete="off" />
          </label>
          <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
            {status?.connected ? 'Saving makes a new secret: give the other system the one that is shown next — the old one stops working.' : 'A secret is made for it, shown once.'}
          </p>
          <div className="row-between">
            {status?.connected && <button type="button" className="btn sm" onClick={() => { setEditing(false); setUrl(status.url ?? ''); }}>Cancel</button>}
            <button type="submit" className="btn sm primary" disabled={busy || !url.trim()}>{busy ? 'Saving…' : status?.connected ? 'Save, with a new secret' : 'Turn on'}</button>
          </div>
        </form>
      )}
      {status?.connected && !editing && (
        <>
          <p style={{ fontSize: 13, margin: '0 0 6px', overflowWrap: 'anywhere' }}><code>{status.url}</code></p>
          <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
            {status.pending > 0 ? `${status.pending} ${status.pending === 1 ? 'change' : 'changes'} waiting to be taken` : 'Nothing waiting'}
            {status.last_summary ? ` · last took ${status.last_summary.delivered} ${status.last_summary.delivered === 1 ? 'change' : 'changes'} ${when(status.last_sync_at)}` : ' · nothing sent yet'}
            {status.failed > 0 ? ` · ${status.failed} given up on` : ''}
            {status.last_error ? <span className="error-note" style={{ display: 'block', marginTop: 6 }}>{status.last_error}</span> : null}
          </p>
          <details className="muted" style={{ fontSize: 12, marginTop: 8 }}>
            <summary>What the other system is sent</summary>
            <p style={{ margin: '6px 0' }}>
              A <code>POST</code> of JSON, <code>&#123;"type":"stock.changed","store_id":…,"at":…,"movements":[&#123;"product_id","sku","barcode","name","delta","quantity","reason","source","at"&#125;]&#125;</code>,
              oldest first. The header <code>X-StoreMap-Signature: sha256=…</code> is the HMAC-SHA256 of the body with the secret, as hex;
              <code> X-StoreMap-Event</code> names it. Any 2xx answer means taken.
            </p>
          </details>
        </>
      )}

      {secret && (
        <Modal title="Keep this secret" onClose={() => setSecret(null)}>
          <p className="muted">Give it to the other system, to check that deliveries really come from here. It is shown <b>only once</b>.</p>
          <code style={{ display: 'block', wordBreak: 'break-all', background: 'var(--bg, #f5f5f0)', padding: 10, borderRadius: 8 }}>{secret}</code>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={async () => setCopied(await copyToClipboard(secret))}>{copied ? 'Copied' : 'Copy'}</button>
            <button type="button" className="btn primary" onClick={() => setSecret(null)}>Done</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

export default function StockConnections({ storeId }: { storeId: string }) {
  return (
    <>
      <StockSource storeId={storeId} />
      <StockWebhook storeId={storeId} />
      <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
        Shopify is connected on the store tab&rsquo;s Shopify panel, and other systems can use the stock API with a key from the Stock tab.
      </p>
    </>
  );
}
