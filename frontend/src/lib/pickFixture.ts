/**
 * Edit-mode picking in 3D: which fixture a tap hits, by its drawn footprint.
 */
import { type Camera3D, project, screenRay } from './camera3d';
import { WALL_HALF_WIDTH, elementHeight } from './sceneBuild';
import { type WorldPt, polyPoints, rectCorners } from './geometry';
import { isTextLabel, type MapElement } from '../types';

/** Footprint corners + extrusion height for outline drawing (null for points). */

export function elementFootprint(el: MapElement): { base: WorldPt[]; h: number } | null {
  const h = elementHeight(el);
  if (el.shape === 'rect') {
    return { base: rectCorners(el.geom), h: Math.max(h, 0.12) };
  }
  if (el.shape === 'polygon' || el.shape === 'polyline') {
    const pts = polyPoints(el);
    return pts.length >= 2 ? { base: pts, h: Math.max(h, 0.12) } : null;
  }
  return null;
}

/** Convex base polygons the element's 3D body occupies (walls: one per segment). */

// Both it and rayPrismT are read by the overlay too (A17): whether a fixture
// stands between the eye and a label is the same question as what a tap hits.

export function footprintSegments(el: MapElement): WorldPt[][] {
  if (el.shape === 'rect') return [rectCorners(el.geom)];
  if (el.shape === 'polygon') return [polyPoints(el)];
  if (el.shape === 'polyline') {
    const pts = polyPoints(el);
    const out: WorldPt[][] = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < 1e-6) continue;
      const nx = (-(b.y - a.y) / len) * WALL_HALF_WIDTH;
      const ny = ((b.x - a.x) / len) * WALL_HALF_WIDTH;
      out.push([
        { x: a.x + nx, y: a.y + ny },
        { x: b.x + nx, y: b.y + ny },
        { x: b.x - nx, y: b.y - ny },
        { x: a.x - nx, y: a.y - ny },
      ]);
    }
    return out;
  }
  return [];
}

/**
 * Entry distance along the ray into a convex prism (base polygon extruded
 * z ∈ [0, h]), by clipping the ray against each face plane. Null when missed.
 */
export function rayPrismT(
  ray: { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number },
  base: WorldPt[],
  h: number
): number | null {
  let t0 = 1e-4;
  let t1 = Infinity;
  const cx = base.reduce((a, p) => a + p.x / base.length, 0);
  const cy = base.reduce((a, p) => a + p.y / base.length, 0);
  for (let i = 0; i < base.length; i++) {
    const a = base[i]!;
    const b = base[(i + 1) % base.length];
    let nx = b.y - a.y;
    let ny = -(b.x - a.x);
    const mx = (a.x + b.x) / 2 - cx;
    const my = (a.y + b.y) / 2 - cy;
    if (nx * mx + ny * my < 0) {
      nx = -nx;
      ny = -ny; // orient outward
    }
    const on = nx * (ray.ox - a.x) + ny * (ray.oy - a.y);
    const dn = nx * ray.dx + ny * ray.dy;
    if (Math.abs(dn) < 1e-9) {
      // on is negative while the ray is within this face's slab: one that runs
      // parallel to the face and outside it can never enter
      if (on > 0) return null;
      continue;
    }
    const t = -on / dn;
    if (dn > 0) t1 = Math.min(t1, t);
    else t0 = Math.max(t0, t);
    if (t0 > t1) return null;
  }
  if (Math.abs(ray.dz) < 1e-9) {
    if (ray.oz < 0 || ray.oz > h) return null;
  } else {
    let za = (0 - ray.oz) / ray.dz;
    let zb = (h - ray.oz) / ray.dz;
    if (za > zb) [za, zb] = [zb, za];
    t0 = Math.max(t0, za);
    t1 = Math.min(t1, zb);
    if (t0 > t1) return null;
  }
  return t0;
}

/**
 * 3D picking: ray from the camera through the pixel against every element's
 * extruded body; the nearest hit wins. Correct occlusion — a nearer fixture
 * always beats anything behind it — unlike hull/centroid heuristics (which
 * let the building-spanning outer wall swallow every click).
 */
export function pickFixture(
  cam: Camera3D,
  w: number,
  h: number,
  sx: number,
  sy: number,
  elements: MapElement[]
): { elementId: string; t: number } | null {
  const ray = screenRay(cam, w, h, sx, sy);
  // the ray direction is unnormalized (its length ≈ focal length in px), so
  // prism hits come back as ray parameters, not meters — scale them to true
  // distances before comparing against point markers' camera-space depths
  const dirLen = Math.hypot(ray.dx, ray.dy, ray.dz) || 1;
  let best: { elementId: string; t: number } | null = null;
  for (const el of elements) {
    if (el.shape === 'point') {
      const g = el.geom;
      // B13: a label floats at eye height where its name is written, wider than a marker's head (see lib/overlay)
      const label = isTextLabel(el);
      const top = project(cam, w, h, { x: g.x, y: g.y, z: label ? 1.6 : 2.0 });
      if (top && Math.hypot(top.x - sx, top.y - sy) <= (label ? 16 : 12) && (!best || top.depth < best.t)) {
        best = { elementId: el.id, t: top.depth };
      }
      continue;
    }
    const h2 = Math.max(elementHeight(el), 0.12);
    for (const base of footprintSegments(el)) {
      const t = rayPrismT(ray, base, h2);
      if (t !== null && (!best || t * dirLen < best.t)) best = { elementId: el.id, t: t * dirLen };
    }
  }
  return best;
}
