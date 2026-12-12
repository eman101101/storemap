/** Where a pin goes when its shelf moves (editor/pinFollow): which shelves
 *  count as moved, and which pins follow — the ones the user put on them. */
import { describe, expect, it } from 'vitest';
import type { MapElement, ProductLocation, RectGeom } from '../../types';
import { movedShelves, pinsFollowingShelves } from './pinFollow';

/** A rect shelf 4 m long and 1 m deep, its corner at (x, y). */
const shelf = (id: string, x: number, y: number, geom: Partial<RectGeom> = {}): MapElement => ({
  id, floor_id: 'f1', type: 'shelf', shape: 'rect', geom: { x, y, w: 4, h: 1, rot: 0, ...geom }, label: id, color: '', meta: '{}', z_index: 1,
});
const wall = (x: number): MapElement => ({
  id: 'wall', floor_id: 'f1', type: 'wall', shape: 'rect', geom: { x, y: 0, w: 1, h: 1, rot: 0 }, label: '', color: '', meta: '{}', z_index: 1,
});
const pin = (id: string, x: number, y: number, floorId = 'f1'): ProductLocation => ({ id, product_id: `p-${id}`, floor_id: floorId, x, y, rot: 0, meta: '{}' });

describe('movedShelves', () => {
  it('names the shelves whose place, size or turn differs from the start, and no others', () => {
    const start = [shelf('shifted', 0, 0), shelf('resized', 0, 5), shelf('turned', 0, 10), shelf('same', 0, 15)];
    const now = [shelf('shifted', 1, 0), shelf('resized', 0, 5, { w: 6 }), shelf('turned', 0, 10, { rot: 15 }), shelf('same', 0, 15)];
    expect([...movedShelves(start, now)]).toEqual(['shifted', 'resized', 'turned']);
  });

  it('a shelf that was not there when the gesture began has not moved, wherever it is', () => {
    expect(movedShelves([shelf('a', 0, 0)], [shelf('a', 0, 0), shelf('new', 9, 9)]).size).toBe(0);
  });

  it('it is shelves that are watched: a wall moved in the same frames is not one of them', () => {
    const start = [wall(0)];
    const now = [{ ...wall(3) } as MapElement];
    expect(movedShelves(start, now).size).toBe(0);
  });
});

describe('pinsFollowingShelves', () => {
  /** one shelf, `s`, owning the pins whose ids `owns` lists */
  const follows = (start: MapElement[], now: MapElement[], pins: ProductLocation[], owns: string[], floorId = 'f1') =>
    pinsFollowingShelves(start, now, pins, floorId, (loc) => (owns.includes(loc.id) ? 's' : null));

  it('a shelf that has moved carries the pins put on it by the same distance', () => {
    const milk = pin('milk', 1, 0.5);
    expect(follows([shelf('s', 0, 0)], [shelf('s', 2, 1)], [milk], ['milk'])).toEqual([{ location: milk, x: 3, y: 1.5 }]);
  });

  it('a shelf turned carries its pins round with it, about the centre the shelf had', () => {
    // 4 m by 1 m from (0, 0): its centre (2, 0.5); the pin 1.5 m right of it, on its middle line
    expect(follows([shelf('s', 0, 0)], [shelf('s', 0, 0, { rot: 90 })], [pin('milk', 3.5, 0.5)], ['milk']))
      .toEqual([{ location: pin('milk', 3.5, 0.5), x: 2, y: 2 }]);
  });

  it('a quarter turn back the other way, and a turn with a shift, land the pin in the same relative place', () => {
    // turned −90°: the pin to the right of the centre ends above it
    expect(follows([shelf('s', 0, 0)], [shelf('s', 0, 0, { rot: -90 })], [pin('milk', 3.5, 0.5)], ['milk']))
      .toEqual([{ location: pin('milk', 3.5, 0.5), x: 2, y: -1 }]);
    // …and then the whole shelf moved 10 m along
    expect(follows([shelf('s', 0, 0)], [shelf('s', 10, 0, { rot: -90 })], [pin('milk', 3.5, 0.5)], ['milk']))
      .toEqual([{ location: pin('milk', 3.5, 0.5), x: 12, y: -1 }]);
  });

  it('places are kept to the centimetre', () => {
    // 1 m right of the centre, turned 45°: (2 + cos 45°, 0.5 + sin 45°)
    const [f] = follows([shelf('s', 0, 0)], [shelf('s', 0, 0, { rot: 45 })], [pin('milk', 3, 0.5)], ['milk']);
    expect(f!.x).toBe(2.71);
    expect(f!.y).toBe(1.21);
  });

  it('only the pins put on the moved shelf follow — not one lying inside it that was never pinned there', () => {
    const onIt = pin('on-it', 1, 0.5);
    const inside = pin('inside', 2, 0.5);
    expect(follows([shelf('s', 0, 0)], [shelf('s', 2, 0)], [onIt, inside], ['on-it'])).toEqual([{ location: onIt, x: 3, y: 0.5 }]);
  });

  it('a pin of another shelf stays put, though that shelf is moved under it', () => {
    const onT = pin('on-t', 7, 0.5);
    // the pin stands on t; s is dragged across it, and must leave it alone
    const out = pinsFollowingShelves(
      [shelf('s', 0, 0), shelf('t', 6, 0)], [shelf('s', 5.5, 0), shelf('t', 6, 0)], [onT], 'f1', () => 't'
    );
    expect(out).toEqual([]);
  });

  it("a pin of the same shelf on another floor stays where it is", () => {
    const upstairs = pin('upstairs', 1, 0.5, 'f2');
    expect(follows([shelf('s', 0, 0)], [shelf('s', 2, 0)], [upstairs], ['upstairs'])).toEqual([]);
  });

  it('a shelf that only changed size keeps its pins where they are', () => {
    expect(follows([shelf('s', 0, 0)], [shelf('s', 0, 0, { w: 8, h: 2 })], [pin('milk', 1, 0.5)], ['milk'])).toEqual([]);
  });

  it('a shelf left where it began carries nothing', () => {
    expect(follows([shelf('s', 0, 0)], [shelf('s', 0, 0)], [pin('milk', 1, 0.5)], ['milk'])).toEqual([]);
  });
});
