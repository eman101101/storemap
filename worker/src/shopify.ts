/** Shopify integration on the Worker:
 *  the GraphQL catalogue sync and webhook handling, with credentials sealed
 *  at rest (sealed.ts). D1 has no transactions, so each write is its own
 *  statement; the sync is idempotent, so a run cut short mid-way is safe. */
import { makeConfig, type Env } from './config';
import { first, all, run, runMeta } from './db';
import { encodeBase64 } from 'hono/utils/encode';
import { newId, timingSafeEqual, utf8 } from './util';
import { upsertProduct, setStock, adjustStock } from './stock';
import { roomFor } from './membership';
import * as sealed from './sealed';

const API_VERSION = '2026-10';

export function adminUrl(shop: string): string {
  return `https://${shop}/admin/api/${API_VERSION}/graphql.json`;
}

/** A shop domain as typed by the owner → "shop.myshopify.com", or null. */
export function normalizeShop(raw: unknown): string | null {
  let s = String(raw || '').trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(s)) return null;
  return s;
}

let fetchImpl: typeof fetch = fetch;
export function setShopifyFetch(fn: typeof fetch): void {
  fetchImpl = fn;
}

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

async function shopifyGql(shop: string, token: string, query: string, variables: Record<string, unknown> = {}): Promise<any> {
  const res = await fetchImpl(adminUrl(shop), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Shopify answered ${res.status}`);
  const body = (await res.json()) as { data?: any; errors?: { message: string }[] };
  if (body.errors?.length) throw new Error(`Shopify: ${body.errors[0].message}`);
  return body.data;
}

export async function probeShopify(shop: string, token: string): Promise<{ name?: string } | null> {
  const data = await shopifyGql(shop, token, 'query { shop { name myshopifyDomain } }');
  return data?.shop ?? null;
}

// ---- the integration row ----

export async function integrationFor(env: Env, storeId: string): Promise<Record<string, any> | null> {
  return (await first(env, "SELECT * FROM integrations WHERE store_id = ? AND provider = 'shopify'", storeId)) as Record<string, any> | null;
}

export async function storeIdForShop(env: Env, shop: string): Promise<string | null> {
  const rows = (await all(env, "SELECT store_id, config FROM integrations WHERE provider = 'shopify'")) as { store_id: string; config: string }[];
  for (const r of rows) {
    try {
      if (JSON.parse(r.config).shop === String(shop).toLowerCase()) return r.store_id;
    } catch { /* a damaged config row is skipped */ }
  }
  return null;
}

export async function credentialsFor(env: Env, storeId: string): Promise<{ token: string; secret: string } | null> {
  const row = await integrationFor(env, storeId);
  if (!row) return null;
  try {
    return JSON.parse(await sealed.open(env, String(row.credentials)));
  } catch (err) {
    throw new Error(`Could not open the stored Shopify credentials: ${(err as Error).message}`, { cause: err });
  }
}

export async function saveIntegration(env: Env, storeId: string, { shop, token, secret = '' }: { shop: string; token: string; secret?: string }): Promise<void> {
  const box = await sealed.seal(env, JSON.stringify({ token, secret }));
  await run(
    env,
    `INSERT INTO integrations (id, store_id, provider, credentials, config) VALUES (?, ?, 'shopify', ?, ?)
     ON CONFLICT(store_id, provider) DO UPDATE SET credentials = excluded.credentials, config = excluded.config, last_error = ''`,
    newId(), storeId, box, JSON.stringify({ shop })
  );
}

export async function removeIntegration(env: Env, storeId: string): Promise<void> {
  await run(env, "DELETE FROM integrations WHERE store_id = ? AND provider = 'shopify'", storeId);
}

async function markSync(env: Env, storeId: string, error = ''): Promise<void> {
  await run(env, "UPDATE integrations SET last_sync_at = datetime('now'), last_error = ? WHERE store_id = ? AND provider = 'shopify'", error.slice(0, 500), storeId);
}

/** Every store with a Shopify connection — what the hourly cron syncs. */
export async function connectedStoreIds(env: Env): Promise<string[]> {
  const rows = (await all(env, "SELECT store_id FROM integrations WHERE provider = 'shopify'")) as { store_id: string }[];
  return rows.map((r) => r.store_id);
}

// ---- the sync ----

export interface SyncSummary { created: number; updated: number; stock: number; variants: number }

export async function syncStore(env: Env, storeId: string): Promise<SyncSummary> {
  const creds = await credentialsFor(env, storeId);
  const cfg = JSON.parse((await integrationFor(env, storeId))?.config ?? '{}');
  const shop = cfg.shop as string | undefined;
  if (!creds?.token || !shop) throw new Error('Shopify is not connected');
  const summary: SyncSummary = { created: 0, updated: 0, stock: 0, variants: 0 };
  // how many new products the owner's plan still has room for: past it, the
  // sync updates what the store has and leaves the rest for when there is room
  const owner = await first(env, 'SELECT owner_id FROM stores WHERE id = ?', storeId);
  let room = await roomFor(env, makeConfig(env, ''), String(owner?.owner_id ?? ''), 'products');
  const itemToProduct: Record<string, string> = {};
  let after: string | null = null;
  for (let page = 0; page < 40; page++) {
    const data = await shopifyGql(shop, creds.token, PRODUCTS_QUERY, { first: 250, after, query: 'status:active' });
    for (const p of data?.products?.nodes ?? []) {
      const variants = p.variants?.nodes ?? [];
      for (const v of variants) {
        summary.variants += 1;
        const sku = String(v.sku ?? '').trim();
        const barcode = String(v.barcode ?? '').trim();
        if (!sku && !barcode) continue;
        const result = await upsertProduct(env, storeId, {
          name: p.title + (variants.length > 1 && v.title !== 'Default Title' ? ` — ${v.title}` : ''),
          brand: p.vendor ?? '', sku, barcode,
          price: v.price != null ? Number(v.price) : null,
        }, { source: 'shopify', canCreate: room === null || room > 0 });
        if (!result) continue;
        if (result.created && room !== null) room -= 1;
        const productId = String(result.product.id);
        summary[result.created ? 'created' : 'updated'] += 1;
        await run(env, 'UPDATE products SET external_id = ? WHERE id = ?', String(v.id), productId);
        const itemId: string | undefined = v.inventoryItem?.id;
        // "gid://shopify/InventoryItem/123" → keyed by the gid and by "123"
        if (itemId) {
          itemToProduct[itemId] = productId;
          itemToProduct[itemId.split('/').pop() ?? itemId] = productId;
        }
        if (v.inventoryQuantity != null) {
          await setStock(env, storeId, productId, Number(v.inventoryQuantity), { reason: 'shopify sync', source: 'shopify' });
          summary.stock += 1;
        }
      }
    }
    if (!data?.products?.pageInfo?.hasNextPage) break;
    after = data.products.pageInfo.endCursor;
  }
  await run(env, "UPDATE integrations SET config = ? WHERE store_id = ? AND provider = 'shopify'", JSON.stringify({ shop, itemToProduct, syncedAt: new Date().toISOString() }), storeId);
  await markSync(env, storeId);
  return summary;
}

// ---- webhooks ----

/** HMAC-SHA256 over the RAW body, base64, timing-safe. The expected digest's
 *  base64 is canonical, so only an exact encoding of it can match (decoded
 *  bytes would forgive a character appended to a valid signature). */
export async function webhookHmacValid(rawBody: ArrayBuffer | Uint8Array | string, header: unknown, secret: string): Promise<boolean> {
  if (!secret || typeof header !== 'string' || !header) return false;
  const bytes = typeof rawBody === 'string' ? utf8(rawBody) : rawBody instanceof Uint8Array ? rawBody : new Uint8Array(rawBody);
  const key = await crypto.subtle.importKey('raw', utf8(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes as BufferSource));
  const expected = encodeBase64(sig);
  const a = utf8(expected);
  const b = utf8(header);
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

export async function handleWebhook(env: Env, storeId: string, { topic, body, eventId }: { topic: string; body: any; eventId?: string }): Promise<Record<string, unknown>> {
  if (eventId) {
    // One statement decides it: two deliveries of the same event that overlap
    // cannot both get past a look-before-you-insert. Whichever writes the row
    // first processes the event; the other changes no row and is a duplicate.
    const inserted = await runMeta(env, 'INSERT INTO webhook_events (id) VALUES (?) ON CONFLICT(id) DO NOTHING', String(eventId).slice(0, 200));
    if (!inserted.changes) return { duplicate: true };
  }
  if (topic === 'orders/create') {
    let adjusted = 0;
    for (const line of body?.line_items ?? []) {
      const q = Number(line?.quantity);
      if (!(q > 0)) continue;
      const productId = (await productBySkuOrBarcode(env, storeId, line?.sku, line?.barcode)) ?? (await productByExternalId(env, storeId, line?.variant_id));
      if (!productId) continue;
      await adjustStock(env, storeId, productId, -q, { reason: `Shopify order ${body?.name ?? ''}`, source: 'shopify' });
      adjusted += 1;
    }
    return { adjusted };
  }
  if (topic === 'inventory_levels/update') {
    const map = JSON.parse((await integrationFor(env, storeId))?.config ?? '{}').itemToProduct ?? {};
    const id: string | undefined = body?.inventory_item_id == null ? undefined : String(body.inventory_item_id);
    const productId = id === undefined ? undefined : map[id] ?? map[id.split('/').pop() ?? id];
    if (!productId) return { skipped: 'unknown item' };
    if (body?.available == null) return { skipped: 'no quantity' };
    await setStock(env, storeId, productId, Number(body.available), { reason: 'Shopify inventory', source: 'shopify' });
    return { set: Number(body.available) };
  }
  return { ignored: topic };
}

async function productBySkuOrBarcode(env: Env, storeId: string, sku: unknown, barcode: unknown): Promise<string | null> {
  if (sku) {
    const r = (await first(env, 'SELECT id FROM products WHERE store_id = ? AND sku = ?', storeId, String(sku).trim())) as { id: string } | null;
    if (r) return r.id;
  }
  if (barcode) {
    const r = (await first(env, 'SELECT id FROM products WHERE store_id = ? AND barcode = ?', storeId, String(barcode).trim())) as { id: string } | null;
    if (r) return r.id;
  }
  return null;
}

/** Orders arrive with a bare variant number; the sync stored the full gid. */
async function productByExternalId(env: Env, storeId: string, id: unknown): Promise<string | null> {
  if (id == null || id === '') return null;
  const given = String(id);
  const bare = given.split('/').pop();
  const rows = (await all(env, "SELECT id, external_id FROM products WHERE store_id = ? AND external_id != ''", storeId)) as { id: string; external_id: string }[];
  const hit = rows.find((r) => r.external_id === given || (r.external_id.split('/').pop() ?? '') === bare);
  return hit?.id ?? null;
}
