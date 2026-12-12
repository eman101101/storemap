/** The map under the pointer, given back as the canvas's handler props. A
 *  drag orbits the camera; the middle button and two fingers pan it; a pinch
 *  and the wheel zoom it. In edit mode a press on a fixture drags it across
 *  the floor plane and a tap selects it — a product pin's tap winning over the
 *  fixture behind it — and in the viewer a tap opens what it lands on. What
 *  the pointer is over (the hover cards, the pick preview) is kept here too. */
import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import {
  screenToWorldFloor, pickFixture, DIST_MIN, pinchCameraDistance,
  type Camera3D, type AisleHit, type PinHit,
} from '../../lib/render3d';
import { snap, type WorldPt } from '../../lib/geometry';
import { shelfSideOf } from '../../lib/shelfLayout';
import type { MapElement } from '../../types';
import type { MapSize } from './useGlScene';

const PITCH_MIN = 0.18;
const PITCH_MAX = 1.45;

/** The pointer handlers of the canvas above the raster, as React takes them. */
export interface PointerHandlers {
  onPointerDown: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  onPointerUp: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  onPointerCancel: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  onPointerLeave: () => void;
}

export function usePointerInteraction({
  canvasRef, size, cam, camRef, distMax, distMaxRef, tweenSignal, hitsRef, moveCam,
  elements, edit, locked, pickFilter, wheelZoom, grid, selectedId,
  onSelectElement, onElementDrag, onPinClick, onElementClick,
}: {
  /** The canvas above the raster — the one that takes the pointer. */
  canvasRef: RefObject<HTMLCanvasElement | null>;
  size: MapSize;
  /** Where the camera is this render: a press starts a drag or a pan from here. */
  cam: Camera3D;
  camRef: RefObject<Camera3D>;
  /** How far the eye may be pulled back on this canvas — as this render has it, and… */
  distMax: number;
  /** …through a ref, for the always-attached wheel listener, which must not go stale. */
  distMaxRef: RefObject<number>;
  tweenSignal: RefObject<{ cancelled: boolean }>;
  hitsRef: RefObject<{ pins: PinHit[]; aisles: AisleHit[] }>;
  moveCam: (next: Camera3D) => void;
  elements: MapElement[];
  /** Enable click-select + floor-plane dragging of fixtures. */
  edit: boolean;
  /** lock edit interactions: fixtures can't be selected or dragged */
  locked: boolean;
  /** editor pick filter — Select: Items suppresses fixture grabs (pins only),
   *  Select: Structures suppresses pin taps (fixtures only) */
  pickFilter: 'all' | 'products';
  wheelZoom: 'always' | 'ctrl';
  /** Snap increment for drags/nudges (meters). */
  grid?: number | null;
  selectedId?: string | null;
  onSelectElement?: (id: string | null) => void;
  /** Drag delta relative to drag start, in world meters (already snapped). */
  onElementDrag?: (id: string, dx: number, dy: number, phase: 'begin' | 'live' | 'push') => void;
  onPinClick?: (productId: string) => void;
  /** Viewer tap on a fixture (e.g. open a shelf's layout) — parity with the 2D map. */
  onElementClick?: (el: MapElement) => void;
}) {
  /** edit mode: the pin a press began on — its tap-select wins over the
   *  fixture behind it (2D's pendingPin pattern) */
  const pendingPin = useRef<string | null>(null);
  const [hoverAisle, setHoverAisle] = useState<{ id: string; sx: number; sy: number } | null>(null);
  /** Hover pick preview (edit mode): the element id a click would select. Only
   *  the ID lives here — it feeds the draw effect, so it must change exactly
   *  when the pick changes, not on every mousemove. */
  const [hoverPick, setHoverPick] = useState<string | null>(null);
  /** Where the pick tip floats (cursor px) — cheap state, no draw on change. */
  const [pickTipAt, setPickTipAt] = useState<{ sx: number; sy: number } | null>(null);
  /** Viewer: the tappable shelf under the pointer, and where to pin its card. */
  const [hoverShelf, setHoverShelf] = useState<{ id: string; sx: number; sy: number; side: 'front' | 'back' } | null>(null);
  /** Viewer: the product facing under the pointer (location id) — lifts its stack. */
  const [hoverPinLocId, setHoverPinLocId] = useState<string | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number; moved: boolean } | null>(null);
  const pinch = useRef<{ dist: number; startDist: number; cx: number; cy: number; tx: number; ty: number } | null>(null);
  // 3D edit drag: which fixture, where the pointer grabbed the floor plane
  const elDrag = useRef<{ id: string; startFloor: WorldPt; began: boolean; moved: boolean; lastDx: number; lastDy: number } | null>(null);
  // middle-mouse ground pan (same math as the two-finger pan)
  const midPan = useRef<{ sx: number; sy: number; tx: number; ty: number; yaw: number } | null>(null);
  /** A drag, a fixture drag or a middle-button pan is under way. Kept as
   *  state, not read from those three at render: a press that lands on
   *  nothing changes no hover card, and a release changes nothing at all, so
   *  neither would have brought the cursor round. */
  const [grabbing, setGrabbing] = useState(false);
  /** Said after a press or a release, from what is under way now. */
  const settleGrabbing = () => setGrabbing(!!(drag.current || elDrag.current || midPan.current));

  // middle-click autoscroll guard — pointerdown preventDefault can't stop it
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const guard = (e: MouseEvent) => {
      if (e.button === 1) e.preventDefault();
    };
    el.addEventListener('mousedown', guard);
    return () => el.removeEventListener('mousedown', guard);
  }, [canvasRef]);

  // wheel zoom (non-passive so preventDefault works)
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (wheelZoom === 'ctrl' && !e.ctrlKey && !e.metaKey) return; // let the page scroll
      e.preventDefault();
      const c = camRef.current;
      moveCam({ ...c, dist: Math.min(distMaxRef.current, Math.max(DIST_MIN, c.dist * Math.exp(e.deltaY * 0.0016))) });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [wheelZoom, moveCam, camRef, distMaxRef, canvasRef]);

  /** Ray-pick the fixture under a screen pixel (nearest hit wins). */
  const fixtureAt = (px: number, py: number) => pickFixture(camRef.current, size.w, size.h, px, py, elements);

  const screenPx = (e: { clientX: number; clientY: number }) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  /** A press: what it starts depends on the button, the mode and what is under it. */
  const press = (e: React.PointerEvent<HTMLCanvasElement>) => {
    try {
      canvasRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // synthetic/untracked pointer — capture is best-effort
    }
    const pt = { x: e.clientX, y: e.clientY };
    // middle mouse: pan the camera target (preventDefault stops autoscroll via the matching mousedown guard)
    if (e.button === 1) {
      e.preventDefault();
      midPan.current = { sx: pt.x, sy: pt.y, tx: cam.tx, ty: cam.ty, yaw: cam.yaw };
      tweenSignal.current.cancelled = true;
      return;
    }
    pointers.current.set(e.pointerId, { x: pt.x, y: pt.y });
    tweenSignal.current.cancelled = true;
    setHoverAisle(null);
    setHoverShelf(null);
    if (pointers.current.size === 2) {
      const pts = [...pointers.current.values()];
      const c = camRef.current;
      pinch.current = {
        dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
        startDist: c.dist,
        cx: (pts[0].x + pts[1].x) / 2,
        cy: (pts[0].y + pts[1].y) / 2,
        tx: c.tx,
        ty: c.ty,
      };
      drag.current = null;
      elDrag.current = null;
      return;
    }
    if (edit && !locked && e.button === 0) {
      // edit mode: grabbing a fixture drags it on the floor plane; empty space
      // orbits. Select: Items hands clicks to the pins instead — fixtures
      // stop being grabbable/selectable.
      if (pickFilter === 'products') {
        drag.current = { x: pt.x, y: pt.y, yaw: cam.yaw, pitch: cam.pitch, moved: false };
        return;
      }
      const px = screenPx(e);
      // a tap near a product pin selects its group — even though the shelf
      // fixture behind the pin would win the raycast (the pin taps resolve on
      // release, before the fixture's click-select)
      let pinTap: string | null = null;
      let pinTapD = 14;
      for (const hit of hitsRef.current.pins) {
        const dist = Math.hypot(hit.sx - px.x, hit.sy - px.y);
        if (dist < pinTapD) {
          pinTapD = dist;
          pinTap = hit.productId;
        }
      }
      pendingPin.current = pinTap;
      const hit = fixtureAt(px.x, px.y);
      if (hit) {
        const startFloor = screenToWorldFloor(camRef.current, size.w, size.h, px.x, px.y);
        if (startFloor) {
          elDrag.current = { id: hit.elementId, startFloor, began: false, moved: false, lastDx: 0, lastDy: 0 };
          if (onSelectElement && selectedId !== hit.elementId) {
            onSelectElement(hit.elementId);
          }
          return;
        }
      }
      if (onSelectElement && selectedId) onSelectElement(null);
      drag.current = { x: pt.x, y: pt.y, yaw: cam.yaw, pitch: cam.pitch, moved: false };
      return;
    }
    drag.current = { x: pt.x, y: pt.y, yaw: cam.yaw, pitch: cam.pitch, moved: false };
  };
  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    press(e);
    settleGrabbing();
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = { x: e.clientX, y: e.clientY };
    // middle-mouse pan runs regardless of pointer bookkeeping
    const mp = midPan.current;
    if (mp) {
      const dxs = pt.x - mp.sx;
      const dys = pt.y - mp.sy;
      const k = camRef.current.dist * 0.0016;
      const rx = Math.cos(mp.yaw);
      const ry = -Math.sin(mp.yaw);
      const ux = Math.sin(mp.yaw);
      const uy = Math.cos(mp.yaw);
      moveCam({ ...camRef.current, tx: mp.tx - (rx * dxs + ux * dys) * k, ty: mp.ty - (ry * dxs + uy * dys) * k });
      return;
    }
    if (!pointers.current.has(e.pointerId)) {
      // hover (no buttons): aisle symbol tooltip in viewer, move-cursor in edit
      if (pointers.current.size === 0 && !drag.current && !elDrag.current) {
        const canvas = canvasRef.current;
        if (canvas) {
          const r = canvas.getBoundingClientRect();
          const px = e.clientX - r.left;
          const py = e.clientY - r.top;
          let best: AisleHit | null = null;
          let bestD = 16;
          for (const hit of hitsRef.current.aisles) {
            const d = Math.hypot(hit.sx - px, hit.sy - py);
            if (d < bestD) {
              bestD = d;
              best = hit;
            }
          }
          // hover picking: preview what a click would select (edit) / show the
          // shelf's contents card (viewer). Hover state only moves when the
          // picked id CHANGES — fresh objects per mousemove would re-run the
          // draw effect (hoverPick) or re-render for nothing. The pick tip's
          // position tracks the cursor via a separate cheap state the draw
          // effect doesn't depend on.
          // product facings are hoverable in the viewer — the hovered stack
          // lifts (see stockFaces) and a click selects it
          let pinHit: PinHit | null = null;
          let pinD = 14;
          for (const hit of hitsRef.current.pins) {
            const d = Math.hypot(hit.sx - px, hit.sy - py);
            if (d < pinD) {
              pinD = d;
              pinHit = hit;
            }
          }
          setHoverPinLocId((prev) => {
            const id = !edit && pinHit ? pinHit.locId ?? null : null;
            return prev === id ? prev : id;
          });
          const under = edit || (onElementClick && !pinHit) ? fixtureAt(px, py) : null;
          // …but the editor previews only what a click would select: with the
          // map locked, no fixture is one
          const pick = under && !(edit && locked) ? under : null;
          setHoverAisle((prev) => {
            const id = best && !under && !pinHit ? best.elementId : null;
            return prev?.id === id ? prev : id ? { id, sx: best!.sx, sy: best!.sy } : null;
          });
          const pickedId = edit && pick ? pick.elementId : null;
          setHoverPick((prev) => (prev === pickedId ? prev : pickedId));
          setPickTipAt(pickedId ? { sx: px, sy: py } : null);
          setHoverShelf((prev) => {
            const id = !edit && pick ? pick.elementId : null;
            if (!id) return prev?.id === id ? prev : null;
            // the hover card reflects the hovered FACE, not the whole shelf:
            // project the cursor onto the floor and ask the shelf which side
            const el = elements.find((x) => x.id === id);
            const wpt = el && el.type === 'shelf'
              ? screenToWorldFloor(camRef.current, size.w, size.h, px, py)
              : null;
            const side = el && el.type === 'shelf' && wpt
              ? shelfSideOf(el, wpt) ?? 'front'
              : 'front';
            return prev?.id === id && prev?.side === side ? prev : { id, sx: px, sy: py, side };
          });
        }
      }
      return;
    }
    pointers.current.set(e.pointerId, { x: pt.x, y: pt.y });
    if (pinch.current && pointers.current.size === 2) {
      // two fingers: pinch zooms, and the fingers' centroid pans the camera
      // target sideways/forwards (screen right → world right per yaw)
      const pts = [...pointers.current.values()];
      const p = pinch.current;
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const cx = (pts[0].x + pts[1].x) / 2;
      const cy = (pts[0].y + pts[1].y) / 2;
      let next = { ...camRef.current };
      next.dist = pinchCameraDistance(p.startDist, p.dist, d, distMax);
      const dx = cx - p.cx;
      const dy = cy - p.cy;
      const k = next.dist * 0.0016; // metres per screen pixel, scales with zoom
      const rx = Math.cos(next.yaw);
      const ry = -Math.sin(next.yaw); // screen-right on the ground
      const ux = Math.sin(next.yaw);
      const uy = Math.cos(next.yaw); // screen-up on the ground
      next = {
        ...next,
        tx: p.tx - (rx * dx + ux * dy) * k,
        ty: p.ty - (ry * dx + uy * dy) * k,
      };
      moveCam(next);
      return;
    }
    const d = drag.current;
    if (!d) {
      // live element drag: project the pointer to the floor plane and report
      // the snapped world delta from the grab point
      const ed = elDrag.current;
      if (ed && onElementDrag) {
        const px = screenPx(e);
        const floorNow = screenToWorldFloor(camRef.current, size.w, size.h, px.x, px.y);
        if (!floorNow) return;
        const rawDx = floorNow.x - ed.startFloor.x;
        const rawDy = floorNow.y - ed.startFloor.y;
        const g = grid ?? 0.25;
        const dx = snap(ed.startFloor.x + rawDx, g) - ed.startFloor.x;
        const dy = snap(ed.startFloor.y + rawDy, g) - ed.startFloor.y;
        if (dx === ed.lastDx && dy === ed.lastDy) return;
        if (Math.abs(dx) + Math.abs(dy) > 0) ed.moved = true;
        onElementDrag(ed.id, dx, dy, ed.began ? 'live' : 'begin');
        ed.began = true;
        ed.lastDx = dx;
        ed.lastDy = dy;
      }
      return;
    }
    const dx = pt.x - d.x;
    const dy = pt.y - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) d.moved = true;
    moveCam({
      ...camRef.current,
      yaw: d.yaw + dx * 0.005,
      pitch: Math.min(PITCH_MAX, Math.max(PITCH_MIN, d.pitch + dy * 0.005)),
    });
  };

  /** A release: what the gesture that ends was decides what it counts as. */
  const release = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 1) midPan.current = null;
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    // finish an element drag
    const ed = elDrag.current;
    if (ed) {
      elDrag.current = null;
      if (ed.moved) {
        pendingPin.current = null; // a real drag — not a pin tap
        // final position already sent as the last 'live'; commit history entry
        onElementDrag?.(ed.id, ed.lastDx ?? 0, ed.lastDy ?? 0, 'push');
      } else if (pendingPin.current) {
        // the gesture began on a pin over this fixture and never moved — the
        // group panel wins over the fixture's click-select
        onPinClick?.(pendingPin.current);
        pendingPin.current = null;
        return;
      } else if (onSelectElement) {
        onSelectElement(ed.id); // a click selects (already selected above — keep for safety)
      }
      return;
    }
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved) return;
    // tap → nearest pin within 18 px, else a fixture (viewer: shelf layout)
    const { x: px, y: py } = screenPx(e);
    let best: PinHit | null = null;
    let bestD = 18;
    for (const hit of hitsRef.current.pins) {
      const dist = Math.hypot(hit.sx - px, hit.sy - py);
      if (dist < bestD) {
        bestD = dist;
        best = hit;
      }
    }
    if (best) {
      onPinClick?.(best.productId);
      return;
    }
    if (onElementClick) {
      const hit = fixtureAt(px, py);
      if (hit) {
        const el = elements.find((x) => x.id === hit.elementId);
        if (el) onElementClick(el);
      }
    }
  };
  const endPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    release(e);
    settleGrabbing();
  };

  return {
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: endPointer,
      onPointerCancel: endPointer,
      onPointerLeave: () => {
        setHoverAisle(null);
        setHoverPinLocId(null);
        setHoverPick(null);
        setPickTipAt(null);
        setHoverShelf(null);
      },
    },
    /** A drag, a fixture drag or a middle-button pan is under way — the cursor is grabbing. */
    grabbing,
    hoverAisle,
    hoverShelf,
    hoverPinLocId,
    hoverPick,
    pickTipAt,
  };
}
