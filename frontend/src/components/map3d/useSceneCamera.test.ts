/** The camera the 3D map draws from, and how a frame is asked for: a move is
 *  noted at once — before React gets round to re-rendering — and told to the
 *  parent; however many frames are asked for, at most one is drawn per
 *  display refresh. The display's frames are drawn by hand. */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DIST_MAX, fitCamera, type Camera3D } from '../../lib/render3d';
import type { Floor } from '../../types';
import { useSceneCamera } from './useSceneCamera';

const floor: Floor = { id: 'f1', store_id: 's1', name: 'Ground', level: 0, width_m: 40, height_m: 30, background_url: '' };
const CAM: Camera3D = { yaw: 0.4, pitch: 0.6, dist: 30, tx: 20, ty: 15, tz: 0 };
const SIZE = { w: 800, h: 600 };

/** The frames the map has asked the display for, oldest first. */
let frames: { id: number; draw: () => void }[] = [];
let nextFrame = 1;
const cancelled: number[] = [];

beforeEach(() => {
  frames = [];
  nextFrame = 1;
  cancelled.length = 0;
  vi.stubGlobal('requestAnimationFrame', (draw: () => void) => {
    const id = nextFrame++; // counted from 1, as a browser's are
    frames.push({ id, draw });
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    cancelled.push(id);
    frames = frames.filter((f) => f.id !== id);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** A refresh: every frame asked for is drawn. */
const refresh = () => {
  act(() => {
    for (const f of frames.splice(0)) f.draw();
  });
};

describe('useSceneCamera', () => {
  it('is where the parent has the camera, and follows it from render to render', () => {
    const { result, rerender } = renderHook(({ cam }) => useSceneCamera({ cam, floor, size: SIZE, onCamera: vi.fn() }), {
      initialProps: { cam: CAM },
    });
    expect(result.current.camRef.current).toBe(CAM);
    const turned = { ...CAM, yaw: 1 };
    rerender({ cam: turned });
    expect(result.current.camRef.current).toBe(turned);
  });

  it('a move is noted at once — before React gets round to re-rendering — and the parent is told of each', () => {
    const onCamera = vi.fn<(c: Camera3D) => void>();
    const { result } = renderHook(() => useSceneCamera({ cam: CAM, floor, size: SIZE, onCamera }));
    const turned: Camera3D = { ...CAM, yaw: 1 };
    act(() => {
      result.current.moveCam(turned);
      // the next pointer event of the same drag builds on this, not on the last render
      expect(result.current.camRef.current).toBe(turned);
      result.current.moveCam({ ...turned, pitch: 1 });
    });
    expect(onCamera).toHaveBeenCalledTimes(2);
    expect(onCamera).toHaveBeenNthCalledWith(1, turned);
    expect(onCamera).toHaveBeenLastCalledWith({ ...turned, pitch: 1 });
  });

  it('a move asks for a frame', () => {
    const { result } = renderHook(() => useSceneCamera({ cam: CAM, floor, size: SIZE, onCamera: vi.fn() }));
    act(() => result.current.moveCam({ ...CAM, yaw: 1 }));
    expect(frames).toHaveLength(1);
  });

  it("many asks, one frame: the frame pending is not asked for twice, and the map's drawing runs once a refresh", () => {
    const { result } = renderHook(() => useSceneCamera({ cam: CAM, floor, size: SIZE, onCamera: vi.fn() }));
    const drawing = vi.fn();
    result.current.drawRef.current = drawing;
    act(() => {
      result.current.requestDraw();
      result.current.requestDraw();
      result.current.requestDraw();
    });
    expect(frames).toHaveLength(1);
    refresh();
    expect(drawing).toHaveBeenCalledTimes(1);
    expect(frames).toHaveLength(0);
    // …and once that one is drawn, the next ask is a frame again
    act(() => result.current.requestDraw());
    refresh();
    expect(drawing).toHaveBeenCalledTimes(2);
  });

  it('the frame still pending when the map unmounts is cancelled, and never drawn', () => {
    const { result, unmount } = renderHook(() => useSceneCamera({ cam: CAM, floor, size: SIZE, onCamera: vi.fn() }));
    const drawing = vi.fn();
    result.current.drawRef.current = drawing;
    act(() => result.current.requestDraw());
    expect(frames).toHaveLength(1);
    unmount();
    expect(cancelled).toEqual([1]);
    refresh();
    expect(drawing).not.toHaveBeenCalled();
  });

  it('says how far the eye may be pulled back on this canvas: a whole-floor fit sits beyond the plain ceiling, and is still zoomed from', () => {
    const { result, rerender } = renderHook(({ floor: on, size }) => useSceneCamera({ cam: CAM, floor: on, size, onCamera: vi.fn() }), {
      initialProps: { floor, size: SIZE },
    });
    expect(result.current.distMax).toBe(DIST_MAX); // a small floor: the usual ceiling
    const bigBox: Floor = { ...floor, width_m: 300, height_m: 200 };
    const portrait = { w: 400, h: 800 };
    rerender({ floor: bigBox, size: portrait });
    expect(fitCamera(bigBox, 0.5).dist).toBeGreaterThan(DIST_MAX);
    expect(result.current.distMax).toBe(fitCamera(bigBox, 0.5).dist);
    // …kept where the always-attached wheel listener can read it without going stale
    expect(result.current.distMaxRef.current).toBe(result.current.distMax);
  });

  it('a new parent callback re-binds the move; the camera, the hits and the glide signal stay the same objects', () => {
    const { result, rerender } = renderHook(({ onCamera }) => useSceneCamera({ cam: CAM, floor, size: SIZE, onCamera }), {
      initialProps: { onCamera: vi.fn<(c: Camera3D) => void>() },
    });
    const first = result.current;
    rerender({ onCamera: vi.fn<(c: Camera3D) => void>() });
    expect(result.current.moveCam).not.toBe(first.moveCam); // bound to the parent's callback…
    expect(result.current.requestDraw).toBe(first.requestDraw);
    for (const kept of ['camRef', 'distMaxRef', 'tweenSignal', 'hitsRef', 'drawRef'] as const) {
      expect(result.current[kept]).toBe(first[kept]);
    }
  });
});
