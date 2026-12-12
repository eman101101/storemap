/**
 * A stand-in for the 3D map's WebGL scene (lib/threeScene.ts), for tests that
 * run where there is no canvas. A scene notes what it is handed, layer by
 * layer, so a test can see what the map sent — and that it sent it only once.
 * `available` says whether the device has WebGL at all. Stub the module in
 * for one file:
 *
 *     vi.mock('../lib/threeScene', async () => (await import('../test/fakeScene')).fakeSceneModule());
 */
import type { Face } from '../lib/faces';

/** Whether the device this stand-in is standing in for can draw at all. */
export const device = { available: true };

export class FakeScene {
  /** Every scene ever made, oldest first. */
  static all: FakeScene[] = [];

  /** What the map handed it, in order: a layer's name and what came with it. */
  readonly calls: [name: string, args: unknown[]][] = [];
  disposed = false;

  constructor(
    _canvas: HTMLCanvasElement,
    /** The map's way in when the device takes its context back. */
    readonly onContextLost?: () => void
  ) {
    FakeScene.all.push(this);
  }

  /** What came with each call of one layer, in order. */
  of(name: string): unknown[][] {
    return this.calls.filter(([n]) => n === name).map(([, args]) => args);
  }

  setGround(faces: Face[], widthM: number, heightM: number) {
    this.calls.push(['setGround', [faces, widthM, heightM]]);
  }

  setFixtures(parts: Map<string, Face[]>) {
    this.calls.push(['setFixtures', [parts]]);
  }

  setStock(parts: Map<string, Face[]>, photos: Set<string>) {
    this.calls.push(['setStock', [parts, photos]]);
  }

  setRoute(faces: Face[]) {
    this.calls.push(['setRoute', [faces]]);
  }

  /** No photo is ever drawn here: nothing is left for a next frame. */
  setPhotos(): boolean {
    return false;
  }

  render() {}

  dispose() {
    this.disposed = true;
  }
}

/** The module as the map imports it: `webglAvailable` and the `GlScene` class. */
export const fakeSceneModule = () => ({ webglAvailable: () => device.available, GlScene: FakeScene });
