/**
 * Stock control: who the shop buys from, the orders it raises to them, and
 * what came of each — and the physical count that now and then sets the
 * book straight.
 *
 * An order is a draft until it is sent, then "ordered", and each line is
 * received as its goods come in: a delivery puts the count up, as a movement
 * in the ledger (stock_movements) with the order named. A count is only ever
 * movements too: what was on the shelf, against what the book said, the
 * difference written down once. Nothing here keeps a second copy of a count —
 * the level in stock_levels is the one.
 */
import type { Env } from './config';
import { all, first, run, stmt } from './db';
import { newId } from './util';
import { adjustStock } from './stock';

// ---- suppliers ----

export interface Supplier {
  id: string;
  store_id: string;
  name: string;
  contact: string;
  notes: string;
  created_at: string;
  /** How many of the store's items are bought from this supplier. */
  items: number;
}

/** What a supplier is told by: a name, a contact line, notes. */
export function readSupplier(input: Record<string, unknown>, had: Partial<Supplier> = {}): { supplier: Omit<Supplier, 'id' | 'store_id' | 'created_at' | 'items'> } | { problem: string } {
  const pick = (key: 'name' | 'contact' | 'notes'): string => (key in input ? String(input[key] ?? '') : String(had[key] ?? ''));
  const name = pick('name').trim().slice(0, 120);
  if (!name) return { problem: 'The supplier needs a name' };
  return { supplier: { name, contact: pick('contact').trim().slice(0, 300), notes: pick('notes').trim().slice(0, 2000) } };
}

/** One supplier of a store, or null: the store's own, never another's. */
export async function supplierById(env: Env, storeId: string, id: string): Promise<{ id: string } | null> {
  if (!id) return null;
  return (await first(env, 'SELECT id FROM suppliers WHERE id = ? AND store_id = ?', id.slice(0, 80), String(storeId))) as { id: string } | null;
}

/** Every supplier of a store, by name. */
export async function suppliersFor(env: Env, storeId: string): Promise<Supplier[]> {
  const rows = await all(
    env,
    `SELECT s.*, (SELECT COUNT(*) FROM products p WHERE p.supplier_id = s.id) AS items
     FROM suppliers s WHERE s.store_id = ? ORDER BY s.name COLLATE NOCASE`,
    String(storeId),
  );
  return rows.map((r) => ({
    id: String(r.id), store_id: String(r.store_id), name: String(r.name), contact: String(r.contact ?? ''), notes: String(r.notes ?? ''),
    created_at: String(r.created_at), items: Number(r.items ?? 0),
  }));
}

/** Add a supplier, or change what one is called and how it is reached. */
export async function saveSupplier(env: Env, storeId: string, supplier: Omit<Supplier, 'id' | 'store_id' | 'created_at' | 'items'>, id?: string): Promise<Supplier | null> {
  if (id) {
    const had = await first(env, 'SELECT id FROM suppliers WHERE id = ? AND store_id = ?', id, String(storeId));
    if (!had) return null;
    await run(env, 'UPDATE suppliers SET name = ?, contact = ?, notes = ? WHERE id = ?', supplier.name, supplier.contact, supplier.notes, id);
  } else {
    id = newId();
    await run(env, 'INSERT INTO suppliers (id, store_id, name, contact, notes) VALUES (?, ?, ?, ?, ?)', id, String(storeId), supplier.name, supplier.contact, supplier.notes);
  }
  const row = await first(env, 'SELECT * FROM suppliers WHERE id = ?', id);
  return { ...(row as unknown as Supplier), store_id: String(storeId), items: 0 };
}

/** Take a supplier away. Its items stay, with no supplier — they are still sold. */
export async function deleteSupplier(env: Env, storeId: string, id: string): Promise<boolean> {
  const had = await first(env, 'SELECT id FROM suppliers WHERE id = ? AND store_id = ?', id, String(storeId));
  if (!had) return false;
  await env.DB.batch([
    stmt(env, "UPDATE products SET supplier_id = '' WHERE supplier_id = ? AND store_id = ?", id, String(storeId)),
    stmt(env, 'DELETE FROM suppliers WHERE id = ?', id),
  ]);
  return true;
}

// ---- purchase orders ----

export type OrderStatus = 'draft' | 'ordered' | 'received' | 'cancelled';

export interface OrderLine {
  id: string;
  order_id: string;
  product_id: string;
  name: string;
  sku: string;
  barcode: string;
  /** Units ordered. */
  quantity: number;
  /** What one cost as it was ordered — null where the item had no cost. */
  cost_price: number | null;
  /** Units received so far. */
  received_quantity: number;
}

export interface Order {
  id: string;
  store_id: string;
  supplier_id: string;
  supplier_name: string;
  /** The shop's own number for it, from 1: "order 3". */
  number: number;
  status: OrderStatus;
  note: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  ordered_at: string | null;
  received_at: string | null;
  lines: OrderLine[];
  /** Units over every line; and of those, how many have come in. */
  units: number;
  received_units: number;
  /** What the order comes to at the costs it was made out at; null where a line had no cost. */
  cost_total: number | null;
}

const ORDER_SELECT = `SELECT o.*, s.name AS supplier_name FROM purchase_orders o JOIN suppliers s ON s.id = o.supplier_id`;
const LINE_SELECT = `SELECT l.*, p.name, p.sku, p.barcode FROM purchase_order_lines l JOIN products p ON p.id = l.product_id`;

const number = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A line as the routes hand it on. */
const lineOf = (l: Record<string, unknown>): OrderLine => ({
  id: String(l.id), order_id: String(l.order_id), product_id: String(l.product_id), name: String(l.name ?? ''), sku: String(l.sku ?? ''),
  barcode: String(l.barcode ?? ''), quantity: Number(l.quantity), cost_price: number(l.cost_price), received_quantity: number(l.received_quantity) ?? 0,
});

/** An order with its lines, and what they add up to. */
async function orderOf(env: Env, row: Record<string, unknown>, lines?: OrderLine[]): Promise<Order> {
  const found = lines ?? (await all(env, `${LINE_SELECT} WHERE l.order_id = ? ORDER BY l.rowid`, row.id)).map(lineOf);
  return {
    id: String(row.id), store_id: String(row.store_id), supplier_id: String(row.supplier_id), supplier_name: String(row.supplier_name ?? ''),
    number: Number(row.number), status: String(row.status) as OrderStatus, note: String(row.note ?? ''), created_by: String(row.created_by ?? ''),
    created_at: String(row.created_at), updated_at: String(row.updated_at),
    ordered_at: row.ordered_at ? String(row.ordered_at) : null, received_at: row.received_at ? String(row.received_at) : null,
    lines: found,
    units: found.reduce((sum, l) => sum + l.quantity, 0),
    received_units: found.reduce((sum, l) => sum + l.received_quantity, 0),
    cost_total: linesCost(found),
  };
}

/** What lines come to at their costs — null if any line has none, for then the whole is not known. */
const linesCost = (lines: Pick<OrderLine, 'quantity' | 'cost_price'>[]): number | null => {
  let total = 0;
  for (const l of lines) {
    if (l.cost_price === null) return null;
    total += l.quantity * l.cost_price;
  }
  return Math.round(total * 100) / 100;
};

/** Every order of a store, newest first, each with its lines — the lines read in one go for them all. */
export async function ordersFor(env: Env, storeId: string): Promise<Order[]> {
  const rows = await all(env, `${ORDER_SELECT} WHERE o.store_id = ? ORDER BY o.created_at DESC, o.number DESC LIMIT 200`, String(storeId));
  if (!rows.length) return [];
  const lines = (await all(env, `${LINE_SELECT} JOIN purchase_orders o ON o.id = l.order_id WHERE o.store_id = ? ORDER BY l.rowid`, String(storeId))).map(lineOf);
  const byOrder = new Map<string, OrderLine[]>();
  for (const line of lines) byOrder.set(line.order_id, [...(byOrder.get(line.order_id) ?? []), line]);
  return Promise.all(rows.map((r) => orderOf(env, r, byOrder.get(String(r.id)) ?? [])));
}

/** One order, with its lines. */
export async function orderById(env: Env, storeId: string, id: string): Promise<Order | null> {
  const row = await first(env, `${ORDER_SELECT} WHERE o.id = ? AND o.store_id = ?`, String(id).slice(0, 80), String(storeId));
  return row ? orderOf(env, row) : null;
}

/** What an order is made of: a line for each product, so many units of it. */
export interface OrderInput {
  supplier_id: string;
  lines: { product_id: string; quantity: number; cost_price?: number | null }[];
  note?: string;
}

/** Check an order as it is sent: whole numbers of units, each of a product the store has, none twice. */
export function readOrderLines(input: { lines?: unknown }): { lines: { product_id: string; quantity: number }[] } | { problem: string } {
  const sent = Array.isArray(input.lines) ? input.lines : [];
  if (!sent.length) return { problem: 'An order needs at least one line' };
  if (sent.length > 500) return { problem: 'An order holds at most 500 lines' };
  const lines: { product_id: string; quantity: number }[] = [];
  for (const raw of sent) {
    const line = (raw ?? {}) as Record<string, unknown>;
    const quantity = Number(line.quantity);
    if (!line.product_id || !Number.isFinite(quantity) || quantity <= 0) return { problem: 'Each line needs a product and a number of units' };
    if (lines.some((l) => l.product_id === line.product_id)) return { problem: 'An item is in the order twice' };
    lines.push({ product_id: String(line.product_id).slice(0, 80), quantity });
  }
  return { lines };
}

/** Raise an order to a supplier — a draft, to be looked over before it goes. Its lines take each item's cost as the store knows it. */
export async function createOrder(env: Env, storeId: string, input: OrderInput, actorId: string): Promise<Order | null> {
  const supplier = await first(env, 'SELECT id FROM suppliers WHERE id = ? AND store_id = ?', String(input.supplier_id || ''), String(storeId));
  if (!supplier) return null;
  const products = await all(
    env,
    'SELECT id, cost_price, pack_size FROM products WHERE store_id = ? AND id IN (SELECT value FROM json_each(?))',
    String(storeId), JSON.stringify(input.lines.map((l) => l.product_id)),
  );
  const known = new Map(products.map((p) => [String(p.id), p]));
  if (input.lines.some((l) => !known.has(l.product_id))) return null;

  // the next number is taken under the unique index: two orders raised at once do not share one
  const id = newId();
  let made: Record<string, unknown> | null = null;
  for (let attempt = 0; attempt < 3 && !made; attempt++) {
    const next = Number((await first(env, 'SELECT COALESCE(MAX(number), 0) + 1 AS n FROM purchase_orders WHERE store_id = ?', String(storeId)))?.n ?? 1);
    try {
      await run(
        env,
        `INSERT INTO purchase_orders (id, store_id, supplier_id, number, note, created_by) VALUES (?, ?, ?, ?, ?, ?)`,
        id, String(storeId), supplier.id, next, String(input.note ?? '').trim().slice(0, 2000), String(actorId).slice(0, 80),
      );
      made = await first(env, `${ORDER_SELECT} WHERE o.id = ?`, id);
    } catch (err) {
      // a UNIQUE clash is the race this is written for; anything else is not
      if (attempt === 2 || !/UNIQUE/.test(String((err as Error).message))) throw err;
    }
  }
  if (!made) return null;
  const statements = input.lines.map((l) => {
    const cost = l.cost_price !== undefined && l.cost_price !== null && Number.isFinite(Number(l.cost_price)) ? Number(l.cost_price) : number(known.get(l.product_id)?.cost_price);
    return stmt(env, 'INSERT INTO purchase_order_lines (id, order_id, product_id, quantity, cost_price) VALUES (?, ?, ?, ?, ?)', newId(), id, l.product_id, l.quantity, cost);
  });
  for (let i = 0; i < statements.length; i += 100) await env.DB.batch(statements.slice(i, i + 100));
  return orderOf(env, made);
}

/** Send the order: a draft becomes one that is on its way. One already sent is answered as it is — asking twice is not a mistake. */
export async function markOrdered(env: Env, storeId: string, id: string): Promise<Order | null> {
  const changed = await first(
    env,
    `UPDATE purchase_orders SET status = 'ordered', ordered_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ? AND store_id = ? AND status = 'draft' RETURNING *`,
    String(id).slice(0, 80), String(storeId),
  );
  // read again whole: what RETURNING gives is the order's own columns, without its supplier's name
  if (changed) return orderById(env, storeId, id);
  const had = await orderById(env, storeId, id);
  return had?.status === 'ordered' ? had : null;
}

/** Take an order back before or after it was sent: nothing of it has come in. */
export async function cancelOrder(env: Env, storeId: string, id: string): Promise<Order | null> {
  const changed = await first(
    env,
    `UPDATE purchase_orders SET status = 'cancelled', updated_at = datetime('now')
     WHERE id = ? AND store_id = ? AND status IN ('draft', 'ordered')
       AND NOT EXISTS (SELECT 1 FROM purchase_order_lines l WHERE l.order_id = purchase_orders.id AND COALESCE(l.received_quantity, 0) > 0)
     RETURNING *`,
    String(id).slice(0, 80), String(storeId),
  );
  if (!changed) return null;
  return orderById(env, storeId, id);
}

/** What came in: for each line named, how many units. A line not named takes
 *  the rest of what was ordered for it. Each delivery is a movement in the
 *  ledger with the order named, and the count goes up by it. An order is
 *  "received" when nothing is left to come; a part-delivery stays "ordered",
 *  with what has come in kept. */
export async function receiveOrder(
  env: Env,
  storeId: string,
  id: string,
  received: { line_id: string; received: number }[],
): Promise<{ order: Order; movements: { product_id: string; name: string; received: number; quantity: number }[] } | null> {
  const order = await orderById(env, storeId, id);
  if (!order || order.status !== 'ordered') return null;
  // how much of each line is still to come
  const outstanding = new Map(order.lines.map((l) => [l.id, Math.max(0, l.quantity - l.received_quantity)]));
  const takings = new Map<string, number>();
  for (const r of received) {
    const left = outstanding.get(String(r.line_id));
    const units = Number(r.received);
    // a line that is not this order's, or a number that is not one, is refused whole: nothing of the delivery is written
    if (left === undefined || !Number.isFinite(units) || units < 0) return null;
    takings.set(String(r.line_id), Math.min(units, left));
  }
  // nothing named: all that is left of every line has come
  if (!received.length) for (const [lineId, left] of outstanding) if (left > 0) takings.set(lineId, left);

  const movements: { product_id: string; name: string; received: number; quantity: number }[] = [];
  for (const line of order.lines) {
    const units = takings.get(line.id) ?? 0;
    if (units <= 0) continue;
    const level = await adjustStock(env, storeId, line.product_id, units, { reason: `Received on order ${order.number}`, source: 'purchase' });
    if (!level) return null;
    await run(env, 'UPDATE purchase_order_lines SET received_quantity = COALESCE(received_quantity, 0) + ? WHERE id = ?', units, line.id);
    movements.push({ product_id: line.product_id, name: line.name, received: units, quantity: Number(level.quantity) });
  }
  const after = (await orderById(env, storeId, id))!;
  const complete = after.lines.every((l) => l.received_quantity >= l.quantity);
  await run(
    env,
    `UPDATE purchase_orders SET status = ?, received_at = COALESCE(received_at, datetime('now')), updated_at = datetime('now') WHERE id = ? AND store_id = ?`,
    complete ? 'received' : 'ordered', String(id).slice(0, 80), String(storeId),
  );
  after.status = complete ? 'received' : 'ordered';
  return { order: after, movements };
}

// ---- a physical count ----

export interface CountLine { product_id: string; quantity: number }

/** A count as it is sent: so many units for each product — whole or not (a cheese is weighed). */
export function readCountLines(input: { lines?: unknown }): { lines: CountLine[] } | { problem: string } {
  const sent = Array.isArray(input.lines) ? input.lines : [];
  if (!sent.length) return { problem: 'A count needs at least one line' };
  if (sent.length > 5000) return { problem: 'A count holds at most 5,000 lines' };
  const lines: CountLine[] = [];
  for (const raw of sent) {
    const line = (raw ?? {}) as Record<string, unknown>;
    const quantity = Number(line.quantity);
    if (!line.product_id || !Number.isFinite(quantity) || quantity < 0) return { problem: 'Each line needs a product and a count of 0 or more' };
    lines.push({ product_id: String(line.product_id).slice(0, 80), quantity });
  }
  return { lines };
}

/** How many of a batch of count lines a count writes at most: the level row, the movement and the level, as the import writes them. */
const COUNT_BATCH_STATEMENTS = 560;

/**
 * Write what was counted on the shelf. A product whose count is what the book
 * said is left alone — no movement, as nothing moved. One that differs gets
 * its level set to what was counted and a movement saying so, in batches as
 * the import writes, so a whole shop can be counted in one request.
 */
export async function countStock(
  env: Env,
  storeId: string,
  lines: CountLine[],
  { note = '' }: { note?: string } = {},
): Promise<{ counted: number; changed: number; lines: { product_id: string; name: string; sku: string; had: number | null; counted: number; delta: number }[] }> {
  const products = (await all(
    env,
    `SELECT p.id, p.name, p.sku, sl.quantity FROM products p LEFT JOIN stock_levels sl ON sl.product_id = p.id
     WHERE p.store_id = ? AND p.id IN (SELECT value FROM json_each(?))`,
    String(storeId), JSON.stringify([...new Set(lines.map((l) => l.product_id))]),
  )) as { id: string; name: string; sku: string; quantity: number | null }[];
  const known = new Map(products.map((p) => [p.id, p]));
  if (lines.some((l) => !known.has(l.product_id))) throw new Error('Product not found');
  // what is written below is right whatever happens in between — the movement's delta is counted from the row as it
  // is written, inside the batch. `had` and `delta` here are what the owner is told, read a moment before.

  const reason = `Counted${note.trim() ? `: ${note.trim().slice(0, 150)}` : ''}`;
  const result = lines.map((l) => {
    const p = known.get(l.product_id)!;
    return { product_id: l.product_id, name: p.name, sku: p.sku ?? '', had: p.quantity, counted: l.quantity, delta: l.quantity - (p.quantity ?? 0) };
  });
  const changed = result.filter((r) => r.delta !== 0);
  let statements: D1PreparedStatement[] = [];
  const flush = async () => {
    if (statements.length) await env.DB.batch(statements);
    statements = [];
  };
  for (const r of changed) {
    // setStock's own writes, on a row the count already knows: the movement says what it was before
    statements.push(
      stmt(env, 'INSERT OR IGNORE INTO stock_levels (product_id, quantity) VALUES (?, 0)', r.product_id),
      stmt(
        env,
        `INSERT INTO stock_movements (id, product_id, delta, resulting_quantity, reason, source)
         SELECT ?, ?, ? - quantity, ?, ?, ? FROM stock_levels WHERE product_id = ? AND quantity <> ?`,
        newId(), r.product_id, r.counted, r.counted, reason, 'stocktake', r.product_id, r.counted,
      ),
      stmt(env, `UPDATE stock_levels SET quantity = ?, updated_at = datetime('now') WHERE product_id = ?`, r.counted, r.product_id),
    );
    if (statements.length + 3 > COUNT_BATCH_STATEMENTS) await flush();
  }
  await flush();
  return { counted: lines.length, changed: changed.length, lines: result };
}
