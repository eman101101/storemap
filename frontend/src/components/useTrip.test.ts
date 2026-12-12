/** The shopper's trip on its own (useTrip): the stops as they are added, and
 *  the walk they make — routed over the floor, ordered, and put into words.
 *  The viewer's tests cover the panel; this is what is under it. */
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useTrip } from './useTrip';
import { parseElement, type Floor, type MapElement, type Product, type ProductLocation } from '../types';
import { buildNavGrid } from '../lib/navgrid';

const floor: Floor = { id: 'f1', store_id: 's', name: 'Ground floor', level: 1, width_m: 40, height_m: 30, background_url: '' };
const row = (id: string, type: MapElement['type'], shape: 'point' | 'rect', label: string, geometry: object): MapElement =>
  parseElement({ id, floor_id: 'f1', type, shape, label, color: '', meta: '{}', z_index: 0, geometry: JSON.stringify(geometry) });
const elements: MapElement[] = [
  row('entrance', 'entrance', 'point', '', { x: 1, y: 29 }),
  row('sh1', 'shelf', 'rect', 'Aisle 1 · Dairy', { x: 4, y: 8, w: 20, h: 1, rot: 0 }),
  row('sh2', 'shelf', 'rect', 'Aisle 2 · Bread', { x: 4, y: 16, w: 20, h: 1, rot: 0 }),
];
const navGrid = buildNavGrid(floor, elements);

const product = (id: string): Product => ({
  id, store_id: 's', category_id: null, name: `Item ${id}`, brand: '', sku: '', barcode: '', description: '', price: 1, image_url: '', image_crop_url: '',
});
const pin = (id: string, x: number, y: number, floorId = 'f1'): ProductLocation => ({ id, product_id: id, floor_id: floorId, x, y, rot: 0, meta: '{}' });

const setup = () => renderHook(() => useTrip({ floor, elements, navGrid }));
afterEach(cleanup);

describe('useTrip — the stops', () => {
  it('starts with no stops, and so no walk', () => {
    const { result } = setup();
    expect(result.current.stops).toEqual([]);
    expect(result.current.result).toBeNull();
    expect(result.current.line).toBeNull();
  });

  it('a stop is added at the pin it is given, once for its item — wherever else the item is stocked', () => {
    const { result } = setup();
    act(() => result.current.add(product('milk'), pin('l1', 6, 7)));
    act(() => result.current.add(product('milk'), pin('l2', 30, 22))); // another facing of the same item
    act(() => result.current.add(product('bread'), pin('l3', 12, 15)));
    expect(result.current.stops.map((s) => [s.product.id, s.loc.id])).toEqual([
      ['milk', 'l1'],
      ['bread', 'l3'],
    ]);
  });

  it('a stop comes off by its item; clear empties the trip', () => {
    const { result } = setup();
    act(() => result.current.add(product('milk'), pin('l1', 6, 7)));
    act(() => result.current.add(product('bread'), pin('l3', 12, 15)));
    act(() => result.current.remove('milk'));
    expect(result.current.stops.map((s) => s.product.id)).toEqual(['bread']);
    act(() => result.current.clear());
    expect(result.current.stops).toEqual([]);
    expect(result.current.result).toBeNull();
  });

  it('what it does with the stops is the same function from render to render', () => {
    const { result, rerender } = setup();
    const { add, remove, clear } = result.current;
    rerender();
    expect(result.current.add).toBe(add);
    expect(result.current.remove).toBe(remove);
    expect(result.current.clear).toBe(clear);
  });
});

describe('useTrip — the walk', () => {
  it('routes the stops from the entrance and walks to the nearer one first', () => {
    const { result } = setup();
    act(() => result.current.add(product('bread'), pin('l3', 12, 15)));
    act(() => result.current.add(product('milk'), pin('l1', 6, 7)));
    const walk = result.current.result!;
    // the entrance is at the bottom-left corner: Aisle 2 is the shorter walk from it
    expect(walk.tour.order.map((s) => s.productId)).toEqual(['bread', 'milk']);
    expect(walk.tour.totalM).toBeGreaterThan(0);
    expect(walk.legs).toHaveLength(2);
    for (const [i, leg] of walk.legs.entries()) {
      expect(leg.productId).toBe(walk.tour.order[i]!.productId);
      expect(leg.to).toBe(walk.tour.order[i]!.name);
      expect(leg.text).toMatch(/^\d+ m (east|south-east|south|south-west|west|north-west|north|north-east)( past .+)?$/);
    }
    // what the map draws the trip as: every leg's points, in order
    expect(result.current.line).toEqual(walk.tour.legs.flat());
  });

  it('a leg that runs by a shelf says which: how far, which way, and the shelf it passes', () => {
    const { result } = setup();
    // in front of Aisle 1: a straight leg's middle point is where it ends, so
    // the shelf it is said to pass is the one it arrives at
    act(() => result.current.add(product('milk'), pin('l1', 14, 7.5)));
    expect(result.current.result!.legs[0]!.text).toMatch(/^\d+ m north-east past Aisle 1$/);
  });

  it("the compass is the map's: north is up the screen, east is to the right", () => {
    const bare = renderHook(() => useTrip({ floor, elements: elements.filter((e) => e.type !== 'shelf'), navGrid: null }));
    const wordTo = (x: number, y: number) => {
      act(() => bare.result.current.clear());
      act(() => bare.result.current.add(product('x'), pin('l', x, y)));
      return bare.result.current.result!.legs[0]!.text.replace(/^\d+ m /, '');
    };
    // the entrance stands at the floor's bottom-left corner (1, 29)
    expect(wordTo(1, 5)).toMatch(/north$/); // straight up the screen
    expect(wordTo(21, 29)).toMatch(/east$/); // straight right
    expect(wordTo(13, 17)).toMatch(/north-east$/);
    expect(wordTo(1, 29.5)).toMatch(/south$/); // straight down
  });

  it('a leg is described even where no shelf is near', () => {
    const bare = renderHook(() => useTrip({ floor, elements: elements.filter((e) => e.type !== 'shelf'), navGrid: null }));
    act(() => bare.result.current.add(product('milk'), pin('l1', 20, 15)));
    expect(bare.result.current.result!.legs[0]!.text).toMatch(/^(|\d+ m )(east|south|south-east|north|north-east)$/);
  });

  it('a stop on another floor is not walked to from here', () => {
    const { result } = setup();
    act(() => result.current.add(product('milk'), pin('l9', 6, 7, 'f2')));
    expect(result.current.stops).toHaveLength(1);
    expect(result.current.result).toBeNull();
  });

  it('with no floor, there is no walk — the stops are still kept', () => {
    const { result } = renderHook(() => useTrip({ floor: null, elements: [], navGrid: null }));
    act(() => result.current.add(product('milk'), pin('l1', 6, 7)));
    expect(result.current.stops).toHaveLength(1);
    expect(result.current.result).toBeNull();
  });
});
