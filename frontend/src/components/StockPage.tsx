/**
 * StockPage — per-store stock tracking, in four pages:
 *  · Levels: low stock (each product's minimum, and what has run under it,
 *    with what is on order), stock levels with adjust/count actions and a
 *    movement log, CSV import/export for whatever stock software you use (the
 *    import dialog is the editor's too — see CsvImportModal), and API keys so
 *    independent systems can use the StockTrack v1 API
 *  · Count: the shelf against the book (stock/StockCount)
 *  · Orders: suppliers, the orders raised to them and what came in (stock/StockOrders)
 *  · Connections: a stock file read from another system, a webhook told of every change (stock/StockConnections)
 */
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api';
import { Modal } from './ui';
import CsvImportModal from './CsvImportModal';
import StockCount from './stock/StockCount';
import StockOrders from './stock/StockOrders';
import StockConnections from './stock/StockConnections';
import type { ApiKeyRow, StockLowItem, StockMovement, StockRow } from '../types';

type Page = 'levels' | 'count' | 'orders' | 'connections';
const PAGES: { id: Page; label: string }[] = [
  { id: 'levels', label: 'Levels' },
  { id: 'count', label: 'Count' },
  { id: 'orders', label: 'Orders' },
  { id: 'connections', label: 'Connections' },
];

/** What the low list says to do about an item, with what is already on order taken into account. */
export function lowItemBadges(item: { on_order?: number; shortfall: number }): string[] {
  const onOrder = item.on_order ?? 0;
  if (onOrder >= item.shortfall) return onOrder > 0 ? [`${onOrder} on order`] : [];
  return [...(onOrder > 0 ? [`${onOrder} on order`] : []), `order ${item.shortfall - onOrder} more`];
}

/** Whether a product is at or under its low-stock line. */
const isLow = (s: { quantity: number | null; reorder_point: number | null }) =>
  s.reorder_point != null && (s.quantity ?? 0) <= s.reorder_point;

export default function StockPage() {
  const { storeId } = useParams<{ storeId: string }>();
  const [stock, setStock] = useState<StockRow[] | null>(null);
  const [low, setLow] = useState<{ items: StockLowItem[]; total: number }>({ items: [], total: 0 });
  const [onlyLow, setOnlyLow] = useState(false);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [error, setError] = useState('');
  const [newKey, setNewKey] = useState<{ row: ApiKeyRow; key: string } | null>(null);
  const [csvOpen, setCsvOpen] = useState(false);
  const [page, setPage] = useState<Page>('levels');

  const load = () => {
    if (!storeId) return;
    api.stock(storeId).then((r) => { setStock(r.stock); setMovements(r.movements); }).catch((e) => setError(e.message));
    api.stockLow(storeId).then((r) => setLow({ items: r.low, total: r.total })).catch(() => {});
    api.apiKeys(storeId).then((r) => setKeys(r.keys.filter((k) => !k.revoked))).catch(() => {});
  };
  useEffect(load, [storeId]);

  if (error) {
    return (
      <main className="container">
        <div className="empty-state card"><h3>Couldn't load stock</h3><p>{error}</p>
          <Link className="btn" to="/dashboard">Back to stores</Link></div>
      </main>
    );
  }
  if (!stock) return <main className="container"><p className="muted">Loading…</p></main>;

  // the list follows the stock list unless the owner asks for the low ones alone
  const shown = onlyLow ? stock.filter(isLow) : stock;

  return (
    <main className="container">
      <div className="page-head">
        <div>
          <h1>
            Stock
            {low.total > 0 && <span className="badge count-badge low">{low.total} low</span>}
          </h1>
          <p className="muted" style={{ margin: 0 }}>
            Know what is running low, count the shelves, order what you need, and keep other systems in step.
          </p>
        </div>
        <Link className="btn ghost sm" to="/dashboard">← Stores</Link>
      </div>

      <div className="seg stock-pages" role="tablist" aria-label="Stock pages" style={{ marginBottom: 12 }}>
        {PAGES.map((p) => (
          <button key={p.id} type="button" role="tab" aria-selected={page === p.id} className={page === p.id ? 'active' : ''} onClick={() => setPage(p.id)}>
            {p.label}
          </button>
        ))}
      </div>

      {/* every page's cards sit in one track, a card's width apart — and
          minmax(0, …), not a bare 1fr: a bare track is never narrower than its
          widest content, the stock table, and a phone's page is then wider than
          its screen. This way the table keeps its own sideways scroll */}
      <div className="grid-stores" style={{ gridTemplateColumns: 'minmax(0, 1fr)' }}>
        {page === 'count' && <StockCount storeId={storeId!} stock={stock} onCounted={load} />}
        {page === 'orders' && <StockOrders storeId={storeId!} stock={stock} onStockChanged={load} />}
        {page === 'connections' && <StockConnections storeId={storeId!} />}

        {page === 'levels' && (
        <>
        {/* ------- Low stock: the alert (D2) ------- */}
        <section className={`card low-card${low.total > 0 ? ' has-low' : ''}`} aria-label="Low stock">
          <div className="row-between">
            <h3 style={{ margin: 0 }}>Low stock</h3>
            {low.total > 0 && (
              <button type="button" className={`btn sm${onlyLow ? ' primary' : ''}`} aria-pressed={onlyLow} onClick={() => setOnlyLow((v) => !v)}>
                {onlyLow ? 'Show everything' : 'Show only these in the list'}
              </button>
            )}
          </div>
          {low.items.length === 0 ? (
            <p className="muted" style={{ marginBottom: 0 }}>
              Nothing is running low. Give a product a <b>minimum</b> in the list, and it lands here the moment it runs under it.
            </p>
          ) : (
            <>
              <ul className="low-list">
                {low.items.map((item) => (
                  <li key={item.product_id}>
                    <b>{item.name}</b>
                    {item.category_name && <span className="muted"> · {item.category_name}</span>}
                    <span className="low-have">
                      <b className={item.quantity === 0 ? 'out' : ''}>{item.quantity}</b> of {item.minimum} minimum
                    </span>
                    {/* what is already on its way is said before what is left to order */}
                    {lowItemBadges(item).map((badge) => <span key={badge} className={badge.endsWith('on order') ? 'badge gray' : 'badge'}>{badge}</span>)}
                  </li>
                ))}
              </ul>
              {low.total > low.items.length && <p className="muted">…and {low.total - low.items.length} more</p>}
            </>
          )}
        </section>

        {/* ------- Stock levels ------- */}
        <div className="card">
          <div className="row-between">
            <h3 style={{ margin: 0 }}>Stock levels</h3>
            {onlyLow && <span className="muted" style={{ fontSize: 12.5 }}>Only what is at or under its minimum</span>}
          </div>
          {stock.length === 0 ? (
            <p className="muted">Add products in the editor first.</p>
          ) : shown.length === 0 ? (
            <p className="muted">Nothing is under its minimum.</p>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="stock-table">
                <thead>
                  <tr><th>Product</th><th>SKU</th><th>In stock</th><th>Minimum</th><th>Set count</th><th>±</th></tr>
                </thead>
                <tbody>
                  {shown.map((s) => (
                    <StockRowEl
                      key={s.product_id}
                      row={s}
                      onChanged={(level) => {
                        setStock((prev) => prev!.map((x) => (x.product_id === s.product_id ? { ...x, quantity: level.quantity } : x)));
                        load();
                      }}
                      onError={setError}
                      storeId={storeId!}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* ------- CSV interchange ------- */}
        <div className="card">
          <div className="row-between">
            <h3 style={{ margin: 0 }}>Spreadsheet interchange</h3>
            <button className="btn sm" onClick={() => setCsvOpen(true)}>Import CSV</button>
          </div>
          <p className="muted" style={{ fontSize: 13 }}>
            Import products (and stock counts) by dropping in a CSV file or pasting CSV from any spreadsheet or system.
            Export any time with{' '}
            <code style={{ cursor: 'pointer' }} onClick={() => window.open(`/api/stores/${storeId}/catalog.csv`, '_blank')}>catalog.csv</code>.
          </p>
        </div>

        {/* ------- API keys ------- */}
        <div className="card">
          <ApiKeysSection storeId={storeId!} keys={keys} onNewKey={setNewKey} onChanged={load} />
        </div>

        {/* ------- Movements ------- */}
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Recent movements</h3>
          {movements.length === 0 ? (
            <p className="muted">No stock movements yet.</p>
          ) : (
            // as the levels table: on a phone it scrolls in its own box, and the page with it does not
            <div style={{ overflowX: 'auto' }}>
              <table className="stock-table">
                <thead><tr><th>When</th><th>Product</th><th>Change</th><th>Now</th><th>Source</th></tr></thead>
                <tbody>
                  {movements.map((m) => (
                    <tr key={m.id}>
                      <td>{new Date(m.created_at + 'Z').toLocaleString()}</td>
                      <td>{m.product_name}</td>
                      <td style={{ color: m.delta >= 0 ? '#2f6f3e' : '#c2453a' }}>{m.delta > 0 ? '+' : ''}{m.delta}</td>
                      <td>{m.resulting_quantity}</td>
                      <td><code>{m.source}</code>{m.reason ? ` · ${m.reason}` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        </>
        )}
      </div>

      {newKey && (
        <Modal title="API key created" onClose={() => { setNewKey(null); load(); }}>
          <p className="muted">Copy it now — it is shown <b>only once</b>.</p>
          <code style={{ display: 'block', wordBreak: 'break-all', background: 'var(--bg, #f5f5f0)', padding: 10, borderRadius: 8 }}>
            {newKey.key}
          </code>
          <p className="muted" style={{ fontSize: 13 }}>
            Endpoints: <code>GET /api/v1/stock</code>, <code>POST /api/v1/stock/adjust</code>,{' '}
            <code>POST /api/v1/stock/set</code>, <code>GET /api/v1/map</code>. Auth header:{' '}
            <code>Authorization: Bearer …</code> or <code>X-API-Key: …</code>
          </p>
          <div className="modal-actions">
            <button className="btn primary" onClick={() => { setNewKey(null); load(); }}>Done</button>
          </div>
        </Modal>
      )}
      {csvOpen && (
        <CsvImportModal storeId={storeId!} onClose={() => setCsvOpen(false)} onDone={load} />
      )}
    </main>
  );
}

function StockRowEl({ row, storeId, onChanged, onError }: {
  row: StockRow; storeId: string; onChanged: (l: { quantity: number }) => void; onError: (m: string) => void;
}) {
  const [delta, setDelta] = useState('');
  const [count, setCount] = useState('');
  const [minimum, setMinimum] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<{ level: { quantity: number } }>) => {
    setBusy(true);
    try { onChanged((await fn()).level); } catch (e) { onError(e instanceof Error ? e.message : 'Failed'); } finally { setBusy(false); }
  };

  // an empty box on a row that has a line is "take it away"; on a row with none it is nothing to set
  const blank = minimum.trim() === '';
  const hasLine = row.reorder_point != null;
  const setLine = async () => {
    setBusy(true);
    try {
      await api.setStockMinimum(storeId, { product_id: row.product_id, minimum: blank ? null : Number(minimum) });
      setMinimum('');
      onChanged({ quantity: row.quantity ?? 0 });
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <tr className={isLow(row) ? 'is-low' : undefined}>
      <td>{row.name}{row.category_name ? <span className="muted"> · {row.category_name}</span> : ''}</td>
      <td><code>{row.sku || row.barcode || '—'}</code></td>
      <td><b>{row.quantity ?? 0}</b>{isLow(row) && <span className="badge count-badge low" style={{ marginLeft: 6 }}>low</span>}</td>
      <td>
        <span style={{ display: 'flex', gap: 4 }}>
          <input className="input" style={{ width: 70 }} type="number" min={0} placeholder={row.reorder_point == null ? '—' : String(row.reorder_point)} aria-label={`Minimum for ${row.name}`}
            value={minimum} onChange={(e) => setMinimum(e.target.value)} />
          <button
            className="btn sm"
            aria-label={blank ? (hasLine ? `Clear the minimum for ${row.name}` : undefined) : `Set the minimum for ${row.name}`}
            disabled={busy || (blank && !hasLine)}
            onClick={setLine}
          >
            {blank && hasLine ? 'Clear' : 'Set'}
          </button>
        </span>
      </td>
      <td>
        <span style={{ display: 'flex', gap: 4 }}>
          <input className="input" style={{ width: 70 }} type="number" min={0} placeholder={String(row.quantity ?? 0)} value={count} onChange={(e) => setCount(e.target.value)} />
          <button className="btn sm" aria-label={`Set the count of ${row.name}`} disabled={busy || count === ''} onClick={async () => { await run(() => api.setStock(storeId, { product_id: row.product_id, quantity: Number(count) })); setCount(''); }}>Set</button>
        </span>
      </td>
      <td>
        <span style={{ display: 'flex', gap: 4 }}>
          <input className="input" style={{ width: 70 }} type="number" placeholder="±" value={delta} onChange={(e) => setDelta(e.target.value)} />
          <button className="btn sm" aria-label={`Apply a change to ${row.name}`} disabled={busy || delta === ''} onClick={async () => { await run(() => api.adjustStock(storeId, { product_id: row.product_id, delta: Number(delta) })); setDelta(''); }}>Apply</button>
        </span>
      </td>
    </tr>
  );
}

function ApiKeysSection({ storeId, keys, onNewKey, onChanged }: {
  storeId: string; keys: ApiKeyRow[]; onNewKey: (k: { row: ApiKeyRow; key: string }) => void; onChanged: () => void;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api.createApiKey(storeId, name || 'API key');
      onNewKey({ row: r.key, key: r.api_key });
      setName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the key');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (keyId: string) => {
    setError('');
    try {
      await api.revokeApiKey(keyId);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke the key');
    }
  };

  return (
    <>
      <h3 style={{ marginTop: 0 }}>Independent tracking API (StockTrack)</h3>
      <p className="muted" style={{ fontSize: 13 }}>
        Create a key and point any other system — another POS, a spreadsheet plugin, a robot,
        another StoreMap store — at <code>/api/v1</code> to read and update this store's stock.
      </p>
      <form onSubmit={create} style={{ display: 'flex', gap: 6, maxWidth: 420 }}>
        <input className="input" placeholder="Key name, e.g. “Front POS”" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn primary" disabled={busy}>Create key</button>
      </form>
      {error && <div className="error-note">{error}</div>}
      {keys.length > 0 && (
        <table className="stock-table" style={{ marginTop: 10 }}>
          <thead><tr><th>Name</th><th>Key</th><th>Created</th><th>Last used</th><th></th></tr></thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k.id}>
                <td>{k.name}</td>
                <td><code>{k.key_prefix}…</code></td>
                <td>{new Date(k.created_at + 'Z').toLocaleDateString()}</td>
                <td>{k.last_used_at ? new Date(k.last_used_at + 'Z').toLocaleString() : 'never'}</td>
                <td><button className="btn sm danger" onClick={() => revoke(k.id)}>Revoke</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
