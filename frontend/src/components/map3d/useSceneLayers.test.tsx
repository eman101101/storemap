/** What the raster is drawn from: the stocking, the floor, the fixtures and
 *  the route are worked out as faces when the data behind them changes, and
 *  handed to the scene when they change — only the one that changed. Also
 *  where every tappable item stands. The scene is test/fakeScene's. */
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DARK_THEME, MODERN_THEME, type Face, type Pin3D } from '../../lib/render3d';
import { shelfBoardZs } from '../../lib/shelfLayout';
import type { Pin } from '../../lib/stocking';
import type { Floor, MapElement } from '../../types';
import { FakeScene } from '../../test/fakeScene';
import { useSceneLayers } from './useSceneLayers';

const floor: Floor = { id: 'f1', store_id: 's1', name: 'Ground', level: 0, width_m: 40, height_m: 30, background_url: '' };
/** A 20 m shelf whose top edge is `y` metres down the floor, its left end at `x`. */
const shelf = (id: string, x: number, y: number): MapElement => ({
  id, floor_id: 'f1', type: 'shelf', shape: 'rect', geom: { x, y, w: 20, h: 1, rot: 0 }, label: id, color: '', meta: '', z_index: 0,
});
const A = shelf('a', 5, 6);
const B = shelf('b', 5, 10);
/** A product standing on the shelf it is inside of. */
const pin = (id: string, productId: string, y: number, photo?: string): Pin => ({
  location: { id, product_id: productId, x: 15, y },
  product: { name: productId, category_color: '#c0392b', image_url: photo },
});
const flagged = (id: string, productId: string, meta: string): Pin => ({
  location: { id, product_id: productId, x: 15, y: 6.5, meta },
  product: { name: productId, category_color: '#c0392b' },
});
const onA = pin('loc-a', 'cola', 6.5, '/media/cola.jpg');
const onB = pin('loc-b', 'pepsi', 10.5, '/media/pepsi.jpg');

type Input = Parameters<typeof useSceneLayers>[0];

/** The hook over two shelves with a product on each; the same arrays from render to render, as a parent's state would be. */
function layers(props: Partial<Input> = {}) {
  const scene = new FakeScene(document.createElement('canvas'));
  const requestDraw = vi.fn();
  const base = {
    floor, elements: [A, B], stockPins: [onA, onB], pins: [onA, onB],
    showItems: true, stockFaces: true, fullStocking: false, route: null, theme: MODERN_THEME,
    hoverPinLocId: null, sceneRef: { current: scene }, ready: true, requestDraw,
  };
  const { result, rerender } = renderHook((p: Partial<Input>) => useSceneLayers({ ...base, ...p } as Input), { initialProps: props });
  return { scene, requestDraw, result, rerender };
}

/** A layer's parts as [key, faces] pairs, in order — from what came with one call of it. */
const parts = (args: unknown, at = 0) =>
  [...((args as unknown[])[at] as Map<string, Face[]>)].map(([key, faces]) => [key, faces] as const);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useSceneLayers — what is handed to the scene', () => {
  it('the floor, the fixtures, the stocking and the route — each once, and a frame asked for each', () => {
    const route = [{ x: 1, y: 1 }, { x: 9, y: 9 }];
    const { scene, requestDraw } = layers({ route });
    expect(scene.of('setGround')).toEqual([[expect.any(Array), 40, 30]]);
    expect(parts(scene.of('setFixtures')[0]).map(([key, faces]) => [key, faces.length > 1])).toEqual([['a', true], ['b', true]]);
    expect(parts(scene.of('setStock')[0]).map(([key]) => key)).toEqual(['a', 'b']);
    expect([...(scene.of('setStock')[0]![1] as Set<string>)].sort()).toEqual(['/media/cola.jpg', '/media/pepsi.jpg']);
    expect((scene.of('setRoute')[0]![0] as Face[]).length).toBe(1);
    expect(requestDraw).toHaveBeenCalledTimes(4);
  });

  it('only the layer whose data changed is handed over again', () => {
    const route = [{ x: 1, y: 1 }, { x: 9, y: 9 }];
    const route2 = [{ x: 2, y: 2 }, { x: 12, y: 12 }];
    const { scene, rerender } = layers({ route });
    rerender({ route: route2 });
    expect(scene.of('setRoute')).toHaveLength(2);
    expect(scene.of('setGround')).toHaveLength(1);
    expect(scene.of('setFixtures')).toHaveLength(1);
    expect(scene.of('setStock')).toHaveLength(1);
    // the floor grows: the floor alone — the fixtures and the stocking keep theirs
    const bigger = { ...floor, width_m: 60 };
    rerender({ route: route2, floor: bigger });
    expect(scene.of('setGround')).toHaveLength(2);
    expect(scene.of('setFixtures')).toHaveLength(1);
    expect(scene.of('setStock')).toHaveLength(1);
    // one shelf moves: the fixtures alone
    rerender({ route: route2, floor: bigger, elements: [A, shelf('b', 6, 10)] });
    expect(scene.of('setFixtures')).toHaveLength(2);
    expect(scene.of('setGround')).toHaveLength(2);
    expect(scene.of('setStock')).toHaveLength(2); // …its stocking stands on it, so that follows
  });

  it("a shelf's faces are kept while its facings are the same as last time: a hover that lifts one facing costs the one shelf it stands on", () => {
    const { scene, rerender } = layers();
    const before = new Map(parts(scene.of('setStock')[0]));
    rerender({ hoverPinLocId: 'loc-b' });
    expect(scene.of('setStock')).toHaveLength(2);
    const after = new Map(parts(scene.of('setStock')[1]));
    expect(after.get('a')).toBe(before.get('a')); // the same faces: still on the GPU where they were
    expect(after.get('b')).not.toBe(before.get('b')); // …and the shelf the pointer is on, built again
  });

  it("a fixture's faces are built once per change to that fixture: moving one shelf costs that one", () => {
    const { scene, rerender } = layers();
    const before = new Map(parts(scene.of('setFixtures')[0]));
    rerender({ elements: [A, shelf('b', 6, 10)] });
    const after = new Map(parts(scene.of('setFixtures')[1]));
    expect(after.get('a')).toBe(before.get('a'));
    expect(after.get('b')).not.toBe(before.get('b'));
    // a new look rebuilds them all
    rerender({ elements: [A, shelf('b', 6, 10)], theme: DARK_THEME });
    const dark = new Map(parts(scene.of('setFixtures')[2]));
    expect(dark.get('a')).not.toBe(after.get('a'));
  });

  it('the route is drawn only once it has somewhere to go', () => {
    const { scene, rerender } = layers({ route: [{ x: 1, y: 1 }] });
    expect((scene.of('setRoute')[0]![0] as Face[]).length).toBe(0);
    rerender({ route: [{ x: 1, y: 1 }, { x: 9, y: 9 }] });
    expect((scene.of('setRoute')[1]![0] as Face[]).length).toBe(1);
  });

  it('stockFaces off: nothing is stocked, and no photo is named', () => {
    const { scene, result } = layers({ stockFaces: false });
    expect((scene.of('setStock')[0]![0] as Map<string, Face[]>).size).toBe(0);
    expect(result.current.photoUrls.size).toBe(0);
  });

  it('names every photo the stocking shows', () => {
    const { result } = layers();
    expect(result.current.photoUrls).toEqual(new Set(['/media/cola.jpg', '/media/pepsi.jpg']));
  });

  it('the scene not there yet: nothing is handed over until it is, then everything is', () => {
    const { scene, rerender } = layers({ ready: false });
    expect(scene.calls).toHaveLength(0);
    rerender({ ready: true });
    expect(scene.of('setGround')).toHaveLength(1);
    expect(scene.of('setFixtures')).toHaveLength(1);
    expect(scene.of('setStock')).toHaveLength(1);
  });
});

describe('useSceneLayers — where every tappable item stands', () => {
  const targetsOf = (id: string, all: Pin3D[]) => all.filter((t) => t.locId === id);

  it('every stocked product is tappable: one hit target a facing level, the searched item’s name floating at the top of its stack', () => {
    const { result } = layers({ focusPinId: 'loc-a' });
    const cola = targetsOf('loc-a', result.current.pins3d);
    expect(shelfBoardZs(A).length).toBeGreaterThan(1);
    expect(cola).toHaveLength(shelfBoardZs(A).length);
    expect(cola.at(-1)!.label).toBe('cola');
    expect(cola.slice(0, -1).every((t) => t.label === undefined)).toBe(true);
    expect(cola.every((t) => t.focused)).toBe(true);
    // …the stack climbed from the bottom board up
    const heights = cola.map((t) => t.az!);
    expect(heights).toEqual([...heights].sort((x, y) => x - y));
    // what was not searched is tappable too, but floats no name
    expect(targetsOf('loc-b', result.current.pins3d).every((t) => t.label === undefined && !t.focused)).toBe(true);
  });

  it('items hidden: only the focused pins and the groups’ one pin keep a hit target — a planogram-only facing never has one', () => {
    const stock = [onA, onB, flagged('g', 'group', '{"groupPin":true}'), flagged('f', 'facing', '{"groupOnly":true}')];
    const { result, rerender } = layers({ stockPins: stock, pins: stock, focusPinId: 'loc-a' });
    const tappable = () => [...new Set(result.current.pins3d.map((t) => t.locId))].sort();
    expect(tappable()).toEqual(['g', 'loc-a', 'loc-b']); // the facing stocks its shelf, but is not tapped
    rerender({ stockPins: stock, pins: stock, focusPinId: 'loc-a', showItems: false });
    expect(tappable()).toEqual(['g', 'loc-a']);
  });

  it('a focused group pin floats its group’s title — the shelf’s name — not one item’s', () => {
    const stock = [flagged('g', 'group', '{"groupPin":true}')];
    const { result } = layers({ stockPins: stock, pins: stock, focusPinId: 'g' });
    const top = result.current.pins3d.find((t) => t.locId === 'g' && t.label !== undefined)!;
    expect(top.label).toBe('a');
  });

  it('a big-box floor: the stocking is cut back to the searched item’s neighbourhood, and a pin has one hit target', () => {
    const many = Array.from({ length: 600 }, (_, i) => pin(`l${i}`, `item-${i}`, 6.5));
    const { result, scene, rerender } = layers({ stockPins: many, pins: many });
    expect(result.current.pins3d).toHaveLength(600); // one target a pin, not a stack each
    expect(result.current.stockParts.size).toBe(0); // nothing stocked until something is searched
    // …and the hover lifts nothing there, so the stocking is not worked out again for it
    rerender({ stockPins: many, pins: many, hoverPinLocId: 'l1' });
    expect(scene.of('setStock')).toHaveLength(1);
  });
});
