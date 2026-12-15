import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import { copyToClipboard } from './ui';
import { usePlanModal } from '../contexts';
import type { GoogleFeedsSettings, GoogleFeedsStatus } from '../types';

/** The currencies most shops here price in; any three letters can be typed. */
const CURRENCIES = ['USD', 'CAD', 'GBP', 'EUR', 'AUD', 'NZD'];

/** What a store has before its owner says otherwise (as the server's defaults are). */
const START: GoogleFeedsSettings = { store_code: '', currency: 'USD', pickup_method: '', pickup_sla: 'same day', complete_only: true };

const SPEC = 'https://support.google.com/merchants/answer/14819809?hl=en';
const UPLOAD = 'https://support.google.com/merchants/answer/15182106?hl=en';
const IMAGE_SPEC = 'https://support.google.com/merchants/answer/6324350?hl=en';

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');

/** The two addresses with their kind, where the page can show them. */
function feedUrls(status: GoogleFeedsStatus): { kind: 'products' | 'inventory'; url: string }[] | null {
  return status.urls ? (['products', 'inventory'] as const).map((kind) => ({ kind, url: status.urls![kind] })) : null;
}

/** What is missing before an item can go to Google, in a line each. */
export function missingLines(status: GoogleFeedsStatus): string[] {
  const c = status.counts;
  const settings = status.settings ?? START;
  const lines: string[] = [];
  const unpriced = c.products - c.priced;
  const unphotographed = c.priced - c.ready;
  const unlisted = c.photographed - c.listed_photo;
  if (unpriced > 0) lines.push(`${unpriced} ${unpriced === 1 ? 'has' : 'have'} no price — Google lists nothing without one.`);
  if (unphotographed > 0) {
    lines.push(
      `${unphotographed} ${unphotographed === 1 ? 'has' : 'have'} no photo — Google asks for one. ` +
        (settings.complete_only ? 'They are left out until they have one.' : 'They go as they are; Google will likely turn them away.')
    );
  }
  if (unlisted > 0) {
    lines.push(`${unlisted} ${unlisted === 1 ? 'has' : 'have'} a photo in a format Google does not list — it names JPEG, WebP, PNG, GIF, BMP and TIFF, not AVIF, which uploads here are often kept as. ${unlisted === 1 ? 'It goes' : 'They go'} with the photo ${unlisted === 1 ? 'it has' : 'they have'}.`);
  }
  const uncounted = c.products - c.counted;
  if (uncounted > 0) lines.push(`${uncounted} ${uncounted === 1 ? 'has' : 'have'} never been counted — ${uncounted === 1 ? 'it goes' : 'they go'} as in stock. Give ${uncounted === 1 ? 'it' : 'them'} a count on the Stock page for stock that keeps itself honest.`);
  return lines;
}

/**
 * Google, for a store: two addresses Google Merchant Center fetches on a
 * schedule — the items, and what this shop holds — so the shop's goods show
 * "in store" on Google Search and Maps. Turn on, say the shop's store code
 * and currency, copy the addresses into Merchant Center; see when Google
 * last came; change an address that got out; turn off. (D6)
 */
export function GooglePanel({ storeId }: { storeId: string }) {
  const { openPlan } = usePlanModal();
  const [status, setStatus] = useState<GoogleFeedsStatus | null>(null);
  const [form, setForm] = useState<GoogleFeedsSettings>(START);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string; needPlan?: boolean } | null>(null);
  const [copied, setCopied] = useState<'products' | 'inventory' | null>(null);

  const load = useCallback(() => {
    api.googleStatus(storeId)
      .then((s) => {
        setStatus(s);
        if (s.settings) setForm(s.settings);
      })
      .catch((e) => setMessage({ kind: 'error', text: e instanceof Error ? e.message : 'Could not load the Google feeds' }));
  }, [storeId]);
  useEffect(() => { load(); }, [load]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const s = await api.googleSave(storeId, form);
      setStatus(s);
      setOpen(false);
      setMessage({ kind: 'ok', text: s.settings?.store_code ? 'Saved. Google is told by the addresses, not by you.' : 'Saved. The stock feed waits for the store code.' });
    } catch (err) {
      // the free plan: the plans dialog has opened of its own accord (api.ts); the note says why, and offers it again
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'Could not save', needPlan: err instanceof ApiError && err.status === 402 });
    } finally {
      setBusy(false);
    }
  };

  const rotate = async () => {
    if (!window.confirm('Change the addresses? The old ones stop answering at once — Google must be told the new ones.')) return;
    setBusy(true);
    setMessage(null);
    try {
      setStatus(await api.googleRotate(storeId));
      setMessage({ kind: 'ok', text: 'New addresses. Paste them into Merchant Center in place of the old ones.' });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'Could not change the addresses', needPlan: err instanceof ApiError && err.status === 402 });
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (!window.confirm('Turn off the Google feeds? The addresses stop answering at once.')) return;
    setBusy(true);
    try {
      await api.googleDisconnect(storeId);
      setStatus((s) => (s ? { ...s, connected: false, urls: null } : s));
      setMessage(null);
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'Could not turn the feeds off' });
    } finally {
      setBusy(false);
    }
  };

  const copy = async (kind: 'products' | 'inventory') => {
    const url = status?.urls?.[kind];
    if (!url) return;
    setCopied((await copyToClipboard(url)) ? kind : null);
  };

  const set = <K extends keyof GoogleFeedsSettings>(key: K, value: GoogleFeedsSettings[K]) => setForm((f) => ({ ...f, [key]: value }));

  return (
    <div className="panel-section">
      <h4>Google</h4>
      <p className="muted" style={{ margin: '0 0 8px', fontSize: 12.5 }}>
        Two files Google Merchant Center fetches — your items, and what this shop holds — so your goods show &ldquo;in store&rdquo; where people search on Google.
      </p>
      {message && (
        <div className={message.kind === 'error' ? 'error-note' : 'ok-note'} role="status" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ flex: 1, minWidth: 180 }}>{message.text}</span>
          {message.needPlan && (
            <button type="button" className="btn sm" onClick={() => openPlan(message.text)}>See plans</button>
          )}
        </div>
      )}
      {status === null && !message && <p className="muted">Loading…</p>}

      {status && !status.connected && !open && (
        <>
          <p className="muted" style={{ fontSize: 12.5, margin: '0 0 8px' }}>
            {status.counts.ready} of {status.counts.products} {status.counts.products === 1 ? 'item can' : 'items can'} go today.
          </p>
          <button className="btn sm" onClick={() => setOpen(true)}>Turn on Google feeds</button>
        </>
      )}

      {(open || status?.connected) && (
        <form onSubmit={save} className="stack">
          <label className="field">
            <span>Store code</span>
            <input
              className="input"
              value={form.store_code}
              onChange={(e) => set('store_code', e.target.value)}
              placeholder={status?.connected ? 'Set in Merchant Center' : 'e.g. shop_1'}
              maxLength={64}
              autoComplete="off"
              aria-label="Store code"
            />
          </label>
          <label className="field">
            <span>Currency</span>
            <input
              className="input"
              list="google-currencies"
              value={form.currency}
              onChange={(e) => set('currency', e.target.value.toUpperCase())}
              maxLength={3}
              autoComplete="off"
              aria-label="Currency"
              required
              pattern="[A-Z]{3}"
            />
            <datalist id="google-currencies">
              {CURRENCIES.map((c) => <option key={c} value={c} />)}
            </datalist>
          </label>
          <label className="field">
            <span>Pickup</span>
            <select className="select" value={form.pickup_method} onChange={(e) => set('pickup_method', e.target.value as GoogleFeedsSettings['pickup_method'])} aria-label="Pickup">
              <option value="">In store only — no pickup</option>
              <option value="reserve">Reserve online, pick up in the shop</option>
              <option value="buy">Buy online, pick up in the shop</option>
            </select>
          </label>
          {form.pickup_method && (
            <label className="field">
              <span>Ready to pick up</span>
              <select className="select" value={form.pickup_sla} onChange={(e) => set('pickup_sla', e.target.value)} aria-label="Ready to pick up">
                <option value="same day">The same day</option>
                <option value="next day">The next day</option>
                <option value="2-day">In 2 days</option>
                <option value="3-day">In 3 days</option>
                <option value="multi-week">In a week or more</option>
              </select>
            </label>
          )}
          <label className="field" style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <input type="checkbox" checked={form.complete_only} onChange={(e) => set('complete_only', e.target.checked)} aria-label="Send only whole items" />
            <span>Send only the whole items — leave out what Google would turn away (no price, no photo)</span>
          </label>
          <div className="row-between">
            {open && !status?.connected && <button type="button" className="btn sm" onClick={() => setOpen(false)}>Cancel</button>}
            <button className="btn sm primary" disabled={busy}>{busy ? 'Saving…' : status?.connected ? 'Save' : 'Turn on'}</button>
          </div>
        </form>
      )}

      {status?.connected && (
        <>
          <h4 style={{ marginTop: 14 }}>Addresses for Merchant Center</h4>
          <p className="muted" style={{ fontSize: 12, margin: '0 0 6px' }}>
            Anyone with an address can read it: it holds your prices and counts, nothing else.
          </p>
          {feedUrls(status)?.map(({ kind, url }) => (
            <div key={kind} className="google-feed-row">
              <div>
                <b>{kind === 'products' ? 'Items' : 'Stock'}</b>
                <span className="muted"> · {kind === 'products' ? 'each item: name, photo, price, where it is on the map' : status.settings?.store_code ? `what the shop holds, under store code ${status.settings.store_code}` : 'waits for the store code above'}</span>
              </div>
              <input className="input" readOnly value={url} aria-label={kind === 'products' ? 'Items feed address' : 'Stock feed address'} onFocus={(e) => e.target.select()} />
              <div className="row-between">
                <a href={url} target="_blank" rel="noreferrer">Open</a>
                <button type="button" className="btn sm" onClick={() => copy(kind)}>{copied === kind ? 'Copied' : 'Copy'}</button>
              </div>
            </div>
          ))}
          {!feedUrls(status) && <div className="error-note">The addresses cannot be shown just now. Ask for a new address below.</div>}

          <p className="muted" style={{ fontSize: 12.5, margin: '10px 0 6px' }}>
            Google last came: items {status.last_fetch.products ? when(status.last_fetch.products) : 'not yet'}
            {status.settings?.store_code ? ` · stock ${status.last_fetch.inventory ? when(status.last_fetch.inventory) : 'not yet'}` : ''}.
          </p>

          <h4 style={{ marginTop: 14 }}>What is not ready</h4>
          <p className="muted" style={{ fontSize: 12.5, margin: '0 0 6px' }}>
            {status.counts.ready} of {status.counts.products} {status.counts.products === 1 ? 'item can' : 'items can'} go.
          </p>
          <ul className="analytics-list">
            {missingLines(status).map((line) => <li key={line}>{line}</li>)}
          </ul>

          <details className="muted" style={{ fontSize: 12 }}>
            <summary>Setting it up in Merchant Center</summary>
            <ol style={{ margin: '6px 0', paddingLeft: 18 }}>
              <li style={{ marginBottom: 4 }}>
                Link your shop&rsquo;s Google Business Profile to Merchant Center. Google then lists the shop as a store with a <b>store code</b> — copy it above, exactly as Google has it.
              </li>
              <li style={{ marginBottom: 4 }}>
                Under <b>Data sources</b>, add a product feed that fetches the <b>Items</b> address on a schedule.
              </li>
              <li style={{ marginBottom: 4 }}>
                Under <b>Supplemental sources</b>, add a local inventory feed that fetches the <b>Stock</b> address (<a href={UPLOAD} target="_blank" rel="noreferrer">Google&rsquo;s steps</a>).
              </li>
            </ol>
            <p style={{ margin: 0 }}>
              The files follow <a href={SPEC} target="_blank" rel="noreferrer">Google&rsquo;s local inventory format</a>; what it asks of a photo is on{' '}
              <a href={IMAGE_SPEC} target="_blank" rel="noreferrer">its image page</a>.
            </p>
          </details>

          <div className="row-between" style={{ marginTop: 10 }}>
            <button className="btn sm danger" disabled={busy} onClick={disconnect}>Turn off</button>
            <button className="btn sm" disabled={busy} onClick={rotate}>New address</button>
          </div>
        </>
      )}
    </div>
  );
}
