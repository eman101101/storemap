/** CSV interchange + StockTrack v1 API (ports of integrations.js and v1.js). */
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { AuthedEnv, Env } from '../config';
import { all, first, type D1Row } from '../db';
import { json, badRequest, jsonBody, rateLimit, fail } from '../http';
import { ownedStore } from '../ownership';
import { requireAuth } from '../session';
import { sentText } from '../validate';
import { rowsFromCsv, csvCell, csvRowProblem, MAX_CSV_ERRORS } from '../csv';
import { upsertProduct, storeForApiKey, keyFromHeaders, adjustStock, setStock, setMinimum, importCsvRows } from '../stock';
import { toB64Url, fromB64Url, utf8, fromUtf8 } from '../util';
import { makeConfig } from '../config';
import { isMember, limitMet, roomFor } from '../membership';
import { announceStock } from '../connectors';

/* ---------------- keyset paging ---------------- */

/** The catalogue's own order: by name ignoring case, then by id — two names
 *  that differ only in case still have one order between them, so a page can
 *  hand the next one the place it stopped at. */
const CATALOG_ORDER = 'ORDER BY p.name COLLATE NOCASE, p.id';

/** And the rows after the one a cursor names — its `?`s: the name, the name again, the id. */
const AFTER = 'AND (p.name COLLATE NOCASE > ? OR (p.name COLLATE NOCASE = ? AND p.id > ?))';

/** The values AFTER binds for a cursor — null is the first page, which binds none. */
const afterParams = (after: [string, string] | null) => (after ? [after[0], after[0], after[1]] : []);

/** A cursor: the name and the id of the last row of the page before, opaque to the caller. */
const encodeCursor = ([name, id]: [string, string]) => toB64Url(utf8(JSON.stringify([name, id])));
function decodeCursor(raw: string): [string, string] | null {
  try {
    const pair: unknown = JSON.parse(fromUtf8(fromB64Url(raw)));
    if (Array.isArray(pair) && pair.length === 2 && pair.every((v) => typeof v === 'string')) return pair as [string, string];
  } catch {
    /* not one of ours */
  }
  return null;
}

/** A v1 list's page: `?limit=` is a whole number from 1 to 2,000 (more is 2,000), `?cursor=` one this API issued. */
const V1_PAGE_MAX = 2000;
function v1Page(c: Context): { limit: number; after: [string, string] | null } | { error: string } {
  const raw = c.req.query('limit');
  if (raw !== undefined && (!/^\d+$/.test(raw) || Number(raw) < 1)) {
    return { error: `limit must be a whole number from 1 to ${V1_PAGE_MAX}` };
  }
  const cursor = c.req.query('cursor');
  const after = cursor ? decodeCursor(cursor) : null;
  if (cursor && !after) return { error: 'cursor is not valid' };
  return { limit: Math.min(Number(raw ?? V1_PAGE_MAX), V1_PAGE_MAX), after };
}

/** `next` for a list that read one row more than its limit — which is how the last page is known. */
const nextPage = <T>(read: T[], limit: number, keyOf: (last: T) => [string, string]) =>
  read.length > limit ? encodeCursor(keyOf(read[limit - 1])) : null;

/* ---------------- CSV interchange (owner) ---------------- */

/** What a row held back by the free plan's product limit is told. */
const CAPPED_ROW = 'Not added: the free plan holds 500 products. Join to add the rest.';

const csv = new Hono<AuthedEnv>();
csv.use('*', requireAuth);

csv.post('/:storeId/integrations/csv', async (c) => {
  const env = c.env;
  const store = await ownedStore(c, env, c.req.param('storeId'));
  const body = await jsonBody(c);
  let rows: Record<string, unknown>[];
  try {
    rows = rowsFromCsv(body?.csv);
  } catch (err) {
    return badRequest(c, (err as Error).message); // e.g. the 5000-row import cap
  }
  if (!rows.length) return badRequest(c, 'No rows found in CSV (need a header row with name/sku columns)');
  // an import is usually a store's whole list brought up to date: rows that
  // update what the store has always go in, and only the rows that would make
  // a NEW product are held back once the account's plan has no room for more
  const capped: number[] = [];
  const written = await importCsvRows(env, String(store.id), rows, {
    source: 'sync:csv',
    createCap: await roomFor(env, c.get('config'), String(store.owner_id), 'products'),
    capped,
    // who an item is bought from is stock control: the membership's
    canSetSupplier: await isMember(env, c.get('config'), String(store.owner_id)),
  });
  // counts have changed: the shop's webhook is told now, behind the response
  announceStock(c, String(store.id));

  // The rows the owner has to look at — those not saved, and those saved with a
  // value left out — numbered the way a spreadsheet numbers them: the header is
  // row 1, the first row of data 2. At most MAX_CSV_ERRORS are listed, in file
  // order; errors_more counts the rest.
  const errors: { row: number; name: string; sku: string; error: string; imported: boolean }[] = [];
  let errorsMore = 0;
  rows.forEach((row, i) => {
    const error = csvRowProblem(row, written[i], capped.includes(i) ? CAPPED_ROW : undefined);
    if (!error) return;
    if (errors.length >= MAX_CSV_ERRORS) errorsMore += 1;
    else errors.push({ row: i + 2, name: String(row.name || ''), sku: String(row.sku || ''), error, imported: written[i] });
  });
  return json(c, 200, { imported: written.filter(Boolean).length, total: rows.length, errors, errors_more: errorsMore });
});

/** The export's columns, in its order — the keys of the one SELECT it was built from. */
const EXPORT_COLUMNS = ['name', 'brand', 'sku', 'barcode', 'price', 'category', 'quantity', 'minimum', 'supplier', 'cost'];

/** Rows per page of the export: about a megabyte of D1 answer, and about 25 of
 *  them for a 120,000-product catalogue — inside the Free plan's 50 queries an
 *  invocation, where the download would otherwise die part-way. */
const EXPORT_PAGE = 5000;

csv.get('/:storeId/catalog.csv', async (c) => {
  const env = c.env;
  const store = await ownedStore(c, env, c.req.param('storeId'));
  const storeId = String(store.id);
  const encoder = new TextEncoder();
  const line = (r: D1Row) => EXPORT_COLUMNS.map((col) => csvCell(r[col])).join(',');

  // Written page by page as the browser reads, so no one answer holds the whole
  // catalogue: the header goes out at once, then a keyset page at a time, in the
  // order there has always been, each cell as toCsv writes it.
  let after: [string, string] | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(encoder.encode(EXPORT_COLUMNS.join(','))),
    async pull(controller) {
      let page: D1Row[];
      try {
        page = await all(
          env,
          `SELECT p.id, p.name, p.brand, p.sku, p.barcode, p.price, c.name AS category,
                  COALESCE(sl.quantity, '') AS quantity, COALESCE(sl.reorder_point, '') AS minimum,
                  COALESCE(s.name, '') AS supplier, COALESCE(p.cost_price, '') AS cost
           FROM products p
           LEFT JOIN categories c ON c.id = p.category_id
           LEFT JOIN stock_levels sl ON sl.product_id = p.id
           LEFT JOIN suppliers s ON s.id = p.supplier_id
           WHERE p.store_id = ? ${after ? AFTER : ''}
           ${CATALOG_ORDER} LIMIT ?`,
          storeId, ...afterParams(after), EXPORT_PAGE,
        );
      } catch (err) {
        // the status line is long gone: the download ends short, and the log says why
        console.error(`catalog.csv export failed (store ${storeId}):`, (err as Error).message);
        controller.error(err);
        return;
      }
      if (!page.length) return controller.close();
      const last = page[page.length - 1];
      after = [String(last.name), String(last.id)];
      controller.enqueue(encoder.encode('\r\n' + page.map(line).join('\r\n')));
      if (page.length < EXPORT_PAGE) controller.close();
    },
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${store.slug}-catalog.csv"`,
    },
  });
});

/* ---------------- StockTrack v1 (API key) ---------------- */

/** The v1 API's context: the store its API key opened, set by the gate below. */
type V1Env = { Bindings: Env; Variables: { store: D1Row } };

const v1 = new Hono<V1Env>();
const v1Limiter = rateLimit({ binding: 'RL_API', windowMs: 60_000, max: 300 });

v1.use('*', v1Limiter);
v1.use('*', async (c, next) => {
  const store = await storeForApiKey(c.env, keyFromHeaders(c.req.header('authorization'), c.req.header('x-api-key')));
  if (!store) {
    c.header('WWW-Authenticate', 'Bearer realm="stocktrack-v1"');
    return fail(c, 401, 'A valid API key is required (Authorization: Bearer skm_…)');
  }
  c.set('store', store);
  await next();
});

v1.get('/store', (c) => {
  const store = c.get('store');
  return json(c, 200, { store: { id: String(store.id), name: store.name, slug: store.slug } });
});

// The two lists answer a page and a cursor (see v1Page): a whole store in one
// body was tens of megabytes at catalogue size. One row more than the limit is
// read, so `next` is null exactly on the last page.
v1.get('/products', async (c) => {
  const page = v1Page(c);
  if ('error' in page) return badRequest(c, page.error);
  const read = await all(
    c.env,
    `SELECT p.id, p.name, p.brand, p.sku, p.barcode, p.price, c.name AS category_name
     FROM products p LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.store_id = ? ${page.after ? AFTER : ''}
     ${CATALOG_ORDER} LIMIT ?`,
    c.get('store').id, ...afterParams(page.after), page.limit + 1,
  );
  const products = read.slice(0, page.limit);
  return json(c, 200, { products, next: nextPage(read, page.limit, (r) => [String(r.name), String(r.id)]) });
});

v1.get('/stock', async (c) => {
  const page = v1Page(c);
  if ('error' in page) return badRequest(c, page.error);
  // stockForStore's columns (stock.ts), a page at a time
  const read = await all(
    c.env,
    `SELECT p.id AS product_id, p.name, p.sku, p.barcode, c.name AS category_name,
            sl.quantity, sl.reorder_point, sl.updated_at
     FROM products p
     LEFT JOIN stock_levels sl ON sl.product_id = p.id
     LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.store_id = ? ${page.after ? AFTER : ''}
     ${CATALOG_ORDER} LIMIT ?`,
    c.get('store').id, ...afterParams(page.after), page.limit + 1,
  );
  const items = read.slice(0, page.limit).map((s) =>
    c.req.query('include_products')
      ? s
      : { product_id: s.product_id, sku: s.sku, barcode: s.barcode, quantity: s.quantity ?? 0 },
  );
  return json(c, 200, { items, next: nextPage(read, page.limit, (s) => [String(s.name), String(s.product_id)]) });
});

v1.post('/products', async (c) => {
  const b: unknown = await c.req.json().catch(() => null);
  if (!b || typeof b !== 'object') return badRequest(c, 'JSON body required');
  // the key names a store; the plan that limits it is its owner's
  const room = await roomFor(c.env, makeConfig(c.env, ''), String(c.get('store').owner_id), 'products');
  try {
    const storeId = String(c.get('store').id);
    const ownerId = String(c.get('store').owner_id);
    const result = await upsertProduct(c.env, storeId, b as Record<string, unknown>, { source: 'api', canCreate: room !== 0, canSetSupplier: await isMember(c.env, makeConfig(c.env, ''), ownerId) });
    announceStock(c, storeId); // a row that set a count: the shop's webhook is told, behind the response
    const keyed = (b as Record<string, unknown>).name || (b as Record<string, unknown>).sku || (b as Record<string, unknown>).barcode;
    if (!result) return keyed && room === 0 ? limitMet(c, 'products') : badRequest(c, 'Provide at least one of name, sku or barcode');
    return json(c, result.created ? 201 : 200, result);
  } catch (err) {
    return badRequest(c, (err as Error).message);
  }
});

/** The product a stock call names — by product_id, then sku, then barcode —
 *  together with the call's JSON body. */
async function resolveProduct(c: Context<V1Env>, env: Env): Promise<{ productId: string; body: Record<string, unknown> }> {
  const body = await jsonBody(c);
  const storeId = String(c.get('store').id);
  let row: D1Row | null = null;
  if (body.product_id) row = await first(env, 'SELECT id FROM products WHERE id = ? AND store_id = ?', String(body.product_id), storeId);
  if (!row && body.sku) row = await first(env, 'SELECT id FROM products WHERE store_id = ? AND sku = ?', storeId, String(body.sku));
  if (!row && body.barcode) row = await first(env, 'SELECT id FROM products WHERE store_id = ? AND barcode = ?', storeId, String(body.barcode));
  if (!row) {
    // Nothing named a product: the request is wrong, and is told what to pass.
    // Something did, and the store has no such product: it is not there — the
    // 404 every other route gives a product it cannot find.
    if (!body.product_id && !body.sku && !body.barcode) throw new HTTPException(400, { message: 'Unknown product: pass product_id, sku or barcode' });
    throw new HTTPException(404, { message: 'Unknown product: no product of this store has that product_id, sku or barcode' });
  }
  return { productId: String(row.id), body };
}

v1.post('/stock/adjust', async (c) => {
  const env = c.env;
  const { productId, body } = await resolveProduct(c, env);
  const delta = Number(body.delta);
  if (!Number.isFinite(delta)) return badRequest(c, 'delta must be a number');
  try {
    const level = await adjustStock(env, String(c.get('store').id), productId, delta, {
      reason: sentText(body.reason),
      source: String(body.source || 'api').slice(0, 40),
    });
    announceStock(c, String(c.get('store').id)); // the shop's webhook, told behind the response
    return json(c, 200, { level });
  } catch (err) {
    return badRequest(c, (err as Error).message);
  }
});

v1.post('/stock/set', async (c) => {
  const env = c.env;
  const { productId, body } = await resolveProduct(c, env);
  const quantity = Number(body.quantity);
  if (!Number.isFinite(quantity) || quantity < 0) return badRequest(c, 'quantity must be a non-negative number');
  try {
    const level = await setStock(env, String(c.get('store').id), productId, quantity, {
      reason: sentText(body.reason),
      source: String(body.source || 'api').slice(0, 40),
    });
    announceStock(c, String(c.get('store').id)); // the shop's webhook, told behind the response
    return json(c, 200, { level });
  } catch (err) {
    return badRequest(c, (err as Error).message);
  }
});

/** Set a product's low-stock line: `{ product_id | sku | barcode, minimum }` — null for none. */
v1.post('/stock/minimum', async (c) => {
  const env = c.env;
  const { productId, body } = await resolveProduct(c, env);
  const minimum = body.minimum;
  if (minimum !== null && (typeof minimum !== 'number' || !Number.isFinite(minimum) || minimum < 0)) {
    return badRequest(c, 'minimum must be a non-negative number, or null for no low-stock line');
  }
  await setMinimum(env, productId, minimum as number | null);
  const level = await first(env, 'SELECT product_id, quantity, reorder_point, updated_at FROM stock_levels WHERE product_id = ?', productId);
  return json(c, 200, { level });
});

v1.get('/map', async (c) => {
  const env = c.env;
  const storeId = String(c.get('store').id);
  const floors = await all(env, 'SELECT id, name, level, width_m, height_m FROM floors WHERE store_id = ?', storeId);
  const ids = floors.map((f) => f.id as string);
  const elements = ids.length
    ? await all(
        env,
        `SELECT id, floor_id, type, shape, geometry, label, color, meta, z_index
         FROM map_elements WHERE floor_id IN (${ids.map(() => '?').join(',')})`,
        ...ids
      )
    : [];
  return json(c, 200, { floors, elements });
});

export { csv, v1 };
