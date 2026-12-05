/** The classic engine's depth ordering in the map: ordered on the spot while
 *  a floor is small enough, a slice at a time in idle time past that — and
 *  what the shopper sees meanwhile. jsdom has no canvas and no idle
 *  callbacks: frames are counted through a stand-in context, and idle
 *  callbacks through a queue the test fires. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import Map3D from './Map3D';
import { IDLE_BSP_FACES } from '../lib/bsp';
import { IDLE_TIMEOUT_MS } from '../lib/idleWork';
import { buildSceneFaces, type Camera3D } from '../lib/render3d';
import type { Floor, MapElement } from '../types';

const smallFloor: Floor = { id: 'f1', store_id: 's1', name: 'Ground', level: 0, width_m: 40, height_m: 30, background_url: '' };
const shelf = (id: string, x: number, y: number): MapElement => ({
  id, floor_id: 'big', type: 'shelf', shape: 'rect', geom: { x, y, w: 4, h: 1, rot: 0 }, label: '', color: '', meta: '', z_index: 1,
});
/** A floor with more faces than the map orders in one go: 200 gondolas in 20 rows. */
const bigFloor: Floor = { id: 'big', store_id: 's1', name: 'Big', level: 0, width_m: 60, height_m: 60, background_url: '' };
const bigElements: MapElement[] = Array.from({ length: 200 }, (_, i) => shelf(`s${i}`, 6 + (i % 10) * 5.4, 4 + Math.floor(i / 10) * 2.6));
/** A pin on the first gondola's face: its facings are the stocking. */
const pinOn = (id: string): { location: { id: string; x: number; y: number; product_id: string }; product: { name: string } } => ({
  location: { id, x: 8, y: 5, product_id: 'p1' }, product: { name: 'Cola' },
});
const CAM: Camera3D = { yaw: 0.4, pitch: 0.6, dist: 30, tx: 30, ty: 30, tz: 0 };

type IdleGlobals = { requestIdleCallback?: unknown; cancelIdleCallback?: unknown };

/** A stand-in for the browser's idle callbacks: every request is queued, with
 *  its options, until the test fires it; a withdrawn one is dropped. */
function idleBrowser() {
  let last = 0;
  const queued = new Map<number, { cb: IdleRequestCallback; opts: IdleRequestOptions | undefined }>();
  const request = vi.fn((cb: IdleRequestCallback, opts?: IdleRequestOptions) => {
    queued.set(++last, { cb, opts });
    return last;
  });
  const cancel = vi.fn((handle: number) => {
    queued.delete(handle);
  });
  Object.assign(globalThis as unknown as IdleGlobals, { requestIdleCallback: request, cancelIdleCallback: cancel });
  /** Let all the idle time the work needs go by. */
  const fireAll = () => act(() => {
    let fired = 0;
    while (queued.size) {
      const [handle, entry] = [...queued][0]!;
      queued.delete(handle);
      entry.cb({ timeRemaining: () => 8, didTimeout: false });
      if (++fired > 5000) throw new Error('the idle work never finished');
    }
  });
  return { request, cancel, queued, fireAll };
}

let frames: { drawn: number };
let context2d: CanvasRenderingContext2D;

beforeEach(() => {
  // jsdom has neither a ResizeObserver nor a canvas: this one draws nothing,
  // but counts the classic engine's frames (it paints one sky per frame)
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  frames = { drawn: 0 };
  context2d = new Proxy({
    createLinearGradient: () => {
      frames.drawn++;
      return { addColorStop: () => {} };
    },
    measureText: () => ({ width: 10 }),
  }, {
    get: (target, key) => (key in target ? Reflect.get(target, key) : () => {}),
    set: () => true,
  }) as unknown as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context2d);
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  const g = globalThis as unknown as IdleGlobals;
  delete g.requestIdleCallback;
  delete g.cancelIdleCallback;
});

function renderMap(props: {
  floor?: Floor; elements?: MapElement[]; edit?: boolean; stockPins?: { location: { id: string; x: number; y: number; product_id: string }; product: { name: string } }[]; camera?: Camera3D;
} = {}) {
  const utils = render(
    <Map3D
      floor={props.floor ?? smallFloor}
      elements={props.elements ?? [shelf('e1', 5, 6)]}
      pins={[]}
      stockPins={props.stockPins ?? []}
      camera={props.camera ?? CAM}
      onCamera={vi.fn()}
      edit={props.edit ?? false}
    />
  );
  const note = () => utils.container.querySelector('[role="status"]');
  const canvas = () => utils.container.querySelector('canvas[aria-label="3D store map"]') as HTMLCanvasElement;
  return { ...utils, note, canvas };
}

describe('Map3D — the classic engine’s depth ordering', () => {
  it('a small floor is ordered on the spot: drawn at once, and nothing is ever “preparing”', () => {
    const browser = idleBrowser();
    const { note, canvas } = renderMap();
    expect(frames.drawn).toBeGreaterThan(0);
    expect(note()).toBeNull();
    expect(browser.request).not.toHaveBeenCalled();
    expect(canvas()).toHaveAttribute('data-engine', 'classic');
  });

  it('a big floor is ordered in idle time — with a timeout, so it always gets there — and says so until its first frame', () => {
    expect(buildSceneFaces(bigFloor, bigElements).length).toBeGreaterThanOrEqual(IDLE_BSP_FACES);
    const browser = idleBrowser();
    const { note, canvas } = renderMap({ floor: bigFloor, elements: bigElements });
    // nothing can be drawn yet: the map says what is happening instead of showing nothing
    expect(note()).toHaveTextContent('Preparing the 3D view…');
    expect(frames.drawn).toBe(0);
    expect(browser.request).toHaveBeenCalledTimes(1);
    expect(browser.request.mock.calls[0]![1]?.timeout).toBe(IDLE_TIMEOUT_MS);
    // idle time goes by, a slice at a time
    browser.fireAll();
    expect(note()).toBeNull();
    expect(frames.drawn).toBeGreaterThan(0);
    expect(canvas()).toHaveAttribute('data-engine', 'classic');
  });

  it('while a rebuild is pending the map goes on drawing from the trees it already has', () => {
    const browser = idleBrowser();
    const { rerender, note } = renderMap({ floor: bigFloor, elements: bigElements });
    browser.fireAll();
    const firstFrames = frames.drawn;
    expect(firstFrames).toBeGreaterThan(0);

    // the stocking changes: the solids want ordering again, more of them than
    // go in one attempt — so a build is pending…
    rerender(
      <Map3D floor={bigFloor} elements={bigElements} pins={[]} stockPins={[pinOn('l1')]} camera={CAM} onCamera={vi.fn()} />
    );
    expect(browser.queued.size).toBe(1);
    // …and the map is neither blank nor "preparing": last finished trees still draw
    expect(note()).toBeNull();

    // a turn of the camera in the meantime is drawn from those trees
    rerender(
      <Map3D floor={bigFloor} elements={bigElements} pins={[]} stockPins={[pinOn('l1')]} camera={{ ...CAM, yaw: CAM.yaw + 0.3 }} onCamera={vi.fn()} />
    );
    expect(frames.drawn).toBeGreaterThan(firstFrames);
    expect(browser.queued.size).toBe(1); // the camera is not an input: the pending build stands

    browser.fireAll();
    expect(browser.queued).toHaveLength(0);
  });

  it('the pending work is withdrawn when the faces change, and when the map goes away', () => {
    const browser = idleBrowser();
    const { rerender, unmount } = renderMap({ floor: bigFloor, elements: bigElements });
    expect(browser.queued.size).toBe(1);
    const first = browser.request.mock.results[0]!.value;

    // a fixture moves: every layer wants ordering again — the old work is withdrawn, the new asked for
    rerender(
      <Map3D floor={bigFloor} elements={[...bigElements.slice(1), shelf('moved', 9, 4)]} pins={[]} camera={CAM} onCamera={vi.fn()} />
    );
    expect(browser.cancel).toHaveBeenCalledWith(first);
    expect(browser.request).toHaveBeenCalledTimes(2);
    expect(browser.queued.size).toBe(1);

    unmount();
    expect(browser.cancel).toHaveBeenCalledWith(browser.request.mock.results[1]!.value);
    expect(browser.queued).toHaveLength(0);
  });

  it('the editor orders even a big floor on the spot: a dragged fixture must follow the pointer', () => {
    const browser = idleBrowser();
    const { note } = renderMap({ floor: bigFloor, elements: bigElements, edit: true });
    expect(frames.drawn).toBeGreaterThan(0);
    expect(note()).toBeNull();
    expect(browser.request).not.toHaveBeenCalled();
  });

  it('where the browser has no idle callbacks the work runs on a timer instead, to the same end', async () => {
    const { note } = renderMap({ floor: bigFloor, elements: bigElements });
    expect(note()).not.toBeNull();
    await waitForFrames(note);
    expect(note()).toBeNull();
    expect(frames.drawn).toBeGreaterThan(0);
  });
});

/** Poll until the map has nothing left to say: real timers, as the fallback uses. */
async function waitForFrames(note: () => Element | null) {
  for (let i = 0; i < 400 && note() !== null; i++) {
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    });
  }
}
