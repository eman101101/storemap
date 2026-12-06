/** Tests for the long shelves of a store with a loaded catalogue (a 120,000-SKU store sends its shelves a stretch at a time). */
import { describe, it, expect } from 'vitest';
import {
  addWindow, closestFacing, facingPlace, missingStretches, openStrip, shelfBand, shelfFacings, stripColumns, shelfSide,
  stripLayout, whereOnShelf, windowFor, WINDOW_EACH_MAX, type ShelfStrip,
} from './shelfWindow';
import { computeShelfLayout, type ShelfLayout } from './shelfLayout';
import type { MapElement, Product, ProductLocation, ShelfWindow, ShelfWindowSlot } from '../types';

const shelf: MapElement = {
  id: 'shelf-1', floor_id: 'f1', type: 'shelf', shape: 'rect', label: 'Chips & Savoury Snacks',
  color: '', meta: JSON.stringify({ levels: 3, planWidth: 2 }), z_index: 0,
  geom: { x: 10, y: 4, w: 6, h: 1, rot: 0 },
};

function product(id: string): Product {
  return {
    id, store_id: 's', category_id: null, name: `Product ${id}`, brand: 'Lay\'s', sku: '', barcode: '',
    description: '', price: 3.49, image_url: '', image_crop_url: '',
  };
}

/** A generated facing: placed by its meta (shelf, level, place along the shelf). */
function slot(id: string, productId: string, level: number, u: number): ShelfWindowSlot {
  const location: ProductLocation = {
    id, product_id: productId, floor_id: 'f1', x: 13, y: 4.5, rot: 0,
    meta: JSON.stringify({ shelfId: 'shelf-1', shelf_level: level, w: 1, groupOnly: 1, u }),
  };
  return { location, product: product(productId) };
}

// the shelf's fullest level has 2300 facings: that is how many columns it has
const COLUMNS = 2300;
const win = (from: number, to: number, slots: ShelfWindowSlot[], u = (from + to) / 2): ShelfWindow => ({
  shelfId: 'shelf-1', u, from, to, levels: [{ level: 1, count: 2200 }, { level: 2, count: 2300 }, { level: 3, count: 2260 }], slots,
});

describe('where on the shelf, in words', () => {
  it('reads the level, place and photo turn a facing records', () => {
    expect(facingPlace(slot('a', 'p', 2, 0.25).location)).toEqual({ shelfId: 'shelf-1', level: 2, u: 0.25, rot: 0 });
    expect(facingPlace({ meta: '{}' })).toEqual({ shelfId: null, level: null, u: null, rot: 0 });
    expect(facingPlace({ meta: 'not json' })).toEqual({ shelfId: null, level: null, u: null, rot: 0 });
    expect(facingPlace({})).toEqual({ shelfId: null, level: null, u: null, rot: 0 });
    // a facing whose photo is turned a quarter (or an untidily stored angle)
    expect(facingPlace({ meta: '{"imgRot": 90}' }).rot).toBe(90);
    expect(facingPlace({ meta: '{"imgRot": 275}' }).rot).toBe(270);
  });

  it('names the three stretches of a shelf', () => {
    expect(shelfSide(0.05)).toBe('left end');
    expect(shelfSide(0.5)).toBe('middle');
    expect(shelfSide(0.95)).toBe('right end');
  });

  it('names the boards from the bottom up', () => {
    expect(shelfBand(1, 3)).toBe('bottom shelf');
    expect(shelfBand(2, 3)).toBe('middle shelf');
    expect(shelfBand(3, 3)).toBe('top shelf');
    expect(shelfBand(1, 4)).toBe('bottom shelf');
    expect(shelfBand(2, 4)).toBe('middle shelf');
    expect(shelfBand(4, 4)).toBe('top shelf');
    expect(shelfBand(1, 1)).toBe('top shelf'); // one board is both bottom and top — "top shelf" reads right
  });

  it('puts the two together the way a shopper would look for it', () => {
    expect(whereOnShelf(0.1, 3, 3)).toBe('on the top shelf, toward the left end');
    expect(whereOnShelf(0.5, 1, 3)).toBe('on the bottom shelf, in the middle');
    expect(whereOnShelf(0.9, 2, 3)).toBe('on the middle shelf, toward the right end');
    expect(whereOnShelf(0.1, 1, 1)).toBe('on the shelf, toward the left end');
  });
});

describe('closestFacing', () => {
  const centre = (l: ProductLocation) => (JSON.parse(l.meta).shelfId === 'near' ? { x: 0, y: 0 } : { x: 50, y: 0 });
  const on = (id: string, shelfId: string, level: number) => ({ location: { ...slot(id, 'p', level, 0.4).location, meta: JSON.stringify({ shelfId, shelf_level: level, u: 0.4 }) } });

  it('picks the shelf nearest where the shopper stands', () => {
    const far = on('far', 'far', 2);
    const near = on('near', 'near', 1);
    expect(closestFacing([far, near], centre, { x: 1, y: 0 })?.location.id).toBe('near');
    expect(closestFacing([far, near], centre, { x: 49, y: 0 })?.location.id).toBe('far');
  });

  it('between two facings of one shelf, takes the one on the easier-to-reach board', () => {
    const top = on('top', 'near', 3);
    const middle = on('middle', 'near', 2);
    expect(closestFacing([top, middle], centre, { x: 0, y: 0 })?.location.id).toBe('middle');
  });

  it('keeps the first facing when nothing is known', () => {
    const a = on('a', 'near', 1);
    const b = on('b', 'far', 1);
    expect(closestFacing([a, b], centre, null)?.location.id).toBe('a');
    expect(closestFacing([], centre, { x: 0, y: 0 })).toBeNull();
  });
});

describe('the strip of a shelf: what has been fetched of it', () => {
  /** The strip of a shelf after each of these windows, first to last. */
  const stripOf = (...windows: ShelfWindow[]): ShelfStrip => windows.slice(1).reduce((s, w) => addWindow(s, w), openStrip(windows[0]!));

  it('opens on a window and folds in the next: its facings, and its stretch', () => {
    const strip = addWindow(openStrip(win(0.2, 0.3, [slot('a', 'a', 1, 0.25)])), win(0.3, 0.4, [slot('b', 'b', 2, 0.35)]));
    // touching stretches are one
    expect(strip.loaded).toEqual([[0.2, 0.4]]);
    expect([...strip.slots.keys()].sort()).toEqual(['a', 'b']);
    // the levels are the shelf's own: the first window's say how long it is
    expect(strip.levels).toEqual(win(0, 1, []).levels);
    expect(strip.shelfId).toBe('shelf-1');
  });

  it('makes one stretch of two answers that meet within the rounding of where the second was asked for', () => {
    // asked for at 0.221014 + 0.221014, sent cut to five decimals (0.44203): the answer begins at 0.221016
    const strip = stripOf(win(0, 0.221014, [slot('a', 'a', 1, 0.1)]), win(0.221016, 0.663, [slot('b', 'b', 1, 0.4)]));
    expect(strip.loaded).toEqual([[0, 0.663]]);
    // …so a scroll past where they meet finds nothing missing, and nothing is fetched for it
    expect(missingStretches(strip.loaded, 0.04, 0.26)).toEqual([]);
    // a column left out between two answers is shelf, and is still to be fetched
    const hole = stripOf(win(0, 0.2, [slot('a', 'a', 1, 0.1)]), win(0.2 + 1 / COLUMNS, 0.6, [slot('b', 'b', 1, 0.4)]));
    expect(hole.loaded).toEqual([[0, 0.2], [0.2 + 1 / COLUMNS, 0.6]]);
  });

  it('keeps apart the stretches that are apart, and a facing fetched twice is fetched once', () => {
    const strip = stripOf(
      win(0.2, 0.3, [slot('a', 'a', 1, 0.25)]),
      win(0.7, 0.8, [slot('b', 'b', 1, 0.75)]),
      win(0.25, 0.28, [slot('a', 'a', 1, 0.25)]),
    );
    expect(strip.loaded).toEqual([[0.2, 0.3], [0.7, 0.8]]);
    expect(strip.slots.size).toBe(2);
  });

  it('says how many columns the shelf has: its fullest level', () => {
    expect(stripColumns(openStrip(win(0.3, 0.4, [])))).toBe(COLUMNS);
    expect(stripColumns(null)).toBe(0);
  });

  it('counts the shelf\'s facings from what its levels report', () => {
    expect(shelfFacings(openStrip(win(0, 1, [])))).toBe(6760);
    expect(shelfFacings(null)).toBe(0);
  });
});

describe('missingStretches: what of a stretch is still to be fetched', () => {
  const loaded: [number, number][] = [[0.2, 0.4], [0.7, 0.9]];

  it('is whatever no fetched stretch covers', () => {
    expect(missingStretches(loaded, 0.1, 0.95)).toEqual([[0.1, 0.2], [0.4, 0.7], [0.9, 0.95]]);
    expect(missingStretches(loaded, 0.3, 0.8)).toEqual([[0.4, 0.7]]);
    expect(missingStretches([], 0, 1)).toEqual([[0, 1]]);
  });

  it('is nothing once the stretch is covered — and a stretch ending where a fetched one begins is covered', () => {
    expect(missingStretches(loaded, 0.25, 0.35)).toEqual([]);
    expect(missingStretches(loaded, 0.9, 1)).toEqual([[0.9, 1]]);
    expect(missingStretches(loaded, 0.72, 0.88)).toEqual([]);
  });

  it('is never a sliver: the last hair of the shelf is rounding, not shelf, and fetching it would never end', () => {
    expect(missingStretches([[0, 1 - 1e-9]], 0, 1)).toEqual([]);
    expect(missingStretches([[0, 1]], 0, 1)).toEqual([]);
  });
});

describe('windowFor: the window that fetches a stretch', () => {
  it('is centred on the stretch, and always the widest the server sends', () => {
    const { u, each } = windowFor(0.4, 0.6);
    expect(u).toBeCloseTo(0.5, 12);
    expect(each).toBe(WINDOW_EACH_MAX);
    // a few columns uncovered by a scroll, or the place a shelf opens on: the same ask
    expect(windowFor(0.3, 0.3)).toEqual({ u: 0.3, each: WINDOW_EACH_MAX });
    expect(windowFor(0.3, 0.3 + 3 / COLUMNS).each).toBe(WINDOW_EACH_MAX);
  });

  it('covers a stretch one window wide, wherever it is (the server sends each + ½ columns a side)', () => {
    for (const columns of [1, 2, 7, 30, 61]) {
      const from = 0.3;
      const to = 0.3 + columns / COLUMNS;
      const { u, each } = windowFor(from, to);
      expect(u - (each + 0.5) / COLUMNS).toBeLessThanOrEqual(from + 1e-12);
      expect(u + (each + 0.5) / COLUMNS).toBeGreaterThanOrEqual(to - 1e-12);
    }
  });

  it('is laid onward from the side the shelf is fetched up to — so an answer is all new shelf, not half of it again', () => {
    const half = (WINDOW_EACH_MAX + 0.5) / COLUMNS;
    // scrolled right to the end of what is fetched: the window runs on from there
    const onward = windowFor(0.4, 0.45, [[0, 0.4], [0.8, 0.9]], COLUMNS);
    expect(onward.u).toBeCloseTo(0.4 + half, 12);
    // scrolled left to the start of what is fetched: back from there
    const back = windowFor(0.4, 0.45, [[0.45, 1]], COLUMNS);
    expect(back.u).toBeCloseTo(0.45 - half, 12);
    // a gap with the shelf fetched on both sides, or on neither: its middle
    expect(windowFor(0.4, 0.45, [[0, 0.4], [0.45, 1]], COLUMNS).u).toBeCloseTo(0.425, 12);
    expect(windowFor(0.4, 0.45, [[0, 0.2]], COLUMNS).u).toBeCloseTo(0.425, 12);
    // the last stretch of the shelf: the window ends with the shelf, and still covers the gap
    const end = windowFor(1 - half, 1, [[0, 1 - half]], COLUMNS);
    expect(end.u).toBe(1);
    expect(end.u - half).toBeLessThanOrEqual(1 - half + 1e-12);
    const start = windowFor(0, half, [[half, 1]], COLUMNS);
    expect(start.u).toBe(0);
    expect(start.u + half).toBeGreaterThanOrEqual(half - 1e-12);
  });
});

describe('stripLayout: the whole shelf as one drawing', () => {
  /** The strip of a shelf after each of these windows, first to last. */
  const stripOf = (...windows: ShelfWindow[]): ShelfStrip => windows.slice(1).reduce((s, w) => addWindow(s, w), openStrip(windows[0]!));
  const all = (layout: ShelfLayout) => layout.bays.flatMap((b) => b.slots);
  const own = (x: number, id: string, level = 2) => ({
    location: { id, product_id: id, floor_id: 'f1', x, y: 4.5, rot: 0, meta: JSON.stringify({ shelf_level: level }) },
    product: product(id),
  });
  const inlineOf = (...pins: ReturnType<typeof own>[]) => computeShelfLayout(shelf, pins)!.bays.flatMap((b) => b.slots);
  // the middle of column c of the shelf, as a share of its length
  const column = (c: number, of = COLUMNS) => (c + 0.5) / of;

  it('is as wide as the shelf is, fetched or not: its scale never moves as stretches arrive', () => {
    const first = stripLayout(shelf, stripOf(win(0.1, 0.12, [slot('a', 'a', 1, 0.1)])))!;
    const later = stripLayout(shelf, stripOf(
      win(0.1, 0.12, [slot('a', 'a', 1, 0.1)]),
      win(0.5, 0.52, [slot('b', 'b', 1, 0.5)]),
      win(0.9, 0.92, [slot('c', 'c', 1, 0.9)]),
    ))!;
    expect(first.columns).toBe(COLUMNS);
    expect(later.columns).toBe(COLUMNS);
    expect(all(later).map((s) => s.locationId).sort()).toEqual(['a', 'b', 'c']);
    // the facing fetched first has not moved
    expect(all(first).find((s) => s.locationId === 'a')).toEqual(all(later).find((s) => s.locationId === 'a'));
    expect(first.label).toBe('Chips & Savoury Snacks');
    expect(first.levels).toBe(3);
  });

  it('puts each facing in the column its place says — a stretch fetched late lands where it belongs', () => {
    // the bottom board at 10%, 50% and 90% of the shelf, fetched middle first; one facing above the first
    const slots = all(stripLayout(shelf, stripOf(
      win(0.49, 0.51, [slot('b', 'b', 1, 0.5)]),
      win(0.09, 0.11, [slot('a', 'a', 1, 0.1), slot('d', 'd', 3, 0.1)]),
      win(0.89, 0.91, [slot('c', 'c', 1, 0.9)]),
    ))!);
    const u = (id: string) => slots.find((s) => s.locationId === id)!.u;
    expect(u('a')).toBeCloseTo(column(Math.floor(0.1 * COLUMNS)), 10);
    expect(u('b')).toBeCloseTo(column(Math.floor(0.5 * COLUMNS)), 10);
    expect(u('c')).toBeCloseTo(column(Math.floor(0.9 * COLUMNS)), 10);
    // the top facing shares the first one's column
    expect(u('d')).toBeCloseTo(u('a'), 12);
    expect(slots.find((s) => s.locationId === 'd')!.level).toBe(3);
  });

  it('gives every facing an even share of the board, so neighbours never overlap', () => {
    const slots = ['a', 'b', 'c', 'd', 'e'].map((id, i) => slot(id, id, 2, 0.5 + (i + 0.5) / COLUMNS));
    const layout = stripLayout(shelf, stripOf(win(0.4, 0.6, slots)))!;
    for (const s of all(layout)) expect(s.facingWidth).toBeCloseTo(layout.width / COLUMNS, 12);
  });

  it('two facings of one board in one column share it, side by side', () => {
    const layout = stripLayout(shelf, stripOf(win(0.4, 0.42, [slot('a', 'a', 1, 0.4), slot('b', 'b', 1, 0.4)])))!;
    const a = all(layout).find((s) => s.locationId === 'a')!;
    const b = all(layout).find((s) => s.locationId === 'b')!;
    const c = Math.floor(0.4 * COLUMNS);
    expect(a.u).toBeCloseTo((c + 0.25) / COLUMNS, 10);
    expect(b.u).toBeCloseTo((c + 0.75) / COLUMNS, 10);
    expect(a.facingWidth).toBeCloseTo(b.facingWidth, 12);
    expect(a.facingWidth).toBeCloseTo(layout.width / COLUMNS / 2, 12);
  });

  it('draws the store\'s own facings wherever on the shelf they stand — the fetched stretches do not decide', () => {
    const layout = stripLayout(shelf, stripOf(win(0.3, 0.4, [slot('a', 'a', 1, 0.35)])), inlineOf(own(12.1, 'in'), own(10.4, 'out')))!;
    expect(all(layout).map((s) => s.locationId).sort()).toEqual(['a', 'in', 'out']);
    // one column for each of them
    expect(layout.columns).toBe(COLUMNS + 2);
  });

  it("gives the store's own facing a column of its own where it stands — the catalogue's step around it", () => {
    // the catalogue: two facings of the bottom board at 34.1% and 35.9% of the shelf, one above the first…
    const catalogue = win(0.3, 0.4, [slot('a', 'a', 1, 0.341), slot('b', 'b', 1, 0.359), slot('d', 'd', 2, 0.341)]);
    // …and the store's own facing of the bottom board stands between them, at 35%
    const layout = stripLayout(shelf, stripOf(catalogue), inlineOf(own(12.11, 'in', 1)))!;
    const slots = all(layout);
    expect(slots.filter((s) => s.level === 1).sort((x, y) => x.u - y.u).map((s) => s.locationId)).toEqual(['a', 'in', 'b']);
    expect(slots.find((s) => s.locationId === 'd')!.u).toBeCloseTo(slots.find((s) => s.locationId === 'a')!.u, 12);
    // one column more, and every facing an even share of the board
    expect(layout.columns).toBe(COLUMNS + 1);
    for (const s of slots) expect(s.facingWidth).toBeCloseTo(layout.width / (COLUMNS + 1), 12);
  });

  it("lets the store's own facings at one place share a column — one to a board, the next one over", () => {
    const layout = stripLayout(
      shelf,
      stripOf(win(0.3, 0.6, [slot('x', 'x', 1, 0.351), slot('y', 'y', 1, 0.581)])),
      inlineOf(own(13, 'a', 1), own(13, 'b', 2), own(13, 'c', 2), own(13, 'd', 3)),
    )!;
    // four of the store's own at the shelf's centre — boards 1, 2, 2 and 3 — make two columns there
    const n = COLUMNS + 2;
    const u = (id: string) => all(layout).find((s) => s.locationId === id)!.u;
    const centre = Math.floor(0.5 * COLUMNS);
    expect(u('a')).toBeCloseTo(column(centre, n), 10);
    expect(u('b')).toBeCloseTo(u('a'), 12);
    expect(u('d')).toBeCloseTo(u('a'), 12);
    expect(u('c')).toBeCloseTo(column(centre + 1, n), 10);
    // …and the catalogue's facings stand two columns further right than they would alone
    expect(u('x')).toBeCloseTo(column(Math.floor(0.351 * COLUMNS), n), 10);
    expect(u('y')).toBeCloseTo(column(Math.floor(0.581 * COLUMNS) + 2, n), 10);
    for (const s of all(layout)) expect(s.facingWidth).toBeCloseTo(layout.width / n, 12);
  });

  it('has nothing to draw for a shelf nothing was fetched of, and is null for a shelf with no rect to draw', () => {
    const bare = stripLayout(shelf, openStrip(win(0.3, 0.4, [])))!;
    expect(all(bare)).toEqual([]);
    expect(bare.columns).toBe(COLUMNS);
    const line: MapElement = { ...shelf, shape: 'polyline', geom: [[0, 0], [1, 1]] as never };
    expect(stripLayout(line, openStrip(win(0.3, 0.4, [])))).toBeNull();
  });
});
