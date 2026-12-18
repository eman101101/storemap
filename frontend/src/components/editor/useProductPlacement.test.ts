/** Placing products in the editor: the Add-item-group tool, creating a group
 *  on a shelf, and dropping an existing product onto one. */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, beforeAll, afterAll } from 'vitest';
import type { EditorApi, LocalSession } from '../../localStore';
import type { ElementBase } from '../../types';
import { GROUP_FACING_W } from '../../lib/itemGroups';
import type { Category, Floor, MapElement, Product, ProductLocation, Store } from '../../types';
import type { GroupItemDraft } from '../GroupCreatorModal';
import type { ChangeElements } from './shared';
import { usePinStore } from './usePinStore';
import { useProductPlacement } from './useProductPlacement';

// A14: prices and stock are off for now (lib/features.ts). This file is a test of
// them, so they are turned on for this file by name — the off state has its own tests.
import { FEATURES } from '../../lib/features';

beforeAll(() => {
  FEATURES.price = true;
  FEATURES.stock = true;
});
afterAll(() => {
  FEATURES.price = false;
  FEATURES.stock = false;
});

const floor: Floor = { id: 'f1', store_id: 's1', name: 'Ground', level: 0, width_m: 20, height_m: 10, background_url: '' };
/** A rect shelf `x` metres along, 4 m long and 1 m deep, on y 2–3. */
const shelf = (id: string, x: number, extra: Partial<ElementBase> = {}): MapElement => ({
  id, floor_id: 'f1', type: 'shelf', shape: 'rect', geom: { x, y: 2, w: 4, h: 1, rot: 0 }, label: '', color: '', meta: '{}', z_index: 1, ...extra,
});
const A = shelf('A', 0);
const B = shelf('B', 10);
const store: Store = {
  id: 's1', owner_id: 'u1', name: 'Shop', slug: 'shop', address: '', description: '', phone: '', website: '', hours: '', logo_url: '',
  is_public: false, plan: 'free', created_at: '', updated_at: '',
};
const categories: Category[] = [{ id: 'c1', store_id: 's1', name: 'Dairy', color: '#3b6fd4', icon: '' }];
const product = (id: string, name: string, categoryId: string | null = 'c1'): Product => ({
  id, store_id: 's1', category_id: categoryId, name, brand: '', sku: '', barcode: '', description: '', price: 1.5, image_url: '', image_crop_url: '',
});
const milk = product('p1', 'Milk');
const bread = product('p2', 'Bread');
const eggs = product('p3', 'Eggs');
const loc = (id: string, productId: string, x: number, y: number, meta = '{}'): ProductLocation => ({
  id, product_id: productId, floor_id: 'f1', x, y, rot: 0, meta,
});
const draft = (name: string, extra: Partial<GroupItemDraft> = {}): GroupItemDraft => ({ name, category_id: 'c1', price: '', ...extra });

function setup(opts: { elements?: MapElement[]; tryMode?: boolean } = {}) {
  const elements = opts.elements ?? [A, B];
  let seq = 0;
  const apix = {
    // answers with the row the editor sent, as the server does
    setProductLocation: vi.fn(async (productId: string, body: Record<string, unknown>) => ({
      location: loc(
        (body.locationId as string | undefined) ?? `new-${++seq}`, productId, body.x as number, body.y as number,
        JSON.stringify({ shelfId: body.shelfId, shelf_level: body.shelfLevel, w: body.facingW, groupPin: body.groupPin, groupOnly: body.groupOnly }),
      ),
    })),
    addProduct: vi.fn(async (_storeId: string, body: { name: string; category_id?: string | null; price?: number | null }) => ({
      product: { ...product(`np-${++seq}`, body.name, body.category_id ?? null), price: body.price ?? null },
    })),
  };
  const changeElements = vi.fn<ChangeElements>();
  const setTool = vi.fn();
  const selectPin = vi.fn();
  const setProducts = vi.fn();
  const session = { logAction: vi.fn() };
  const { result } = renderHook(() => {
    const pins = usePinStore({ apix: apix as unknown as EditorApi, floor, floorElements: elements });
    const placement = useProductPlacement({
      apix: apix as unknown as EditorApi, session: session as unknown as LocalSession, tryMode: !!opts.tryMode,
      store, floor, floorElements: elements, products: [milk, bread, eggs], categories, setProducts,
      changeElements, setTool, selectPin, pins,
    });
    return { pins, placement };
  });
  const bodies = () => apix.setProductLocation.mock.calls.map(([, body]) => body as Record<string, unknown>);
  /** choose a product, let the editor re-render, click the map */
  const place = async (id: string, p: { x: number; y: number }, targetShelfId?: string | null) => {
    act(() => result.current.placement.setPlaceProductId(id));
    await act(async () => {
      await result.current.placement.placeProduct(p, targetShelfId);
    });
  };
  const load = (rows: ProductLocation[]) => {
    const { pins } = result.current;
    act(() => {
      pins.setLocations(rows);
      pins.deriveOwners(rows, elements);
    });
  };
  return { result, apix, changeElements, setTool, selectPin, setProducts, session, bodies, place, load };
}

beforeEach(() => {
  vi.useFakeTimers(); // flashHint's timer
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useProductPlacement — the Add-item-group tool with nothing chosen', () => {
  it('group mode: the click names a shelf, and the group creator opens for it', async () => {
    const { result } = setup();
    await act(async () => result.current.placement.placeProduct({ x: 1, y: 2.5 }));
    expect(result.current.placement.groupCreatorFor).toBe('A');
    // a group hovered while placing wins over the bare click point
    await act(async () => result.current.placement.placeProduct({ x: 8, y: 8 }, 'B'));
    expect(result.current.placement.groupCreatorFor).toBe('B');
  });

  it('group mode on open floor: a hint, and no creator', async () => {
    const { result } = setup();
    await act(async () => result.current.placement.placeProduct({ x: 8, y: 8 }));
    expect(result.current.placement.groupCreatorFor).toBeNull();
    expect(result.current.placement.hintFlash).toMatch(/pick a shelf/i);
  });

  it('single mode: the new-item form opens at that spot, on that shelf — and the tool goes back to select', async () => {
    const { result, setTool } = setup();
    act(() => result.current.placement.setAddMode('single'));
    await act(async () => result.current.placement.placeProduct({ x: 1, y: 2.5 }));
    expect(result.current.placement.newItemAt).toEqual({ x: 1, y: 2.5, shelfId: 'A' });
    expect(setTool).toHaveBeenLastCalledWith('select');
    // on open floor the item is a free pin: no shelf is invented for it
    await act(async () => result.current.placement.placeProduct({ x: 8, y: 8 }));
    expect(result.current.placement.newItemAt).toEqual({ x: 8, y: 8, shelfId: undefined });
  });
});

describe('useProductPlacement — placing a chosen product', () => {
  it("the shelf's first facing is the group's map pin; a later one is planogram-only", async () => {
    const { result, apix, setTool, bodies, place } = setup();
    await place('p1', { x: 1, y: 2.5 });
    expect(apix.setProductLocation).toHaveBeenLastCalledWith('p1', {
      floor_id: 'f1', x: 1, y: 2.5, locationId: undefined, shelfId: 'A', groupPin: true, pinW: 3, pinH: 0.3,
    });
    expect(result.current.pins.locations).toHaveLength(1);
    expect(result.current.pins.ownerOf(result.current.pins.locations[0])).toBe('A');
    expect(result.current.placement.placeProductId).toBeNull();
    expect(setTool).toHaveBeenLastCalledWith('select');

    await place('p2', { x: 1.5, y: 2.5 });
    const later = bodies()[1];
    expect(later).toMatchObject({ shelfId: 'A', groupOnly: true });
    expect(later).not.toHaveProperty('groupPin');
  });

  it('on open floor the item is a plain pin — no group role at all', async () => {
    const { result, place, bodies } = setup();
    await place('p3', { x: 8, y: 8 });
    const free = bodies()[0];
    expect(free).toMatchObject({ floor_id: 'f1', x: 8, y: 8 });
    expect(free.shelfId).toBeUndefined();
    expect(free).not.toHaveProperty('groupPin');
    expect(free).not.toHaveProperty('groupOnly');
    expect(result.current.pins.ownerOf(result.current.pins.locations[0])).toBeNull();
  });

  it('re-placing a product moves its pin — it never grows a second one', async () => {
    const { result, apix, place, load } = setup();
    const existing = loc('l1', 'p1', 1, 2.5, JSON.stringify({ shelfId: 'A' }));
    load([existing]);

    await place('p1', { x: 11, y: 2.5 });
    expect(apix.setProductLocation).toHaveBeenLastCalledWith('p1', expect.objectContaining({ locationId: 'l1', shelfId: 'B' }));
    const mine = result.current.pins.locations.filter((l) => l.product_id === 'p1');
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ x: 11, y: 2.5 });
    expect(result.current.pins.ownerOf(mine[0])).toBe('B');
  });

  it('the pin queue keeps going until it is empty, then returns to select', async () => {
    const { result, setTool } = setup();
    act(() => {
      result.current.placement.setPinQueue(['p1', 'p2']);
      result.current.placement.setPlaceProductId('p1');
    });
    await act(async () => result.current.placement.placeProduct({ x: 8, y: 8 }));
    expect(result.current.placement.placeProductId).toBe('p2');
    expect(setTool).not.toHaveBeenCalled();

    await act(async () => result.current.placement.placeProduct({ x: 8.5, y: 8 }));
    expect(result.current.placement.placeProductId).toBeNull();
    expect(result.current.placement.pinQueue).toEqual([]);
    expect(setTool).toHaveBeenCalledWith('select');
  });

  it("in the sandbox every placement is written to the device's save log", async () => {
    const { place, session } = setup({ tryMode: true });
    await place('p1', { x: 8, y: 8 });
    expect(session.logAction).toHaveBeenCalledWith('pin product');
  });
});

describe('useProductPlacement — creating a group on a shelf', () => {
  const create = async (h: ReturnType<typeof setup>, items: GroupItemDraft[], on: MapElement = A) => {
    await act(async () => {
      await h.result.current.placement.createGroupOnShelf(on, 'Chips', items);
    });
  };

  it('creates the new items, reuses the catalogue ones, and gives every item one facing along the bottom row', async () => {
    const h = setup();
    await create(h, [draft('Salt'), draft('Vinegar', { price: '2.5' }), draft('Milk', { productId: 'p1' })]);

    expect(h.apix.addProduct).toHaveBeenCalledTimes(2);
    expect(h.apix.addProduct).toHaveBeenNthCalledWith(1, 's1', expect.objectContaining({ name: 'Salt' }));
    expect(h.apix.addProduct).toHaveBeenNthCalledWith(2, 's1', expect.objectContaining({ name: 'Vinegar', price: 2.5 }));
    // the new items join the catalogue
    expect(h.setProducts).toHaveBeenCalledTimes(1);
    const join = h.setProducts.mock.lastCall![0] as (prev: Product[]) => Product[];
    expect(join([milk, bread, eggs])).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Salt' }), expect.objectContaining({ name: 'Vinegar' })]));

    // one facing per item, left to right along the shelf's centre line
    expect(h.apix.setProductLocation).toHaveBeenCalledTimes(3);
    const [first, second, third] = h.bodies();
    expect(second.x).toBeCloseTo((first.x as number) + GROUP_FACING_W);
    expect(third.x).toBeCloseTo((second.x as number) + GROUP_FACING_W);
    for (const body of h.bodies()) {
      expect(body.y).toBeCloseTo(2.5);
      expect(body).toMatchObject({ shelfId: 'A', facingW: GROUP_FACING_W });
    }
    // the catalogue item came first, so it is the group's ONE map pin; the rest never draw as pins
    expect(h.apix.setProductLocation).toHaveBeenNthCalledWith(1, 'p1', expect.objectContaining({ shelfLevel: 2, groupPin: true, pinW: 3, pinH: 0.3 }));
    expect(h.apix.setProductLocation).toHaveBeenNthCalledWith(2, 'np-1', expect.objectContaining({ shelfLevel: 1, groupOnly: true }));
    expect(h.apix.setProductLocation).toHaveBeenNthCalledWith(3, 'np-2', expect.objectContaining({ shelfLevel: 1, groupOnly: true }));
    const { pins } = h.result.current;
    expect(pins.locations).toHaveLength(3);
    expect(pins.locations.every((l) => pins.ownerOf(l) === 'A')).toBe(true);
  });

  it('skips the spots already taken on the bottom row', async () => {
    const h = setup();
    const taken = loc('t1', 'p9', 0.5, 2.5, JSON.stringify({ shelfId: 'A', shelf_level: 1, w: 1 }));
    h.load([taken]);

    await create(h, [draft('Salt')]);
    const [, body] = h.apix.setProductLocation.mock.lastCall!;
    expect((body.x as number) - taken.x).toBeGreaterThanOrEqual(GROUP_FACING_W - 1e-6); // clear of it, not on top of it
  });

  it('the creator closes, the tool goes back to select, and the map says what was added', async () => {
    const h = setup();
    await create(h, [draft('Salt'), draft('Vinegar')]);
    expect(h.result.current.placement.groupCreatorFor).toBeNull();
    expect(h.setTool).toHaveBeenLastCalledWith('select');
    expect(h.result.current.placement.hintFlash).toMatch(/Added 2 items to “Chips”/);

    const one = setup();
    await create(one, [draft('Salt')]);
    expect(one.result.current.placement.hintFlash).toMatch(/Added 1 item to “Chips”/);
  });

  it('in the sandbox the group is written to the save log', async () => {
    const h = setup({ tryMode: true });
    await create(h, [draft('Salt')]);
    expect(h.session.logAction).toHaveBeenCalledWith('add item group');
  });

  it('names the group after the shelf and gives its planogram the starting length — in one edit, keeping the rest of the meta', async () => {
    const named = shelf('A', 0, { meta: JSON.stringify({ facing: 0.4, levels: 3 }) });
    const h = setup({ elements: [named, B] });

    await create(h, [draft('Salt')], named);
    // one undoable edit: three edits built from the same snapshot used to leave only the last standing
    expect(h.changeElements).toHaveBeenCalledTimes(1);
    const [next, mode, label] = h.changeElements.mock.lastCall!;
    expect(mode).toBe('push');
    expect(label).toBe('name group');
    const after = next.find((e) => e.id === 'A')!;
    expect(after.label).toBe('Chips');
    expect(JSON.parse(after.meta)).toMatchObject({ groupName: 'Chips', planWidth: 3, facing: 0.4, levels: 3 });
    // the other shelves are untouched
    expect(next.find((e) => e.id === 'B')).toBe(B);
  });

  it('a group named like its shelf leaves the label alone', async () => {
    const labelled = shelf('A', 0, { label: 'Chips' });
    const h = setup({ elements: [labelled, B] });
    await create(h, [draft('Salt')], labelled);
    const [next] = h.changeElements.mock.lastCall!;
    expect(next.find((e) => e.id === 'A')!.label).toBe('Chips');
    expect(JSON.parse(next.find((e) => e.id === 'A')!.meta)).toMatchObject({ groupName: 'Chips' });
  });
});

describe('useProductPlacement — dropping an existing product on a shelf', () => {
  it('lands on the first free spot of the bottom row, as the group pin when the shelf has none', async () => {
    const h = setup();
    await act(async () => h.result.current.placement.addExistingToShelf('p1', A));

    expect(h.apix.setProductLocation).toHaveBeenCalledTimes(1);
    expect(h.apix.setProductLocation).toHaveBeenCalledWith('p1', {
      floor_id: 'f1', x: 2, y: 2.5, shelfId: 'A', shelfLevel: 2, facingW: 1, groupPin: true, pinW: 3, pinH: 0.3,
    });
    const { pins } = h.result.current;
    expect(pins.locations).toHaveLength(1);
    expect(pins.ownerOf(pins.locations[0])).toBe('A');
    expect(h.selectPin).toHaveBeenCalledWith('p1'); // the new pin is the one shown in the panel
  });

  it('beside what is already there, and planogram-only once the shelf has its pin', async () => {
    const h = setup();
    h.load([
      loc('t1', 'p9', 2, 2.5, JSON.stringify({ shelfId: 'A', shelf_level: 1, w: 1 })),
      loc('g1', 'p8', 2, 2.5, JSON.stringify({ shelfId: 'A', groupPin: true, shelf_level: 2 })),
    ]);
    await act(async () => h.result.current.placement.addExistingToShelf('p1', A));

    const [, body] = h.apix.setProductLocation.mock.lastCall!;
    expect((body.x as number) - 2).toBeGreaterThanOrEqual(1 - 1e-6); // clear of the facing at x = 2
    expect(body).toMatchObject({ shelfId: 'A', shelfLevel: 1, facingW: 1, groupOnly: true });
    expect(body).not.toHaveProperty('groupPin');
  });

  it("takes the shelf's own default facing width", async () => {
    const narrow = shelf('N', 0, { meta: JSON.stringify({ facing: 0.4 }) });
    const h = setup({ elements: [narrow, B] });
    await act(async () => h.result.current.placement.addExistingToShelf('p1', narrow));
    expect(h.apix.setProductLocation).toHaveBeenCalledWith('p1', expect.objectContaining({ shelfId: 'N', facingW: 0.4 }));
  });

  it('opens the new-item form at the shelf\'s centre', () => {
    const h = setup();
    act(() => h.result.current.placement.openNewItemFor(A));
    expect(h.result.current.placement.newItemAt).toEqual({ x: 2, y: 2.5, shelfId: 'A' });
  });
});

describe('useProductPlacement — stocking a shelf from its items in one go', () => {
  it('puts every product on the shelf along its length; the first is the group\'s one pin, the rest are planogram-only', async () => {
    const h = setup();
    let made: ProductLocation[] = [];
    await act(async () => {
      made = await h.result.current.placement.addManyToShelf(['p1', 'p2', 'p3'], A);
    });
    expect(made.map((l) => l.id)).toEqual(['new-1', 'new-2', 'new-3']);
    // a sixth, a half and five sixths of the way along the 4 m shelf
    expect(h.bodies().map((b) => [+(b.x as number).toFixed(3), b.y, b.shelfId, b.shelfLevel, b.facingW, b.groupPin, b.groupOnly])).toEqual([
      [0.667, 2.5, 'A', 1, 1, true, undefined],
      [2, 2.5, 'A', 1, 1, undefined, true],
      [3.333, 2.5, 'A', 1, 1, undefined, true],
    ]);
    expect(h.bodies()[0]).toMatchObject({ floor_id: 'f1', pinW: 3, pinH: 0.3 });
    // they are on the shelf at once, and known as its
    const { locations, ownerOf } = h.result.current.pins;
    expect(locations).toHaveLength(3);
    expect(locations.every((l) => ownerOf(l) === 'A')).toBe(true);
  });

  it('a shelf that already has its pin gets planogram-only facings only; a product that would not place is left out, and the rest go on', async () => {
    const h = setup();
    h.load([loc('f1', 'p1', 0.5, 2.5, JSON.stringify({ shelfId: 'A', groupPin: true }))]);
    h.apix.setProductLocation.mockRejectedValueOnce(new Error('nope'));
    let made: ProductLocation[] = [];
    await act(async () => {
      made = await h.result.current.placement.addManyToShelf(['p2', 'p3'], A);
    });
    expect(made.map((l) => l.product_id)).toEqual(['p3']);
    expect(h.bodies().every((b) => b.groupOnly === true && b.groupPin === undefined)).toBe(true);
    expect(h.result.current.pins.locations).toHaveLength(2);
  });
});

