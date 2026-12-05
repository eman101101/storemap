/**
 * The transfer bundle (storemap.export/1) over the real app, in process:
 * what an export carries, and what an import makes of it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { startApi, makeStore, fakeBucket, noNetwork, rows, JSONH, type Api, type Caller } from './helpers/api';
import { AVIF, LINE_ART_BYTES, NOT_LINE_ART_BYTES } from './helpers/images';

let api: Api;
let owner: Caller;
let other: Caller;

type Bundle = Record<string, any>;
/** A pin as the bundle carries it: its shelf is the element's INDEX. */
type Pin = { product: number; floor: number; x: number; y: number; rot: number; shelf: number | null; meta: Record<string, unknown> };
/** A pin as the editor reads it back. */
type PinRow = { product_id: string; floor_id: string; meta: string; shelfId: string | null };

const rect = (x: number, y: number, w: number, h: number) => ({ x, y, w, h, rot: 0 });
const shelf = (id: string, label: string) => ({ id, type: 'shelf', shape: 'rect', geometry: rect(1, 1, 4, 1), label, meta: '{}' });

/** A warehouse on two floors: three shelves and a wall, and two pins on the ground floor. */
async function source() {
  const { store, floorId } = await makeStore(owner, 'Depot 7', { kind: 'warehouse' });
  const { floor: upstairs } = await owner.post(`/api/stores/${store.id}/floors`, { name: 'Upstairs', level: 2 });
  const draw = (floor: string, elements: unknown[]) =>
    owner.fetch(`/api/floors/${floor}/elements`, { method: 'PUT', headers: JSONH, body: JSON.stringify({ elements }) });
  await draw(floorId, [shelf('shelf-a', 'Aisle 1'), shelf('shelf-b', 'Aisle 2'), { type: 'wall', shape: 'rect', geometry: rect(0, 0, 40, 0.2) }]);
  await draw(upstairs.id, [shelf('shelf-up', 'Mezzanine')]);
  const { product: milk } = await owner.post(`/api/stores/${store.id}/products`, { name: 'Milk' });
  const { product: bread } = await owner.post(`/api/stores/${store.id}/products`, { name: 'Bread' });
  // on the ground floor's second shelf, with a full planogram placement
  await owner.post(`/api/products/${milk.id}/locations`, {
    floor_id: floorId, x: 6, y: 6, shelfId: 'shelf-b', shelfLevel: 2, facingW: 0.4, pinW: 0.8, imgRot: 90, groupOnly: true,
  });
  // on open floor: a size of its own, no shelf
  await owner.post(`/api/products/${bread.id}/locations`, { floor_id: floorId, x: 9, y: 9, pinW: 1.5 });
  return { store, floorId, upstairs, milk, bread };
}

const exportOf = (store: { id: string }) => owner.json<Bundle>(`/api/stores/${store.id}/export`);
/** Everything an import wrote, as the importing account reads the store back. */
async function imported(bundle: unknown) {
  const { store } = await other.post<{ store: { id: string; kind: string } }>('/api/stores/import', bundle);
  const back = await other.json<Bundle>(`/api/stores/${store.id}/full`);
  const element = (label: string) => back.elements.find((e: { label: string }) => e.label === label) as { id: string; floor_id: string };
  return { store, back, element };
}

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  noNetwork();
  api = await startApi();
  owner = await api.signIn('owner');
  other = await api.signIn('other');
});
afterEach(() => {
  api.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('an export', () => {
  it('carries each pin with its shelf — by position in the bundle — and the rest of its meta', async () => {
    const { store } = await source();
    const bundle = await exportOf(store);
    expect(bundle.format).toBe('storemap.export/1');
    expect(bundle.store.kind).toBe('warehouse');
    expect(bundle.elements.map((e: { label: string }) => e.label)).toEqual(['Aisle 1', 'Aisle 2', '', 'Mezzanine']);
    // products are ordered by name: Bread is 0, Milk is 1
    expect(bundle.locations).toEqual([
      {
        product: 1, floor: 0, x: 6, y: 6, rot: 0, shelf: 1,
        meta: { shelf_level: 2, w: 0.4, pinW: 0.8, imgRot: 90, groupOnly: 1 },
      },
      { product: 0, floor: 0, x: 9, y: 9, rot: 0, shelf: null, meta: { pinW: 1.5 } },
    ]);
  });

  it('brings a pin whose shelf is gone back to open floor with the rest of what it had, and nothing of a meta that is no object', async () => {
    const { store, floorId, milk, bread } = await source();
    // a pin left pointing at a shelf that has since been deleted
    await owner.post(`/api/products/${milk.id}/locations`, { floor_id: floorId, x: 3, y: 4, shelfId: 'shelf-gone', shelfLevel: 1, pinW: 2 });
    /** A pin of `bread` at (x, 4) with its meta overwritten wholesale. */
    const pin = async (x: number, meta: string) => {
      const { location } = await owner.post(`/api/products/${bread.id}/locations`, { floor_id: floorId, x, y: 4, pinW: 2 });
      await api.env.DB.prepare('UPDATE product_locations SET meta = ? WHERE id = ?').bind(meta, location.id).run();
    };
    await pin(4, '[]'); // JSON, but no object
    await pin(5, 'null');
    // The schema's JSON index turns away anything that is not JSON at all; a row from before it could still say so.
    await api.env.DB.prepare('DROP INDEX idx_locations_shelf_window').run();
    await pin(6, 'not json');
    const { locations } = await exportOf(store);
    const at = (x: number) => locations.find((l: Pin) => l.x === x && l.y === 4);
    // the shelf is gone, so its level means nothing — but the pin keeps its own size (as the sandbox's bundle does)
    expect(at(3)).toMatchObject({ shelf: null, meta: { shelf_level: 1, pinW: 2 } });
    for (const x of [4, 5, 6]) expect(at(x), `pin at (${x}, 4)`).toMatchObject({ shelf: null, meta: {} });
  });
});

describe('an import', () => {
  it('puts each pin back on its shelf: meta.shelfId is the id the shelf was given HERE', async () => {
    const { store } = await source();
    const bundle = await exportOf(store);

    const first = await imported(bundle);
    expect(first.store.kind).toBe('warehouse');
    // ids are minted afresh: nothing of the old store's survives
    expect(first.back.elements.map((e: { id: string }) => e.id)).not.toContain('shelf-b');
    expect(first.element('Aisle 2').floor_id).toBe(first.back.floors[0].id);
    expect(first.element('Mezzanine').floor_id).toBe(first.back.floors[1].id);
    const pinOn = ({ back }: { back: Bundle }, productName: string): PinRow => {
      const product = back.products.find((p: { name: string }) => p.name === productName);
      return back.locations.find((l: PinRow) => l.product_id === product.id);
    };
    const milkPin = pinOn(first, 'Milk');
    expect(JSON.parse(milkPin.meta)).toEqual({
      shelf_level: 2, w: 0.4, pinW: 0.8, imgRot: 90, groupOnly: 1, shelfId: first.element('Aisle 2').id,
    });
    // …and the shelf the API reports for the pin is that one too
    expect(milkPin.shelfId).toBe(first.element('Aisle 2').id);
    expect(JSON.parse(pinOn(first, 'Bread').meta)).toEqual({ pinW: 1.5 });

    // a second copy of the same bundle gets ids of its own
    const second = await imported(bundle);
    expect(second.element('Aisle 2').id).not.toBe(first.element('Aisle 2').id);
    expect(JSON.parse(pinOn(second, 'Milk').meta).shelfId).toBe(second.element('Aisle 2').id);
    // the source is untouched
    expect((await owner.json<Bundle>(`/api/stores/${store.id}/full`)).locations).toHaveLength(2);
  });

  it('restores an older bundle, whose pins carry neither shelf nor meta, with an empty meta', async () => {
    const { store } = await imported({
      format: 'storemap.export/1',
      store: { name: 'Old' },
      floors: [{ name: 'Ground' }],
      products: [{ name: 'Milk' }],
      elements: [{ floor: 0, type: 'shelf', shape: 'rect', geometry: rect(1, 1, 4, 1) }],
      locations: [{ product: 0, floor: 0, x: 2, y: 3 }],
    });
    expect(await rows(api.env, 'SELECT l.meta FROM product_locations l JOIN products p ON p.id = l.product_id WHERE p.store_id = ?', store.id))
      .toEqual([{ meta: '{}' }]);
    expect(await rows(api.env, 'SELECT kind FROM stores WHERE id = ?', store.id)).toEqual([{ kind: 'store' }]);
  });

  it("takes a bundle as it finds it: a meta that is not an object is nothing, and a shelf it doesn't carry is no shelf", async () => {
    const { store } = await imported({
      format: 'storemap.export/1',
      store: { name: 'Odd', kind: 'spaceship' },
      floors: [{ name: 'Ground' }],
      products: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map((name) => ({ name })),
      // of three elements only the first survives: the second is no element, the third is on no floor
      elements: [
        { floor: 0, type: 'shelf', shape: 'rect', geometry: rect(1, 1, 4, 1), label: 'Kept' },
        { floor: 0, type: 'throne', shape: 'rect', geometry: rect(1, 1, 4, 1) },
        { floor: 9, type: 'shelf', shape: 'rect', geometry: rect(1, 1, 4, 1) },
      ],
      locations: [
        { product: 0, floor: 0, x: 1, y: 1, meta: 'wide', shelf: 0 }, // a string is not an object
        { product: 1, floor: 0, x: 1, y: 1, meta: [1, 2], shelf: null }, // nor is an array
        { product: 2, floor: 0, x: 1, y: 1, meta: { shelfId: 'shelf-old', pinW: 2 }, shelf: 0 }, // an old store's id is nobody's here
        { product: 3, floor: 0, x: 1, y: 1, meta: { shelfId: 'shelf-old', pinW: 2 } }, // …with no shelf behind it: dropped
        { product: 4, floor: 0, x: 1, y: 1, meta: { pinW: 3 }, shelf: 1 }, // names the element that was skipped
        { product: 5, floor: 0, x: 1, y: 1, meta: { pinW: 4 }, shelf: 2 }, // …the one on a floor the bundle lacks
        { product: 6, floor: 0, x: 1, y: 1, meta: { pinW: 5 }, shelf: -1 }, // …before the first
        { product: 7, floor: 0, x: 1, y: 1, meta: { pinW: 6 }, shelf: 0.5 }, // …between two
        { product: 8, floor: 0, x: 1, y: 1, meta: { junk: 'x'.repeat(5000) }, shelf: 0 }, // more than a row holds: dropped whole, the shelf kept
        { product: 9, floor: 0, x: 1, y: 1, meta: { junk: 'x'.repeat(5000) }, shelf: '0' }, // …and a shelf named as text is no shelf
      ],
    });
    const kept = (await rows(api.env, 'SELECT e.id FROM map_elements e JOIN floors f ON f.id = e.floor_id WHERE f.store_id = ?', store.id))[0].id;
    const metas = await rows(
      api.env,
      'SELECT p.name, l.meta FROM product_locations l JOIN products p ON p.id = l.product_id WHERE p.store_id = ? ORDER BY p.rowid',
      store.id
    );
    expect(metas.map((m) => [m.name, JSON.parse(m.meta)])).toEqual([
      ['a', { shelfId: kept }],
      ['b', {}],
      ['c', { pinW: 2, shelfId: kept }],
      ['d', { pinW: 2 }],
      ['e', { pinW: 3 }],
      ['f', { pinW: 4 }],
      ['g', { pinW: 5 }],
      ['h', { pinW: 6 }],
      ['i', { shelfId: kept }],
      ['j', {}],
    ]);
    // an unknown kind of place is a store
    expect(await rows(api.env, 'SELECT kind FROM stores WHERE id = ?', store.id)).toEqual([{ kind: 'store' }]);
  });

  it('stores the AVIF and the SVG line art a bundle brings, and passes over an SVG that is not line art like any non-image', async () => {
    const media = fakeBucket();
    (api.env as { MEDIA: unknown }).MEDIA = media.bucket;
    const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
    const { store, back } = await imported({
      format: 'storemap.export/1',
      store: { name: 'Traced Mart' },
      floors: [{ name: 'Ground' }],
      products: [
        { name: 'Photo', image_url: '/uploads/photo.avif' },
        { name: 'Logo', image_url: '/uploads/logo.svg' },
        { name: 'Not line art', image_url: '/uploads/evil.svg' },
        { name: 'Bare', image_url: '' },
      ],
      media: [
        { path: '/uploads/photo.avif', ext: '.avif', data: b64(AVIF) },
        { path: '/uploads/logo.svg', ext: '.svg', data: b64(LINE_ART_BYTES) },
        { path: '/uploads/evil.svg', ext: '.svg', data: b64(NOT_LINE_ART_BYTES) },
      ],
    });
    const photoOf = Object.fromEntries(back.products.map((p: { name: string; image_url: string }) => [p.name, p.image_url]));
    expect(photoOf.Photo).toMatch(/^\/uploads\/[0-9a-f-]+\.avif$/);
    expect(photoOf.Logo).toMatch(/^\/uploads\/[0-9a-f-]+\.svg$/);
    expect(photoOf['Not line art']).toBe(''); // not line art: never stored
    expect(photoOf.Bare).toBe('');
    // the two that were stored, under the extensions their bytes gave them — and only those two are metered
    expect(media.put.map((key) => key.slice(key.lastIndexOf('.'))).sort()).toEqual(['.avif', '.svg']);
    expect(await rows(api.env, 'SELECT p.name, p.image_bytes FROM products p WHERE p.store_id = ? ORDER BY p.name', store.id)).toEqual([
      { name: 'Bare', image_bytes: 0 },
      { name: 'Logo', image_bytes: LINE_ART_BYTES.length },
      { name: 'Not line art', image_bytes: 0 },
      { name: 'Photo', image_bytes: AVIF.length },
    ]);
  });
});
