/** Catalog routes: categories, products, product images, pins. */
import { Hono, type Context, type Next } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { AuthedEnv, Config, Env } from '../config';
import { first, run, type D1Row } from '../db';
import { newId } from '../util';
import { json, badRequest, jsonBody, notFound, rateLimit, fail } from '../http';
import { readFields, invalidField, num, CATEGORY_FIELDS, PRODUCT_FIELDS } from '../validate';
import { ownedStore, ownedFloor, ownedRow, touchStore, catalogCap } from '../ownership';
import { saveImage, deleteImage, detectImage, MediaBudgetSpent, mediaBudgetSpent } from '../storage';
import { photoMeter, chargePhoto, chargePhotoIfWithinQuota, releaseProductPhoto, MB_BYTES, PLAN_PHOTO_BYTES, type PhotoMeter } from '../photos';
import { reindexStoreFts } from '../search';
import { requireAuth } from '../session';
import { limitMet, memberOnly, roomFor } from '../membership';

/**
 * Mounted at /api, next to routes that are public (the invitation lookup) —
 * so the sign-in check is on each route, never router-wide.
 */
const app = new Hono<AuthedEnv>();

const HEX = /^#[0-9a-fA-F]{6}$/;
const isHex = (v: unknown): v is string => typeof v === 'string' && HEX.test(v);

/** Columns of the photo-metering ledger: who uploaded the original and how big it is. Internal — never in a payload. */
const LEDGER = new Set(['image_bytes', 'image_paid_by']);

/** The supplier a request names for a product: '' for none, the id of one of the
 *  store's, or a 404. Suppliers are stock control, so naming one is the membership's. */
async function supplierFor(c: Context, env: Env, storeId: string, ownerId: string, sent: unknown): Promise<string | Response> {
  if (sent === undefined || sent === null || sent === '') return '';
  const limit = await memberOnly(c, env, c.get('config'), ownerId, 'orders');
  if (limit) return limit;
  const supplier = await first(env, 'SELECT id FROM suppliers WHERE id = ? AND store_id = ?', String(sent), storeId);
  if (!supplier) return notFound(c, 'Supplier not found');
  return String(supplier.id);
}

/** A product as clients see it. */
function productJson(row: D1Row): Record<string, unknown> {
  const visible = Object.entries(row).filter(([column]) => !LEDGER.has(column));
  return { ...Object.fromEntries(visible), price: row.price ?? null };
}

/**
 * Serialize a product_locations row: the owning shelf travels both in the
 * raw `meta` JSON ({"shelfId": "…"}) and as a top-level `shelfId` field.
 */
export function locationJson(row: Record<string, unknown>) {
  let shelfId: string | null = null;
  try {
    const meta = JSON.parse(String(row.meta || '{}'));
    if (meta && typeof meta.shelfId === 'string') shelfId = meta.shelfId;
  } catch {
    /* unparseable meta → no owner */
  }
  return { ...row, shelfId };
}

const PRODUCT_JOIN = `SELECT p.*, c.name AS category_name, c.color AS category_color
  FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ?`;

/* ---- Guards: the row behind the id, for a caller with edit access (the
 * `stock` role) on its store. A row that is not there and one the caller may
 * not touch are the same 404. ---- */

const ownedCategory = <E extends AuthedEnv>(c: Context<E>, env: Env, id: unknown) =>
  ownedRow(c, env, 'SELECT c.*, s.owner_id FROM categories c JOIN stores s ON s.id = c.store_id WHERE c.id = ?', id, 'Category');

const ownedLocation = <E extends AuthedEnv>(c: Context<E>, env: Env, id: unknown) =>
  ownedRow(
    c,
    env,
    `SELECT l.*, s.owner_id FROM product_locations l
     JOIN products p ON p.id = l.product_id
     JOIN stores s ON s.id = p.store_id WHERE l.id = ?`,
    id,
    'Location'
  );

/* ---- Categories ---- */

app.post('/stores/:storeId/categories', requireAuth, async (c) => {
  const env = c.env;
  const store = await ownedStore(c, env, c.req.param('storeId'), catalogCap);
  const body = await jsonBody(c);
  const fields = readFields(CATEGORY_FIELDS, body);
  const name = fields.name ?? '';
  if (!name) return badRequest(c, 'Category name is required');
  const invalid = invalidField(fields);
  if (invalid) return badRequest(c, `Invalid value for ${invalid}`);
  const color = isHex(body?.color) ? body.color : '#4f7d3f';
  const id = newId();
  await run(env, 'INSERT INTO categories (id, store_id, name, color, icon) VALUES (?, ?, ?, ?, ?)', id, store.id, name, color, fields.icon ?? '');
  return json(c, 201, { category: await first(env, 'SELECT * FROM categories WHERE id = ?', id) });
});

app.patch('/categories/:id', requireAuth, async (c) => {
  const env = c.env;
  const cat = await ownedCategory(c, env, c.req.param('id'));
  const body = await jsonBody(c);
  const fields = readFields(CATEGORY_FIELDS, body);
  if ('name' in fields && !fields.name) return badRequest(c, 'Category name is required');
  if (body?.color !== undefined && !isHex(body.color)) return badRequest(c, 'Color must be a hex value');
  const invalid = invalidField(fields);
  if (invalid) return badRequest(c, `Invalid value for ${invalid}`);
  const updates: Record<string, unknown> = { ...fields };
  if (body?.color !== undefined) updates.color = body.color;
  const keys = Object.keys(updates);
  if (keys.length) {
    await run(env, `UPDATE categories SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => updates[k]), cat.id);
    // Category renames don't fire the product triggers — refresh the search index.
    if (updates.name !== undefined) await reindexStoreFts(env, String(cat.store_id));
  }
  return json(c, 200, { category: await first(env, 'SELECT * FROM categories WHERE id = ?', cat.id) });
});

app.delete('/categories/:id', requireAuth, async (c) => {
  const env = c.env;
  const cat = await ownedCategory(c, env, c.req.param('id'));
  await run(env, 'DELETE FROM categories WHERE id = ?', cat.id);
  await reindexStoreFts(env, String(cat.store_id)); // FK SET NULL bypasses triggers
  await touchStore(c, env, cat.store_id);
  return json(c, 200, { ok: true });
});

/* ---- Products ---- */

app.post('/stores/:storeId/products', requireAuth, async (c) => {
  const env = c.env;
  const store = await ownedStore(c, env, c.req.param('storeId'), catalogCap);
  const body = await jsonBody(c);
  const fields = readFields(PRODUCT_FIELDS, body);
  const name = fields.name ?? '';
  if (!name) return badRequest(c, 'Product name is required');
  let categoryId: string | null = null;
  if (body?.category_id) {
    const cat = await ownedCategory(c, env, body.category_id);
    categoryId = String(cat.id);
  }
  const invalid = invalidField(fields);
  if (invalid === 'price' || invalid === 'cost_price') return badRequest(c, 'Invalid price');
  if (invalid) return badRequest(c, `Invalid value for ${invalid}`);
  // the store owner's plan decides how many products the account may hold
  if ((await roomFor(env, c.get('config'), String(store.owner_id), 'products')) === 0) return limitMet(c, 'products');
  const supplier = await supplierFor(c, env, String(store.id), String(store.owner_id), body?.supplier_id);
  if (supplier instanceof Response) return supplier;
  const id = newId();
  await run(
    env,
    `INSERT INTO products (id, store_id, category_id, name, brand, sku, barcode, description, price, image_url,
                           supplier_id, supplier_code, cost_price, pack_size)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, store.id, categoryId, name,
    fields.brand ?? '', fields.sku ?? '', fields.barcode ?? '', fields.description ?? '',
    fields.price ?? null, fields.image_url ?? '',
    supplier, fields.supplier_code ?? '', fields.cost_price ?? null, fields.pack_size ?? null
  );
  const product = productJson((await first(env, PRODUCT_JOIN, id))!);
  await touchStore(c, env, store.id);
  return json(c, 201, { product });
});

const imageLimiter = rateLimit({ binding: 'RL_IMAGE', windowMs: 60_000, max: 30 });

const SVG_NOT_LINE_ART = 'This SVG is not accepted: it may contain only simple paths (no scripts, links, styles or embedded images)';

/** The raw bytes of an image upload. Anything else is a 400: the type, size
 *  and content checks each answer with the reason, as `{ error }`. */
async function readImage<E extends AuthedEnv>(c: Context<E>, cfg: Config): Promise<{ buf: Uint8Array; ext: string }> {
  const type = (c.req.header('content-type') || '').split(';')[0].trim();
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/avif', 'image/svg+xml'].includes(type))
    throw new HTTPException(400, { message: 'Only PNG, JPEG, WebP, AVIF or SVG line-art images are accepted' });
  const buf = new Uint8Array(await c.req.arrayBuffer());
  if (!buf.length) throw new HTTPException(400, { message: 'Empty upload' });
  if (buf.length > cfg.maxUploadBytes) throw new HTTPException(400, { message: 'Image exceeds 10 MB limit' });
  const real = detectImage(buf);
  // an SVG is refused for what it holds as much as for what it claims to be, so it gets its own reason
  if (!real || real.type !== type)
    throw new HTTPException(400, { message: type === 'image/svg+xml' ? SVG_NOT_LINE_ART : 'File content does not match its image type' });
  return { buf, ext: real.ext };
}

/**
 * Store bytes on R2. A spent daily media budget answers with a 503 of its own
 * shape (`retry: true`) — so this one returns the response rather than throw.
 */
async function storeImage<E extends AuthedEnv>(c: Context<E>, env: Env, buf: Uint8Array, ext: string): Promise<{ url: string } | Response> {
  try {
    return await saveImage(env, buf, ext);
  } catch (err) {
    if (err instanceof MediaBudgetSpent) return mediaBudgetSpent(c);
    throw err;
  }
}

/** What an upload is told when the photo storage is full: the reason, and the account's meter so the page can show how full it is. */
function outOfStorage(meter: PhotoMeter, needBytes: number): { message: string; extra: Record<string, unknown> } {
  const gb = Math.round(PLAN_PHOTO_BYTES / MB_BYTES / 1024);
  return {
    message: meter.planActive
      ? `Your ${gb} GB of photo storage is full — this photo needs ${Math.ceil(needBytes / MB_BYTES)} MB more. Remove photos you no longer use to free space.`
      : `Your free photo storage is full — the free allowance is 200 MB (about 1,000 photos) and this photo needs ${Math.ceil(needBytes / MB_BYTES)} MB more. The membership adds ${gb} GB.`,
    extra: { upgrade: !meter.planActive, photo_bytes_used: meter.used, photo_bytes_quota: meter.quota },
  };
}

/** The account's photo meter, so a client can update its display. */
async function meterJson(env: Env, userId: string) {
  const m = await photoMeter(env, userId);
  return { photo_bytes_used: m.used, photo_bytes_quota: m.quota };
}

/** What the photo routes need from a product row: where its photo is, and its entry on the ledger. */
type Ledger = { id: string; image_url?: string; image_bytes?: number; image_paid_by?: string };

/**
 * `/api/products/:id…` — every route here is about one product, which is
 * loaded once per request for its handler. A router of its own, mounted at
 * `/products`: the rest of the catalogue is not about one resource. As on the
 * parent, the sign-in check is on each route, never router-wide.
 */
type ProductEnv = AuthedEnv & { Variables: { product: D1Row } };
const products = new Hono<ProductEnv>();

/** The product of the route, for a caller with edit access on its store; anyone else gets the 404 ownedRow gives. */
async function productOf(c: Context<ProductEnv>, next: Next): Promise<void> {
  c.set(
    'product',
    await ownedRow(c, c.env, 'SELECT p.*, s.owner_id FROM products p JOIN stores s ON s.id = p.store_id WHERE p.id = ?', c.req.param('id'), 'Product')
  );
  await next();
}

/**
 * POST /api/products/:id/image — a product photo, metered against the
 * UPLOADING account's storage (free allowance, raised by the membership).
 * Replacing a photo gives the old one's bytes back.
 */
products.post('/:id/image', requireAuth, imageLimiter, productOf, async (c) => {
  const env = c.env;
  const cfg = c.get('config');
  const uploader = c.get('user');
  const product = c.get('product');
  const image = await readImage(c, cfg);

  const stored = await storeImage(c, env, image.buf, image.ext);
  if (stored instanceof Response) return stored;

  // The old photo's bytes go back first; the new charge is conditional, so
  // two uploads racing at the quota cannot both get past it.
  const old = { bytes: Number(product.image_bytes ?? 0), payer: String(product.image_paid_by ?? '') };
  await releaseProductPhoto(env, product as Ledger);
  if (!(await chargePhotoIfWithinQuota(env, uploader.id, image.buf.length))) {
    // over quota: the old photo stays — put its bytes and its ledger entry back, drop the new one
    if (old.payer && old.bytes > 0) {
      await chargePhoto(env, old.payer, old.bytes);
      await run(env, 'UPDATE products SET image_bytes = ?, image_paid_by = ? WHERE id = ?', old.bytes, old.payer, product.id);
    }
    await deleteImage(env, stored.url);
    const full = outOfStorage(await photoMeter(env, uploader.id), image.buf.length);
    return fail(c, 402, full.message, full.extra);
  }
  await run(
    env,
    'UPDATE products SET image_url = ?, image_bytes = ?, image_paid_by = ? WHERE id = ?',
    stored.url, image.buf.length, uploader.id, product.id
  );
  await touchStore(c, env, String(product.store_id));
  await deleteImage(env, product.image_url); // the replaced image, if any
  return json(c, 200, { url: stored.url, product: productJson((await first(env, PRODUCT_JOIN, product.id))!), ...(await meterJson(env, uploader.id)) });
});

products.delete('/:id/image', requireAuth, productOf, async (c) => {
  const env = c.env;
  const product = c.get('product');
  // removing a photo frees the space it used (releaseProductPhoto clears the ledger too)
  await releaseProductPhoto(env, product as Ledger);
  await run(env, "UPDATE products SET image_url = '' WHERE id = ?", product.id);
  await touchStore(c, env, String(product.store_id));
  await deleteImage(env, product.image_url);
  return json(c, 200, { ok: true, ...(await meterJson(env, c.get('user').id)) });
});

/**
 * POST /api/products/:id/image-crop — raw image bytes; sets the owner-cropped
 * variant (products.image_crop_url) that planogram tiles show by default.
 * The original image_url is kept so search thumbs and the product sheet fall
 * back to it. A crop is cut from that original and is never metered — which
 * is why it needs one: otherwise it would be a way around the meter.
 */
products.post('/:id/image-crop', requireAuth, imageLimiter, productOf, async (c) => {
  const env = c.env;
  const cfg = c.get('config');
  const product = c.get('product');
  if (!product.image_url) return badRequest(c, 'Add the product photo first — the crop is cut from it');
  const image = await readImage(c, cfg);
  const stored = await storeImage(c, env, image.buf, image.ext);
  if (stored instanceof Response) return stored;
  await run(env, 'UPDATE products SET image_crop_url = ? WHERE id = ?', stored.url, product.id);
  await touchStore(c, env, String(product.store_id));
  await deleteImage(env, product.image_crop_url); // the replaced crop, if any
  return json(c, 200, { url: stored.url, product: productJson((await first(env, PRODUCT_JOIN, product.id))!) });
});

products.delete('/:id/image-crop', requireAuth, productOf, async (c) => {
  const env = c.env;
  const product = c.get('product');
  await run(env, "UPDATE products SET image_crop_url = '' WHERE id = ?", product.id);
  await touchStore(c, env, String(product.store_id));
  await deleteImage(env, product.image_crop_url);
  return json(c, 200, { ok: true });
});

products.patch('/:id', requireAuth, productOf, async (c) => {
  const env = c.env;
  const product = c.get('product');
  const body = await jsonBody(c);
  const fields = readFields(PRODUCT_FIELDS, body);
  if ('name' in fields && !fields.name) return badRequest(c, 'Product name is required');
  const invalid = invalidField(fields);
  if (invalid === 'price' || invalid === 'cost_price') return badRequest(c, 'Invalid price');
  if (invalid) return badRequest(c, `Invalid value for ${invalid}`);
  const updates: Record<string, unknown> = { ...fields };
  if (body?.supplier_id !== undefined) {
    const owner = await first(env, 'SELECT owner_id FROM stores WHERE id = ?', product.store_id);
    const supplier = await supplierFor(c, env, String(product.store_id), String(owner?.owner_id ?? ''), body.supplier_id);
    if (supplier instanceof Response) return supplier;
    updates.supplier_id = supplier;
  }
  if (body?.category_id !== undefined) {
    if (!body.category_id) {
      updates.category_id = null;
    } else {
      const cat = await ownedCategory(c, env, body.category_id);
      updates.category_id = cat.id;
    }
  }
  // A photo set by URL (typed or pasted) is not an upload, so the old photo's
  // metered bytes go back and the new one is not on the ledger.
  const photoReplaced = updates.image_url !== undefined && updates.image_url !== product.image_url;
  if (photoReplaced) {
    await releaseProductPhoto(env, product as Ledger);
  }
  const keys = Object.keys(updates);
  if (keys.length) {
    await run(
      env,
      `UPDATE products SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`,
      ...keys.map((k) => updates[k]),
      product.id
    );
    // Write first, THEN purge: purging before the write lets a concurrent
    // cache miss re-serve the stale payload for the full TTL.
    await touchStore(c, env, String(product.store_id));
    if (photoReplaced) {
      await deleteImage(env, product.image_url); // orphaned R2 object otherwise
    }
  }
  return json(c, 200, { product: productJson((await first(env, PRODUCT_JOIN, product.id))!) });
});

products.delete('/:id', requireAuth, productOf, async (c) => {
  const env = c.env;
  const product = c.get('product');
  await releaseProductPhoto(env, product as Ledger); // its photo's bytes go back
  await run(env, 'DELETE FROM products WHERE id = ?', product.id);
  await touchStore(c, env, String(product.store_id));
  return json(c, 200, { ok: true });
});

/* ---- Product locations (pins on the map) ---- */

/**
 * Location meta JSON, defined in one place: the owning shelf, the planogram
 * placement (row + facing width), the pin's own marker size, the facing
 * photo's quarter-turn and the group-model flags (groupPin = the group's one
 * map pin, groupOnly = a planogram-only facing that never draws as a pin).
 * Undefined fields are omitted; pin length clamps to 0.05–40 m (a group pin
 * can span a shelf run), height to 0.05–3 m.
 */
export function pinMetaJson(fields: {
  shelfId?: string | null;
  shelfLevel?: number;
  facingW?: number;
  pinW?: number;
  pinH?: number;
  /** the facing photo's quarter-turn in degrees — snapped to 0/90/180/270;
   *  sent explicitly (0 included) so a turn can be undone. Not `rot`: that is
   *  the pin's own rotation on the map. */
  imgRot?: number;
  groupOnly?: boolean;
  groupPin?: boolean;
}): string {
  const { shelfId, shelfLevel, facingW, pinW, pinH, groupOnly, groupPin } = fields;
  const imgRot = fields.imgRot === undefined ? undefined : (((Math.round(fields.imgRot / 90) * 90) % 360) + 360) % 360;
  return JSON.stringify({
    ...(shelfId ? { shelfId } : {}),
    ...(shelfLevel !== undefined ? { shelf_level: shelfLevel } : {}),
    ...(facingW !== undefined ? { w: facingW } : {}),
    ...(pinW !== undefined ? { pinW: Math.min(40, Math.max(0.05, pinW)) } : {}),
    ...(pinH !== undefined ? { pinH: Math.min(3, Math.max(0.05, pinH)) } : {}),
    ...(imgRot !== undefined ? { imgRot } : {}),
    ...(groupOnly ? { groupOnly: 1 } : {}),
    ...(groupPin ? { groupPin: 1 } : {}),
  });
}

products.post('/:id/locations', requireAuth, productOf, async (c) => {
  const env = c.env;
  const product = c.get('product');
  const body = await jsonBody(c);
  if (!body?.floor_id) return badRequest(c, 'floor_id is required');
  const floor = await ownedFloor(c, env, body.floor_id, catalogCap);
  const x = num(body?.x);
  const y = num(body?.y);
  if (x === undefined || y === undefined) return badRequest(c, 'x and y are required');
  const rot = num(body?.rot) ?? 0;
  // The shelf the product was pinned to — persisted in meta so the editor's
  // "a persisted meta.shelfId wins" owner derivation survives reloads.
  const shelfId =
    typeof body?.shelfId === 'string' && body.shelfId.trim() ? body.shelfId.trim().slice(0, 64) : null;
  const meta = pinMetaJson({
    shelfId,
    shelfLevel: num(body?.shelfLevel),
    facingW: num(body?.facingW),
    pinW: num(body?.pinW),
    pinH: num(body?.pinH),
    imgRot: num(body?.imgRot),
    groupOnly: body?.groupOnly === true,
    groupPin: body?.groupPin === true,
  });
  // A product can have several pins per floor (facings of the same item on a
  // shelf). With `locationId` the call MOVES that pin; without one it inserts
  // a new facing.
  const relocateId = typeof body?.locationId === 'string' ? body.locationId : null;
  if (relocateId) {
    const owned = await first(env, 'SELECT meta FROM product_locations WHERE id = ? AND product_id = ?', relocateId, product.id);
    if (owned) {
      // a move MERGES the sent fields over the pin's stored meta (matching the
      // sandbox) — a plain drag keeps its planogram row, size and group flags.
      // The shelf association stays REPLACE semantics: an absent shelfId
      // clears it (a pin dragged onto empty floor), `groupOnly: false` /
      // `groupPin: false` explicitly clear those flags.
      let merged: Record<string, unknown> = {};
      try { merged = JSON.parse(String(owned.meta || '{}')); } catch { /* fresh meta */ }
      Object.assign(merged, JSON.parse(meta) as Record<string, unknown>);
      if (!shelfId) delete merged.shelfId;
      if (body?.groupOnly === false) delete merged.groupOnly;
      if (body?.groupPin === false) delete merged.groupPin;
      await run(env, 'UPDATE product_locations SET x = ?, y = ?, rot = ?, meta = ? WHERE id = ?', x, y, rot, JSON.stringify(merged), relocateId);
      return json(c, 201, { location: locationJson((await first(env, 'SELECT * FROM product_locations WHERE id = ?', relocateId))!) });
    }
  }
  const id = newId();
  await run(
    env,
    'INSERT INTO product_locations (id, product_id, floor_id, x, y, rot, meta) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id, product.id, floor.id, x, y, rot, meta
  );
  return json(c, 201, { location: locationJson((await first(env, 'SELECT * FROM product_locations WHERE id = ?', id))!) });
});

app.route('/products', products);

app.delete('/locations/:id', requireAuth, async (c) => {
  const env = c.env;
  const row = await ownedLocation(c, env, c.req.param('id'));
  await run(env, 'DELETE FROM product_locations WHERE id = ?', row.id);
  return json(c, 200, { ok: true });
});

export default app;
