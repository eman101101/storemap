/**
 * Orders: what the shop buys, from whom, and what came in. An order is raised
 * from what is low (each line so many units, to the supplier's pack), sent,
 * and received as its goods arrive — the count going up by each delivery. It
 * prints as a sheet for the supplier. Suppliers are kept here too. (D4)
 */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, ApiError } from '../../api';
import { Modal } from '../ui';
import { usePlanModal } from '../../contexts';
import type { OrderStatus, PurchaseOrder, StockRow, Supplier } from '../../types';

/** Whether a product is at or under its low-stock line. */
const isLow = (s: { quantity: number | null; reorder_point: number | null }) => s.reorder_point != null && (s.quantity ?? 0) <= s.reorder_point;

/** How many to order to come up to the line, in whole packs: a line with room left in it gets one pack. */
export const suggested = (row: StockRow): number => {
  const pack = row.pack_size && row.pack_size > 0 ? row.pack_size : 1;
  const need = Math.max(0, (row.reorder_point ?? 0) - (row.quantity ?? 0) - (row.on_order ?? 0));
  return Math.max(pack, Math.ceil(need / pack) * pack);
};

const STATUS_WORD: Record<OrderStatus, string> = { draft: 'Draft', ordered: 'Ordered', received: 'Received', cancelled: 'Cancelled' };

const money = (n: number | null) => (n === null ? '—' : n.toFixed(2));

const when = (sql: string) => new Date(sql.replace(' ', 'T') + 'Z').toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

type Note = { kind: 'ok' | 'error'; text: string; needPlan?: boolean } | null;
const failed = (err: unknown, fallback: string): Note => ({ kind: 'error', text: err instanceof Error ? err.message : fallback, needPlan: err instanceof ApiError && err.status === 402 });

export default function StockOrders({ storeId, stock, onStockChanged }: { storeId: string; stock: StockRow[]; onStockChanged: () => void }) {
  const [orders, setOrders] = useState<PurchaseOrder[] | null>(null);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [raising, setRaising] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const { openPlan } = usePlanModal();

  const load = () => {
    api.orders(storeId).then((r) => setOrders(r.orders)).catch((e) => setNote(failed(e, 'Could not load the orders')));
    api.suppliers(storeId).then((r) => setSuppliers(r.suppliers)).catch(() => {});
  };
  useEffect(load, [storeId]);

  const open = orders?.find((o) => o.id === openId) ?? null;

  return (
    <>
      <div className="card" data-testid="stock-orders">
        <div className="row-between">
          <h3 style={{ margin: 0 }}>Orders</h3>
          <button
            type="button"
            className="btn sm primary"
            disabled={raising}
            onClick={() => setRaising(true)}
          >
            New order
          </button>
        </div>
        <p className="muted" style={{ fontSize: 13, margin: '6px 0 10px' }}>
          Raise an order from what is low, send it, and receive it as the goods come in — the count goes up by each delivery.
        </p>
        {note && (
          <div className={note.kind === 'error' ? 'error-note' : 'ok-note'} role="status" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ flex: 1, minWidth: 180 }}>{note.text}</span>
            {note.needPlan && <button type="button" className="btn sm" onClick={() => openPlan(note.text)}>See plans</button>}
          </div>
        )}
        {orders === null && !note ? (
          <p className="muted">Loading…</p>
        ) : orders && orders.length === 0 ? (
          <p className="muted">No orders yet.</p>
        ) : orders ? (
          <div style={{ overflowX: 'auto' }}>
            <table className="stock-table">
              <thead><tr><th>Order</th><th>Supplier</th><th>Status</th><th>Units in / ordered</th><th>Cost</th><th>Raised</th></tr></thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id} className={openId === o.id ? 'is-open' : undefined} onClick={() => setOpenId(openId === o.id ? null : o.id)} style={{ cursor: 'pointer' }}>
                    <td><b>#{o.number}</b></td>
                    <td>{o.supplier_name}</td>
                    <td><span className={`badge order-status ${o.status}`}>{STATUS_WORD[o.status]}</span></td>
                    <td>{o.received_units} / {o.units}</td>
                    <td>{o.cost_total === null ? '—' : money(o.cost_total)}</td>
                    <td>{when(o.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>

      {open && (
        <OrderDetail
          order={open}
          onChanged={() => { load(); onStockChanged(); }}
          onClose={() => setOpenId(null)}
          onNote={(n) => setNote(n)}
        />
      )}

      {raising && (
        <NewOrder
          storeId={storeId}
          stock={stock}
          suppliers={suppliers}
          onClose={() => setRaising(false)}
          onRaised={async (message) => {
            setRaising(false);
            setNote({ kind: 'ok', text: message });
            load();
            onStockChanged();
          }}
        />
      )}

      <Suppliers storeId={storeId} suppliers={suppliers} onChanged={load} onNote={(n) => setNote(n)} />
    </>
  );
}

/** One order: its lines, and what may be done with it where it stands. */
function OrderDetail({ order, onChanged, onClose, onNote }: { order: PurchaseOrder; onChanged: () => void; onClose: () => void; onNote: (n: Note) => void }) {
  const [received, setReceived] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [printing, setPrinting] = useState(false);

  // what is left to come of each line, filled in ready to be taken as it is
  const outstanding = (lineId: string) => {
    const line = order.lines.find((l) => l.id === lineId);
    return Math.max(0, (line?.quantity ?? 0) - (line?.received_quantity ?? 0));
  };
  const act = async (doing: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    try {
      await doing();
      after?.();
      onChanged();
    } catch (err) {
      onNote(failed(err, 'That could not be done'));
    } finally {
      setBusy(false);
    }
  };
  const record = () =>
    act(() =>
      api.receiveOrder(
        order.store_id, order.id,
        order.lines
          .map((l) => ({ line_id: l.id, received: Number(received[l.id] ?? outstanding(l.id)) }))
          .filter((l) => Number.isFinite(l.received) && l.received > 0),
      ),
    );
  const print = () => {
    setPrinting(true);
    // the sheet is in the document before the printer's dialogue opens
    window.setTimeout(() => {
      window.print();
      window.setTimeout(() => setPrinting(false), 500);
    }, 50);
  };

  const sheet = (
    <div className="order-sheet print-order-sheet">
      <h2>Order #{order.number}</h2>
      <p><b>{order.supplier_name}</b>{order.ordered_at ? ` · sent ${when(order.ordered_at)}` : ' · draft'}</p>
      <table>
        <thead><tr><th>Item</th><th>SKU</th><th>Ordered</th><th>Cost each</th><th>Line</th></tr></thead>
        {order.lines.map((l) => (
          <tr key={l.id}><td>{l.name}</td><td>{l.sku}</td><td>{l.quantity}</td><td>{l.cost_price === null ? '—' : money(l.cost_price)}</td><td>{l.cost_price === null ? '—' : money(l.cost_price * l.quantity)}</td></tr>
        ))}
      </table>
      <p className="order-sheet-total">{order.units} units{order.cost_total === null ? '' : ` · ${money(order.cost_total)}`}</p>
      {order.note && <p>{order.note}</p>}
    </div>
  );

  return (
    <div className="card" data-testid="order-detail">
      <div className="row-between">
        <h3 style={{ margin: 0 }}>
          Order #{order.number} <span className={`badge order-status ${order.status}`}>{STATUS_WORD[order.status]}</span>
        </h3>
        <div className="row-between" style={{ gap: 6 }}>
          <button type="button" className="btn sm" onClick={print}>Print</button>
          <button type="button" className="btn sm ghost" onClick={onClose}>Close</button>
        </div>
      </div>
      <p className="muted" style={{ fontSize: 13, margin: '6px 0 10px' }}>
        To <b>{order.supplier_name}</b> · raised {when(order.created_at)}
        {order.ordered_at ? ` · sent ${when(order.ordered_at)}` : ''}
        {order.received_at ? ` · received ${when(order.received_at)}` : ''}
        {order.note ? ` · ${order.note}` : ''}
      </p>
      <div style={{ overflowX: 'auto' }}>
        <table className="stock-table">
          <thead>
            <tr><th>Item</th><th>Ordered</th><th>Received</th>{order.status === 'ordered' && <th>This delivery</th>}<th>Cost each</th></tr>
          </thead>
          <tbody>
            {order.lines.map((l) => (
              <tr key={l.id}>
                <td><b>{l.name}</b>{l.sku && <span className="muted"> · {l.sku}</span>}</td>
                <td>{l.quantity}</td>
                <td>{l.received_quantity}{l.received_quantity < l.quantity ? <span className="muted"> / {l.quantity}</span> : null}</td>
                {order.status === 'ordered' && (
                  <td>
                    <input
                      className="input count-box"
                      style={{ width: 84 }}
                      type="number"
                      min={0}
                      step={1}
                      inputMode="numeric"
                      aria-label={`Delivered of ${l.name}`}
                      value={received[l.id] ?? String(outstanding(l.id))}
                      onChange={(e) => setReceived((r) => ({ ...r, [l.id]: e.target.value }))}
                    />
                  </td>
                )}
                <td>{l.cost_price === null ? '—' : money(l.cost_price)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted" style={{ fontSize: 12.5 }}>
        {order.units} units{order.received_units ? `, ${order.received_units} in` : ''}
        {order.cost_total !== null ? ` · ${money(order.cost_total)} at cost` : ''}.
      </p>

      <div className="row-between" style={{ marginTop: 8, gap: 8, flexWrap: 'wrap' }}>
        {order.status === 'draft' && (
          <>
            <button type="button" className="btn sm danger" disabled={busy} onClick={() => window.confirm(`Cancel order #${order.number}?`) && act(() => api.cancelOrder(order.store_id, order.id))}>Cancel order</button>
            <button type="button" className="btn sm primary" disabled={busy} onClick={() => act(() => api.sendOrder(order.store_id, order.id))}>Mark as sent</button>
          </>
        )}
        {order.status === 'ordered' && (
          <>
            {order.received_units === 0 && (
              <button type="button" className="btn sm danger" disabled={busy} onClick={() => window.confirm(`Cancel order #${order.number}?`) && act(() => api.cancelOrder(order.store_id, order.id))}>Cancel order</button>
            )}
            {/* the two ways to take a delivery stand together, apart from cancelling */}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginLeft: 'auto' }}>
              <button type="button" className="btn sm primary" disabled={busy} onClick={() => act(() => api.receiveOrder(order.store_id, order.id))}>All arrived</button>
              <button type="button" className="btn sm" disabled={busy} onClick={record}>Record delivery</button>
            </div>
          </>
        )}
      </div>
      {printing && createPortal(sheet, document.body)}
    </div>
  );
}

/** Raise an order: pick the supplier, tick what is wanted — what is low is
 *  ticked already, to the pack — and say how many. */
function NewOrder({ storeId, stock, suppliers, onClose, onRaised }: {
  storeId: string; stock: StockRow[]; suppliers: Supplier[]; onClose: () => void; onRaised: (message: string) => void;
}) {
  const { openPlan } = usePlanModal();
  const [supplierId, setSupplierId] = useState(suppliers[0]?.id ?? '');
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [costs, setCosts] = useState<Record<string, string>>({});
  const [q, setQ] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Note>(null);

  // what is low for a supplier is ticked for it, to the pack; changing supplier starts again
  useEffect(() => {
    setPicked(Object.fromEntries(stock.filter((s) => isLow(s) && s.supplier_id === supplierId).map((s) => [s.product_id, String(suggested(s))])));
    setCosts({});
  }, [supplierId, stock]);

  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = stock
    .filter((s) => words.every((w) => `${s.name} ${s.sku}`.toLowerCase().includes(w)))
    .sort((a, b) => Number(isLow(b)) - Number(isLow(a)) || a.name.localeCompare(b.name))
    .slice(0, 150);
  const lines = stock.filter((s) => Number(picked[s.product_id]) > 0);
  const costOf = (s: StockRow) => (costs[s.product_id] !== undefined ? Number(costs[s.product_id]) : s.cost_price ?? null);
  const total = lines.every((s) => costOf(s) !== null && Number.isFinite(costOf(s))) ? lines.reduce((sum, s) => sum + Number(picked[s.product_id]) * (costOf(s) ?? 0), 0) : null;
  const units = lines.reduce((sum, s) => sum + Number(picked[s.product_id]), 0);

  const raise = async () => {
    setBusy(true);
    setError(null);
    try {
      const made = await api.createOrder(storeId, { supplier_id: supplierId, lines: lines.map((s) => ({ product_id: s.product_id, quantity: Number(picked[s.product_id]) })), note });
      // what the order was made out at is kept on the items, and they are marked as this supplier's
      for (const s of lines) {
        const change: Parameters<typeof api.updateProduct>[1] = {};
        if (costs[s.product_id] !== undefined && Number(costs[s.product_id]) !== s.cost_price) change.cost_price = Number(costs[s.product_id]);
        if (s.supplier_id !== supplierId) change.supplier_id = supplierId;
        if (Object.keys(change).length) await api.updateProduct(s.product_id, change);
      }
      onRaised(`Order #${made.order.number} raised to ${made.order.supplier_name}: ${made.order.units} units.`);
    } catch (err) {
      setError(failed(err, 'The order could not be raised'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="New order" onClose={onClose} wide>
      {suppliers.length === 0 ? (
        <p className="muted">Add a supplier below first — an order goes to someone.</p>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); raise(); }} className="stack">
          <label className="field">
            <span>Supplier</span>
            <select className="select" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} aria-label="Supplier">
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <input className="input" placeholder="Find an item…" aria-label="Find an item for the order" value={q} onChange={(e) => setQ(e.target.value)} />
          <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
            What is low is ticked, to the pack. Items on the order are marked as this supplier&rsquo;s.
          </p>
          <div className="order-pick" style={{ overflowX: 'auto' }}>
            <table className="stock-table">
              <thead><tr><th></th><th>Item</th><th>On hand</th><th>Order</th><th>Cost each</th></tr></thead>
              <tbody>
                {shown.map((s) => {
                  const on = picked[s.product_id] !== undefined;
                  return (
                    <tr key={s.product_id} className={isLow(s) ? 'is-low' : undefined}>
                      <td>
                        <input
                          type="checkbox"
                          checked={on}
                          aria-label={`Order ${s.name}`}
                          onChange={(e) => setPicked((p) => {
                            const next = { ...p };
                            if (e.target.checked) next[s.product_id] = String(suggested(s));
                            else delete next[s.product_id];
                            return next;
                          })}
                        />
                      </td>
                      <td>
                        <b>{s.name}</b>
                        {s.pack_size ? <span className="muted"> · {s.pack_size} to a pack</span> : null}
                        {s.supplier_name && s.supplier_name !== suppliers.find((x) => x.id === supplierId)?.name ? <span className="muted"> · {s.supplier_name}</span> : null}
                      </td>
                      <td>{s.quantity ?? 0}{s.reorder_point != null ? <span className="muted"> / {s.reorder_point} min.</span> : null}{s.on_order ? <span className="muted"> · {s.on_order} on order</span> : null}</td>
                      <td>
                        <input
                          className="input count-box"
                          style={{ width: 84 }}
                          type="number"
                          min={0}
                          step={1}
                          inputMode="numeric"
                          aria-label={`How many ${s.name}`}
                          disabled={!on}
                          value={picked[s.product_id] ?? ''}
                          onChange={(e) => setPicked((p) => ({ ...p, [s.product_id]: e.target.value }))}
                        />
                      </td>
                      <td>
                        <input
                          className="input count-box"
                          style={{ width: 84 }}
                          type="number"
                          min={0}
                          step={0.01}
                          inputMode="decimal"
                          aria-label={`Cost of ${s.name}`}
                          value={costs[s.product_id] ?? (s.cost_price ?? '').toString()}
                          onChange={(e) => setCosts((c) => ({ ...c, [s.product_id]: e.target.value }))}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
            {lines.length} {lines.length === 1 ? 'line' : 'lines'} · {units} units · {total === null ? 'a cost is missing' : `${money(Math.round(total * 100) / 100)}`}.
          </p>
          <input className="input" placeholder="A note for the order (optional)" aria-label="Note for the order" value={note} onChange={(e) => setNote(e.target.value)} />
          {error && (
            <div className="error-note" role="status" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ flex: 1, minWidth: 180 }}>{error.text}</span>
              {error.needPlan && <button type="button" className="btn sm" onClick={() => openPlan(error.text)}>See plans</button>}
            </div>
          )}
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn primary" disabled={busy || lines.length === 0}>{busy ? 'Raising…' : 'Raise order'}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}

/** The shop's suppliers: add, change, take away. */
function Suppliers({ storeId, suppliers, onChanged, onNote }: { storeId: string; suppliers: Supplier[]; onChanged: () => void; onNote: (n: Note) => void }) {
  const [editing, setEditing] = useState<Partial<Supplier> | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing?.name?.trim()) return;
    setBusy(true);
    try {
      if (editing.id) await api.updateSupplier(storeId, editing.id, { name: editing.name, contact: editing.contact ?? '', notes: editing.notes ?? '' });
      else await api.createSupplier(storeId, { name: editing.name, contact: editing.contact ?? '', notes: editing.notes ?? '' });
      setEditing(null);
      onChanged();
    } catch (err) {
      onNote(failed(err, 'The supplier could not be saved'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card" data-testid="suppliers">
      <div className="row-between">
        <h3 style={{ margin: 0 }}>Suppliers{suppliers.length > 0 && <span className="muted" style={{ fontWeight: 400, fontSize: 12.5 }}> · {suppliers.length}</span>}</h3>
        <button type="button" className="btn sm" onClick={() => setEditing({})}>Add supplier</button>
      </div>
      {suppliers.length === 0 && !editing && <p className="muted" style={{ fontSize: 13 }}>Who the shop buys from. Add one, and orders can go to it.</p>}
      {suppliers.length > 0 && (
        <ul className="supplier-list">
          {suppliers.map((s) => (
            <li key={s.id}>
              <b>{s.name}</b>
              {s.contact && <span className="muted"> · {s.contact}</span>}
              <span className="muted"> · {s.items} {s.items === 1 ? 'item' : 'items'}</span>
              <span className="supplier-actions">
                <button type="button" className="btn sm ghost" onClick={() => setEditing(s)}>Edit</button>
                <button
                  type="button"
                  className="btn sm ghost"
                  onClick={async () => {
                    if (!window.confirm(`Remove ${s.name}? Its items stay, with no supplier.`)) return;
                    await api.deleteSupplier(storeId, s.id).catch((err) => onNote(failed(err, 'The supplier could not be removed')));
                    onChanged();
                  }}
                >
                  Remove
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <form onSubmit={save} className="stack" style={{ marginTop: 10 }}>
          <label className="field">
            <span>Name</span>
            <input className="input" value={editing.name ?? ''} onChange={(e) => setEditing({ ...editing, name: e.target.value })} aria-label="Supplier name" required autoFocus />
          </label>
          <label className="field">
            <span>Contact <span className="muted">(email or phone — where the order goes)</span></span>
            <input className="input" value={editing.contact ?? ''} onChange={(e) => setEditing({ ...editing, contact: e.target.value })} aria-label="Supplier contact" />
          </label>
          <label className="field">
            <span>Notes</span>
            <textarea className="input" rows={2} value={editing.notes ?? ''} onChange={(e) => setEditing({ ...editing, notes: e.target.value })} aria-label="Supplier notes" />
          </label>
          <div className="row-between">
            <button type="button" className="btn sm" onClick={() => setEditing(null)}>Cancel</button>
            <button type="submit" className="btn sm primary" disabled={busy || !editing.name?.trim()}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      )}
    </div>
  );
}
