/**
 * Shopify integration tests: the GraphQL sync against a stub Admin API, the
 * sealed credential store, and webhook HMAC verification + handling.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHmac } from 'node:crypto';

process.env.NODE_ENV = 'test';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'storemap-shopify-'));
process.env.SESSION_SECRET = 'test-secret';
process.env.ENABLE_DEV_LOGIN = 'true';
process.env.PORT = '0';
process.env.CREDENTIALS_KEY = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');

const { createApp } = await import('../src/app.js');
const app = createApp();
const server = app.listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => new Promise((r) => server.close(r)));

const shopify = await import('../src/lib/shopify.js');
const { db } = await import('../src/db.js');
const { setStock } = await import('../src/lib/stock.js');

async function call(p, { method = 'GET', body, cookie, headers = {}, raw } = {}) {
  const res = await fetch(base + p, {
    method,
    headers: { ...(body !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* empty */ }
  return { status: res.status, body: json, text, res };
}
async function loginAs(email) {
  const r = await call('/api/auth/dev-login', { method: 'POST', body: { email } });
  return r.res.headers.getSetCookie().find((s) => s.startsWith('st_session=')).split(';')[0];
}

// ---------------------------------------------------------------- the stub Shopify
/** A stub Admin API with a fixed catalogue; records every call. */
function stubShopify({ products, shopName = 'Stub Shop' } = {}) {
  const calls = [];
  shopify.setShopifyFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, token: init.headers['X-Shopify-Access-Token'], query: body.query, variables: body.variables });
    if (body.query.includes('shop { name')) {
      return new Response(JSON.stringify({ data: { shop: { name: shopName, myshopifyDomain: 'stub.myshopify.com' } } }), { status: 200 });
    }
    const after = body.variables?.after ?? null;
    const pageSize = body.variables?.first ?? 250;
    const start = after ? Number(after) : 0;
    const page = products.slice(start, start + pageSize);
    const hasNext = start + pageSize < products.length;
    return new Response(JSON.stringify({ data: { products: { nodes: page, pageInfo: { hasNextPage: hasNext, endCursor: String(start + pageSize) } } } }), { status: 200 });
  });
  return calls;
}

const variant = (id, sku, { barcode = '', qty = 0, price = '9.99', itemId } = {}, title = 'Default Title') => ({
  id: `gid://shopify/ProductVariant/${id}`, sku, barcode, inventoryQuantity: qty, price, title,
  inventoryItem: { id: itemId ?? `gid://shopify/InventoryItem/${id}000` },
});
const product = (id, title, variants, extra = {}) => ({
  id: `gid://shopify/Product/${id}`, title, status: 'active', vendor: 'Acme', productType: '', variants: { nodes: variants }, ...extra,
});

// ---------------------------------------------------------------- sealed credentials
test('credentials are sealed at rest and open with the key', async () => {
  const cookie = await loginAs('seal-owner@shop.com');
  const storeId = (await call('/api/stores', { method: 'POST', cookie, body: { name: 'Seal Mart' } })).body.store.id;
  stubShopify();
  await shopify.saveIntegration(storeId, { shop: 'seal.myshopify.com', token: 'shpatu_SECRET-TOKEN-123' });
  const row = db.prepare("SELECT credentials FROM integrations WHERE store_id = ? AND provider = 'shopify'").get(storeId);
  assert.match(row.credentials, /^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
  assert.ok(!row.credentials.includes('SECRET'), 'the token is not stored in the clear');
  assert.deepEqual(await shopify.credentialsFor(storeId), { token: 'shpatu_SECRET-TOKEN-123', secret: '' });
});

// ---------------------------------------------------------------- the sync
test('the sync pulls variants into products by SKU and sets stock; a second run changes nothing', async () => {
  const cookie = await loginAs('sync-owner@shop.com');
  const storeId = (await call('/api/stores', { method: 'POST', cookie, body: { name: 'Sync Mart' } })).body.store.id;
  stubShopify({
    products: [
      product(1, 'Coffee Mug', [variant(11, 'MUG-RED', { qty: 12, price: '14.00' }, 'Red'), variant(12, 'MUG-BLUE', { qty: 7, price: '14.00' }, 'Blue')]),
      product(2, 'Oat Milk 1L', [variant(21, 'OAT-1L', { barcode: '5012345678901', qty: 40 })]),
      product(3, 'No Code Item', [variant(31, '', { barcode: '', qty: 5 })]), // unmatched: skipped
      // a product already in the catalogue under the same SKU is UPDATED, not duplicated
      product(4, 'Rye Bread', [variant(41, 'RYE-1', { qty: 9 })]),
    ],
  });
  // a pre-existing product with the same SKU as a Shopify variant
  const existing = (await call(`/api/stores/${storeId}/products`, { method: 'POST', cookie, body: { name: 'Rye Loaf', sku: 'RYE-1' } })).body.product;
  await shopify.saveIntegration(storeId, { shop: 'sync.myshopify.com', token: 'tok' });

  const s1 = await shopify.syncStore(storeId);
  assert.equal(s1.variants, 5);
  assert.equal(s1.created, 3, 'MUG-RED, MUG-BLUE, OAT-1L created');
  assert.equal(s1.updated, 1, 'RYE-1 updated the existing row');
  assert.equal(s1.stock, 4);

  const names = (sel) => db.prepare(`SELECT name, sku, barcode, price FROM products WHERE store_id = ? AND sku = ?`).get(storeId, sel);
  const red = names('MUG-RED');
  assert.equal(red.name, 'Coffee Mug — Red');
  assert.equal(Number(red.price), 14);
  const oat = names('OAT-1L');
  assert.equal(oat.barcode, '5012345678901');
  // Shopify is the source of truth: the pre-existing "Rye Loaf" takes Shopify's
  // name, brand and price on the same SKU. (Local edits to a synced product are
  // overwritten on the next sync — documented with the integration.)
  assert.equal((db.prepare('SELECT name FROM products WHERE id = ?').get(existing.id)).name, 'Rye Bread', 'Shopify is the source of truth');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM products WHERE store_id = ? AND sku = 'RYE-1'").get(storeId).n, 1, 'no duplicate');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM products WHERE store_id = ? AND sku = '' AND name = 'No Code Item'").get(storeId).n, 0, 'a variant with no sku/barcode is skipped');

  // stock came from inventoryQuantity
  const qty = (sku) => db.prepare('SELECT quantity FROM stock_levels sl JOIN products p ON p.id = sl.product_id WHERE p.store_id = ? AND p.sku = ?').get(storeId, sku)?.quantity;
  assert.equal(qty('MUG-RED'), 12);
  assert.equal(qty('MUG-BLUE'), 7);
  assert.equal(qty('OAT-1L'), 40);
  assert.equal(qty('RYE-1'), 9);

  // the variant and inventory-item ids are remembered for webhooks
  assert.equal(db.prepare('SELECT external_id FROM products WHERE sku = ?').get('MUG-RED').external_id, 'gid://shopify/ProductVariant/11');
  const cfg = JSON.parse(db.prepare("SELECT config FROM integrations WHERE store_id = ?").get(storeId).config);
  const redId = db.prepare("SELECT id FROM products WHERE sku = 'MUG-RED'").get().id;
  assert.equal(cfg.itemToProduct['gid://shopify/InventoryItem/11000'], redId);
  assert.equal(cfg.itemToProduct['11000'], redId, 'the bare id too');

  // movements are attributed to Shopify
  assert.ok(db.prepare("SELECT COUNT(*) n FROM stock_movements WHERE source = 'shopify'").get().n >= 4);

  // a second run is a no-op for counts and creates nothing
  const s2 = await shopify.syncStore(storeId);
  assert.equal(s2.created, 0);
  assert.equal(s2.updated, 4);
  assert.equal(qty('MUG-RED'), 12, 'absolute stock, not a re-add');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM products WHERE store_id = ?').get(storeId).n, 4);

  // the last sync was stamped
  assert.ok(db.prepare("SELECT last_sync_at FROM integrations WHERE store_id = ?").get(storeId).last_sync_at);
});

test('pagination is followed and a failing call is surfaced, never a half-written sync', async () => {
  const cookie = await loginAs('page-owner@shop.com');
  const storeId = (await call('/api/stores', { method: 'POST', cookie, body: { name: 'Page Mart' } })).body.store.id;
  const many = Array.from({ length: 600 }, (_, i) => product(1000 + i, `Item ${i}`, [variant(5000 + i, `SKU-${i}`, { qty: 1 })]));
  stubShopify({ products: many });
  await shopify.saveIntegration(storeId, { shop: 'page.myshopify.com', token: 'tok' });
  const s = await shopify.syncStore(storeId);
  assert.equal(s.variants, 600, 'all three pages');
  assert.equal(s.created, 600);

  // a 401 from Shopify throws — the caller reports it
  shopify.setShopifyFetch(async () => new Response('{"errors":"unauthorized"}', { status: 401 }));
  await assert.rejects(shopify.syncStore(storeId), /Shopify answered 401/);
});

test('probeShopify reports the shop, and a bad token is an error', async () => {
  stubShopify({ shopName: 'The Real Shop' });
  assert.equal((await shopify.probeShopify('probe.myshopify.com', 'tok')).name, 'The Real Shop');
  shopify.setShopifyFetch(async () => new Response(JSON.stringify({ errors: [{ message: 'invalid token' }] }), { status: 200 }));
  await assert.rejects(shopify.probeShopify('probe.myshopify.com', 'bad'), /invalid token/);
  assert.equal(shopify.normalizeShop('https://acme.myshopify.com/admin'), 'acme.myshopify.com');
  assert.equal(shopify.normalizeShop('not a host'), null);
});

// ---------------------------------------------------------------- webhooks
test('the webhook HMAC is verified over the raw body, timing-safe, and rejects every forgery', () => {
  const secret = 'whsec_abc123';
  const body = '{"id":1,"line_items":[]}';
  const good = createHmac('sha256', secret).update(body).digest('base64');
  assert.equal(shopify.webhookHmacValid(body, good, secret), true);
  // the same body, re-serialised with a space, is a DIFFERENT signature
  assert.equal(shopify.webhookHmacValid('{"id": 1,"line_items":[]}', good, secret), false, 'raw bytes matter');
  assert.equal(shopify.webhookHmacValid(body, good, 'wrong-secret'), false);
  assert.equal(shopify.webhookHmacValid(body, good + 'x', secret), false);
  assert.equal(shopify.webhookHmacValid(body, '', secret), false);
  assert.equal(shopify.webhookHmacValid(body, good, ''), false);
  assert.equal(shopify.webhookHmacValid(body, 'not base64!!', secret), false);
  assert.equal(shopify.webhookHmacValid(body, null, secret), false);
  // a Buffer body (Express raw) verifies the same as the string
  assert.equal(shopify.webhookHmacValid(Buffer.from(body), good, secret), true);
});

test('webhooks adjust stock on orders and set it on inventory updates; repeats are ignored', async () => {
  const cookie = await loginAs('hook-owner@shop.com');
  const storeId = (await call('/api/stores', { method: 'POST', cookie, body: { name: 'Hook Mart' } })).body.store.id;
  stubShopify({
    products: [
      product(1, 'Mug', [variant(11, 'MUG', { qty: 10 })]),
      product(2, 'Oat Milk', [variant(21, 'OAT', { qty: 30, barcode: '5012345678901' })]),
    ],
  });
  await shopify.saveIntegration(storeId, { shop: 'hook.myshopify.com', token: 'tok' });
  await shopify.syncStore(storeId);
  const qty = (sku) => db.prepare('SELECT quantity FROM stock_levels sl JOIN products p ON p.id = sl.product_id WHERE p.store_id = ? AND p.sku = ?').get(storeId, sku)?.quantity;
  assert.equal(qty('MUG'), 10);
  assert.equal(qty('OAT'), 30);

  // an order for 3 mugs, by SKU
  const o1 = shopify.handleWebhook(storeId, { topic: 'orders/create', eventId: 'evt-1', body: { name: '#1001', line_items: [{ sku: 'MUG', quantity: 3 }] } });
  assert.equal(o1.adjusted, 1);
  assert.equal(qty('MUG'), 7);

  // the same delivery again (Shopify's retry) changes nothing
  assert.deepEqual(shopify.handleWebhook(storeId, { topic: 'orders/create', eventId: 'evt-1', body: { line_items: [{ sku: 'MUG', quantity: 3 }] } }), { duplicate: true });
  assert.equal(qty('MUG'), 7, 'a retried delivery is not applied twice');

  // a NEW order with a different line-up: by barcode, and an unknown sku is skipped
  const o2 = shopify.handleWebhook(storeId, { topic: 'orders/create', eventId: 'evt-2', body: { name: '#1002', line_items: [{ barcode: '5012345678901', quantity: 2 }, { sku: 'NOPE', quantity: 5 }] } });
  assert.equal(o2.adjusted, 1);
  assert.equal(qty('OAT'), 28);

  // by variant gid, and by the bare variant id
  shopify.handleWebhook(storeId, { topic: 'orders/create', eventId: 'evt-3', body: { line_items: [{ variant_id: 'gid://shopify/ProductVariant/11', quantity: 1 }] } });
  assert.equal(qty('MUG'), 6);
  shopify.handleWebhook(storeId, { topic: 'orders/create', eventId: 'evt-4', body: { line_items: [{ variant_id: 21, quantity: 1 }] } });
  assert.equal(qty('OAT'), 27);

  // an inventory level update SETS the quantity (by inventory item gid, and bare)
  const r = shopify.handleWebhook(storeId, { topic: 'inventory_levels/update', eventId: 'evt-5', body: { inventory_item_id: 'gid://shopify/InventoryItem/11000', available: 25 } });
  assert.deepEqual(r, { set: 25 });
  assert.equal(qty('MUG'), 25);
  shopify.handleWebhook(storeId, { topic: 'inventory_levels/update', eventId: 'evt-6', body: { inventory_item_id: '21000', available: 50 } });
  assert.equal(qty('OAT'), 50);

  // unknown item / no quantity / odd topics are no-ops, never throws
  assert.deepEqual(shopify.handleWebhook(storeId, { topic: 'inventory_levels/update', eventId: 'evt-7', body: { inventory_item_id: 'nope', available: 1 } }), { skipped: 'unknown item' });
  assert.deepEqual(shopify.handleWebhook(storeId, { topic: 'inventory_levels/update', eventId: 'evt-8', body: { inventory_item_id: '11000' } }), { skipped: 'no quantity' });
  assert.deepEqual(shopify.handleWebhook(storeId, { topic: 'products/update', eventId: 'evt-9', body: {} }), { ignored: 'products/update' });
  // a negative or zero quantity line is not an adjustment
  shopify.handleWebhook(storeId, { topic: 'orders/create', eventId: 'evt-10', body: { line_items: [{ sku: 'MUG', quantity: -5 }, { sku: 'MUG', quantity: 0 }] } });
  assert.equal(qty('MUG'), 25);
  // movements carry the Shopify source and the order in the reason
  const mv = db.prepare("SELECT reason, source, delta FROM stock_movements WHERE reason LIKE 'Shopify order #1001%'").get();
  assert.equal(mv.source, 'shopify');
  assert.equal(mv.delta, -3);
});

// ---------------------------------------------------------------- the HTTP webhook
test('POST /api/webhooks/shopify: the raw body verifies; tampered, unsigned and re-serialised bodies are refused', async () => {
  const cookie = await loginAs('wh-owner@shop.com');
  const storeId = (await call('/api/stores', { method: 'POST', cookie, body: { name: 'Webhook Mart' } })).body.store.id;
  stubShopify({ products: [product(1, 'Mug', [variant(11, 'MUG', { qty: 10 })])] });
  const secret = 'whsec_live-xyz';
  await shopify.saveIntegration(storeId, { shop: 'hooks.myshopify.com', token: 'tok', secret });
  await shopify.syncStore(storeId);
  const qty = () => db.prepare("SELECT quantity FROM stock_levels sl JOIN products p ON p.id = sl.product_id WHERE p.store_id = ? AND p.sku = 'MUG'").get(storeId)?.quantity;
  assert.equal(qty(), 10);

  const headersFor = (body, s = secret, id = 'wh-1') => ({
    'X-Shopify-Topic': 'orders/create',
    'X-Shopify-Shop-Domain': 'hooks.myshopify.com',
    'X-Shopify-Webhook-Id': id,
    'X-Shopify-Hmac-Sha256': createHmac('sha256', s).update(body).digest('base64'),
  });
  // the exact bytes a client sends — real Shopify bodies carry spaces after
  // the colons, and it is THOSE bytes that get signed
  const exact = '{"id": 99, "name": "#2001", "line_items": [{"sku": "MUG", "quantity": 4}]}';

  const ok = await call('/api/webhooks/shopify', { method: 'POST', raw: exact, headers: headersFor(exact) });
  assert.equal(ok.status, 200, 'a real delivery verifies against the raw bytes the route received');
  assert.equal(ok.body.result.adjusted, 1);
  assert.equal(qty(), 6);

  // a re-serialised copy of the SAME object has different bytes → refused.
  // This is the whole reason for the raw-body parser: a JSON-parsed body
  // could never be verified.
  const reserialised = JSON.stringify(JSON.parse(exact));
  assert.notEqual(reserialised, exact, 'the fixture really does differ in bytes');
  const tampered = await call('/api/webhooks/shopify', { method: 'POST', raw: reserialised, headers: headersFor(exact) });
  assert.equal(tampered.status, 401);
  assert.equal(qty(), 6, 'nothing changed');

  // signed with the wrong secret / not signed / a replay
  assert.equal((await call('/api/webhooks/shopify', { method: 'POST', raw: exact, headers: headersFor(exact, 'other') })).status, 401);
  const { 'X-Shopify-Hmac-Sha256': _drop, ...noSig } = headersFor(exact);
  assert.equal((await call('/api/webhooks/shopify', { method: 'POST', raw: exact, headers: noSig })).status, 401);
  // the same delivery id again is a no-op (Shopify's retry)
  const replay = await call('/api/webhooks/shopify', { method: 'POST', raw: exact, headers: headersFor(exact) });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.result.duplicate, true);
  assert.equal(qty(), 6);

  // an unknown shop is acknowledged (nothing to retry), never a 404 loop
  const unknown = await call('/api/webhooks/shopify', { method: 'POST', raw: exact, headers: { ...headersFor(exact), 'X-Shopify-Shop-Domain': 'stranger.myshopify.com' } });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.body.ignored, 'unknown shop');
  // not a webhook at all
  assert.equal((await call('/api/webhooks/shopify', { method: 'POST', raw: '{}' })).status, 400);
});

test('the Shopify routes: connect tests the credentials, sync runs, status reports, disconnect forgets', async () => {
  const cookie = await loginAs('routes-owner@shop.com');
  const storeId = (await call('/api/stores', { method: 'POST', cookie, body: { name: 'Routes Mart' } })).body.store.id;
  stubShopify({ products: [product(1, 'Mug', [variant(11, 'MUG', { qty: 3 })])], shopName: 'Routes Shop' });

  assert.deepEqual((await call(`/api/stores/${storeId}/integrations/shopify`, { cookie })).body, { connected: false });
  // validation before anything is kept
  assert.equal((await call(`/api/stores/${storeId}/integrations/shopify`, { method: 'POST', cookie, body: { shop: 'not a host', token: 't' } })).status, 400);
  assert.equal((await call(`/api/stores/${storeId}/integrations/shopify`, { method: 'POST', cookie, body: { shop: 'routes.myshopify.com' } })).status, 400);
  // a token Shopify rejects is refused, and nothing is stored
  shopify.setShopifyFetch(async () => new Response(JSON.stringify({ errors: [{ message: 'invalid token' }] }), { status: 200 }));
  const badTok = await call(`/api/stores/${storeId}/integrations/shopify`, { method: 'POST', cookie, body: { shop: 'routes.myshopify.com', token: 'bad' } });
  assert.equal(badTok.status, 400);
  assert.match(badTok.body.error, /did not accept/);
  assert.equal((await call(`/api/stores/${storeId}/integrations/shopify`, { cookie })).body.connected, false);

  // good credentials connect
  stubShopify({ products: [product(1, 'Mug', [variant(11, 'MUG', { qty: 3 })])], shopName: 'Routes Shop' });
  const connected = await call(`/api/stores/${storeId}/integrations/shopify`, { method: 'POST', cookie, body: { shop: 'https://routes.myshopify.com', token: 'tok', secret: 'whsec' } });
  assert.equal(connected.status, 200);
  assert.equal(connected.body.shop, 'routes.myshopify.com', 'a pasted admin URL becomes the bare domain');
  assert.equal(connected.body.shopName, 'Routes Shop');

  const synced = await call(`/api/stores/${storeId}/integrations/shopify/sync`, { method: 'POST', cookie });
  assert.equal(synced.status, 200);
  assert.equal(synced.body.created, 1);
  const status = (await call(`/api/stores/${storeId}/integrations/shopify`, { cookie })).body;
  assert.equal(status.connected, true);
  assert.ok(status.last_sync_at);
  assert.equal(status.last_summary.created, 1);

  // a sync against a failing Shopify reports the error and keeps the connection
  shopify.setShopifyFetch(async () => new Response('', { status: 500 }));
  const failed = await call(`/api/stores/${storeId}/integrations/shopify/sync`, { method: 'POST', cookie });
  assert.equal(failed.status, 400);
  assert.match((await call(`/api/stores/${storeId}/integrations/shopify`, { cookie })).body.last_error, /500/);

  // outsiders may not see or touch it
  const outsider = await loginAs('routes-outsider@shop.com');
  assert.equal((await call(`/api/stores/${storeId}/integrations/shopify`, { cookie: outsider })).status, 404);
  assert.equal((await call(`/api/stores/${storeId}/integrations/shopify/sync`, { method: 'POST', cookie: outsider })).status, 404);

  // disconnect forgets the credentials
  assert.equal((await call(`/api/stores/${storeId}/integrations/shopify`, { method: 'DELETE', cookie })).status, 200);
  assert.equal((await call(`/api/stores/${storeId}/integrations/shopify`, { cookie })).body.connected, false);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM integrations WHERE store_id = ?").get(storeId).n, 0);
});
