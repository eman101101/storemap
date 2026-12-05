/** The WebGL engine's frames as the frame guard sees them from inside the
 *  map: measured only while a shopper has the map in hand, and a device that
 *  draws them too slowly is switched to the classic engine. jsdom has no
 *  WebGL — threeScene is stood in for — and requestAnimationFrame is a queue
 *  the test fires by hand, on a clock of its own: every frame interval is the
 *  test's to choose. What no test here can say is how any real device draws. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup, waitFor } from '@testing-library/react';
import Map3D from './Map3D';
import { resetFrameGuard, getFrameStats, INTERACTION_MS, MIN_FRAMES } from '../lib/frameGuard';
import { ENGINE_EVENT, isAutoEngineEvent, setEnginePref } from '../lib/prefs';
import * as bsp from '../lib/bsp';
import type { Floor, MapElement } from '../types';
import type { Camera3D } from '../lib/render3d';

vi.mock('../lib/threeScene', () => ({
  webglAvailable: () => true,
  // answers everything the map asks of a live engine, and draws nothing
  GlScene: class {
    setGeometry() {}
    render() {}
    dispose() {}
  },
}));

const floor: Floor = { id: 'f1', store_id: 's1', name: 'Ground', level: 0, width_m: 40, height_m: 30, background_url: '' };
const elements: MapElement[] = [
  { id: 'e1', floor_id: 'f1', type: 'shelf', shape: 'rect', geom: { x: 5, y: 6, w: 20, h: 1, rot: 0 }, label: 'Aisle 1', color: '', meta: '', z_index: 0 },
];
const CAM: Camera3D = { yaw: 0.4, pitch: 0.6, dist: 30, tx: 20, ty: 15, tz: 0 };

/** The page's clock, and its frames: both move only when the test says so. */
let clock = 0;
let queued: Map<number, FrameRequestCallback>;
let nextHandle = 0;

beforeEach(() => {
  localStorage.clear();
  resetFrameGuard();
  // jsdom has neither a canvas nor a ResizeObserver
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  queued = new Map();
  nextHandle = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    queued.set(++nextHandle, cb);
    return nextHandle;
  });
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => {
    queued.delete(handle);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** One frame, `ms` after the last: every callback waiting for it runs, at the new time. */
function frame(ms: number) {
  act(() => {
    clock += ms;
    const due = [...queued.values()];
    queued.clear();
    for (const cb of due) cb(clock);
  });
}
/** Time goes by with nobody touching the map: to the guard, the next drag is a new interaction. */
const lull = () => frame(INTERACTION_MS + 1);

/** jsdom has no PointerEvent: a mouse event of the pointer's type carries what the map reads. */
function pointer(canvas: HTMLCanvasElement, type: string, x: number, y: number, button = -1) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  act(() => {
    canvas.dispatchEvent(e);
  });
}
/** A drag across the map: `frames` pointer moves, a frame drawn after each, `ms` apart. */
function drag(canvas: HTMLCanvasElement, frames: number, ms: number) {
  pointer(canvas, 'pointerdown', 100, 100, 0);
  // the first frame after a pause has no interval to measure: it only starts the clock
  pointer(canvas, 'pointermove', 120, 100);
  frame(ms);
  for (let i = 1; i <= frames; i++) {
    pointer(canvas, 'pointermove', 120 + i * 4, 100 + i * 3);
    frame(ms);
  }
  pointer(canvas, 'pointerup', 120 + (frames + 1) * 4, 100 + (frames + 1) * 3, 0);
}
/** Three separate drags, 20 frames at 50 ms each: 20 a second, the map barely following the hand. */
const jankyDrags = (canvas: HTMLCanvasElement) => {
  drag(canvas, 20, 50);
  lull();
  drag(canvas, 20, 50);
  lull();
  drag(canvas, 20, 50);
};

/** The map on the WebGL engine, engine in and waiting on its first frame. */
async function webglMap() {
  const utils = render(<Map3D floor={floor} elements={elements} pins={[]} camera={CAM} onCamera={vi.fn()} engine="webgl" />);
  const canvas = utils.container.querySelector('canvas[aria-label="3D store map"]') as HTMLCanvasElement;
  await waitFor(() => expect(canvas).toHaveAttribute('data-engine', 'webgl'));
  return { ...utils, canvas };
}

describe('Map3D — the frame guard at work', () => {
  it('a device that draws WebGL too slowly is switched to the classic engine, while the shopper is dragging', async () => {
    const heard: Event[] = [];
    const listen = (e: Event) => heard.push(e);
    window.addEventListener(ENGINE_EVENT, listen);
    try {
      const { canvas } = await webglMap();
      drag(canvas, 20, 50);
      lull();
      drag(canvas, 20, 50);
      lull();
      // two drags are not enough to judge a device on
      expect(localStorage.getItem('storemap.engine')).toBeNull();
      drag(canvas, 20, 50);
      expect(localStorage.getItem('storemap.engine')).toBe('classic');
      expect(localStorage.getItem('storemap.engine.guard')).toBe('auto');
      expect(getFrameStats()).toEqual({ avgMs: 50, frames: MIN_FRAMES, bursts: 3, tripped: true });
      // said the way a choice is said — every open map switches — but marked as the guard's doing
      expect(heard).toHaveLength(1);
      expect(isAutoEngineEvent(heard[0]!)).toBe(true);
    } finally {
      window.removeEventListener(ENGINE_EVENT, listen);
    }
  });

  it('a smooth one is left on WebGL, however long it is dragged', async () => {
    const { canvas } = await webglMap();
    for (let d = 0; d < 5; d++) {
      drag(canvas, 40, 1000 / 60);
      lull();
    }
    expect(localStorage.getItem('storemap.engine')).toBeNull();
    expect(getFrameStats()).toEqual({ avgMs: expect.closeTo(1000 / 60, 5), frames: 200, bursts: 5, tripped: false });
  });

  it('frames drawn while nobody has the map in hand are not measured', async () => {
    const { canvas, rerender } = await webglMap();
    /** The page moves the camera (a link that flew there, say): the map redraws, at 20 a second. */
    const redraw = (i: number) => {
      rerender(<Map3D floor={floor} elements={elements} pins={[]} camera={{ ...CAM, yaw: CAM.yaw + i * 0.01 }} onCamera={vi.fn()} engine="webgl" />);
      frame(50);
    };
    for (let i = 1; i <= 80; i++) redraw(i);
    expect(getFrameStats().frames).toBe(0); // no hand on it: none of it is held against WebGL

    // one notch of the wheel, and the map draws on: a second and a half of that is the shopper's experience
    act(() => {
      canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 }));
    });
    for (let i = 1; i <= 40; i++) redraw(i);
    expect(getFrameStats().frames).toBe(Math.ceil(INTERACTION_MS / 50) - 1);
    expect(getFrameStats().tripped).toBe(false);
  });

  it('a hidden tab’s frames are not the map’s to answer for', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const { canvas } = await webglMap();
    jankyDrags(canvas);
    expect(getFrameStats().frames).toBe(0);
    expect(localStorage.getItem('storemap.engine')).toBeNull();
  });

  it('a device whose owner chose an engine is left on it, however slowly it draws', async () => {
    setEnginePref('webgl');
    const { canvas } = await webglMap();
    jankyDrags(canvas);
    expect(localStorage.getItem('storemap.engine')).toBe('webgl');
    expect(localStorage.getItem('storemap.engine.guard')).toBe('off');
    expect(getFrameStats().frames).toBe(0);
  });

  it('the classic engine is never measured: slow or not, it is the fallback', async () => {
    const utils = render(<Map3D floor={floor} elements={elements} pins={[]} camera={CAM} onCamera={vi.fn()} />);
    const canvas = utils.container.querySelector('canvas[aria-label="3D store map"]') as HTMLCanvasElement;
    expect(canvas).toHaveAttribute('data-engine', 'classic');
    jankyDrags(canvas);
    expect(getFrameStats().frames).toBe(0);
  });

  it('WebGL has its depth from the GPU: once it is drawing, the map orders no face for the canvas', async () => {
    const build = vi.spyOn(bsp, 'buildLayeredBSP');
    const buildSteps = vi.spyOn(bsp, 'buildLayeredBSPSteps');
    const { rerender } = await webglMap();
    build.mockClear();
    buildSteps.mockClear();
    // new fixtures, then a turn of the camera
    rerender(
      <Map3D
        floor={floor}
        elements={[...elements, { id: 'e2', floor_id: 'f1', type: 'shelf', shape: 'rect', geom: { x: 5, y: 9, w: 20, h: 1, rot: 0 }, label: 'Aisle 2', color: '', meta: '', z_index: 0 }]}
        pins={[]}
        camera={CAM}
        onCamera={vi.fn()}
        engine="webgl"
      />
    );
    frame(16);
    rerender(<Map3D floor={floor} elements={elements} pins={[]} camera={{ ...CAM, yaw: CAM.yaw + 0.3 }} onCamera={vi.fn()} engine="webgl" />);
    frame(16);
    expect(build).not.toHaveBeenCalled();
    expect(buildSteps).not.toHaveBeenCalled();
  });
});
