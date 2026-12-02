/** Facing photos on a planogram — the frame round one (its own proportions,
 *  standing on the board, centred in its slot — a quarter-turn swaps which way
 *  those run), and the homepage's stocked example layout. */
import { describe, it, expect } from 'vitest';
import type { MapElement, Product, ProductLocation } from '../types';
import { computeShelfLayout, fitFacingImage, photoTurn, stockedLayout, type ShelfLayout, type ShelfSlot } from './shelfLayout';

const near = (a: number, b: number) => expect(a).toBeCloseTo(b, 6);

describe('fitFacingImage', () => {
  // a slot 60 wide × 80 tall (px), as the planogram draws it
  const slot = { w: 60, h: 80 };

  it('a tall bottle fills the slot height, centred, with a frame its own width', () => {
    const f = fitFacingImage(slot, { w: 200, h: 500 }, 0);
    expect(f.h).toBe(80);
    near(f.w, 32);
    near(f.x, 14); // (60 − 32) / 2
    near(f.y, 0); // standing on the board: the slot's bottom edge
    near(f.cx, 30);
    near(f.cy, 40);
  });

  it('a wide box fills the slot width and stands on the board, not floating', () => {
    const f = fitFacingImage(slot, { w: 400, h: 200 }, 0);
    expect(f.w).toBe(60);
    near(f.h, 30);
    near(f.x, 0);
    near(f.y, 50); // 80 − 30
  });

  it('a quarter-turn swaps the proportions: a landscape photo stands upright in a tall slot', () => {
    const upright = fitFacingImage(slot, { w: 400, h: 200 }, 0);
    const turned = fitFacingImage(slot, { w: 400, h: 200 }, 90);
    near(turned.w, 40); // 200 × (80 / 400)
    near(turned.h, 80);
    expect(turned.deg).toBe(90);
    // the <image> keeps its own landscape box, centred where it will be turned
    near(turned.image.w, 80);
    near(turned.image.h, 40);
    near(turned.image.x + turned.image.w / 2, turned.cx);
    near(turned.image.y + turned.image.h / 2, turned.cy);
    // three quarters round it stands the same way as at one; half way, as taken
    near(fitFacingImage(slot, { w: 400, h: 200 }, 270).w, turned.w);
    near(fitFacingImage(slot, { w: 400, h: 200 }, 180).w, upright.w);
    expect(fitFacingImage(slot, { w: 400, h: 200 }, 270).deg).toBe(270);
  });

  it('a square photo is bound by the slot width', () => {
    const f = fitFacingImage(slot, { w: 100, h: 100 }, 0);
    near(f.w, 60);
    near(f.h, 60);
    near(f.y, 20);
  });
});

describe('photoTurn', () => {
  it('snaps to the quarter-turns and wraps', () => {
    expect(photoTurn(95)).toBe(90);
    expect(photoTurn(-90)).toBe(270);
    expect(photoTurn(450)).toBe(90);
    expect(photoTurn(0)).toBe(0);
  });
  it('anything that is not a number is no turn', () => {
    expect(photoTurn(undefined)).toBe(0);
    expect(photoTurn('sideways')).toBe(0);
    expect(photoTurn({})).toBe(0);
  });
});

/* ---- the homepage's stocked example: every product in a run of facings ---- */

const slot = (id: string, level: number, u: number): ShelfSlot => ({
  product: { id: `p-${id}`, name: id, price: 3.5 } as unknown as Product,
  locationId: id,
  u,
  level,
  facingWidth: 1,
  rot: 0,
});
const board = (levels: number, slots: ShelfSlot[]): ShelfLayout => ({
  shelfId: 's',
  label: 'Coffee',
  width: 6,
  depth: 0.6,
  levels,
  outside: [],
  meta: { bays: 4, levels, planWidth: 6, planDepth: 0.6, rowH: 112 },
  bays: [{ index: 0, from: 0, to: 6, slots }],
});
const row = (l: ShelfLayout, level: number) => l.bays.flatMap((b) => b.slots).filter((s) => s.level === level);
/** A row as the products its facings belong to, in order ("l1-0#2" is a copy of "l1-0"). */
const productsOf = (r: ShelfSlot[]) => r.map((s) => s.locationId.replace(/#\d+$/, ''));
/** The lengths of the runs in a row: products [a, a, b, c, c] → [2, 1, 2]. */
const runLengths = (r: ShelfSlot[]): number[] => {
  const out: number[] = [];
  let current: string | null = null;
  for (const id of productsOf(r)) {
    if (id === current) out[out.length - 1]! += 1;
    else {
      out.push(1);
      current = id;
    }
  }
  return out;
};

describe('stockedLayout', () => {
  // a compact board as the homepage picks it: three rows of four products
  const coffee = board(3, [1, 2, 3].flatMap((level) => [0.125, 0.375, 0.625, 0.875].map((u, i) => slot(`l${level}-${i}`, level, u))));

  it('repeats every product in a run, side by side on its own row, and fills the row edge to edge', () => {
    const l = stockedLayout(coffee);
    for (let level = 1; level <= 3; level++) {
      const r = row(l, level);
      expect(r.length).toBe(12);
      const ids = productsOf(r);
      expect(new Set(ids)).toEqual(new Set([0, 1, 2, 3].map((i) => `l${level}-${i}`)));
      // a run is contiguous: once left, a product never comes back
      for (let i = 1; i < ids.length; i++) {
        expect(ids[i] === ids[i - 1] || !ids.slice(0, i).includes(ids[i]!)).toBe(true);
      }
      // facings butt together across the whole shelf
      expect(r.reduce((a, s) => a + s.facingWidth, 0)).toBeCloseTo(l.width, 9);
      expect(r.every((s) => s.level === level)).toBe(true);
    }
  });

  it("marks a copy in its id, and never repeats an id — a run can't collide in React", () => {
    const ids = stockedLayout(coffee).bays.flatMap((b) => b.slots).map((s) => s.locationId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('l1-0');
    expect(ids).toContain('l1-0#2');
    expect(ids).toContain('l1-0#3');
  });

  it('varies the run lengths a little, while every row still holds 12 facings', () => {
    const l = stockedLayout(coffee);
    for (let level = 1; level <= 3; level++) {
      const lengths = runLengths(row(l, level));
      expect(lengths.reduce((a, b) => a + b, 0)).toBe(12);
      expect(new Set(lengths).size).toBeGreaterThan(1); // not four equal blocks
      expect(lengths.every((n) => n >= 2)).toBe(true);
    }
  });

  it('a row with more products than there are facings to give still shows every one', () => {
    const many = board(1, Array.from({ length: 20 }, (_, i) => slot(`m${i}`, 1, (i + 0.5) / 20)));
    const r = row(stockedLayout(many), 1);
    expect(r.length).toBe(20);
    expect(new Set(r.map((s) => s.locationId)).size).toBe(20);
  });

  it('is sized like a shelf section, in bays about a metre and a quarter wide', () => {
    const l = stockedLayout(coffee);
    expect(l.width).toBeCloseTo(12 * 0.14, 9);
    expect(l.meta.planWidth).toBe(l.width);
    expect(l.meta.bays).toBe(Math.round(l.width / 1.25));
    expect(l.levels).toBe(3);
  });

  it('leaves the board it was given alone, and keeps each facing’s photo turn', () => {
    const turned = board(1, [{ ...slot('t', 1, 0.5), rot: 90 }]);
    const before = JSON.stringify(turned);
    const out = stockedLayout(turned, { perRow: 4 });
    expect(out.bays.flatMap((b) => b.slots).every((s) => s.rot === 90)).toBe(true);
    expect(JSON.stringify(turned)).toBe(before);
  });
});

/* ---- the real placement (the editor's planogram): a row wider than the shelf ---- */

const shelf = {
  id: 'sh', floor_id: 'f', type: 'shelf', shape: 'rect',
  geom: { x: 0, y: 0, w: 2, h: 0.6, rot: 0 }, label: 'Soda', color: '', z_index: 1,
  meta: '{"planWidth":2,"levels":1}',
} as unknown as MapElement;
const pin = (i: number, w: number, u: number) => ({
  location: { id: `l${i}`, product_id: `p${i}`, floor_id: 'f', x: u * 2, y: 0.3, rot: 0, meta: JSON.stringify({ w, shelf_level: 1 }) } as ProductLocation,
  product: { id: `p${i}`, name: 'x' } as unknown as Product,
});
const widthsOf = (pins: ReturnType<typeof pin>[]) => computeShelfLayout(shelf, pins)!.bays.flatMap((b) => b.slots).map((s) => s.facingWidth);

describe('computeShelfLayout — a row wider than the shelf is fitted', () => {
  it('scales an over-wide row’s facings down together so the row fits (16 metre-wide items on a 2 m shelf)', () => {
    const widths = widthsOf(Array.from({ length: 16 }, (_, i) => pin(i, 1, (i + 0.5) / 16)));
    expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(2, 9);
    for (const w of widths) expect(w).toBeCloseTo(0.125, 9);
  });
  it('keeps their proportions: a facing twice as wide stays twice as wide', () => {
    expect(widthsOf([pin(0, 2, 0.2), pin(1, 1, 0.5), pin(2, 1, 0.8)])).toEqual([1, 0.5, 0.5]); // 4 m on 2 m → halved
  });
  it('leaves a row that fits exactly as its facings say', () => {
    expect(widthsOf([pin(0, 0.3, 0.25), pin(1, 0.5, 0.75)])).toEqual([0.3, 0.5]);
  });
});
