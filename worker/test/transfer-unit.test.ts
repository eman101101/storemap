/**
 * The transfer bundle (src/transfer.ts), module to module: an export built
 * from one populated database, carried through JSON as the file is, and
 * imported into a fresh one — what survives, what is made new, and what is
 * left behind — then what an import makes of whatever it is handed.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/config';
import { migrate } from '../src/migrate';
import { EXPORT_FORMAT, TransferError, buildExportBundle, importBundle } from '../src/transfer';
import { AVIF, LINE_ART_BYTES, NOT_LINE_ART_BYTES } from './helpers/images';
import { sqliteEnv, insertUser } from './helpers/d1';

type Row = Record<string, unknown>;

const table = (env: Env, sql: string, ...params: unknown[]) => env.DB.prepare(sql).bind(...params).all<Row>().then((r) => r.results);
const one = async (env: Env, sql: string, ...params: unknown[]) => (await table(env, sql, ...params))[0]!;
const count = async (env: Env, sql: string, ...params: unknown[]) => Number((await one(env, sql, ...params)).n);
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

/** A 1×1 PNG — a real image, and small. */
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'));
/** The same PNG with a byte of its own after it: another real image, for telling one stored object from another. */
const OTHER_PNG = Uint8Array.from([...PNG, 0x4c]);

/** An R2 bucket: what is put into it is kept and served back; every write and delete is noted. */
function bucket(seed: Record<string, Uint8Array> = {}) {
  const objects = new Map(Object.entries(seed));
  const put: string[] = [];
  const deleted: string[] = [];
  const api = {
    put: async (key: string, value: ArrayBuffer | Uint8Array) => {
      put.push(key);
      objects.set(key, new Uint8Array(value as ArrayBuffer));
    },
    get: async (key: string) => {
      const bytes = objects.get(key);
      return bytes ? { key, size: bytes.byteLength, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } : null;
    },
    delete: async (key: string) => {
      deleted.push(key);
      objects.delete(key);
    },
  };
  return { api: api as unknown as R2Bucket, objects, put, deleted };
}

const isUpload = (url: unknown): url is string => typeof url === 'string' && /^\/uploads\/[0-9a-f-]+\.[a-z]+$/.test(url);

/** A fresh, empty database whose account `importer` will do the importing, with an empty bucket behind it. */
async function empty() {
  const { env, close } = sqliteEnv();
  await migrate(env);
  await insertUser(env, 'importer');
  const media = bucket();
  (env as { MEDIA: unknown }).MEDIA = media.api;
  /** Room left in the importer's photo storage, set to `bytes`. */
  const room = (bytes: number) => env.DB.prepare('UPDATE users SET photo_bytes_quota = ? WHERE id = ?').bind(bytes, 'importer').run();
  return { env, close, media, room, meter: () => count(env, 'SELECT photo_bytes_used AS n FROM users WHERE id = ?', 'importer'), stores: () => count(env, 'SELECT COUNT(*) AS n FROM stores') };
}

/** `uniqueSlug` as the store router passes it — here one that says what it was asked to make unique. */
const slugs = () => {
  const uniqueSlug = vi.fn(async (name: string) => `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-copy`);
  return { uniqueSlug };
};

/** A bundle with the least an import insists on, overlaid with `over`. */
const bundle = (over: Record<string, unknown> = {}) => ({ format: EXPORT_FORMAT, store: { name: 'Restored' }, floors: [{ name: 'Ground' }], ...over });
const rect = { x: 1, y: 1, w: 4, h: 1 };
const shelf = (over: Record<string, unknown> = {}) => ({ type: 'shelf', shape: 'rect', geometry: rect, ...over });

/**
 * A populated database, as an editor would leave it: a published, listed,
 * verified warehouse on three floors, with shelves, two categories, five
 * items (one photographed and cropped, one photographed from outside, one
 * whose photo is gone from the bucket, one sharing another's photo), five pins (one on a
 * shelf, one on a shelf deleted since, one with a meta that is no JSON),
 * stock — and, beside all that, what a bundle does not carry: searches,
 * reports, snapshots, a key, a member, an audit log, a Shopify connection,
 * stock movements.
 */
async function populated() {
  const { env, close } = sqliteEnv();
  await migrate(env);
  await insertUser(env, 'owner'); // the exporter
  await insertUser(env, 'mate');
  // four real images in the bucket, each with its own extension — one of them in capitals
  const media = bucket({ 'uploads/oat.png': PNG, 'uploads/oat-crop.svg': LINE_ART_BYTES, 'uploads/bg.avif': AVIF, 'uploads/logo.PNG': OTHER_PNG });
  (env as { MEDIA: unknown }).MEDIA = media.api;
  const put = (sql: string, ...params: unknown[]) => env.DB.prepare(sql).bind(...params);
  await env.DB.batch([
    put(`INSERT INTO stores (id, owner_id, name, slug, address, description, phone, website, hours, logo_url, is_public, lat, lng, views, kind, directory, verify_token, verified_at)
        VALUES ('s1', 'owner', 'Warehouse 7', 'warehouse-7', '7 Dock Road', 'Big and cold', '555-0100', 'https://warehouse7.example', '9–5', '/uploads/logo.PNG',
                1, 51.5, -0.12, 42, 'warehouse', 1, 'a-token-in-use', '2026-01-02 03:04:05')`),
    // in no order of their own: the bundle lists floors by level
    put(`INSERT INTO floors (id, store_id, name, level, width_m, height_m, background_url) VALUES
        ('f-up', 's1', 'Upstairs', 2, 20, 10, '/uploads/bg.avif'), ('f-ground', 's1', 'Ground', 1, 40, 30, ''), ('f-basement', 's1', 'Basement', 0, 12, 8, '')`),
    // the shelf drawn after the wall, and above it: z_index decides the order in the bundle
    put(`INSERT INTO map_elements (id, floor_id, type, shape, geometry, label, color, meta, z_index) VALUES
        ('shelf-a', 'f-ground', 'shelf', 'rect', '{"x":1,"y":1,"w":4,"h":1}', 'A1', '#4f7d3f', '{"height":2}', 1),
        ('wall-1', 'f-ground', 'wall', 'rect', '{"x":0,"y":0,"w":40,"h":0.2}', '', '', '{}', 0),
        ('entrance-1', 'f-basement', 'entrance', 'point', '{"x":20,"y":19}', 'Way in', '', '{}', 0),
        ('shelf-up', 'f-up', 'shelf', 'rect', '{"x":5,"y":5,"w":9,"h":1}', 'U1', '', '{}', 0)`),
    // named out of alphabetical order
    put(`INSERT INTO categories (id, store_id, name, color, icon) VALUES ('c-dairy', 's1', 'Dairy', '#112233', 'milk'), ('c-bakery', 's1', 'Bakery', '#4f7d3f', '')`),
    put(`INSERT INTO products (id, store_id, category_id, name, brand, sku, barcode, description, price, image_url, image_crop_url, external_id, inventory_item_id) VALUES
        ('p-oat', 's1', 'c-dairy', 'oat Milk', 'Oatly', 'OAT-1', '4006381333931', 'Oat drink', 2.5, '/uploads/oat.png', '/uploads/oat-crop.svg', 'gid://shopify/Product/1', 'gid://shopify/InventoryItem/1'),
        ('p-bread', 's1', 'c-bakery', 'Bread', '', 'BRD', '', '', NULL, '', '', '', ''),
        ('p-apple', 's1', NULL, 'apple', '', '', '', '', 0.5, 'https://cdn.example/apple.png', '', '', ''),
        ('p-zebra', 's1', NULL, 'Zebra Cakes', '', '', '', '', NULL, '/uploads/missing.png', '', '', ''),
        ('p-dates', 's1', NULL, 'Dates', '', '', '', '', NULL, '/uploads/oat.png', '/uploads/with space.png', '', '')`),
    put(`INSERT INTO stock_levels (product_id, quantity, reorder_point) VALUES ('p-oat', 12, 3), ('p-bread', 0, NULL), ('p-dates', 2.5, 1)`),
    // what a bundle does not carry
    put(`INSERT INTO search_events (id, store_id, q, hits) VALUES ('se-1', 's1', 'oat', 1)`),
    put(`INSERT INTO item_reports (id, store_id, product_id, reporter_user_id, note) VALUES ('ir-1', 's1', 'p-oat', 'mate', 'It is on B3')`),
    put(`INSERT INTO floor_snapshots (id, floor_id, elements, element_count, created_at_ms) VALUES ('snap-1', 'f-ground', '[]', 0, 1700000000000)`),
    put(`INSERT INTO store_api_keys (id, store_id, name, key_hash, key_prefix) VALUES ('key-1', 's1', 'Till', 'a-hash', 'skm_abc')`),
    put(`INSERT INTO store_members (id, store_id, user_id, role) VALUES ('sm-1', 's1', 'mate', 'manager')`),
    put(`INSERT INTO audit_log (id, store_id, actor_user_id, action) VALUES ('al-1', 's1', 'owner', 'store.import')`),
    put(`INSERT INTO integrations (id, store_id, provider) VALUES ('int-1', 's1', 'shopify')`),
    put(`INSERT INTO stock_movements (id, product_id, delta, resulting_quantity) VALUES ('mv-1', 'p-oat', 20, 20), ('mv-2', 'p-oat', -8, 12)`),
    put(`INSERT INTO product_locations (id, product_id, floor_id, x, y, rot, meta) VALUES
        ('l-1', 'p-oat', 'f-ground', 6, 6, 0, '{"shelfId":"shelf-a","shelf_level":2,"pinW":0.8}'),
        ('l-2', 'p-oat', 'f-basement', 1.5, 2.5, 15, '{}'),
        ('l-3', 'p-bread', 'f-ground', 3, 4, 0, '{"shelfId":"shelf-gone","pinW":2}'),
        ('l-5', 'p-apple', 'f-up', 9, 9, 0, '{"shelfId":"shelf-up","shelf_level":1,"w":0.4}')`),
  ]);
  // a pin left from before the schema's JSON index: its meta is no JSON at all
  await env.DB.prepare('DROP INDEX idx_locations_shelf_window').run();
  await put(`INSERT INTO product_locations (id, product_id, floor_id, x, y, rot, meta) VALUES ('l-4', 'p-bread', 'f-basement', 7, 8, 90, 'not json')`).run();
  return { env, close, media };
}

/** Geometry as it is stored, read as JSON — a rectangle's turn said out loud, as an import writes it (validateElement adds `rot: 0`). */
const readGeometry = (geometry: unknown) => {
  const g = JSON.parse(String(geometry)) as Record<string, unknown>;
  return 'w' in g ? { ...g, rot: g.rot ?? 0 } : g;
};

/** A meta as it is stored, read as JSON — or, if it is none, as the text itself, marked. */
const readMeta = (meta: unknown) => {
  try {
    return JSON.parse(String(meta));
  } catch {
    return { notJson: String(meta) };
  }
};

/**
 * A store by what it is, not by where its rows are: names and values in the
 * bundle's own order, ids by what they name — so the same reading of the
 * source and of its copy compare.
 */
async function picture(env: Env, storeId: string) {
  const floors = await table(env, 'SELECT id, name, level FROM floors WHERE store_id = ? ORDER BY level, created_at', storeId);
  const floorOf = new Map(floors.map((f) => [f.id, f.name as string]));
  const categories = await table(env, 'SELECT id, name, color, icon FROM categories WHERE store_id = ? ORDER BY name', storeId);
  const categoryOf = new Map(categories.map((c) => [c.id, c.name as string]));
  const products = await table(env, 'SELECT * FROM products WHERE store_id = ? ORDER BY name COLLATE NOCASE', storeId);
  const productOf = new Map(products.map((p) => [p.id, p.name as string]));
  const elements = await table(
    env,
    'SELECT e.* FROM map_elements e JOIN floors f ON f.id = e.floor_id WHERE f.store_id = ? ORDER BY f.level, f.created_at, e.z_index, e.rowid',
    storeId,
  );
  const shelfOf = new Map(elements.map((e) => [e.id, e.label as string]));
  const locations = await table(env, 'SELECT l.* FROM product_locations l JOIN products p ON p.id = l.product_id WHERE p.store_id = ? ORDER BY l.rowid', storeId);
  return {
    ids: [...floors, ...categories, ...products, ...elements, ...locations].map((r) => r.id),
    floors,
    categories: categories.map((c) => ({ name: c.name, color: c.color, icon: c.icon })),
    products: products.map((p) => ({ name: p.name, brand: p.brand, sku: p.sku, barcode: p.barcode, description: p.description, price: p.price, category: p.category_id == null ? null : categoryOf.get(p.category_id) })),
    elements: elements.map((e) => ({ floor: floorOf.get(e.floor_id), type: e.type, shape: e.shape, geometry: readGeometry(e.geometry), label: e.label, color: e.color, meta: JSON.parse(e.meta as string), z_index: e.z_index })),
    locations: locations.map((l) => {
      const { shelfId, ...rest } = readMeta(l.meta) as { shelfId?: string; notJson?: string };
      return { product: productOf.get(l.product_id), floor: floorOf.get(l.floor_id), x: l.x, y: l.y, rot: l.rot, meta: { ...(shelfId ? { shelf: shelfOf.get(shelfId) ?? null } : {}), ...rest } };
    }),
    stock: [...(await table(env, 'SELECT p.name, sl.quantity, sl.reorder_point FROM stock_levels sl JOIN products p ON p.id = sl.product_id WHERE p.store_id = ?', storeId))].sort((a, b) => String(a.name).localeCompare(String(b.name))),
  };
}

describe('EXPORT_FORMAT and TransferError', () => {
  it('is the format a bundle and an import agree on', () => {
    expect(EXPORT_FORMAT).toBe('storemap.export/1');
  });

  it('is an Error that carries the status its route answers with — 400 unless it needs photo storage', () => {
    const plain = new TransferError('Not a StoreMap export file');
    expect(plain).toBeInstanceOf(Error);
    expect(plain.status).toBe(400);
    expect(new TransferError('more than this account has left', 402).status).toBe(402);
  });
});

describe('buildExportBundle → importBundle, one database into a fresh one', () => {
  it('carries the store, its map, its catalogue, its pins, its stock and its images — and none of its ids, nor its public life', async () => {
    const from = await populated();
    const to = await empty();
    const { uniqueSlug } = slugs();
    const source = await one(from.env, "SELECT * FROM stores WHERE id = 's1'");
    const before = await picture(from.env, 's1');

    const built = await buildExportBundle(from.env, source);
    // ---- what the file holds
    expect(Object.keys(built).sort()).toEqual(['categories', 'elements', 'exportedAt', 'floors', 'format', 'locations', 'media', 'products', 'stock', 'store', 'version']);
    expect(built.format).toBe(EXPORT_FORMAT);
    expect(built.version).toBe(1);
    expect(built.exportedAt).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/));
    expect(built.store).toEqual({
      name: 'Warehouse 7', address: '7 Dock Road', description: 'Big and cold', phone: '555-0100', website: 'https://warehouse7.example', hours: '9–5',
      logo_url: '/uploads/logo.PNG', lat: 51.5, lng: -0.12, kind: 'warehouse',
    });
    expect(built.floors).toEqual([
      { name: 'Basement', level: 0, width_m: 12, height_m: 8, background_url: '' },
      { name: 'Ground', level: 1, width_m: 40, height_m: 30, background_url: '' },
      { name: 'Upstairs', level: 2, width_m: 20, height_m: 10, background_url: '/uploads/bg.avif' },
    ]);
    // each element on its floor — named by the floor's place in the bundle
    const elements = built.elements as Row[];
    expect(elements.map((e) => [e.floor, e.type, e.label, e.z_index])).toEqual([[0, 'entrance', 'Way in', 0], [1, 'wall', '', 0], [1, 'shelf', 'A1', 1], [2, 'shelf', 'U1', 0]]);
    expect(elements[2]).toEqual({ floor: 1, type: 'shelf', shape: 'rect', geometry: '{"x":1,"y":1,"w":4,"h":1}', label: 'A1', color: '#4f7d3f', meta: '{"height":2}', z_index: 1 });
    expect(built.categories).toEqual([{ name: 'Bakery', color: '#4f7d3f', icon: '' }, { name: 'Dairy', color: '#112233', icon: 'milk' }]);
    // items by name, ignoring case; a category by its place in the bundle
    const products = built.products as Row[];
    expect(products.map((p) => [p.name, p.category, p.price, p.image_url, p.image_crop_url])).toEqual([
      ['apple', null, 0.5, 'https://cdn.example/apple.png', ''],
      ['Bread', 0, null, '', ''],
      ['Dates', null, null, '/uploads/oat.png', '/uploads/with space.png'],
      ['oat Milk', 1, 2.5, '/uploads/oat.png', '/uploads/oat-crop.svg'],
      ['Zebra Cakes', null, null, '/uploads/missing.png', ''],
    ]);
    expect(products[3]).toEqual({
      name: 'oat Milk', brand: 'Oatly', sku: 'OAT-1', barcode: '4006381333931', description: 'Oat drink', price: 2.5,
      image_url: '/uploads/oat.png', image_crop_url: '/uploads/oat-crop.svg', category: 1,
    });
    // a pin's shelf is the element's place in the bundle; the rest of its meta comes along beside it
    expect(built.locations).toEqual([
      { product: 3, floor: 1, x: 6, y: 6, rot: 0, shelf: 2, meta: { shelf_level: 2, pinW: 0.8 } },
      { product: 3, floor: 0, x: 1.5, y: 2.5, rot: 15, shelf: null, meta: {} },
      { product: 1, floor: 1, x: 3, y: 4, rot: 0, shelf: null, meta: { pinW: 2 } }, // its shelf deleted since: open floor, the rest kept
      { product: 0, floor: 2, x: 9, y: 9, rot: 0, shelf: 3, meta: { shelf_level: 1, w: 0.4 } }, // apple is the first of the items, by name
      { product: 1, floor: 0, x: 7, y: 8, rot: 90, shelf: null, meta: {} }, // drawn last; a meta that is no JSON keeps nothing
    ]);
    expect([...(built.stock as Row[])].sort((a, b) => Number(a.product) - Number(b.product))).toEqual([
      { product: 1, quantity: 0, reorder_point: null }, // Bread
      { product: 2, quantity: 2.5, reorder_point: 1 }, // Dates
      { product: 3, quantity: 12, reorder_point: 3 }, // oat Milk
    ]);
    // every image of the bucket's the store keeps, once each, its extension taken from its name: a photo from outside is nobody's to take, a photo gone from the bucket dangles, and a name that is no file name is left
    expect((built.media as Row[]).map((m) => [m.path, m.ext, m.data])).toEqual([
      ['/uploads/oat.png', '.png', b64(PNG)], // one photo on two items: read once
      ['/uploads/oat-crop.svg', '.svg', b64(LINE_ART_BYTES)],
      ['/uploads/bg.avif', '.avif', b64(AVIF)],
      ['/uploads/logo.PNG', '.png', b64(OTHER_PNG)],
    ]);

    // ---- …and what a fresh database makes of it, once the file has been a file
    const { storeId } = await importBundle(to.env, 'importer', JSON.parse(JSON.stringify(built)), uniqueSlug);
    expect(uniqueSlug.mock.calls).toEqual([['Warehouse 7']]);

    // a private draft of the importer's, every id made afresh
    const store = await one(to.env, 'SELECT * FROM stores WHERE id = ?', storeId);
    expect(store).toEqual({
      id: storeId, owner_id: 'importer', name: 'Warehouse 7', slug: 'warehouse-7-copy',
      address: '7 Dock Road', description: 'Big and cold', phone: '555-0100', website: 'https://warehouse7.example', hours: '9–5',
      logo_url: expect.stringMatching(/^\/uploads\/[0-9a-f-]+\.png$/), lat: 51.5, lng: -0.12, kind: 'warehouse',
      is_public: 0, directory: 0, verify_token: '', verified_at: null, views: 0, plan: 'free',
      created_at: expect.any(String), updated_at: expect.any(String),
    });

    const after = await picture(to.env, storeId);
    // the floors as they were, in the bundle's order — by level — each background stored again
    const copyFloors = await table(to.env, 'SELECT name, level, width_m, height_m, background_url FROM floors WHERE store_id = ? ORDER BY level, created_at', storeId);
    expect(copyFloors.map((f) => [f.name, f.level, f.width_m, f.height_m])).toEqual([['Basement', 0, 12, 8], ['Ground', 1, 40, 30], ['Upstairs', 2, 20, 10]]);
    expect([copyFloors[0]!.background_url, copyFloors[1]!.background_url]).toEqual(['', '']);
    expect(after.elements.map((e) => [e.floor, e.type, e.shape, e.geometry, e.label, e.color, e.meta, e.z_index])).toEqual(
      before.elements.map((e) => [e.floor, e.type, e.shape, e.geometry, e.label, e.color, e.meta, e.z_index]),
    );
    expect(after.categories).toEqual(before.categories);
    expect(after.products).toEqual(before.products);
    // each pin back on its shelf — as the id the shelf was given HERE — with the rest of what it carried
    expect(after.locations).toEqual([
      { product: 'oat Milk', floor: 'Ground', x: 6, y: 6, rot: 0, meta: { shelf: 'A1', shelf_level: 2, pinW: 0.8 } },
      { product: 'oat Milk', floor: 'Basement', x: 1.5, y: 2.5, rot: 15, meta: {} },
      { product: 'Bread', floor: 'Ground', x: 3, y: 4, rot: 0, meta: { pinW: 2 } },
      { product: 'apple', floor: 'Upstairs', x: 9, y: 9, rot: 0, meta: { shelf: 'U1', shelf_level: 1, w: 0.4 } },
      { product: 'Bread', floor: 'Basement', x: 7, y: 8, rot: 90, meta: {} },
    ]);
    expect(after.stock).toEqual(before.stock);

    // images: stored again as new objects, the same bytes; an outside URL kept as it is; a photo the bundle could not carry, as nothing
    const bytesBehind = (url: unknown) => (isUpload(url) ? to.media.objects.get(`uploads/${url.split('/').pop()}`) : url);
    const upload = expect.stringMatching(/^\/uploads\/[0-9a-f-]+\.[a-z]+$/);
    const [apple, bread, dates, oat, zebra] = await table(to.env, 'SELECT name, image_url, image_crop_url FROM products WHERE store_id = ? ORDER BY name COLLATE NOCASE', storeId);
    expect([apple, bread, dates, oat, zebra].map((p) => [p!.name, p!.image_url, p!.image_crop_url])).toEqual([
      ['apple', 'https://cdn.example/apple.png', ''], // an outside URL is kept as it is
      ['Bread', '', ''],
      ['Dates', upload, ''], // its crop's name was no file name: nothing came of it
      ['oat Milk', upload, expect.stringMatching(/\.svg$/)], // a crop, like the photo it is cut from
      ['Zebra Cakes', '', ''], // the bucket had lost its photo: a path to nothing becomes nothing
    ]);
    // …the same bytes each, behind the new addresses
    expect([bytesBehind(apple!.image_url), bytesBehind(dates!.image_url), bytesBehind(oat!.image_url), bytesBehind(oat!.image_crop_url), bytesBehind(zebra!.image_url)]).toEqual(['https://cdn.example/apple.png', PNG, PNG, LINE_ART_BYTES, '']);
    expect([copyFloors[2]!.background_url, bytesBehind(copyFloors[2]!.background_url)]).toEqual([expect.stringMatching(/\.avif$/), AVIF]);
    expect([store.logo_url, bytesBehind(store.logo_url)]).toEqual([expect.stringMatching(/\.png$/), OTHER_PNG]);
    expect(to.media.put).toHaveLength(4);
    // …and only an item's own photo is metered — to the importer, once for each item that brings it
    expect(await table(to.env, 'SELECT p.name, p.image_bytes, p.image_paid_by FROM products p WHERE p.store_id = ? ORDER BY p.name COLLATE NOCASE', storeId)).toEqual([
      { name: 'apple', image_bytes: 0, image_paid_by: '' },
      { name: 'Bread', image_bytes: 0, image_paid_by: '' },
      { name: 'Dates', image_bytes: PNG.length, image_paid_by: 'importer' },
      { name: 'oat Milk', image_bytes: PNG.length, image_paid_by: 'importer' },
      { name: 'Zebra Cakes', image_bytes: 0, image_paid_by: '' },
    ]);
    expect(await to.meter()).toBe(2 * PNG.length);

    // nothing of what a bundle does not carry
    const leftBehind: [string, string][] = [
      ['searches', 'SELECT COUNT(*) AS n FROM search_events WHERE store_id = ?'],
      ['reports', 'SELECT COUNT(*) AS n FROM item_reports WHERE store_id = ?'],
      ['API keys', 'SELECT COUNT(*) AS n FROM store_api_keys WHERE store_id = ?'],
      ['members', 'SELECT COUNT(*) AS n FROM store_members WHERE store_id = ?'],
      ['an audit log', 'SELECT COUNT(*) AS n FROM audit_log WHERE store_id = ?'],
      ['integrations', 'SELECT COUNT(*) AS n FROM integrations WHERE store_id = ?'],
      ['snapshots', 'SELECT COUNT(*) AS n FROM floor_snapshots WHERE floor_id IN (SELECT id FROM floors WHERE store_id = ?)'],
      ['stock movements', 'SELECT COUNT(*) AS n FROM stock_movements WHERE product_id IN (SELECT id FROM products WHERE store_id = ?)'],
      ["Shopify's ids", "SELECT COUNT(*) AS n FROM products WHERE store_id = ? AND (external_id <> '' OR inventory_item_id <> '')"],
    ];
    for (const [what, sql] of leftBehind) expect(await count(to.env, sql, storeId), what).toBe(0);
    expect(await to.stores()).toBe(1);

    // no id of the old store's survives into the new one's rows — and none is missing
    const oldIds = new Set(before.ids);
    expect(after.ids.filter((id) => oldIds.has(id))).toEqual([]);
    expect(after.ids).toHaveLength(before.ids.length);

    // …and the source is as it was
    expect(await picture(from.env, 's1')).toEqual(before);
    expect(await one(from.env, 'SELECT is_public, directory, views, verify_token FROM stores')).toEqual({ is_public: 1, directory: 1, views: 42, verify_token: 'a-token-in-use' });
    expect(from.media.deleted).toEqual([]);
    expect(await count(from.env, 'SELECT photo_bytes_used AS n FROM users WHERE id = ?', 'owner')).toBe(0);

    to.close();
    from.close();
  });

  it('skips the images when asked: a metadata-only file, and the bucket never read', async () => {
    const from = await populated();
    const get = vi.spyOn(from.media.api, 'get');
    const built = await buildExportBundle(from.env, await one(from.env, "SELECT * FROM stores WHERE id = 's1'"), false);
    expect(built.media).toEqual([]);
    expect(get).not.toHaveBeenCalled();
    // the paths are still where they were…
    expect((built.products as Row[]).map((p) => [p.name, p.image_url, p.image_crop_url])).toEqual([
      ['apple', 'https://cdn.example/apple.png', ''], ['Bread', '', ''], ['Dates', '/uploads/oat.png', '/uploads/with space.png'],
      ['oat Milk', '/uploads/oat.png', '/uploads/oat-crop.svg'], ['Zebra Cakes', '/uploads/missing.png', ''],
    ]);
    // …but a file carries no bytes: an import of it keeps an outside URL, and of an inside one nothing
    const to = await empty();
    const { storeId } = await importBundle(to.env, 'importer', JSON.parse(JSON.stringify(built)), slugs().uniqueSlug);
    expect(await table(to.env, 'SELECT name, image_url, image_crop_url FROM products WHERE store_id = ? ORDER BY name COLLATE NOCASE', storeId)).toEqual([
      { name: 'apple', image_url: 'https://cdn.example/apple.png', image_crop_url: '' },
      { name: 'Bread', image_url: '', image_crop_url: '' },
      { name: 'Dates', image_url: '', image_crop_url: '' },
      { name: 'oat Milk', image_url: '', image_crop_url: '' },
      { name: 'Zebra Cakes', image_url: '', image_crop_url: '' },
    ]);
    expect(await one(to.env, 'SELECT logo_url FROM stores WHERE id = ?', storeId)).toEqual({ logo_url: '' });
    expect(await table(to.env, 'SELECT background_url FROM floors WHERE store_id = ?', storeId)).toEqual([{ background_url: '' }, { background_url: '' }, { background_url: '' }]);
    expect(to.media.put).toEqual([]);
    expect(await to.meter()).toBe(0);
    to.close();
    from.close();
  });
});

describe('importBundle — refused before a single row is written', () => {
  it('is not a StoreMap export file without the format and a list of floors', async () => {
    const to = await empty();
    for (const input of [null, undefined, {}, 'a string', { format: 'storemap.export/2', floors: [] }, { format: EXPORT_FORMAT }, { format: EXPORT_FORMAT, floors: 'Ground' }]) {
      const refused = importBundle(to.env, 'importer', input, slugs().uniqueSlug).catch((err: unknown) => err);
      await expect(refused, JSON.stringify(input) ?? String(input)).resolves.toBeInstanceOf(TransferError);
      await expect(refused).resolves.toMatchObject({ status: 400, message: 'Not a StoreMap export file' });
    }
    expect(await to.stores()).toBe(0);
    to.close();
  });

  it('says which list is over its limit', async () => {
    const to = await empty();
    // floors 30, elements 20,000, categories 500, products 20,000, locations 40,000, media 2,000
    const over: [string, string, unknown[]][] = [
      ['floors', 'Export too large: floors', Array.from({ length: 31 }, () => ({ name: 'F' }))],
      ['elements', 'Export too large: elements', Array.from({ length: 20_001 }, () => shelf())],
      ['categories', 'Export too large: categories', Array.from({ length: 501 }, () => ({ name: 'C' }))],
      ['products', 'Export too large: products', Array.from({ length: 20_001 }, () => ({ name: 'P' }))],
      ['locations', 'Export too large: locations', Array.from({ length: 40_001 }, () => ({ product: 0, floor: 0, x: 1, y: 1 }))],
      ['media', 'Export too large: media', Array.from({ length: 2_001 }, () => ({ path: '/uploads/x.png', data: '' }))],
    ];
    for (const [list, message, rows] of over) {
      await expect(importBundle(to.env, 'importer', bundle({ [list]: rows }), slugs().uniqueSlug), list).rejects.toMatchObject({ status: 400, message });
    }
    expect(await to.stores()).toBe(0);
    expect(to.media.put).toEqual([]);
    expect(await to.meter()).toBe(0);
    to.close();
  });

  it('needs the photo storage first: more than the account has left is 402, and nothing is written — not even to the bucket', async () => {
    // one photo on two items: charged for each
    const two = bundle({
      products: [{ name: 'One', image_url: '/uploads/a.png' }, { name: 'Two', image_url: '/uploads/a.png' }],
      media: [{ path: '/uploads/a.png', ext: '.png', data: b64(PNG) }],
    });
    const tight = await empty();
    await tight.room(PNG.length); // one photo's room is not two's
    await expect(importBundle(tight.env, 'importer', two, slugs().uniqueSlug)).rejects.toMatchObject({
      status: 402,
      message: 'This import needs 1 MB of photo storage — more than this account has left. Remove photos you no longer use, or take the Photo plan.',
    });
    expect(await tight.stores()).toBe(0);
    expect(tight.media.put).toEqual([]);
    expect(await tight.meter()).toBe(0);
    tight.close();

    const just = await empty();
    await just.room(2 * PNG.length); // exactly enough is enough
    await importBundle(just.env, 'importer', two, slugs().uniqueSlug);
    expect(await just.meter()).toBe(2 * PNG.length);
    just.close();
  });
});

describe('importBundle — every part is optional, and none of it is trusted', () => {
  /** An import of `bundle(over)`: the database it went into, and the store it made. */
  async function imported(over: Record<string, unknown> = {}) {
    const to = await empty();
    const { storeId } = await importBundle(to.env, 'importer', bundle(over), slugs().uniqueSlug);
    return { to, storeId, store: await one(to.env, 'SELECT * FROM stores WHERE id = ?', storeId) };
  }

  it('is a store even with nothing but the least: "Imported store", a draft of the kind every place is', async () => {
    const to = await empty();
    const { uniqueSlug } = slugs();
    const { storeId } = await importBundle(to.env, 'importer', { format: EXPORT_FORMAT, floors: [] }, uniqueSlug);
    expect(uniqueSlug.mock.calls).toEqual([['Imported store']]);
    expect(await one(to.env, 'SELECT * FROM stores WHERE id = ?', storeId)).toMatchObject({
      owner_id: 'importer', name: 'Imported store', slug: 'imported-store-copy', kind: 'store',
      address: '', description: '', phone: '', website: '', hours: '', logo_url: '', lat: null, lng: null,
      is_public: 0, directory: 0, views: 0,
    });
    for (const t of ['floors', 'categories', 'products', 'map_elements', 'product_locations', 'stock_levels']) expect(await count(to.env, `SELECT COUNT(*) AS n FROM ${t}`), t).toBe(0);
    to.close();
  });

  it('keeps of the store what a row holds, cut to it; a kind it does not know is a store; coordinates only as numbers', async () => {
    const odd = await imported({
      store: {
        name: `N${'a'.repeat(200)}`, address: `A${'a'.repeat(400)}`, description: `D${'a'.repeat(1200)}`, phone: `P${'a'.repeat(50)}`, website: `W${'a'.repeat(400)}`, hours: `H${'a'.repeat(400)}`,
        kind: 'spaceship', lat: '51.5', lng: 0, logo_url: 42,
      },
    });
    expect(odd.store).toMatchObject({
      name: `N${'a'.repeat(99)}`, address: `A${'a'.repeat(299)}`, description: `D${'a'.repeat(999)}`, phone: `P${'a'.repeat(39)}`, website: `W${'a'.repeat(299)}`, hours: `H${'a'.repeat(299)}`,
      kind: 'store', lat: null, lng: 0, logo_url: '', // a text is no coordinate — a nought is one — and no URL either
    });
    odd.to.close();

    const known = await imported({ store: { name: 'Reading Room', kind: 'library', lat: NaN, lng: -1.25 } });
    expect(known.store).toMatchObject({ kind: 'library', lat: null, lng: -1.25 });
    known.to.close();
  });

  it('gives a floor its name, level and size, or the next ones along', async () => {
    const { to, storeId } = await imported({ floors: [{}, { name: '', level: 'x', width_m: 'wide' }, { name: `M${'m'.repeat(100)}`, level: 5, width_m: 12.5, height_m: 8 }] });
    expect(await table(to.env, 'SELECT name, level, width_m, height_m FROM floors WHERE store_id = ? ORDER BY rowid', storeId)).toEqual([
      { name: 'Floor', level: 1, width_m: 40, height_m: 30 },
      { name: 'Floor', level: 2, width_m: 40, height_m: 30 }, // "x" is no level: it falls to its place in line
      { name: `M${'m'.repeat(79)}`, level: 5, width_m: 12.5, height_m: 8 },
    ]);
    to.close();
  });

  it('gives a category its name, and a colour only as #rrggbb', async () => {
    const { to, storeId } = await imported({ categories: [{}, { name: 'A', color: 'red' }, { name: 'B', color: '#AaBbCc', icon: `i${'i'.repeat(20)}` }] });
    expect(await table(to.env, 'SELECT name, color, icon FROM categories WHERE store_id = ? ORDER BY rowid', storeId)).toEqual([
      { name: 'Category', color: '#4f7d3f', icon: '' },
      { name: 'A', color: '#4f7d3f', icon: '' },
      { name: 'B', color: '#AaBbCc', icon: `i${'i'.repeat(15)}` },
    ]);
    to.close();
  });

  it('gives an item its fields or their emptiness, files it under a category by that category’s place in the bundle, and a price only as a non-negative number', async () => {
    const { to, storeId } = await imported({
      categories: [{ name: 'Dairy' }],
      products: [{}, { name: 'Milk', category: 0 }, { name: 'Bread', category: 9 }, { name: 'Cheese', category: 'x' }, { name: 'Butter', category: 1.5 }, { name: 'Eggs', price: -1 }, { name: 'Ham', price: '2.5' }, { name: 'Jam', price: 2.5 }],
    });
    const items = await table(
      to.env,
      'SELECT p.name, p.price, c.name AS category, p.brand, p.sku, p.barcode, p.description, p.image_url, p.image_crop_url, p.image_bytes, p.image_paid_by FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.store_id = ? ORDER BY p.rowid',
      storeId,
    );
    expect(items.map((p) => [p.name, p.category, p.price])).toEqual([
      ['Product', null, null], ['Milk', 'Dairy', null], ['Bread', null, null], // no ninth category
      ['Cheese', null, null], ['Butter', null, null], // "x" and 1.5 are no places
      ['Eggs', null, null], ['Ham', null, null], ['Jam', null, 2.5], // no negative price, no price in text
    ]);
    expect(items[0]).toMatchObject({ brand: '', sku: '', barcode: '', description: '', image_url: '', image_crop_url: '', image_bytes: 0, image_paid_by: '' });
    to.close();
  });

  it('keeps only the elements validateElement keeps; a pin naming one that was not kept is left on open floor', async () => {
    const { to } = await imported({
      elements: [
        { floor: 0, type: 'throne', shape: 'rect', geometry: rect }, // no such element
        { floor: 9, ...shelf({ label: 'Nowhere' }) }, // on no floor the bundle has
        shelf({ floor: 0, label: 'Kept', meta: { bays: 3 }, z_index: 7 }),
        { floor: 0, type: 'wall', shape: 'rect', geometry: '{"x":0,"y":0,"w":40,"h":0.2}', z_index: 2 }, // geometry as text is read
      ],
      products: [{ name: 'Milk' }, { name: 'Bread' }, { name: 'Rice' }, { name: 'Tea' }],
      locations: [
        { product: 0, floor: 0, x: 1, y: 1, shelf: 0 }, // the element that was not restored
        { product: 1, floor: 0, x: 1, y: 1, shelf: 1 }, // …the one on no floor
        { product: 2, floor: 0, x: 1, y: 1, shelf: 2, meta: { shelfId: 'some-old-store-shelf', pinW: 2 } }, // an old store's id is nobody's here
        { product: 3, floor: 0, x: 2, y: 2 }, // an older bundle's pin: neither shelf nor meta
      ],
    });
    const kept = await table(to.env, 'SELECT id, type, label, geometry, meta, z_index FROM map_elements ORDER BY z_index');
    expect(kept.map((e) => [e.type, e.label, JSON.parse(e.geometry as string), e.meta, e.z_index])).toEqual([
      ['wall', '', { x: 0, y: 0, w: 40, h: 0.2, rot: 0 }, '{}', 2],
      ['shelf', 'Kept', { x: 1, y: 1, w: 4, h: 1, rot: 0 }, '{"bays":3}', 7],
    ]);
    const metas = await table(to.env, 'SELECT p.name, l.meta FROM product_locations l JOIN products p ON p.id = l.product_id ORDER BY p.rowid');
    expect(metas.map((m) => [m.name, JSON.parse(m.meta as string)])).toEqual([
      ['Milk', {}], ['Bread', {}], ['Rice', { pinW: 2, shelfId: kept[1]!.id }], ['Tea', {}],
    ]);
    to.close();
  });

  it('sets a pin only where the item and the floor it names exist, and only on numbers', async () => {
    const { to } = await imported({
      floors: [{ name: 'Ground' }, { name: 'Upstairs' }],
      products: [{ name: 'Milk' }, { name: 'Bread' }],
      locations: [
        { product: 0, floor: 0, x: 1, y: 1, rot: 'x' }, // "x" is no turn: none
        { product: 9, floor: 0, x: 1, y: 1 }, { product: 0, floor: 9, x: 1, y: 1 }, // nobody's item; no floor the bundle has
        { product: '0', floor: 0, x: 1, y: 1 }, { product: 0.5, floor: 0, x: 1, y: 1 }, // a text is not an index, nor a fraction
        { product: 0, floor: 0, x: '1', y: 1 }, { product: 0, floor: 0, x: NaN, y: 1 }, { product: 0, floor: 0, y: 1 }, // a place is two numbers
        { product: 1, floor: 1, x: 3, y: 4, rot: 15 },
      ],
    });
    expect(await table(to.env, 'SELECT p.name, f.name AS floor, l.x, l.y, l.rot FROM product_locations l JOIN products p ON p.id = l.product_id JOIN floors f ON f.id = l.floor_id ORDER BY l.rowid')).toEqual([
      { name: 'Milk', floor: 'Ground', x: 1, y: 1, rot: 0 },
      { name: 'Bread', floor: 'Upstairs', x: 3, y: 4, rot: 15 },
    ]);
    to.close();
  });

  it("drops a pin's carried meta whole when it is too much for a row — never a cut through the JSON", async () => {
    const room = JSON.stringify({ junk: '' }).length;
    const { to } = await imported({
      products: [{ name: 'Fits' }, { name: 'Too much' }, { name: 'Shelf only' }],
      elements: [shelf({ floor: 0 })],
      locations: [
        { product: 0, floor: 0, x: 1, y: 1, meta: { junk: 'x'.repeat(2000 - room) } }, // exactly what a row holds
        { product: 1, floor: 0, x: 1, y: 1, meta: { junk: 'x'.repeat(2001 - room) } }, // one character more
        { product: 2, floor: 0, x: 1, y: 1, meta: { junk: 'x'.repeat(2001 - room) }, shelf: 0 }, // …with a shelf: the shelf is still the pin's
      ],
    });
    const [kept] = await table(to.env, 'SELECT id FROM map_elements');
    const metas = await table(to.env, 'SELECT p.name, l.meta FROM product_locations l JOIN products p ON p.id = l.product_id ORDER BY p.rowid');
    expect(metas.map((m) => [m.name, JSON.parse(m.meta as string)])).toEqual([
      ['Fits', { junk: 'x'.repeat(2000 - room) }],
      ['Too much', {}],
      ['Shelf only', { shelfId: kept!.id }],
    ]);
    to.close();
  });

  it('takes a count only as a number — of two for one item, the later — and a point to reorder at only as a number', async () => {
    const { to, storeId } = await imported({
      products: [{ name: 'Milk' }, { name: 'Bread' }],
      stock: [
        { product: 0, quantity: 5, reorder_point: 2 }, { product: 0, quantity: 8 }, { product: 0, quantity: 'x' },
        { product: 9, quantity: 1 }, { product: 1, quantity: 0, reorder_point: 'x' },
      ],
    });
    expect(await table(to.env, 'SELECT p.name, sl.quantity, sl.reorder_point FROM stock_levels sl JOIN products p ON p.id = sl.product_id WHERE p.store_id = ? ORDER BY p.rowid', storeId)).toEqual([
      { name: 'Milk', quantity: 8, reorder_point: 2 }, // the later count is the one kept; "x" is no count, and changes nothing
      { name: 'Bread', quantity: 0, reorder_point: null },
    ]);
    to.close();
  });

  it('stores an image by its bytes, under the extension they give it — never by what the file claims', async () => {
    const { to, storeId } = await imported({
      store: { name: 'Restored', logo_url: '/uploads/d.svg' }, // the logo is not metered
      floors: [{ name: 'Ground', background_url: '/uploads/a.jpg' }], // nor a floor's background
      products: [
        { name: 'Png as jpg', image_url: '/uploads/a.jpg', image_crop_url: '/uploads/c.png' }, // …nor a crop
        { name: 'Script as png', image_url: '/uploads/b.png' },
        { name: 'Avif as png', image_url: '/uploads/c.png' },
        { name: 'Line art', image_url: '/uploads/d.svg' },
        { name: 'Art with a script', image_url: '/uploads/e.svg' },
        { name: 'Not base64', image_url: '/uploads/f.png' },
        { name: 'Nothing at all', image_url: '/uploads/g.png' },
      ],
      media: [
        { path: '/uploads/a.jpg', ext: '.jpg', data: b64(PNG) },
        { path: '/uploads/b.png', ext: '.png', data: b64(new TextEncoder().encode('<script>alert(1)</script>xxxxx')) },
        { path: '/uploads/c.png', ext: '.png', data: b64(AVIF) },
        { path: '/uploads/d.svg', ext: '.svg', data: b64(LINE_ART_BYTES) },
        { path: '/uploads/e.svg', ext: '.svg', data: b64(NOT_LINE_ART_BYTES) },
        { path: '/uploads/f.png', ext: '.png', data: '%%% not base64 %%%' },
      ],
    });
    const stored = async (url: unknown) => (isUpload(url) ? new Uint8Array(await (await to.media.api.get(`uploads/${url.split('/').pop()}`))!.arrayBuffer()) : null);
    const items = await table(to.env, 'SELECT name, image_url, image_crop_url, image_bytes FROM products WHERE store_id = ? ORDER BY rowid', storeId);
    const byName = Object.fromEntries(items.map((p) => [p.name, p]));
    // not an image, not line art, not decodable, or not in the file at all: nothing is kept for it
    for (const name of ['Script as png', 'Art with a script', 'Not base64', 'Nothing at all']) expect(byName[name], name).toMatchObject({ image_url: '', image_bytes: 0 });
    // …and what is, under the extension its bytes give it
    expect(byName['Png as jpg']).toMatchObject({ image_url: expect.stringMatching(/\.png$/), image_bytes: PNG.length });
    expect(byName['Avif as png']).toMatchObject({ image_url: expect.stringMatching(/\.avif$/), image_bytes: AVIF.length });
    expect(byName['Line art']).toMatchObject({ image_url: expect.stringMatching(/\.svg$/), image_bytes: LINE_ART_BYTES.length });
    // the same bytes back, each — the logo, the background and the crop among them
    const urlOf = async (sql: string) => String((await one(to.env, sql))!.url);
    const held = async (url: string | undefined) => [...(await stored(url))!];
    expect(await held(byName['Png as jpg']!.image_url as string)).toEqual([...PNG]);
    expect(await held(byName['Avif as png']!.image_url as string)).toEqual([...AVIF]);
    expect(await held(byName['Line art']!.image_url as string)).toEqual([...LINE_ART_BYTES]);
    expect(await held(byName['Png as jpg']!.image_crop_url as string)).toEqual([...AVIF]);
    expect(await held(await urlOf('SELECT logo_url AS url FROM stores'))).toEqual([...LINE_ART_BYTES]);
    expect(await held(await urlOf('SELECT background_url AS url FROM floors'))).toEqual([...PNG]);
    // each image once, whatever points at it: a path's references all follow it to the one new address
    expect(to.media.put).toHaveLength(3);
    // …metered as uploads are: an item's own photo, to the importer
    expect(await to.meter()).toBe(PNG.length + AVIF.length + LINE_ART_BYTES.length);
    to.close();
  });

  it('a photo that could not be stored was never stored: the item keeps nothing of it, and its charge goes back', async () => {
    const to = await empty();
    // a bucket that takes nothing, as one whose day's budget is spent does not
    (to.env as { MEDIA: unknown }).MEDIA = { put: async () => { throw new Error('R2_DAILY_BUDGET_REACHED'); } };
    const { storeId } = await importBundle(
      to.env,
      'importer',
      bundle({ products: [{ name: 'Milk', image_url: '/uploads/a.png' }, { name: 'Bread' }], media: [{ path: '/uploads/a.png', ext: '.png', data: b64(PNG) }] }),
      slugs().uniqueSlug,
    );
    expect(await table(to.env, 'SELECT name, image_url, image_bytes, image_paid_by FROM products WHERE store_id = ? ORDER BY rowid', storeId)).toEqual([
      { name: 'Milk', image_url: '', image_bytes: 0, image_paid_by: '' },
      { name: 'Bread', image_url: '', image_bytes: 0, image_paid_by: '' },
    ]);
    expect(await to.meter()).toBe(0); // charged up front, before the bucket was asked — and given back
    expect(await to.stores()).toBe(1); // …and the rest of the store came in all the same
    to.close();
  });

  it('a write that fails before anything is imported: the error is thrown on as it was, and the photo charge goes back', async () => {
    const to = await empty();
    const real = to.env.DB;
    (to.env as { DB: unknown }).DB = { ...real, batch: () => Promise.reject(new Error('D1 is down')) };
    const thrown = await importBundle(
      to.env,
      'importer',
      bundle({ products: [{ name: 'Milk', image_url: '/uploads/a.png' }], media: [{ path: '/uploads/a.png', ext: '.png', data: b64(PNG) }] }),
      slugs().uniqueSlug,
    ).catch((err: unknown) => err);
    (to.env as { DB: unknown }).DB = real;
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(TransferError); // not a bundle the account cannot import: a fault, and the route's 500
    expect((thrown as Error).message).toBe('D1 is down');
    expect(await to.stores()).toBe(0);
    expect(await to.meter()).toBe(0);
    to.close();
  });
});
