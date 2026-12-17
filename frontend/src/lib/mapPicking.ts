/**
 * What a point on the 2D map takes hold of: the product pin a press grabs —
 * measured against the pin as it is drawn — the fixture a click hits, and,
 * once a shelf is being dragged, the shelves it lines up with.
 */
import { elementContains, type ShelfAnchor, type WorldPt } from './geometry';
import { elementLocked, isShelfRect, isTextLabel, labelScaleOf, locationFlags, metaNumber, metaOf, type MapElement, type MapPin } from '../types';

/** Can the pointer grab this pin? Only pins that actually RENDER: planogram-
 *  only facings (groupOnly) never act as pins, so clicks pass through them to
 *  the group pin or fixture underneath. */
export function isPickablePin(p: { location: { meta?: string } }, showItems: boolean): boolean {
  const flags = locationFlags(p.location);
  if (flags.groupOnly) return false;
  return showItems || flags.groupPin;
}

/** Distance from a world point to the pin AS RENDERED. Anchored pins draw as
 *  a bar (meta.pinW × pinH) centred on their shelf-edge anchor — group pins
 *  are metres long and sit up to 1.4 m away from the raw location point — so
 *  clicks and hovers must measure against that bar, not the location, or most
 *  of the visible pin grabs the shelf underneath instead. */
export function pinHitDistance(
  loc: { x: number; y: number; meta?: string | null },
  w: WorldPt,
  anchor: (WorldPt & { nx?: number; ny?: number }) | null | undefined
): number {
  const m = metaOf(loc);
  const pinW = metaNumber(m, 'pinW') ?? null;
  const pinH = metaNumber(m, 'pinH') ?? null;
  if (anchor && typeof anchor.nx === 'number' && typeof anchor.ny === 'number') {
    const bw = (pinW ?? 0.5) / 2; // along the shelf edge
    const bh = (pinH ?? 0.2) / 2; // depth off the face
    const dx = w.x - anchor.x;
    const dy = w.y - anchor.y;
    const u = dx * -anchor.ny + dy * anchor.nx; // position along the bar
    const v = dx * anchor.nx + dy * anchor.ny;  // depth off the edge
    return Math.hypot(Math.max(0, Math.abs(u) - bw), Math.max(0, Math.abs(v) - bh));
  }
  // free-standing pin: a small square at the location
  const half = (pinW ?? 0.42) / 2;
  return Math.max(0, Math.hypot(w.x - (anchor?.x ?? loc.x), w.y - (anchor?.y ?? loc.y)) - half);
}

/** The pin a point of the floor grabs: of the pins that render, the one whose
 *  drawn marker is nearest, if that is within `grabPx` px of it (and never
 *  less than half a metre away, however far out the floor is zoomed). Two as
 *  near as each other: the one first in `pins` wins. */
export function nearestPin(
  pins: MapPin[], w: WorldPt, anchors: ReadonlyMap<string, ShelfAnchor | null>, scale: number, grabPx: number, showItems: boolean
): MapPin | null {
  const grabR = Math.max(0.5, grabPx / scale);
  let best: MapPin | null = null;
  let bestD = grabR;
  for (const p of pins) {
    if (!isPickablePin(p, showItems)) continue;
    const d = pinHitDistance(p.location, w, anchors.get(p.location.id));
    if (d < bestD) { bestD = d; best = p; }
  }
  return best;
}

/** How tall a text label's letters are on screen (px), before the panel's S / M / L. */
export const TEXT_LABEL_PX = 15;

/** B13: the ground a text label's writing covers, as the 2D map draws it: a line
 *  of its letters centred on its point, each 0.56 of the letter height wide
 *  (the estimate the map's other titles are laid out by). Null for a label
 *  with nothing written yet — its point alone is its place. */
export function textLabelBox(el: MapElement, scale: number): { x0: number; x1: number; y0: number; y1: number } | null {
  const text = el.label.trim();
  if (!text || el.shape !== 'point') return null;
  const size = (TEXT_LABEL_PX * labelScaleOf(el)) / scale;
  const g = el.geom;
  const half = (text.length * size * 0.56) / 2;
  return { x0: g.x - half, x1: g.x + half, y0: g.y - size * 0.75, y1: g.y + size * 0.75 };
}

/** The fixture a point of the floor is on: the one drawn topmost — a point
 *  (an entrance, a POI) before any area drawn above it. */
export function hitElement(elements: MapElement[], w: WorldPt, scale: number): MapElement | null {
  const tol = Math.max(0.25, 7 / scale);
  // points (entrances, exits, POIs) are tiny — they win over any large area
  // drawn above them, or they could never be selected at all
  for (let i = elements.length - 1; i >= 0; i--) {
    const el = elements[i];
    if (elementLocked(el) || el.shape !== 'point') continue;
    // B13: a label is taken hold of by its letters, wherever they reach
    const written = isTextLabel(el) ? textLabelBox(el, scale) : null;
    if (written
      ? w.x >= written.x0 - tol && w.x <= written.x1 + tol && w.y >= written.y0 - tol && w.y <= written.y1 + tol
      : elementContains(el, w, tol * 2)) {
      return el;
    }
  }
  for (let i = elements.length - 1; i >= 0; i--) {
    if (elementLocked(elements[i])) continue; // B4: locked fixtures aren't selectable on the map
    if (elementContains(elements[i], w, tol)) return elements[i];
  }
  return null;
}

/** Shelf-to-shelf snapping while a shelf is dragged, so rows butt together
 *  with no gap in the middle and facing rows line up: its edges and centre
 *  move to meet an unrotated shelf's within 0.3 m — on each axis the nearest
 *  one there is, the first met winning a tie. A dragged shelf that is itself
 *  turned, or nothing near enough, leaves the offset as it came. */
export function snapToShelves(el: MapElement, dx: number, dy: number, elements: MapElement[]): { dx: number; dy: number } {
  if (!isShelfRect(el) || el.geom.rot) return { dx, dy };
  const g = el.geom;
  const SNAP = 0.3;
  const mLeft = g.x + dx, mRight = g.x + g.w + dx, mCx = g.x + g.w / 2 + dx;
  const mTop = g.y + dy, mBottom = g.y + g.h + dy, mCy = g.y + g.h / 2 + dy;
  let bx: number | null = null, by: number | null = null;
  for (const o of elements) {
    if (o.id === el.id || o.type !== 'shelf' || o.shape !== 'rect') continue;
    const og = o.geom;
    if (og.rot) continue;
    for (const t of [og.x, og.x + og.w, og.x + og.w / 2]) {
      for (const m of [mLeft, mRight, mCx]) {
        const d = t - m;
        if (Math.abs(d) <= SNAP && (bx === null || Math.abs(d) < Math.abs(bx))) bx = d;
      }
    }
    for (const t of [og.y, og.y + og.h, og.y + og.h / 2]) {
      for (const m of [mTop, mBottom, mCy]) {
        const d = t - m;
        if (Math.abs(d) <= SNAP && (by === null || Math.abs(d) < Math.abs(by))) by = d;
      }
    }
  }
  return { dx: bx === null ? dx : dx + bx, dy: by === null ? dy : dy + by };
}
