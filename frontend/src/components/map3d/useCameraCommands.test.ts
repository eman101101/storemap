/** What moves the camera from outside the pointer. Each signal from the parent
 *  is answered once: a new fitSignal refits the whole floor, a zoomCommand
 *  glides the distance, a focusElement glides the target to a fixture, a floor
 *  change re-aims the center. The clock and the display's frames are the
 *  test's, so a glide is read frame by frame. */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DIST_MAX, DIST_MIN, fitCamera, type Camera3D } from '../../lib/render3d';
import type { Floor, MapElement } from '../../types';
import { useCameraCommands } from './useCameraCommands';

const floor: Floor = { id: 'f1', store_id: 's1', name: 'Ground', level: 0, width_m: 40, height_m: 30, background_url: '' };
/** A 20 m shelf from (5, 6): its middle is (15, 6.5). */
const shelf: MapElement = { id: 'e1', floor_id: 'f1', type: 'shelf', shape: 'rect', geom: { x: 5, y: 6, w: 20, h: 1, rot: 0 }, label: 'Aisle 1', color: '', meta: '', z_index: 0 };
const entrance: MapElement = { id: 'e2', floor_id: 'f1', type: 'entrance', shape: 'point', geom: { x: 20, y: 19 }, label: 'Entrance', color: '', meta: '', z_index: 1 };
const CAM: Camera3D = { yaw: 0.4, pitch: 0.6, dist: 30, tx: 20, ty: 15, tz: 0 };
const SIZE = { w: 800, h: 600 };
/** How long a glide takes, and the space between the display's frames. */
const GLIDE_MS = 420;
const FRAME_MS = 16;
const GLIDE_FRAMES = Math.ceil(GLIDE_MS / FRAME_MS) + 1;

type Input = Parameters<typeof useCameraCommands>[0];

/** The hook over one floor. `moves` is the map's own move: it notes the camera at once, as a glide's next frame reads it. */
function commands(props: Partial<Input> = {}) {
  const camRef = { current: CAM };
  const moves = vi.fn((next: Camera3D) => {
    camRef.current = next;
  });
  const tweenSignal = { current: { cancelled: false } }; // the one glide in flight, as the map keeps it
  const base = {
    camRef, moveCam: moves, tweenSignal, distMaxRef: { current: DIST_MAX },
    floor, size: SIZE, fitSignal: 1, zoomCommand: null, focusElement: null,
    elements: [shelf, entrance], edit: false, grid: 0.25,
  };
  let current: Partial<Input> = { ...props }; // what the parent has now: a change keeps the rest, as a parent's state does
  const { result, rerender } = renderHook(
    (p: Partial<Input>) => {
      useCameraCommands({ ...base, ...p } as Input);
      return { tweenSignal, camRef };
    },
    { initialProps: current },
  );
  const change = (next: Partial<Input>) => {
    current = { ...current, ...next };
    rerender(current);
  };
  return { moves, change, state: result };
}

/** The frames a glide has asked the display for. */
let frames: { id: number; draw: (now: number) => void }[] = [];
let nextFrame = 1;
/** `n` display refreshes: each frame asked for is drawn at the time a display would give it. */
const refreshes = (n: number) => {
  for (let i = 0; i < n; i++) {
    act(() => { vi.advanceTimersByTime(FRAME_MS); });
    act(() => {
      for (const f of frames.splice(0)) f.draw(performance.now());
    });
  }
};
/** A glide runs its course. */
const glide = () => refreshes(GLIDE_FRAMES);
/** The distance each move of a glide put the camera at, in order. */
const distances = (moves: ReturnType<typeof commands>['moves']) => moves.mock.calls.map(([c]) => c.dist);

beforeEach(() => {
  frames = [];
  nextFrame = 1;
  vi.useFakeTimers({ toFake: ['performance'] }); // the glide's clock
  vi.stubGlobal('requestAnimationFrame', (draw: (now: number) => void) => {
    const id = nextFrame++;
    frames.push({ id, draw });
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames = frames.filter((f) => f.id !== id);
  });
});
afterEach(() => {
  document.body.innerHTML = ''; // the fields the keyboard tests typed into
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useCameraCommands — the Fit button', () => {
  it('a new fitSignal refits the camera to the whole floor, on the canvas it has', () => {
    const { moves, change } = commands({ fitSignal: 3 });
    expect(moves).not.toHaveBeenCalled(); // mounting is no fit: the view was fitted to begin with
    change({ fitSignal: 3 }); // the same signal, raised again
    expect(moves).not.toHaveBeenCalled();
    change({ fitSignal: 4 });
    expect(moves).toHaveBeenCalledTimes(1);
    expect(moves).toHaveBeenLastCalledWith(fitCamera(floor, SIZE.w / SIZE.h));
    expect(frames).toHaveLength(0); // a fit is at once, not a glide
  });

  it('the fit is to the floor and the canvas as they are when the signal comes', () => {
    const { moves, change } = commands({ fitSignal: 1 });
    const upstairs: Floor = { ...floor, id: 'f2', width_m: 80, height_m: 50 };
    const portrait = { w: 400, h: 800 };
    change({ fitSignal: 2, floor: upstairs, size: portrait });
    expect(moves).toHaveBeenCalledTimes(2); // …the floor changed under it too: first re-aimed, then fitted
    expect(moves).toHaveBeenNthCalledWith(1, { ...CAM, tx: 40, ty: 25, tz: 0 });
    expect(moves).toHaveBeenLastCalledWith(fitCamera(upstairs, 0.5));
  });
});

describe('useCameraCommands — the zoom pad', () => {
  it('a zoomCommand glides the distance by k — k > 1 is zoom IN, a shorter distance — and touches nothing else', () => {
    const { moves } = commands({ zoomCommand: { k: 2, seq: 1 } });
    glide();
    const dists = distances(moves);
    expect(dists.length).toBeGreaterThan(10);
    expect(dists.every((d, i) => i === 0 || d < dists[i - 1]!)).toBe(true); // only ever nearer
    expect(dists.at(-1)).toBeCloseTo(CAM.dist / 2, 10);
    expect(moves.mock.lastCall![0]).toEqual({ ...CAM, dist: CAM.dist / 2 });
  });

  it('the glide has the ease of every other camera move: most of the way early, settling at the end', () => {
    const { moves } = commands({ zoomCommand: { k: 2, seq: 1 } });
    const at = 13; // the frame 208 ms in: half the glide
    refreshes(at);
    const eased = 1 - Math.pow(1 - (at * FRAME_MS) / GLIDE_MS, 3);
    expect(distances(moves)[at - 1]).toBeCloseTo(CAM.dist + (CAM.dist / 2 - CAM.dist) * eased, 10);
    expect(distances(moves)[at - 1]).toBeLessThan(CAM.dist + (CAM.dist / 2 - CAM.dist) / 2); // past halfway, in distance
    refreshes(GLIDE_FRAMES - at);
    expect(distances(moves).at(-1)).toBeCloseTo(CAM.dist / 2, 10);
    expect(frames).toHaveLength(0); // …and the glide stops when it is done
  });

  it('the same command is answered once — whatever its k — and the next glides from where the last left off', () => {
    const { moves, change } = commands({ zoomCommand: { k: 2, seq: 7 } });
    glide();
    const answered = moves.mock.calls.length;
    change({ zoomCommand: { k: 3, seq: 7 } }); // the same seq, in a new object
    glide();
    expect(moves).toHaveBeenCalledTimes(answered);
    change({ zoomCommand: { k: 0.5, seq: 8 } }); // zoom OUT: k < 1, a longer distance
    glide();
    expect(moves.mock.calls.length).toBeGreaterThan(answered);
    expect(distances(moves).at(-1)).toBeCloseTo(CAM.dist, 10); // half the distance, halved again
  });

  it('the glide stops at the near stop, and at how far the eye may be pulled back on this canvas', () => {
    const { moves, change } = commands({ zoomCommand: { k: 1000, seq: 1 } });
    glide();
    expect(distances(moves).at(-1)).toBe(DIST_MIN);
    change({ zoomCommand: { k: 0.001, seq: 2 } });
    glide();
    expect(distances(moves).at(-1)).toBe(DIST_MAX);
  });

  it('a view fitted to a narrow canvas sits beyond the plain ceiling, and zooms out as far', () => {
    const { moves } = commands({ zoomCommand: { k: 0.001, seq: 1 }, distMaxRef: { current: 290 } });
    glide();
    expect(distances(moves).at(-1)).toBe(290);
  });

  it('A16: a zoom named by `to` lands where the floor under the eye is that many pixels to a metre, and no nearer than the near stop', () => {
    // this canvas is 600 px high: twenty pixels to a metre is the eye 32.2 m out
    const { moves } = commands({ zoomCommand: { to: 20, seq: 1 } });
    glide();
    expect(distances(moves).length).toBeGreaterThan(10); // a glide, like the pad's
    expect(distances(moves).at(-1)).toBeCloseTo(300 / Math.tan((25 * Math.PI) / 180) / 20, 9);
    expect(moves.mock.lastCall![0]).toEqual({ ...CAM, dist: 300 / Math.tan((25 * Math.PI) / 180) / 20 });
    const tooNear = commands({ zoomCommand: { to: 10_000, seq: 1 } });
    glide();
    expect(distances(tooNear.moves).at(-1)).toBe(DIST_MIN);
  });

  it('A16: a zoom named under the floor’s fitted view is that view — a small shop is not shrunk to show its aisles', () => {
    const shop: Floor = { ...floor, width_m: 16, height_m: 13 };
    const fitted = fitCamera(shop, SIZE.w / SIZE.h).dist;
    const { moves } = commands({ floor: shop, zoomCommand: { to: 3.6, seq: 1 } }); // the aisles' jump
    glide();
    expect(distances(moves).at(-1)).toBeCloseTo(fitted, 9);
  });
});

describe('useCameraCommands — a selection made elsewhere', () => {
  it('a focusElement aims the camera at the fixture — its middle — and leaves the angle and the zoom', () => {
    const { moves } = commands({ focusElement: { id: 'e1', seq: 1 } });
    glide();
    expect(moves.mock.calls.length).toBeGreaterThan(10); // a glide, like a zoom
    expect(moves.mock.lastCall![0]).toEqual({ ...CAM, tx: 15, ty: 6.5, tz: 0 });
  });

  it('the same focus is not answered twice; a point fixture is aimed at where it stands', () => {
    const { moves, change } = commands({ focusElement: { id: 'e1', seq: 1 } });
    glide();
    const answered = moves.mock.calls.length;
    change({ focusElement: { id: 'e2', seq: 1 } }); // the same seq, another fixture
    glide();
    expect(moves).toHaveBeenCalledTimes(answered);
    change({ focusElement: { id: 'e2', seq: 2 } });
    glide();
    expect(moves.mock.lastCall![0]).toMatchObject({ tx: 20, ty: 19, tz: 0 });
  });

  it('a focus on a fixture that is not on the floor moves nothing', () => {
    const { moves } = commands({ focusElement: { id: 'gone', seq: 1 } });
    glide();
    expect(moves).not.toHaveBeenCalled();
    expect(frames).toHaveLength(0);
  });
});

describe('useCameraCommands — a glide in flight', () => {
  it('a new glide ends the one in flight: the camera is carried on from where it had got to', () => {
    const { moves, change, state } = commands({ zoomCommand: { k: 2, seq: 1 } });
    refreshes(3);
    const reached = moves.mock.lastCall![0];
    expect(reached.dist).toBeLessThan(CAM.dist); // part of the way in…
    change({ zoomCommand: { k: 2, seq: 1 }, focusElement: { id: 'e1', seq: 1 } });
    glide();
    const after = moves.mock.calls.slice(3).map(([c]) => c);
    expect(after.length).toBeGreaterThan(10); // …and no further: the focus's glide owns the camera now
    expect(after.every((c) => c.dist === reached.dist)).toBe(true);
    expect(after.at(-1)).toEqual({ ...reached, tx: 15, ty: 6.5 });
    expect(state.current.tweenSignal.current.cancelled).toBe(false); // the one in flight
  });

  it('a glide starts from the camera as it is: a focus after a zoom keeps the zoom', () => {
    const { moves, change } = commands({ zoomCommand: { k: 2, seq: 1 } });
    glide();
    change({ focusElement: { id: 'e2', seq: 1 } });
    refreshes(1);
    expect(moves.mock.lastCall![0].dist).toBeCloseTo(CAM.dist / 2, 10);
  });
});

describe('useCameraCommands — a floor change', () => {
  it('keeps the shopper’s angle and zoom — only the center is re-aimed, at once', () => {
    const { moves, change } = commands();
    change({ floor: { ...floor, id: 'f2', width_m: 60, height_m: 44 } });
    expect(moves).toHaveBeenCalledTimes(1);
    expect(moves).toHaveBeenLastCalledWith({ ...CAM, tx: 30, ty: 22, tz: 0 });
    expect(frames).toHaveLength(0); // …not a whole-floor refit, which would jar mid-trip
  });

  it('the first mount still fits: coming to a floor is not changing floor', () => {
    const { moves } = commands({ floor: { ...floor, id: 'f2', width_m: 60, height_m: 44 } });
    expect(moves).not.toHaveBeenCalled();
  });

  it('the same floor, made another size, is not re-aimed', () => {
    const { moves, change } = commands();
    change({ floor: { ...floor, width_m: 60, height_m: 44 } });
    expect(moves).not.toHaveBeenCalled();
  });
});

describe('useCameraCommands — the edit-mode keyboard', () => {
  const press = (key: string, init: KeyboardEventInit = {}, target: EventTarget = window) => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    act(() => { target.dispatchEvent(e); });
    return e;
  };

  function editing(props: Partial<Input> = {}) {
    const onElementsChange = vi.fn<(els: MapElement[], history: 'begin' | 'live' | 'push') => void>();
    const onSelectElement = vi.fn<(id: string | null) => void>();
    const input = document.createElement('input');
    document.body.appendChild(input);
    const state = commands({ edit: true, selectedId: 'e1', onElementsChange, onSelectElement, ...props });
    return { ...state, onElementsChange, onSelectElement, input };
  }

  it('R turns a rect fixture a quarter at a time, round to where it began — and costs the map a history entry each time', () => {
    const { onElementsChange, change } = editing();
    for (const rot of [90, 180, 270, 0]) {
      press('r');
      expect(onElementsChange).toHaveBeenLastCalledWith([{ ...shelf, geom: { x: 5, y: 6, w: 20, h: 1, rot } }, entrance], 'push');
      change({ elements: onElementsChange.mock.lastCall![0] }); // …as the editor shows it now
    }
    press('R'); // the shift key is no different
    expect(onElementsChange).toHaveBeenLastCalledWith([{ ...shelf, geom: { x: 5, y: 6, w: 20, h: 1, rot: 90 } }, entrance], 'push');
  });

  it('a point fixture turns not', () => {
    const { onElementsChange } = editing({ selectedId: 'e2' });
    press('r');
    expect(onElementsChange).not.toHaveBeenCalled();
  });

  it('Delete and Backspace take the fixture away, and clear the selection', () => {
    const { onElementsChange, onSelectElement } = editing();
    press('Delete');
    expect(onElementsChange).toHaveBeenLastCalledWith([entrance], 'push');
    expect(onSelectElement).toHaveBeenLastCalledWith(null);
    press('Backspace');
    expect(onElementsChange).toHaveBeenCalledTimes(2);
    expect(onElementsChange).toHaveBeenLastCalledWith([entrance], 'push');
  });

  it('the arrows nudge the fixture by the grid — a whole metre with shift — and are not left to scroll the page', () => {
    const { onElementsChange, change } = editing();
    const moved = (x: number, y: number) => [{ ...shelf, geom: { x, y, w: 20, h: 1, rot: 0 } }, entrance];
    /** The editor shows the fixture where the last nudge left it, and the next starts from there. */
    const nudge = (key: string, init: KeyboardEventInit = {}) => {
      press(key, init);
      change({ elements: onElementsChange.mock.lastCall![0] });
    };
    expect(press('ArrowRight').defaultPrevented).toBe(true); // not left to scroll the page
    expect(onElementsChange).toHaveBeenLastCalledWith(moved(5.25, 6), 'push');
    change({ elements: onElementsChange.mock.lastCall![0] });
    nudge('ArrowLeft');
    expect(onElementsChange).toHaveBeenLastCalledWith(moved(5, 6), 'push');
    nudge('ArrowUp');
    expect(onElementsChange).toHaveBeenLastCalledWith(moved(5, 5.75), 'push');
    nudge('ArrowDown', { shiftKey: true });
    expect(onElementsChange).toHaveBeenLastCalledWith(moved(5, 6.75), 'push');
  });

  it('with no grid of its own, a nudge is a quarter metre', () => {
    const { onElementsChange } = editing({ grid: null });
    press('ArrowRight');
    expect(onElementsChange).toHaveBeenLastCalledWith([{ ...shelf, geom: { x: 5.25, y: 6, w: 20, h: 1, rot: 0 } }, entrance], 'push');
  });

  it('Escape clears the selection, and nothing else is heard with nothing selected', () => {
    const { onElementsChange, onSelectElement } = editing({ selectedId: null });
    press('Escape');
    expect(onSelectElement).not.toHaveBeenCalled();
    press('Delete');
    press('r');
    press('ArrowLeft');
    expect(onElementsChange).not.toHaveBeenCalled();
  });

  it('Escape drops the fixture that is selected', () => {
    const { onElementsChange, onSelectElement } = editing();
    press('Escape');
    expect(onSelectElement).toHaveBeenCalledTimes(1);
    expect(onSelectElement).toHaveBeenLastCalledWith(null);
    expect(onElementsChange).not.toHaveBeenCalled();
  });

  it('typed into a field, the same keys are the field’s', () => {
    const { onElementsChange, onSelectElement, input } = editing();
    for (const key of ['r', 'Delete', 'Backspace', 'ArrowLeft']) press(key, {}, input);
    expect(onElementsChange).not.toHaveBeenCalled();
    expect(onSelectElement).not.toHaveBeenCalled();
  });

  it('out of edit mode the keys are the browser’s, and are again the moment the map leaves edit mode', () => {
    const { onElementsChange, change } = editing();
    change({ edit: false });
    press('Delete');
    expect(onElementsChange).not.toHaveBeenCalled();
    change({ edit: true });
    press('r');
    expect(onElementsChange).toHaveBeenCalledTimes(1);
  });

  it('a fixture that is no longer on the floor is not edited', () => {
    const { onElementsChange } = editing({ selectedId: 'gone' });
    press('Delete');
    press('r');
    expect(onElementsChange).not.toHaveBeenCalled();
  });
});
