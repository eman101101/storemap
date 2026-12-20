/**
 * Catalogue routes over the real app (in process): who may touch what, and
 * the field caps a product's and a category's create and update share.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { pinMetaJson } from '../src/routes/catalog';
import { startApi, makeStore, addMember, noNetwork, fakeBucket, rows, JSONH, type Api, type Caller } from './helpers/api';
import { AVIF, JPEG, LINE_ART_BYTES, NOT_LINE_ART_BYTES, REFUSED } from './helpers/images';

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

/** A store with one category and one product in it. */
async function catalogue(who: Caller) {
  const { store, floorId } = await makeStore(who);
  const { category } = await who.post(`/api/stores/${store.id}/categories`, { name: 'Dairy', color: '#112233', icon: 'milk' });
  const { product } = await who.post(`/api/stores/${store.id}/products`, { name: 'Milk 2%', category_id: category.id, price: 2.5 });
  return { store, floorId, category, product };
}

/* ---- who may touch what. Catalogue-capable is everyone but Layout (owner,
 * manager, stock): the gates answer 404, so no caller learns what exists. ---- */

describe('catalogue routes — who may do what', () => {
  it('answers a request without a session with 401, on every route', async () => {
    const { store, category, product, floorId } = await catalogue(owner);
    for (const [method, path] of [
      ['POST', `/api/stores/${store.id}/categories`],
      ['PATCH', `/api/categories/${category.id}`],
      ['DELETE', `/api/categories/${category.id}`],
      ['POST', `/api/stores/${store.id}/products`],
      ['POST', `/api/products/${product.id}/image`],
      ['DELETE', `/api/products/${product.id}/image`],
      ['POST', `/api/products/${product.id}/image-crop`],
      ['DELETE', `/api/products/${product.id}/image-crop`],
      ['PATCH', `/api/products/${product.id}`],
      ['DELETE', `/api/products/${product.id}`],
      ['POST', `/api/products/${product.id}/locations`],
      ['DELETE', '/api/locations/any'],
    ] as const) {
      const res = await api.anon.fetch(path, { method, headers: JSONH, body: method === 'DELETE' ? undefined : '{}' });
      expect(res.status, `${method} ${path}`).toBe(401);
      expect(await res.json(), `${method} ${path}`).toEqual({ error: 'Authentication required' });
    }
    expect(floorId).toBeTruthy();
  });

  it('tells a stranger the same as a missing row', async () => {
    const { store, category, product, floorId } = await catalogue(owner);
    const stranger = await api.signIn('stranger');
    const strangerFloor = (await makeStore(stranger, 'Elsewhere')).floorId;
    const cases: [string, string, unknown, string][] = [
      ['POST', `/api/stores/${store.id}/categories`, {}, 'Store not found'],
      ['POST', `/api/stores/${store.id}/products`, { name: 'X' }, 'Store not found'],
      ['PATCH', `/api/categories/${category.id}`, { name: 'X' }, 'Category not found'],
      ['DELETE', `/api/categories/${category.id}`, undefined, 'Category not found'],
      ['PATCH', `/api/products/${product.id}`, { name: 'X' }, 'Product not found'],
      ['DELETE', `/api/products/${product.id}`, undefined, 'Product not found'],
      ['DELETE', `/api/products/${product.id}/image`, undefined, 'Product not found'],
      ['POST', `/api/products/${product.id}/image-crop`, undefined, 'Product not found'],
      ['DELETE', `/api/products/${product.id}/image-crop`, undefined, 'Product not found'],
      ['POST', `/api/products/${product.id}/locations`, { floor_id: strangerFloor, x: 1, y: 1 }, 'Product not found'],
    ];
    for (const [method, path, body, error] of cases) {
      const res = await stranger.fetch(path, { method, headers: JSONH, body: body === undefined ? undefined : JSON.stringify(body) });
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(await res.json(), `${method} ${path}`).toEqual({ error });
    }
    // a pin is reached through its own id: same rule
    const { location } = await owner.post(`/api/products/${product.id}/locations`, { floor_id: floorId, x: 1, y: 1 });
    const deleted = await stranger.fetch(`/api/locations/${location.id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(404);
    expect(await deleted.json()).toEqual({ error: 'Location not found' });
    // a product may not be filed under another store's category, nor pinned on another store's floor
    expect(await owner.post(`/api/stores/${store.id}/products`, { name: 'X', category_id: 'no-such-category' })).toEqual({ error: 'Category not found' });
    expect(await owner.post(`/api/products/${product.id}/locations`, { floor_id: strangerFloor, x: 1, y: 1 })).toEqual({ error: 'Floor not found' });
  });

  it('gives Layout the map but not the catalogue, and Stock the other way round', async () => {
    const { store, floorId } = await makeStore(owner);
    const layout = await api.signIn('layout');
    const stock = await api.signIn('stock');
    await addMember(api.env, store.id, 'layout', 'layout');
    await addMember(api.env, store.id, 'stock', 'stock');
    const draw = (who: Caller) => who.fetch(`/api/floors/${floorId}/elements`, { method: 'PUT', headers: JSONH, body: JSON.stringify({ elements: [] }) });
    const addCategory = (who: Caller) => who.fetch(`/api/stores/${store.id}/categories`, { method: 'POST', headers: JSONH, body: JSON.stringify({ name: 'Snacks' }) });

    expect((await draw(layout)).status).toBe(200);
    expect((await addCategory(stock)).status).toBe(201);

    const stockDraws = await draw(stock);
    expect(stockDraws.status).toBe(404);
    expect(await stockDraws.json()).toEqual({ error: 'Floor not found' });
    const layoutAdds = await addCategory(layout);
    expect(layoutAdds.status).toBe(404); // a 404, never a 403: the store is not theirs to know about
    expect(await layoutAdds.json()).toEqual({ error: 'Store not found' });
    expect(await rows(api.env, 'SELECT name FROM categories WHERE store_id = ?', store.id)).toEqual([{ name: 'Snacks' }]);

    // a pin is the catalogue’s too: Stock takes one off, Layout is told nothing is there — as it is of the
    // product itself, which it may not change row by row either
    const { product } = await owner.post(`/api/stores/${store.id}/products`, { name: 'Milk' });
    const layoutEdits = await layout.fetch(`/api/products/${product.id}`, { method: 'PATCH', headers: JSONH, body: JSON.stringify({ name: 'X' }) });
    expect(layoutEdits.status).toBe(404);
    expect(await layoutEdits.json()).toEqual({ error: 'Product not found' });
    expect((await stock.patch(`/api/products/${product.id}`, { name: 'Buttermilk' })).product.name).toBe('Buttermilk');
    const { location } = await owner.post(`/api/products/${product.id}/locations`, { floor_id: floorId, x: 1, y: 1 });
    const takeOff = (who: Caller) => who.fetch(`/api/locations/${location.id}`, { method: 'DELETE' });
    const layoutTakes = await takeOff(layout);
    expect(layoutTakes.status).toBe(404);
    expect(await layoutTakes.json()).toEqual({ error: 'Location not found' });
    expect((await takeOff(stock)).status).toBe(200);
  });
});

/* ---- one field schema per resource: its POST and its PATCH cap alike ---- */

describe('product fields — capped the same on create and on update', () => {
  const CAPS = { name: 200, brand: 100, sku: 60, barcode: 60, description: 1000, image_url: 400 };
  const long = (n: number) => 'x'.repeat(n);
  const sizes = (product: Record<string, any>) => Object.fromEntries(Object.keys(CAPS).map((field) => [field, String(product[field]).length]));

  it('trims, then caps, each text field at its create-time cap', async () => {
    const { store } = await makeStore(owner);
    const sent = Object.fromEntries(Object.keys(CAPS).map((field) => [field, ` ${long(2000)} `]));
    const { product } = await owner.post(`/api/stores/${store.id}/products`, sent);
    expect(sizes(product)).toEqual(CAPS);

    // this used to write all five optional fields at 1000 characters
    const { product: updated } = await owner.patch(`/api/products/${product.id}`, sent);
    expect(sizes(updated)).toEqual(CAPS);
    const stored = await rows(api.env, 'SELECT * FROM products WHERE id = ?', product.id);
    expect(stored[0].sku.length).toBe(60);
    expect(stored[0].brand.length).toBe(100);
  });

  it('takes a price that is a positive number, and nothing else', async () => {
    const { store } = await makeStore(owner);
    for (const price of [-1, 'abc', {}]) {
      const res = await owner.fetch(`/api/stores/${store.id}/products`, { method: 'POST', headers: JSONH, body: JSON.stringify({ name: 'X', price }) });
      expect(res.status, String(price)).toBe(400);
      expect(await res.json(), String(price)).toEqual({ error: 'Invalid price' });
    }
    const { product } = await owner.post(`/api/stores/${store.id}/products`, { name: 'X', price: '2.50' });
    expect(product.price).toBe(2.5);
    expect((await owner.patch(`/api/products/${product.id}`, { price: null })).product.price).toBeNull();
    expect((await owner.patch(`/api/products/${product.id}`, { price: '' })).product.price).toBeNull();
    expect(await owner.patch(`/api/products/${product.id}`, { price: -0.5 })).toEqual({ error: 'Invalid price' });
  });

  it('still asks for a name, and refuses a text field that is not text', async () => {
    const { store, product } = await catalogue(owner);
    expect(await owner.post(`/api/stores/${store.id}/products`, { name: '' })).toEqual({ error: 'Product name is required' });
    expect(await owner.patch(`/api/products/${product.id}`, { name: '  ' })).toEqual({ error: 'Product name is required' });
    // used to be stored as a null the table refuses (a 500)
    expect(await owner.patch(`/api/products/${product.id}`, { brand: 42 })).toEqual({ error: 'Invalid value for brand' });
    expect((await owner.patch(`/api/products/${product.id}`, { brand: '  Dairy Co  ' })).product.brand).toBe('Dairy Co');
  });
});

/* ---- a product photo: the gate answers 400 with the reason ---- */

describe('a product photo', () => {
  it('is refused, with the reason, when it is not an image type, is empty, or is not what it claims to be', async () => {
    const { product } = await catalogue(owner);
    const upload = async (bytes: Uint8Array, type: string) => {
      const res = await owner.fetch(`/api/products/${product.id}/image`, { method: 'POST', headers: { 'content-type': type }, body: bytes as unknown as BodyInit });
      return { status: res.status, body: await res.json() };
    };
    const notAnImage = new TextEncoder().encode('<script>alert(1)</script>xxxx');
    expect(await upload(notAnImage, 'text/html')).toEqual({ status: 400, body: { error: 'Only PNG, JPEG, WebP, AVIF or SVG line-art images are accepted' } });
    expect(await upload(new Uint8Array(), 'image/png')).toEqual({ status: 400, body: { error: 'Empty upload' } });
    expect(await upload(notAnImage, 'image/png')).toEqual({ status: 400, body: { error: 'File content does not match its image type' } });
    // a crop needs a photo to cut from
    const crop = await owner.fetch(`/api/products/${product.id}/image-crop`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: notAnImage as unknown as BodyInit });
    expect({ status: crop.status, body: await crop.json() }).toEqual({ status: 400, body: { error: 'Add the product photo first — the crop is cut from it' } });
    // nothing was kept
    expect((await rows(api.env, 'SELECT image_url, image_crop_url FROM products WHERE id = ?', product.id))[0]).toMatchObject({ image_url: '', image_crop_url: '' });
  });

  it('takes an AVIF and SVG line art like any photo; an SVG that is not line art is refused, and keeps nothing', async () => {
    const media = fakeBucket();
    (api.env as { MEDIA: unknown }).MEDIA = media.bucket;
    const { product } = await catalogue(owner);
    /** A photo upload's answer: the stored url with the product, or the reason it was refused. */
    type Answer = { status: number; body: { url: string; error?: string; product: { image_url: string } } };
    const upload = async (bytes: Uint8Array, type: string): Promise<Answer> => {
      const res = await owner.fetch(`/api/products/${product.id}/image`, { method: 'POST', headers: { 'content-type': type }, body: bytes as unknown as BodyInit });
      return { status: res.status, body: (await res.json()) as Answer['body'] };
    };

    const photo = await upload(AVIF, 'image/avif');
    expect(photo.status).toBe(200);
    expect(photo.body.url).toMatch(/^\/uploads\/[0-9a-f-]+\.avif$/);
    expect(photo.body.product.image_url).toBe(photo.body.url);

    const art = await upload(LINE_ART_BYTES, 'image/svg+xml');
    expect(art.status).toBe(200);
    expect(art.body.url).toMatch(/^\/uploads\/[0-9a-f-]+\.svg$/);
    // the photo it replaced is gone
    expect(media.deleted).toEqual([`uploads/${photo.body.url.split('/').pop()}`]);

    // an SVG that is not line art is refused for what it holds, with a reason of its own
    expect(await upload(NOT_LINE_ART_BYTES, 'image/svg+xml')).toEqual({ status: 400, body: { error: REFUSED.svg } });
    expect(await upload(JPEG, 'image/avif')).toEqual({ status: 400, body: { error: REFUSED.mismatch } });
    // the product still carries the line art, by its own size, and nothing else was kept
    expect((await rows(api.env, 'SELECT image_url, image_bytes FROM products WHERE id = ?', product.id))[0]).toEqual({ image_url: art.body.url, image_bytes: LINE_ART_BYTES.length });
    expect(media.put.map((key) => key.slice(key.lastIndexOf('.')))).toEqual(['.avif', '.svg']);
  });
});

describe('category fields — capped the same on create and on update', () => {
  it('caps the name at 60 and the icon at 16, and keeps the hex rule on colour', async () => {
    const { store } = await makeStore(owner);
    const long = (n: number) => 'y'.repeat(n);
    const { category } = await owner.post(`/api/stores/${store.id}/categories`, { name: long(200), icon: long(100), color: '#aabbcc' });
    expect(category.name.length).toBe(60);
    expect(category.icon.length).toBe(16);
    const { category: updated } = await owner.patch(`/api/categories/${category.id}`, { name: long(200), icon: long(100) });
    expect(updated.name.length).toBe(60);
    expect(updated.icon.length).toBe(16);
    expect(await owner.patch(`/api/categories/${category.id}`, { color: 'red' })).toEqual({ error: 'Color must be a hex value' });
    expect(await owner.patch(`/api/categories/${category.id}`, { name: '' })).toEqual({ error: 'Category name is required' });
  });
});

/* ---- a pin keeps the meta that says which shelf it is on ---- */

describe('pins', () => {
  it('store their shelf, size and flags in meta, and expose the shelf on top', async () => {
    const { store, floorId } = await makeStore(owner);
    const { product } = await owner.post(`/api/stores/${store.id}/products`, { name: 'Milk' });
    const { location } = await owner.post(`/api/products/${product.id}/locations`, {
      floor_id: floorId, x: 6, y: 6, shelfId: 'shelf-1', shelfLevel: 2, facingW: 0.4, pinW: 0.8, imgRot: 90, groupOnly: true,
    });
    expect(JSON.parse(location.meta)).toEqual({ shelfId: 'shelf-1', shelf_level: 2, w: 0.4, pinW: 0.8, imgRot: 90, groupOnly: 1 });
    expect(location.shelfId).toBe('shelf-1');
    expect(pinMetaJson({ pinW: 99 })).toBe(JSON.stringify({ pinW: 40 }));
  });

  it('are the store’s own to place, move and take off — and each of those stamps the store as changed', async () => {
    const { store, floorId } = await makeStore(owner);
    const { product } = await owner.post(`/api/stores/${store.id}/products`, { name: 'Milk' });
    const stale = '2000-01-01 00:00:00';
    const stamp = async () =>
      String((await api.env.DB.prepare('SELECT updated_at FROM stores WHERE id = ?').bind(store.id).first<{ updated_at: string }>())!.updated_at);
    const age = () => api.env.DB.prepare('UPDATE stores SET updated_at = ? WHERE id = ?').bind(stale, store.id).run();

    // this used to answer 404 to the owner as readily as to a stranger: the row came back without its store,
    // so nothing on the site could take a facing off. A pin is a change shoppers see, so the map’s cached
    // copy goes with each of the three, as it does for a product.
    await age();
    const { location } = await owner.post(`/api/products/${product.id}/locations`, { floor_id: floorId, x: 6, y: 6 });
    expect((await stamp()) > stale, 'placed').toBe(true);
    await age();
    await owner.post(`/api/products/${product.id}/locations`, { floor_id: floorId, x: 7, y: 6, locationId: location.id });
    expect((await stamp()) > stale, 'moved').toBe(true);
    await age();
    const taken = await owner.fetch(`/api/locations/${location.id}`, { method: 'DELETE' });
    expect(taken.status).toBe(200);
    expect(await taken.json()).toEqual({ ok: true });
    expect((await stamp()) > stale, 'taken off').toBe(true);
    expect(await rows(api.env, 'SELECT id FROM product_locations WHERE product_id = ?', product.id)).toEqual([]);
    const gone = await owner.fetch(`/api/locations/${location.id}`, { method: 'DELETE' });
    expect(gone.status).toBe(404);
    expect(await gone.json()).toEqual({ error: 'Location not found' });
  });
});
