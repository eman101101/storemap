/** The 3D map: what it hands the raster, layer by layer — and only what
 *  changed — and how it takes a drag. jsdom has no canvas and no WebGL, so the
 *  scene stands in as one that notes what it is given (test/fakeScene.ts); the
 *  raster itself is covered by threeScene.test.ts and the browser journeys in
 *  e2e/. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { StrictMode } from 'react';
import { render, act, cleanup, waitFor } from '@testing-library/react';
import Map3D from './Map3D';
import { device, FakeScene } from '../test/fakeScene';
import type { Floor, MapElement } from '../types';
import type { Camera3D, Face } from '../lib/render3d';
import type { Pin } from '../lib/stocking';

vi.mock('../lib/threeScene', async () => (await import('../test/fakeScene')).fakeSceneModule());

const floor: Floor = { id: 'f1', store_id: 's1', name: 'Ground', level: 0, width_m: 40, height_m: 30, background_url: '' };
const elements: MapElement[] = [
  { id: 'e1', floor_id: 'f1', type: 'shelf', shape: 'rect', geom: { x: 5, y: 6, w: 20, h: 1, rot: 0 }, label: 'Aisle 1', color: '', meta: '', z_index: 0 },
  { id: 'e2', floor_id: 'f1', type: 'entrance', shape: 'point', geom: { x: 20, y: 19 }, label: 'Entrance', color: '', meta: '', z_index: 1 },
];
const pin: Pin = {
  location: { id: 'loc1', product_id: 'cola', x: 15, y: 6.5 },
  product: { name: 'Cola', category_color: '#c0392b', image_url: '/media/cola.jpg' },
};
const route = [
  { x: 1, y: 1 },
  { x: 9, y: 9 },
];
/** The same arrays from render to render, as a parent's state would be. */
const pins = [pin];
const route2 = [{ x: 2, y: 2 }, { x: 12, y: 12 }];
const CAM: Camera3D = { yaw: 0.4, pitch: 0.6, dist: 30, tx: 20, ty: 15, tz: 0 };
type CamSpy = ReturnType<typeof vi.fn<(c: Camera3D) => void>>;

beforeEach(() => {
  device.available = true;
  FakeScene.all = [];
  // jsdom has neither a canvas nor a ResizeObserver
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderMap({
  edit,
  onUnavailable,
  onCamera = vi.fn<(c: Camera3D) => void>(),
  strict = false,
  stockFaces = true,
}: { edit?: boolean; onUnavailable?: () => void; onCamera?: CamSpy; strict?: boolean; stockFaces?: boolean | null } = {}) {
  // the stocking tests ask for it by name (null leaves the prop out, for the map's own default —
  // SHELF_STOCKING, off for now)
  const map = (extra: { route?: typeof route; focusPinId?: string | null } = {}) => (
    <Map3D floor={floor} elements={elements} pins={pins} stockPins={pins} {...(stockFaces === null ? {} : { stockFaces })} route={route} camera={CAM} onCamera={onCamera} edit={edit} onUnavailable={onUnavailable} {...extra} />
  );
  const view = render(strict ? <StrictMode>{map()}</StrictMode> : map());
  const canvas = view.container.querySelector('canvas[aria-label="3D store map"]') as HTMLCanvasElement;
  return { ...view, map, container: view.container, canvas, onCamera };
}

/** jsdom has no PointerEvent: a mouse event of the pointer's type carries what the map reads. */
function pointer(canvas: HTMLCanvasElement, type: string, init: { pointerId: number; x: number; y: number; button?: number }) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: init.x, clientY: init.y, button: init.button ?? -1 });
  Object.defineProperty(e, 'pointerId', { value: init.pointerId });
  return act(() => { canvas.dispatchEvent(e); });
}

/** The one scene the map is drawing through. */
const scene = async () => {
  await waitFor(() => expect(FakeScene.all.at(-1)?.of('setGround')).toHaveLength(1));
  return FakeScene.all.at(-1)!;
};

describe('Map3D', () => {
  it('lays the raster’s canvas under its own from the first paint', async () => {
    const { container, canvas } = renderMap();
    const raster = container.querySelector('canvas.map3d-gl');
    expect(raster).not.toBeNull();
    expect(raster!.nextElementSibling).toBe(canvas); // the stack: the raster, then labels and pointers over it
    await waitFor(() => expect(canvas).toHaveAttribute('data-engine', 'webgl'));
  });

  it('where there is no WebGL: says so, and goes on saying it only once', async () => {
    device.available = false;
    const onUnavailable = vi.fn();
    const { canvas } = renderMap({ onUnavailable });
    await waitFor(() => expect(onUnavailable).toHaveBeenCalledTimes(1));
    expect(canvas).toHaveAttribute('data-engine', 'loading'); // nothing has drawn, and nothing will
  });

  it('in edit mode the same engine draws', async () => {
    const { container } = renderMap({ edit: true });
    expect(container.querySelector('canvas.map3d-gl')).not.toBeNull();
    expect((await scene()).of('setFixtures')).toHaveLength(1);
  });

  it('while shelf photos are off for now, a map stands nothing on its shelves — asked for by name, they come back', async () => {
    const { unmount } = renderMap({ stockFaces: null });
    const bare = await scene();
    await waitFor(() => expect(bare.of('setStock')).toHaveLength(1));
    // the shelf's own faces are there — the box, and its painted boards — and nothing stands on them
    expect((bare.of('setFixtures')[0]![0] as Map<string, Face[]>).get('e1')!.length).toBeGreaterThan(5);
    const [stock, photos] = bare.of('setStock')[0]! as [Map<string, Face[]>, Set<string>];
    expect(stock.size).toBe(0);
    expect(photos.size).toBe(0);
    unmount();
    renderMap();
    const stocked = await scene();
    await waitFor(() => expect(stocked.of('setStock')).toHaveLength(1));
    expect((stocked.of('setStock')[0]![0] as Map<string, Face[]>).get('e1')!.length).toBeGreaterThan(0);
  });

  it('hands the scene the floor, the fixtures, the stocking and the route — each once', async () => {
    renderMap();
    const s = await scene();
    expect(s.of('setGround')).toEqual([[expect.any(Array), 40, 30]]);
    // a point marker has no faces of its own: the shelf's are the one part
    const fixtures = s.of('setFixtures')[0]![0] as Map<string, Face[]>;
    expect([...fixtures.keys()]).toEqual(['e1']);
    expect(fixtures.get('e1')!.length).toBeGreaterThan(5); // the box, and its painted boards
    // the pinned product, on the shelf it stands against
    const [stock, photos] = s.of('setStock')[0]! as [Map<string, Face[]>, Set<string>];
    expect([...stock.keys()]).toEqual(['e1']);
    expect(stock.get('e1')!.every((f) => f.photo === '/media/cola.jpg')).toBe(true);
    expect([...photos]).toEqual(['/media/cola.jpg']);
    expect(s.of('setRoute')).toHaveLength(1);
    expect((s.of('setRoute')[0]![0] as Face[]).length).toBe(1);
  });

  it('hands over only the layer that changed', async () => {
    const { map, rerender } = renderMap();
    const s = await scene();
    const [stock] = s.of('setStock')[0]! as [Map<string, Face[]>];
    // a new route: the floor, the fixtures and the stocking are not handed over again at all
    rerender(map({ route: route2 }));
    await waitFor(() => expect(s.of('setRoute')).toHaveLength(2));
    expect(s.of('setGround')).toHaveLength(1);
    expect(s.of('setFixtures')).toHaveLength(1);
    expect(s.of('setStock')).toHaveLength(1);
    // the searched item changes: the stocking is handed over again, the shelf it stands on built anew…
    rerender(map({ route: route2, focusPinId: 'loc1' }));
    await waitFor(() => expect(s.of('setStock')).toHaveLength(2));
    const [nextStock] = s.of('setStock')[1]! as [Map<string, Face[]>];
    expect(nextStock.get('e1')).not.toBe(stock.get('e1'));
    // …and nothing else is
    expect(s.of('setFixtures')).toHaveLength(1);
    expect(s.of('setRoute')).toHaveLength(2);
  });

  it('lets the scene go when it unmounts', async () => {
    const { unmount } = renderMap();
    const s = await scene();
    expect(s.disposed).toBe(false);
    unmount();
    expect(s.disposed).toBe(true);
  });

  it('mounted twice over, as development does, draws through one scene', async () => {
    renderMap({ strict: true });
    await waitFor(() => expect(FakeScene.all.length).toBeGreaterThan(0));
    await act(async () => {});
    // the first mount's scene is let go as soon as it is made; one lives
    expect(FakeScene.all.filter((s) => !s.disposed)).toHaveLength(1);
    expect(FakeScene.all.at(-1)!.of('setGround')).toHaveLength(1);
  });

  it('a drag orbits: yaw follows the pointer sideways from where it went down, pitch follows it vertically', () => {
    const { canvas, onCamera } = renderMap();
    pointer(canvas, 'pointerdown', { pointerId: 1, x: 100, y: 100, button: 0 });
    pointer(canvas, 'pointermove', { pointerId: 1, x: 140, y: 190 });
    expect(onCamera).toHaveBeenCalledTimes(1);
    const next = onCamera.mock.calls[0]![0];
    expect(next.yaw).toBeCloseTo(CAM.yaw + 40 * 0.005, 10);
    expect(next.pitch).toBeCloseTo(CAM.pitch + 90 * 0.005, 10);
  });

  it('pitch stops at the ceiling and the floor', () => {
    const { canvas, onCamera } = renderMap();
    pointer(canvas, 'pointerdown', { pointerId: 1, x: 100, y: 100, button: 0 });
    pointer(canvas, 'pointermove', { pointerId: 1, x: 100, y: 900 });
    expect((onCamera.mock.calls[0]![0]).pitch).toBeLessThanOrEqual(1.45);
    pointer(canvas, 'pointerup', { pointerId: 1, x: 100, y: 900, button: 0 });
    pointer(canvas, 'pointerdown', { pointerId: 2, x: 100, y: 100, button: 0 });
    pointer(canvas, 'pointermove', { pointerId: 2, x: 100, y: -900 });
    expect((onCamera.mock.calls[1]![0]).pitch).toBeGreaterThanOrEqual(0.18);
  });

  it("two wheel notches before React re-renders both count: the second builds on the first, not on the stale camera", () => {
    const { canvas, onCamera } = renderMap();
    const wheel = () => new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 });
    // one batch, as a trackpad flick arrives: no re-render between the two
    act(() => {
      canvas.dispatchEvent(wheel());
      canvas.dispatchEvent(wheel());
    });
    expect(onCamera).toHaveBeenCalledTimes(2);
    const afterOne = CAM.dist * Math.exp(0.16);
    expect((onCamera.mock.calls[0]![0]).dist).toBeCloseTo(afterOne, 10);
    expect((onCamera.mock.calls[1]![0]).dist).toBeCloseTo(afterOne * Math.exp(0.16), 10);
  });

  it('a tap that never moved is not a camera move', () => {
    const { canvas, onCamera } = renderMap();
    pointer(canvas, 'pointerdown', { pointerId: 1, x: 100, y: 100, button: 0 });
    pointer(canvas, 'pointerup', { pointerId: 1, x: 104, y: 103, button: 0 });
    expect(onCamera).not.toHaveBeenCalled();
  });
});
