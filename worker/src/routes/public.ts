/** Public shopper routes. */
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { AppEnv, Env } from '../config';
import { all, count, first, run, type D1Row } from '../db';
import { json, badRequest, rateLimit, fail, notFound } from '../http';
import { recordSearch } from '../analytics';
import { fileReport } from '../reports';
import { geocode } from '../geocode';
import { cachedJson } from '../cache';
import { ftsExpression } from '../search';
import { locationJson } from './catalog';

const app = new Hono<AppEnv>();

/**
 * A store's generated catalogue once one is loaded — a record in app_settings
 * under CATALOG_KEY: how many SKUs the store carries and the first SKU of the
 * generated part.
 */
interface CatalogMarker {
  products: number;
  fromSku: string;
  locations: number;
  version: number;
}
const CATALOG_KEY = (slug: string) => `seed:catalog:${slug}`;

async function catalogMarker(env: Env, slug: string): Promise<CatalogMarker | null> {
  const row = await first(env, 'SELECT value FROM app_settings WHERE key = ?', CATALOG_KEY(slug));
  if (!row) return null;
  try {
    const marker = JSON.parse(String(row.value));
    return typeof marker?.products === 'number' && typeof marker?.fromSku === 'string' ? marker : null;
  } catch {
    return null;
  }
}

/**
 * Public store directory. By name (`?q=`), or by location (`?lat=&lng=&radius=`):
 * verified stores within the radius, nearest first, each with its distance
 * (haversine in SQL — the same formula as the Node route). Location search
 * lists only stores that opted in and proved ownership (directory = 1).
 */
const R_KM = 6371;
const DIST_KM = `(2 * ${R_KM} * asin(min(1.0, sqrt(
   pow(sin(radians(s.lat - ?) / 2), 2)
   + cos(radians(?)) * cos(radians(s.lat)) * pow(sin(radians(s.lng - ?) / 2), 2)))))`;

app.get('/stores', async (c) => {
  const env = c.env;
  const q = String(c.req.query('q') || '').trim().slice(0, 100);
  const lat = Number(c.req.query('lat'));
  const lng = Number(c.req.query('lng'));
  const byLocation = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  const radius = Math.min(500, Math.max(1, Number(c.req.query('radius')) || 50));
  const cols = `s.id, s.name, s.slug, s.address, s.description, s.logo_url, s.lat, s.lng, s.kind, s.verified_at,
     (SELECT COUNT(*) FROM floors f WHERE f.store_id = s.id) AS floor_count,
     COALESCE((SELECT json_extract(value, '$.products') FROM app_settings WHERE key = 'seed:catalog:' || s.slug),
              (SELECT COUNT(*) FROM products p WHERE p.store_id = s.id)) AS product_count`;
  let rows;
  if (byLocation) {
    rows = await all(
      env,
      `SELECT ${cols}, ${DIST_KM} AS distance_km FROM stores s
       WHERE s.is_public = 1 AND s.directory = 1 AND s.lat IS NOT NULL AND s.lng IS NOT NULL
       ORDER BY distance_km LIMIT 100`,
      lat, lat, lng // the formula reads: centre lat, centre lat, centre lng
    );
    rows = rows.filter((r) => Number(r.distance_km) <= radius);
  } else if (q) {
    const like = `%${q}%`;
    rows = await all(
      env,
      `SELECT ${cols} FROM stores s
       WHERE s.is_public = 1 AND (s.name LIKE ? OR s.address LIKE ? OR s.description LIKE ?)
       ORDER BY s.name COLLATE NOCASE LIMIT 30`,
      like, like, like
    );
  } else {
    rows = await all(env, `SELECT ${cols} FROM stores s WHERE s.is_public = 1 ORDER BY s.name COLLATE NOCASE LIMIT 30`);
  }
  return json(c, 200, { stores: rows });
});

/**
 * How many items the map payload carries when a store has no catalogue. The
 * largest store has 1,100, so every one of them still ships whole and nothing
 * changes for it; a bigger store sends its first 2,000 and `products_page`
 * says so — the rest comes a page at a time (the route after the map's).
 */
export const INLINE_PRODUCT_CAP = 2000;
/** An item page's size at most — and its size unless asked otherwise. */
const PAGE_MAX = 200;
/** An item page's edge TTL: a minute, against the map's five (src/cache.ts). */
const PAGE_TTL_SECONDS = 60;

/** The items' order: by name, ties on name by id — a total order, so a page can continue it exactly. */
export const PRODUCT_ORDER = 'p.name COLLATE NOCASE, p.id';

const PRODUCT_SELECT = `SELECT p.id, p.name, p.brand, p.sku, p.description, p.price, p.image_url, p.image_crop_url,
            c.name AS category_name, c.color AS category_color
     FROM products p LEFT JOIN categories c ON c.id = p.category_id`;
const LOCATION_SELECT = `SELECT l.id, l.product_id, l.floor_id, l.x, l.y, l.meta
     FROM product_locations l JOIN products p ON p.id = l.product_id`;

/** What the payload says of a store too big for it: how many items the store has, and where to ask for more. */
interface ProductsPage {
  total: number;
  page_size: number;
  next: string | null;
}

/**
 * Where a page ended, under the store's version — opaque to the client
 * (base64url of `{ v, name, id }`). The version is the store's `updated_at`:
 * an edit bumps it as it purges the map (touchStore), so a cursor is only
 * good for the store as the map showed it.
 */
interface Cursor {
  v: string;
  name: string;
  id: string;
}

const toBase64Url = (bytes: Uint8Array) => {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export const encodeCursor = (row: D1Row, v: string): string =>
  toBase64Url(new TextEncoder().encode(JSON.stringify({ v, name: row.name, id: row.id })));

/** The cursor a request sent, or null when it is not one. */
export function decodeCursor(raw: string): Cursor | null {
  try {
    const binary = atob(raw.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    const { v, name, id } = JSON.parse(new TextDecoder().decode(bytes)) as Partial<Cursor>;
    return typeof v === 'string' && typeof name === 'string' && typeof id === 'string' ? { v, name, id } : null;
  } catch {
    return null;
  }
}

/**
 * The pins of the given items, in the items' order — the payload and each
 * page carry their own items' pins only. json_each names the items: too many
 * to bind one by one (D1 takes 100 values a statement).
 */
async function pinsOf(env: Env, storeId: unknown, productIds: string[]): Promise<D1Row[]> {
  if (!productIds.length) return [];
  return all(
    env,
    `SELECT l.id, l.product_id, l.floor_id, l.x, l.y, l.meta
     FROM json_each(?) j CROSS JOIN products p ON p.id = j.value CROSS JOIN product_locations l ON l.product_id = p.id
     WHERE p.store_id = ? ORDER BY ${PRODUCT_ORDER}, l.rowid`,
    JSON.stringify(productIds),
    storeId
  );
}

/** Full public map payload for the shopper viewer. */
async function publicStorePayload(env: Env, slug: string) {
  const store = await first(env, 'SELECT * FROM stores WHERE slug = ? AND is_public = 1', slug);
  if (!store) return null;
  const { owner_id: _owner_id, is_public: _is_public, ...pub } = store;
  const floors = await all(
    env,
    'SELECT id, name, level, width_m, height_m, background_url FROM floors WHERE store_id = ? ORDER BY level ASC',
    store.id
  );
  const floorIds = floors.map((f) => f.id as string);
  const elements = floorIds.length
    ? await all(
        env,
        `SELECT id, floor_id, type, shape, geometry, label, color, meta, z_index
         FROM map_elements WHERE floor_id IN (${floorIds.map(() => '?').join(',')})
         ORDER BY z_index ASC, rowid ASC`,
        ...floorIds
      )
    : [];
  const categories = await all(env, 'SELECT id, name, color, icon FROM categories WHERE store_id = ? ORDER BY name', store.id);
  // A loaded catalogue is far too big to ship inline (120,000 SKUs is tens of
  // MB): the payload then carries the demo's own items only and says so in
  // `catalog`, and the viewer asks for shelf windows and searches through the
  // routes below instead.
  const catalog = await catalogMarker(env, slug);
  const own = catalog ? ' AND p.sku < ?' : '';
  const ownFrom = catalog ? [catalog.fromSku] : [];
  let products: D1Row[];
  let products_page: ProductsPage | undefined;
  if (catalog) {
    products = await all(env, `${PRODUCT_SELECT} WHERE p.store_id = ?${own} ORDER BY p.name COLLATE NOCASE`, store.id, ...ownFrom);
  } else {
    // One more than the cap says whether a page follows.
    const rows = await all(env, `${PRODUCT_SELECT} WHERE p.store_id = ? ORDER BY ${PRODUCT_ORDER} LIMIT ?`, store.id, INLINE_PRODUCT_CAP + 1);
    products = rows.slice(0, INLINE_PRODUCT_CAP);
    if (rows.length > INLINE_PRODUCT_CAP) {
      const total = await count(env, 'SELECT COUNT(*) FROM products WHERE store_id = ?', store.id);
      products_page = { total, page_size: INLINE_PRODUCT_CAP, next: encodeCursor(products.at(-1)!, String(store.updated_at)) };
    } else if (products.some((p, i) => i > 0 && String(p.name).toLowerCase() === String(products[i - 1]!.name).toLowerCase())) {
      // Items of one name are ordered by id where a page follows — but a store
      // that fits has no page to continue, and keeps the order it always had:
      // by name, ties in the order they were added. That order was the sort's
      // own; the catalogue index (migration 028) would answer it by id, so it
      // is said here.
      products = await all(env, `${PRODUCT_SELECT} WHERE p.store_id = ? ORDER BY p.name COLLATE NOCASE, p.rowid`, store.id);
    }
  }
  // …and the pins in the order they always came in: each item's in the order
  // the items were added — the catalogue index would list them by item name.
  const locations = products_page
    ? await pinsOf(env, store.id, products.map((p) => String(p.id)))
    : await all(env, `${LOCATION_SELECT} WHERE p.store_id = ?${own} ORDER BY p.rowid, l.rowid`, store.id, ...ownFrom);
  return {
    store: pub,
    floors,
    elements,
    categories,
    products,
    locations: locations.map(locationJson),
    catalog,
    ...(products_page && { products_page }),
  };
}

app.get('/stores/:slug', async (c) => {
  const env = c.env;
  const slug = String(c.req.param('slug')).slice(0, 120);
  // Edge-cached (5 min, purged on edit — see src/cache.ts): repeat shopper
  // loads never touch D1. The view counter below therefore counts origin
  // hits only, which keeps it a stable relative signal.
  return cachedJson(c, `/api/public/stores/${slug}`, async () => {
    const payload = await publicStorePayload(env, slug);
    if (!payload) return notFound(c, 'Store not found');
    await run(env, 'UPDATE stores SET views = views + 1 WHERE id = ?', payload.store.id);
    return json(c, 200, payload);
  });
});

/**
 * The items after the map payload's, a page at a time — a store too big for
 * the map (INLINE_PRODUCT_CAP) continues here in the payload's own order.
 *
 * A cursor is only good for the store as it was when it was made. The pages
 * are cached at the edge and a Worker cannot purge them: the cache deletes by
 * exact address, and there is one per cursor. The map is purged on every edit,
 * so it always carries a fresh cursor. A cursor from before an edit is
 * therefore answered 409 from the origin, as a status nothing caches — and the
 * viewer starts again from the map.
 */
app.get('/stores/:slug/products', async (c) => {
  const env = c.env;
  const slug = String(c.req.param('slug')).slice(0, 120);
  const raw = String(c.req.query('cursor') || '').slice(0, 1000);
  // read before the cache is asked: a cursor that is not one is refused outright
  const cursor = decodeCursor(raw);
  if (!cursor) return badRequest(c, 'Bad cursor');
  const limit = Math.min(PAGE_MAX, Math.max(1, Math.round(Number(c.req.query('limit') ?? PAGE_MAX)) || PAGE_MAX));
  // cached apart from the map — the address is the page's own, cursor and all
  return cachedJson(c, `/api/public/stores/${slug}/products?cursor=${encodeURIComponent(raw)}&limit=${limit}`, async () => {
    const store = await first(env, 'SELECT id, updated_at FROM stores WHERE slug = ? AND is_public = 1', slug);
    if (!store) return notFound(c, 'Store not found');
    if (String(store.updated_at) !== cursor.v) {
      c.header('Cache-Control', 'no-store');
      return fail(c, 409, 'This store just changed — reload its map', { stale: true });
    }
    // a catalogue store's pages keep to its own items, as its map does
    const catalog = await catalogMarker(env, slug);
    // The cursor's place, as a range the catalogue index (migration 028) seeks
    // to: the same rows as `(name, id) > (?, ?)`, which was read as a walk
    // from the store's first item. One more than `limit` says whether a page follows.
    const rows = await all(
      env,
      `${PRODUCT_SELECT} WHERE p.store_id = ?${catalog ? ' AND p.sku < ?' : ''} AND p.name COLLATE NOCASE >= ? AND (p.name COLLATE NOCASE > ? OR p.id > ?)
       ORDER BY ${PRODUCT_ORDER} LIMIT ?`,
      store.id,
      ...(catalog ? [catalog.fromSku] : []),
      cursor.name,
      cursor.name,
      cursor.id,
      limit + 1
    );
    const products = rows.slice(0, limit);
    const locations = await pinsOf(env, store.id, products.map((p) => String(p.id)));
    return json(c, 200, {
      products,
      locations: locations.map(locationJson),
      next: rows.length > limit ? encodeCursor(products.at(-1)!, cursor.v) : null,
    });
  }, PAGE_TTL_SECONDS);
});

const SEARCH_FIELDS = ['p.name', 'p.brand', 'p.sku', 'p.barcode'];
// Each hit comes with where it faces — the location's meta (shelf, level and
// place along the shelf for a generated item) and its shelf's title — so the
// viewer can open the planogram right at the item.
const SEARCH_SELECT = `SELECT p.id, p.name, p.brand, p.sku, p.price, p.image_url,
        c.name AS category_name, c.color AS category_color,
        l.floor_id, l.x, l.y, l.meta AS location_meta, e.label AS shelf_label,
        f.name AS floor_name
 FROM products p
 LEFT JOIN categories c ON c.id = p.category_id
 LEFT JOIN product_locations l ON l.product_id = p.id
 LEFT JOIN map_elements e ON e.id = json_extract(l.meta, '$.shelfId')
 LEFT JOIN floors f ON f.id = l.floor_id`;

// A shopper on a loaded catalogue searches on every keystroke (the viewer
// asks the server each time): 120 a minute from one address, like the beacon.
const searchLimiter = rateLimit({ binding: 'RL_SEARCH', windowMs: 60_000, max: 120 });
app.get('/stores/:slug/search', searchLimiter, async (c) => {
  const env = c.env;
  const slug = String(c.req.param('slug')).slice(0, 120);
  const q = String(c.req.query('q') || '').trim().slice(0, 100);
  const store = await first(env, 'SELECT id FROM stores WHERE slug = ? AND is_public = 1', slug);
  if (!store) return notFound(c, 'Store not found');
  if (!q) return json(c, 200, { results: [] });

  // FTS5 path: inverted-index prefix match — a keystroke is an index lookup,
  // not a catalog scan (see search.ts).
  const match = ftsExpression(q);
  // Alphabetical order is the usual one; a loaded catalogue orders by
  // relevance instead, since sorting every match of a 120,000-SKU store by
  // name means reading them all.
  const order = (await catalogMarker(env, slug)) ? 'rank' : 'p.name COLLATE NOCASE';
  let results;
  if (match) {
    results = await all(
      env,
      `${SEARCH_SELECT}
       JOIN products_fts fts ON fts.rowid = p.rowid
       WHERE products_fts MATCH ? AND p.store_id = ?
       GROUP BY p.id
       ORDER BY ${order} LIMIT 40`,
      match, store.id
    );
  } else {
    const like = `%${q}%`;
    const where = SEARCH_FIELDS.map((f) => `${f} LIKE ?`).join(' OR ');
    results = await all(
      env,
      `${SEARCH_SELECT}
       WHERE p.store_id = ? AND (${where} OR c.name LIKE ?)
       GROUP BY p.id
       ORDER BY ${order} LIMIT 40`,
      store.id, like, like, like, like, `%${q}%`
    );
  }
  // The record is analytics, not the answer: a search whose row cannot be
  // written is still a search.
  await recordSearch(env, String(store.id), { q, hits: results.length }).catch(() => {});
  return json(c, 200, { results });
});

// ---- search analytics beacon ----
// Most stores search entirely in the browser, so the server never sees those
// queries; the viewer reports each settled search and result click here.
const beaconLimiter = rateLimit({ binding: 'RL_SEARCH', windowMs: 60_000, max: 120 });
app.post('/stores/:slug/search/events', beaconLimiter, async (c) => {
  const env = c.env;
  const slug = String(c.req.param('slug')).slice(0, 120);
  const store = await publicStore(c, slug);
  const b = await c.req.json().catch(() => null);
  if (!b || typeof b !== 'object') return badRequest(c, 'JSON body required');
  const clicked = typeof b.clicked === 'string' ? b.clicked.slice(0, 80) : null;
  const id = await recordSearch(env, store.id, { q: b.q, hits: b.hits, clicked });
  // 204 (no body) for sendBeacon; an empty query is a no-op 200
  return id ? c.body(null, 204) : json(c, 200, { ok: false });
});

/** The public store a request is about. No such store, or one that is not
 *  published: the same 404 — a visitor learns nothing about drafts. */
async function publicStore(c: Context<AppEnv>, slug: string): Promise<{ id: string }> {
  const store = await first(c.env, 'SELECT id FROM stores WHERE slug = ? AND is_public = 1', slug);
  if (!store) throw new HTTPException(404, { message: 'Store not found' });
  return { id: String(store.id) };
}

/** A facing with its product, as the planogram window and product routes return them. */
const FACING_SELECT = `SELECT l.id AS location_id, l.product_id, l.floor_id, l.x, l.y, l.meta,
        p.name, p.brand, p.sku, p.price, p.image_url, p.image_crop_url, p.description,
        c.name AS category_name, c.color AS category_color
 FROM product_locations l
 JOIN products p ON p.id = l.product_id
 LEFT JOIN categories c ON c.id = p.category_id`;

const facingJson = (row: Record<string, unknown>) => ({
  location: locationJson({
    id: row.location_id, product_id: row.product_id, floor_id: row.floor_id, x: row.x, y: row.y, meta: row.meta,
  }),
  // the item, shaped as the store payload's items are
  product: {
    id: String(row.product_id),
    name: row.name, brand: row.brand, sku: row.sku, price: row.price,
    image_url: row.image_url, image_crop_url: row.image_crop_url, description: row.description,
    category_name: row.category_name, category_color: row.category_color,
  },
});

/**
 * The planogram window of one shelf: the stretch of shelf around a place
 * (`u`, 0..1 from the left end), a few facings either side on each level —
 * not the whole shelf, which may hold thousands. `levels` says how many
 * facings each level carries, so the caller can lay the window out to scale.
 */
app.get('/stores/:slug/shelves/:shelfId/window', async (c) => {
  const env = c.env;
  const slug = String(c.req.param('slug')).slice(0, 120);
  const shelfId = String(c.req.param('shelfId')).slice(0, 80);
  const u = Math.min(1, Math.max(0, Number(c.req.query('u') ?? 0.5)) || 0);
  const each = Math.min(30, Math.max(1, Math.round(Number(c.req.query('each') ?? 8)) || 8));
  const store = await publicStore(c, slug);
  // the shelf must be this store's own
  const shelf = await first(
    env,
    `SELECT e.id FROM map_elements e JOIN floors f ON f.id = e.floor_id
     WHERE e.id = ? AND f.store_id = ? AND e.type = 'shelf'`,
    shelfId, store.id
  );
  if (!shelf) return notFound(c, 'Shelf not found');

  const WHERE = `json_extract(l.meta, '$.shelfId') = ? AND json_extract(l.meta, '$.u') IS NOT NULL`;
  const levelRows = await all(
    env,
    `SELECT json_extract(l.meta, '$.shelf_level') AS level, COUNT(*) AS n FROM product_locations l WHERE ${WHERE} GROUP BY 1`,
    shelfId
  );
  const levels = levelRows.map((r) => ({ level: Number(r.level), count: Number(r.n) }));
  // the stretch of shelf that holds `each` facings a side on its fullest level
  const fullest = Math.max(1, ...levels.map((l) => l.count));
  const span = (each + 0.5) / fullest;
  const from = Math.max(0, u - span);
  const to = Math.min(1, u + span);
  const rows = levels.length
    ? await all(
        env,
        `${FACING_SELECT}
         WHERE ${WHERE} AND json_extract(l.meta, '$.u') >= ? AND json_extract(l.meta, '$.u') <= ?
         ORDER BY json_extract(l.meta, '$.shelf_level'), json_extract(l.meta, '$.u')`,
        shelfId, from, to
      )
    : [];
  return json(c, 200, { shelfId, u, from, to, levels, slots: rows.map(facingJson) });
});

/** A product with everywhere it faces — for an item the payload did not carry. */
/** A code as a phone reads it off a pack, and the same code as it is written
 *  the other way round: a UPC-A is an EAN-13 with a zero in front, and a
 *  catalogue may hold either. */
export function barcodeTwins(code: string): string[] {
  const twins = [code];
  if (/^\d{12}$/.test(code)) twins.push(`0${code}`);
  if (/^0\d{12}$/.test(code)) twins.push(code.slice(1));
  return [...new Set(twins)];
}

/** GET /stores/:slug/lookup?code=… — the item behind a barcode (or a SKU):
 *  what a shopper's phone reads off the pack in their hand. Answers as
 *  /products/:id does — the product with everywhere it faces, none if it is
 *  not on the map yet. */
app.get('/stores/:slug/lookup', async (c) => {
  const env = c.env;
  const slug = String(c.req.param('slug')).slice(0, 120);
  const code = String(c.req.query('code') || '').trim().slice(0, 60);
  if (!code) return badRequest(c, 'code is required');
  const store = await publicStore(c, slug);
  const twins = barcodeTwins(code);
  const product = await first(
    env,
    `SELECT p.id FROM products p WHERE p.store_id = ? AND p.barcode IN (SELECT value FROM json_each(?))
     ORDER BY CASE WHEN p.barcode = ? THEN 0 ELSE 1 END, p.rowid LIMIT 1`,
    store.id, JSON.stringify(twins), code,
  );
  // a SKU reads the same way, for the staff who know theirs
  const row = product ?? (await first(env, 'SELECT p.id FROM products p WHERE p.store_id = ? AND p.sku = ? ORDER BY p.rowid LIMIT 1', store.id, code));
  if (!row) return notFound(c, 'Product not found');
  const rows = await all(env, `${FACING_SELECT} WHERE p.store_id = ? AND p.id = ? ORDER BY l.rowid`, store.id, row.id);
  if (!rows.length) {
    // not on the map: the item is still answered, with nowhere to stand
    const alone = await first(env, `SELECT p.*, c.name AS category_name, c.color AS category_color FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ?`, row.id);
    if (!alone) return notFound(c, 'Product not found');
    return json(c, 200, { product: alone, facings: [] });
  }
  return json(c, 200, { product: facingJson(rows[0]!).product, facings: rows.map(facingJson) });
});

app.get('/stores/:slug/products/:id', async (c) => {
  const env = c.env;
  const slug = String(c.req.param('slug')).slice(0, 120);
  const id = String(c.req.param('id')).slice(0, 80);
  const store = await publicStore(c, slug);
  const rows = await all(env, `${FACING_SELECT} WHERE p.store_id = ? AND p.id = ? ORDER BY l.rowid`, store.id, id);
  if (!rows.length) return notFound(c, 'Product not found');
  return json(c, 200, { product: facingJson(rows[0]!).product, facings: rows.map(facingJson) });
});

export default app;

// ---- misplaced-item report (shopper side) ----
// A signed-in shopper says an item is not where the map says. attachUser
// (mounted for all /api) has resolved the session; the abuse layers live in
// fileReport (daily cap, one open report per item).
const reportLimiter = rateLimit({ binding: 'RL_STRICT', windowMs: 60_000, max: 20 });
app.post('/stores/:slug/reports', reportLimiter, async (c) => {
  const env = c.env;
  const user = c.get('user');
  if (!user) return fail(c, 401, 'Authentication required');
  const store = await publicStore(c, String(c.req.param('slug')).slice(0, 120));
  const body = await c.req.json().catch(() => null);
  if (!body?.productId) return badRequest(c, 'productId is required');
  const r = await fileReport(env, { id: String(store.id) }, { id: String(user.id) }, {
    productId: body.productId,
    note: body.note,
  });
  if (r.error) return json(c, (r.status ?? 400) as 400, { error: r.error });
  return json(c, r.report?.repeated ? 200 : 201, { report: r.report });
});

// ---- the directory's place lookup (the browser never calls the geocoder itself) ----
const geocodeLimiter = rateLimit({ binding: 'RL_IMAGE', windowMs: 60_000, max: 30 });
app.get('/geocode', geocodeLimiter, async (c) => {
  const q = String(c.req.query('q') || '').trim().slice(0, 120);
  if (q.length < 2) return badRequest(c, 'Enter a place to search');
  const hit = await geocode(q);
  if (!hit) return notFound(c, 'Could not find that place');
  return json(c, 200, hit);
});
