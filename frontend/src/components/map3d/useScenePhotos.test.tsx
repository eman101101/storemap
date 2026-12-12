/** The product photos the facings are painted with: asked for once the
 *  stocking names them and kept for the map's life; an arrival is handed to
 *  the scene through a tick, so a burst of them is one hand-over, not a
 *  thousand. jsdom never loads an image, so an image that has read its url
 *  when the test says so stands in; the clock is the test's, since the tick is
 *  timed; the scene is test/fakeScene's. */
import { StrictMode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Face } from '../../lib/render3d';
import type { GlScene } from '../../lib/threeScene';
import { FakeScene } from '../../test/fakeScene';
import { useScenePhotos } from './useScenePhotos';

const COLA = '/media/cola.jpg';
const PEPSI = '/media/pepsi.jpg';
const WATER = '/media/water.jpg';

/** An image that has read nothing until the test says it has. */
class UnloadedImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  src = '';
}
/** Every image asked for, oldest first. */
const asked: UnloadedImage[] = [];
/** What the next hand-overs will say they painted, in order; none, once these run out. */
const painted: boolean[] = [];

type Input = Parameters<typeof useScenePhotos>[0];

/** The hook over the photos of a stocking; `hand` is the layers' way in to the scene. */
function photos(props: Partial<Input> = {}, strict = false) {
  const scene = new FakeScene(document.createElement('canvas'));
  // The stand-in scene does not note what setPhotos is given, so this does —
  // as each hand-over is made, for the store's map of photos fills up in place.
  const handed: string[][] = [];
  const frameAsks: (() => void)[] = [];
  scene.setPhotos = (...args: unknown[]) => {
    handed.push([...(args[0] as Map<string, unknown>).keys()]);
    frameAsks.push(args[1] as () => void);
    return painted.shift() ?? false;
  };
  const requestDraw = vi.fn();
  const hand = vi.fn((give: (scene: FakeScene) => void) => give(scene));
  const base = { photoUrls: new Set<string>(), stockParts: new Map<string, Face[]>(), requestDraw, layer: hand };
  const { result, rerender, unmount } = renderHook((p: Partial<Input>) => useScenePhotos({ ...base, ...p } as Input), {
    initialProps: props,
    wrapper: strict ? StrictMode : undefined,
  });
  return { result, rerender, unmount, scene, requestDraw, handed, frameAsks, painted };
}

const of = (...urls: string[]) => new Set(urls);
/** A photo arrives. */
const arrive = (i: number) => act(() => { asked[i]!.onload!(); });
/** Time passes. */
const elapse = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });

beforeEach(() => {
  asked.length = 0;
  painted.length = 0;
  vi.stubGlobal('Image', class extends UnloadedImage {
    constructor() {
      super();
      asked.push(this);
    }
  });
  // the photo store's clock: the moment of an arrival, and the timer that gathers a burst
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useScenePhotos — asking for them', () => {
  it('asks for each photo the stocking names, once — however often it is handed the same ones', () => {
    const { rerender } = photos({ photoUrls: of(COLA, PEPSI) });
    expect(asked.map((img) => img.src)).toEqual([COLA, PEPSI]);
    rerender({ photoUrls: of(PEPSI, COLA) }); // the same ones, as a new set
    expect(asked).toHaveLength(2);
  });

  it('a pin set’s change asks only for the photos newly named', () => {
    const { rerender } = photos({ photoUrls: of(COLA, PEPSI) });
    rerender({ photoUrls: of(PEPSI, WATER) });
    expect(asked.map((img) => img.src)).toEqual([COLA, PEPSI, WATER]);
  });

  it('a photo that failed to load is asked for again when the map wants it once more', () => {
    const { rerender } = photos({ photoUrls: of(COLA) });
    act(() => { asked[0]!.onerror!(); });
    rerender({ photoUrls: of(COLA, PEPSI) });
    expect(asked.map((img) => img.src)).toEqual([COLA, COLA, PEPSI]);
  });
});

describe('useScenePhotos — handing them to the scene', () => {
  it('hands the scene what has arrived, and the map’s own way of asking for a frame', () => {
    const { handed, frameAsks, requestDraw } = photos({ photoUrls: of(COLA) });
    expect(handed).toEqual([[]]); // nothing has arrived yet
    arrive(0);
    expect(handed).toEqual([[], [COLA]]); // the first arrival is said at once
    expect(frameAsks.at(-1)).toBe(requestDraw); // …for the scene to call when a photo has finished decoding
  });

  it('a burst of arrivals is one hand-over: the first is said at once, the rest together once the interval has passed', async () => {
    const { handed } = photos({ photoUrls: of(COLA, PEPSI, WATER) });
    arrive(0);
    expect(handed).toEqual([[], [COLA]]);
    arrive(1);
    arrive(2);
    expect(handed).toHaveLength(2); // too soon after the last: nothing said yet
    await elapse(249);
    expect(handed).toHaveLength(2);
    await elapse(1);
    expect(handed).toEqual([[], [COLA], [COLA, PEPSI, WATER]]);
    // …and nothing more is said after the burst
    await elapse(10_000);
    expect(handed).toHaveLength(3);
  });

  it('the stocking names a photo that arrived earlier: it is handed over at once, not left for the next tick', () => {
    const { handed, rerender } = photos({ photoUrls: of(COLA) });
    arrive(0);
    expect(handed).toHaveLength(2);
    rerender({ photoUrls: of(COLA, PEPSI), stockParts: new Map([['e1', []]]) });
    expect(handed).toHaveLength(3); // …no facing shows bare that need not
    expect(handed.at(-1)).toEqual([COLA]);
  });

  it('the scene not there yet: an arrival is kept, and handed over as soon as there is one', () => {
    const { scene, handed, rerender } = photos({ photoUrls: of(COLA), layer: () => {} });
    arrive(0);
    expect(handed).toEqual([]); // nothing to hand to
    const give: Input['layer'] = (hand) => hand(scene as unknown as GlScene);
    rerender({ layer: give });
    expect(handed).toEqual([[COLA]]);
  });

  it('photos left to paint ask for another frame; none left, the map is still', async () => {
    const { handed, requestDraw, painted } = photos({ photoUrls: of(COLA, PEPSI) });
    painted.push(true);
    arrive(0);
    expect(requestDraw).toHaveBeenCalledTimes(1); // the frame painted a few: it wants the next
    arrive(1);
    await elapse(250);
    expect(handed).toHaveLength(3); // said when the interval had passed…
    expect(requestDraw).toHaveBeenCalledTimes(1); // …and painted none more: no frame asked for
  });

  it('mounted twice over, as development does, arrivals are still announced', () => {
    const { handed } = photos({ photoUrls: of(COLA) }, true);
    arrive(0);
    expect(handed.at(-1)).toEqual([COLA]);
  });

  it('once the map has stopped drawing nothing more is handed over — but a late arrival is kept', () => {
    const { handed, result, unmount } = photos({ photoUrls: of(COLA, PEPSI) });
    arrive(0);
    expect(handed).toEqual([[], [COLA]]); // said while the map was drawing
    unmount();
    arrive(1);
    expect(handed).toEqual([[], [COLA]]); // …and not after it stopped
    expect([...result.current.images.keys()]).toEqual([COLA, PEPSI]); // kept: the map may draw again
  });
});

