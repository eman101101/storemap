/**
 * Count stock: the shelf against the book. Type what is there for each item —
 * or scan its barcode to be taken to its row — and apply the count. Only what
 * differs from the book is written, each as a movement saying it was counted;
 * what matches is left alone, as nothing moved.
 */
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../api';
import BarcodeScanner from '../BarcodeScanner';
import { usePlanModal } from '../../contexts';
import type { StockRow } from '../../types';

type Filter = 'all' | 'typed' | 'differing';

/** Whether a barcode is the one typed or scanned, either way round: a UPC-A is an EAN-13 with a zero in front. */
export const barcodeMatches = (have: string | null | undefined, read: string): boolean => {
  const a = (have ?? '').replace(/\s/g, '');
  return a !== '' && (a === read || (a.length === 12 && read === `0${a}`) || (a.length === 13 && a.startsWith('0') && read === a.slice(1)));
};

export default function StockCount({ storeId, stock, onCounted }: { storeId: string; stock: StockRow[]; onCounted: () => void }) {
  const { openPlan } = usePlanModal();
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string; needPlan?: boolean } | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanNote, setScanNote] = useState('');
  const [limit, setLimit] = useState(150);
  const [flash, setFlash] = useState<string | null>(null);
  const inputs = useRef(new Map<string, HTMLInputElement>());

  // one count in at a time: a value that is not a whole number of 0 or more is left out, and said so
  const read = (id: string): number | null => {
    const value = Number(typed[id]);
    return typed[id] !== undefined && typed[id] !== '' && Number.isInteger(value) && value >= 0 ? value : null;
  };
  const differing = (row: StockRow) => read(row.product_id) !== null && read(row.product_id) !== (row.quantity ?? 0);

  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = stock.filter((row) => {
    const hay = `${row.name} ${row.sku} ${row.barcode ?? ''}`.toLowerCase();
    if (!words.every((w) => hay.includes(w))) return false;
    if (filter === 'typed') return typed[row.product_id] !== undefined;
    if (filter === 'differing') return differing(row);
    return true;
  });
  const typedCount = Object.keys(typed).filter((id) => read(id) !== null).length;
  const changes = stock.filter(differing).length;

  // D3: the count applied — only what differs from the book is written
  const apply = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const lines = stock.filter((row) => read(row.product_id) !== null).map((row) => ({ product_id: row.product_id, quantity: read(row.product_id)! }));
      const result = await api.countStock(storeId, { lines, note });
      setMessage({ kind: 'ok', text: `Count applied: ${result.changed} ${result.changed === 1 ? 'item' : 'items'} put right, ${result.counted - result.changed} as the book said them.` });
      setTyped({});
      setFilter('all');
      onCounted();
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'The count could not be applied', needPlan: err instanceof ApiError && err.status === 402 });
    } finally {
      setBusy(false);
    }
  };

  // a barcode read off the pack: its row is brought out and its box is waiting
  const scanned = (code: string) => {
    setScanning(false);
    const row = stock.find((r) => barcodeMatches(r.barcode, code));
    if (!row) {
      setScanNote('No item here has that barcode.');
      return;
    }
    setScanNote('');
    setQ('');
    setFilter('all');
    setFlash(row.product_id);
  };
  useEffect(() => {
    if (!flash) return;
    // the row may have been out of the list a moment ago: its box is there to focus only once it is drawn
    inputs.current.get(flash)?.focus();
    const timer = window.setTimeout(() => setFlash(null), 1600);
    return () => window.clearTimeout(timer);
  }, [flash]);

  return (
    <div className="card" data-testid="stock-count">
      <div className="row-between" style={{ gap: 10, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0 }}>Count stock</h3>
        <span className="muted" style={{ fontSize: 12.5 }}>
          {typedCount} {typedCount === 1 ? 'item' : 'items'} typed · {changes} {changes === 1 ? 'differs' : 'differ'} from the book
        </span>
      </div>
      <p className="muted" style={{ fontSize: 13, margin: '6px 0 10px' }}>
        Walk the shelves and type what is there. Only what differs from the book is written when the count is applied — each as a
        movement saying it was counted.
      </p>

      <div className="stock-count-tools">
        <input
          className="input"
          style={{ flex: '1 1 180px' }}
          placeholder="Find an item by name, SKU or barcode…"
          aria-label="Find an item to count"
          value={q}
          onChange={(e) => { setQ(e.target.value); setLimit(150); }}
        />
        <select className="select" aria-label="Which items to show" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
          <option value="all">Every item</option>
          <option value="typed">Typed so far</option>
          <option value="differing">Differing from the book</option>
        </select>
        <button type="button" className="search-scan" onClick={() => setScanning(true)} aria-label="Scan a barcode">Scan</button>
      </div>
      {scanNote && <div className="error-note" role="status">{scanNote}</div>}

      {message && (
        <div className={message.kind === 'error' ? 'error-note' : 'ok-note'} role="status" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ flex: 1, minWidth: 180 }}>{message.text}</span>
          {message.needPlan && <button type="button" className="btn sm" onClick={() => openPlan(message.text)}>See plans</button>}
        </div>
      )}

      {stock.length === 0 ? (
        <p className="muted">Add products in the editor first.</p>
      ) : matches.length === 0 ? (
        <p className="muted">{filter === 'typed' ? 'Nothing typed yet.' : filter === 'differing' ? 'Nothing differs from the book.' : 'Nothing matches.'}</p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="stock-table">
            <thead>
              <tr><th>Item</th><th>On the book</th><th>Counted</th><th>Difference</th></tr>
            </thead>
            <tbody>
              {matches.slice(0, limit).map((row, index) => {
                const counted = read(row.product_id);
                const delta = counted === null ? null : counted - (row.quantity ?? 0);
                return (
                  <tr key={row.product_id} className={flash === row.product_id ? 'count-flash' : undefined}>
                    <td>
                      <b>{row.name}</b>
                      {row.sku && <span className="muted"> · {row.sku}</span>}
                      {row.on_order ? <span className="muted"> · {row.on_order} on order</span> : null}
                    </td>
                    <td>{row.quantity ?? '—'}{row.reorder_point != null && <span className="muted"> / {row.reorder_point} min.</span>}</td>
                    <td>
                      <input
                        ref={(el) => { if (el) inputs.current.set(row.product_id, el); else inputs.current.delete(row.product_id); }}
                        className="input count-box"
                        style={{ width: 84 }}
                        type="number"
                        min={0}
                        step={1}
                        inputMode="numeric"
                        autoComplete="off"
                        aria-label={`Counted ${row.name}`}
                        value={typed[row.product_id] ?? ''}
                        onChange={(e) => setTyped((t) => ({ ...t, [row.product_id]: e.target.value }))}
                        onKeyDown={(e) => {
                          // Enter steps down the list, as a counting sheet is filled
                          if (e.key === 'Enter') inputs.current.get(matches[index + 1]?.product_id ?? row.product_id)?.focus();
                        }}
                      />
                    </td>
                    <td style={{ width: 90, fontWeight: 600, color: delta === null ? undefined : delta < 0 ? 'var(--red, #c2453a)' : 'var(--green, #2f6f3e)' }}>
                      {delta === null ? '' : delta > 0 ? `+${delta}` : delta === 0 ? '—' : delta}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {matches.length > limit && (
            <button type="button" className="btn sm" onClick={() => setLimit((l) => l + 150)}>Show 150 more</button>
          )}
        </div>
      )}

      <div className="stock-count-apply">
        <input className="input" style={{ flex: '1 1 200px' }} placeholder="A note for the movements (optional) — e.g. Friday close" aria-label="Note for the count" value={note} onChange={(e) => setNote(e.target.value)} />
        <button type="button" className="btn primary" disabled={busy || changes === 0} onClick={apply}>
          {busy ? 'Applying…' : `Apply ${changes} ${changes === 1 ? 'change' : 'changes'}`}
        </button>
      </div>
      {scanning && <BarcodeScanner onCode={scanned} onClose={() => setScanning(false)} />}
    </div>
  );
}
