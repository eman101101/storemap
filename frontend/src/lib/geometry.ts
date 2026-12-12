import { withGeom, type MapElement, type RectGeom, type PolyElement } from '../types';

export interface Viewport {
  scale: number; // screen px per meter
  tx: number; // screen x offset
  ty: number;
}

export interface WorldPt {
  x: number;
  y: number;
}

export const screenToWorld = (px: number, py: number, vp: Viewport): WorldPt => ({
  x: (px - vp.tx) / vp.scale,
  y: (py - vp.ty) / vp.scale,
});

export const worldToScreen = (p: WorldPt, vp: Viewport): WorldPt => ({
  x: p.x * vp.scale + vp.tx,
  y: p.y * vp.scale + vp.ty,
});

/** Screen edges (px) a fitted map must keep clear — floating controls. */
export interface FitInsets {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

/**
 * Compute a viewport that fits `worldW × worldH` inside a `cw × ch` container
 * with padding. `insets` reserve strips of the container for controls laid
 * over the map: the map fits — and centres — in what remains.
 */
export function fitViewport(worldW: number, worldH: number, cw: number, ch: number, pad = 40, insets?: FitInsets): Viewport {
  const { top = 0, bottom = 0, left = 0, right = 0 } = insets ?? {};
  const scale = Math.min((cw - left - right - pad * 2) / worldW, (ch - top - bottom - pad * 2) / worldH);
  const s = Math.max(scale, 0.02);
  return {
    scale: s,
    tx: left + (cw - left - right - worldW * s) / 2,
    ty: top + (ch - top - bottom - worldH * s) / 2,
  };
}



/**
 * The zoom (px per metre) a focus brings. `rest` is the zoom at which the whole
 * floor fits the canvas; `frame` the zoom the focus itself asks for — a picked
 * pin's reading zoom, or a section's fitted frame. It is read relative to the
 * floor: the closest-in a focus goes is 30 px/m or two and a half times the
 * floor's own fit, whichever is further, and a picked pin never shows the floor
 * smaller than twice that fit. A big-box shelf keeps its context as before; a
 * corner shop's shelf fills the view instead of shrinking the whole shop.
 */
export function focusZoom(kind: 'pin' | 'box', frame: number, rest: number): number {
  const closest = Math.max(30, rest * 2.5);
  if (kind === 'box') return Math.min(closest, Math.max(0.02, frame));
  return Math.min(closest, Math.max(8, frame, rest * 2));
}

/** The least a section's frame shows, so one shelf is not blown up out of all
 *  context: 14 × 10 m on a big floor, half the floor on a small one. */
export function sectionMinFrame(floorW: number, floorH: number): { w: number; h: number } {
  return { w: Math.min(14, floorW / 2), h: Math.min(10, floorH / 2) };
}

export function snap(v: number, grid: number | null): number {
  return grid ? Math.round(v / grid) * grid : v;
}

export function snapPt(p: WorldPt, grid: number | null): WorldPt {
  return { x: snap(p.x, grid), y: snap(p.y, grid) };
}

/** Rotated rectangle corners in world coordinates, clockwise from top-left. */
export function rectCorners(r: RectGeom): WorldPt[] {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const a = (r.rot * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const local: WorldPt[] = [
    { x: r.x, y: r.y },
    { x: r.x + r.w, y: r.y },
    { x: r.x + r.w, y: r.y + r.h },
    { x: r.x, y: r.y + r.h },
  ];
  return local.map((p) => ({
    x: cx + (p.x - cx) * cos - (p.y - cy) * sin,
    y: cy + (p.x - cx) * sin + (p.y - cy) * cos,
  }));
}

export function polyPoints(el: PolyElement): WorldPt[] {
  return el.geom.map(([x, y]) => ({ x, y }));
}

/** Point at 50% of a polyline's arc length — always lies ON the line, unlike
 *  the vertex average (which leaves the line wherever it bends). */
export function polyMidpoint(pts: WorldPt[]): WorldPt | null {
  if (!pts.length) return null;
  if (pts.length === 1) return pts[0];
  let total = 0;
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    cum.push(total);
  }
  const half = total / 2;
  for (let i = 1; i < cum.length; i++) {
    if (cum[i] >= half) {
      const segLen = cum[i] - cum[i - 1] || 1;
      const t = (half - cum[i - 1]) / segLen;
      return {
        x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t,
        y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t,
      };
    }
  }
  return pts[pts.length - 1];
}

/** Shortest distance from a point to a polyline's segments. */
export function distToPolyline(p: WorldPt, pts: WorldPt[]): number {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
    best = Math.min(best, Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t)));
  }
  return best;
}

/** Points for any element shape (rect corners, polygon/line vertices, or single point). */
export function elementPoints(el: MapElement): WorldPt[] {
  if (el.shape === 'rect') return rectCorners(el.geom);
  if (el.shape === 'point') {
    const p = el.geom;
    return [p];
  }
  return polyPoints(el);
}

export function bboxOf(points: WorldPt[]) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  return { minX, minY, maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

/** Distance from point p to segment a→b. */
function distToSegment(p: WorldPt, a: WorldPt, b: WorldPt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Closest point on segment a→b to p. */
export function closestPointOnSegment(p: WorldPt, a: WorldPt, b: WorldPt): WorldPt {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return { x: a.x, y: a.y };
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return { x: a.x + t * dx, y: a.y + t * dy };
}

export interface ShelfAnchor {
  x: number;
  y: number;
  nx: number; // outward normal of the shelf face at the anchor point
  ny: number;
  /** the shelf fixture the anchor is on (board heights / item size come from it) */
  el: MapElement;
}

/**
 * Anchor an item pin to the shelf fixture it belongs to: the nearest point on a
 * shelf's outline (the "wall" the product sits against), plus the outward face
 * normal there. Returns null when the pin is farther than maxDist from any
 * shelf — it then stays where it is.
 */
export function shelfAnchor(p: WorldPt, elements: MapElement[], maxDist = 1.4): ShelfAnchor | null {
  let best: WorldPt | null = null;
  let bestN: WorldPt | null = null;
  let bestEl: MapElement | null = null;
  let bestD = Infinity;
  for (const el of elements) {
    if (el.type !== 'shelf' || el.shape !== 'rect') continue;
    const corners = rectCorners(el.geom);
    const cx = corners.reduce((a, c) => a + c.x / 4, 0);
    const cy = corners.reduce((a, c) => a + c.y / 4, 0);
    for (let i = 0; i < 4; i++) {
      const a = corners[i];
      const b = corners[(i + 1) % 4];
      const q = closestPointOnSegment(p, a, b);
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d < bestD) {
        bestD = d;
        best = q;
        // edge normal, oriented away from the shelf center
        const el2 = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const n1 = { x: (b.y - a.y) / el2, y: -(b.x - a.x) / el2 };
        const mid = { x: (a.x + b.x) / 2 - cx, y: (a.y + b.y) / 2 - cy };
        bestN = n1.x * mid.x + n1.y * mid.y >= 0 ? n1 : { x: -n1.x, y: -n1.y };
        bestEl = el;
      }
    }
  }
  if (best === null || bestN === null || bestEl === null || bestD > maxDist) return null;
  return { x: best.x, y: best.y, nx: bestN.x, ny: bestN.y, el: bestEl };
}

/** Point-in-shape or near-boundary hit test, with tolerance in world meters. */
export function elementContains(el: MapElement, p: WorldPt, tol = 0.4): boolean {
  if (el.shape === 'point') {
    const g = el.geom;
    return Math.hypot(g.x - p.x, g.y - p.y) <= tol + 0.6;
  }
  if (el.shape === 'rect') {
    const r = el.geom;
    const corners = rectCorners(r);
    // inverse-rotate p around center, then AABB test
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    const a = (-r.rot * Math.PI) / 180;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const q = {
      x: cx + (p.x - cx) * cos - (p.y - cy) * sin,
      y: cy + (p.x - cx) * sin + (p.y - cy) * cos,
    };
    return q.x >= r.x - tol && q.x <= r.x + r.w + tol && q.y >= r.y - tol && q.y <= r.y + r.h + tol
      ? true
      : edgeHit(corners, p, tol, false);
  }
  const pts = polyPoints(el);
  if (el.shape === 'polyline') return edgeHit(pts, p, tol, true);
  // polygon: ray casting + edge tolerance
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x;
    const yi = pts[i].y;
    const xj = pts[j].x;
    const yj = pts[j].y;
    const intersect = yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside || edgeHit(pts, p, tol, false);
}

function edgeHit(pts: WorldPt[], p: WorldPt, tol: number, open: boolean): boolean {
  const n = pts.length;
  for (let i = 0; i < n - 1; i++) {
    if (distToSegment(p, pts[i], pts[i + 1]) <= tol) return true;
  }
  if (!open && n > 2 && distToSegment(p, pts[n - 1], pts[0]) <= tol) return true;
  return false;
}

/** Move an element by (dx, dy) world meters. */
export function translateElement(el: MapElement, dx: number, dy: number): MapElement {
  if (el.shape === 'rect') return withGeom(el, { ...el.geom, x: el.geom.x + dx, y: el.geom.y + dy });
  if (el.shape === 'point') return withGeom(el, { x: el.geom.x + dx, y: el.geom.y + dy });
  return withGeom(el, el.geom.map(([x, y]) => [x + dx, y + dy] as [number, number]));
}

export type HandleType = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

/**
 * Resize a rect by dragging one of 8 handles. The rect is rotated around its
 * center, so we work in the rect's local frame: convert the pointer to local
 * coordinates, adjust the local AABB, then rebuild the world rect so the
 * opposite corner (edge midpoint for edge handles) stays FIXED in world space.
 * The renderer pivots the rect about its — new — center; reusing the local
 * AABB as world x/y would slide that fixed edge sideways whenever rot ≠ 0.
 */
export function resizeRect(
  r: RectGeom,
  handle: HandleType,
  worldPt: WorldPt,
  minSize = 0.3
): RectGeom {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const a = (-r.rot * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const local = {
    x: cx + (worldPt.x - cx) * cos - (worldPt.y - cy) * sin,
    y: cy + (worldPt.x - cx) * sin + (worldPt.y - cy) * cos,
  };
  let x0 = r.x;
  let y0 = r.y;
  let x1 = r.x + r.w;
  let y1 = r.y + r.h;
  if (handle.includes('w')) x0 = Math.min(local.x, x1 - minSize);
  if (handle.includes('e')) x1 = Math.max(local.x, x0 + minSize);
  if (handle.includes('n')) y0 = Math.min(local.y, y1 - minSize);
  if (handle.includes('s')) y1 = Math.max(local.y, y0 + minSize);
  // opposite corner/edge of the ORIGINAL rect — its world position is invariant
  const fixedLocal = {
    x: handle.includes('w') ? r.x + r.w : handle.includes('e') ? r.x : r.x + r.w / 2,
    y: handle.includes('n') ? r.y + r.h : handle.includes('s') ? r.y : r.y + r.h / 2,
  };
  // local → world rotation (+rot = CW in SVG's y-down coords, like rotate())
  const b = (r.rot * Math.PI) / 180;
  const cb = Math.cos(b);
  const sb = Math.sin(b);
  const worldFixed = {
    x: cx + (fixedLocal.x - cx) * cb - (fixedLocal.y - cy) * sb,
    y: cy + (fixedLocal.x - cx) * sb + (fixedLocal.y - cy) * cb,
  };
  const d = { x: (x0 + x1) / 2 - fixedLocal.x, y: (y0 + y1) / 2 - fixedLocal.y };
  const worldCx = worldFixed.x + d.x * cb - d.y * sb;
  const worldCy = worldFixed.y + d.x * sb + d.y * cb;
  return { x: worldCx - (x1 - x0) / 2, y: worldCy - (y1 - y0) / 2, w: x1 - x0, h: y1 - y0, rot: r.rot };
}

/**
 * Cursor for a resize handle on a rect rotated by `rot` degrees — the drag
 * axis rotates with the element, so a 'w' handle on a 90°-rotated shelf
 * resizes vertically on screen and must show the ns-resize cursor.
 */
export function handleCursor(handle: HandleType, rot: number): string {
  const lx = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0;
  const ly = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0;
  if (!lx && !ly) return 'default';
  const a = (rot * Math.PI) / 180;
  const dx = lx * Math.cos(a) - ly * Math.sin(a);
  const dy = lx * Math.sin(a) + ly * Math.cos(a);
  // the cursor names an axis, not a direction — fold into [0, 180)
  const deg = (((Math.atan2(dy, dx) * 180) / Math.PI) % 180 + 180) % 180;
  const snap = (Math.round(deg / 45) * 45) % 180;
  return snap === 0 ? 'ew-resize' : snap === 45 ? 'nwse-resize' : snap === 90 ? 'ns-resize' : 'nesw-resize';
}

/** Set rect rotation so the rect "points" from its center toward worldPt. */
export function rotateRectTo(r: RectGeom, worldPt: WorldPt): RectGeom {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const deg = (Math.atan2(worldPt.y - cy, worldPt.x - cx) * 180) / Math.PI + 90;
  return { ...r, rot: ((deg % 360) + 360) % 360 };
}

/** A turn in degrees as the one turn 0–359, in whole degrees: what a
 *  fixture's rotation is stored and shown as, from any number it is given. */
export function oneTurn(deg: number): number {
  return ((Math.round(deg) % 360) + 360) % 360;
}
