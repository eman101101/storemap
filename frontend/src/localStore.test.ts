import { describe, expect, it, vi } from 'vitest';
import { LocalSession } from './localStore';
import type { PublicStorePayload } from './types';

const payload: PublicStorePayload = {
  store: {
    id: 'pub', name: 'Demo Mart', slug: 'demo-mart', address: '1 St', description: '', phone: '', website: '',
    hours: '', logo_url: '', plan: 'free', created_at: '', updated_at: '',
  },
  floors: [{ id: 'f1', store_id: 'pub', name: 'Ground', level: 0, width_m: 20, height_m: 10, background_url: '' }],
  categories: [{ id: 'c1', store_id: 'pub', name: 'Dairy', color: '#3b6fd4', icon: '' }],
  products: [
    { id: 'p1', store_id: 'pub', category_id: 'c1', name: 'Milk', brand: '', sku: '', barcode: '', description: '', price: 1.5, image_url: '', image_crop_url: '' },
    { id: 'p2', store_id: 'pub', category_id: null, name: 'Bread', brand: '', sku: '', barcode: '', description: '', price: null, image_url: '', image_crop_url: '' },
  ],
  locations: [{ id: 'l1', product_id: 'p1', floor_id: 'f1', x: 2, y: 3, rot: 0, meta: '{}' }],
  elements: [
    { id: 'e1', floor_id: 'f1', type: 'shelf', shape: 'rect', geometry: JSON.stringify({ x: 1, y: 1, w: 4, h: 1, rot: 0 }), label: 'Aisle 1', color: '', meta: '{}', z_index: 1 },
  ],
};

describe('LocalSession (no-account sandbox)', () => {
  it('blank() is an empty one-floor store the editor can open', async () => {
    const s = LocalSession.blank();
    const full = await s.storeFull();
    expect(full.floors).toHaveLength(1);
    expect(full.elements).toEqual([]);
    expect(full.store.is_public).toBe(false);
  });

  it('fromPublic() copies a live store and detaches it from the original', async () => {
    const s = LocalSession.fromPublic(payload);
    const full = await s.storeFull();
    expect(full.store.name).toBe('Demo Mart');
    expect(full.store.slug).toBe(''); // a copy, not the published store
    expect(full.elements.map((e) => e.label)).toEqual(['Aisle 1']);
    expect(full.products).toHaveLength(2);
    expect(full.locations).toHaveLength(1);
  });

  it('edits stay in memory: elements, pins, products, floors', async () => {
    const s = LocalSession.fromPublic(payload);
    await s.saveElements('f1', []);
    expect((await s.storeFull()).elements).toEqual([]);

    const { location } = await s.setProductLocation('p2', { floor_id: 'f1', x: 5, y: 5 });
    expect(location.product_id).toBe('p2');
    expect((await s.storeFull()).locations).toHaveLength(2);
    // a plain re-pin (no locationId) inserts a NEW facing — products can hold
    // several pins per floor; moving an existing pin passes its locationId
    await s.setProductLocation('p2', { floor_id: 'f1', x: 6, y: 6 });
    expect((await s.storeFull()).locations).toHaveLength(3);
    await s.setProductLocation('p2', { floor_id: 'f1', x: 7, y: 7, locationId: location.id });
    expect((await s.storeFull()).locations).toHaveLength(3);
    expect((await s.storeFull()).locations.find((l) => l.id === location.id)).toMatchObject({ x: 7, y: 7 });

    const { product } = await s.addProduct('x', { name: 'Eggs', category_id: 'c1' });
    expect((await s.storeFull()).products.map((p) => p.name)).toContain('Eggs');
    await s.deleteProduct(product.id);
    expect((await s.storeFull()).products.map((p) => p.name)).not.toContain('Eggs');

    const { floor } = await s.addFloor('x', { name: 'Upstairs' });
    expect(floor.level).toBe(1);
    await s.deleteFloor(floor.id);
    expect((await s.storeFull()).floors).toHaveLength(1);
  });

  it('server-only features refuse with a helpful message', async () => {
    const s = LocalSession.blank();
    await expect(s.deleteStore()).rejects.toThrow(/sign in/i);
    await expect(s.importCsv()).rejects.toThrow(/account/i);
    expect(await s.floorSnapshots()).toEqual({ snapshots: [] });
  });

  it('exports the server transfer-bundle shape with index-remapped references', async () => {
    const s = LocalSession.fromPublic(payload);
    const bundle = s.exportBundle();
    expect(bundle.format).toBe('storemap.export/1');
    expect(bundle.floors).toEqual([{ name: 'Ground', level: 0, width_m: 20, height_m: 10, background_url: '' }]);
    expect(bundle.categories).toEqual([{ name: 'Dairy', color: '#3b6fd4', icon: '' }]);
    expect(bundle.products[0]).toMatchObject({ name: 'Milk', category: 0 });
    expect(bundle.products[1]).toMatchObject({ name: 'Bread', category: null });
    expect(bundle.elements[0]).toMatchObject({ floor: 0, type: 'shelf', label: 'Aisle 1' });
    expect(bundle.locations).toEqual([{ product: 0, floor: 0, x: 2, y: 3, rot: 0, shelf: null, meta: {} }]);
    expect(bundle.media).toEqual([]);
  });

  it('a pin keeps its shelf through a round trip: the shelf travels as the bundle\'s own index', async () => {
    const s = LocalSession.fromPublic(payload);
    await s.setProductLocation('p1', { floor_id: 'f1', x: 2, y: 3, locationId: 'l1', shelfId: 'e1', shelfLevel: 2, facingW: 0.32, groupPin: true, pinW: 3, pinH: 0.3 });
    const bundle = s.exportBundle();
    // the pin's shelf is the bundle's index into elements — an id would point at nothing after import
    expect(bundle.locations[0]).toMatchObject({ shelf: 0, meta: { shelf_level: 2, w: 0.32, groupPin: true, pinW: 3, pinH: 0.3 } });
    expect(bundle.locations[0]!.meta).not.toHaveProperty('shelfId');

    const restored = LocalSession.blank();
    restored.importBundle(bundle);
    const back = await restored.storeFull();
    const shelf = back.elements.find((e) => e.label === 'Aisle 1')!;
    expect(shelf.id).not.toBe('e1'); // the elements were minted afresh…
    const meta = JSON.parse(back.locations[0]!.meta) as Record<string, unknown>;
    expect(meta.shelfId).toBe(shelf.id); // …and the pin was re-pointed at its new id
    expect(meta).toMatchObject({ shelf_level: 2, w: 0.32, groupPin: true, pinW: 3, pinH: 0.3 });
  });

  it('an older bundle (no shelf, no meta) restores its pins on open floor', async () => {
    const s = LocalSession.blank();
    s.importBundle({
      floors: [{ name: 'Ground' }],
      products: [{ name: 'Milk' }],
      elements: [{ floor: 0, type: 'shelf', shape: 'rect', geometry: '{"x":1,"y":1,"w":4,"h":1,"rot":0}' }],
      locations: [{ product: 0, floor: 0, x: 2, y: 3 }],
    });
    expect((await s.storeFull()).locations[0]!.meta).toBe('{}');
  });

  it('a hand-edited bundle gets the same pins here as on the server: a stale shelfId in the meta is dropped, the shelf index must be an integer, and oversized or non-object meta keeps nothing', async () => {
    const s = LocalSession.blank();
    s.importBundle({
      floors: [{ name: 'Ground' }],
      products: [{ name: 'Milk' }, { name: 'Bread' }, { name: 'Eggs' }, { name: 'Rice' }, { name: 'Tea' }],
      elements: [{ floor: 0, type: 'shelf', shape: 'rect', geometry: '{"x":1,"y":1,"w":4,"h":1,"rot":0}' }],
      locations: [
        // the shelf is some other store's id: never believed; the bundle's own index decides
        { product: 0, floor: 0, x: 2, y: 3, shelf: 0, meta: { shelfId: 'e1', shelf_level: 2 } },
        // no shelf in the bundle: the stale id goes, the rest stays
        { product: 1, floor: 0, x: 2, y: 3, meta: { shelfId: 'e1', w: 0.4 } },
        // a shelf that is not an integer index names no element
        { product: 2, floor: 0, x: 2, y: 3, shelf: '0', meta: { shelf_level: 1 } },
        // meta that is not an object
        { product: 3, floor: 0, x: 2, y: 3, shelf: 0, meta: [1, 2] },
        // more meta than a row may hold: dropped whole, never cut mid-JSON
        { product: 4, floor: 0, x: 2, y: 3, shelf: 0, meta: { note: 'x'.repeat(2500) } },
      ],
    });
    const metas = (await s.storeFull()).locations.map((l) => JSON.parse(l.meta) as Record<string, unknown>);
    const shelfId = (await s.storeFull()).elements[0]!.id;
    expect(metas[0]).toEqual({ shelf_level: 2, shelfId });
    expect(metas[1]).toEqual({ w: 0.4 });
    expect(metas[2]).toEqual({ shelf_level: 1 });
    expect(metas[3]).toEqual({ shelfId });
    expect(metas[4]).toEqual({ shelfId });
  });

  it('moving a pin follows the server\'s rules: no shelf in the request means open floor, and sizes are clamped', async () => {
    const s = LocalSession.fromPublic(payload);
    const { location } = await s.setProductLocation('p1', { floor_id: 'f1', x: 2, y: 3, shelfId: 'e1', shelfLevel: 1, pinW: 2, pinH: 0.2 });
    // dragged on within the shelf: the placement and the size come along
    const onShelf = await s.setProductLocation('p1', { floor_id: 'f1', x: 2.5, y: 3.2, locationId: location.id, shelfId: 'e1' });
    expect(JSON.parse(onShelf.location.meta)).toMatchObject({ shelfId: 'e1', shelf_level: 1, pinW: 2, pinH: 0.2 });
    // dragged onto open floor: the shelf is cleared (the editor sends no shelf for it)
    const off = await s.setProductLocation('p1', { floor_id: 'f1', x: 8, y: 8, locationId: location.id });
    expect(JSON.parse(off.location.meta)).not.toHaveProperty('shelfId');
    // the server's clamps: length up to 40 m, height up to 3 m, never under 0.05
    const huge = await s.setProductLocation('p1', { floor_id: 'f1', x: 2, y: 3, locationId: location.id, shelfId: 'e1', pinW: 99, pinH: 0 });
    expect(JSON.parse(huge.location.meta)).toMatchObject({ pinW: 40, pinH: 0.05 });
  });
});

describe('LocalSession device persistence', () => {
  it('flags persistFailed (and stops trying) when the device rejects the save', async () => {
    // this jsdom build ignores direct setItem stubbing — swap the whole storage
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('quota exceeded', 'QuotaExceededError');
      },
      removeItem: () => {},
    });
    try {
      const s = LocalSession.blank('quota-test');
      await s.addProduct('x', { name: 'Eggs' }); // commits trigger persist()
      expect(s.persistFailed).toBe(true);
      expect(s.canPersist).toBe(false);
      // later mutations are no-op persists that don't throw, and editing keeps working
      await s.updateStore('x', { name: 'Still editing' });
      expect((await s.storeFull()).store.name).toBe('Still editing');
      expect(s.persistFailed).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('loadSaved refuses snapshots from newer versions, accepts v1 and versionless', () => {
    const snap = LocalSession.fromPublic(payload).snapshot();
    expect(snap.v).toBe(1);
    localStorage.setItem('storemap.try.ver-newer', JSON.stringify({ ...snap, v: 2 }));
    expect(LocalSession.loadSaved('ver-newer')).toBeNull();
    localStorage.setItem('storemap.try.ver-v1', JSON.stringify(snap));
    expect(LocalSession.loadSaved('ver-v1')).not.toBeNull();
    const versionless = { ...snap, v: undefined }; // the original format had no version field
    localStorage.setItem('storemap.try.ver-none', JSON.stringify(versionless));
    expect(LocalSession.loadSaved('ver-none')).not.toBeNull();
  });

  it('a clone stamps the example it came from, and matchesSource says when it moved on', () => {
    const stamped = { ...payload, store: { ...payload.store, updated_at: '2026-11-20T10:00:00Z' } };
    const s = LocalSession.fromPublic(stamped, 'stale-test');
    expect(s.sourceUpdatedAt).toBe('2026-11-20T10:00:00Z');
    expect(s.matchesSource(stamped)).toBe(true);
    // the example was redesigned: a newer updated_at means the copy is stale
    const fresh = { ...payload, store: { ...payload.store, updated_at: '2026-11-28T10:00:00Z' } };
    expect(s.matchesSource(fresh)).toBe(false);
    // a copy with no stamp (made before examples were versioned) never matches
    expect(LocalSession.fromPublic({ ...stamped, store: { ...stamped.store, updated_at: '' } }).matchesSource(stamped)).toBe(false);
    expect(LocalSession.blank('blank-test').matchesSource(stamped)).toBe(false);
  });

  it('the stamp survives a save/load roundtrip, and older snapshots load as never-matching', () => {
    const stamped = { ...payload, store: { ...payload.store, updated_at: '2026-11-20T10:00:00Z' } };
    const s = LocalSession.fromPublic(stamped, 'roundtrip');
    s.persist();
    const raw = JSON.parse(localStorage.getItem('storemap.try.roundtrip') ?? '{}');
    expect(raw.sourceUpdatedAt).toBe('2026-11-20T10:00:00Z');
    const back = LocalSession.loadSaved('roundtrip');
    expect(back?.sourceUpdatedAt).toBe('2026-11-20T10:00:00Z');
    expect(back?.matchesSource(stamped)).toBe(true);
    // a snapshot written before the stamp existed: sourceUpdatedAt undefined —
    // loads fine (an old copy of an example is exactly the stale case)
    const legacy = JSON.parse(localStorage.getItem('storemap.try.roundtrip') ?? '{}');
    delete legacy.sourceUpdatedAt;
    localStorage.setItem('storemap.try.legacy', JSON.stringify(legacy));
    const old = LocalSession.loadSaved('legacy');
    expect(old?.sourceUpdatedAt).toBeNull();
    expect(old?.matchesSource(stamped)).toBe(false);
  });

  it('loadSaved ignores snapshots whose payload is not made of arrays', () => {
    const snap = LocalSession.fromPublic(payload).snapshot();
    localStorage.setItem('storemap.try.shape-bad', JSON.stringify({ ...snap, products: 'nope' }));
    expect(LocalSession.loadSaved('shape-bad')).toBeNull();
  });

  it('Add copy: a second setProductLocation (no locationId) yields a DISTINCT pin, not the original', async () => {
    const s = LocalSession.fromPublic(payload);
    const seedCount = (await s.storeFull()).locations.filter((l) => l.product_id === 'p1').length;
    const first = await s.setProductLocation('p1', { floor_id: 'f1', x: 2, y: 3, shelfId: 'e1', shelfLevel: 1, facingW: 0.32 });
    const second = await s.setProductLocation('p1', { floor_id: 'f1', x: 2.5, y: 3, shelfId: 'e1', shelfLevel: 1, facingW: 0.32 });
    expect(second.location.id).not.toBe(first.location.id);
    const locs = (await s.storeFull()).locations.filter((l) => l.product_id === 'p1');
    expect(locs).toHaveLength(seedCount + 2); // seed pin + copy 1 + copy 2, all real rows
    expect(new Set(locs.map((l) => l.id)).size).toBe(locs.length); // unique ids — no duplicate React keys
    // the seeded original is untouched at its own spot
    expect(locs.find((l) => l.id === 'l1')).toMatchObject({ x: 2, y: 3 });
    expect(locs.find((l) => l.id === first.location.id)).toMatchObject({ x: 2, y: 3 });
  });

  it('productImageCrop stores a variant and leaves the original photo alone', async () => {
    const s = LocalSession.fromPublic(payload);
    const file = new File(['crop-bytes'], 'crop.webp', { type: 'image/webp' });
    const { product } = await s.productImageCrop('p1', file);
    expect(product.image_crop_url).toContain('data:');
    expect(product.image_url).toBe(''); // original untouched
    await s.removeProductImageCrop('p1');
    const after = (await s.storeFull()).products.find((p) => p.id === 'p1');
    expect(after?.image_crop_url).toBe('');
  });
});
