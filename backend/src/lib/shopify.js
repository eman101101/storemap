/**
 * Shopify integration: pull a store's Shopify catalogue into its products
 * (matched by SKU, then barcode), keep stock in step, and take webhook
 * events. Built on the GraphQL Admin API — Shopify has retired the REST
 * product endpoints for new apps.
 *
 * Credentials live in `integrations.credentials`, sealed (lib/sealed.js).
 */
import { db, newId } from '../db.js';
import { config } from '../config.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { upsertProduct, setStock, adjustStock } from './stock.js';
import { createSecretBox } from './sealed.js';

const API_VERSION = '2026-10';
/** The access token is never sent anywhere but the shop's own Admin API. */
export function adminUrl(shop) {
  return `https://${shop}/admin/api/${API_VERSION}/graphql.json`;
}

/** A shop domain as typed by the owner → "shop.myshopify.com", or null. */
export function normalizeShop(raw) {
  let s = String(raw || '').trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  // a custom domain is fine too — anything that is a plain host
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(s)) return null;
  return s;
}

// ---- app_settings get/set (the sealed box keeps its key there) ----
async function getSetting(key) {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
  return row?.value ?? null;
}
async function setSetting(key, value) {
  db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}
const box = createSecretBox({ getSetting, setSetting, envKey: config.credentialsKey });

/** fetch seam: tests point it at a stub Shopify. */
let fetchImpl = globalThis.fetch;
export function setShopifyFetch(fn) {
  fetchImpl = fn;
}

/** The product fields the sync reads, per variant. */
const PRODUCTS_QUERY = `query products($first: Int!, $after: String, $query: String) {
  products(first: $first, after: $after, query: $query) {
    nodes {
      id title status vendor productType
      variants(first: 100) {
        nodes { id sku barcode inventoryQuantity price inventoryItem { id } }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

/** One Admin API call. Throws on a non-2xx or a GraphQL `errors` block. */
async function shopifyGql(shop, token, query, variables = {}) {
  const res = await fetchImpl(adminUrl(shop), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Shopify answered ${res.status}`);
  const body = await res.json();
  if (body.errors?.length) throw new Error(`Shopify: ${body.errors[0].message}`);
  return body.data;
}

/** Test the credentials with the smallest possible call. */
export async function probeShopify(shop, token) {
  const data = await shopifyGql(shop, token, 'query { shop { name myshopifyDomain } }');
  return data?.shop ?? null;
}

// ---- the integration row ----

export function integrationFor(storeId) {
  return db.prepare("SELECT * FROM integrations WHERE store_id = ? AND provider = 'shopify'").get(storeId) ?? null;
}

/** The connected store for a shop domain ("acme.myshopify.com"). */
export function storeIdForShop(shop) {
  const rows = db.prepare("SELECT store_id, config FROM integrations WHERE provider = 'shopify'").all();
  for (const r of rows) {
    try {
      if (JSON.parse(r.config).shop === String(shop).toLowerCase()) return r.store_id;
    } catch { /* a damaged config row is skipped */ }
  }
  return null;
}

/** The decrypted credentials, or null when there is no connection. */
export async function credentialsFor(storeId) {
  const row = integrationFor(storeId);
  if (!row) return null;
  try {
    return JSON.parse(await box.open(row.credentials));
  } catch (err) {
    throw new Error(`Could not open the stored Shopify credentials: ${err.message}`);
  }
}

export async function saveIntegration(storeId, { shop, token, secret = '' }) {
  const sealed = await box.seal(JSON.stringify({ token, secret }));
  const id = newId();
  db.prepare(
    `INSERT INTO integrations (id, store_id, provider, credentials, config) VALUES (?, ?, 'shopify', ?, ?)
     ON CONFLICT(store_id, provider) DO UPDATE SET credentials = excluded.credentials, config = excluded.config, last_error = ''`
  ).run(id, storeId, sealed, JSON.stringify({ shop }));
}

export async function removeIntegration(storeId) {
  db.prepare("DELETE FROM integrations WHERE store_id = ? AND provider = 'shopify'").run(storeId);
}

/** Every store with a Shopify connection — what the hourly cron syncs. */
export function connectedStoreIds() {
  return db.prepare("SELECT store_id FROM integrations WHERE provider = 'shopify'").all().map((r) => r.store_id);
}

function markSync(storeId, { error = '' } = {}) {
  db.prepare('UPDATE integrations SET last_sync_at = datetime(\'now\'), last_error = ? WHERE store_id = ? AND provider = ?')
    .run(error.slice(0, 500), storeId, 'shopify');
}

// ---- the sync ----

/**
 * Pull every product variant into the store's catalogue. Each variant becomes
 * (or updates) a product keyed on its SKU; `inventoryQuantity` sets stock.
 * Returns a summary. Idempotent — a second run changes nothing.
 */
export async function syncStore(storeId) {
  const creds = await credentialsFor(storeId);
  const shop = JSON.parse(integrationFor(storeId)?.config ?? '{}').shop;
  if (!creds?.token || !shop) throw new Error('Shopify is not connected');
  const summary = { created: 0, updated: 0, stock: 0, variants: 0 };
  const itemToProduct = {};
  let after = null;
  for (let page = 0; page < 40; page++) {
    const data = await shopifyGql(shop, creds.token, PRODUCTS_QUERY, { first: 250, after, query: 'status:active' });
    const products = data?.products?.nodes ?? [];
    for (const p of products) {
      for (const v of p.variants?.nodes ?? []) {
        summary.variants += 1;
        const sku = String(v.sku ?? '').trim();
        const barcode = String(v.barcode ?? '').trim();
        // a variant with neither is not matchable after this sync — skip it
        if (!sku && !barcode) continue;
        const result = upsertProduct(storeId, {
          name: p.title + (p.variants.nodes.length > 1 && v.title !== 'Default Title' ? ` — ${v.title}` : ''),
          brand: p.vendor ?? '',
          sku,
          barcode,
          price: v.price != null ? Number(v.price) : null,
        }, { source: 'shopify' });
        if (!result) continue;
        summary[result.created ? 'created' : 'updated'] += 1;
        // remember the Shopify variant behind this product — webhooks key on it
        db.prepare('UPDATE products SET external_id = ? WHERE id = ?').run(String(v.id), result.product.id);
        if (v.inventoryItem?.id) {
          itemToProduct[String(v.inventoryItem.id)] = result.product.id;
          itemToProduct[String(v.inventoryItem.id).split('/').pop()] = result.product.id;
        }
        // stock from Shopify's available quantity (across every location)
        if (v.inventoryQuantity != null) {
          setStock(storeId, result.product.id, Number(v.inventoryQuantity), { reason: 'shopify sync', source: 'shopify' });
          summary.stock += 1;
        }
      }
    }
    if (!data?.products?.pageInfo?.hasNextPage) break;
    after = data.products.pageInfo.endCursor;
  }
  db.prepare("UPDATE integrations SET config = ? WHERE store_id = ? AND provider = 'shopify'")
    .run(JSON.stringify({ shop, itemToProduct, syncedAt: new Date().toISOString() }), storeId);
  markSync(storeId);
  return summary;
}

// ---- webhooks ----

/**
 * Shopify signs each webhook delivery: HMAC-SHA256 over the RAW request body
 * (not a re-serialised parse of it), base64-encoded, sent in
 * X-Shopify-Hmac-Sha256. The comparison is timing-safe. The caller must pass
 * the body exactly as received.
 */
export function webhookHmacValid(rawBody, header, secret) {
  if (!secret || typeof header !== 'string' || !header) return false;
  const raw = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : Buffer.from(rawBody);
  const expected = createHmac('sha256', secret).update(raw).digest('base64');
  // compare the base64 STRINGS, not the decoded bytes: Buffer.from(base64)
  // forgives a trailing character, so a signature with junk appended would
  // decode to the same bytes and pass. The digest's own base64 is canonical,
  // so only an exact, canonical encoding of it can match.
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(header), 'utf8');
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

/** Process one verified delivery. Idempotent: a repeated X-Shopify-Webhook-Id
 *  is ignored (Shopify retries). Returns what was done. */
export function handleWebhook(storeId, { topic, body, eventId }) {
  if (eventId) {
    // UNIQUE id — a second delivery of the same event changes nothing
    const r = db.prepare('INSERT OR IGNORE INTO webhook_events (id) VALUES (?)').run(String(eventId).slice(0, 200));
    if (r.changes === 0) return { duplicate: true };
  }
  if (topic === 'orders/create') {
    let adjusted = 0;
    for (const line of body?.line_items ?? []) {
      const q = Number(line?.quantity);
      if (!(q > 0)) continue;
      const productId = productBySkuOrBarcode(storeId, line?.sku, line?.barcode) ?? productByExternalId(storeId, line?.variant_id);
      if (!productId) continue; // not in the catalogue — nothing to decrement
      adjustStock(storeId, productId, -q, { reason: `Shopify order ${body?.name ?? ''}`, source: 'shopify' });
      adjusted += 1;
    }
    return { adjusted };
  }
  if (topic === 'inventory_levels/update') {
    // the available quantity across the location — set, not adjust
    const productId = productByExternalItemId(storeId, body?.inventory_item_id);
    if (!productId) return { skipped: 'unknown item' };
    if (body?.available == null) return { skipped: 'no quantity' };
    setStock(storeId, productId, Number(body.available), { reason: 'Shopify inventory', source: 'shopify' });
    return { set: Number(body.available) };
  }
  return { ignored: topic };
}

function productBySkuOrBarcode(storeId, sku, barcode) {
  if (sku) {
    const r = db.prepare('SELECT id FROM products WHERE store_id = ? AND sku = ?').get(storeId, String(sku).trim());
    if (r) return r.id;
  }
  if (barcode) {
    const r = db.prepare('SELECT id FROM products WHERE store_id = ? AND barcode = ?').get(storeId, String(barcode).trim());
    if (r) return r.id;
  }
  return null;
}
/** Shopify ids arrive as GIDs ("gid://shopify/ProductVariant/123") or bare
 *  numbers depending on the endpoint — match either. */
function productByExternalId(storeId, id) {
  if (id == null || id === '') return null;
  // orders arrive with a bare variant number; the sync stored the full gid —
  // match on the gid's tail either way round
  const given = String(id);
  const bare = given.split('/').pop();
  const rows = db.prepare("SELECT id, external_id FROM products WHERE store_id = ? AND external_id != ''").all(storeId);
  const hit = rows.find((r) => r.external_id === given || r.external_id.split('/').pop() === bare);
  return hit?.id ?? null;
}
/** The sync stores a VARIANT gid in external_id; inventory webhooks carry the
 *  inventory ITEM's gid. Remember the pair so the lookup can bridge them. */
/** The inventory webhook carries an inventory ITEM id, not a variant id.
 *  The sync records item → product in the integration's config as it goes
 *  (both the full gid and the bare number), so this is a plain lookup. */
function productByExternalItemId(storeId, itemId) {
  if (itemId == null || itemId === '') return null;
  const map = itemMapFor(storeId);
  return map[String(itemId)] ?? map[String(itemId).split('/').pop()] ?? null;
}
function itemMapFor(storeId) {
  try {
    return JSON.parse(integrationFor(storeId)?.config ?? '{}').itemToProduct ?? {};
  } catch {
    return {};
  }
}
