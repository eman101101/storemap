import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';

/**
 * Shopify connection for a store: connect with a custom app's Admin API
 * token (and webhook secret), sync the catalogue now, see the last run,
 * disconnect. Shopify becomes the source of truth for the products it
 * carries — a synced product's name, price and stock follow Shopify.
 */
export function ShopifyPanel({ storeId }: { storeId: string }) {
  const [status, setStatus] = useState<ShopifyStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [shop, setShop] = useState('');
  const [token, setToken] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const load = useCallback(() => {
    api.shopifyStatus(storeId)
      .then(setStatus)
      .catch((e) => setMessage({ kind: 'error', text: e instanceof Error ? e.message : 'Could not load the Shopify connection' }));
  }, [storeId]);
  useEffect(() => { load(); }, [load]);

  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const r = await api.shopifyConnect(storeId, { shop, token, secret });
      setStatus((s) => ({ ...(s ?? { connected: false }), connected: true, shop: r.shop }));
      setOpen(false);
      setToken('');
      setSecret('');
      setMessage({ kind: 'ok', text: `Connected to ${r.shopName ?? r.shop}. Sync now to pull the catalogue.` });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'Could not connect' });
    } finally {
      setBusy(false);
    }
  };

  const sync = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const s = await api.shopifySync(storeId);
      setMessage({ kind: 'ok', text: `Synced: ${s.created} added, ${s.updated} updated, stock set for ${s.stock}.` });
      load();
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'The sync failed' });
      load();
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (!window.confirm('Disconnect Shopify? The products already synced stay; stock stops following Shopify.')) return;
    setBusy(true);
    try {
      await api.shopifyDisconnect(storeId);
      setStatus({ connected: false });
      setMessage(null);
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'Could not disconnect' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel-section">
      <h4>Shopify</h4>
      <p className="muted" style={{ margin: '0 0 8px', fontSize: 12.5 }}>
        Pull your Shopify catalogue in by SKU and keep stock in step — an order on Shopify takes the item off the map's count.
      </p>
      {message && <div className={message.kind === 'error' ? 'error-note' : 'ok-note'} role="status">{message.text}</div>}

      {status === null && !message && <p className="muted">Loading…</p>}

      {status && !status.connected && !open && (
        <button className="btn sm" onClick={() => setOpen(true)}>Connect Shopify</button>
      )}

      {open && (
        <form onSubmit={connect} className="stack">
          <label className="field">
            <span>Shop domain</span>
            <input className="input" value={shop} onChange={(e) => setShop(e.target.value)} placeholder="acme.myshopify.com" required />
          </label>
          <label className="field">
            <span>Admin API access token</span>
            <input className="input" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="shpatu_…" required autoComplete="off" />
          </label>
          <label className="field">
            <span>Webhook secret <span className="muted">(optional — for order and stock events)</span></span>
            <input className="input" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="whsec_…" autoComplete="off" />
          </label>
          <details className="muted" style={{ fontSize: 12 }}>
            <summary>Where do these come from?</summary>
            <p style={{ margin: '6px 0' }}>
              In Shopify admin: <b>Settings → Apps and sales channels → Develop apps → Create an app</b>.
              Choose the Admin API scopes <code>read_products</code>, <code>read_inventory</code> and{' '}
              <code>read_orders</code>, install the app, and reveal the access token (shown once).
              The webhook secret is the app's <b>client secret</b> — used to check that order events really come from Shopify.
            </p>
            <p style={{ margin: 0 }}>
              Then add a webhook subscription for <code>orders/create</code> and <code>inventory_levels/update</code> pointing at{' '}
              <code>{window.location.origin}/api/webhooks/shopify</code>.
            </p>
          </details>
          <div className="row-between">
            <button type="button" className="btn sm" onClick={() => setOpen(false)}>Cancel</button>
            <button className="btn sm primary" disabled={busy || !shop.trim() || !token.trim()}>{busy ? 'Checking…' : 'Connect'}</button>
          </div>
        </form>
      )}

      {status?.connected && (
        <>
          <p style={{ fontSize: 13, margin: '0 0 8px' }}>
            Connected to <b>{status.shop}</b>
            {status.last_sync_at && <span className="muted"> · last sync {new Date(status.last_sync_at.replace(' ', 'T') + 'Z').toLocaleString()}</span>}
          </p>
          {status.last_error && <div className="error-note">Last run: {status.last_error}</div>}
          {status.last_summary && (
            <p className="muted" style={{ fontSize: 12.5, margin: '0 0 8px' }}>
              Last sync: {status.last_summary.created} added, {status.last_summary.updated} updated, stock set for {status.last_summary.stock}.
            </p>
          )}
          <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>
            Re-syncs hourly. Shopify is the source of truth — a synced item's name and price follow Shopify, so edit them there.
          </p>
          <div className="row-between">
            <button className="btn sm danger" disabled={busy} onClick={disconnect}>Disconnect</button>
            <button className="btn sm primary" disabled={busy} onClick={sync}>{busy ? 'Syncing…' : 'Sync now'}</button>
          </div>
        </>
      )}
    </div>
  );
}

interface ShopifyStatus {
  connected: boolean;
  shop?: string;
  last_sync_at?: string | null;
  last_error?: string;
  last_summary?: { created: number; updated: number; stock: number; variants?: number; at?: string } | null;
}
