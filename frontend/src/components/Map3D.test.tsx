/** The 3D map: which engine draws it, and how it takes a drag. jsdom has no
 *  WebGL and no canvas, so the WebGL engine itself is covered by
 *  threeScene.test.ts and the browser journeys in e2e/. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup, waitFor } from '@testing-library/react';
import Map3D from './Map3D';
import type { Floor, MapElement } from '../types';
import type { Camera3D } from '../lib/render3d';

const floor: Floor = { id: 'f1', store_id: 's1', name: 'Ground', level: 0, width_m: 40, height_m: 30, background_url: '' };
const elements: MapElement[] = [
  { id: 'e1', floor_id: 'f1', type: 'shelf', shape: 'rect', geom: { x: 5, y: 6, w: 20, h: 1, rot: 0 }, label: 'Aisle 1', color: '', meta: '', z_index: 0 },
  { id: 'e2', floor_id: 'f1', type: 'entrance', shape: 'point', geom: { x: 20, y: 19 }, label: 'Entrance', color: '', meta: '', z_index: 1 },
];
const CAM: Camera3D = { yaw: 0.4, pitch: 0.6, dist: 30, tx: 20, ty: 15, tz: 0 };
type CamSpy = ReturnType<typeof vi.fn<(c: Camera3D) => void>>;

beforeEach(() => {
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
  engine,
  edit,
  onEngineUnavailable,
  onCamera = vi.fn<(c: Camera3D) => void>(),
}: {
  engine?: 'webgl' | 'classic';
  edit?: boolean;
  onEngineUnavailable?: () => void;
  onCamera?: CamSpy;
} = {}) {
  const { container } = render(
    <Map3D floor={floor} elements={elements} pins={[]} camera={CAM} onCamera={onCamera} engine={engine} edit={edit} onEngineUnavailable={onEngineUnavailable} />
  );
  const canvas = container.querySelector('canvas[aria-label="3D store map"]') as HTMLCanvasElement;
  return { container, canvas, onCamera };
}

/** jsdom has no PointerEvent: a mouse event of the pointer's type carries what the map reads. */
function pointer(canvas: HTMLCanvasElement, type: string, init: { pointerId: number; x: number; y: number; button?: number }) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: init.x, clientY: init.y, button: init.button ?? -1 });
  Object.defineProperty(e, 'pointerId', { value: init.pointerId });
  return act(() => { canvas.dispatchEvent(e); });
}

describe('Map3D', () => {
  it('draws with the classic engine unless asked otherwise', () => {
    const { container, canvas } = renderMap();
    expect(canvas).toHaveAttribute('data-engine', 'classic');
    expect(container.querySelector('.map3d-gl')).toBeNull();
  });

  it('asked for WebGL where there is none: says so, and keeps the classic engine', async () => {
    const onEngineUnavailable = vi.fn();
    const { container, canvas } = renderMap({ engine: 'webgl', onEngineUnavailable });
    // the raster's canvas is laid out ready for the engine…
    expect(container.querySelector('canvas.map3d-gl')).not.toBeNull();
    // …and when none can be had, the map stays classic and the caller is told
    await waitFor(() => expect(onEngineUnavailable).toHaveBeenCalledTimes(1));
    expect(canvas).toHaveAttribute('data-engine', 'classic');
  });

  it('edit mode never asks for WebGL', () => {
    const { container } = renderMap({ engine: 'webgl', edit: true });
    expect(container.querySelector('.map3d-gl')).toBeNull();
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
