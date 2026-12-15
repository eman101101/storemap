/** Stock tracking core) on D1. */
import type { Env } from './config';
import { all, first, run, stmt } from './db';
import { newId, sha256Hex, randomToken } from './util';

/**
 * Apply a signed delta to a product's stock level and log the movement.
 * One atomic D1 batch: upsert level → apply delta → log the movement (its
 * resulting_quantity comes straight from the updated row) → read the level back.
 */
export async function adjustStock(
  env: Env,
  storeId: string,
  productId: string,
  delta: number,
  { reason = '', source = 'manual' }: { reason?: string; source?: string } = {}
): Promise<Record<string, unknown> | null> {
  const product = await first(env, 'SELECT id FROM products WHERE id = ? AND store_id = ?', String(productId), String(storeId));
  if (!product) return null;

  const d = Number(delta);
  if (!Number.isFinite(d)) throw new Error('delta must be a number');

  const results = await env.DB.batch([
    stmt(env, 'INSERT OR IGNORE INTO stock_levels (product_id, quantity) VALUES (?, 0)', product.id),
    stmt(env, `UPDATE stock_levels SET quantity = quantity + ?, updated_at = datetime('now') WHERE product_id = ?`, d, product.id),
    stmt(
      env,
      `INSERT INTO stock_movements (id, product_id, delta, resulting_quantity, reason, source)
       SELECT ?, ?, ?, quantity, ?, ? FROM stock_levels WHERE product_id = ?`,
      newId(), product.id, d, String(reason).slice(0, 200), String(source).slice(0, 40), product.id
    ),
    stmt(env, 'SELECT * FROM stock_levels WHERE product_id = ?', product.id),
  ]);
  const selectResult = results[results.length - 1] as unknown as { results?: Record<string, unknown>[] };
  return selectResult.results?.[0] ?? null;
}

/** Set an absolute quantity (logged as the delta that produced it). */
export async function setStock(
  env: Env,
  storeId: string,
  productId: string,
  quantity: number,
  opts: { reason?: string; source?: string } = {}
): Promise<Record<string, unknown> | null> {
  if (!Number.isFinite(Number(quantity))) throw new Error('quantity must be a number');
  const product = await first(env, 'SELECT id FROM products WHERE id = ? AND store_id = ?', String(productId), String(storeId));
  if (!product) return null;
  const q = Number(quantity);
  // The delta is computed from the row's own quantity INSIDE the batch —
  // reading the current level beforehand lets two concurrent sets derive
  // from the same stale baseline. Batch statements run sequentially, so the
  // movement's `? - quantity` sees the pre-update value.
  // A movement is written only when the count moves (`quantity <> ?`). The
  // hourly Shopify sync and a re-imported CSV set counts that are already
  // right, and each would otherwise log a row of delta 0 — at catalogue scale,
  // millions of rows. A first count is still a movement: the level row is 0
  // until the statement after this one, so a non-zero count shows as its own delta.
  const results = await env.DB.batch([
    stmt(env, 'INSERT OR IGNORE INTO stock_levels (product_id, quantity) VALUES (?, 0)', product.id),
    stmt(
      env,
      `INSERT INTO stock_movements (id, product_id, delta, resulting_quantity, reason, source)
       SELECT ?, ?, ? - quantity, ?, ?, ? FROM stock_levels WHERE product_id = ? AND quantity <> ?`,
      newId(), product.id, q, q, String(opts.reason ?? '').slice(0, 200), String(opts.source ?? '').slice(0, 40), product.id, q
    ),
    stmt(env, `UPDATE stock_levels SET quantity = ?, updated_at = datetime('now') WHERE product_id = ?`, q, product.id),
    stmt(env, 'SELECT * FROM stock_levels WHERE product_id = ?', product.id),
  ]);
  const selectResult = results[results.length - 1] as unknown as { results?: Record<string, unknown>[] };
  return selectResult.results?.[0] ?? null;
}

/** The least a product may have on hand before the owner wants to know — its
 *  low-stock line. null takes the line away: with none, a product is never low.
 *  A count of 0 is a line too (nothing may be on hand at all). */
export async function setMinimum(env: Env, productId: string, minimum: number | null): Promise<void> {
  if (minimum === null) {
    await run(env, 'UPDATE stock_levels SET reorder_point = NULL WHERE product_id = ?', productId);
    return;
  }
  const m = Number(minimum);
  if (!Number.isFinite(m) || m < 0) throw new Error('minimum must be a non-negative number');
  await env.DB.batch([
    stmt(env, 'INSERT OR IGNORE INTO stock_levels (product_id, quantity) VALUES (?, 0)', productId),
    stmt(env, 'UPDATE stock_levels SET reorder_point = ? WHERE product_id = ?', m, productId),
  ]);
}

/** The two statements a low-stock line is written with — for the bulk import,
 *  which builds its own batches. */
const minimumStatements = (env: Env, productId: string, minimum: number): D1PreparedStatement[] => [
  stmt(env, 'INSERT OR IGNORE INTO stock_levels (product_id, quantity) VALUES (?, 0)', productId),
  stmt(env, 'UPDATE stock_levels SET reorder_point = ? WHERE product_id = ?', minimum, productId),
];

/** Everything at or under its low-stock line: the furthest under first, by how
 *  empty it is against its own line (a product with none of its 5 is worse off
 *  than one with 9 of its 10). `shortfall` is how many more would see it right.
 *  `total` says how many there are, however many were asked for. */
export function lowStockForStore(env: Env, storeId: string, limit = 200) {
  return all(
    env,
    `SELECT p.id AS product_id, p.name, p.sku, p.barcode, c.name AS category_name,
            sl.quantity, sl.reorder_point AS minimum,
            MAX(0, CEIL(sl.reorder_point - sl.quantity)) AS shortfall,
            COALESCE(s.name, '') AS supplier_name, ${ON_ORDER} AS on_order,
            COUNT(*) OVER () AS total
     FROM stock_levels sl JOIN products p ON p.id = sl.product_id
     LEFT JOIN categories c ON c.id = p.category_id
     LEFT JOIN suppliers s ON s.id = p.supplier_id
     WHERE p.store_id = ? AND sl.reorder_point IS NOT NULL AND sl.quantity <= sl.reorder_point
     ORDER BY sl.quantity * 1.0 / MAX(sl.reorder_point, 1), shortfall DESC, p.name COLLATE NOCASE
     LIMIT ?`,
    String(storeId),
    Math.max(1, Math.min(Number(limit) || 200, 1000))
  );
}

/** How many of a store's products are at or under their line — for a store list's badge. */
export async function lowStockCount(env: Env, storeId: string): Promise<number> {
  const row = await first(
    env,
    `SELECT COUNT(*) AS c FROM stock_levels sl JOIN products p ON p.id = sl.product_id
     WHERE p.store_id = ? AND sl.reorder_point IS NOT NULL AND sl.quantity <= sl.reorder_point`,
    String(storeId)
  );
  return Number(row?.c ?? 0);
}

/** Units of a product still on orders that have not been received — a draft's
 *  as much as an ordered one's: both are on their way, or meant to be. */
const ON_ORDER = `(SELECT COALESCE(SUM(l.quantity - COALESCE(l.received_quantity, 0)), 0) FROM purchase_order_lines l
     JOIN purchase_orders o ON o.id = l.order_id WHERE l.product_id = p.id AND o.status IN ('draft', 'ordered'))`;

/** All stock levels for a store, joined with product info: who it is bought
 *  from, for how much and packed how, and how many are on order. */
export function stockForStore(env: Env, storeId: string) {
  return all(
    env,
    `SELECT p.id AS product_id, p.name, p.sku, p.barcode, c.name AS category_name,
            p.supplier_id, s.name AS supplier_name, p.supplier_code, p.cost_price, p.pack_size,
            sl.quantity, sl.reorder_point, sl.updated_at,
            ${ON_ORDER} AS on_order
     FROM products p
     LEFT JOIN stock_levels sl ON sl.product_id = p.id
     LEFT JOIN categories c ON c.id = p.category_id
     LEFT JOIN suppliers s ON s.id = p.supplier_id
     WHERE p.store_id = ? ORDER BY p.name COLLATE NOCASE`,
    String(storeId)
  );
}

/** Recent movements for a store (newest first). */
export function movementsForStore(env: Env, storeId: string, limit = 50) {
  return all(
    env,
    `SELECT m.id, m.product_id, p.name AS product_name, m.delta, m.resulting_quantity,
            m.reason, m.source, m.created_at
     FROM stock_movements m JOIN products p ON p.id = m.product_id
     WHERE p.store_id = ? ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`,
    String(storeId),
    Math.max(1, Math.min(Number(limit) || 50, 200))
  );
}

/**
 * Upsert a product by SKU (then barcode, then name) and optionally set its stock.
 * Returns { product, created, level }. Used by CSV sync and the v1 API.
 * With `canCreate` false a row that would make a NEW product is not written
 * (null, as a row with nothing to save against is) — the free plan's product
 * limit, for a sync or a call that would go past it.
 */
export async function upsertProduct(
  env: Env,
  storeId: string,
  input: Record<string, unknown>,
  { source = 'api', canCreate = true, canSetSupplier = true }: { source?: string; canCreate?: boolean; canSetSupplier?: boolean } = {}
): Promise<{ product: Record<string, unknown>; created: boolean; level: Record<string, unknown> | null } | null> {
  const s = (v: unknown, max = 200): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const sku = s(input.sku, 60);
  const barcode = s(input.barcode, 60);
  const name = s(input.name);
  if (!name && !sku && !barcode) return null;
  const price =
    Number.isFinite(Number(input.price)) && input.price !== null && input.price !== '' ? Number(input.price) : null;

  let product: Record<string, unknown>;
  let created = false;
  if (sku) {
    // Atomic SKU upsert on the UNIQUE(store_id, sku) partial index
    // (migration 010) — the old check-then-insert let concurrent imports
    // duplicate a SKU. SQLite requires the index's WHERE clause repeated in
    // the conflict target for a partial index.
    const before = await first(env, 'SELECT id FROM products WHERE store_id = ? AND sku = ?', storeId, sku);
    if (!before && (!name || !canCreate)) return null;
    await run(
      env,
      `INSERT INTO products (id, store_id, name, brand, sku, barcode, price) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (store_id, sku) WHERE sku IS NOT NULL AND sku != ''
       DO UPDATE SET
         name = COALESCE(NULLIF(?, ''), name),
         brand = COALESCE(NULLIF(?, ''), brand),
         price = COALESCE(?, price),
         updated_at = datetime('now')`,
      newId(), storeId, name, s(input.brand, 100), sku, barcode, price,
      name, s(input.brand, 100), price
    );
    product = (await first(env, 'SELECT * FROM products WHERE store_id = ? AND sku = ?', storeId, sku))!;
    created = !before;
  } else {
    // No SKU to key on — fall back to barcode, then a name-only match.
    let existing: Record<string, unknown> | null = null;
    if (barcode) existing = await first(env, 'SELECT * FROM products WHERE store_id = ? AND barcode = ?', storeId, barcode);
    if (!existing && name) existing = await first(env, 'SELECT * FROM products WHERE store_id = ? AND name = ? AND sku = ?', storeId, name, '');
    if (existing) {
      await run(
        env,
        `UPDATE products SET
           name = COALESCE(NULLIF(?, ''), name),
           brand = COALESCE(NULLIF(?, ''), brand),
           price = ?, updated_at = datetime('now')
         WHERE id = ?`,
        name,
        s(input.brand, 100),
        price ?? existing.price,
        existing.id
      );
      product = (await first(env, 'SELECT * FROM products WHERE id = ?', existing.id))!;
    } else {
      if (!name || !canCreate) return null;
      const id = newId();
      await run(
        env,
        `INSERT INTO products (id, store_id, name, brand, sku, barcode, price) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        id, storeId, name, s(input.brand, 100), sku, barcode, price
      );
      product = (await first(env, 'SELECT * FROM products WHERE id = ?', id))!;
      created = true;
    }
  }

  if (input.minimum !== undefined && input.minimum !== null && Number.isFinite(Number(input.minimum))) {
    await setMinimum(env, String(product.id), Number(input.minimum));
  }
  if (canSetSupplier) await writeSupplierFields(env, storeId, [supplierFields(String(product.id), input)]);
  let level: Record<string, unknown> | null = null;
  if (input.quantity !== undefined && input.quantity !== null && Number.isFinite(Number(input.quantity))) {
    const cur = await first(env, 'SELECT quantity FROM stock_levels WHERE product_id = ?', product.id);
    const q = Number(input.quantity);
    level =
      cur === undefined
        ? await adjustStock(env, storeId, String(product.id), q, { reason: 'import', source })
        : await setStock(env, storeId, String(product.id), q, { reason: 'import', source });
  }
  return { product, created, level };
}

/* ---------------- bulk import ---------------- */

/** Statements per `batch()` on the bulk path. D1 counts a batch as ONE query
 *  against the 50 (Free) or 1,000 (Paid) an invocation may make, and gives a
 *  whole batch its 30 s. A row is at most four statements here (its product and
 *  its count), so the largest request the cap allows is 36 calls — where
 *  upsertProduct alone is six round trips a row that carries a count, three without one. */
const IMPORT_BATCH_STATEMENTS = 560;

/** What a later row of an import can match a product on — all upsertProduct matches on, plus the price it keeps when a row brings none. */
interface Matchable { id: string; sku: string; barcode: string; name: string; price: number | null }

/** D1 takes 2 MB to one bound string. The rows keyed by barcode or by name, in
 *  groups whose keys each come to well under that: a name is up to 200
 *  characters, several bytes each, and a file may be nothing but names. */
function bindableGroups(rows: { barcode: string; name: string }[]): { barcode: string; name: string }[][] {
  const encoder = new TextEncoder();
  const bytes = (key: string) => encoder.encode(JSON.stringify(key)).length + 1; // its quotes, and its comma
  const groups: { barcode: string; name: string }[][] = [];
  let group: { barcode: string; name: string }[] = [];
  let barcodes = 2;
  let names = 2; // each array's brackets
  for (const row of rows) {
    if (group.length && (barcodes + bytes(row.barcode) > 1_000_000 || names + bytes(row.name) > 1_000_000)) {
      groups.push(group);
      group = [];
      barcodes = 2;
      names = 2;
    }
    group.push(row);
    barcodes += bytes(row.barcode);
    names += bytes(row.name);
  }
  if (group.length) groups.push(group);
  return groups;
}

/**
 * Import many rows the way upsertProduct would, one after another — but in a
 * handful of D1 round trips instead of six a row.
 *
 * The products the file could match are read first — one indexed lookup for its
 * SKUs, one pass over the store for its barcodes and names — so every write is
 * a statement on a row already known, and nothing scans the catalogue. The rows
 * are then played out in file order exactly as upsertProduct plays them (a SKU
 * updates the product that has it; a barcode, then a name among the products
 * without a SKU; a row with no name can only update), which lets a row match a
 * product an earlier row of the same file made.
 *
 * Returns, per row, whether it was written — upsertProduct's non-null answer.
 * test/csv-import.test.ts imports one file both ways and compares every row.
 *
 * `createCap` is how many NEW products this import may make (the free plan's
 * limit, less what the account already holds): a row past it that would make
 * one is left out — it is not written, and its index goes to `capped` — while
 * every row that updates a product the store has still goes in. Left unset,
 * there is no cap.
 */
export async function importCsvRows(
  env: Env,
  storeId: string,
  rows: Record<string, unknown>[],
  { source = 'api', createCap, capped, canSetSupplier = true }: { source?: string; createCap?: number | null; capped?: number[]; canSetSupplier?: boolean } = {},
): Promise<boolean[]> {
  let made = 0; // new products so far
  const pastCap = (): boolean => createCap !== undefined && createCap !== null && made >= createCap;
  // read as upsertProduct reads a row
  const s = (v: unknown, max = 200): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const read = rows.map((input) => {
    const sku = s(input.sku, 60);
    const barcode = s(input.barcode, 60);
    const name = s(input.name);
    return {
      sku, barcode, name,
      brand: s(input.brand, 100),
      price: Number.isFinite(Number(input.price)) && input.price !== null && input.price !== '' ? Number(input.price) : null,
      count: input.quantity !== undefined && input.quantity !== null && Number.isFinite(Number(input.quantity)) ? Number(input.quantity) : null,
      minimum: input.minimum !== undefined && input.minimum !== null && Number.isFinite(Number(input.minimum)) ? Number(input.minimum) : null,
      supplier: s(input.supplier, 120),
      cost: input.cost !== undefined && input.cost !== null && input.cost !== '' && Number.isFinite(Number(input.cost)) ? Number(input.cost) : null,
    };
  });
  // what rows say of a supplier and a cost, for once their products are known
  const sourced: { row: number; id: string; supplier: string; cost: number | null }[] = [];
  const skus = [...new Set(read.filter((r) => r.sku).map((r) => r.sku))];
  const loose = read.filter((r) => !r.sku && (r.barcode || r.name));

  // json_each names every key in one bound parameter: a query may bind only 100
  const bySku = new Map<string, Matchable>();
  if (skus.length) {
    const found = (await all(
      env,
      'SELECT id, sku, barcode, name, price FROM products WHERE store_id = ? AND sku IN (SELECT value FROM json_each(?))',
      storeId, JSON.stringify(skus),
    )) as { id: string; sku: string; barcode: string; name: string; price: number | null }[];
    for (const p of found) bySku.set(p.sku, p);
  }
  const byBarcode = new Map<string, Matchable>();
  const byName = new Map<string, Matchable>();
  if (loose.length) {
    // …and D1 takes 2 MB to one string: a file of long names is looked up a
    // group at a time, each key in one group only
    const lookedUp = new Set<string>();
    for (const group of bindableGroups(loose)) {
      const barcodes: string[] = [];
      const names: string[] = [];
      for (const r of group) {
        for (const [key, into] of [[r.barcode, barcodes], [r.name, names]] as [string, string[]][]) {
          if (key && !lookedUp.has(key)) {
            lookedUp.add(key);
            into.push(key);
          }
        }
      }
      const found = (await all(
        env,
        `SELECT id, sku, barcode, name, price FROM products
         WHERE store_id = ? AND (barcode IN (SELECT value FROM json_each(?)) OR (sku = '' AND name IN (SELECT value FROM json_each(?))))
         ORDER BY rowid`,
        storeId, JSON.stringify(barcodes), JSON.stringify(names),
      )) as { id: string; sku: string; barcode: string; name: string; price: number | null }[];
      // several products can share a barcode or a name: a lookup finds the lowest rowid first
      for (const p of found) {
        if (p.barcode && !byBarcode.has(p.barcode)) byBarcode.set(p.barcode, p);
        if (!p.sku && p.name && !byName.has(p.name)) byName.set(p.name, p);
      }
    }
  }

  const written = new Array<boolean>(rows.length).fill(false);
  let statements: D1PreparedStatement[] = [];
  // where each queued row's product statement sits in the batch (its count's follow it)
  let queued: { row: number; at: number }[] = [];
  const flush = async () => {
    if (!statements.length) return;
    const out = await env.DB.batch(statements);
    // the row wrote iff its product statement changed a row (one deleted meanwhile: reported, not assumed)
    for (const q of queued) written[q.row] = Number(out[q.at]?.meta?.changes) > 0;
    statements = [];
    queued = [];
  };

  for (let i = 0; i < read.length; i++) {
    const r = read[i];
    let stmts: D1PreparedStatement[];
    let product: Matchable;
    if (r.sku) {
      const before = bySku.get(r.sku);
      if (!before && !r.name) continue; // a new product needs a name
      if (!before && pastCap()) { capped?.push(i); continue; }
      if (!before) made += 1;
      const id = before?.id ?? newId();
      // upsertProduct's own statement: atomic on the UNIQUE(store_id, sku) partial index
      stmts = [stmt(
        env,
        `INSERT INTO products (id, store_id, name, brand, sku, barcode, price) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (store_id, sku) WHERE sku IS NOT NULL AND sku != ''
         DO UPDATE SET
           name = COALESCE(NULLIF(?, ''), name),
           brand = COALESCE(NULLIF(?, ''), brand),
           price = COALESCE(?, price),
           updated_at = datetime('now')`,
        id, storeId, r.name, r.brand, r.sku, r.barcode, r.price,
        r.name, r.brand, r.price,
      )];
      if (before) {
        // brought up to date in place: every map that holds this product sees it
        before.name = r.name || before.name; // the barcode is only written when the product is made
        before.price = r.price ?? before.price;
        product = before;
      } else {
        product = { id, sku: r.sku, barcode: r.barcode, name: r.name, price: r.price };
        bySku.set(r.sku, product);
        if (r.barcode && !byBarcode.has(r.barcode)) byBarcode.set(r.barcode, product);
      }
    } else {
      const existing = (r.barcode ? byBarcode.get(r.barcode) : undefined) ?? (r.name ? byName.get(r.name) : undefined) ?? null;
      if (existing) {
        stmts = [stmt(
          env,
          `UPDATE products SET
             name = COALESCE(NULLIF(?, ''), name),
             brand = COALESCE(NULLIF(?, ''), brand),
             price = ?, updated_at = datetime('now')
           WHERE id = ?`,
          r.name, r.brand, r.price ?? existing.price, existing.id,
        )];
        if (!existing.sku && r.name && r.name !== existing.name) {
          // findable by its new name from here on, and no longer by its old one
          if (byName.get(existing.name) === existing) byName.delete(existing.name);
          existing.name = r.name;
          if (!byName.has(r.name)) byName.set(r.name, existing);
        }
        existing.price = r.price ?? existing.price;
        product = existing;
      } else {
        if (!r.name) continue; // a new product needs a name
        if (pastCap()) { capped?.push(i); continue; }
        made += 1;
        const id = newId();
        stmts = [stmt(env, `INSERT INTO products (id, store_id, name, brand, sku, barcode, price) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          id, storeId, r.name, r.brand, '', r.barcode, r.price)];
        product = { id, sku: '', barcode: r.barcode, name: r.name, price: r.price };
        byName.set(r.name, product);
        if (r.barcode) byBarcode.set(r.barcode, product);
      }
    }
    if (r.count !== null) {
      // setStock's own three writes, on the product this row just wrote
      stmts.push(
        stmt(env, 'INSERT OR IGNORE INTO stock_levels (product_id, quantity) VALUES (?, 0)', product.id),
        stmt(
          env,
          `INSERT INTO stock_movements (id, product_id, delta, resulting_quantity, reason, source)
           SELECT ?, ?, ? - quantity, ?, ?, ? FROM stock_levels WHERE product_id = ? AND quantity <> ?`,
          newId(), product.id, r.count, r.count, 'import', source, product.id, r.count,
        ),
        stmt(env, `UPDATE stock_levels SET quantity = ?, updated_at = datetime('now') WHERE product_id = ?`, r.count, product.id),
      );
    }
    if (r.minimum !== null && r.minimum >= 0) stmts.push(...minimumStatements(env, product.id, r.minimum));
    if (r.supplier || r.cost !== null) sourced.push({ row: i, id: product.id, supplier: r.supplier, cost: r.cost });
    if (statements.length + stmts.length > IMPORT_BATCH_STATEMENTS) await flush();
    queued.push({ row: i, at: statements.length });
    statements.push(...stmts);
  }
  await flush();
  if (canSetSupplier) await writeSupplierFields(env, storeId, sourced.filter((s) => written[s.row]).map(({ id, supplier, cost }) => ({ id, supplier, cost })));
  return written;
}

/** What one row said of a supplier and a cost, for the product it came to. */
function supplierFields(productId: string, said: { supplier?: unknown; cost?: unknown }): { id: string; supplier: string; cost: number | null } {
  return {
    id: productId,
    supplier: typeof said.supplier === 'string' ? said.supplier.trim().slice(0, 120) : '',
    cost: said.cost !== undefined && said.cost !== null && said.cost !== '' && Number.isFinite(Number(said.cost)) ? Number(said.cost) : null,
  };
}

/** Write what rows said of who an item is bought from and for how much. A
 *  supplier is named, as a person says it: one of the store's by that name is
 *  used, and a name not yet known is made — as a file's category would be.
 *  A row that says nothing of either leaves the item as it was. */
async function writeSupplierFields(env: Env, storeId: string, rows: { id: string; supplier: string; cost: number | null }[]): Promise<void> {
  // nothing said is nothing written — and not one round trip
  if (!rows.some((r) => r.supplier || r.cost !== null)) return;
  const named = [...new Set(rows.map((r) => r.supplier).filter(Boolean))];
  const known = named.length
    ? await all(env, 'SELECT id, name FROM suppliers WHERE store_id = ? AND name IN (SELECT value FROM json_each(?))', storeId, JSON.stringify(named))
    : [];
  const byName = new Map(known.map((s) => [String(s.name), String(s.id)]));
  for (const name of named.filter((n) => !byName.has(n))) {
    const id = newId();
    await run(env, 'INSERT INTO suppliers (id, store_id, name) VALUES (?, ?, ?)', id, storeId, name);
    byName.set(name, id);
  }
  const updates = rows.map((r) =>
    stmt(
      env,
      `UPDATE products SET supplier_id = CASE WHEN ? = '' THEN supplier_id ELSE ? END, cost_price = COALESCE(?, cost_price) WHERE id = ?`,
      r.supplier, byName.get(r.supplier) ?? '', r.cost, r.id
    )
  );
  // a hundred to a batch: well inside what one takes
  for (let i = 0; i < updates.length; i += 100) await env.DB.batch(updates.slice(i, i + 100));
}

/* ---------------- API keys ---------------- */

export async function hashKey(key: string): Promise<string> {
  return sha256Hex(key);
}

export async function generateApiKey(): Promise<{ key: string; prefix: string }> {
  const secret = randomToken(24).replace(/-/g, '').replace(/_/g, '').slice(0, 48).padEnd(48, '0');
  return { key: `skm_${secret}`, prefix: `skm_${secret.slice(0, 6)}` };
}

/** Resolve an API key to its store, or null. Also stamps last_used_at. */
export async function storeForApiKey(env: Env, rawKey: unknown): Promise<Record<string, unknown> | null> {
  if (typeof rawKey !== 'string' || !rawKey.startsWith('skm_')) return null;
  const row = await first(
    env,
    `SELECT k.id AS key_id, s.* FROM store_api_keys k
     JOIN stores s ON s.id = k.store_id
     WHERE k.key_hash = ? AND k.revoked = 0`,
    await hashKey(rawKey)
  );
  if (!row) return null;
  await run(env, `UPDATE store_api_keys SET last_used_at = datetime('now') WHERE id = ?`, row.key_id);
  return row;
}

/** Extract a key from Authorization: Bearer … or X-API-Key. */
export function keyFromHeaders(authHeader: string | undefined, apiKeyHeader: string | undefined): string | null {
  if (authHeader && authHeader.startsWith('Bearer ')) return authHeader.slice(7).trim();
  return typeof apiKeyHeader === 'string' ? apiKeyHeader.trim() : null;
}
