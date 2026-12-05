/** CSV interchange + StockTrack v1 API (ports of integrations.js and v1.js). */
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { AuthedEnv, Env } from '../config';
import { all, first, type D1Row } from '../db';
import { json, badRequest, jsonBody, rateLimit } from '../http';
import { ownedStore } from '../ownership';
import { requireAuth } from '../session';
import { sentText } from '../validate';
import { rowsFromCsv, toCsv } from '../csv';
import { upsertProduct, storeForApiKey, keyFromHeaders, adjustStock, setStock, stockForStore } from '../stock';

/* ---------------- CSV interchange (owner) ---------------- */

const csv = new Hono<AuthedEnv>();
csv.use('*', requireAuth);

csv.post('/:storeId/integrations/csv', async (c) => {
  const env = c.env;
  const store = await ownedStore(c, env, c.req.param('storeId'));
  const body = await jsonBody(c);
  let rows;
  try {
    rows = rowsFromCsv(body?.csv);
  } catch (err) {
    return badRequest(c, (err as Error).message); // e.g. the 5000-row import cap
  }
  if (!rows.length) return badRequest(c, 'No rows found in CSV (need a header row with name/sku columns)');
  let imported = 0;
  for (const row of rows) {
    const result = await upsertProduct(env, String(store.id), row, { source: 'sync:csv' });
    if (result) imported += 1;
  }
  return json(c, 200, { imported, total: rows.length });
});

csv.get('/:storeId/catalog.csv', async (c) => {
  const env = c.env;
  const store = await ownedStore(c, env, c.req.param('storeId'));
  const rows = await all(
    env,
    `SELECT p.name, p.brand, p.sku, p.barcode, p.price, c.name AS category,
            COALESCE(sl.quantity, '') AS quantity
     FROM products p
     LEFT JOIN categories c ON c.id = p.category_id
     LEFT JOIN stock_levels sl ON sl.product_id = p.id
     WHERE p.store_id = ? ORDER BY p.name COLLATE NOCASE`,
    store.id
  );
  const csvBody = toCsv(rows);
  return new Response(csvBody, {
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
const v1Limiter = rateLimit({ windowMs: 60_000, max: 300 });

v1.use('*', v1Limiter);
v1.use('*', async (c, next) => {
  const store = await storeForApiKey(c.env, keyFromHeaders(c.req.header('authorization'), c.req.header('x-api-key')));
  if (!store) {
    c.header('WWW-Authenticate', 'Bearer realm="stocktrack-v1"');
    return json(c, 401, { error: 'A valid API key is required (Authorization: Bearer skm_…)' });
  }
  c.set('store', store);
  await next();
});

v1.get('/store', (c) => {
  const store = c.get('store');
  return json(c, 200, { store: { id: String(store.id), name: store.name, slug: store.slug } });
});

v1.get('/products', async (c) => {
  const products = await all(
    c.env,
    `SELECT p.id, p.name, p.brand, p.sku, p.barcode, p.price, c.name AS category_name
     FROM products p LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.store_id = ? ORDER BY p.name COLLATE NOCASE`,
    c.get('store').id
  );
  return json(c, 200, { products });
});

v1.get('/stock', async (c) => {
  const stock = await stockForStore(c.env, String(c.get('store').id));
  const items = stock.map((s) =>
    c.req.query('include_products')
      ? s
      : { product_id: s.product_id, sku: s.sku, barcode: s.barcode, quantity: s.quantity ?? 0 }
  );
  return json(c, 200, { items });
});

v1.post('/products', async (c) => {
  const b: unknown = await c.req.json().catch(() => null);
  if (!b || typeof b !== 'object') return badRequest(c, 'JSON body required');
  try {
    const result = await upsertProduct(c.env, String(c.get('store').id), b as Record<string, unknown>, { source: 'api' });
    if (!result) return badRequest(c, 'Provide at least one of name, sku or barcode');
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
  if (!row) throw new HTTPException(400, { message: 'Unknown product: pass product_id, sku or barcode' });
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
    return json(c, 200, { level });
  } catch (err) {
    return badRequest(c, (err as Error).message);
  }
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
