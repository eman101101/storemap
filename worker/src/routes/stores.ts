/** Store routes: the store itself, its floors, export/import and duplicate. */
import { Hono, type Context } from 'hono';
import type { AuthedEnv, Env } from '../config';
import { all, first, run, stmt, type D1Row } from '../db';
import { newId } from '../util';
import { json, badRequest, jsonBody, slugify, fail } from '../http';
import { readFields, invalidField, str, STORE_FIELDS, STORE_KINDS, FLOOR_FIELDS } from '../validate';
import { ownedStore, touchStore } from '../ownership';
import { maybeGeocode } from '../geocode';
import { releaseStorePhotos } from '../photos';
import { buildExportBundle, importBundle, TransferError } from '../transfer';
import { storesForUser, roleForStore } from '../members';
import { requireAuth } from '../session';
import { recordAudit, storeLabel } from '../audit';
import { locationJson } from './catalog';
import { purgeStoreSlug } from '../cache';
import { deleteImage } from '../storage';
import { lowStockCount } from '../stock';
import { limitMet, roomFor } from '../membership';

const app = new Hono<AuthedEnv>();
// Every route here is a signed-in owner's or member's: 401 for anybody else.
app.use('*', requireAuth);

/** Run a side-effect after the response without holding the response up
 *  (Workers cut a request's work at the response unless it is kept alive).
 *  With no execution context — outside a Worker request — it runs on its own. */
function background(c: Context<AuthedEnv>, pending: Promise<unknown>): void {
  try {
    // Hono's executionCtx throws when the request has none
    c.executionCtx.waitUntil(pending);
  } catch {
    /* no execution context: nothing keeps it alive, and nobody is told if it fails */
    void pending.catch(() => {});
  }
}

async function uniqueSlug(env: Env, name: string): Promise<string> {
  const base = slugify(name);
  if (!(await first(env, 'SELECT 1 FROM stores WHERE slug = ?', base))) return base;
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${base}-${i}`;
    if (!(await first(env, 'SELECT 1 FROM stores WHERE slug = ?', candidate))) return candidate;
  }
  return `${base}-${newId().slice(0, 8)}`;
}

function storeJson(c: Context<AuthedEnv>, row: D1Row) {
  const cfg = c.get('config');
  // verify_token is the owner's proof-of-ownership challenge — it never travels
  // back in a payload (the token route shows it once)
  const { verify_token: _omit, ...rest } = row;
  return {
    ...rest,
    is_public: Boolean(row.is_public),
    plan: row.plan || 'free',
    directory: Boolean(row.directory),
    verified_at: row.verified_at ?? null,
    kind: row.kind || 'store',
    // canonical public link — QR codes must encode THIS url, not window.origin
    shareUrl: `${cfg.publicBaseUrl}/s/${row.slug}`,
  };
}

app.get('/mine', async (c) => {
  const env = c.env;
  // stores the caller owns OR is a member of (employees see their workplace)
  const owned = await storesForUser(env, c.get('user').id);
  const rows = [];
  for (const s of owned) {
    const f = await first(env, 'SELECT COUNT(*) c FROM floors WHERE store_id = ?', s.id);
    const p = await first(env, 'SELECT COUNT(*) c FROM products WHERE store_id = ?', s.id);
    // what is at or under its low-stock line, for the badge on the store's stock button
    const low_stock = await lowStockCount(env, String(s.id));
    rows.push({ ...s, floor_count: f?.c ?? 0, product_count: p?.c ?? 0, low_stock });
  }
  return json(c, 200, { stores: rows.map((r) => storeJson(c, r)) });
});

/**
 * GET /api/stores/:id/export — self-contained transfer bundle (online ↔
 * local). `?media=0` skips embedding images for a small metadata-only file.
 */
app.get('/:id/export', async (c) => {
  const store = await ownedStore(c, c.env, c.req.param('id'), 'manager');
  const bundle = await buildExportBundle(c.env, store, c.req.query('media') !== '0');
  c.header('Content-Disposition', `attachment; filename="${store.slug}-storemap.json"`);
  return json(c, 200, bundle);
});

/** The free plan's limits on an account making one more store — with as many
 *  products as it brings. Null when there is room for all of it. */
async function noRoomFor(c: Context<AuthedEnv>, products: number): Promise<Response | null> {
  const ownerId = c.get('user').id;
  if ((await roomFor(c.env, c.get('config'), ownerId, 'stores')) === 0) return limitMet(c, 'stores');
  const room = await roomFor(c.env, c.get('config'), ownerId, 'products');
  if (room !== null && room < products) return limitMet(c, 'products');
  return null;
}

/** POST /api/stores/import — restore an export bundle as a new draft store. */
app.post('/import', async (c) => {
  const env = c.env;
  const bundle = await c.req.json().catch(() => null);
  const products = Array.isArray((bundle as { products?: unknown } | null)?.products) ? (bundle as { products: unknown[] }).products.length : 0;
  const limit = await noRoomFor(c, products);
  if (limit) return limit;
  try {
    const { storeId } = await importBundle(env, c.get('user').id, bundle, (name) => uniqueSlug(env, name));
    const created = await first(env, 'SELECT * FROM stores WHERE id = ?', storeId);
    // the new store's first entry: where it came from
    await recordAudit(env, { storeId, actorId: c.get('user').id, action: 'store.import', detail: storeLabel(created ?? {}) });
    return json(c, 201, { store: storeJson(c, created ?? {}) });
  } catch (err) {
    if (err instanceof TransferError) {
      // 402: the bundle needs more photo storage than the account has left
      return err.status === 402 ? fail(c, 402, err.message, { upgrade: true }) : badRequest(c, err.message);
    }
    throw err;
  }
});

app.post('/', async (c) => {
  const env = c.env;
  const body = await jsonBody(c);
  const fields = readFields(STORE_FIELDS, body);
  const name = fields.name ?? '';
  if (!name) return badRequest(c, 'Store name is required');
  const invalid = invalidField(fields);
  if (invalid) return badRequest(c, `Invalid value for ${invalid}`);
  const limit = await noRoomFor(c, 0);
  if (limit) return limit;
  const id = newId();
  await run(
    env,
    `INSERT INTO stores (id, owner_id, name, slug, address, description, phone, website, hours, kind)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, c.get('user').id, name, await uniqueSlug(env, name),
    fields.address ?? '', fields.description ?? '', fields.phone ?? '', fields.website ?? '', fields.hours ?? '',
    // what kind of place — drives the vocabulary; unknown kinds are the store
    STORE_KINDS.has(String(body?.kind)) ? String(body.kind) : 'store'
  );
  // Every store starts with one floor so the editor opens ready to draw.
  await run(env, 'INSERT INTO floors (id, store_id, name, level) VALUES (?, ?, ?, ?)', newId(), id, 'Main floor', 1);
  const store = await first(env, 'SELECT * FROM stores WHERE id = ?', id);
  background(c, maybeGeocode(env, id, String(fields.address ?? '')));
  return json(c, 201, { store: storeJson(c, store ?? {}) });
});

app.get('/:id/full', async (c) => {
  const env = c.env;
  const store = await ownedStore(c, env, c.req.param('id'), 'viewer');
  // ETag: editors reopen stores constantly — unchanged data answers 304.
  const counts = await first(
    env,
    `SELECT (SELECT COUNT(*) FROM floors WHERE store_id = ?) f,
            (SELECT COUNT(*) FROM map_elements me JOIN floors fl ON fl.id = me.floor_id WHERE fl.store_id = ?) e,
            (SELECT COUNT(*) FROM products WHERE store_id = ?) p,
            (SELECT COUNT(*) FROM product_locations pl JOIN products pr ON pr.id = pl.product_id WHERE pr.store_id = ?) l`,
    store.id, store.id, store.id, store.id
  );
  const etag = `"v1-${store.updated_at}-${counts!.f}-${counts!.e}-${counts!.p}-${counts!.l}"`;
  if (c.req.header('if-none-match') === etag) return c.body(null, 304);
  c.header('ETag', etag);
  const floors = await all(env, 'SELECT * FROM floors WHERE store_id = ? ORDER BY level ASC, created_at ASC', store.id);
  const floorIds = floors.map((f) => f.id as string);
  const elements = floorIds.length
    ? await all(
        env,
        `SELECT * FROM map_elements WHERE floor_id IN (${floorIds.map(() => '?').join(',')})
         ORDER BY z_index ASC, rowid ASC`,
        ...floorIds
      )
    : [];
  const categories = await all(env, 'SELECT * FROM categories WHERE store_id = ? ORDER BY name', store.id);
  const products = await all(
    env,
    `SELECT p.*, c.name AS category_name, c.color AS category_color
     FROM products p LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.store_id = ? ORDER BY p.name COLLATE NOCASE`,
    store.id
  );
  const locations = floorIds.length
    ? await all(
        env,
        `SELECT l.* FROM product_locations l JOIN products p ON p.id = l.product_id WHERE p.store_id = ?`,
        store.id
      )
    : [];
  const role = await roleForStore(env, c.get('user').id, String(store.id));
  return json(c, 200, {
    store: storeJson(c, store), role, floors, elements, categories, products,
    locations: locations.map(locationJson),
  });
});

app.patch('/:id', async (c) => {
  const env = c.env;
  const store = await ownedStore(c, env, c.req.param('id'), 'manager');
  const body = await jsonBody(c);
  const updates: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(readFields(STORE_FIELDS, body))) {
    if (value === undefined) return badRequest(c, `Invalid value for ${field}`);
    updates[field] = value;
  }
  if (body?.is_public !== undefined) updates.is_public = body.is_public ? 1 : 0;
  // what kind of place this is — drives the vocabulary; only known kinds
  if (body?.kind !== undefined) {
    const kind = String(body.kind);
    if (!STORE_KINDS.has(kind)) return badRequest(c, 'Invalid kind');
    updates.kind = kind;
  }
  // Note: slug intentionally stays stable after creation so public links never break.
  const keys = Object.keys(updates);
  if (keys.length) {
    // Write first, THEN purge — a purge before the write lets a concurrent
    // cache miss re-serve the stale payload for the full TTL.
    await run(env, `UPDATE stores SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => updates[k]), store.id);
    await touchStore(c, env, store.id);
    if (updates.address !== undefined) background(c, maybeGeocode(env, String(store.id), String(updates.address)));
    if (updates.logo_url !== undefined && updates.logo_url !== store.logo_url) {
      await deleteImage(env, store.logo_url); // orphaned R2 object otherwise
    }
  }
  const fresh = await first(env, 'SELECT * FROM stores WHERE id = ?', store.id);
  return json(c, 200, { store: storeJson(c, fresh!) });
});

app.delete('/:id', async (c) => {
  const env = c.env;
  const store = await ownedStore(c, env, c.req.param('id'), 'owner');
  // Collect stored image URLs before the rows cascade away (product photos
  // and their crops, floor backgrounds, logo); external URLs are skipped by
  // deleteImage.
  const images = [
    ...(await all(env, 'SELECT image_url AS u FROM products WHERE store_id = ? AND image_url LIKE ?', store.id, '/uploads/%')).map((r) => r.u),
    ...(await all(env, 'SELECT image_crop_url AS u FROM products WHERE store_id = ? AND image_crop_url LIKE ?', store.id, '/uploads/%')).map((r) => r.u),
    ...(await all(env, 'SELECT background_url AS u FROM floors WHERE store_id = ? AND background_url LIKE ?', store.id, '/uploads/%')).map((r) => r.u),
    ...(typeof store.logo_url === 'string' && store.logo_url.startsWith('/uploads/') ? [store.logo_url] : []),
  ];
  const slug = String(store.slug);
  // the photos of its products free the space they used on their owners' accounts
  await releaseStorePhotos(env, String(store.id));
  await run(env, 'DELETE FROM stores WHERE id = ?', store.id);
  // Recorded once the row is gone — not before, so a delete that fails here
  // leaves no entry. The entry outlives the store: audit_log has no foreign
  // key to it, on purpose. It is written before the cleanup below, which is
  // best-effort and can still fail the request.
  await recordAudit(env, { storeId: String(store.id), actorId: c.get('user').id, action: 'store.delete', detail: storeLabel(store) });
  // Purge the (now-gone) store's cached public payload — by slug, since the
  // row lookup inside purgeStoreCache would find nothing after the delete.
  await purgeStoreSlug(c, slug);
  for (const url of images) await deleteImage(env, url); // best-effort R2 cleanup
  return json(c, 200, { ok: true });
});

/* ---- Floors ---- */

app.post('/:id/floors', async (c) => {
  const env = c.env;
  const store = await ownedStore(c, env, c.req.param('id'), 'manager');
  const body = await jsonBody(c);
  const fields = readFields(FLOOR_FIELDS, body);
  const invalid = invalidField(fields);
  if (invalid === 'width_m' || invalid === 'height_m') return badRequest(c, `${invalid} must be between 1 and 500 meters`);
  if (invalid === 'level') return badRequest(c, 'Invalid level');
  if (invalid) return badRequest(c, `Invalid value for ${invalid}`);
  const floorCount = await first(env, 'SELECT COUNT(*) c FROM floors WHERE store_id = ?', store.id);
  const name = fields.name || `Floor ${Number(floorCount?.c ?? 0) + 1}`;
  const maxLevel = await first(env, 'SELECT COALESCE(MAX(level),0)+1 n FROM floors WHERE store_id = ?', store.id);
  const level = fields.level ?? Number(maxLevel?.n ?? 1);
  const id = newId();
  await run(env, 'INSERT INTO floors (id, store_id, name, level, width_m, height_m) VALUES (?, ?, ?, ?, ?, ?)', id, store.id, name, level, fields.width_m ?? 40, fields.height_m ?? 30);
  return json(c, 201, { floor: await first(env, 'SELECT * FROM floors WHERE id = ?', id) });
});

/** Rows grouped by a column, keeping the order they came in. */
function groupBy(rows: D1Row[], key: string): Map<string, D1Row[]> {
  const groups = new Map<string, D1Row[]>();
  for (const row of rows) {
    const k = String(row[key]);
    const group = groups.get(k);
    if (group) group.push(row);
    else groups.set(k, [row]);
  }
  return groups;
}

/**
 * POST /api/stores/:id/duplicate — clone a store with floors, elements,
 * categories, products and pins. Publish state is NOT copied — clones start
 * as drafts.
 *
 * The store is read in bulk — one query per table, however many floors or
 * products it has (the children are grouped by parent in JavaScript, with no
 * `IN (…)` list of ids to bound) — and written in atomic 50-statement batches.
 */
app.post('/:id/duplicate', async (c) => {
  const env = c.env;
  const store = await ownedStore(c, env, c.req.param('id'), 'manager');
  const body = await jsonBody(c);
  const name = str(body?.name, { max: 100, allowEmpty: false }) || `${store.name} (copy)`;
  // the copy belongs to whoever makes it, so their plan decides whether there is room
  const productCount = await first(env, 'SELECT COUNT(*) c FROM products WHERE store_id = ?', store.id);
  const limit = await noRoomFor(c, Number(productCount?.c ?? 0));
  if (limit) return limit;
  const cloneId = newId();
  const idMap = new Map<string, string>();
  const remap = (v: unknown) => idMap.get(String(v)) ?? v;

  const statements: D1PreparedStatement[] = [];
  statements.push(
    stmt(
      env,
      `INSERT INTO stores (id, owner_id, name, slug, address, description, phone, website, hours, kind, logo_url, lat, lng)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      cloneId, c.get('user').id, name, await uniqueSlug(env, name), store.address, store.description,
      store.phone, store.website, store.hours, store.kind || 'store', store.logo_url, store.lat, store.lng
    )
  );
  const floors = await all(env, 'SELECT * FROM floors WHERE store_id = ? ORDER BY level', store.id);
  // rowid order is the order the elements were drawn in — the clone keeps it
  const elements = groupBy(
    await all(env, 'SELECT * FROM map_elements WHERE floor_id IN (SELECT id FROM floors WHERE store_id = ?) ORDER BY rowid', store.id),
    'floor_id'
  );
  for (const f of floors) {
    const fid = newId();
    idMap.set(String(f.id), fid);
    statements.push(
      stmt(
        env,
        `INSERT INTO floors (id, store_id, name, level, width_m, height_m, background_url) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        fid, cloneId, f.name, f.level, f.width_m, f.height_m, f.background_url
      )
    );
    for (const e of elements.get(String(f.id)) ?? []) {
      const eid = newId();
      idMap.set(String(e.id), eid);
      statements.push(
        stmt(
          env,
          `INSERT INTO map_elements (id, floor_id, type, shape, geometry, label, color, meta, z_index) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          eid, fid, e.type, e.shape, e.geometry, e.label, e.color, e.meta, e.z_index
        )
      );
    }
  }
  for (const cat of await all(env, 'SELECT * FROM categories WHERE store_id = ?', store.id)) {
    const cid = newId();
    idMap.set(String(cat.id), cid);
    statements.push(stmt(env, 'INSERT INTO categories (id, store_id, name, color, icon) VALUES (?, ?, ?, ?, ?)', cid, cloneId, cat.name, cat.color, cat.icon));
  }
  const products = await all(env, 'SELECT * FROM products WHERE store_id = ?', store.id);
  const locations = groupBy(
    await all(env, 'SELECT l.* FROM product_locations l JOIN products p ON p.id = l.product_id WHERE p.store_id = ? ORDER BY l.rowid', store.id),
    'product_id'
  );
  for (const pr of products) {
    const pid = newId();
    idMap.set(String(pr.id), pid);
    statements.push(
      stmt(
        env,
        `INSERT INTO products (id, store_id, category_id, name, brand, sku, barcode, description, price, image_url, image_crop_url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        pid, cloneId, pr.category_id ? remap(pr.category_id) : null, pr.name, pr.brand, pr.sku, pr.barcode, pr.description, pr.price, pr.image_url, pr.image_crop_url
      )
    );
    for (const l of locations.get(String(pr.id)) ?? []) {
      statements.push(
        stmt(
          env,
          `INSERT INTO product_locations (id, product_id, floor_id, x, y, rot, meta) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          newId(), pid, l.floor_id ? remap(l.floor_id) : null, l.x, l.y, l.rot, repointedPinMeta(l.meta, remap)
        )
      );
    }
  }
  // D1 batches have statement limits — send in chunks; each chunk is atomic,
  // and a failure mid-way only ever leaves an unnamed draft (no public effect).
  for (let i = 0; i < statements.length; i += 50) {
    await env.DB.batch(statements.slice(i, i + 50));
  }
  const clone = await first(env, 'SELECT * FROM stores WHERE id = ?', cloneId);
  // The entry is the original's — "who copied this store" — and names the copy.
  await recordAudit(env, { storeId: String(store.id), actorId: c.get('user').id, action: 'store.duplicate', target: cloneId, detail: storeLabel(clone!) });
  return json(c, 201, { store: storeJson(c, clone!) });
});

/** A pin's meta as the clone carries it. `meta.shelfId` names a shelf of the
 *  ORIGINAL, and the clone's shelves have ids of their own — copied as it was,
 *  no shelf of the clone had anything on it. It is re-pointed at that shelf's
 *  copy; the rest of the meta stays. Anything else is copied as it is. */
function repointedPinMeta(meta: unknown, remap: (v: unknown) => unknown): unknown {
  if (typeof meta !== 'string') return meta;
  let parsed: unknown;
  try {
    parsed = JSON.parse(meta);
  } catch {
    return meta; // not JSON — nothing to re-point
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return meta;
  const { shelfId } = parsed as Record<string, unknown>;
  if (typeof shelfId !== 'string') return meta;
  const copy = remap(shelfId);
  return copy === shelfId ? meta : JSON.stringify({ ...(parsed as Record<string, unknown>), shelfId: copy });
}

export default app;
