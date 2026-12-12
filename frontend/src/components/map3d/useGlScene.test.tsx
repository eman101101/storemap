/** The 3D map's engine: three.js is loaded and the scene made on the canvas
 *  under the map's own, both kept to the map's box at the device's pixel
 *  ratio, the scene let go when the map goes — and the map told where WebGL
 *  cannot be had, once. jsdom has neither a canvas nor a ResizeObserver, so
 *  both are stood in for; the scene is test/fakeScene's. */
import { StrictMode } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { device, FakeScene } from '../../test/fakeScene';
import { useGlScene } from './useGlScene';

/** The canvases the stand-in scene was made on, oldest first. */
const madeOn = vi.hoisted(() => [] as HTMLCanvasElement[]);

vi.mock('../../lib/threeScene', async () => {
  const scene = (await import('../../test/fakeScene')).fakeSceneModule();
  return {
    ...scene,
    // the same stand-in scene, noting the canvas it was made on
    GlScene: class extends scene.GlScene {
      constructor(canvas: HTMLCanvasElement, onContextLost?: () => void) {
        super(canvas, onContextLost);
        madeOn.push(canvas);
      }
    },
  };
});

/** What the hook last gave back — from the component that owns its canvases, as Map3D does. */
let engine: ReturnType<typeof useGlScene>;
function Engine({ onUnavailable }: { onUnavailable?: () => void }) {
  engine = useGlScene({ onUnavailable });
  return (
    <>
      <canvas ref={engine.glCanvasRef} />
      <canvas ref={engine.canvasRef} />
    </>
  );
}

/** What the ResizeObserver was given: the test says when the box changes. */
let resized: (() => void) | null;
/** The box the map's canvas lays out in — jsdom lays nothing out. */
let box = { width: 0, height: 0 };

beforeEach(() => {
  device.available = true;
  FakeScene.all = [];
  madeOn.length = 0;
  resized = null;
  box = { width: 0, height: 0 };
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) {
      resized = callback;
    }
    observe() {}
    disconnect() {}
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockImplementation(() => {
    const { width, height } = box;
    return { width, height, left: 0, top: 0, right: width, bottom: height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.stubGlobal('devicePixelRatio', 1);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useGlScene', () => {
  it('makes the scene on the raster’s canvas, under the map’s own, once its module is in', async () => {
    const { container } = render(<Engine />);
    const [raster, overlay] = container.querySelectorAll('canvas');
    expect(raster!.nextElementSibling).toBe(overlay); // the stack: the raster, then labels and pointers over it
    expect(engine.ready).toBe(false); // its module is not in yet
    await waitFor(() => expect(engine.ready).toBe(true));
    expect(engine.failed).toBe(false);
    expect(madeOn).toEqual([raster]);
    expect(engine.sceneRef.current).toBe(FakeScene.all.at(-1));
  });

  it('where there is no WebGL: the map is told once, no scene is made, and none ever will be', async () => {
    device.available = false;
    const onUnavailable = vi.fn();
    render(<Engine onUnavailable={onUnavailable} />);
    await waitFor(() => expect(onUnavailable).toHaveBeenCalledTimes(1));
    expect(FakeScene.all).toHaveLength(0);
    expect(engine.failed).toBe(true);
    expect(engine.ready).toBe(false);
    expect(engine.sceneRef.current).toBeNull();
    expect(engine.preparing).toBe(false); // it is not preparing: it has failed
    await act(async () => {});
    expect(onUnavailable).toHaveBeenCalledTimes(1);
  });

  it('lets the scene go when the map unmounts', async () => {
    const { unmount } = render(<Engine />);
    await waitFor(() => expect(engine.ready).toBe(true));
    const scene = FakeScene.all.at(-1)!;
    expect(scene.disposed).toBe(false);
    unmount();
    expect(scene.disposed).toBe(true);
    expect(engine.sceneRef.current).toBeNull();
  });

  it('unmounted before the module is in, no scene is made at all', async () => {
    const { unmount } = render(<Engine />);
    unmount();
    await act(async () => {});
    expect(FakeScene.all).toHaveLength(0);
  });

  it('mounted twice over, as development does, draws through one scene', async () => {
    render(<StrictMode><Engine /></StrictMode>);
    await waitFor(() => expect(engine.ready).toBe(true));
    await act(async () => {});
    const living = FakeScene.all.filter((s) => !s.disposed);
    expect(living).toHaveLength(1);
    expect(engine.sceneRef.current).toBe(living[0]);
  });

  it('the device taking its context back: the map is told, once, and no longer draws through the scene', async () => {
    const onUnavailable = vi.fn();
    render(<Engine onUnavailable={onUnavailable} />);
    await waitFor(() => expect(engine.ready).toBe(true));
    await act(async () => {
      FakeScene.all.at(-1)!.onContextLost!(); // a tab restored after a long sleep, a GPU reset
    });
    expect(onUnavailable).toHaveBeenCalledTimes(1);
    expect(engine.ready).toBe(false);
    expect(engine.failed).toBe(true);
    expect(engine.sceneRef.current).toBeNull();
    expect(engine.preparing).toBe(false);
    await act(async () => {});
    expect(onUnavailable).toHaveBeenCalledTimes(1);
  });

  it('says it is preparing only if the module takes a moment — a quick load shows no flicker of a hint', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    render(<Engine />);
    expect(engine.preparing).toBe(false);
    act(() => { vi.advanceTimersByTime(299); });
    expect(engine.preparing).toBe(false);
    act(() => { vi.advanceTimersByTime(1); });
    expect(engine.preparing).toBe(true);
    // then the module is in: the map is ready, and nothing is preparing
    await act(async () => {});
    expect(engine.ready).toBe(true);
    expect(engine.preparing).toBe(false);
  });

  it('a quick load is never said to be preparing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    render(<Engine />);
    await act(async () => {});
    expect(engine.ready).toBe(true);
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(engine.preparing).toBe(false);
  });

  it('keeps to the box it is given, measured as it is observed and again whenever the box changes', async () => {
    box = { width: 640, height: 480 };
    render(<Engine />);
    expect(engine.size).toEqual({ w: 640, h: 480 });
    box = { width: 900, height: 300 };
    await act(async () => { resized!(); });
    expect(engine.size).toEqual({ w: 900, h: 300 });
    // a box with no size to it is no measurement
    box = { width: 0, height: 0 };
    await act(async () => { resized!(); });
    expect(engine.size).toEqual({ w: 900, h: 300 });
  });

  it('keeps the canvas above the raster to the map’s size at the device pixel ratio — two device pixels to one at most', async () => {
    box = { width: 640, height: 480 };
    const { container } = render(<Engine />);
    await act(async () => {});
    const overlay = container.querySelectorAll('canvas')[1]!;
    expect([overlay.width, overlay.height]).toEqual([300, 150]); // a canvas as the document makes it
    const ctx = {} as CanvasRenderingContext2D;
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(ctx);
    vi.stubGlobal('devicePixelRatio', 2);
    expect(engine.overlayContext(engine.size)).toEqual({ ctx, dpr: 2 });
    expect([overlay.width, overlay.height]).toEqual([1280, 960]);
    // …and that is the most it is drawn at, on a screen denser still
    vi.stubGlobal('devicePixelRatio', 3);
    expect(engine.overlayContext(engine.size)).toEqual({ ctx, dpr: 2 });
    expect([overlay.width, overlay.height]).toEqual([1280, 960]);
    // or fewer, on a screen of one
    vi.stubGlobal('devicePixelRatio', 1);
    expect(engine.overlayContext(engine.size)).toEqual({ ctx, dpr: 1 });
    expect([overlay.width, overlay.height]).toEqual([640, 480]);
  });

  it('where the canvas above the raster has no 2D context there is none to give — though it is still kept to size', async () => {
    box = { width: 640, height: 480 };
    const { container } = render(<Engine />);
    await act(async () => {});
    const overlay = container.querySelectorAll('canvas')[1]!;
    expect(engine.overlayContext(engine.size)).toBeNull();
    expect([overlay.width, overlay.height]).toEqual([640, 480]);
  });
});
