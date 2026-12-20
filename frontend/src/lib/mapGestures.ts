/**
 * The maths of a gesture on the 2D map. Each is a plain function of where the
 * pointer began and where it is now — a pan, a pinch, a fixture dragged or
 * turned, a rect drawn — so how a gesture moves the map can be worked out
 * without a DOM. What the pointer handlers do with the results is the
 * canvas's (components/useMapGestures).
 */
import { elementLocked, isPolyElement, isTextLabel, withGeom, type MapElement, type PolyGeom, type RectGeom } from '../types';
import {
  elementContains, elementPoints, rectCorners, rotateRectTo, snap, snapPt, type HandleType, type Viewport, type WorldPt,
} from './geometry';
import { textLabelBox } from './mapPicking';

/** What the pointer set out to do when it went down: the state one gesture
 *  carries from its press to its release. */
export type Interaction =
  | { kind: 'pan'; start: WorldPt; vp: Viewport; moved: boolean }
  | { kind: 'move'; id: string; start: WorldPt; orig: MapElement; moved: boolean; began: boolean }
  | { kind: 'move-many'; ids: string[]; start: WorldPt; origs: MapElement[]; began: boolean }
  | { kind: 'resize'; id: string; handle: HandleType; orig: RectGeom; began: boolean }
  | { kind: 'rotate'; id: string; orig: RectGeom; began: boolean }
  | { kind: 'draw-rect'; anchor: WorldPt }
  // B17: a box drawn on the open floor. `anchor` is where it began (metres),
  // `start` where the pointer began (canvas px), `keep` the selection as it
  // stood — what the box crosses is added to it
  | { kind: 'marquee'; anchor: WorldPt; start: WorldPt; keep: Set<string>; moved: boolean }
  | { kind: 'move-pin'; locationId: string; productId: string; moved: boolean; origX: number; origY: number }
  // split-wall segment handles: drag an endpoint to reshape, drag the
  // mid-handle to rotate the segment around its centre
  | { kind: 'move-vertex'; id: string; index: number; moved: boolean; began: boolean }
  | { kind: 'rotate-poly'; id: string; orig: PolyGeom; center: WorldPt; startAngle: number; moved: boolean; began: boolean }
  | null;

/** A pinch as it began: how far apart the fingers were, the viewport they
 *  scale from, and the canvas point they scale about — where they began. */
export interface Pinch { dist: number; vp: Viewport; mid: WorldPt }

/** The zoom a viewport is scaled to about a canvas point: whatever the map
 *  shows there stays under it. Shared by the wheel, the zoom glide and a pinch. */
export function zoomAbout(vp: Viewport, p: WorldPt, scale: number): Viewport {
  const applied = scale / vp.scale;
  return { scale, tx: p.x - (p.x - vp.tx) * applied, ty: p.y - (p.y - vp.ty) * applied };
}

/** A pinch beginning between two fingers (client px): the viewport as it
 *  stands, scaled about the canvas point midway between them. */
export function startPinch(vp: Viewport, a: WorldPt, b: WorldPt, box: { left: number; top: number }): Pinch {
  return {
    dist: Math.hypot(a.x - b.x, a.y - b.y),
    vp,
    mid: { x: (a.x + b.x) / 2 - box.left, y: (a.y + b.y) / 2 - box.top },
  };
}

/** The viewport of a pinch whose fingers are now at `a` and `b`: scaled about
 *  where they began — two fingers zoom the 2D map, they do not pan it — by how
 *  much further apart they are than they were, within the zoom limits. Null
 *  while they began on one point: nothing to scale by. */
export function pinchViewport(start: Pinch, a: WorldPt, b: WorldPt): Viewport | null {
  if (!(start.dist > 0)) return null;
  const dist = Math.hypot(a.x - b.x, a.y - b.y);
  return zoomAbout(start.vp, start.mid, Math.min(60, Math.max(1.2, (start.vp.scale * dist) / start.dist)));
}

/** A drag on the open floor: the viewport carried along by the pointer, and
 *  whether it has left its start by more than 4 px — a pan then, no longer a click. */
export function panDrag(vp: Viewport, from: WorldPt, to: WorldPt): { vp: Viewport; moved: boolean } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  return { vp: { ...vp, tx: vp.tx + dx, ty: vp.ty + dy }, moved: Math.abs(dx) + Math.abs(dy) > 4 };
}

/** How far a dragged fixture has been carried: the pointer's offset from the
 *  point it grabbed, on the grid. */
export function draggedOffset(start: WorldPt, w: WorldPt, grid: number | null): WorldPt {
  return {
    x: snap(start.x + (w.x - start.x), grid) - start.x,
    y: snap(start.y + (w.y - start.y), grid) - start.y,
  };
}

/** The rect a drag has drawn from `a` to `b`, as the editor previews it while the pointer is down. */
export function rectBetween(a: WorldPt, b: WorldPt): RectGeom {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y), rot: 0 };
}

/** Whether two line segments cross — properly, or with an end of one lying on the other. Two that only lie
 *  along one line, apart, do not. */
function segmentsCross(a: WorldPt, b: WorldPt, c: WorldPt, d: WorldPt): boolean {
  const turn = (p: WorldPt, q: WorldPt, r: WorldPt) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  if (turn(a, b, c) !== turn(a, b, d) && turn(c, d, a) !== turn(c, d, b)) return true;
  const endsOn = (p: WorldPt, q: WorldPt, r: WorldPt) =>
    turn(p, q, r) === 0 && r.x >= Math.min(p.x, q.x) && r.x <= Math.max(p.x, q.x) && r.y >= Math.min(p.y, q.y) && r.y <= Math.max(p.y, q.y);
  return endsOn(a, b, c) || endsOn(a, b, d) || endsOn(c, d, a) || endsOn(c, d, b);
}

/** B17: the fixtures a box drawn from `a` to `b` crosses — one any part of whose outline lies in the box,
 *  a point that lies in it, a label any of whose letters do — as a press there could take hold of it. A
 *  locked fixture is left out (B4), as it is by a press. */
export function marqueeHits(elements: MapElement[], a: WorldPt, b: WorldPt, scale: number): string[] {
  const box = rectBetween(a, b);
  const x1 = box.x + box.w;
  const y1 = box.y + box.h;
  const inside = (p: WorldPt) => p.x >= box.x && p.x <= x1 && p.y >= box.y && p.y <= y1;
  const corners = rectCorners(box);
  const crossed = elements.filter((el) => {
    if (elementLocked(el)) return false;
    // B13: a label is taken hold of by its letters, wherever they reach
    const written = isTextLabel(el) ? textLabelBox(el, scale) : null;
    if (written) return written.x1 >= box.x && written.x0 <= x1 && written.y1 >= box.y && written.y0 <= y1;
    const pts = elementPoints(el);
    if (pts.length === 1) return inside(pts[0]!);
    // a corner of the fixture in the box, or a corner of the box on the fixture
    if (pts.some(inside) || corners.some((c) => elementContains(el, c, 0))) return true;
    // or an edge of one crossing an edge of the other: a long turned shelf through a small box
    const edges = el.shape === 'polyline' ? pts.length - 1 : pts.length;
    for (let i = 0; i < edges; i++) {
      const p = pts[i]!;
      const q = pts[(i + 1) % pts.length]!;
      for (let j = 0; j < 4; j++) {
        if (segmentsCross(p, q, corners[j]!, corners[(j + 1) % 4]!)) return true;
      }
    }
    return false;
  });
  return crossed.map((el) => el.id);
}

/** The fixture a drawn rect becomes. A quick click — both sides under 0.15 m —
 *  draws a shelf of the default size, 2 × 1 m; a line drawn along one axis is
 *  given 0.5 m across. */
export function committedRect(a: WorldPt, b: WorldPt): RectGeom {
  let w = Math.abs(a.x - b.x);
  let h = Math.abs(a.y - b.y);
  if (w < 0.15 && h < 0.15) { w = 2; h = 1; } // quick click → default shelf size
  else {
    if (w < 0.15) w = 0.5;
    if (h < 0.15) h = 0.5;
  }
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w, h, rot: 0 };
}

/** The gesture a press at `w` on one of the selected element's handles starts:
 *  a rect's — resizing by an edge or corner handle, turning it by its rotation
 *  handle — or a split wall's. Null for a handle that element does not have. */
export function handleInteraction(sel: MapElement | undefined, handle: string | undefined, w: WorldPt): Interaction | null {
  if (sel?.shape === 'rect') {
    return handle === 'rot'
      ? { kind: 'rotate', id: sel.id, orig: sel.geom, began: false }
      : { kind: 'resize', id: sel.id, handle: handle as HandleType, orig: sel.geom, began: false };
  }
  // split-wall segments: endpoint handles reshape, the mid-handle rotates
  if (sel?.type === 'wall' && sel.shape === 'polyline') {
    const pts = sel.geom.slice();
    if (handle === 'rot') {
      const center: WorldPt = {
        x: (pts[0][0] + pts[pts.length - 1][0]) / 2,
        y: (pts[0][1] + pts[pts.length - 1][1]) / 2,
      };
      return {
        kind: 'rotate-poly', id: sel.id, orig: sel.geom.slice(), center,
        startAngle: Math.atan2(w.y - center.y, w.x - center.x), moved: false, began: false,
      };
    }
    if (handle === 'p0' || handle === 'p1') {
      return {
        kind: 'move-vertex', id: sel.id, index: handle === 'p0' ? 0 : pts.length - 1,
        moved: false, began: false,
      };
    }
  }
  return null;
}

/** Where a resize puts its pointer: on the grid while the rect lies square
 *  with the floor — at odd angles the pointer itself, for world snapping would
 *  land the rect's own dimensions off its grid. */
export function resizePointer(orig: RectGeom, w: WorldPt, grid: number | null): WorldPt {
  return orig.rot % 90 === 0 ? snapPt(w, grid) : w;
}

/** The rect turned to point at the pointer — in steps of 15° while `steps` is on (Shift is held). */
export function rotatedRect(orig: RectGeom, w: WorldPt, steps: boolean): RectGeom {
  const r = rotateRectTo(orig, w);
  if (steps) r.rot = Math.round(r.rot / 15) * 15;
  return r;
}

/** A split wall's points turned about its centre, by the angle from where the
 *  pointer began (`fromAngle`, as handleInteraction recorded it) to where it is now. */
export function rotatedPoly(orig: PolyGeom, center: WorldPt, fromAngle: number, w: WorldPt): PolyGeom {
  const ang = Math.atan2(w.y - center.y, w.x - center.x) - fromAngle;
  const cos = Math.cos(ang);
  const sin = Math.sin(ang);
  return orig.map(([x, y]) => {
    const dx = x - center.x;
    const dy = y - center.y;
    return [center.x + dx * cos - dy * sin, center.y + dx * sin + dy * cos] as [number, number];
  });
}

/** The element with one vertex of its line moved to a point. */
/** What a selection handle's square shows as: its half-width, in px. */
export const HANDLE_HALF_PX = 4.5;
/** …and, under a finger, the most the invisible target spread about it reaches. */
export const HANDLE_TOUCH_PX = 22;

/** B16: each handle's half-width in px, `shown` being what it draws as. Under a
 *  finger (`coarse`) an invisible target spreads about a handle to at most
 *  22 px — and never so far as to meet its neighbour's (not past 45 % of the
 *  way there), so the middle of a shelf still moves the shelf rather than
 *  resizing it. With a mouse, a handle is what it shows. */
export function handleReach(points: WorldPt[], scale: number, shown: number, coarse: boolean): number[] {
  if (!coarse) return points.map(() => shown);
  return points.map((p, i) => {
    const nearest = Math.min(...points.filter((_, j) => j !== i).map((q) => Math.hypot(q.x - p.x, q.y - p.y) * scale));
    return Math.max(shown, Math.min(HANDLE_TOUCH_PX, nearest * 0.45));
  });
}

export function movedVertex(el: MapElement, index: number, pt: WorldPt): MapElement {
  if (!isPolyElement(el)) return el;
  const pts = el.geom.slice();
  pts[index] = [pt.x, pt.y];
  return withGeom(el, pts);
}
