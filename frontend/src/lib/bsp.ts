/**
 * Depth ordering for the classic renderer: a BSP tree over the faces, so a
 * frame is one back-to-front traversal whatever the camera does.
 *
 * A tree is built by a generator that pauses as it goes. Drained without
 * stopping it is the plain build; a big floor is built instead a slice at a
 * time in idle time (idleWork.ts), so the map never stalls on it. Either way
 * it is the same tree: there is the one algorithm.
 */
import { type V3 } from './camera3d';
import { type Face, lerp3 } from './faces';

export interface FaceBSP {
  /** the node's plane, n·p = d — the splitter face's own. `n` is a unit
   *  vector; for the grid's lines, which have no plane, an axis. */
  n: V3;
  d: number;
  below: FaceBSP | null;
  above: FaceBSP | null;
  faces: Face[]; // faces lying exactly on this node's plane (or a small leaf)
}

/** A vertex nearer than this to a plane counts as lying on it (m). The scene
 *  keeps real gaps far wider: caps 1 mm above walls, painted strips 3 mm off
 *  a face, stock 45 mm proud of it. */

const PLANE_EPS = 1e-7;

const planeDist = (p: V3, n: V3, d: number) => n.x * p.x + n.y * p.y + n.z * p.z - d;

/** Split a face by the plane n·p = d; returns [below-piece, above-piece]. */

function splitFaceByPlane(f: Face, n: V3, d: number): [Face[], Face[]] {
  const dist = f.pts.map((p) => planeDist(p, n, d));
  const cut = (keepBelow: boolean): V3[] => {
    const out: V3[] = [];
    for (let i = 0; i < f.pts.length; i++) {
      const j = (i + 1) % f.pts.length;
      const aIn = keepBelow ? dist[i] <= PLANE_EPS : dist[i] >= -PLANE_EPS;
      const bIn = keepBelow ? dist[j] <= PLANE_EPS : dist[j] >= -PLANE_EPS;
      if (aIn) out.push(f.pts[i]);
      if (aIn !== bIn && dist[j] !== dist[i]) out.push(lerp3(f.pts[i], f.pts[j], dist[i] / (dist[i] - dist[j])));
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

/**
 * BSP over the scene's faces. Traversed back-to-front from the eye it yields
 * an EXACT draw order for any camera position — the correct-occlusion guarantee
 * a centroid sort can only approximate. Built once per data change (one tree
 * per draw layer, kept for as long as that layer's faces are: see sceneLayers)
 * and cached with the scene; per-frame cost is a linear traversal.
 *
 * Each node's plane is its splitter face's own, whatever the face's angle.
 * A rotated shelf used to be split on its thinnest bounding-box axis, which is
 * no plane of its at all: every face crossing that bogus plane was cut in
 * two, and a handful of angled fixtures shredded the whole scene (three of
 * them did not finish building at all).
 *
 * Depth cap: a subtree that can't subdivide further within MAX_BSP_DEPTH
 * becomes a leaf holding several faces; traversal then falls back to a
 * centroid-depth sort for that leaf (see emitLeaf) so the cap can never leave
 * faces in arbitrary order — the bug where a stock block behind a shelf drew
 * over its cap came from exactly such an unordered leaf.
 */
export const MAX_BSP_DEPTH = 64;

/**
 * Faces of work between one pause of buildFaceBSPSteps and the next — through
 * the splitter search and the partition alike, so no step runs longer than
 * this many faces whichever pass it falls in. A pause is placed by the work
 * done since the last one, not at every node: a pause at every node (each one
 * relayed up through every `yield*` above it) would still leave the pass of a
 * node with thousands of faces unbroken, where a tally bounds a slice
 * whatever sizes the nodes are.
 */
export const PAUSE_EVERY_FACES = 2000;

/** Work done since the last pause — shared by every level of one build. */
interface WorkTally {
  faces: number;
}

/** A leaf: faces with nothing left to order, on a placeholder plane. */
const leafNode = (faces: Face[]): FaceBSP => ({ n: { x: 1, y: 0, z: 0 }, d: 0, below: null, above: null, faces });

/** The largest-area face found so far in a node, and its Newell vector. */
interface Splitter {
  index: number;
  /** twice the face's area */
  x: number;
  y: number;
  z: number;
  area: number;
}

/**
 * The largest-area face from `from` up to `to`, folded into `best`. Its Newell
 * vector is kept: twice its area and, normalised, the normal of its plane.
 *
 * The two passes over a node's faces are where the whole build's time goes,
 * and they live in plain functions on purpose. Taken a block at a time like
 * this, the generator that pauses between its blocks built every scene it was
 * measured on 5–8 % faster than the old recursive build; the same loops
 * written inside the generator body built them 3–8 % slower.
 */
function findSplitter(faces: Face[], from: number, to: number, best: Splitter): void {
  let index = best.index;
  let area = best.area;
  let x = best.x;
  let y = best.y;
  let z = best.z;
  for (let i = from; i < to; i++) {
    const f = faces[i];
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < f.pts.length; k++) {
      const a = f.pts[k];
      const b = f.pts[(k + 1) % f.pts.length];
      cx += a.y * b.z - a.z * b.y;
      cy += a.z * b.x - a.x * b.z;
      cz += a.x * b.y - a.y * b.x;
    }
    const faceArea = 0.5 * Math.hypot(cx, cy, cz);
    if (faceArea > area) {
      area = faceArea;
      index = i;
      x = cx;
      y = cy;
      z = cz;
    }
  }
  best.index = index;
  best.area = area;
  best.x = x;
  best.y = y;
  best.z = z;
}

/**
 * Faces from `from` up to `to`, sorted against the plane n·p = d: behind it,
 * in front of it, or lying on it. The splitter itself is one of the latter.
 */
function partitionFaces(faces: Face[], from: number, to: number, splitter: number, n: V3, d: number, below: Face[], above: Face[], onPlane: Face[]): void {
  for (let i = from; i < to; i++) {
    const f = faces[i];
    if (i === splitter) {
      onPlane.push(f);
      continue;
    }
    let flo = Infinity;
    let fhi = -Infinity;
    for (const p of f.pts) {
      const v = planeDist(p, n, d);
      flo = Math.min(flo, v);
      fhi = Math.max(fhi, v);
    }
    if (flo >= -PLANE_EPS && fhi <= PLANE_EPS) {
      // coplanar with the splitter (e.g. a shelf's item squares all lying in the
      // face plane): they can't occlude each other, so they join the node
      // instead of chaining the recursion one face per level — deep chains
      // blew past the depth cap and left camera-dependent misordering
      onPlane.push(f);
    } else if (fhi <= PLANE_EPS) below.push(f);
    else if (flo >= -PLANE_EPS) above.push(f);
    else {
      const [loFaces, hiFaces] = splitFaceByPlane(f, n, d);
      // the plane can graze a vertex: one side may come back empty
      if (loFaces.length) below.push(...loFaces);
      if (hiFaces.length) above.push(...hiFaces);
      if (!loFaces.length && !hiFaces.length) onPlane.push(f);
    }
  }
}

/**
 * buildFaceBSP as a generator: the same tree, built the same way, pausing
 * every PAUSE_EVERY_FACES faces. `tally` is how the levels agree on where
 * the pauses fall: each takes up the count the last left off, so no stretch
 * of work between two pauses is longer than one node's pass over them — not
 * one big node's, and not a run of small ones either.
 */
function* faceBSPSteps(faces: Face[], depth: number, tally: WorkTally): Generator<void, FaceBSP | null> {
  if (faces.length === 0) return null;
  if (faces.length <= 1 || depth > MAX_BSP_DEPTH) {
    // a single face (or a rare unresolvably deep leaf): nothing left to order
    return leafNode(faces);
  }
  let work = tally.faces;

  // splitter: the largest-area face — its own plane becomes the split plane.
  // Every other face is partitioned/split against it, so the node always
  // consumes one face and the recursion terminates.
  const pick: Splitter = { index: 0, area: -1, x: 0, y: 0, z: 0 };
  for (let from = 0; from < faces.length; ) {
    const to = Math.min(faces.length, from + PAUSE_EVERY_FACES - work);
    findSplitter(faces, from, to, pick);
    work += to - from;
    from = to;
    if (work >= PAUSE_EVERY_FACES) {
      work = 0;
      tally.faces = 0;
      yield;
    }
  }
  const splitter = faces[pick.index];
  let n: V3;
  let d = 0;
  const normalLen = Math.hypot(pick.x, pick.y, pick.z);
  if (splitter.line || normalLen < 1e-12) {
    // a line has no plane of its own (nor has a face without area): take the
    // axis it has no extent along — the plane that holds it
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
    n = { x: pick.x / normalLen, y: pick.y / normalLen, z: pick.z / normalLen };
  }
  for (const p of splitter.pts) d += n.x * p.x + n.y * p.y + n.z * p.z;
  d /= splitter.pts.length;

  const below: Face[] = [];
  const above: Face[] = [];
  const onPlane: Face[] = [];
  for (let from = 0; from < faces.length; ) {
    const to = Math.min(faces.length, from + PAUSE_EVERY_FACES - work);
    partitionFaces(faces, from, to, pick.index, n, d, below, above, onPlane);
    work += to - from;
    from = to;
    if (work >= PAUSE_EVERY_FACES) {
      work = 0;
      tally.faces = 0;
      yield;
    }
  }

  // the subtrees count on from here
  tally.faces = work;
  // an empty list is no subtree and a lone face is a leaf: neither needs a generator of its own
  const belowTree = below.length === 0 ? null : below.length === 1 ? leafNode(below) : yield* faceBSPSteps(below, depth + 1, tally);
  const aboveTree = above.length === 0 ? null : above.length === 1 ? leafNode(above) : yield* faceBSPSteps(above, depth + 1, tally);
  return { n, d, below: belowTree, above: aboveTree, faces: onPlane };
}

/**
 * buildFaceBSP step by step. Drained without stopping it IS buildFaceBSP —
 * the same code, so a tree built that way and one built in idle slices are
 * alike in every node.
 */
export function buildFaceBSPSteps(faces: Face[], depth = 0): Generator<void, FaceBSP | null> {
  return faceBSPSteps(faces, depth, { faces: 0 });
}

/** Run a steps generator to its end without stopping, and take its result. */
function drain<T>(steps: Generator<void, T>): T {
  let r = steps.next();
  while (!r.done) r = steps.next();
  return r.value;
}

export function buildFaceBSP(faces: Face[], depth = 0): FaceBSP | null {
  return drain(buildFaceBSPSteps(faces, depth));
}

/** Emit a node's faces; a multi-face leaf (depth-capped) sorts back-to-front
 *  by centroid depth as a painter's-algorithm fallback. */
function emitLeaf(faces: Face[], eye: V3, out: Face[]): void {
  if (faces.length > 1) {
    const depthOf = (f: Face) =>
      f.pts.reduce((a, p) => a + Math.hypot(p.x - eye.x, p.y - eye.y, p.z - eye.z), 0) / f.pts.length;
    out.push(...[...faces].sort((a, b) => depthOf(b) - depthOf(a))); // farthest first
    return;
  }
  out.push(...faces);
}

/** Back-to-front traversal: faces on the far side of each plane draw first. */
export function traverseFaceBSP(node: FaceBSP | null, eye: V3, out: Face[]): void {
  if (!node) return;
  if (planeDist(eye, node.n, node.d) > 0) {
    traverseFaceBSP(node.below, eye, out);
    emitLeaf(node.faces, eye, out);
    traverseFaceBSP(node.above, eye, out);
  } else {
    traverseFaceBSP(node.above, eye, out);
    emitLeaf(node.faces, eye, out);
    traverseFaceBSP(node.below, eye, out);
  }
}

export interface LayeredBSP {
  layer: number;
  node: FaceBSP | null;
}

/** One draw layer's faces, apart from every other layer's. */
export interface LayerFaces {
  layer: number;
  faces: Face[];
}

const layerOf = (f: Face) => f.layer ?? 2;

/** `faces` by draw layer, each list in the order the faces came. */
function groupsOf(faces: Face[]): Map<number, Face[]> {
  const groups = new Map<number, Face[]>();
  for (const f of faces) {
    const layer = layerOf(f);
    const g = groups.get(layer);
    if (g) g.push(f);
    else groups.set(layer, [f]);
  }
  return groups;
}

const byLayer = (groups: Map<number, Face[]>) => [...groups.entries()].sort((a, b) => a[0] - b[0]);

/** One BSP per draw layer (floor → grid → decals → route → solids), sorted —
 *  step by step: the same scene buildSceneBSP gives. */
export function* buildSceneBSPSteps(faces: Face[]): Generator<void, LayeredBSP[]> {
  const out: LayeredBSP[] = [];
  for (const [layer, fs] of byLayer(groupsOf(faces))) {
    out.push({ layer, node: yield* buildFaceBSPSteps(fs) });
  }
  return out;
}

export function buildSceneBSP(faces: Face[]): LayeredBSP[] {
  return drain(buildSceneBSPSteps(faces));
}

// ---- the same scene, layer by layer: only what changed is ever rebuilt ----
//
// A flat list is built whole every time it changes, and for the map it changes
// often — a hover lifts one facing. Split into one list per layer, a list
// keeps its identity for as long as its faces do, and that identity says
// whether its tree is still good.

const groupsCache = new WeakMap<Face[], Map<number, Face[]>>();
const layersCache = new WeakMap<Face[], WeakMap<Face[], LayerFaces[]>>(); // base → over → layers

/** `faces` by draw layer — worked out once per list, remembered while it lives. */
function groupsHeld(faces: Face[]): Map<number, Face[]> {
  let groups = groupsCache.get(faces);
  if (!groups) {
    groups = groupsOf(faces);
    groupsCache.set(faces, groups);
  }
  return groups;
}

/** No stocking. A constant, so that asking for a scene without one twice is
 *  asking for the same layers twice. */
const NO_FACES: Face[] = [];

/**
 * The scene's faces as one list per draw layer, in draw order — what the
 * per-layer cache keys on. `over` (the stocking) follows `base` (the
 * fixtures) inside its layer: the order the flat [...base, ...over] list
 * always gave the builder. The same two lists give the very same layer lists
 * back, and a layer `over` never touches IS `base`'s own list, not a copy —
 * so a change to the stocking leaves every other layer's list, and tree, as
 * they were.
 */
export function sceneLayers(base: Face[], over: Face[] = NO_FACES): LayerFaces[] {
  let byOver = layersCache.get(base);
  const cached = byOver?.get(over);
  if (cached) return cached;
  const baseGroups = groupsHeld(base);
  const overGroups = groupsHeld(over);
  const layers: LayerFaces[] = [];
  for (const layer of [...new Set([...baseGroups.keys(), ...overGroups.keys()])].sort((a, b) => a - b)) {
    const baseFaces = baseGroups.get(layer);
    const overFaces = overGroups.get(layer);
    layers.push({ layer, faces: baseFaces ? (overFaces ? baseFaces.concat(overFaces) : baseFaces) : overFaces! });
  }
  if (!byOver) {
    byOver = new WeakMap();
    layersCache.set(base, byOver);
  }
  byOver.set(over, layers);
  return layers;
}

/** Finished trees by the list of faces they were built from: a list is built
 *  once while it lives. */
const treeCache = new WeakMap<Face[], FaceBSP | null>();
/** Finished scenes by their layer lists. */
const sceneCache = new WeakMap<LayerFaces[], LayeredBSP[]>();

/**
 * Past this many faces in the layers still to build, the classic engine
 * builds them a slice at a time in idle time instead of in one go (see
 * Map3D); at or under it, all at once. Where the line falls: on the one
 * desktop this was measured on, the corner-store example (1,900 faces) put
 * itself in order in 4–10 ms and the Walmart example at rest (2,645 faces) in
 * 9–25 ms — the spread is how busy the machine was — which is the size of
 * task a shopper starts waiting on. Only that one desktop was measured:
 * slower devices will want the line lower, and nothing here knows by how much.
 */
export const IDLE_BSP_FACES = 3000;

/** How many faces of these layers have no tree yet — what building them costs. */
export function unbuiltFaces(layers: LayerFaces[]): number {
  let n = 0;
  for (const { faces } of layers) if (!treeCache.has(faces)) n += faces.length;
  return n;
}

/** One layer's tree — straight from the cache where it is already built. */
function* layerTreeSteps(faces: Face[]): Generator<void, FaceBSP | null> {
  if (treeCache.has(faces)) return treeCache.get(faces) ?? null;
  const tree = yield* buildFaceBSPSteps(faces);
  treeCache.set(faces, tree);
  return tree;
}

/**
 * The scene's trees, layer by layer — step by step, and only for the layers
 * still to build. Each layer's tree is built once per face list and kept for
 * as long as that list: hand back the same layer lists (sceneLayers does, for
 * faces that have not changed) and the same trees come back; a change to one
 * layer rebuilds that layer alone. What comes out is what buildSceneBSP makes
 * of the same faces.
 */
export function* buildLayeredBSPSteps(layers: LayerFaces[]): Generator<void, LayeredBSP[]> {
  const finished = sceneCache.get(layers);
  if (finished) return finished;
  const out: LayeredBSP[] = [];
  for (const { layer, faces } of layers) out.push({ layer, node: yield* layerTreeSteps(faces) });
  sceneCache.set(layers, out);
  return out;
}

export function buildLayeredBSP(layers: LayerFaces[]): LayeredBSP[] {
  return drain(buildLayeredBSPSteps(layers));
}
