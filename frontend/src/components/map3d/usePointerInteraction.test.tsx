/** The map under the pointer: a drag orbits, the middle button and two fingers
 *  pan, a pinch and the wheel zoom; in edit mode a press on a fixture drags it
 *  across the floor plane and a tap selects it — a product pin's tap winning
 *  over the fixture behind it — and in the viewer a tap opens what it lands
 *  on. What the pointer is over is kept for the hover cards. jsdom has no
 *  PointerEvent, so a mouse event of the pointer's type carries what the hook
 *  reads. */
import { useLayoutEffect, type PointerEvent } from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { project } from '../../lib/camera3d';
import {
  DIST_MIN, distMaxFor, pinchCameraDistance, screenToWorldFloor,
  type AisleHit, type Camera3D, type PinHit,
} from '../../lib/render3d';
import { snap } from '../../lib/geometry';
import { elementHeight } from '../../lib/sceneBuild';
import type { Floor, MapElement } from '../../types';
import { usePointerInteraction } from './usePointerInteraction';

const floor: Floor = { id: 'f1', store_id: 's1', name: 'Ground', level: 0, width_m: 40, height_m: 30, background_url: '' };
/** A 20 m shelf from (5, 6), an aisle strip behind it, and the entrance at (20, 19). */
const shelf: MapElement = { id: 'e1', floor_id: 'f1', type: 'shelf', shape: 'rect', geom: { x: 5, y: 6, w: 20, h: 1, rot: 0 }, label: 'Aisle 1', color: '', meta: '', z_index: 0 };
const aisle: MapElement = { id: 'a1', floor_id: 'f1', type: 'aisle', shape: 'rect', geom: { x: 5, y: 8, w: 20, h: 2, rot: 0 }, label: 'Aisle 3', color: '', meta: '', z_index: 2 };
const entrance: MapElement = { id: 'e2', floor_id: 'f1', type: 'entrance', shape: 'point', geom: { x: 20, y: 19 }, label: 'Entrance', color: '', meta: '', z_index: 1 };
const CAM: Camera3D = { yaw: 0.4, pitch: 0.6, dist: 30, tx: 20, ty: 15, tz: 0 };
const SIZE = { w: 800, h: 600 };
const DIST_MAX = distMaxFor(floor, SIZE.w / SIZE.h);

type Input = Parameters<typeof usePointerInteraction>[0];

/** A spot on the map, rounded to the pixel a pointer reports. */
const at = (x: number, y: number, z: number) => {
  const p = project(CAM, SIZE.w, SIZE.h, { x, y, z })!;
  return { x: Math.round(p.x), y: Math.round(p.y) };
};
/** The middle of the shelf's top: a press there lands on the fixture. */
const cap = () => at(15, 6.5, elementHeight(shelf));

function pointer(props: Partial<Input> = {}) {
  const canvas = document.createElement('canvas');
  document.body.appendChild(canvas);
  const camRef = { current: CAM };
  const moves = vi.fn((next: Camera3D) => {
    camRef.current = next; // as the map's own move does: noted at once, for the next event of the same drag
  });
  const hitsRef = { current: { pins: [] as PinHit[], aisles: [] as AisleHit[] } };
  const tweenSignal = { current: { cancelled: false } };
  const base = {
    canvasRef: { current: canvas }, size: SIZE, cam: CAM, camRef, distMax: DIST_MAX, distMaxRef: { current: DIST_MAX },
    tweenSignal, hitsRef, moveCam: moves,
    elements: [shelf, aisle, entrance], edit: false, locked: false, pickFilter: 'all' as const, wheelZoom: 'always' as const,
    grid: 0.5, selectedId: null,
  };
  let current: Partial<Input> = { ...base, ...props }; // what the parent has now: a change keeps the rest
  const { result, rerender } = renderHook((p: Input) => {
    const out = usePointerInteraction(p);
    // the canvas takes the handlers as the map's own JSX does, this render's each time
    useLayoutEffect(() => {
      const h = out.handlers;
      const on = canvas as unknown as Record<'onpointerdown' | 'onpointermove' | 'onpointerup' | 'onpointercancel' | 'onpointerleave', (e: PointerEvent<HTMLCanvasElement>) => void>;
      on.onpointerdown = h.onPointerDown;
      on.onpointermove = h.onPointerMove;
      on.onpointerup = h.onPointerUp;
      on.onpointercancel = h.onPointerCancel;
      on.onpointerleave = h.onPointerLeave;
    });
    return out;
  }, { initialProps: current as Input });
  const change = (next: Partial<Input>) => {
    current = { ...current, ...next };
    rerender(current as Input);
  };
  /** A pointer event. */
  const fire = (type: string, init: { pointerId: number; x: number; y: number; button?: number }) => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: init.x, clientY: init.y, button: init.button ?? -1 });
    Object.defineProperty(e, 'pointerId', { value: init.pointerId });
    act(() => { canvas.dispatchEvent(e); });
    return e;
  };
  const wheel = (init: { deltaY: number; ctrlKey?: boolean; metaKey?: boolean }) => {
    act(() => {
      canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: init.deltaY, ctrlKey: !!init.ctrlKey, metaKey: !!init.metaKey }));
    });
  };
  /** A product pin's hit target, as the last frame left it — on the shelf's top. */
  const pinOnTheShelf = () => {
    const { x, y } = cap();
    hitsRef.current = { pins: [{ productId: 'cola', locId: 'loc1', sx: x, sy: y }], aisles: [] };
    return { x, y };
  };
  return { result, moves, camRef, hitsRef, tweenSignal, change, fire, wheel, pinOnTheShelf };
}

/** The camera after the pointer moved `dxs, dys` screen px across the ground, from where it was. */
const panned = (dxs: number, dys: number, from: Camera3D = CAM) => {
  const k = from.dist * 0.0016; // metres a screen pixel, at this zoom
  const { yaw } = from;
  return {
    ...from,
    tx: from.tx - (Math.cos(yaw) * dxs + Math.sin(yaw) * dys) * k,
    ty: from.ty - (-Math.sin(yaw) * dxs + Math.cos(yaw) * dys) * k,
  };
};

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: SIZE.w, height: SIZE.h } as DOMRect);
});
afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('usePointerInteraction — orbit', () => {
  it('a drag orbits: yaw follows the pointer sideways from where it went down, pitch follows it vertically', () => {
    const { fire, moves } = pointer();
    fire('pointerdown', { pointerId: 1, x: 100, y: 100, button: 0 });
    fire('pointermove', { pointerId: 1, x: 140, y: 190 });
    expect(moves).toHaveBeenCalledTimes(1);
    const next = moves.mock.calls[0]![0];
    expect(next.yaw).toBeCloseTo(CAM.yaw + 40 * 0.005, 10);
    expect(next.pitch).toBeCloseTo(CAM.pitch + 90 * 0.005, 10);
    expect(next).toMatchObject({ dist: CAM.dist, tx: CAM.tx, ty: CAM.ty, tz: CAM.tz }); // …and nothing else of the camera
  });

  it('pitch stops at the ceiling and the floor', () => {
    const { fire, moves } = pointer();
    fire('pointerdown', { pointerId: 1, x: 100, y: 100, button: 0 });
    fire('pointermove', { pointerId: 1, x: 100, y: 900 });
    expect(moves.mock.calls[0]![0].pitch).toBeLessThanOrEqual(1.45);
    fire('pointerup', { pointerId: 1, x: 100, y: 900, button: 0 });
    fire('pointerdown', { pointerId: 2, x: 100, y: 100, button: 0 });
    fire('pointermove', { pointerId: 2, x: 100, y: -900 });
    expect(moves.mock.calls[1]![0].pitch).toBeGreaterThanOrEqual(0.18);
  });

  it('a drag builds on its own last move: the second event reads the camera the first left', () => {
    const { fire, moves } = pointer();
    fire('pointerdown', { pointerId: 1, x: 100, y: 100, button: 0 });
    fire('pointermove', { pointerId: 1, x: 120, y: 100 });
    fire('pointermove', { pointerId: 1, x: 150, y: 100 });
    expect(moves.mock.calls[0]![0].yaw).toBeCloseTo(CAM.yaw + 20 * 0.005, 10);
    expect(moves.mock.calls[1]![0].yaw).toBeCloseTo(CAM.yaw + 50 * 0.005, 10);
  });

  it('a tap that never moved is not a camera move — and the drag is over when the pointer is lifted', () => {
    const { fire, moves, result } = pointer();
    fire('pointerdown', { pointerId: 1, x: 100, y: 100, button: 0 });
    expect(result.current.grabbing).toBe(true);
    fire('pointerup', { pointerId: 1, x: 104, y: 103, button: 0 });
    expect(moves).not.toHaveBeenCalled();
    expect(result.current.grabbing).toBe(false);
    fire('pointermove', { pointerId: 1, x: 400, y: 300 }); // no button down now: this is a hover
    expect(moves).not.toHaveBeenCalled();
  });

  it('a press ends the camera glide in flight', () => {
    const { fire, tweenSignal } = pointer();
    fire('pointerdown', { pointerId: 1, x: 100, y: 100, button: 0 });
    expect(tweenSignal.current.cancelled).toBe(true);
  });
});

describe('usePointerInteraction — pan and pinch', () => {
  it('the middle button pans the camera target across the ground — and is kept from autoscrolling', () => {
    const { fire, moves, result } = pointer();
    expect(fire('pointerdown', { pointerId: 1, x: 200, y: 200, button: 1 }).defaultPrevented).toBe(true);
    expect(result.current.grabbing).toBe(true);
    fire('pointermove', { pointerId: 1, x: 260, y: 230 });
    expect(moves).toHaveBeenCalledTimes(1);
    expect(moves.mock.calls[0]![0]).toEqual(panned(60, 30));
    fire('pointerup', { pointerId: 1, x: 260, y: 230, button: 1 });
    expect(moves).toHaveBeenCalledTimes(1); // …and it is no tap
    expect(result.current.grabbing).toBe(false);
  });

  it('two fingers: a pinch zooms — fingers apart bring the eye nearer, together move it away', () => {
    const { fire, moves } = pointer();
    fire('pointerdown', { pointerId: 1, x: 300, y: 300, button: 0 });
    fire('pointerdown', { pointerId: 2, x: 400, y: 300, button: 0 });
    expect(moves).not.toHaveBeenCalled(); // the second finger ends the drag the first might have started
    fire('pointermove', { pointerId: 2, x: 500, y: 300 });
    const nearer = pinchCameraDistance(CAM.dist, 100, 200, DIST_MAX);
    // the fingers' middle went 50 px right as they spread: that pans too, at the new zoom
    expect(moves.mock.calls[0]![0]).toEqual({ ...panned(50, 0, { ...CAM, dist: nearer }), dist: nearer });
    fire('pointermove', { pointerId: 2, x: 250, y: 300 });
    const farther = pinchCameraDistance(CAM.dist, 100, 50, DIST_MAX);
    expect(moves.mock.calls[1]![0]).toEqual({ ...panned(-75, 0, { ...CAM, dist: farther }), dist: farther });
  });

  it('two fingers: the fingers’ centroid pans the camera target, sideways and forwards', () => {
    const { fire, moves } = pointer();
    fire('pointerdown', { pointerId: 1, x: 300, y: 300, button: 0 });
    fire('pointerdown', { pointerId: 2, x: 400, y: 300, button: 0 });
    // the pair slides 40 px right and 30 px down, as far apart as before: a pan, and no zoom
    fire('pointermove', { pointerId: 1, x: 340, y: 330 });
    fire('pointermove', { pointerId: 2, x: 440, y: 330 });
    expect(moves.mock.calls.at(-1)![0]).toEqual(panned(40, 30));
  });

  it('a pinch stops at the near stop, and at how far the eye may be pulled back', () => {
    const { fire, moves } = pointer();
    fire('pointerdown', { pointerId: 1, x: 300, y: 300, button: 0 });
    fire('pointerdown', { pointerId: 2, x: 301, y: 300, button: 0 });
    fire('pointermove', { pointerId: 2, x: 300 + 5000, y: 300 });
    expect(moves.mock.calls[0]![0].dist).toBe(DIST_MIN);
    fire('pointerup', { pointerId: 1, x: 300, y: 300, button: 0 });
    fire('pointerup', { pointerId: 2, x: 5300, y: 300, button: 0 });
    fire('pointerdown', { pointerId: 3, x: 300, y: 300, button: 0 });
    fire('pointerdown', { pointerId: 4, x: 5300, y: 300, button: 0 });
    fire('pointermove', { pointerId: 4, x: 301, y: 300 });
    expect(moves.mock.calls[1]![0].dist).toBe(DIST_MAX);
  });

  it('a finger lifted, what is left is no pinch', () => {
    const { fire, moves } = pointer();
    fire('pointerdown', { pointerId: 1, x: 300, y: 300, button: 0 });
    fire('pointerdown', { pointerId: 2, x: 400, y: 300, button: 0 });
    fire('pointerup', { pointerId: 2, x: 400, y: 300, button: 0 });
    fire('pointermove', { pointerId: 1, x: 330, y: 300 });
    expect(moves).not.toHaveBeenCalled();
  });
});

describe('usePointerInteraction — the wheel', () => {
  const afterNotch = (deltaY: number, from: number = CAM.dist) => Math.min(DIST_MAX, Math.max(DIST_MIN, from * Math.exp(deltaY * 0.0016)));

  it('a wheel notch zooms the camera — and two before React re-renders both count, the second building on the first', () => {
    const { wheel, moves } = pointer();
    wheel({ deltaY: 100 });
    expect(moves.mock.calls[0]![0].dist).toBeCloseTo(afterNotch(100), 10);
    wheel({ deltaY: 100 });
    expect(moves.mock.calls[1]![0].dist).toBeCloseTo(afterNotch(100, afterNotch(100)), 10);
    wheel({ deltaY: -300 }); // …and the other way
    expect(moves.mock.calls[2]![0].dist).toBeCloseTo(afterNotch(-300, afterNotch(100, afterNotch(100))), 10);
  });

  it('the wheel stops at the near stop, and at the far one', () => {
    const { wheel, moves } = pointer();
    wheel({ deltaY: -5000 });
    expect(moves.mock.calls[0]![0].dist).toBe(DIST_MIN);
    wheel({ deltaY: 5000 });
    expect(moves.mock.calls[1]![0].dist).toBe(DIST_MAX);
  });

  it("on an embedded map ('ctrl') only ctrl or ⌘ zooms — a plain wheel is left to scroll the page", () => {
    const { wheel, moves } = pointer({ wheelZoom: 'ctrl' });
    wheel({ deltaY: 100 });
    expect(moves).not.toHaveBeenCalled();
    wheel({ deltaY: 100, ctrlKey: true });
    expect(moves).toHaveBeenCalledTimes(1);
    wheel({ deltaY: 100, metaKey: true }); // ⌘, on a Mac
    expect(moves).toHaveBeenCalledTimes(2);
  });

  it('the far stop is how far the eye may be pulled back on this canvas', () => {
    const far = 290;
    const { wheel, moves } = pointer({ distMax: far, distMaxRef: { current: far } });
    wheel({ deltaY: 5000 });
    expect(moves.mock.calls[0]![0].dist).toBe(far);
  });

  it('the listener stays attached across renders, and reads the zoom mode it was last given', () => {
    const { wheel, moves, change } = pointer({ wheelZoom: 'ctrl' });
    wheel({ deltaY: 100 });
    expect(moves).not.toHaveBeenCalled();
    change({ wheelZoom: 'always' });
    wheel({ deltaY: 100 });
    expect(moves).toHaveBeenCalledTimes(1);
  });
});

describe('usePointerInteraction — the viewer', () => {
  it('a tap on a fixture opens it', () => {
    const onElementClick = vi.fn<(el: MapElement) => void>();
    const { fire } = pointer({ onElementClick });
    const { x, y } = cap();
    fire('pointerdown', { pointerId: 1, x, y, button: 0 });
    fire('pointerup', { pointerId: 1, x, y, button: 0 });
    expect(onElementClick).toHaveBeenCalledTimes(1);
    expect(onElementClick).toHaveBeenLastCalledWith(shelf);
  });

  it("a tap on a product pin wins over the shelf behind it — and 20 px down it is the shelf's", () => {
    const onElementClick = vi.fn<(el: MapElement) => void>();
    const onPinClick = vi.fn<(productId: string) => void>();
    const { fire, pinOnTheShelf } = pointer({ onElementClick, onPinClick });
    const { x, y } = pinOnTheShelf();
    fire('pointerdown', { pointerId: 1, x, y, button: 0 });
    fire('pointerup', { pointerId: 1, x: x + 17, y, button: 0 });
    expect(onPinClick).toHaveBeenLastCalledWith('cola');
    expect(onElementClick).not.toHaveBeenCalled();
    fire('pointerdown', { pointerId: 2, x, y: y + 20, button: 0 }); // still on the shelf: 20 px down its face
    fire('pointerup', { pointerId: 2, x, y: y + 20, button: 0 });
    expect(onElementClick).toHaveBeenCalledTimes(1);
    expect(onPinClick).toHaveBeenCalledTimes(1);
  });

  it('a tap on open floor is nothing', () => {
    const onElementClick = vi.fn<(el: MapElement) => void>();
    const { fire } = pointer({ onElementClick });
    const open = at(36, 27, 0);
    fire('pointerdown', { pointerId: 1, x: open.x, y: open.y, button: 0 });
    fire('pointerup', { pointerId: 1, x: open.x, y: open.y, button: 0 });
    expect(onElementClick).not.toHaveBeenCalled();
  });

  it('hover: the facing under the pointer lifts — its location id is given back — and drops when the pointer leaves it', () => {
    const { fire, result, pinOnTheShelf } = pointer();
    const { x, y } = pinOnTheShelf();
    fire('pointermove', { pointerId: 9, x, y });
    expect(result.current.hoverPinLocId).toBe('loc1');
    fire('pointermove', { pointerId: 9, x: x + 1, y });
    fire('pointerleave', { pointerId: 9, x, y });
    expect(result.current.hoverPinLocId).toBeNull();
  });

  it('hover: the shelf under the pointer is named for its card, on the face the pointer is — and only where a tap would open it', () => {
    const opened = pointer({ onElementClick: (el) => el });
    const { x, y } = cap();
    opened.fire('pointermove', { pointerId: 9, x, y });
    expect(opened.result.current.hoverShelf).toMatchObject({ id: 'e1', sx: x, sy: y });
    expect(['front', 'back']).toContain(opened.result.current.hoverShelf!.side);
    expect(opened.result.current.hoverAisle).toBeNull();
    // …nowhere to open it: the editor, the landing hero
    const notOpened = pointer();
    notOpened.fire('pointermove', { pointerId: 9, x, y });
    expect(notOpened.result.current.hoverShelf).toBeNull();
    expect(notOpened.result.current.hoverPinLocId).toBeNull();
  });

  it('hover: the state moves only when what is under the pointer changes — not on every pixel of the way', () => {
    const { fire, result } = pointer({ onElementClick: (el) => el });
    const { x, y } = cap();
    fire('pointermove', { pointerId: 9, x, y });
    const card = result.current.hoverShelf;
    fire('pointermove', { pointerId: 9, x: x + 2, y: y + 1 });
    fire('pointermove', { pointerId: 9, x: x + 4, y: y + 1 });
    expect(result.current.hoverShelf).toBe(card); // the same card: nothing downstream works again for it
  });

  it("hover: an aisle's disc shows what is stocked along it — unless a fixture is under the pointer too", () => {
    const { fire, result, hitsRef } = pointer({ onElementClick: (el) => el }); // where a tap opens what it lands on
    const disc = at(15, 9, 9); // high over the strip, where nothing stands
    hitsRef.current = { pins: [], aisles: [{ elementId: 'a1', sx: disc.x, sy: disc.y }] };
    fire('pointermove', { pointerId: 9, x: disc.x, y: disc.y });
    expect(result.current.hoverAisle).toEqual({ id: 'a1', sx: disc.x, sy: disc.y });
    const { x, y } = cap();
    hitsRef.current = { pins: [], aisles: [{ elementId: 'a1', sx: x, sy: y }] };
    fire('pointermove', { pointerId: 9, x, y });
    expect(result.current.hoverAisle).toBeNull(); // the shelf under it has the pointer's meaning
    fire('pointerleave', { pointerId: 9, x, y });
    expect(result.current.hoverAisle).toBeNull();
  });
});

describe('usePointerInteraction — the editor', () => {
  /** The snapped world delta the pointer's screen move makes, from the grab point — as the map works it out. */
  const deltaFor = (from: { x: number; y: number }, to: { x: number; y: number }, grid: number) => {
    const start = screenToWorldFloor(CAM, SIZE.w, SIZE.h, from.x, from.y)!;
    const now = screenToWorldFloor(CAM, SIZE.w, SIZE.h, to.x, to.y)!;
    return { dx: snap(start.x + (now.x - start.x), grid) - start.x, dy: snap(start.y + (now.y - start.y), grid) - start.y };
  };

  it('a press on a fixture selects it at once; a drag moves it on the floor plane in snapped steps; the release commits it', () => {
    const onSelectElement = vi.fn<(id: string | null) => void>();
    const onElementDrag = vi.fn<(id: string, dx: number, dy: number, phase: 'begin' | 'live' | 'push') => void>();
    const { fire, moves, result } = pointer({ edit: true, grid: 0.5, onSelectElement, onElementDrag });
    const { x, y } = cap();
    fire('pointerdown', { pointerId: 1, x, y, button: 0 });
    expect(onSelectElement).toHaveBeenLastCalledWith('e1');
    expect(onElementDrag).not.toHaveBeenCalled(); // nothing has moved yet
    const first = { x: x + 40, y: y + 12 };
    const far = { x: x + 150, y: y + 60 };
    fire('pointermove', { pointerId: 1, ...first });
    expect(onElementDrag).toHaveBeenLastCalledWith('e1', deltaFor({ x, y }, first, 0.5).dx, deltaFor({ x, y }, first, 0.5).dy, 'begin');
    fire('pointermove', { pointerId: 1, ...far });
    expect(onElementDrag).toHaveBeenLastCalledWith('e1', deltaFor({ x, y }, far, 0.5).dx, deltaFor({ x, y }, far, 0.5).dy, 'live');
    // on the grid: the point of the floor the pointer grabbed is carried to a grid line — as a 2D drag carries it
    const grabbed = screenToWorldFloor(CAM, SIZE.w, SIZE.h, x, y)!;
    const [, dx, dy] = onElementDrag.mock.lastCall!;
    expect((grabbed.x + dx) % 0.5).toBeCloseTo(0, 10);
    expect((grabbed.y + dy) % 0.5).toBeCloseTo(0, 10);
    expect(result.current.grabbing).toBe(true);
    fire('pointerup', { pointerId: 1, ...far, button: 0 });
    const last = onElementDrag.mock.calls.at(-2)!;
    expect(onElementDrag).toHaveBeenLastCalledWith(last[0], last[1], last[2], 'push'); // …committed where it was left
    expect(moves).not.toHaveBeenCalled(); // …and the camera never moved: the fixture did
    expect(result.current.grabbing).toBe(false);
  });

  it('moves that land on the same grid step are reported once', () => {
    const onElementDrag = vi.fn<(id: string, dx: number, dy: number, phase: 'begin' | 'live' | 'push') => void>();
    const { fire } = pointer({ edit: true, grid: 0.5, onElementDrag });
    const { x, y } = cap();
    fire('pointerdown', { pointerId: 1, x, y, button: 0 });
    // a pixel or two across the floor is less than half a grid step: both land where the press did
    expect(deltaFor({ x, y }, { x: x + 1, y }, 0.5)).toEqual(deltaFor({ x, y }, { x: x + 2, y }, 0.5));
    fire('pointermove', { pointerId: 1, x: x + 1, y });
    fire('pointermove', { pointerId: 1, x: x + 2, y });
    expect(onElementDrag).toHaveBeenCalledTimes(1);
    fire('pointermove', { pointerId: 1, x: x + 40, y }); // …and a real move is its own report
    expect(onElementDrag).toHaveBeenCalledTimes(2);
  });

  it('a press that never moved is a click: the fixture is selected, and nothing is dragged', () => {
    const onSelectElement = vi.fn<(id: string | null) => void>();
    const onElementDrag = vi.fn();
    const { fire } = pointer({ edit: true, onSelectElement, onElementDrag });
    const { x, y } = cap();
    fire('pointerdown', { pointerId: 1, x, y, button: 0 });
    fire('pointerup', { pointerId: 1, x, y, button: 0 });
    expect(onElementDrag).not.toHaveBeenCalled();
    expect(onSelectElement).toHaveBeenCalledTimes(2);
    expect(onSelectElement.mock.calls.every(([id]) => id === 'e1')).toBe(true);
  });

  it('a tap on a product pin over the fixture opens the pin, and does not select the fixture again', () => {
    const onSelectElement = vi.fn<(id: string | null) => void>();
    const onPinClick = vi.fn<(productId: string) => void>();
    const { fire, pinOnTheShelf } = pointer({ edit: true, onSelectElement, onPinClick });
    const { x, y } = pinOnTheShelf();
    fire('pointerdown', { pointerId: 1, x, y, button: 0 });
    fire('pointerup', { pointerId: 1, x, y, button: 0 });
    expect(onPinClick).toHaveBeenLastCalledWith('cola');
    expect(onSelectElement).toHaveBeenCalledTimes(1);
  });

  it('a real drag over a pin is a drag, not a pin tap', () => {
    const onElementDrag = vi.fn();
    const onPinClick = vi.fn<(productId: string) => void>();
    const { fire, pinOnTheShelf } = pointer({ edit: true, onElementDrag, onPinClick });
    const { x, y } = pinOnTheShelf();
    fire('pointerdown', { pointerId: 1, x, y, button: 0 });
    fire('pointermove', { pointerId: 1, x: x + 120, y });
    fire('pointerup', { pointerId: 1, x: x + 120, y, button: 0 });
    expect(onElementDrag).toHaveBeenCalled();
    expect(onPinClick).not.toHaveBeenCalled();
  });

  it('a press on open floor clears the selection — when something is selected — and orbits from there', () => {
    const onSelectElement = vi.fn<(id: string | null) => void>();
    const { fire, moves, change } = pointer({ edit: true, onSelectElement });
    const open = at(36, 27, 0);
    fire('pointerdown', { pointerId: 1, x: open.x, y: open.y, button: 0 });
    expect(onSelectElement).not.toHaveBeenCalled(); // …nothing was
    fire('pointermove', { pointerId: 1, x: open.x + 30, y: open.y });
    expect(moves).toHaveBeenCalledTimes(1);
    change({ selectedId: 'e1' });
    fire('pointerup', { pointerId: 1, x: open.x + 30, y: open.y, button: 0 });
    fire('pointerdown', { pointerId: 2, x: open.x, y: open.y, button: 0 });
    expect(onSelectElement).toHaveBeenLastCalledWith(null);
  });

  it("Select: Items hands the press to the pins — fixtures are neither grabbed nor selected, and the space orbits", () => {
    const onSelectElement = vi.fn<(id: string | null) => void>();
    const onElementDrag = vi.fn();
    const { fire, moves } = pointer({ edit: true, pickFilter: 'products', onSelectElement, onElementDrag });
    const { x, y } = cap();
    fire('pointerdown', { pointerId: 1, x, y, button: 0 });
    fire('pointermove', { pointerId: 1, x: x + 30, y });
    fire('pointerup', { pointerId: 1, x: x + 30, y, button: 0 });
    expect(onSelectElement).not.toHaveBeenCalled();
    expect(onElementDrag).not.toHaveBeenCalled();
    expect(moves).toHaveBeenCalledTimes(1); // …it is a drag of the camera
  });

  it('locked: fixtures are neither selected nor dragged — the camera still orbits', () => {
    const onSelectElement = vi.fn<(id: string | null) => void>();
    const onElementDrag = vi.fn();
    const { fire, moves, result } = pointer({ edit: true, locked: true, onSelectElement, onElementDrag });
    const { x, y } = cap();
    fire('pointermove', { pointerId: 1, x, y });
    expect(result.current.hoverPick).toBeNull(); // …nor previewed
    fire('pointerdown', { pointerId: 2, x, y, button: 0 });
    fire('pointermove', { pointerId: 2, x: x + 30, y });
    fire('pointerup', { pointerId: 2, x: x + 30, y, button: 0 });
    expect(onSelectElement).not.toHaveBeenCalled();
    expect(onElementDrag).not.toHaveBeenCalled();
    expect(moves).toHaveBeenCalledTimes(1);
  });

  it('the pick preview: the fixture a click would select, and where its tip floats', () => {
    const { fire, result } = pointer({ edit: true });
    const { x, y } = cap();
    fire('pointermove', { pointerId: 9, x, y });
    expect(result.current.hoverPick).toBe('e1');
    expect(result.current.pickTipAt).toEqual({ sx: x, sy: y });
    const id = result.current.hoverPick;
    fire('pointermove', { pointerId: 9, x: x + 3, y: y + 2 });
    expect(result.current.hoverPick).toBe(id); // the pick is the same…
    expect(result.current.pickTipAt).toEqual({ sx: x + 3, sy: y + 2 }); // …its tip follows the cursor
    fire('pointermove', { pointerId: 9, x: 10, y: 590 });
    expect(result.current.hoverPick).toBeNull();
    fire('pointermove', { pointerId: 9, x, y });
    fire('pointerleave', { pointerId: 9, x, y });
    expect(result.current.hoverPick).toBeNull();
    expect(result.current.pickTipAt).toBeNull();
  });

  it('a drag of a fixture is not a hover: the preview stays what it was when the press landed', () => {
    const { fire, result } = pointer({ edit: true });
    const { x, y } = cap();
    fire('pointermove', { pointerId: 1, x, y });
    fire('pointerdown', { pointerId: 1, x, y, button: 0 });
    fire('pointermove', { pointerId: 1, x: x + 100, y: y + 100 });
    expect(result.current.hoverPick).toBe('e1');
    expect(result.current.pickTipAt).toEqual({ sx: x, sy: y });
  });
});
