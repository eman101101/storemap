/** What moves the camera from outside the pointer: a floor change, the Fit
 *  button, the zoom pad, a selection made in the outline or the panel — each
 *  a signal from the parent, answered once — and the edit-mode keyboard for
 *  the selected fixture (rotate, delete, nudge). */
import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { Floor, MapElement } from '../../types';
import { withGeom } from '../../types';
import { fitCamera, DIST_MIN, type Camera3D } from '../../lib/render3d';
import { DEFAULT_FOV } from '../../lib/camera3d';
import { elementPoints, translateElement } from '../../lib/geometry';
import type { MapSize } from './useGlScene';

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpAngle = (a: number, b: number, t: number) => {
  const d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  return a + d * t;
};
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/** Smoothly move the camera (ease-out) — a single rAF loop that stops when done. */
function tweenCamera(from: Camera3D, to: Partial<Camera3D>, apply: (c: Camera3D) => void, signal: { cancelled: boolean }) {
  const keys = ['yaw', 'pitch', 'dist', 'tx', 'ty', 'tz'] as const;
  const start = performance.now();
  const dur = 420;
  const step = (now: number) => {
    if (signal.cancelled) return;
    const t = Math.min(1, (now - start) / dur);
    const e = easeOut(t);
    const next: Camera3D = { ...from };
    for (const k of keys) {
      if (to[k] !== undefined) {
        next[k] = k === 'yaw' ? lerpAngle(from[k], to[k] as number, e) : lerp(from[k], to[k] as number, e);
      }
    }
    apply(next);
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export function useCameraCommands({
  camRef, moveCam, tweenSignal, distMaxRef,
  floor, size, fitSignal, zoomCommand, focusElement,
  elements, edit, selectedId, grid, onElementsChange, onSelectElement,
}: {
  camRef: RefObject<Camera3D>;
  moveCam: (next: Camera3D) => void;
  tweenSignal: RefObject<{ cancelled: boolean }>;
  distMaxRef: RefObject<number>;
  floor: Floor;
  size: MapSize;
  /** When seq changes, refit the camera to the whole floor (the Fit button). */
  fitSignal?: number;
  /** 2D-parity zoom buttons: a new seq glides the camera distance by k. With
   *  `to` (A16, the labels key) it is a zoom to land at instead — pixels to a
   *  metre of floor where the camera looks. */
  zoomCommand?: { k?: number; to?: number; seq: number } | null;
  /** When seq changes, aim the camera target at this element (outline selection). */
  focusElement?: { id: string; seq: number } | null;
  elements: MapElement[];
  edit: boolean;
  selectedId?: string | null;
  grid?: number | null;
  /** Element-level edits from keyboard shortcuts (rotate/delete/nudge). */
  onElementsChange?: (els: MapElement[], history: 'begin' | 'live' | 'push') => void;
  onSelectElement?: (id: string | null) => void;
}) {
  // what a command reads as it runs — the floor and the canvas a fit is
  // fitted to, the fixture a focus aims at — kept current from render to
  // render, so each effect runs for its signal alone
  const latest = useRef({ floor, size, elements, zoomCommand, focusElement });
  latest.current = { floor, size, elements, zoomCommand, focusElement };

  // A5: floor changes keep the shopper's angle and zoom — only re-aim the
  // center (a whole-floor refit would jar mid-trip). First mount still fits.
  const lastFloorId = useRef<string | null>(null);
  useEffect(() => {
    const { floor } = latest.current;
    if (lastFloorId.current === null) {
      lastFloorId.current = floor.id;
      return;
    }
    if (floor.id !== lastFloorId.current) {
      lastFloorId.current = floor.id;
      moveCam({ ...camRef.current, tx: floor.width_m / 2, ty: floor.height_m / 2, tz: 0 });
    }
  }, [floor.id, moveCam, camRef]);

  // Fit button: refit the whole floor when the editor raises fitSignal
  const lastFit = useRef(fitSignal);
  useEffect(() => {
    if (fitSignal === lastFit.current) return;
    lastFit.current = fitSignal;
    const { floor, size } = latest.current;
    moveCam(fitCamera(floor, size.w / size.h));
  }, [fitSignal, moveCam]);

  // zoom buttons (the vertical ＋/− pad, shared with the 2D map): a new
  // command glides `dist` by k with the same ease as every other camera move
  const lastZoomSeq = useRef(0);
  useEffect(() => {
    const { zoomCommand, floor, size } = latest.current;
    if (!zoomCommand || zoomCommand.seq === lastZoomSeq.current) return;
    lastZoomSeq.current = zoomCommand.seq;
    tweenSignal.current.cancelled = true;
    const signal = { cancelled: false };
    tweenSignal.current = signal;
    const c = camRef.current;
    // zoomCommand.k follows the 2D convention: k > 1 = zoom IN — in 3D that
    // means a SHORTER camera distance, so divide (multiplying reversed +/−)
    const by = zoomCommand.k ?? 1;
    // A16: a named zoom is the distance at which the floor under the camera's
    // eye is that many pixels to a metre — and never farther out than the
    // floor's own fitted view (a small shop is past every section at it)
    const at = zoomCommand.to !== undefined
      ? Math.min(size.h / 2 / Math.tan((c.fov ?? DEFAULT_FOV) / 2) / zoomCommand.to, fitCamera(floor, size.w / size.h).dist)
      : c.dist / by;
    const dist = Math.min(distMaxRef.current, Math.max(DIST_MIN, at));
    tweenCamera(c, { dist }, moveCam, signal);
  }, [zoomCommand?.seq, moveCam, camRef, tweenSignal, distMaxRef]);

  // selection made elsewhere (outline/panel) → aim the camera target at it
  const lastFocusSeq = useRef<number | null>(null);
  useEffect(() => {
    const { focusElement, elements } = latest.current;
    if (!focusElement || focusElement.seq === lastFocusSeq.current) return;
    lastFocusSeq.current = focusElement.seq;
    const el = elements.find((x) => x.id === focusElement.id);
    if (!el) return;
    const pts = elementPoints(el);
    const cx = pts.reduce((a, p) => a + p.x / pts.length, 0);
    const cy = pts.reduce((a, p) => a + p.y / pts.length, 0);
    tweenSignal.current.cancelled = true;
    const signal = { cancelled: false };
    tweenSignal.current = signal;
    tweenCamera(camRef.current, { tx: cx, ty: cy, tz: 0 }, moveCam, signal);
  }, [focusElement?.seq, moveCam, camRef, tweenSignal]);

  // edit-mode keyboard: rotate (R), delete, nudge (arrows) — parity with 2D
  useEffect(() => {
    if (!edit) return;
    const isTyping = (t: EventTarget | null) =>
      t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;
    const replace = (next: MapElement[], history: 'begin' | 'live' | 'push') => onElementsChange?.(next, history);
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      if (e.key === 'Escape') {
        if (selectedId) onSelectElement?.(null);
        return;
      }
      if (!selectedId) return;
      const el = elements.find((x) => x.id === selectedId);
      if (!el) return;
      if ((e.key === 'r' || e.key === 'R') && el.shape === 'rect') {
        e.preventDefault();
        const g = el.geom as { x: number; y: number; w: number; h: number; rot: number };
        replace(
          elements.map((x) =>
            x.id === selectedId ? withGeom(x, { ...g, rot: (((g.rot + 90) % 360) + 360) % 360 }) : x
          ),
          'push'
        );
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        replace(elements.filter((x) => x.id !== selectedId), 'push');
        onSelectElement?.(null);
      } else if (e.key.startsWith('Arrow')) {
        e.preventDefault();
        const step = e.shiftKey ? 1 : grid ?? 0.25;
        const dx = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0;
        const dy = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0;
        replace(
          elements.map((x) => (x.id === selectedId ? translateElement(x, dx, dy) : x)),
          'push'
        );
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [edit, selectedId, elements, grid, onElementsChange, onSelectElement]);
}
