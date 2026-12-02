import { Router } from 'express';
import express from 'express';
import { db, newId } from '../db.js';
import { requireAuth } from '../auth/session.js';
import { handler, sendJson, badRequest, notFound, rateLimit } from '../lib/http.js';
import { str, num } from '../lib/validate.js';
import { ownedStore, ownedFloor, touchStore, catalogCap } from '../lib/ownership.js';
import { reindexStoreFts } from '../lib/search.js';
import { roleForStore, roleAtLeast } from '../lib/members.js';
import { productImagesEnabled } from '../lib/entitlements.js';
import { saveImage } from '../lib/storage.js';
import { config } from '../config.js';

const router = Router();

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Pay-as-you-go photo accounting: charged by the SIZE of the images stored
 *  (MB used), accrued per upload against the account's quota. Self-hosted
 *  (local mode) instances include photos and skip the meter entirely. */
function photoBytes(req) {
  const row = db.prepare('SELECT photo_bytes_used, photo_bytes_quota FROM users WHERE id = ?').get(req.user.id);
  return { used: row?.photo_bytes_used ?? 0, quota: row?.photo_bytes_quota ?? 209715200 };
}
function chargePhotoBytes(req, bytes) {
  if (config.selfHosted) return;
  db.prepare('UPDATE users SET photo_bytes_used = photo_bytes_used + ? WHERE id = ?').run(bytes, req.user.id);
}
const OUT_OF_CREDITS = {
  error: 'Out of photo storage — the free plan includes 200 MB (≈1000 photos). Add more any time from Plan & credits.',
  upgrade: true,
};

function productJson(row) {
  return { ...row, price: row.price ?? null };
}

/**
 * Serialize a product_locations row: the owning shelf travels both in the
 * raw `meta` JSON ({"shelfId": "…"}) and as a top-level `shelfId` field.
 */
export function locationJson(row) {
  let shelfId = null;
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

// ---- Categories ----
router.post('/stores/:storeId/categories', requireAuth, handler(async (req, res) => {
  const store = ownedStore(req, res, req.params.storeId, catalogCap);
  if (!store) return;
  const name = str(req.body?.name, { max: 60, allowEmpty: false });
  if (!name) return badRequest(res, 'Category name is required');
  const color = HEX.test(req.body?.color || '') ? req.body.color : '#4f7d3f';
  const icon = str(req.body?.icon, { max: 16 });
  if (icon === undefined) return badRequest(res, 'Invalid value for icon');
  const id = newId();
  db.prepare('INSERT INTO categories (id, store_id, name, color, icon) VALUES (?, ?, ?, ?, ?)').run(
    id, store.id, name, color, icon
  );
  sendJson(res, 201, { category: db.prepare('SELECT * FROM categories WHERE id = ?').get(id) });
}));

function ownedCategory(req, res, id) {
  const row = db
    .prepare('SELECT c.*, s.owner_id FROM categories c JOIN stores s ON s.id = c.store_id WHERE c.id = ?')
    .get(String(id));
  if (!row) {
    notFound(res, 'Category not found');
    return null;
  }
  // catalog edits are the stock baseline — viewers are read-only
  if (!roleAtLeast(roleForStore(req.user.id, row.store_id), 'stock')) {
    sendJson(res, 403, { error: 'Editing the catalog requires at least the stock role' });
    return null;
  }
  return row;
}

router.patch('/categories/:id', requireAuth, handler(async (req, res) => {
  const cat = ownedCategory(req, res, req.params.id);
  if (!cat) return;
  const updates = {};
  if (req.body?.name !== undefined) {
    const name = str(req.body.name, { max: 60, allowEmpty: false });
    if (!name) return badRequest(res, 'Category name is required');
    updates.name = name;
  }
  if (req.body?.color !== undefined) {
    if (!HEX.test(req.body.color || '')) return badRequest(res, 'Color must be a hex value');
    updates.color = req.body.color;
  }
  if (req.body?.icon !== undefined) {
    const icon = str(req.body.icon, { max: 16 });
    if (icon === undefined) return badRequest(res, 'Invalid value for icon');
    updates.icon = icon;
  }
  const keys = Object.keys(updates);
  if (keys.length) {
    db.prepare(`UPDATE categories SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(
      ...keys.map((k) => updates[k]), cat.id
    );
    // Category renames don't fire the products triggers — refresh the store's
    // search index so its products stay findable by the new name.
    if (updates.name !== undefined) reindexStoreFts(db, cat.store_id);
  }
  sendJson(res, 200, { category: db.prepare('SELECT * FROM categories WHERE id = ?').get(cat.id) });
}));

router.delete('/categories/:id', requireAuth, handler(async (req, res) => {
  const cat = ownedCategory(req, res, req.params.id);
  if (!cat) return;
  db.prepare('DELETE FROM categories WHERE id = ?').run(cat.id);
  reindexStoreFts(db, cat.store_id); // FK ON DELETE SET NULL bypasses triggers
  touchStore(cat.store_id);
  sendJson(res, 200, { ok: true });
}));

// ---- Products ----
router.post('/stores/:storeId/products', requireAuth, handler(async (req, res) => {
  const store = ownedStore(req, res, req.params.storeId, catalogCap);
  if (!store) return;
  const name = str(req.body?.name, { max: 200, allowEmpty: false });
  if (!name) return badRequest(res, 'Product name is required');
  let categoryId = null;
  if (req.body?.category_id) {
    const cat = ownedCategory(req, res, req.body.category_id);
    if (!cat) return;
    categoryId = cat.id;
  }
  let price = null;
  if (req.body?.price !== undefined && req.body?.price !== null && req.body?.price !== '') {
    price = num(req.body.price);
    if (price === undefined || price < 0) return badRequest(res, 'Invalid price');
  }
  const id = newId();
  const fields = {
    brand: str(req.body?.brand, { max: 100 }),
    sku: str(req.body?.sku, { max: 60 }),
    barcode: str(req.body?.barcode, { max: 60 }),
    description: str(req.body?.description, { max: 1000 }),
    image_url: str(req.body?.image_url, { max: 400 }),
  };
  for (const [field, v] of Object.entries(fields)) {
    if (v === undefined) return badRequest(res, `Invalid value for ${field}`);
  }
  db.prepare(
    `INSERT INTO products (id, store_id, category_id, name, brand, sku, barcode, description, price, image_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id, store.id, categoryId, name,
    fields.brand, fields.sku, fields.barcode, fields.description,
    price, fields.image_url
  );
  const product = productJson(db.prepare(PRODUCT_JOIN).get(id));
  touchStore(store.id);
  sendJson(res, 201, { product });
}));

function ownedProduct(req, res, id) {
  const row = db
    .prepare('SELECT p.*, s.owner_id FROM products p JOIN stores s ON s.id = p.store_id WHERE p.id = ?')
    .get(String(id));
  if (!row) {
    notFound(res, 'Product not found');
    return null;
  }
  // catalog edits are the stock baseline — viewers are read-only
  if (!roleAtLeast(roleForStore(req.user.id, row.store_id), 'stock')) {
    sendJson(res, 403, { error: 'Editing the catalog requires at least the stock role' });
    return null;
  }
  return row;
}

const IMAGE_TYPES = {
  'image/png': { ext: '.png', magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  'image/jpeg': { ext: '.jpg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/webp': { ext: '.webp', magic: (b) => b.slice(0, 4).toString('ascii') === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WEBP' },
};

/**
 * POST /api/products/:id/image — raw image bytes; sets products.image_url.
 * Paid-tier feature: enabled on self-hosted (local mode) instances and for
 * stores on the pro plan.
 */
router.post(
  '/products/:id/image',
  requireAuth,
  rateLimit({ windowMs: 60_000, max: 30 }),
  express.raw({ type: () => true, limit: '10mb' }),
  handler(async (req, res) => {
    const product = ownedProduct(req, res, req.params.id);
    if (!product) return;
    const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(product.store_id);
    if (!productImagesEnabled(store)) {
      return sendJson(res, 402, {
        error: 'Product photos are part of the paid plan. Self-hosted (local mode) instances have them included.',
        upgrade: true,
      });
    }
    const mb = photoBytes(req);
    if (!config.selfHosted && mb.used >= mb.quota) return sendJson(res, 402, OUT_OF_CREDITS);
    const type = String(req.headers['content-type'] || '').split(';')[0].trim();
    const spec = IMAGE_TYPES[type];
    if (!spec) return badRequest(res, 'Only PNG, JPEG or WebP images are accepted');
    const buf = Buffer.isBuffer(req.body) ? req.body : null;
    if (!buf || !buf.length) return badRequest(res, 'Empty upload');
    if (buf.length > config.maxUploadBytes) return badRequest(res, 'Image exceeds 10 MB limit');
    if (!spec.magic(buf)) return badRequest(res, 'File content does not match its image type');

    const { url } = await saveImage(buf, spec.ext);
    chargePhotoBytes(req, buf.length);
    db.prepare('UPDATE products SET image_url = ? WHERE id = ?').run(url, product.id);
    touchStore(product.store_id);
    sendJson(res, 200, { url, product: productJson(db.prepare(PRODUCT_JOIN).get(product.id)) });
  })
);

router.delete('/products/:id/image', requireAuth, handler(async (req, res) => {
  const product = ownedProduct(req, res, req.params.id);
  if (!product) return;
  const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(product.store_id);
  if (!productImagesEnabled(store)) return sendJson(res, 402, { error: 'Product photos are a paid feature', upgrade: true });
  db.prepare('UPDATE products SET image_url = "" WHERE id = ?').run(product.id);
  touchStore(product.store_id);
  sendJson(res, 200, { ok: true });
}));

/**
 * POST /api/products/:id/image-crop — raw image bytes; sets the owner-cropped
 * variant (products.image_crop_url) that planogram tiles show by default.
 * The original image_url is kept so search thumbs and the product sheet fall
 * back to it.
 */
router.post(
  '/products/:id/image-crop',
  requireAuth,
  rateLimit({ windowMs: 60_000, max: 30 }),
  express.raw({ type: () => true, limit: '10mb' }),
  handler(async (req, res) => {
    const product = ownedProduct(req, res, req.params.id);
    if (!product) return;
    const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(product.store_id);
    if (!productImagesEnabled(store)) {
      return sendJson(res, 402, {
        error: 'Product photos are part of the paid plan. Self-hosted (local mode) instances have them included.',
        upgrade: true,
      });
    }
    const mb = photoBytes(req);
    if (!config.selfHosted && mb.used >= mb.quota) return sendJson(res, 402, OUT_OF_CREDITS);
    const type = String(req.headers['content-type'] || '').split(';')[0].trim();
    const spec = IMAGE_TYPES[type];
    if (!spec) return badRequest(res, 'Only PNG, JPEG or WebP images are accepted');
    const buf = Buffer.isBuffer(req.body) ? req.body : null;
    if (!buf || !buf.length) return badRequest(res, 'Empty upload');
    if (buf.length > config.maxUploadBytes) return badRequest(res, 'Image exceeds 10 MB limit');
    if (!spec.magic(buf)) return badRequest(res, 'File content does not match its image type');

    const { url } = await saveImage(buf, spec.ext);
    chargePhotoBytes(req, buf.length);
    db.prepare('UPDATE products SET image_crop_url = ? WHERE id = ?').run(url, product.id);
    touchStore(product.store_id);
    sendJson(res, 200, { url, product: productJson(db.prepare(PRODUCT_JOIN).get(product.id)) });
  })
);

router.delete('/products/:id/image-crop', requireAuth, handler(async (req, res) => {
  const product = ownedProduct(req, res, req.params.id);
  if (!product) return;
  const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(product.store_id);
  if (!productImagesEnabled(store)) return sendJson(res, 402, { error: 'Product photos are a paid feature', upgrade: true });
  db.prepare('UPDATE products SET image_crop_url = "" WHERE id = ?').run(product.id);
  touchStore(product.store_id);
  sendJson(res, 200, { ok: true });
}));

router.patch('/products/:id', requireAuth, handler(async (req, res) => {
  const product = ownedProduct(req, res, req.params.id);
  if (!product) return;
  const updates = {};
  if (req.body?.name !== undefined) {
    const name = str(req.body.name, { max: 200, allowEmpty: false });
    if (!name) return badRequest(res, 'Product name is required');
    updates.name = name;
  }
  for (const field of ['brand', 'sku', 'barcode', 'description', 'image_url']) {
    if (req.body?.[field] !== undefined) {
      const v = str(req.body[field], { max: 1000 });
      if (v === undefined) return badRequest(res, `Invalid value for ${field}`);
      updates[field] = v;
    }
  }
  if (req.body?.price !== undefined) {
    if (req.body.price === null || req.body.price === '') {
      updates.price = null;
    } else {
      const price = num(req.body.price);
      if (price === undefined || price < 0) return badRequest(res, 'Invalid price');
      updates.price = price;
    }
  }
  if (req.body?.category_id !== undefined) {
    if (!req.body.category_id) {
      updates.category_id = null;
    } else {
      const cat = ownedCategory(req, res, req.body.category_id);
      if (!cat) return;
      updates.category_id = cat.id;
    }
  }
  const keys = Object.keys(updates);
  if (keys.length) {
    touchStore(product.store_id);
    db.prepare(
      `UPDATE products SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`
    ).run(...keys.map((k) => updates[k]), product.id);
  }
  sendJson(res, 200, { product: productJson(db.prepare(PRODUCT_JOIN).get(product.id)) });
}));

router.delete('/products/:id', requireAuth, handler(async (req, res) => {
  const product = ownedProduct(req, res, req.params.id);
  if (!product) return;
  db.prepare('DELETE FROM products WHERE id = ?').run(product.id);
  touchStore(product.store_id);
  sendJson(res, 200, { ok: true });
}));

// ---- Product locations (pins on the map) ----
router.post('/products/:id/locations', requireAuth, handler(async (req, res) => {
  const product = ownedProduct(req, res, req.params.id);
  if (!product) return;
  const floor = req.body?.floor_id ? ownedFloor(req, res, req.body.floor_id, catalogCap) : null;
  if (!floor) return badRequest(res, 'floor_id is required');
  const x = num(req.body?.x);
  const y = num(req.body?.y);
  if (x === undefined || y === undefined) return badRequest(res, 'x and y are required');
  const rot = num(req.body?.rot) ?? 0;
  // The shelf the product was pinned to — persisted in meta so the editor's
  // "a persisted meta.shelfId wins" owner derivation survives reloads.
  const shelfId =
    typeof req.body?.shelfId === 'string' && req.body.shelfId.trim() ? req.body.shelfId.trim().slice(0, 64) : null;
  // planogram placement: which row the facing sits on and how wide it is —
  // stored in meta so the planogram editor can move items vertically / resize
  const shelfLevel = num(req.body?.shelfLevel);
  const facingW = num(req.body?.facingW);
  // the pin's own marker size on the map (metres), so owners can lengthen or
  // widen an individual pin from the editor's pin panel. groupPin/groupOnly
  // are the group-model flags: one groupPin per shelf group, planogram-only
  // facings carry groupOnly (parity with the worker's pinMetaJson).
  const pinW = num(req.body?.pinW);
  const pinH = num(req.body?.pinH);
  // the facing photo's quarter-turn on the planogram (0/90/180/270 — a photo
  // saved sideways stands upright). Not `rot`: that is the pin's own rotation
  // on the map. Sent explicitly, 0 included, so a turn can be undone (a move
  // merges the sent fields over the stored meta).
  const imgRotNum = num(req.body?.imgRot);
  const imgRot = imgRotNum === undefined ? undefined : (((Math.round(imgRotNum / 90) * 90) % 360) + 360) % 360;
  const metaFields = {
    ...(shelfId ? { shelfId } : {}),
    ...(shelfLevel !== undefined ? { shelf_level: shelfLevel } : {}),
    ...(facingW !== undefined ? { w: facingW } : {}),
    // a group pin can stand for a whole shelf run, so its length reaches 40 m
    ...(pinW !== undefined ? { pinW: Math.min(40, Math.max(0.05, pinW)) } : {}),
    ...(pinH !== undefined ? { pinH: Math.min(3, Math.max(0.05, pinH)) } : {}),
    ...(imgRot !== undefined ? { imgRot } : {}),
    ...(req.body?.groupOnly === true ? { groupOnly: 1 } : {}),
    ...(req.body?.groupPin === true ? { groupPin: 1 } : {}),
  };
  // A product can have several pins per floor (facings of the same item on a
  // shelf). With `locationId` the call MOVES that pin; without one it inserts
  // a new facing.
  const relocateId = typeof req.body?.locationId === 'string' ? req.body.locationId : null;
  if (relocateId) {
    const owned = db.prepare('SELECT meta FROM product_locations WHERE id = ? AND product_id = ?').get(relocateId, product.id);
    if (owned) {
      // a move MERGES the sent fields over the pin's stored meta (matching the
      // sandbox) — a plain drag keeps its planogram row, size and group flags.
      // The shelf association stays REPLACE semantics: an absent shelfId
      // clears it (a pin dragged onto empty floor), `groupOnly: false` /
      // `groupPin: false` explicitly clear those flags.
      let merged = {};
      try { merged = JSON.parse(String(owned.meta || '{}')); } catch { /* fresh meta */ }
      Object.assign(merged, metaFields);
      if (!shelfId) delete merged.shelfId;
      if (req.body?.groupOnly === false) delete merged.groupOnly;
      if (req.body?.groupPin === false) delete merged.groupPin;
      const meta = JSON.stringify(merged);
      db.prepare('UPDATE product_locations SET x = ?, y = ?, rot = ?, meta = ? WHERE id = ?').run(x, y, rot, meta, relocateId);
      return sendJson(res, 201, { location: locationJson(db.prepare('SELECT * FROM product_locations WHERE id = ?').get(relocateId)) });
    }
  }
  const meta = JSON.stringify(metaFields);
  const id = newId();
  db.prepare('INSERT INTO product_locations (id, product_id, floor_id, x, y, rot, meta) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    id, product.id, floor.id, x, y, rot, meta
  );
  sendJson(res, 201, { location: locationJson(db.prepare('SELECT * FROM product_locations WHERE id = ?').get(id)) });
}));

router.delete('/locations/:id', requireAuth, handler(async (req, res) => {
  const row = db
    .prepare(`SELECT l.*, s.owner_id FROM product_locations l
              JOIN products p ON p.id = l.product_id
              JOIN stores s ON s.id = p.store_id WHERE l.id = ?`)
    .get(String(req.params.id));
  if (!row) return notFound(res, 'Location not found');
  if (!roleAtLeast(roleForStore(req.user.id, row.store_id), 'stock')) {
    return sendJson(res, 403, { error: 'Editing the catalog requires at least the stock role' });
  }
  db.prepare('DELETE FROM product_locations WHERE id = ?').run(row.id);
  sendJson(res, 200, { ok: true });
}));

export default router;
