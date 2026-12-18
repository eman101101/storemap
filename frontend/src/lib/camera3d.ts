/**
 * The 3D camera: a yaw/pitch/distance orbit camera, the eye and screen rays,
 * and what fits a floor on a canvas. threeScene.ts puts its own camera on the
 * same pixels (aimCamera); the overlay is projected by these.
 */
import { type WorldPt } from './geometry';
import { type Floor } from '../types';

export interface V3 {
  x: number;
  y: number;
  z: number;
}

export interface Camera3D {
  yaw: number; // rotation of the scene around z (rad)
  pitch: number; // 0 = eye level, π/2 = straight down (rad)
  dist: number; // eye distance to target (m)
  tx: number; // look-at target
  ty: number;
  tz: number;
  fov?: number; // vertical fov (rad)
}

export const DEFAULT_FOV = 50 * (Math.PI / 180);

export const NEAR = 0.25; // near plane, meters

/** Camera distance clamp (m) shared by wheel/pinch zoom and the camera pad. */

export const DIST_MIN = 3;

export const DIST_MAX = 160;

/**
 * The farthest the camera may be pulled back for this floor on a canvas of
 * this shape: the usual ceiling, or as far back as a whole-floor fit needs —
 * whichever is farther. A fitted view (fitCamera with an aspect) is thereby
 * always inside its own zoom range: clamping it at the plain ceiling would
 * make the first pinch snap a portrait view in from ~290 m to 160 m.
 */
export function distMaxFor(floor: Floor, aspect?: number): number {
  return Math.max(DIST_MAX, fitCamera(floor, aspect).dist);
}

/**
 * Camera distance after a pinch. The camera was `startDist` away when the
 * fingers were `startSpread` px apart and are `spread` px apart now: fingers
 * apart bring it closer (zoom in), together move it away — the same way round
 * as the wheel and the zoom buttons, for which zooming in is a shorter
 * distance.
 */
export function pinchCameraDistance(startDist: number, startSpread: number, spread: number, max = DIST_MAX): number {
  if (!(startSpread > 0) || !(spread > 0)) return startDist;
  return Math.min(max, Math.max(DIST_MIN, (startDist * startSpread) / spread));
}

/**
 * The camera after one step of the on-screen camera pad: `dirX` and `dirY`
 * are -1, 0 or 1 (left/right and up/down on the screen), `zoom` is a step of
 * zoom in the same units (in is positive, as everywhere else), and `dt` the
 * seconds the button was held for. A step slides the target across the ground
 * the way a drag of the map would, and its size follows the distance: the map
 * moves the same part of the screen however far back the camera is. Both pages
 * that show a 3D map have a camera pad; this is the one account of its buttons.
 */
export function cameraStep(cam: Camera3D, dirX: number, dirY: number, zoom: number, dt: number): Camera3D {
  const next = { ...cam };
  if (zoom) next.dist = Math.min(DIST_MAX, Math.max(DIST_MIN, next.dist * Math.exp(-0.25 * zoom * dt)));
  if (dirX || dirY) {
    const step = next.dist * 0.18 * dt;
    const rx = Math.cos(next.yaw);
    const ry = -Math.sin(next.yaw); // screen-right on the ground
    const ux = Math.sin(next.yaw);
    const uy = Math.cos(next.yaw); // screen-up on the ground
    // up/down follow the content (map-drag feel): the target moves TOWARD the
    // viewer for ▲ so the scene itself slides up
    next.tx = next.tx + (rx * dirX - ux * dirY) * step;
    next.ty = next.ty + (ry * dirX - uy * dirY) * step;
  }
  return next;
}

export interface CamPt {
  x1: number;
  up: number;
  depth: number;
}

/** World point → camera space (before the perspective divide). */

export function toCamera(cam: Camera3D, p: V3): CamPt {
  const cosY = Math.cos(cam.yaw);
  const sinY = Math.sin(cam.yaw);
  const dx = p.x - cam.tx;
  const dy = p.y - cam.ty;
  const dz = p.z - cam.tz;
  const x1 = dx * cosY - dy * sinY;
  const y1 = dx * sinY + dy * cosY;
  const cosP = Math.cos(cam.pitch);
  const sinP = Math.sin(cam.pitch);
  return { x1, up: dz * cosP - y1 * sinP, depth: cam.dist - y1 * cosP - dz * sinP };
}

export function camToScreen(c: CamPt, w: number, h: number, fov: number): { x: number; y: number } {
  const f = h / 2 / Math.tan(fov / 2);
  return { x: w / 2 + (f * c.x1) / c.depth, y: h / 2 - (f * c.up) / c.depth };
}

/** Perspective projection. Returns null when the point is behind the near plane. */

export function project(cam: Camera3D, w: number, h: number, p: V3): { x: number; y: number; depth: number } | null {
  const c = toCamera(cam, p);
  if (c.depth < NEAR) return null;
  const s = camToScreen(c, w, h, cam.fov ?? DEFAULT_FOV);
  return { x: s.x, y: s.y, depth: c.depth };
}

/**
 * The same view, moved so that a point of the floor stands `above` shares of
 * the half-height over the centre of the picture — for a frame whose lower
 * part is taken by a panel, with the point to stay in view above it (the
 * homepage's hero, over a shelf's planogram). Only the target moves, toward
 * the eye over the floor; the angle, the tilt and the distance are as they
 * were. `above` 0 is the centre.
 */
export function aimAbove(cam: Camera3D, point: WorldPt, above: number): Camera3D {
  const sinP = Math.sin(cam.pitch);
  const cosP = Math.cos(cam.pitch);
  const halfTan = Math.tan((cam.fov ?? DEFAULT_FOV) / 2);
  const q = Math.max(0, above);
  // A point `k` eye-distances beyond the target stands k·sin(pitch) / (1 + k·cos(pitch))
  // focal lengths above the centre, and a half-height is tan(fov/2) of those.
  const k = (q * halfTan) / Math.max(1e-6, sinP - q * halfTan * cosP);
  const toward = k * cam.dist;
  return { ...cam, tx: point.x + Math.sin(cam.yaw) * toward, ty: point.y + Math.cos(cam.yaw) * toward };
}

/** Share of the canvas width a fitted floor may span — a little air at each edge. */

const FIT_WIDTH = 0.92;

/**
 * Camera that fits a whole floor on screen — nudged up a little so the
 * bottom-edge controls (zoom, hints) don't sit on the floor.
 *
 * `aspect` (canvas width ÷ height) keeps that true on a narrow canvas. The
 * field of view is the VERTICAL one, so the sideways view narrows with the
 * canvas: a portrait phone at this distance sees a ~24° slice and crops the
 * floor at both edges. Given the shape, the eye backs up only as far as it
 * takes for the floor's full width to fit — a wide canvas is left exactly
 * where it was.
 *
 * `zoom` < 1 frames closer than the full fit (the homepage hero does, for a
 * bolder view) — but only down to that width limit, so a closer view never
 * crops the floor's sides.
 */
export function fitCamera(floor: Floor, aspect?: number, zoom = 1): Camera3D {
  const span = Math.max(floor.width_m, floor.height_m);
  const cam: Camera3D = {
    yaw: -0.62,
    pitch: 0.95, // ~54° — tilted, readable, still clearly 3D
    dist: span * 1.25 * zoom,
    tx: floor.width_m / 2,
    ty: floor.height_m / 2 + span * 0.05,
    tz: 0,
  };
  if (aspect !== undefined && aspect > 0) cam.dist = Math.max(cam.dist, widthFitDistance(floor, cam, aspect));
  return cam;
}

/**
 * The eye distance at which every corner of the floor is inside the canvas's
 * sideways view. Each corner needs `f·|x|/depth ≤ FIT_WIDTH·w/2`; with the
 * focal length f = (h/2)/tan(fov/2) that is a lower bound on its depth, and a
 * corner's depth is the eye distance less its offset along the view axis.
 */
function widthFitDistance(floor: Floor, cam: Camera3D, aspect: number): number {
  const cosY = Math.cos(cam.yaw);
  const sinY = Math.sin(cam.yaw);
  const cosP = Math.cos(cam.pitch);
  const halfTan = Math.tan((cam.fov ?? DEFAULT_FOV) / 2) * FIT_WIDTH * aspect;
  // the floor's centre relative to where the camera looks
  const ox = floor.width_m / 2 - cam.tx;
  const oy = floor.height_m / 2 - cam.ty;
  let need = 0;
  for (const dx of [ox - floor.width_m / 2, ox + floor.width_m / 2]) {
    for (const dy of [oy - floor.height_m / 2, oy + floor.height_m / 2]) {
      const x = dx * cosY - dy * sinY; // across the view
      const along = dx * sinY + dy * cosY; // toward the far edge
      need = Math.max(need, Math.abs(x) / halfTan + along * cosP);
    }
  }
  return need;
}

export function cameraEye(cam: Camera3D): V3 {
  const cosP = Math.cos(cam.pitch);
  const sinP = Math.sin(cam.pitch);
  return {
    x: cam.tx + cam.dist * cosP * Math.sin(cam.yaw),
    y: cam.ty + cam.dist * cosP * Math.cos(cam.yaw),
    z: cam.tz + cam.dist * sinP,
  };
}

/**
 * Un-project a screen pixel onto the floor plane (z = 0) — the inverse of
 * project() for ground points. Powers 3D fixture dragging: the pointer's
 * floor position at grab and at each move give the world-space delta.
 */
export function screenToWorldFloor(
  cam: Camera3D,
  w: number,
  h: number,
  sx: number,
  sy: number
): WorldPt | null {
  const { ox, oy, oz, dx, dy, dz } = screenRay(cam, w, h, sx, sy);
  if (Math.abs(dz) < 1e-9) return null;
  const t = -oz / dz;
  if (t <= 0) return null;
  return { x: ox + dx * t, y: oy + dy * t };
}

/** Ray from the eye through a screen pixel (world space). */
export function screenRay(cam: Camera3D, w: number, h: number, sx: number, sy: number) {
  const fov = cam.fov ?? DEFAULT_FOV;
  const f = h / 2 / Math.tan(fov / 2);
  // camera-space point on the ray at depth f (screen coords are x1/depth, up/depth)
  const x1 = sx - w / 2;
  const up = h / 2 - sy;
  // invert the pitch rotation (toCamera's linear part; its matrix is its own inverse)
  const q = f - cam.dist;
  const cosP = Math.cos(cam.pitch);
  const sinP = Math.sin(cam.pitch);
  const dz = cosP * up - sinP * q;
  const y1 = -sinP * up - cosP * q;
  // …then the yaw rotation
  const cosY = Math.cos(cam.yaw);
  const sinY = Math.sin(cam.yaw);
  const dx = x1 * cosY + y1 * sinY;
  const dy = -x1 * sinY + y1 * cosY;
  // world point at depth f, then the ray from the eye through it
  const px = cam.tx + dx;
  const py = cam.ty + dy;
  const pz = cam.tz + dz;
  const eye = cameraEye(cam);
  return {
    ox: eye.x, oy: eye.y, oz: eye.z,
    dx: px - eye.x, dy: py - eye.y, dz: pz - eye.z,
  };
}
