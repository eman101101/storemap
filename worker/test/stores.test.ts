/**
 * Store routes over the real app (in process): who may do what, the caps the
 * store and floor fields share between create and update, and what deleting
 * or duplicating a store leaves behind.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { startApi, makeStore, addMember, noNetwork, fakeBucket, rows, JSONH, type Api, type Caller } from './helpers/api';

let api: Api;
let owner: Caller;

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  noNetwork();
  api = await startApi();
  owner = await api.signIn('owner');
});
afterEach(() => {
  api.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/* ---- who may do what: the statuses are the contract the editor relies on.
 * A caller without access gets the 404 a missing store gets — never a 403,
 * which would confirm that somebody else's store exists. ---- */

describe('store routes — who may do what', () => {
  it('answers a request without a session with 401, in JSON like every error', async () => {
    for (const [method, path] of [
      ['GET', '/api/stores/mine'],
      ['POST', '/api/stores'],
      ['POST', '/api/stores/import'],
      ['GET', '/api/stores/x/full'],
      ['PATCH', '/api/stores/x'],
      ['DELETE', '/api/stores/x'],
      ['POST', '/api/stores/x/floors'],
      ['POST', '/api/stores/x/duplicate'],
    ] as const) {
      const res = await api.anon.fetch(path, { method, headers: JSONH, body: method === 'GET' ? undefined : '{}' });
      expect(res.status, `${method} ${path}`).toBe(401);
      expect(res.headers.get('content-type'), `${method} ${path}`).toBe('application/json');
      expect(await res.json(), `${method} ${path}`).toEqual({ error: 'Authentication required' });
    }
  });

  it('gives a stranger the same 404 as a store that does not exist', async () => {
    const { store } = await makeStore(owner);
    const stranger = await api.signIn('stranger');
    for (const [method, path] of [
      ['GET', `/api/stores/${store.id}/full`],
      ['GET', `/api/stores/${store.id}/export`],
      ['PATCH', `/api/stores/${store.id}`],
      ['DELETE', `/api/stores/${store.id}`],
      ['POST', `/api/stores/${store.id}/floors`],
      ['POST', `/api/stores/${store.id}/duplicate`],
    ] as const) {
      const there = await stranger.fetch(path, { method, headers: JSONH, body: method === 'GET' ? undefined : '{}' });
      const nowhere = await stranger.fetch(path.replace(store.id, 'no-such-store'), { method, headers: JSONH, body: method === 'GET' ? undefined : '{}' });
      expect(there.status, `${method} ${path}`).toBe(404);
      expect(await there.json(), method).toEqual(await nowhere.json());
    }
    // …and a member who is not an owner or manager is told the same
    const viewer = await api.signIn('viewer');
    await addMember(api.env, store.id, 'viewer', 'viewer');
    expect((await viewer.fetch(`/api/stores/${store.id}/full`)).status).toBe(200); // a viewer may look
    const refused = await viewer.fetch(`/api/stores/${store.id}`, { method: 'PATCH', headers: JSONH, body: JSON.stringify({ name: 'Mine now' }) });
    expect(refused.status).toBe(404);
    expect(await refused.json()).toEqual({ error: 'Store not found' });
    expect((await owner.json(`/api/stores/${store.id}/full`)).store.name).toBe('Test Mart');
  });

  it('leaves deleting to the owner alone', async () => {
    const { store } = await makeStore(owner);
    const manager = await api.signIn('manager');
    await addMember(api.env, store.id, 'manager', 'manager');
    expect((await manager.patch(`/api/stores/${store.id}`, { name: 'Renamed by the manager' })).store.name).toBe('Renamed by the manager');
    expect((await manager.fetch(`/api/stores/${store.id}`, { method: 'DELETE' })).status).toBe(404);
    expect(await rows(api.env, 'SELECT id FROM stores WHERE id = ?', store.id)).toHaveLength(1);
  });

  it('answers a fault with a JSON 500, hardened like every other response', async () => {
    // the store listing fails, after the request has been recognised as signed in
    const counting = api.env.DB;
    (api.env as { DB: unknown }).DB = {
      prepare: (statement: string) => {
        if (statement.includes('FROM stores s')) throw new Error('D1 is down');
        return counting.prepare(statement);
      },
      batch: (statements: D1PreparedStatement[]) => counting.batch(statements),
    };
    const res = await owner.fetch('/api/stores/mine');
    (api.env as { DB: unknown }).DB = counting;
    expect(res.status).toBe(500);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(await res.json()).toEqual({ error: 'Internal Server Error' }); // not the fault itself
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(console.error).toHaveBeenCalled();
  });
});

/* ---- one field schema per resource: its POST and its PATCH cap alike ---- */

describe('store fields — capped the same on create and on update', () => {
  const CAPS = { name: 100, address: 300, description: 1000, phone: 40, website: 300, hours: 300 };
  const long = (n: number) => 'x'.repeat(n);
  const sizes = (store: Record<string, any>, caps: Record<string, number>) =>
    Object.fromEntries(Object.keys(caps).map((field) => [field, String(store[field]).length]));

  it('trims, then caps, each text field at its create-time cap', async () => {
    const sent = Object.fromEntries(Object.keys(CAPS).map((field) => [field, `  ${long(3000)}  `]));
    const { store } = await owner.post('/api/stores', sent);
    expect(sizes(store, CAPS)).toEqual(CAPS);

    const { store: updated } = await owner.patch(`/api/stores/${store.id}`, { ...sent, logo_url: long(3000) });
    expect(sizes(updated, CAPS)).toEqual(CAPS);
    expect(updated.logo_url.length).toBe(400); // the one field that only arrives after creation
  });

  it('refuses a field that is not text, instead of storing a null the table rejects', async () => {
    for (const method of ['POST', 'PATCH'] as const) {
      const path = method === 'POST' ? '/api/stores' : `/api/stores/${(await makeStore(owner)).store.id}`;
      const res = await owner.fetch(path, { method, headers: JSONH, body: JSON.stringify({ name: 'Fine', phone: 5551234 }) });
      expect(res.status, method).toBe(400);
      expect(await res.json(), method).toEqual({ error: 'Invalid value for phone' });
    }
  });

  it('still asks for a name, and takes only kinds it knows', async () => {
    expect(await owner.post('/api/stores', { name: '   ' })).toEqual({ error: 'Store name is required' });
    const { store } = await owner.post('/api/stores', { name: 'Depot', kind: 'warehouse' });
    expect(store.kind).toBe('warehouse');
    expect((await owner.post('/api/stores', { name: 'Odd', kind: 'spaceship' })).store.kind).toBe('store');
    expect(await owner.patch(`/api/stores/${store.id}`, { kind: 'spaceship' })).toEqual({ error: 'Invalid kind' });
    expect((await owner.patch(`/api/stores/${store.id}`, { kind: 'library' })).store.kind).toBe('library');
  });
});

describe('floor size — 1 to 500 m, however the floor comes in', () => {
  it('is refused outside that range on create, as it always was on resize', async () => {
    const { store, floorId } = await makeStore(owner);
    const create = (body: unknown) => owner.fetch(`/api/stores/${store.id}/floors`, { method: 'POST', headers: JSONH, body: JSON.stringify(body) });
    for (const method of ['create', 'resize'] as const) {
      const res = method === 'create' ? await create({ width_m: 5000 }) : await owner.fetch(`/api/floors/${floorId}`, { method: 'PATCH', headers: JSONH, body: JSON.stringify({ width_m: 5000 }) });
      expect(res.status, method).toBe(400);
      expect(await res.json(), method).toEqual({ error: 'width_m must be between 1 and 500 meters' });
      const zero = method === 'create' ? await create({ height_m: 0 }) : await owner.fetch(`/api/floors/${floorId}`, { method: 'PATCH', headers: JSONH, body: JSON.stringify({ height_m: 0 }) });
      expect(await zero.json(), method).toEqual({ error: 'height_m must be between 1 and 500 meters' });
    }
    const { floor } = await owner.post(`/api/stores/${store.id}/floors`, { width_m: 500, height_m: 1, level: 3, name: 'x'.repeat(200) });
    expect(floor).toMatchObject({ width_m: 500, height_m: 1, level: 3 });
    expect(floor.name.length).toBe(80); // the floor name cap, on create too
    expect(await rows(api.env, 'SELECT COUNT(*) AS n FROM floors WHERE store_id = ?', store.id)).toEqual([{ n: 2 }]); // nothing was written by the refused calls
  });

  it('keeps the defaults of a floor created without a size or a name', async () => {
    const { store } = await makeStore(owner);
    const { floor } = await owner.post(`/api/stores/${store.id}/floors`, {});
    expect(floor).toMatchObject({ name: 'Floor 2', level: 2, width_m: 40, height_m: 30 });
  });
});

/* ---- what deleting a store leaves behind ---- */

describe('deleting a store', () => {
  it('deletes its products’ cropped photos from R2 along with everything else it uploaded', async () => {
    const { store, floorId } = await makeStore(owner);
    const media = fakeBucket();
    (api.env as { MEDIA: unknown }).MEDIA = media.bucket;
    const product = (id: string, name: string, photo: string, crop: string) =>
      api.env.DB.prepare('INSERT INTO products (id, store_id, name, image_url, image_crop_url) VALUES (?, ?, ?, ?, ?)').bind(id, store.id, name, photo, crop).run();
    await product('p1', 'A', '/uploads/photo-1.jpg', '/uploads/crop-1.jpg');
    await product('p2', 'B', '', '/uploads/crop-2.png'); // a crop is all this one has
    await product('p3', 'C', 'https://cdn.example/x.png', ''); // an outside URL is not ours to delete
    await api.env.DB.prepare("UPDATE floors SET background_url = '/uploads/bg.png' WHERE id = ?").bind(floorId).run();
    await api.env.DB.prepare("UPDATE stores SET logo_url = '/uploads/logo.png' WHERE id = ?").bind(store.id).run();

    expect((await owner.fetch(`/api/stores/${store.id}`, { method: 'DELETE' })).status).toBe(200);

    expect(media.deleted.sort()).toEqual([
      'uploads/bg.png', 'uploads/crop-1.jpg', 'uploads/crop-2.png', 'uploads/logo.png', 'uploads/photo-1.jpg',
    ]);
  });
});

/* ---- duplicating a store ---- */

/** A store with a little of everything: three floors, elements on two of them, two categories, products with and without one, pins on several floors. */
async function populate(who: Caller) {
  const { store, floorId } = await makeStore(who, 'Original Mart');
  const basement = (await who.post(`/api/stores/${store.id}/floors`, { name: 'Basement', level: 0, width_m: 12.5, height_m: 8 })).floor;
  const upstairs = (await who.post(`/api/stores/${store.id}/floors`, { name: 'Upstairs', level: 3 })).floor;
  const shelf = (x: number, label: string) => ({ id: crypto.randomUUID(), type: 'shelf', shape: 'rect', geometry: { x, y: 2, w: 4, h: 0.6, rot: 0 }, label });
  for (const [floor, elements] of [
    [floorId, [shelf(5, 'A1'), { id: crypto.randomUUID(), type: 'entrance', shape: 'point', geometry: { x: 20, y: 19 } }]],
    [upstairs.id, [shelf(1, 'U1'), shelf(9, 'U2')]],
  ] as const) {
    expect((await who.fetch(`/api/floors/${floor}/elements`, { method: 'PUT', headers: JSONH, body: JSON.stringify({ elements }) })).status).toBe(200);
  }
  const dairy = (await who.post(`/api/stores/${store.id}/categories`, { name: 'Dairy', color: '#112233', icon: 'milk' })).category;
  await who.post(`/api/stores/${store.id}/categories`, { name: 'Snacks' });
  const products: string[] = [];
  for (const [name, categoryId, price] of [
    ['Milk 2%', dairy.id, 2.5], ['Oat Milk', dairy.id, 3.5], ['Choc Bar', null, 1], ['Bread', null, null],
  ] as const) {
    const { product } = await who.post(`/api/stores/${store.id}/products`, { name, category_id: categoryId, price, brand: 'Brand', sku: `SKU-${name}`, barcode: '4006381333931' });
    products.push(product.id);
  }
  const pin = (product: string, floor: string, x: number, y: number) =>
    who.fetch(`/api/products/${product}/locations`, { method: 'POST', headers: JSONH, body: JSON.stringify({ floor_id: floor, x, y, rot: 15, shelfId: null, pinW: 0.8 }) });
  await pin(products[0], floorId, 6, 6);
  await pin(products[0], basement.id, 1, 1); // the same product on a second floor
  await pin(products[2], upstairs.id, 2, 3);
  return { store, products };
}

describe('duplicating a store', () => {
  const same = (a: unknown[], b: unknown[], what: string) => expect(a, what).toEqual(b);

  it('writes rows identical to the original’s — every child pointing at its own clone', async () => {
    const { store, products } = await populate(owner);
    const { store: clone } = await owner.post(`/api/stores/${store.id}/duplicate`, {});
    expect(clone).not.toBe(store);
    const env = api.env;

    const floors = (id: string) => rows(env, 'SELECT * FROM floors WHERE store_id = ? ORDER BY level, rowid', id);
    const [srcFloors, copyFloors] = [await floors(store.id), await floors(clone.id)];
    expect(srcFloors.map((f) => [f.name, f.level, f.width_m, f.height_m, f.background_url])).toEqual([
      ['Basement', 0, 12.5, 8, ''], ['Main floor', 1, 40, 30, ''], ['Upstairs', 3, 40, 30, ''],
    ]);
    same(copyFloors.map((f) => [f.name, f.level, f.width_m, f.height_m, f.background_url]), srcFloors.map((f) => [f.name, f.level, f.width_m, f.height_m, f.background_url]), 'floors');
    const original = new Set(srcFloors.map((f) => f.id));
    expect(copyFloors.filter((f) => original.has(f.id))).toEqual([]); // the clone has fresh ids
    const floorOf = new Map(copyFloors.map((f, i) => [srcFloors[i].id, f.id]));

    for (let i = 0; i < srcFloors.length; i += 1) {
      const elements = (floor: string) => rows(env, 'SELECT type, shape, geometry, label, color, meta, z_index FROM map_elements WHERE floor_id = ? ORDER BY rowid', floor);
      same(await elements(floorOf.get(srcFloors[i].id)!), await elements(srcFloors[i].id), `elements of floor ${i}`);
    }

    const categories = (id: string) => rows(env, 'SELECT * FROM categories WHERE store_id = ? ORDER BY name, rowid', id);
    const [srcCats, copyCats] = [await categories(store.id), await categories(clone.id)];
    same(copyCats.map((c) => [c.name, c.color, c.icon]), srcCats.map((c) => [c.name, c.color, c.icon]), 'categories');
    const categoryOf = new Map(copyCats.map((c, i) => [srcCats[i].id, c.id]));

    const productsOf = (id: string) => rows(env, 'SELECT * FROM products WHERE store_id = ? ORDER BY name, rowid', id);
    const [srcProducts, copyProducts] = [await productsOf(store.id), await productsOf(clone.id)];
    same(
      copyProducts.map((p) => [p.name, p.brand, p.sku, p.barcode, p.description, p.price, p.image_url, p.image_crop_url, p.category_id]),
      srcProducts.map((p) => [p.name, p.brand, p.sku, p.barcode, p.description, p.price, p.image_url, p.image_crop_url, p.category_id && categoryOf.get(p.category_id)]),
      'products (their category pointing at the cloned category)'
    );
    const productOf = new Map(copyProducts.map((p, i) => [srcProducts[i].id, p.id]));

    const pins = (id: string) => rows(env, 'SELECT x, y, rot, meta, floor_id FROM product_locations WHERE product_id = ? ORDER BY rowid', id);
    for (const src of srcProducts) {
      same(
        (await pins(productOf.get(src.id)!)).map((l) => [l.x, l.y, l.rot, l.meta, l.floor_id]),
        (await pins(src.id)).map((l) => [l.x, l.y, l.rot, l.meta, floorOf.get(l.floor_id)]), // its floor, as the clone's floor
        `pins of ${src.name}`
      );
    }
    expect(await rows(env, 'SELECT COUNT(*) AS n FROM product_locations l JOIN products p ON p.id = l.product_id WHERE p.store_id = ?', clone.id)).toEqual([{ n: 3 }]);
    expect(products).toHaveLength(4);
  });

  it('re-points each pin at its shelf’s copy: the clone’s shelves have fresh ids, so a shelfId copied as it was named a shelf of the ORIGINAL', async () => {
    const { store, products } = await populate(owner);
    const env = api.env;
    const shelf = (await rows(env, "SELECT * FROM map_elements WHERE label = 'A1'"))[0];
    // a group pin on shelf A1, the way the editor places one
    const placed = await owner.fetch(`/api/products/${products[1]}/locations`, {
      method: 'POST', headers: JSONH, body: JSON.stringify({ floor_id: shelf.floor_id, x: 6, y: 2.3, shelfId: shelf.id, shelfLevel: 2, groupPin: true, pinW: 3 }),
    });
    expect(placed.status).toBe(201);

    const { store: clone } = await owner.post(`/api/stores/${store.id}/duplicate`, {});
    const copyShelf = (await rows(env, "SELECT id FROM map_elements WHERE label = 'A1' AND floor_id IN (SELECT id FROM floors WHERE store_id = ?)", clone.id))[0].id;
    expect(copyShelf).not.toBe(shelf.id);

    const onCopy = (await rows(env, 'SELECT meta FROM product_locations WHERE product_id IN (SELECT id FROM products WHERE store_id = ?)', clone.id))
      .map((l) => JSON.parse(l.meta) as Record<string, unknown>)
      .filter((m) => m.shelf_level === 2);
    expect(onCopy).toHaveLength(1);
    expect(onCopy[0].shelfId).toBe(copyShelf); // the pin is on the clone's own A1…
    expect(onCopy[0]).toMatchObject({ groupPin: 1, pinW: 3 }); // …and keeps the rest of what it carried
    // the original is untouched
    const [source] = await rows(env, 'SELECT meta FROM product_locations WHERE product_id = ? AND meta LIKE ?', products[1], '%shelf_level%');
    expect((JSON.parse(source.meta) as Record<string, unknown>).shelfId).toBe(shelf.id);
  });

  it('copies what kind of place the store is', async () => {
    const { store } = await makeStore(owner, 'Warehouse One', { kind: 'warehouse' });
    const { store: clone } = await owner.post(`/api/stores/${store.id}/duplicate`, {});
    expect(clone.kind).toBe('warehouse');
  });

  it('reads the store in a constant number of queries, however many floors and products it has', async () => {
    const small = (await makeStore(owner, 'Small Mart')).store;
    const big = (await populate(owner)).store;
    const duplicate = async (store: { id: string; slug: string }) => {
      const before = api.sql.length;
      await owner.post(`/api/stores/${store.id}/duplicate`, { name: `${store.slug}-copy` });
      return api.sql.slice(before);
    };
    const smallStatements = await duplicate(small);
    const bigStatements = await duplicate(big);
    // It used to be one query per floor and one per product. Now: the session
    // and role lookups, the slug check, one count of its products (for the
    // free plan's limits — which ask nothing more where no plan is for sale),
    // five bulk reads, one batch, the clone, and the audit entry that says
    // who made it.
    expect(bigStatements.length).toBe(smallStatements.length);
    expect(bigStatements.length).toBe(14);
    expect(bigStatements.filter((s) => s.startsWith('batch')).length).toBeGreaterThan(0);
    // …and the elements of all its floors really did come from ONE query
    expect(api.sql.filter((s) => s.startsWith('SELECT * FROM map_elements WHERE floor_id IN (SELECT')).length).toBeGreaterThan(0);
  });

  it('starts the clone as a draft, named after the original', async () => {
    const { store } = await makeStore(owner);
    await owner.patch(`/api/stores/${store.id}`, { is_public: true });
    const { store: clone } = await owner.post(`/api/stores/${store.id}/duplicate`, {});
    expect(clone).toMatchObject({ name: 'Test Mart (copy)', is_public: false, owner_id: 'owner', slug: 'test-mart-copy' });
  });
});
