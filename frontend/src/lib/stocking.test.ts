/** What stands on a 3D map's shelves, and the cut-back on big floors — with
 *  the experimental switch that lifts it (stocking.ts). */
import { describe, it, expect } from 'vitest';
import { buildStocking, stockingIsHeavy, HEAVY_PINS, FOCUS_AREA_M, type Pin } from './stocking';
import type { MapElement } from '../types';

const shelf: MapElement = {
  id: 'sh1', floor_id: 'f1', type: 'shelf', shape: 'rect', geom: { x: 5, y: 6, w: 20, h: 1, rot: 0 }, label: 'Aisle 1', color: '', meta: '', z_index: 0,
};

/** `n` pinned products spread along the shelf, each with a photo of its own. */
const pins = (n: number): Pin[] =>
  Array.from({ length: n }, (_, i) => ({
    location: { id: `l${i}`, product_id: `p${i}`, x: 5 + (20 * i) / n, y: 6.5 },
    product: { name: `Item ${i}`, category_color: '#2f6f3e', image_url: `/media/item-${i}.jpg` },
  }));

/** Nothing searched, nothing under the cursor. */
const idle = { focusPinId: null, focusPinIds: null, hoverLoc: null };

/** How far `p` stands from the searched pin. */
const from = (searched: Pin, p: Pin) => Math.hypot(p.location.x - searched.location.x, p.location.y - searched.location.y);

describe('when a floor’s stocking is cut back', () => {
  it('is not up to the limit of pinned items, and is one past it', () => {
    expect(stockingIsHeavy(HEAVY_PINS, true, false)).toBe(false);
    expect(stockingIsHeavy(HEAVY_PINS + 1, true, false)).toBe(true);
  });

  it('the experimental switch lifts it, however far past the limit the floor is', () => {
    expect(stockingIsHeavy(1100, true, true)).toBe(false);
  });

  it('hidden items — the groups view — stay hidden whatever the switch says', () => {
    expect(stockingIsHeavy(10, false, true)).toBe(true);
    expect(buildStocking(pins(10), [shelf], idle, stockingIsHeavy(10, false, true))).toEqual([]);
  });
});

describe('the facings of a floor', () => {
  it('a light floor: every pinned item, a stack on each board, painted with its photo', () => {
    const items = buildStocking(pins(160), [shelf], idle, stockingIsHeavy(160, true, false));
    expect(items).toHaveLength(160);
    expect(items.every((s) => s.photo === `/media/item-${items.indexOf(s)}.jpg`)).toBe(true);
    // the shelf's four boards, by default
    expect(new Set(items.map((s) => s.zs?.length))).toEqual(new Set([4]));
    expect(items.some((s) => s.focused || s.hovered)).toBe(false);
  });

  it('the owner’s cropped photo is the one shown; the full photo stands in for it', () => {
    const [full, cropped] = pins(2);
    const items = buildStocking(
      [full!, { ...cropped!, product: { ...cropped!.product, image_crop_url: '/media/item-1-crop.jpg' } }],
      [shelf],
      idle,
      false
    );
    expect(items.map((s) => s.photo)).toEqual(['/media/item-0.jpg', '/media/item-1-crop.jpg']);
  });

  it('a heavy floor stocks nothing until something is searched', () => {
    expect(buildStocking(pins(600), [shelf], idle, stockingIsHeavy(600, true, false))).toEqual([]);
  });

  it('…and then only the searched item’s neighbourhood, one board each', () => {
    const all = pins(600);
    const searched = all[300]!;
    const items = buildStocking(all, [shelf], { ...idle, focusPinId: searched.location.id }, true);
    const nearby = all.filter((p) => from(searched, p) <= FOCUS_AREA_M);
    expect(nearby.length).toBeGreaterThan(1); // the neighbourhood is more than the item itself
    expect(items).toHaveLength(nearby.length);
    expect(items.every((s) => s.zs?.length === 1)).toBe(true);
    // the searched item alone is marked, standing where its pin does
    const focused = items.filter((s) => s.focused);
    expect(focused).toHaveLength(1);
    expect(focused[0]!.x).toBeCloseTo(searched.location.x, 6);
  });

  it('a pin too far from any shelf gets no facing', () => {
    const lost: Pin = { location: { id: 'lost', product_id: 'px', x: 38, y: 28 }, product: { name: 'Lost' } };
    const items = buildStocking([...pins(3), lost], [shelf], idle, false);
    expect(items).toHaveLength(3);
  });

  it('the pin under the cursor is the one lifted — the whole of its stack', () => {
    const items = buildStocking(pins(3), [shelf], { ...idle, hoverLoc: 'l1' }, false);
    const lifted = items.filter((s) => s.hovered);
    expect(lifted).toHaveLength(1); // one item per pin: its four boards are what stockFaces lifts
    expect(lifted[0]!.zs).toHaveLength(4);
    expect(lifted[0]!.x).toBeCloseTo(5 + 20 / 3, 6); // the second pin along the shelf
  });
});

describe('the experimental switch, on a big floor', () => {
  it('stocks every shelf the way a small one is stocked: full stacks, photos and all, with nothing searched', () => {
    const all = pins(1100);
    const items = buildStocking(all, [shelf], idle, stockingIsHeavy(all.length, true, true));
    expect(items).toHaveLength(1100);
    expect(items.every((s) => s.photo && s.zs?.length === 4)).toBe(true);
  });
});
