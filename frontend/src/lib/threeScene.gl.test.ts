/** The 3D scene's other half — GlScene, which needs a WebGL context: what it
 *  uploads again and what it leaves on the GPU, over a context that draws
 *  nothing and remembers everything (test/fakeGl.ts). Its pure half is in
 *  threeScene.test.ts. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GlScene } from './threeScene';
import { fakeGl } from '../test/fakeGl';
import { type Face } from './faces';
import { type Camera3D } from './camera3d';

const CAM: Camera3D = { yaw: 0.3, pitch: 0.9, dist: 40, tx: 10, ty: 5, tz: 0 };

/** A solid slab standing on the floor at (x, y): `w` by `d` metres, `h` tall. */
function slab(x: number, y: number, w = 2, d = 0.6, h = 1.5, fill = '#888888'): Face[] {
  const base = [
    { x, y, z: 0 }, { x: x + w, y, z: 0 }, { x: x + w, y: y + d, z: 0 }, { x, y: y + d, z: 0 },
  ];
  const top = base.map((p) => ({ ...p, z: h }));
  const walls = [0, 1, 2, 3].map((i) => ({ pts: [base[i]!, base[(i + 1) % 4]!, top[(i + 1) % 4]!, top[i]!], fill }));
  return [{ pts: top, fill }, ...walls];
}

/** A facing on a shelf's front, reading a photo. */
function facing(x: number, y: number, photo: string): Face {
  return { pts: [{ x, y, z: 0.5 }, { x: x + 0.2, y, z: 0.5 }, { x: x + 0.2, y, z: 0.8 }, { x, y, z: 0.8 }], fill: '#ffffff', photo };
}

const GROUND: Face[] = [{ pts: [{ x: 0, y: 0, z: 0 }, { x: 60, y: 0, z: 0 }, { x: 60, y: 40, z: 0 }, { x: 0, y: 40, z: 0 }], fill: '#eeeeee' }];
const ROUTE: Face[] = [{ pts: [{ x: 0, y: 0, z: 0.01 }, { x: 5, y: 0, z: 0.01 }, { x: 5, y: 5, z: 0.01 }], fill: '#ff0000', alpha: 0.9 }];

let gl: ReturnType<typeof fakeGl>;
let canvas: HTMLCanvasElement;

beforeEach(() => {
  gl = fakeGl();
  // every canvas here gets the stand-in: three.js's, the photo pages', the scratch page's
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => gl.context as never);
  canvas = document.createElement('canvas');
});
afterEach(() => vi.restoreAllMocks());

/** A frame, and what it asked of the GPU that was new since the last one. */
function frame(scene: GlScene, w = 800, h = 600) {
  const before = { draws: gl.draws(), uploads: gl.uploads() };
  scene.render(CAM, w, h, 1);
  return { draws: gl.draws() - before.draws, uploads: gl.uploads() - before.uploads };
}
const viewports = () => gl.calls.filter((c) => c.name === 'viewport').length;

describe('GlScene — what reaches the GPU, and when', () => {
  it('stands up on a WebGL context, draws nothing until a layer is given, and sizes itself once per size', () => {
    const scene = new GlScene(canvas);
    expect(frame(scene)).toEqual({ draws: 0, uploads: 0 });
    const sized = viewports();
    frame(scene); // the same size again: the canvas is not sized a second time
    expect(viewports()).toBe(sized);
    frame(scene, 390, 700);
    expect(viewports()).toBeGreaterThan(sized);
    // a canvas with no size to it is not drawn into at all
    const before = gl.calls.length;
    scene.render(CAM, 0, 0, 1);
    expect(gl.calls.length).toBe(before);
    scene.dispose();
  });

  it('the same layer, given again, changes nothing on the GPU', () => {
    const scene = new GlScene(canvas);
    scene.setGround(GROUND, 60, 40);
    const first = frame(scene);
    expect(first).toEqual({ draws: 1, uploads: 3 }); // one mesh: positions, colours, the index
    scene.setGround(GROUND, 60, 40);
    scene.setRoute(ROUTE);
    // the floor, and the ribbon — which three.js draws twice, its back and its
    // front, as it does every see-through thing seen from both sides
    expect(frame(scene).draws).toBe(3);
    scene.setRoute(ROUTE);
    expect(frame(scene)).toEqual({ draws: 3, uploads: 0 });
    scene.dispose();
  });

  it('a part that is the same array as it was stays on the GPU: moving one shelf costs that shelf', () => {
    const scene = new GlScene(canvas);
    scene.setGround(GROUND, 60, 40);
    frame(scene);
    const a = slab(2, 2);
    const b = slab(20, 2);
    scene.setFixtures(new Map([['a', a], ['b', b]]));
    const laid = frame(scene); // two shelves, each in a chunk of its own
    expect(laid.draws).toBe(3); // the floor and the two shelves
    const perShelf = laid.uploads! / 2;
    expect(perShelf).toBe(3);

    scene.setFixtures(new Map([['a', a], ['b', b]])); // nothing moved: the very same lists
    expect(frame(scene)).toEqual({ draws: 3, uploads: 0 });

    const moved = slab(3, 2);
    scene.setFixtures(new Map([['a', moved], ['b', b]]));
    expect(frame(scene)).toEqual({ draws: 3, uploads: perShelf }); // one shelf's buffers, and no more
    expect(frame(scene)).toEqual({ draws: 3, uploads: 0 });
    scene.dispose();
  });

  it('a chunk that is off-screen is not drawn — the GPU is asked only for what is in view', () => {
    const scene = new GlScene(canvas);
    scene.setGround(GROUND, 60, 40);
    frame(scene);
    const near = slab(10, 5); // right where the camera looks
    const far = slab(56, 38); // a corner of the floor, out of the picture
    scene.setFixtures(new Map([['near', near], ['far', far]]));
    const framed = frame(scene);
    expect(framed.draws).toBe(2); // the floor and the near shelf alone
    // …until the camera turns to it
    scene.render({ ...CAM, tx: 56, ty: 38 }, 800, 600, 1);
    expect(gl.draws()).toBeGreaterThan(framed.draws + 1);
    scene.dispose();
  });

  it('a floor of another size lays the layers out again, in its new chunks, from the parts they were last given', () => {
    const scene = new GlScene(canvas);
    scene.setGround(GROUND, 60, 40); // 15 m chunks: each shelf in one of its own
    frame(scene);
    scene.setFixtures(new Map([['a', slab(2, 2)], ['b', slab(20, 2)]]));
    expect(frame(scene).draws).toBe(3);

    // a floor four times as long is cut into 63 m chunks: both shelves lie in one
    scene.setGround(GROUND, 250, 40);
    const refit = frame(scene);
    // before the fix nothing laid the shelves out again: the floor drew alone
    expect(refit.draws).toBe(2);
    expect(refit.uploads).toBeGreaterThan(0);
    // and a floor only a little longer cuts them as before: the same two meshes as at first
    scene.setGround(GROUND, 61, 40);
    expect(frame(scene).draws).toBe(3);
    scene.dispose();
  });

  it('the stocking is kept as the fixtures are, and laid out again when a photo is new to the map', () => {
    const scene = new GlScene(canvas);
    scene.setGround(GROUND, 60, 40);
    frame(scene);
    const ONE = '/media/one.jpg';
    const TWO = '/media/two.jpg';
    const stock = new Map([['a', [...slab(2, 2), facing(2.2, 2, ONE)]]]);
    const photos = new Set([ONE]);
    scene.setStock(stock, photos);
    const stocked = frame(scene); // the shelf's solid faces, and its photo page
    expect(stocked.draws).toBe(3); // with the floor
    expect(stocked.uploads).toBeGreaterThan(0);

    scene.setStock(stock, photos);
    expect(frame(scene)).toEqual({ draws: 3, uploads: 0 });

    // a second photo: a square is claimed for it, and every facing's corners are written anew
    scene.setStock(new Map([['a', [...slab(2, 2), facing(2.2, 2, ONE), facing(2.6, 2, TWO)]]]), new Set([ONE, TWO]));
    const again = frame(scene);
    expect(again.draws).toBe(3);
    expect(again.uploads).toBeGreaterThan(0);
    // a photo that has not arrived draws nothing; nothing is left for a next frame
    expect(scene.setPhotos(new Map(), () => {})).toBe(false);
    scene.dispose();
  });

  it('the context being lost is reported — unless the scene itself let it go', () => {
    const lost = vi.fn();
    const scene = new GlScene(canvas, lost);
    scene.render(CAM, 800, 600, 1);
    const lose = () => canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    lose();
    expect(lost).toHaveBeenCalledTimes(1); // the device can give the context back: the loss is acknowledged
    scene.dispose();
    expect(gl.calls.some((c) => c.name === 'loseContext')).toBe(true); // browsers allow a handful of live contexts
    lose();
    expect(lost).toHaveBeenCalledTimes(1);
  });
});
