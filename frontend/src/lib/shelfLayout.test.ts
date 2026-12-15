/** Tests for the shelf planogram computation (tap-a-shelf → real layout). */
import { describe, it, expect } from 'vitest';
import { computeShelfLayout, pinInShelf, worldToShelfLocal, shelfHeight, shelfLevels, shelfItemSize, shelfPlanogramView, findFreeFacingU, boardGeometry, shelfBoardZs, autoArranged, type ShelfLayout, type ShelfSlot } from './shelfLayout';
import type { MapElement, Product, ProductLocation, RectGeom } from '../types';

const shelf: MapElement = {
  id: 'shelf-1', floor_id: 'f1', type: 'shelf', shape: 'rect', label: 'Aisle 1 · Dairy',
  color: '', meta: '{}', z_index: 0,
  geom: { x: 0, y: 0, w: 5, h: 1, rot: 0 },
};

function product(id: string, name: string): Product {
  return {
    id, store_id: 's', category_id: null, name, brand: '', sku: '', barcode: '',
    description: '', price: null, image_url: '', image_crop_url: '',
  };
}

function pin(x: number, y: number, productId: string, meta = '{}'): { location: ProductLocation; product: Product } {
  return { location: { id: `loc-${productId}`, product_id: productId, floor_id: 'f1', x, y, rot: 0, meta }, product: product(productId, `Product ${productId}`) };
}

describe('computeShelfLayout', () => {
  it('assigns pins to bays by their position along the shelf', () => {
    const s: MapElement = { ...shelf, meta: JSON.stringify({ planWidth: 5 }) };
    const layout = computeShelfLayout(s, [pin(0.5, 0.5, 'a'), pin(4.5, 0.5, 'b'), pin(2.5, 0.5, 'c')])!;
    expect(layout).not.toBeNull();
    expect(layout.bays.length).toBe(4); // 5m planogram defaults to 1.25m bays
    expect(layout.bays[0].slots.map((s) => s.product.id)).toEqual(['a']);
    expect(layout.bays[2].slots.map((s) => s.product.id)).toEqual(['c']);
    expect(layout.bays[3].slots.map((s) => s.product.id)).toEqual(['b']);
  });

  it('auto length (unset) draws at most 2 m — long shelves stay readable', () => {
    const layout = computeShelfLayout(shelf, [])!; // 5 m physical shelf
    expect(layout.width).toBe(2);
    const tiny = computeShelfLayout({ ...shelf, geom: { x: 0, y: 0, w: 0.7, h: 1, rot: 0 } }, [])!;
    expect(tiny.width).toBeCloseTo(0.7); // short shelves keep their real width
  });

  it('sorts slots left-to-right inside a bay', () => {
    const s: MapElement = { ...shelf, meta: JSON.stringify({ planWidth: 5 }) };
    const layout = computeShelfLayout(s, [pin(2.4, 0.5, 'late'), pin(2.1, 0.5, 'early')])!;
    expect(layout.bays[1].slots.map((s) => s.product.id)).toEqual(['early', 'late']);
  });

  it('respects meta bays/levels and explicit shelf_level on the pin', () => {
    const s: MapElement = { ...shelf, meta: JSON.stringify({ bays: 2, levels: 3 }) };
    const layout = computeShelfLayout(s, [
      pin(1, 0.5, 'top', '{"shelf_level":3}'),
      pin(3.5, 0.5, 'bottom'),
    ])!;
    expect(layout.meta.bays).toBe(2);
    expect(layout.meta.levels).toBe(3);
    expect(layout.bays[0].slots[0].level).toBe(3);
    expect(layout.bays[1].slots[0].level).toBe(1);
  });

  it('planWidth overrides the drawing width without touching pin fractions', () => {
    // planogram-only length: the drawing spans 10 m while the physical shelf
    // is 5 m — pin positions keep their 0..1 fraction of the physical width
    const s: MapElement = { ...shelf, meta: JSON.stringify({ planWidth: 10, planDepth: 1 }) };
    const layout = computeShelfLayout(s, [pin(2.5, 0.5, 'mid')])!;
    expect(layout.width).toBe(10);
    expect(layout.depth).toBe(1);
    const slots = layout.bays.flatMap((b) => b.slots);
    expect(slots).toHaveLength(1);
    expect(slots[0].u).toBeCloseTo(0.5);
  });

  it('deep shelves put unpinned-row items on the bottom board (one face)', () => {
    // planograms are a single shelf face: level comes from the pin's persisted
    // shelf_level, geometric depth no longer implies rows
    const deep: MapElement = { ...shelf, meta: JSON.stringify({ levels: 2 }), geom: { x: 0, y: 0, w: 5, h: 2, rot: 0 } };
    const layout = computeShelfLayout(deep, [pin(1, 0.2, 'front'), pin(3, 1.8, 'back')])!;
    const levels = layout.bays.flatMap((b) => b.slots.map((s) => [s.product.id, s.level]));
    expect(levels).toContainEqual(['front', 1]);
    expect(levels).toContainEqual(['back', 1]);
    expect(layout.bays.every((b) => b.slots.every((s) => !('side' in s)))).toBe(true);
  });

  it('classifies pins outside the shelf footprint', () => {
    const layout = computeShelfLayout(shelf, [pin(10, 10, 'far')])!;
    expect(layout.bays.every((b) => b.slots.length === 0)).toBe(true);
    expect(layout.outside.map((p) => p.product.id)).toEqual(['far']);
  });

  it('handles rotated shelves using their local frame', () => {
    const rotated: MapElement = { ...shelf, geom: { x: 0, y: 0, w: 5, h: 1, rot: 90 }, meta: JSON.stringify({ planWidth: 5 }) };
    // rotating 90° around centre (2.5, 0.5): local left end is at world (2.5, -2)
    expect(worldToShelfLocal(rotated.geom as RectGeom, { x: 2.5, y: -2 }).x).toBeCloseTo(0);
    const layout = computeShelfLayout(rotated, [pin(2.5, -2, 'left-end'), pin(2.5, 3, 'right-end')])!;
    expect(layout.bays[0].slots.map((s) => s.product.id)).toEqual(['left-end']);
    expect(layout.bays[3].slots.map((s) => s.product.id)).toEqual(['right-end']);
  });

  it('returns null for non-rect shelves', () => {
    expect(computeShelfLayout({ ...shelf, shape: 'polygon', geom: [[0, 0], [1, 0], [1, 1]] }, [])).toBeNull();
  });

  it('pinInShelf honours tolerance', () => {
    expect(pinInShelf(shelf, pin(5.2, 0.5, 'x'))).toBe(true);
    expect(pinInShelf(shelf, pin(50, 0.5, 'x'))).toBe(false);
  });

  it('clamps absurd meta values', () => {
    const s: MapElement = { ...shelf, meta: JSON.stringify({ bays: 9999, levels: -4, facing: 50 }) };
    const layout = computeShelfLayout(s, [])!;
    expect(layout.meta.bays).toBeLessThanOrEqual(40);
    expect(layout.meta.levels).toBeGreaterThanOrEqual(1);
  });
});

describe('shelf dimensions (height / rows / item size)', () => {
  const withMeta = (m: Record<string, unknown>): MapElement => ({ ...shelf, meta: JSON.stringify(m) });

  it('defaults: 1.5 m tall, 4 rows, 0.24 × 0.20 m items', () => {
    expect(shelfHeight(shelf)).toBe(1.5);
    expect(shelfLevels(shelf)).toBe(4);
    expect(shelfItemSize(shelf)).toEqual({ h: 0.24, w: 0.2 });
  });

  it('respects meta overrides and clamps them', () => {
    expect(shelfHeight(withMeta({ height: 2.2 }))).toBe(2.2);
    expect(shelfHeight(withMeta({ height: 9 }))).toBe(3);
    expect(shelfHeight(withMeta({ height: 0.1 }))).toBeCloseTo(0.3);
    expect(shelfLevels(withMeta({ levels: 3 }))).toBe(3);
    expect(shelfLevels(withMeta({ levels: 12 }))).toBe(8);
    expect(shelfLevels(withMeta({ levels: 0 }))).toBe(1);
    expect(shelfItemSize(withMeta({ itemH: 0.5, itemW: 0.8 }))).toEqual({ h: 0.5, w: 0.8 });
    expect(shelfItemSize(withMeta({ itemH: 5, itemW: 0.01 }))).toEqual({ h: 1.2, w: 0.05 });
    // a null is no override: the default, not the minimum a plain Number(null) — 0 — would clamp to
    expect(shelfHeight(withMeta({ height: null }))).toBe(1.5);
    expect(shelfHeight(withMeta({ height: '' }))).toBe(1.5);
    expect(shelfItemSize(withMeta({ itemH: null, itemW: null }))).toEqual({ h: 0.24, w: 0.2 });
  });

  it('boardGeometry: one board per row, rising from a plinth to just under the top', () => {
    const g = boardGeometry(1.5, 4);
    expect(g.zs).toHaveLength(4);
    expect(g.zs[0]!).toBeGreaterThan(g.plinth);
    expect(g.zs[3]!).toBeLessThan(1.5);
    expect([...g.zs].sort((a, b) => a - b)).toEqual(g.zs);
    expect(g.gapH).toBeGreaterThan(0.03);
    expect(g.gapH).toBeLessThanOrEqual(0.14);
  });

  it('shelfBoardZs follows the element height and rows', () => {
    const zs = shelfBoardZs(withMeta({ height: 2.1, levels: 7 }));
    expect(zs).toHaveLength(7);
    expect(zs[6]!).toBeLessThan(2.1);
  });
});

describe('shelfPlanogramView (persisted default view mode)', () => {
  const withMeta = (m: Record<string, unknown>): MapElement => ({ ...shelf, meta: JSON.stringify(m) });

  it('returns null when meta has no view mode', () => {
    expect(shelfPlanogramView(shelf)).toBeNull();
    expect(shelfPlanogramView(withMeta({ bays: 2 }))).toBeNull();
  });

  it('reads a persisted planogramView override', () => {
    expect(shelfPlanogramView(withMeta({ planogramView: 'images' }))).toBe('images');
    expect(shelfPlanogramView(withMeta({ planogramView: 'diagram' }))).toBe('diagram');
    // the retired 'photos' mode migrates forward to 'images'
    expect(shelfPlanogramView(withMeta({ planogramView: 'photos' }))).toBe('images');
  });

  it('survives corrupt or unknown values', () => {
    expect(shelfPlanogramView(withMeta({ planogramView: 'wallpaper' }))).toBeNull();
    expect(shelfPlanogramView(withMeta({ planogramView: 42 }))).toBeNull();
    const bad: MapElement = { ...shelf, meta: 'not json' };
    expect(shelfPlanogramView(bad)).toBeNull();
  });
});

describe('findFreeFacingU (collision-aware copy placement)', () => {
  it('keeps the near position when it is already free', () => {
    expect(findFreeFacingU([], 0.5, 0.1)).toBeCloseTo(0.5);
  });

  it('scans right, then left, for the first gap that fits', () => {
    expect(findFreeFacingU([{ u: 0.5, w: 0.1 }], 0.5, 0.1)).toBeCloseTo(0.6);
    const crowded = [{ u: 0.5, w: 0.1 }, { u: 0.6, w: 0.1 }, { u: 0.7, w: 0.1 }];
    expect(findFreeFacingU(crowded, 0.5, 0.1)).toBeCloseTo(0.4);
  });

  it('hugs the nearest edge when everything overlaps', () => {
    const wall = [{ u: 0.1, w: 1 }, { u: 0.5, w: 1 }, { u: 0.9, w: 1 }];
    expect(findFreeFacingU(wall, 0.5, 0.2)).toBeCloseTo(0.9);
  });

  it('never returns a position hanging off the shelf edge', () => {
    const u = findFreeFacingU([{ u: 0.02, w: 0.2 }], 0.02, 0.2);
    expect(u).toBeGreaterThanOrEqual(0.1);
    expect(u).toBeLessThanOrEqual(0.9);
  });
});

describe('planogram row height + pin dedupe', () => {
  const withMeta = (m: Record<string, unknown>): MapElement => ({ ...shelf, meta: JSON.stringify(m) });

  it('rowH: band height from meta, clamped to 64..200, default 112', () => {
    expect(computeShelfLayout(shelf, [])!.meta.rowH).toBe(112);
    expect(computeShelfLayout(withMeta({ rowH: 160 }), [])!.meta.rowH).toBe(160);
    expect(computeShelfLayout(withMeta({ rowH: 999 }), [])!.meta.rowH).toBe(200);
    expect(computeShelfLayout(withMeta({ rowH: 10 }), [])!.meta.rowH).toBe(64);
  });

  it('a repeated pin location renders ONE slot — no duplicate keys downstream', () => {
    const layout = computeShelfLayout(shelf, [pin(1, 0.5, 'a'), pin(1, 0.5, 'a')])!;
    expect(layout.bays.flatMap((b) => b.slots)).toHaveLength(1);
  });
});

describe('boardGeometry standing heights (facing placement)', () => {
  it('facings stand one band below each board line — bottom band used, top line unused', () => {
    const g = boardGeometry(1.5, 4);
    expect(g.stand).toHaveLength(4);
    expect(g.stand[0]).toBeCloseTo(g.plinth);
    for (let i = 1; i < g.zs.length; i++) expect(g.stand[i]).toBeCloseTo(g.zs[i - 1]!);
    // a default-sized facing on the top standing height stays under the top line
    expect(g.stand[3]! + 0.24).toBeLessThan(g.zs[3]!);
  });
  it('shelfBoardZs returns the standing heights', () => {
    expect(shelfBoardZs(shelf)[0]).toBeCloseTo(boardGeometry(1.5, 4).plinth);
  });
});

describe('autoArranged — the planogram made from the items on the shelf', () => {
  /** A facing of `w` metres, of an item in a category and by a brand. */
  const slot = (id: string, w: number, category = '', brand = ''): ShelfSlot => ({
    product: { ...product(id, `Item ${id}`), category_name: category || undefined, brand },
    locationId: `l-${id}`, u: 0, level: 1, facingWidth: w, rot: 0,
  });
  /** A 2 m planogram with two rows, holding these facings wherever they were dropped. */
  const board = (slots: ShelfSlot[], over: Partial<ShelfLayout> = {}): ShelfLayout => ({
    shelfId: 's', label: 'Shelf', width: 2, depth: 0.5, levels: 2, outside: [],
    bays: [{ index: 0, from: 0, to: 2, slots }],
    meta: { bays: 1, levels: 2, planWidth: 2, planDepth: 0.5, rowH: 112 },
    ...over,
  });
  /** `[id, row, centimetres from the left]` — where each facing was put, on the planogram as arranged. */
  const places = (r: { slots: ShelfSlot[]; width: number }) => r.slots.map((s) => [s.product.id, s.level, +(s.u * r.width * 100).toFixed(0)]);

  it('stands each category together, by name, then by brand and item — and the items with no category last', () => {
    const r = autoArranged(board([slot('milk', 0.2, 'Dairy'), slot('zeta', 0.2, 'Bakery'), slot('salt', 0.2), slot('alpha', 0.2, 'Bakery'), slot('bread', 0.2, 'Bakery', 'Wonder'), slot('cheese', 0.2, 'Dairy')]));
    expect(r.slots.map((s) => s.product.id)).toEqual(['alpha', 'zeta', 'bread', 'cheese', 'milk', 'salt']);
  });

  it('flows onto the boards like a stocked shelf: the bottom row from the left, the next row up when it is full', () => {
    // six facings of 0.5 m on a 2 m, two-row planogram: four along the bottom, two up top
    const r = autoArranged(board([slot('a', 0.5, 'One'), slot('b', 0.5, 'One'), slot('c', 0.5, 'One'), slot('d', 0.5, 'One'), slot('e', 0.5, 'One'), slot('f', 0.5, 'One')]));
    expect(places(r)).toEqual([['a', 1, 25], ['b', 1, 75], ['c', 1, 125], ['d', 1, 175], ['e', 2, 25], ['f', 2, 75]]);
    expect([r.width, r.levels]).toEqual([2, 2]); // the shelf's own length and rows
  });

  it('a block that would straddle two rows starts a row of its own, when it would fit on one', () => {
    // One fills half the bottom row; Three carries on along it; Two is 1.5 m — it would spill, and
    // would fit on the row above, so it starts one
    const r = autoArranged(board([slot('a', 1, 'One'), slot('b', 1.5, 'Two'), slot('c', 1, 'Three')]));
    expect(places(r)).toEqual([['a', 1, 50], ['c', 1, 150], ['b', 2, 75]]);
  });

  it('the planogram keeps its length: a shelf too full for it is filled evenly, every facing narrowed by the same share', () => {
    // 8 m of facings on two rows of a 2 m planogram: every facing gives up half its width, and each row is filled edge to edge
    const r = autoArranged(board(Array.from({ length: 16 }, (_, i) => slot(String(i), 0.5, 'One'))));
    expect([r.width, r.levels]).toEqual([2, 2]);
    expect(r.slots.every((s) => Math.abs(s.facingWidth - 0.25) < 1e-6)).toBe(true);
    expect(places(r).slice(0, 2)).toEqual([['0', 1, 13], ['1', 1, 38]]);
    expect(places(r).slice(8, 10).map(([, row, cm]) => [row, cm])).toEqual([[2, 13], [2, 38]]); // the ninth starts the top row
    // packed like this, a block may straddle two rows: the shelf is full. 5 m on 4 m of board — four fifths of every facing
    const mixed = autoArranged(board([slot('a', 1.5, 'One'), slot('b', 1, 'Two'), slot('c', 1.5, 'Three'), slot('d', 1, 'Four')]));
    expect(places(mixed)).toEqual([['d', 1, 40], ['a', 1, 140], ['c', 2, 60], ['b', 2, 160]]); // where each one\'s centre is
    expect(mixed.slots.map((s) => +s.facingWidth.toFixed(3))).toEqual([0.8, 1.2, 1.2, 0.8]);
    expect(mixed.levels).toBe(2);
  });

  it("a block started on a row of its own can take the planogram past the shelf's rows — and says so", () => {
    // One fills the bottom row exactly; Two would not fit on it, and would on a row of its own
    const r = autoArranged(board([slot('a', 2, 'One'), slot('b', 1, 'Two'), slot('c', 1, 'Two')]));
    expect(places(r)).toEqual([['a', 1, 100], ['b', 2, 50], ['c', 2, 150]]);
    expect(r.levels).toBe(2);
    // Three (1.5 m) does not fit after Two (1 m) on the top row, and would on a row of its own: a third row
    const third = autoArranged(board([slot('a1', 0.75, 'One'), slot('a2', 0.75, 'One'), slot('b', 1, 'Two'), slot('c1', 0.75, 'Three'), slot('c2', 0.75, 'Three')]));
    // (blocks in alphabetical order: One along the bottom, Three on the row above, Two on a third)
    expect(third.slots.map((s) => [s.product.id, s.level])).toEqual([['a1', 1], ['a2', 1], ['c1', 2], ['c2', 2], ['b', 3]]);
    expect(third.levels).toBe(3);
  });

  it('an empty shelf stays as it is', () => {
    expect(autoArranged(board([]))).toMatchObject({ slots: [], width: 2, levels: 2 });
  });
});

