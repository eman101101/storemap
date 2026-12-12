/** One frame of the 3D map: the raster with the camera, the size and the pixel
 *  ratio, then the overlay over it — and where every tappable thing landed. A
 *  new frame for every change; the drawing keeps one identity and shows what
 *  the map is when it is drawn. jsdom has no canvas, so a context that notes
 *  what is painted on it stands in, and the scene is test/fakeScene's. The
 *  frame is drawn through the real useSceneCamera, as the map draws it. */
import { act, renderHook } from '@testing-library/react';
import { useCallback } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { project } from '../../lib/camera3d';
import { MODERN_THEME, type Camera3D, type MapTheme, type Pin3D } from '../../lib/render3d';
import type { WorldPt } from '../../lib/geometry';
import type { GlScene } from '../../lib/threeScene';
import type { MapElement } from '../../types';
import { FakeScene } from '../../test/fakeScene';
import { useSceneCamera } from './useSceneCamera';
import { useSceneFrame } from './useSceneFrame';

const SIZE = { w: 800, h: 600 };
const CAM: Camera3D = { yaw: 0.4, pitch: 0.6, dist: 30, tx: 20, ty: 15, tz: 0 };
const shelf: MapElement = { id: 'e1', floor_id: 'f1', type: 'shelf', shape: 'rect', geom: { x: 5, y: 6, w: 20, h: 1, rot: 0 }, label: 'Aisle 1', color: '', meta: '', z_index: 0 };
/** A product stocked at this spot on the shelf: where its tap lands is worked out by the overlay. */
const SPOT = { x: 15, y: 6.5, z: 1.5 };
const pin: Pin3D = { productId: 'cola', locId: 'loc1', x: 15, y: 6.5, color: '#c0392b', ax: SPOT.x, ay: SPOT.y, az: SPOT.z };
const route = [{ x: 1, y: 1 }, { x: 9, y: 9 }];

/** A 2D context that notes what is painted on it, and the styles it is given, in order. */
function recordingContext() {
  const calls: string[] = [];
  const ctx = new Proxy({} as CanvasRenderingContext2D, {
    get: (_target, key) => {
      if (key === 'measureText') return () => ({ width: 20 });
      if (typeof key !== 'string') return undefined;
      return (...args: unknown[]) => {
        calls.push(`${key}(${args.join(',')})`);
      };
    },
    set: (_target, key, value) => {
      calls.push(`${String(key)}=${String(value)}`);
      return true;
    },
  });
  return { ctx, calls };
}

/** The frames the map has asked the display for, oldest first. */
let frames: { id: number; draw: () => void }[] = [];
let nextFrame = 1;
/** A refresh: every frame asked for so far is drawn. One asked for from inside a frame waits for the next. */
const refresh = () => {
  act(() => {
    for (const f of frames.splice(0)) f.draw();
  });
};

beforeEach(() => {
  frames = [];
  nextFrame = 1;
  vi.stubGlobal('requestAnimationFrame', (draw: () => void) => {
    const id = nextFrame++;
    frames.push({ id, draw });
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames = frames.filter((f) => f.id !== id);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

type Shown = {
  cam: Camera3D;
  route?: WorldPt[] | null;
  theme?: MapTheme;
  edit?: boolean;
  selectedId?: string | null;
  hoverPick?: string | null;
  /** A 2D context, or none. */
  context: 'yes' | 'none';
};

function frame(shown: Shown) {
  const painted = recordingContext();
  // one object from render to render, as useGlScene's ref is
  const sceneRef = { current: new FakeScene(document.createElement('canvas')) as unknown as GlScene };
  const images = new Map<string, HTMLImageElement>();
  const floor = { id: 'f1', store_id: 's1', name: 'Ground', level: 0, width_m: 40, height_m: 30, background_url: '' };
  // the same arrays from render to render, as a parent's state would be
  const elements = [shelf];
  const pins = [pin];
  const { result, rerender } = renderHook(
    (props: Shown) => {
      const camera = useSceneCamera({ cam: props.cam, floor, size: SIZE, onCamera: vi.fn() });
      // bound, as the map's own is, to nothing that changes from render to render
      const overlayContext = useCallback(() => (props.context === 'none' ? null : { ctx: painted.ctx, dpr: 2 }), [props.context]);
      useSceneFrame({
        sceneRef, size: SIZE,
        overlayContext,
        camRef: camera.camRef, hitsRef: camera.hitsRef, drawRef: camera.drawRef, requestDraw: camera.requestDraw,
        cam: props.cam, images, elements, route: props.route, pins, tripStops: undefined,
        theme: props.theme ?? MODERN_THEME, edit: props.edit ?? false, selectedId: props.selectedId ?? null, hoverPick: props.hoverPick ?? null,
        ready: true, failed: false,
      });
      return camera;
    },
    { initialProps: shown },
  );
  const render = vi.spyOn(sceneRef.current, 'render');
  const setPhotos = vi.spyOn(sceneRef.current, 'setPhotos');
  return { result, rerender, render, setPhotos, calls: painted.calls, images };
}

const close = (at: { x: number; y: number }) => ({ sx: expect.closeTo(at.x, 6), sy: expect.closeTo(at.y, 6) });

describe('useSceneFrame', () => {
  it('one frame: the raster with the camera, the size and the pixel ratio, then the overlay cleared over it', () => {
    const { render, calls } = frame({ cam: CAM, route, context: 'yes' });
    refresh();
    expect(render).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledWith(CAM, SIZE.w, SIZE.h, 2);
    // the overlay canvas is cleared in CSS pixels, on a transform that counts device pixels
    expect(calls.slice(0, 2)).toEqual(['setTransform(2,0,0,2,0,0)', 'clearRect(0,0,800,600)']);
    expect(calls.length).toBeGreaterThan(2); // …and the labels, markers and route painted after it
  });

  it('notes where every tappable thing landed in the frame, in screen pixels', () => {
    const { result } = frame({ cam: CAM, context: 'yes' });
    refresh();
    const at = project(CAM, SIZE.w, SIZE.h, SPOT)!;
    expect(result.current.hitsRef.current.pins).toEqual([{ productId: 'cola', locId: 'loc1', ...close(at) }]);
  });

  it('keeps one drawing from the first frame to the last, and each frame shows the map as it is then', () => {
    const { result, rerender, render } = frame({ cam: CAM, route, context: 'yes' });
    const drawing = result.current.drawRef.current;
    const turned: Camera3D = { ...CAM, yaw: 1 };
    rerender({ cam: turned, route: [{ x: 2, y: 2 }, { x: 12, y: 12 }], context: 'yes' });
    expect(result.current.drawRef.current).toBe(drawing);
    refresh();
    expect(render).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenLastCalledWith(turned, SIZE.w, SIZE.h, 2);
  });

  it('a change that lands between the frame being asked for and drawn is what that frame shows', () => {
    const { rerender, render } = frame({ cam: CAM, context: 'yes' });
    rerender({ cam: { ...CAM, yaw: 0.5 }, context: 'yes' });
    rerender({ cam: { ...CAM, yaw: 0.9 }, context: 'yes' });
    refresh();
    // one frame for the three asks, showing the last of the three
    expect(render).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenLastCalledWith({ ...CAM, yaw: 0.9 }, SIZE.w, SIZE.h, 2);
  });

  it('a frame for every change the camera or the overlay shows — and none for a render that changes nothing', () => {
    const same: Shown = { cam: CAM, route, context: 'yes' };
    const { rerender, render } = frame(same);
    refresh();
    expect(render).toHaveBeenCalledTimes(1);
    rerender(same);
    refresh();
    expect(render).toHaveBeenCalledTimes(1);
    rerender({ ...same, theme: { ...MODERN_THEME, dark: true } });
    refresh();
    expect(render).toHaveBeenCalledTimes(2);
  });

  it("edit mode: the overlay strokes the selection's dashed outline, and a subtler solid one for the element a click would select — none outside edit mode", () => {
    const editing: Shown = { cam: CAM, edit: true, context: 'yes' };
    const { rerender, calls, render } = frame({ ...editing, selectedId: 'e1' });
    refresh();
    expect(calls).toContain('setLineDash(7,4)');
    calls.length = 0;
    // nothing selected, the shelf only hovered: a click would select it
    rerender({ ...editing, hoverPick: 'e1' });
    refresh();
    expect(calls).toContain('strokeStyle=rgba(228, 87, 46, 0.65)');
    expect(calls).toContain('lineWidth=1.8');
    expect(calls).not.toContain('setLineDash(7,4)');
    // not editing, the same id is worth a frame (nothing is outlined any more) — and nothing is
    calls.length = 0;
    rerender({ ...editing, hoverPick: 'e1', edit: false });
    refresh();
    expect(render).toHaveBeenCalledTimes(3);
    expect(calls).not.toContain('strokeStyle=rgba(228, 87, 46, 0.65)');
  });

  it('without a 2D context there is nothing a frame can do', () => {
    const { render } = frame({ cam: CAM, context: 'none' });
    refresh();
    expect(render).not.toHaveBeenCalled();
  });

  it('the photos that have arrived are handed to the scene with every frame, and a frame that painted any asks for the next', () => {
    const { render, setPhotos, images, result } = frame({ cam: CAM, context: 'yes' });
    setPhotos.mockReturnValueOnce(true);
    refresh();
    expect(setPhotos).toHaveBeenNthCalledWith(1, images, result.current.requestDraw);
    expect(render).toHaveBeenCalledTimes(1);
    expect(frames).toHaveLength(1); // the frame painted a few photos: it asked for the next
    refresh();
    expect(render).toHaveBeenCalledTimes(2);
    expect(frames).toHaveLength(0); // …which painted none more: the map is still
  });

  it('the scene keeps the map’s way of asking for a frame, for when a photo has finished decoding', () => {
    const { render, setPhotos } = frame({ cam: CAM, context: 'yes' });
    refresh();
    // the stand-in takes no arguments; the map gave it two
    const photoReady = (setPhotos.mock.calls[0] as unknown[])[1] as () => void;
    act(() => photoReady());
    refresh();
    expect(render).toHaveBeenCalledTimes(2);
  });
});
