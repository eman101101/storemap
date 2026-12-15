/** Owner stock tracking + API keys (port of routes/stock.js). */
import { Hono, type Context, type Next } from 'hono';
import type { StoreEnv } from '../config';
import { all, first, run } from '../db';
import { newId } from '../util';
import { json, badRequest, jsonBody, notFound } from '../http';
import { ownedStore, catalogCap } from '../ownership';
import { sentText } from '../validate';
import { adjustStock, setStock, setMinimum, stockForStore, movementsForStore, lowStockForStore, generateApiKey, hashKey } from '../stock';
import { requireAuth } from '../session';
import { recordAudit } from '../audit';
import { memberOnly } from '../membership';
import { announceStock } from '../connectors';

const app = new Hono<StoreEnv>();
// Every route here needs a signed-in member of the store: 401 for anybody else.
app.use('*', requireAuth);

/**
 * The store of a `/:storeId…` route, for a caller who may touch its stock and
 * its keys — everyone but Layout; anyone else gets the 404 ownedStore gives.
 * Registered on each ROUTE, not for the whole router: routes that are not
 * about a store are mounted under the same `/api/stores` prefix.
 */
async function storeOf(c: Context<StoreEnv>, next: Next): Promise<void> {
  c.set('store', await ownedStore(c, c.env, c.req.param('storeId'), catalogCap));
  await next();
}

app.get('/:storeId/stock', storeOf, async (c) => {
  const store = c.get('store');
  return json(c, 200, {
    stock: await stockForStore(c.env, String(store.id)),
    movements: await movementsForStore(c.env, String(store.id), 50),
  });
});

app.post('/:storeId/stock/adjust', storeOf, async (c) => {
  const env = c.env;
  const store = c.get('store');
  const body = await jsonBody(c);
  const delta = Number(body?.delta);
  if (!Number.isFinite(delta)) return badRequest(c, 'delta must be a number');
  const level = await adjustStock(env, String(store.id), String(body?.product_id), delta, { reason: sentText(body?.reason), source: 'manual' });
  if (!level) return notFound(c, 'Product not found');
  announceStock(c, String(store.id)); // the shop's webhook, told behind the response
  return json(c, 200, { level });
});

/** Everything at or under its low-stock line — the owner's alert list. */
app.get('/:storeId/stock/low', storeOf, async (c) => {
  const store = c.get('store');
  const low = await lowStockForStore(c.env, String(store.id));
  return json(c, 200, { low: low.map(({ total: _total, ...item }) => item), total: Number(low[0]?.total ?? 0) });
});

/** Set a product's low-stock line — the least it may have on hand before the
 *  owner wants to know. `minimum: null` takes the line away. */
app.post('/:storeId/stock/minimum', storeOf, async (c) => {
  const env = c.env;
  const store = c.get('store');
  const body = await jsonBody(c);
  const minimum = body?.minimum;
  if (minimum !== null && (typeof minimum !== 'number' || !Number.isFinite(minimum) || minimum < 0)) {
    return badRequest(c, 'minimum must be a non-negative number, or null for no low-stock line');
  }
  const product = await first(env, 'SELECT id FROM products WHERE id = ? AND store_id = ?', String(body?.product_id), String(store.id));
  if (!product) return notFound(c, 'Product not found');
  await setMinimum(env, String(product.id), minimum as number | null);
  const level = await first(env, 'SELECT product_id, quantity, reorder_point, updated_at FROM stock_levels WHERE product_id = ?', product.id);
  return json(c, 200, { level });
});

app.post('/:storeId/stock/set', storeOf, async (c) => {
  const env = c.env;
  const store = c.get('store');
  const body = await jsonBody(c);
  const quantity = Number(body?.quantity);
  if (!Number.isFinite(quantity) || quantity < 0) return badRequest(c, 'quantity must be a non-negative number');
  const level = await setStock(env, String(store.id), String(body?.product_id), quantity, { reason: sentText(body?.reason) || 'count', source: 'manual' });
  if (!level) return notFound(c, 'Product not found');
  announceStock(c, String(store.id)); // the shop's webhook, told behind the response
  return json(c, 200, { level });
});

/* ---------------- API keys ---------------- */

app.get('/:storeId/keys', storeOf, async (c) => {
  const env = c.env;
  const store = c.get('store');
  const keys = await all(
    env,
    'SELECT id, name, key_prefix, created_at, last_used_at, revoked FROM store_api_keys WHERE store_id = ? ORDER BY created_at DESC',
    store.id
  );
  return json(c, 200, { keys });
});

app.post('/:storeId/keys', storeOf, async (c) => {
  const env = c.env;
  const store = c.get('store');
  const limit = await memberOnly(c, env, c.get('config'), String(store.owner_id), 'api_keys');
  if (limit) return limit;
  const body = await jsonBody(c);
  const name = String(body?.name || 'API key').slice(0, 80);
  const cnt = await first(env, 'SELECT COUNT(*) c FROM store_api_keys WHERE store_id = ? AND revoked = 0', String(store.id));
  if (Number(cnt?.c ?? 0) >= 20) return badRequest(c, 'Too many API keys');
  const { key, prefix } = await generateApiKey();
  const id = newId();
  await run(env, 'INSERT INTO store_api_keys (id, store_id, name, key_hash, key_prefix) VALUES (?, ?, ?, ?, ?)', id, String(store.id), name, await hashKey(key), prefix);
  // The log says which key by label and prefix — the key itself, which is
  // shown exactly once below and then never again, never reaches it.
  await recordAudit(env, { storeId: String(store.id), actorId: c.get('user').id, action: 'apikey.create', target: id, detail: `${name} (${prefix})` });
  // The full key is shown exactly once — only its hash is stored.
  return json(c, 201, { key: { id, name, key_prefix: prefix, created_at: new Date().toISOString() }, api_key: key });
});

app.delete('/keys/:keyId', async (c) => {
  const env = c.env;
  // the key's store, label and state ride along for the log
  const row = await first(
    env,
    'SELECT k.id, k.name, k.key_prefix, k.revoked, k.store_id, s.owner_id FROM store_api_keys k JOIN stores s ON s.id = k.store_id WHERE k.id = ?',
    String(c.req.param('keyId'))
  );
  if (!row || row.owner_id !== c.get('user').id) return notFound(c, 'Key not found');
  await run(env, 'UPDATE store_api_keys SET revoked = 1 WHERE id = ?', row.id);
  // a key revoked already is not revoked again: the route still says ok, and there is nothing new to record
  if (!row.revoked) {
    await recordAudit(env, { storeId: String(row.store_id), actorId: c.get('user').id, action: 'apikey.revoke', target: String(row.id), detail: `${row.name} (${row.key_prefix})` });
  }
  return json(c, 200, { ok: true });
});

export default app;
