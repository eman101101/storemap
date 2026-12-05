/** The BSP as a resumable build and a per-layer cache — checked against the
 *  recursive builder it replaced, kept at the foot of this file as the oracle.
 *  Every new path must hand back the very same tree, and traverse to the very
 *  same back-to-front order, as that one. */
import { describe, it, expect } from 'vitest';
import { type V3 } from './camera3d';
import { type Face, stockFaces } from './faces';
import { buildSceneFaces } from './sceneBuild';
import { makeElement, type Floor, type MapElement } from '../types';
import {
  buildFaceBSP, buildFaceBSPSteps, buildSceneBSP, buildSceneBSPSteps, traverseFaceBSP,
  sceneLayers, buildLayeredBSP, buildLayeredBSPSteps, unbuiltFaces, PAUSE_EVERY_FACES,
  type FaceBSP, type LayeredBSP,
} from './bsp';
import { sliceGenerator } from './idleWork';

// ---------------------------------------------------------------- the scenes

const quad = (pts: V3[], extra: Partial<Face> = {}): Face => ({ pts, fill: '#888', ...extra });
const box = (x0: number, y0: number, x1: number, y1: number, h: number, layer = 2): Face[] => [
  quad([{ x: x0, y: y0, z: h }, { x: x1, y: y0, z: h }, { x: x1, y: y1, z: h }, { x: x0, y: y1, z: h }], { layer }),
  quad([{ x: x0, y: y0, z: h }, { x: x1, y: y0, z: h }, { x: x1, y: y0, z: 0 }, { x: x0, y: y0, z: 0 }], { layer }),
  quad([{ x: x1, y: y0, z: h }, { x: x1, y: y1, z: h }, { x: x1, y: y1, z: 0 }, { x: x1, y: y0, z: 0 }], { layer }),
  quad([{ x: x1, y: y1, z: h }, { x: x0, y: y1, z: h }, { x: x0, y: y1, z: 0 }, { x: x1, y: y1, z: 0 }], { layer }),
  quad([{ x: x0, y: y1, z: h }, { x: x0, y: y0, z: h }, { x: x0, y: y0, z: 0 }, { x: x0, y: y1, z: 0 }], { layer }),
];
/** A planar patch centred on `c`, stretched along two axes (a rotated side, a tilted cap). */
const patch = (c: V3, u: V3, v: V3, su: number, sv: number, extra: Partial<Face> = {}): Face =>
  quad([
    { x: c.x - u.x * su - v.x * sv, y: c.y - u.y * su - v.y * sv, z: c.z - u.z * su - v.z * sv },
    { x: c.x + u.x * su - v.x * sv, y: c.y + u.y * su - v.y * sv, z: c.z + u.z * su - v.z * sv },
    { x: c.x + u.x * su + v.x * sv, y: c.y + u.y * su + v.y * sv, z: c.z + u.z * su + v.z * sv },
    { x: c.x - u.x * su + v.x * sv, y: c.y - u.y * su + v.y * sv, z: c.z - u.z * su + v.z * sv },
  ], extra);

function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A floor's-worth of everything a scene holds: grid lines, fixture faces,
 *  stocking squares on a few parallel planes, tilted faces that straddle most
 *  planes, and the odd triangle — over several draw layers. */
function randomScene(seed: number, n: number): Face[] {
  const r = mulberry32(seed);
  const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const faces: Face[] = [];
  for (let i = 0; i < n; i++) {
    const layer = pick([0, 0.25, 0.5, 1, 2, undefined]);
    const kind = r();
    if (kind < 0.1) {
      // a grid line, or an aisle marking along one
      const a = Math.round(r() * 40);
      const horizontal = r() < 0.5;
      faces.push(quad(
        horizontal ? [{ x: 0, y: a, z: 0 }, { x: 40, y: a, z: 0 }] : [{ x: a, y: 0, z: 0 }, { x: a, y: 30, z: 0 }],
        { stroke: '#ccc', line: true, layer: 0.25 }
      ));
    } else if (kind < 0.3) {
      // the side of a fixture standing square to the floor: on a plane y = c
      // (running along x) or x = c (running along y), any length
      const c = Math.round(r() * 30);
      const from = r() * 30;
      const to = from + 1 + r() * 9;
      const h = 0.9 + r() * 1.6;
      faces.push(quad(
        r() < 0.5
          ? [{ x: from, y: c, z: h }, { x: to, y: c, z: h }, { x: to, y: c, z: 0 }, { x: from, y: c, z: 0 }]
          : [{ x: c, y: from, z: h }, { x: c, y: to, z: h }, { x: c, y: to, z: 0 }, { x: c, y: from, z: 0 }],
        { layer }
      ));
    } else if (kind < 0.55) {
      // stocking: a small square, parallel to y = 11, on one of a few boards
      const y = 11.045 + Math.round(r() * 3) * 4;
      faces.push(patch({ x: r() * 40, y, z: 0.14 + Math.round(r() * 4) * 0.34 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 0.1, 0.12, { layer }));
    } else if (kind < 0.8) {
      // a side turned off the axes: it crosses most planes in the scene
      const t = r() * Math.PI;
      faces.push(patch({ x: r() * 40, y: r() * 30, z: 0.75 }, { x: Math.cos(t), y: Math.sin(t), z: 0 }, { x: 0, y: 0, z: 1 }, 3 + r() * 9, 1.5, { layer }));
    } else if (kind < 0.92) {
      // a cap seen on a slant
      const t = r() * Math.PI;
      faces.push(patch({ x: r() * 40, y: r() * 30, z: 0.5 + r() * 2 }, { x: Math.cos(t), y: Math.sin(t), z: 0 }, { x: -Math.sin(t), y: Math.cos(t), z: 0 }, 2 + r() * 6, 0.6 + r(), { layer }));
    } else {
      // an end cap: a triangle
      const x = r() * 40;
      const y = r() * 30;
      faces.push(quad([{ x, y, z: 1.5 }, { x, y: y + 1, z: 1.5 }, { x, y: y + 0.5, z: 0 }], { layer }));
    }
  }
  return faces;
}

const floor: Floor = { id: 'f1', store_id: 's1', name: 'Main', level: 0, width_m: 40, height_m: 30, background_url: '' };
let seq = 0;
const el = (type: MapElement['type'], shape: MapElement['shape'], geom: unknown, meta = ''): MapElement =>
  makeElement({ id: `e${++seq}`, floor_id: 'f1', type, label: '', color: '', meta, z_index: 1 }, shape, geom);
const angled = (x: number, y: number, rot: number) => el('shelf', 'rect', { x, y, w: 5, h: 1.3, rot });
const fixtures: MapElement[] = [
  el('shelf', 'rect', { x: 5, y: 10, w: 16, h: 1, rot: 0 }),
  angled(1, 1, 45), angled(9, 1.5, 315), angled(2, 20, 30), angled(10, 21, 60), angled(6, 14, 120), angled(13, 5, 200),
  el('shelf', 'rect', { x: 1, y: 4, w: 14, h: 1.3, rot: 0 }, '{"levels":6,"height":2.2}'),
  el('wall', 'polyline', [[0, 0], [40, 0], [40, 30], [30, 30]]),
  el('wall', 'polyline', [[12, 8], [12, 24]]),
  el('zone', 'rect', { x: 30, y: 20, w: 8, h: 8, rot: 0 }),
  el('aisle', 'polyline', [[5, 12], [21, 12]]),
  el('entrance', 'point', { x: 20, y: 29 }),
];
/** A floor as the classic engine is given it: slab, grid, decals, fixtures. */
const store: Face[] = buildSceneFaces(floor, fixtures);
/** What one long shelf face carries — every facing on the same plane. */
const stocked = (hovered = -1): Face[] =>
  stockFaces(Array.from({ length: 30 }, (_, i) => ({ x: 5.5 + i * 0.5, y: 11, nx: 0, ny: 1, color: '#2f6f3e', hovered: i === hovered })));

interface Scene { name: string; faces: Face[] }
const scenes: Scene[] = [
  { name: 'nothing', faces: [] },
  { name: 'one face', faces: [box(2, 2, 4, 5, 1.5)[0]!] },
  { name: 'one line', faces: [quad([{ x: 1, y: 0, z: 0 }, { x: 1, y: 30, z: 0 }], { line: true, layer: 0.25 })] },
  { name: 'a wall with a shelf top behind it', faces: [
    quad([{ x: 5, y: 0, z: 0 }, { x: 5, y: 4, z: 0 }, { x: 5, y: 4, z: 3 }, { x: 5, y: 0, z: 3 }]),
    quad([{ x: 6, y: 0, z: 1.5 }, { x: 7, y: 0, z: 1.5 }, { x: 7, y: 2, z: 1.5 }, { x: 6, y: 2, z: 1.5 }]),
  ] },
  { name: 'two caps on one plane', faces: [box(0, 0, 10, 10, 2)[0]!, box(20, 20, 30, 30, 2)[0]!] },
  { name: 'a floor of fixtures, angled and square', faces: store },
  { name: 'a stocked shelf', faces: [...store, ...stocked()] },
  { name: 'grid lines crossing every which way', faces: [
    ...Array.from({ length: 40 }, (_, i) => quad([{ x: i, y: 0, z: 0 }, { x: i, y: 30, z: 0 }], { line: true, layer: 0.25 })),
    ...Array.from({ length: 30 }, (_, i) => quad([{ x: 0, y: i, z: 0 }, { x: 40, y: i, z: 0 }], { line: true, layer: 0.25 })),
  ] },
  // 80 lines each way: one line splits the other 79, which split the pieces
  // again… deeper than MAX_BSP_DEPTH, so the far ends are depth-capped leaves
  { name: 'lines too deep to keep subdividing', faces: [
    ...Array.from({ length: 80 }, (_, i) => quad([{ x: i + 1, y: 0, z: 0 }, { x: i + 1, y: 80, z: 0 }], { line: true, layer: 0.25 })),
    ...Array.from({ length: 80 }, (_, i) => quad([{ x: 0, y: i + 1, z: 0 }, { x: 80, y: i + 1, z: 0 }], { line: true, layer: 0.25 })),
  ] },
  { name: 'a thousand squares on one plane', faces: Array.from({ length: 1000 }, (_, i) =>
    patch({ x: (i % 40) + 0.5, y: 11.045, z: 0.14 + Math.floor(i / 40) * 0.34 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 0.1, 0.12)) },
  ...[7, 42, 1337].map((seed): Scene => ({ name: `random scene ${seed}`, faces: randomScene(seed, 240) })),
  // large enough that the builder pauses inside its passes (it splits into
  // some 8,000 nodes — anything much bigger makes a nine-camera check crawl)
  { name: 'a big random scene', faces: randomScene(99, 800) },
  { name: 'faces without area', faces: [
    quad([{ x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1 }, { x: 2, y: 2, z: 2 }]),
    quad([{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }]),
    quad([{ x: 1, y: 1, z: 0 }, { x: 3, y: 1, z: 0 }, { x: 3, y: 3, z: 0 }, { x: 1, y: 3, z: 0 }]),
  ] },
];

/** Round the scene: the four corners from above, up close from two sides,
 *  straight down, from under the floor — and with the eye ON a splitter's plane. */
const eyes: V3[] = [
  { x: -50, y: -50, z: 60 }, { x: 90, y: -50, z: 60 }, { x: -50, y: 80, z: 60 }, { x: 90, y: 80, z: 60 },
  { x: 12, y: 14, z: 1 }, { x: 30, y: 25, z: 9 }, { x: 20, y: 15, z: 200 }, { x: 20, y: 15, z: -5 },
  { x: 5, y: 3, z: 2 }, // on the plane x = 5 of the wall in 'a wall with a shelf top behind it'
];

// ------------------------------------------------------------- the assertions

const sig = (f: Face) => JSON.stringify(f);
const order = (tree: FaceBSP | null, eye: V3): string[] => {
  const out: Face[] = [];
  traverseFaceBSP(tree, eye, out);
  return out.map(sig);
};
const sceneOrder = (layers: LayeredBSP[], eye: V3): string[] => layers.flatMap(({ node }) => order(node, eye));

/** Run a steps generator to its end, `budget` ms a slice — Infinity drains it. */
const sliced = <T>(steps: Generator<void, T>, budget = Infinity): T => {
  for (;;) {
    const r = sliceGenerator(steps, budget);
    if (r.done) return r.value;
  }
};
/** Drain a steps generator by hand: how many `next()` calls it took, and its result. */
const yields = <T>(gen: Generator<void, T>): { steps: number; value: T } => {
  let n = 1;
  for (;;) {
    const r = gen.next();
    if (r.done) return { steps: n, value: r.value };
    n++;
  }
};

describe('face BSP — the generator is the recursive build', () => {
  it('drained without pausing, it is the old build tree for tree', () => {
    for (const { name, faces } of scenes) {
      const expected = oracleFaceBSP(faces);
      expect(buildFaceBSP(faces), name).toEqual(expected);
      expect(sliced(buildFaceBSPSteps(faces)), name).toEqual(expected);
    }
  });

  it('every face comes out exactly once, in the old back-to-front order, wherever the eye is', () => {
    for (const { name, faces } of scenes) {
      const expected = oracleFaceBSP(faces);
      const built = buildFaceBSP(faces);
      const drained = sliced(buildFaceBSPSteps(faces));
      for (const eye of eyes) {
        const want = order(expected, eye);
        expect(order(built, eye), `${name} from ${JSON.stringify(eye)}`).toEqual(want);
        expect(order(drained, eye), `${name} from ${JSON.stringify(eye)}`).toEqual(want);
      }
    }
  });

  it('sliced at any budget — none at all included — it still finishes with the same tree', () => {
    const { faces } = scenes.find((s) => s.name === 'a big random scene')!;
    const expected = oracleFaceBSP(faces);
    for (const budget of [0, 0.001, 0.01, 0.05, 0.2, 1, 5, Infinity]) {
      expect(sliced(buildFaceBSPSteps(faces), budget), `budget ${budget} ms`).toEqual(expected);
    }
    // a budget of nothing still moves: one step a slice, and the slice past
    // the last pause is the one that returns the tree
    const steps = buildFaceBSPSteps(faces);
    let slices = 0;
    for (;;) {
      const r = sliceGenerator(steps, 0);
      slices++;
      if (r.done) {
        expect(r.value).toEqual(expected);
        break;
      }
      expect(r.value).toBeUndefined();
    }
    expect(slices).toBeGreaterThan(1);
  });

  it('a node with thousands of faces pauses inside its passes, not only between nodes', () => {
    // one plane holds every square, so the tree is a single node — its two
    // passes are the whole build, and they are where the pauses must fall
    const faces = Array.from({ length: PAUSE_EVERY_FACES * 2 + 500 }, (_, i) =>
      patch({ x: (i % 70) + 0.5, y: 11.045, z: 0.14 + Math.floor(i / 70) * 0.34 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 0.1, 0.12));
    const { steps, value } = yields(buildFaceBSPSteps(faces));
    expect(value!.below).toBeNull();
    expect(value!.above).toBeNull();
    expect(value!.faces).toHaveLength(faces.length);
    // the splitter search and the partition each pause every PAUSE_EVERY_FACES faces
    expect(steps - 1).toBeGreaterThanOrEqual(2 * Math.floor(faces.length / PAUSE_EVERY_FACES));
  });

  it('a scene too deep to subdivide ends in depth-capped leaves — and the generator builds the same ones', () => {
    const { faces } = scenes.find((s) => s.name === 'lines too deep to keep subdividing')!;
    // a depth-capped leaf holds several faces on the placeholder plane the
    // builder gives a leaf (the x axis through 0 — no line here lies on it)
    const cappedLeaves = (node: FaceBSP | null): FaceBSP[] =>
      node ? [
        ...(node.below === null && node.above === null && node.d === 0 && node.faces.length > 1 ? [node] : []),
        ...cappedLeaves(node.below),
        ...cappedLeaves(node.above),
      ] : [];
    const expected = oracleFaceBSP(faces);
    expect(cappedLeaves(expected).length).toBeGreaterThan(0); // the scene really reaches the cap…
    expect(sliced(buildFaceBSPSteps(faces), 0)).toEqual(expected); // …and the generator builds the same capped leaves
  });
});

describe('scene BSP — one tree per layer, built the same as before', () => {
  const whole: Scene[] = [
    { name: 'a stocked floor', faces: [...store, ...stocked()] },
    { name: 'a floor with the cursor on one facing', faces: [...store, ...stocked(17)] },
    { name: 'every layer at once', faces: [...store, ...stocked(), ...randomScene(5, 300), ...box(30, 2, 36, 6, 2, 3)] },
    { name: 'nothing', faces: [] },
  ];

  it('the layers come out apart, in draw order, each the tree the old build made', () => {
    for (const { name, faces } of whole) {
      const expected = oracleSceneBSP(faces);
      expect(buildSceneBSP(faces), name).toEqual(expected);
      expect(sliced(buildSceneBSPSteps(faces)), name).toEqual(expected);
      expect(sliced(buildSceneBSPSteps(faces), 0), name).toEqual(expected);
    }
  });

  it('the whole scene traverses to the old order, layer by layer', () => {
    for (const { name, faces } of whole) {
      const expected = oracleSceneBSP(faces);
      const built = buildSceneBSP(faces);
      const slicedUp = sliced(buildSceneBSPSteps(faces), 0.05);
      for (const eye of eyes) {
        const want = sceneOrder(expected, eye);
        expect(sceneOrder(built, eye), `${name} from ${JSON.stringify(eye)}`).toEqual(want);
        expect(sceneOrder(slicedUp, eye), `${name} from ${JSON.stringify(eye)}`).toEqual(want);
      }
    }
  });
});

describe('scene BSP — built per layer, and only the layer that changed', () => {
  /** The stocking faces carry no layer of their own: they draw with the fixtures' solids. */
  const STOCK_LAYER = 2;
  /** The floor as a list of its own — nothing an earlier test built is reused. */
  const freshFloor = (): Face[] => store.slice();

  it('the layers of a scene are its faces split by draw order, the stocking after the fixtures', () => {
    const scene = freshFloor();
    const stock = stocked(3);
    // what the old flat build grouped for itself, layer by layer, in order
    const groups = new Map<number, Face[]>();
    for (const f of [...scene, ...stock]) {
      const layer = f.layer ?? 2;
      if (!groups.has(layer)) groups.set(layer, []);
      groups.get(layer)!.push(f);
    }
    const expected = [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([layer, fs]) => [layer, fs.map(sig)]);
    const layers = sceneLayers(scene, stock);
    expect(layers.map(({ layer, faces }) => [layer, faces.map(sig)])).toEqual(expected);
    // the same two lists give the very same layer lists back — the identity the cache keys on
    expect(sceneLayers(scene, stock)).toBe(layers);
    // and a layer the stocking never touches is the fixtures' own list, not a copy of it
    expect(layers[0]!.faces).toBe(sceneLayers(scene)[0]!.faces);
  });

  it('built per layer — all at once, or a slice at a time — the scene is what the old flat build made', () => {
    const expected = oracleSceneBSP([...store, ...stocked(4)]);
    for (const build of [
      () => buildLayeredBSP(sceneLayers(freshFloor(), stocked(4))),
      () => sliced(buildLayeredBSPSteps(sceneLayers(freshFloor(), stocked(4)))),
      () => sliced(buildLayeredBSPSteps(sceneLayers(freshFloor(), stocked(4))), 0),
    ]) {
      const layers = build();
      expect(layers).toEqual(expected);
      for (const eye of eyes) expect(sceneOrder(layers, eye)).toEqual(sceneOrder(expected, eye));
    }
  });

  it('a layer whose faces did not change keeps its tree object; one whose faces did gets a new one', () => {
    const scene = freshFloor();
    const stock = stocked();
    const first = buildLayeredBSP(sceneLayers(scene, stock));
    expect(unbuiltFaces(sceneLayers(scene, stock))).toBe(0);

    // the map re-renders for something else and hands the same lists back: every tree is the same object
    const again = buildLayeredBSP(sceneLayers(scene, stock));
    expect(again).toBe(first);

    // a hover lifts one facing: the stocking changes, nothing else…
    const stockTree = (layers: LayeredBSP[]) => layers.find(({ layer }) => layer === STOCK_LAYER)!.node;
    const next = buildLayeredBSP(sceneLayers(scene, stocked(9)));
    expect(next).not.toBe(first);
    // …so every other layer keeps the very tree it had…
    next.forEach((layer, i) => {
      if (layer.layer !== STOCK_LAYER) expect(layer.node, `layer ${layer.layer}`).toBe(first[i]!.node);
    });
    // …the stocking's own layer is built anew — to the tree a flat build gives
    expect(stockTree(next)).not.toBe(stockTree(first));
    const expected = oracleSceneBSP([...scene, ...stocked(9)]);
    expect(next).toEqual(expected);
    for (const eye of eyes) expect(sceneOrder(next, eye)).toEqual(sceneOrder(expected, eye));
  });

  it('a list that was built once is never built again — whichever scene it turns up in', () => {
    const scene = freshFloor();
    const stock = stocked();
    const first = buildLayeredBSP(sceneLayers(scene, stock));
    // the same floor with no stocking at all: every layer but the solids is the same list, and the same tree
    buildLayeredBSP(sceneLayers(scene)).forEach((layer, i) => {
      if (layer.layer !== STOCK_LAYER) expect(layer.node, `layer ${layer.layer}`).toBe(first[i]!.node);
    });
    // and back with it: the very scene from before
    expect(buildLayeredBSP(sceneLayers(scene, stock))).toBe(first);
  });

  it('says how many faces still want a tree: every one to begin with, the changed layer after a change', () => {
    const scene = freshFloor();
    const layers = sceneLayers(scene, stocked());
    expect(unbuiltFaces(layers)).toBe(scene.length + stocked().length);
    yields(buildLayeredBSPSteps(layers));
    expect(unbuiltFaces(layers)).toBe(0);
    // one facing lifted: only the layer it is in is left wanting a tree
    const after = sceneLayers(scene, stocked(21));
    expect(unbuiltFaces(after)).toBe(after.find(({ layer }) => layer === STOCK_LAYER)!.faces.length);
  });

  it('the step generator only pauses for layers that still need building', () => {
    const faces = randomScene(11, 2400);
    const first = yields(buildLayeredBSPSteps(sceneLayers(faces)));
    expect(first.steps).toBeGreaterThan(1); // it paused along the way
    // everything is cached now: done before it has paused once, and it is the same scene, literally
    const again = yields(buildLayeredBSPSteps(sceneLayers(faces)));
    expect(again.steps).toBe(1);
    expect(again.value).toBe(first.value);
    expect(first.value).toEqual(oracleSceneBSP(faces));
  });

  it('a build stopped part-way keeps the layers it finished: the next one skips them', () => {
    const faces = randomScene(2718, 2200);
    const fromScratch = yields(buildLayeredBSPSteps(sceneLayers(randomScene(2718, 2200)))).steps;
    const layers = sceneLayers(faces);
    const total = unbuiltFaces(layers);
    const stopped = buildLayeredBSPSteps(layers);
    // one step at a time until a layer has come out whole, then abandoned — as a cancelled build is
    while (unbuiltFaces(layers) === total) expect(sliceGenerator(stopped, 0).done).toBe(false);
    const resumed = yields(buildLayeredBSPSteps(layers));
    expect(unbuiltFaces(layers)).toBe(0);
    expect(resumed.steps).toBeLessThan(fromScratch);
    expect(resumed.value).toEqual(oracleSceneBSP(faces));
  });
});

// ------------------------------------------------------------------ the oracle
//
// The recursive builder this module replaced, as it was. Do not improve it:
// it is here to say what the answer is.

const PLANE_EPS = 1e-7;
const MAX_BSP_DEPTH = 64;
const planeDist = (p: V3, n: V3, d: number) => n.x * p.x + n.y * p.y + n.z * p.z - d;
const lerp3 = (p: V3, q: V3, t: number): V3 => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, z: p.z + (q.z - p.z) * t });

function splitFaceByPlane(f: Face, n: V3, d: number): [Face[], Face[]] {
  const dist = f.pts.map((p) => planeDist(p, n, d));
  const cut = (keepBelow: boolean): V3[] => {
    const out: V3[] = [];
    for (let i = 0; i < f.pts.length; i++) {
      const j = (i + 1) % f.pts.length;
      const aIn = keepBelow ? dist[i]! <= PLANE_EPS : dist[i]! >= -PLANE_EPS;
      const bIn = keepBelow ? dist[j]! <= PLANE_EPS : dist[j]! >= -PLANE_EPS;
      if (aIn) out.push(f.pts[i]!);
      if (aIn !== bIn && dist[j] !== dist[i]) out.push(lerp3(f.pts[i]!, f.pts[j]!, dist[i]! / (dist[i]! - dist[j]!)));
    }
    return out;
  };
  const res: [Face[], Face[]] = [[], []];
  const belowPts = cut(true);
  const abovePts = cut(false);
  if (belowPts.length >= (f.line ? 2 : 3)) res[0].push({ ...f, pts: belowPts });
  if (abovePts.length >= (f.line ? 2 : 3)) res[1].push({ ...f, pts: abovePts });
  return res;
}

function oracleFaceBSP(faces: Face[], depth = 0): FaceBSP | null {
  if (faces.length === 0) return null;
  if (faces.length <= 1 || depth > MAX_BSP_DEPTH) {
    return { n: { x: 1, y: 0, z: 0 }, d: 0, below: null, above: null, faces };
  }
  let best = 0;
  let bestArea = -1;
  let nx = 0, ny = 0, nz = 0;
  faces.forEach((f, i) => {
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < f.pts.length; k++) {
      const a = f.pts[k]!;
      const b = f.pts[(k + 1) % f.pts.length]!;
      cx += a.y * b.z - a.z * b.y;
      cy += a.z * b.x - a.x * b.z;
      cz += a.x * b.y - a.y * b.x;
    }
    const area = 0.5 * Math.hypot(cx, cy, cz);
    if (area > bestArea) {
      bestArea = area;
      best = i;
      nx = cx; ny = cy; nz = cz;
    }
  });
  const splitter = faces[best]!;
  let n: V3;
  let d = 0;
  const normalLen = Math.hypot(nx, ny, nz);
  if (splitter.line || normalLen < 1e-12) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of splitter.pts) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    }
    const spans: [number, number, number] = [maxX - minX, maxY - minY, maxZ - minZ];
    const axis: 0 | 1 | 2 = spans[0] <= spans[1] && spans[0] <= spans[2] ? 0 : spans[1] <= spans[2] ? 1 : 2;
    n = axis === 0 ? { x: 1, y: 0, z: 0 } : axis === 1 ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 };
  } else {
    n = { x: nx / normalLen, y: ny / normalLen, z: nz / normalLen };
  }
  for (const p of splitter.pts) d += n.x * p.x + n.y * p.y + n.z * p.z;
  d /= splitter.pts.length;

  const below: Face[] = [];
  const above: Face[] = [];
  const onPlane: Face[] = [];
  faces.forEach((f, i) => {
    if (i === best) {
      onPlane.push(f);
      return;
    }
    let flo = Infinity;
    let fhi = -Infinity;
    for (const p of f.pts) {
      const v = planeDist(p, n, d);
      flo = Math.min(flo, v);
      fhi = Math.max(fhi, v);
    }
    if (flo >= -PLANE_EPS && fhi <= PLANE_EPS) {
      onPlane.push(f);
    } else if (fhi <= PLANE_EPS) below.push(f);
    else if (flo >= -PLANE_EPS) above.push(f);
    else {
      const [loFaces, hiFaces] = splitFaceByPlane(f, n, d);
      if (loFaces.length) below.push(...loFaces);
      if (hiFaces.length) above.push(...hiFaces);
      if (!loFaces.length && !hiFaces.length) onPlane.push(f);
    }
  });

  return {
    n,
    d,
    below: oracleFaceBSP(below, depth + 1),
    above: oracleFaceBSP(above, depth + 1),
    faces: onPlane,
  };
}

function oracleSceneBSP(faces: Face[]): LayeredBSP[] {
  const groups = new Map<number, Face[]>();
  for (const f of faces) {
    const layer = f.layer ?? 2;
    let g = groups.get(layer);
    if (!g) groups.set(layer, (g = []));
    g.push(f);
  }
  return [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([layer, fs]) => ({ layer, node: oracleFaceBSP(fs) }));
}
