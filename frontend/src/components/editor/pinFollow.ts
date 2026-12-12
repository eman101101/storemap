/** Where a pin goes when its shelf is moved from the editor — worked out
 *  once, when the gesture ends, from where the shelf stood when it began.
 *  Which pins follow is decided by ownership (editor/usePinStore): only the
 *  ones the user put on the shelf. */
import { isRectElement, type MapElement, type ProductLocation } from '../../types';

/** The rect shelves among `now` whose place, size or turn differs from
 *  `start` — the elements as they stood when the gesture began. A shelf that
 *  was not there then is not one of them: it has not moved. */
export function movedShelves(start: MapElement[], now: MapElement[]): Set<string> {
  const was = new Map(start.map((e) => [e.id, e]));
  const moved = new Set<string>();
  for (const el of now) {
    const b = was.get(el.id);
    if (!b || el.type !== 'shelf' || !isRectElement(el) || !isRectElement(b)) continue;
    const bg = b.geom;
    const ng = el.geom;
    if (bg.x !== ng.x || bg.y !== ng.y || bg.w !== ng.w || bg.h !== ng.h || (bg.rot ?? 0) !== (ng.rot ?? 0)) {
      moved.add(el.id);
    }
  }
  return moved;
}

/** A pin, and the place it moves to with its shelf. */
export interface PinFollow {
  location: ProductLocation;
  x: number;
  y: number;
}

/**
 * Where the pins of the rect shelves moved between `start` and `now` go.
 * Each pin keeps its place relative to its shelf: the shelf's own turn about
 * the centre it had at `start`, then its shift to where it is now — so a pin
 * a third of the way along stays a third of the way along, turned with it. A
 * shelf that only changed size keeps its pins where they are.
 *
 * A shelf dropped onto another shelf does not merge the two groups: its pins
 * keep their own group and just follow it. Moving an item between groups is
 * a deliberate per-item drag onto the other shelf — so there is no test of
 * whether a pin lies inside the shelf, only who owns it.
 */
export function pinsFollowingShelves(
  start: MapElement[],
  now: MapElement[],
  locations: ProductLocation[],
  floorId: string,
  ownerOf: (loc: ProductLocation) => string | null,
): PinFollow[] {
  const was = new Map(start.map((e) => [e.id, e]));
  const follows: PinFollow[] = [];
  for (const el of now) {
    const b = was.get(el.id);
    if (!b || b.type !== 'shelf' || el.type !== 'shelf' || !isRectElement(b) || !isRectElement(el)) continue;
    const dx = el.geom.x - b.geom.x;
    const dy = el.geom.y - b.geom.y;
    const turn = (el.geom.rot ?? 0) - (b.geom.rot ?? 0);
    if (!dx && !dy && !turn) continue;
    const a = (turn * Math.PI) / 180;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const bcx = b.geom.x + b.geom.w / 2;
    const bcy = b.geom.y + b.geom.h / 2;
    const ncx = el.geom.x + el.geom.w / 2;
    const ncy = el.geom.y + el.geom.h / 2;
    for (const loc of locations) {
      if (loc.floor_id !== floorId) continue;
      if (ownerOf(loc) !== el.id) continue;
      const lx = loc.x - bcx;
      const ly = loc.y - bcy;
      const nx = ncx + lx * cos - ly * sin;
      const ny = ncy + lx * sin + ly * cos;
      follows.push({ location: loc, x: Math.round(nx * 100) / 100, y: Math.round(ny * 100) / 100 });
    }
  }
  return follows;
}
