/**
 * Depth ordering for the classic renderer: a BSP tree over the faces, so a
 * frame is one back-to-front traversal whatever the camera does.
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
 * a centroid sort can only approximate. Built once per data change and cached
 * with the scene; per-frame cost is a linear traversal.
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

export function buildFaceBSP(faces: Face[], depth = 0): FaceBSP | null {
  if (faces.length === 0) return null;
  if (faces.length <= 1 || depth > MAX_BSP_DEPTH) {
    // a single face (or a rare unresolvably deep leaf): nothing left to order
    return { n: { x: 1, y: 0, z: 0 }, d: 0, below: null, above: null, faces };
  }

  // splitter: the largest-area face — its own plane becomes the split plane.
  // Every other face is partitioned/split against it, so the node always
  // consumes one face and the recursion terminates. Its Newell vector is kept:
  // twice its area and, normalised, the normal of its plane.
  let best = 0;
  let bestArea = -1;
  let nx = 0, ny = 0, nz = 0;
  faces.forEach((f, i) => {
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < f.pts.length; k++) {
      const a = f.pts[k];
      const b = f.pts[(k + 1) % f.pts.length];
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
  const splitter = faces[best];
  let n: V3;
  let d = 0;
  const normalLen = Math.hypot(nx, ny, nz);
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
  });

  return {
    n,
    d,
    below: buildFaceBSP(below, depth + 1),
    above: buildFaceBSP(above, depth + 1),
    faces: onPlane,
  };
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

/** One BSP per draw layer (floor → grid → decals → route → solids), sorted. */
export function buildSceneBSP(faces: Face[]): LayeredBSP[] {
  const groups = new Map<number, Face[]>();
  for (const f of faces) {
    const layer = f.layer ?? 2;
    let g = groups.get(layer);
    if (!g) groups.set(layer, (g = []));
    g.push(f);
  }
  return [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([layer, fs]) => ({ layer, node: buildFaceBSP(fs) }));
}
