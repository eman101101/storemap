/** What a point on the 2D map takes hold of: the pin it grabs, the fixture it
 *  hits, and the shelves a dragged shelf lines up with. */
import { describe, it, expect } from 'vitest';
import { hitElement, isPickablePin, nearestPin, pinHitDistance, snapToShelves, textLabelBox } from './mapPicking';
import { parseElement } from '../types';
import type { MapElement, MapPin, Product } from '../types';
import type { ShelfAnchor } from './geometry';

const product: Product = {
  id: 'p1', store_id: 's1', category_id: null, name: 'Cola', brand: '', sku: '', barcode: '', description: '', price: null, image_url: '', image_crop_url: '',
};
/** A pin at (x, y), its meta as the editor writes it. */
const pin = (id: string, x: number, y: number, meta: Record<string, unknown> = {}): MapPin => ({
  location: { id, product_id: 'p1', floor_id: 'f1', x, y, rot: 0, meta: JSON.stringify(meta) },
  product,
});
/** A rect fixture of any type on the floor. */
const rect = (id: string, type: MapElement['type'], r: { x: number; y: number; w: number; h: number; rot?: number }, meta: Record<string, unknown> = {}): MapElement =>
  parseElement({ id, floor_id: 'f1', type, shape: 'rect', geometry: JSON.stringify({ rot: 0, ...r }), label: '', color: '', meta: JSON.stringify(meta), z_index: 0 });
const shelf = (id: string, x: number, y: number, w = 2, h = 1, rot = 0): MapElement => rect(id, 'shelf', { x, y, w, h, rot });
const point = (id: string, x: number, y: number, meta: Record<string, unknown> = {}): MapElement =>
  parseElement({ id, floor_id: 'f1', type: 'entrance', shape: 'point', geometry: JSON.stringify({ x, y }), label: '', color: '', meta: JSON.stringify(meta), z_index: 0 });
/** An anchor on a shelf face at (x, y), the face's outward normal (nx, ny). */
const anchor = (x: number, y: number, nx: number, ny: number): ShelfAnchor => ({ x, y, nx, ny, el: shelf('s', 0, 0) });
const at = (x: number, y: number) => ({ x, y });

describe('isPickablePin — only a pin that renders can be grabbed', () => {
  it('an item’s pin is grabbed while items show; a group’s pin always; a planogram-only facing never', () => {
    expect(isPickablePin(pin('a', 0, 0), true)).toBe(true);
    expect(isPickablePin(pin('a', 0, 0), false)).toBe(false); // groups view: items are off the map
    expect(isPickablePin(pin('g', 0, 0, { groupPin: 1 }), true)).toBe(true);
    expect(isPickablePin(pin('g', 0, 0, { groupPin: 1 }), false)).toBe(true);
    expect(isPickablePin(pin('f', 0, 0, { groupOnly: 1 }), true)).toBe(false);
    expect(isPickablePin(pin('f', 0, 0, { groupOnly: 1, groupPin: 1 }), false)).toBe(false);
    expect(isPickablePin(pin('b', 0, 0, { groupOnly: true }), true)).toBe(false); // the flags are read truthy
  });
});

describe('pinHitDistance — to the pin as it is drawn', () => {
  const loc = { x: 4, y: 4, meta: '{}' };

  it('a free-standing pin is a small square at its location', () => {
    expect(pinHitDistance(loc, at(4, 4), null)).toBe(0);
    expect(pinHitDistance(loc, at(4.5, 4), null)).toBeCloseTo(0.29, 9); // 0.42 m wide: 0.21 either way
    expect(pinHitDistance(loc, at(4, 4.1), undefined)).toBe(0); // never negative
    const sized = { ...loc, meta: JSON.stringify({ pinW: 2 }) };
    expect(pinHitDistance(sized, at(4.8, 4), null)).toBe(0);
    expect(pinHitDistance(sized, at(6.5, 4), null)).toBeCloseTo(1.5, 9);
  });

  it('an anchored pin is a bar along the shelf edge: 0.5 m long and 0.2 m deep unless its meta says', () => {
    const level = anchor(4, 4, 0, -1); // a face running across the map
    expect(pinHitDistance(loc, at(4, 4), level)).toBe(0);
    expect(pinHitDistance(loc, at(4.2, 4), level)).toBe(0);
    expect(pinHitDistance(loc, at(4.5, 4), level)).toBeCloseTo(0.25, 9); // 0.25 past the end of the bar
    expect(pinHitDistance(loc, at(4, 3.8), level)).toBeCloseTo(0.1, 9); // 0.1 off the face
    expect(pinHitDistance(loc, at(4.6, 3.7), level)).toBeCloseTo(Math.hypot(0.35, 0.2), 9); // off its corner
    const group = { ...loc, meta: JSON.stringify({ pinW: 6, pinH: 0.3 }) };
    expect(pinHitDistance(group, at(6.9, 4), level)).toBe(0);
    expect(pinHitDistance(group, at(7.2, 4), level)).toBeCloseTo(0.2, 9);
  });

  it('follows the face round: on an upright face the bar runs up and down, its depth off the side', () => {
    const upright = anchor(4, 4, 1, 0); // a face looking east
    expect(pinHitDistance(loc, at(4, 4.2), upright)).toBe(0);
    expect(pinHitDistance(loc, at(4.05, 4.2), upright)).toBe(0);
    expect(pinHitDistance(loc, at(4.3, 4), upright)).toBeCloseTo(0.2, 9); // 0.3 off the face: the depth runs east here
    expect(pinHitDistance(loc, at(4.2, 4.5), upright)).toBeCloseTo(Math.hypot(0.25, 0.1), 9);
  });

  it('an anchor with no normal is only a point: the square stands there, not at the raw location', () => {
    const far = { x: 1, y: 1, meta: '{}' };
    expect(pinHitDistance(far, at(5, 5), { x: 5, y: 5 })).toBe(0);
    expect(pinHitDistance(far, at(5.5, 5), { x: 5, y: 5 })).toBeCloseTo(0.29, 9);
    expect(pinHitDistance(far, at(1, 1), { x: 5, y: 5 })).toBeGreaterThan(3); // the location itself is not where it draws
  });
});

describe('nearestPin — the pin a point of the floor grabs', () => {
  // pins a hair wide, so that a distance is where they stand
  const dot = (id: string, x: number, y: number, meta: Record<string, unknown> = {}) => pin(id, x, y, { pinW: 0, ...meta });
  const none = new Map<string, ShelfAnchor | null>();
  const grab = (pins: MapPin[], grabPx: number, scale = 10, showItems = true) =>
    nearestPin(pins, at(0, 0), none, scale, grabPx, showItems)?.location.id ?? null;

  it('is the pickable pin nearest, within so many px of the point', () => {
    expect(grab([dot('far', 3, 0), dot('near', 1, 0)], 12)).toBe('near');
    expect(grab([], 12)).toBeNull();
    // 12 px at 10 px/m: 1.2 m, and the very edge of that is a hair too far
    expect(grab([dot('a', 1.19, 0)], 12)).toBe('a');
    expect(grab([dot('a', 1.21, 0)], 12)).toBeNull();
    expect(grab([dot('a', 1.2, 0)], 12)).toBeNull();
    // the products filter and the placement hover reach 16 px: a point 1.5 m out is theirs
    expect(grab([dot('a', 1.5, 0)], 12)).toBeNull();
    expect(grab([dot('a', 1.5, 0)], 16)).toBe('a');
  });

  it('never reaches less than half a metre, however far in the floor is zoomed', () => {
    expect(grab([dot('a', 0.49, 0)], 12, 100)).toBe('a'); // 12 px would be only 0.12 m
    expect(grab([dot('a', 0.51, 0)], 12, 100)).toBeNull();
  });

  it('two as near as each other: the first in the list wins', () => {
    const [left, right] = [dot('left', -1, 0), dot('right', 1, 0)];
    expect(grab([left, right], 12)).toBe('left');
    expect(grab([right, left], 12)).toBe('right');
  });

  it('skips the pins that do not render, wherever they stand', () => {
    const facing = dot('facing', 0, 0, { groupOnly: 1 });
    const item = dot('item', 0.1, 0);
    const group = dot('group', 0.2, 0, { groupPin: 1 });
    expect(grab([facing, item], 12)).toBe('item');
    expect(grab([item, group], 12, 10, false)).toBe('group'); // groups view: the item's pin is off the map
    expect(grab([facing, item], 12, 10, false)).toBeNull();
  });

  it('measures an anchored pin by its bar, from the anchors by location id', () => {
    // a group pin 6 m long, drawn on a shelf edge at y = 4: grabbed anywhere along it, metres from where it is recorded
    const group = pin('g', 1.1, 4, { groupPin: 1, pinW: 6, pinH: 0.3 });
    const anchors = new Map<string, ShelfAnchor | null>([['g', { x: 4, y: 4, nx: 0, ny: -1, el: shelf('s', 1, 4, 8, 0.65) }]]);
    expect(nearestPin([group], at(6.5, 4), anchors, 10, 12, true)?.location.id).toBe('g');
    // with no anchor it is only a square where it is recorded
    expect(nearestPin([group], at(6.5, 4), none, 10, 12, true)).toBeNull();
    expect(nearestPin([group], at(1.1, 4), none, 10, 12, true)?.location.id).toBe('g');
  });
});

describe('hitElement — the fixture a point of the floor is on', () => {
  const floor = () => rect('z', 'zone', { x: 0, y: 0, w: 20, h: 14 });
  const one = () => shelf('a', 2, 4);

  it('is the one drawn topmost, and the edge counts for a little way out', () => {
    // 7 px at 10 px/m: 0.7 m
    expect(hitElement([floor(), one()], at(3, 4.5), 10)?.id).toBe('a');
    expect(hitElement([one(), floor()], at(3, 4.5), 10)?.id).toBe('z');
    expect(hitElement([one()], at(4.6, 4.5), 10)?.id).toBe('a'); // 0.6 m past its end
    expect(hitElement([one()], at(4.8, 4.5), 10)).toBeNull();
    // zoomed in to 100 px/m: never less than 0.25 m
    expect(hitElement([one()], at(4.2, 4.5), 100)?.id).toBe('a');
    expect(hitElement([one()], at(4.3, 4.5), 100)).toBeNull();
    expect(hitElement([], at(3, 4.5), 10)).toBeNull();
    expect(hitElement([one()], at(15, 1), 10)).toBeNull();
  });

  it('a point — an entrance, a POI — wins over whatever area is drawn above it', () => {
    const door = point('door', 3, 4.5);
    expect(hitElement([door, floor()], at(3, 4.5), 10)?.id).toBe('door');
    expect(hitElement([floor(), door], at(3, 4.5), 10)?.id).toBe('door');
    // it is small, so it is given twice the reach: 2 m here
    expect(hitElement([door, floor()], at(4.9, 4.5), 10)?.id).toBe('door');
    expect(hitElement([door, floor()], at(5.1, 4.5), 10)?.id).toBe('z');
    // two points: the topmost
    expect(hitElement([point('poi', 3, 4.5), door], at(3, 4.5), 10)?.id).toBe('door');
  });

  it('never a locked fixture', () => {
    const locked = { locked: true };
    const bolted = () => rect('b', 'shelf', { x: 2, y: 4, w: 2, h: 1 }, locked);
    expect(hitElement([shelf('a', 2, 4), bolted()], at(3, 4.5), 10)?.id).toBe('a'); // the one under it
    expect(hitElement([bolted()], at(3, 4.5), 10)).toBeNull();
    expect(hitElement([floor(), point('door', 3, 4.5, locked)], at(3, 4.5), 10)?.id).toBe('z'); // a locked point gives way too
  });
});

describe('snapToShelves — a dragged shelf lines up with its neighbours', () => {
  const dragged = () => shelf('d', 2, 4);
  /** The dragged shelf carried by (dx, dy), among its neighbours (and itself, as the canvas passes it its whole floor). */
  const snap = (dx: number, dy: number, others: MapElement[]) => snapToShelves(dragged(), dx, dy, [dragged(), ...others]);
  const offset = (got: { dx: number; dy: number }, dx: number, dy: number) => {
    expect(got.dx).toBeCloseTo(dx, 9);
    expect(got.dy).toBeCloseTo(dy, 9);
  };

  it('leaves the offset alone while nothing is near enough', () => {
    // every edge and centre of the dragged shelf stands 0.31 m beyond the neighbour's, both ways: just out of reach (0.3 m).
    // (Anywhere nearer and some pair of them is in reach: an edge, a centre, across the gap.)
    offset(snap(1.31, 1.31, [shelf('n', 5, 4)]), 1.31, 1.31);
    offset(snap(1.31, 1.31, []), 1.31, 1.31);
    // the very edge of the reach is still taken: its right edge 0.3 m past the neighbour's left
    offset(snap(1.3, 1.31, [shelf('n', 5, 4)]), 1, 1.31);
  });

  it('pulls an edge onto an edge, so two shelves butt together', () => {
    // its left edge lands 0.2 m short of the neighbour's: it is carried the rest of the way
    offset(snap(2.8, 0, [shelf('n', 5, 4)]), 3, 0);
    // dropped 0.2 m over the neighbour: its centre is pulled back onto the neighbour's edge
    offset(snap(2.2, 0, [shelf('n', 5, 4)]), 2, 0);
  });

  it('lines the rows up, so facing shelves match', () => {
    // 0.1 m off the neighbour's row: tops, bottoms and centres all come level
    offset(snap(1, 0.1, [shelf('n', 6, 4.2)]), 1, 0.2);
    // the row is already level and the gap is not: only the gap closes
    offset(snap(2.75, 0, [shelf('n', 5, 4)]), 3, 0);
  });

  it('of everything in reach, takes the nearest', () => {
    // its centre is 0.2 m from one shelf's edge, and its right edge 0.15 m from another's
    const shelves = [shelf('a', 5.4, 4, 1), shelf('b', 6.75, 4, 0.2)];
    offset(snap(2.6, 0, shelves), 2.75, 0);
    offset(snap(2.6, 0, [...shelves].reverse()), 2.75, 0); // listed the other way round: still the nearer one
  });

  it('a tie goes to the shelf met first', () => {
    // its left edge sits 0.2 m short of one shelf's left edge and 0.2 m past another's
    offset(snap(2.8, 0, [shelf('a', 5, 4), shelf('b', 4.6, 4)]), 3, 0);
    offset(snap(2.8, 0, [shelf('b', 4.6, 4), shelf('a', 5, 4)]), 2.6, 0);
  });

  it('ignores itself, a turned shelf, and anything that is not a shelf', () => {
    offset(snap(0.1, 0, []), 0.1, 0); // on its own it is not pulled back onto its own old place
    // a neighbour 0.2 m out of line — and the dragged shelf standing upright: no pull
    const upright = shelf('d', 4, 2, 6, 1, 90);
    offset(snapToShelves(upright, 2.8, 0, [upright, shelf('n', 5, 4)]), 2.8, 0);
    // a turned neighbour is never a guide
    offset(snap(2.8, 0, [shelf('n', 4, 3, 1, 6, 90)]), 2.8, 0);
    // …nor a zone or a wall laid out exactly like a shelf
    offset(snap(2.8, 0, [rect('n', 'zone', { x: 5, y: 4, w: 2, h: 1 })]), 2.8, 0);
    offset(snap(2.8, 0, [rect('n', 'wall', { x: 5, y: 4, w: 2, h: 1 })]), 2.8, 0);
  });
});

/** A text label (the editor's Add label tool): a point of interest that is its name alone. */
const textLabel = (id: string, x: number, y: number, label: string, meta: Record<string, unknown> = {}): MapElement =>
  parseElement({ id, floor_id: 'f1', type: 'poi', shape: 'point', geometry: JSON.stringify({ x, y }), label, color: '', meta: JSON.stringify({ textOnly: true, ...meta }), z_index: 1 });

describe('hitElement — a text label is taken hold of by its letters', () => {
  const zone = rect('z', 'zone', { x: 0, y: 0, w: 20, h: 14 });
  // "Cafe seating": twelve characters, 15 px each 0.56 wide — 100.8 px across, centred on (5, 5)
  const seated = textLabel('l', 5, 5, 'Cafe seating');

  it('a press anywhere on the writing takes the label, over the zone it stands on; past the writing, the zone', () => {
    expect(hitElement([zone, seated], at(5, 5), 20)?.id).toBe('l');
    expect(hitElement([zone, seated], at(5 + 2.4, 5), 20)?.id).toBe('l'); // near the far end of the "g"
    expect(hitElement([zone, seated], at(5 + 3.2, 5), 20)?.id).toBe('z');
    // above and below the line: a letter's height, and no further
    expect(hitElement([zone, seated], at(5, 5 + 0.8), 20)?.id).toBe('l');
    expect(hitElement([zone, seated], at(5, 5 + 1.2), 20)?.id).toBe('z');
  });

  it('the ground it covers is so many pixels, not metres: zoomed out it is narrower on the floor, and the panel\u2019s sizes scale it', () => {
    const across = (scale: number, el: MapElement = seated) => {
      const box = textLabelBox(el, scale)!;
      return box.x1 - box.x0;
    };
    expect(across(20)).toBeCloseTo(100.8 / 20, 9);
    expect(across(40)).toBeCloseTo(across(20) / 2, 9);
    expect(across(20, textLabel('b', 5, 5, 'Cafe seating', { labelScale: 1.9 }))).toBeCloseTo(across(20) * 1.9, 9);
    expect(textLabelBox(seated, 20)).toEqual({ x0: expect.closeTo(2.48, 9), x1: expect.closeTo(7.52, 9), y0: 5 - 0.5625, y1: 5 + 0.5625 });
  });

  it('a label with nothing written yet is its point alone', () => {
    const fresh = textLabel('f', 5, 5, '');
    expect(textLabelBox(fresh, 20)).toBeNull();
    expect(hitElement([zone, fresh], at(5.4, 5), 20)?.id).toBe('f');
    expect(hitElement([zone, fresh], at(6.5, 5), 20)?.id).toBe('z');
  });
});
