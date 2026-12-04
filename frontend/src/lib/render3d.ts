/**
 * Featherweight 3D scene renderer for store maps — no dependencies.
 *
 * World axes match the 2D map: x/y across the floor (y down), z up, meters.
 * Perspective projection + painter's algorithm over extruded map elements,
 * drawn into a plain Canvas2D context. Cheap enough for low-end browsers:
 * one draw pass per frame, no shaders, no scene graph.
 */
import type { Floor, MapElement, RectGeom, PointGeom } from '../types';
import { polyPoints, polyMidpoint, rectCorners, type WorldPt } from './geometry';
import { TYPE_COLOR, TYPE_STROKE } from './mapColors';
import { boardGeometry, shelfLevels, MIN_SHELF_HEIGHT, MAX_SHELF_HEIGHT } from './shelfLayout';
import { placeGlyph } from './placeSymbols';
import { aisleIcon } from './aisleInfo';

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

/** Height each element type is extruded to, in meters. */
const TYPE_HEIGHT: Record<string, number> = {
  wall: 3.2,
  shelf: 1.5,
  zone: 0.06,
  aisle: 0.04,
};

/**
 * Extrusion height of an element (m): a meta.height override clamped to a sane
 * fixture range (works for walls too), else the type default. Shelves default
 * to 1.5 m — a typical grocery gondola runs 1.2–1.8 m, wall units to ~2.4 m.
 */
export function elementHeight(el: MapElement): number {
  try {
    const v = Number(JSON.parse(el.meta || '{}')?.height);
    if (Number.isFinite(v)) return Math.min(MAX_SHELF_HEIGHT, Math.max(MIN_SHELF_HEIGHT, v));
  } catch {
    /* fall through to the type default */
  }
  return TYPE_HEIGHT[el.type] ?? 0;
}

/** Per-element label hide (meta.labelHidden, the panel's Hide label toggle). */
function labelHidden(el: MapElement): boolean {
  try {
    return JSON.parse(el.meta || '{}')?.labelHidden === true;
  } catch {
    return false;
  }
}

export interface Face {
  pts: V3[];
  fill?: string; // pre-shaded css color
  stroke?: string;
  lw?: number; // screen px
  alpha?: number;
  layer?: number; // 0 floor · 0.25 grid · 0.5 decals · 1 route · 2 solid · 3 overlay
  line?: boolean; // draw as polyline instead of polygon
  /** A product photo painted over the fill (a facing on a shelf edge): drawn
   *  affine into the projected quad when it is near-parallelogram and large
   *  enough on screen — the image itself comes from SceneInput.images. */
  photo?: string;
}

/**
 * The affine transform (for ctx.transform) that maps the unit square onto the
 * projected quad's first three corners — p0 → (0,0), p1 → (1,0), p3 → (0,1).
 * Exact for a parallelogram; a perspective quad takes it as an approximation.
 */
export function affineFor(p0: { x: number; y: number }, p1: { x: number; y: number }, p3: { x: number; y: number }): [number, number, number, number, number, number] {
  return [p1.x - p0.x, p1.y - p0.y, p3.x - p0.x, p3.y - p0.y, p0.x, p0.y];
}

/**
 * How far a screen quad is from a parallelogram, as a fraction of its mean
 * edge length (0 = exact; a facing seen dead-on sits near 0, one seen at a
 * grazing angle grows). Past it the photo would sit visibly wrong on the
 * quad, so the coloured fill stands in.
 */
export function quadSkew(quad: { x: number; y: number }[]): number {
  if (quad.length !== 4) return Infinity;
  const [p0, p1, p2, p3] = quad;
  const drift = Math.hypot(p0.x + p2.x - p1.x - p3.x, p0.y + p2.y - p1.y - p3.y) / 2;
  const edge = (Math.hypot(p1.x - p0.x, p1.y - p0.y) + Math.hypot(p3.x - p0.x, p3.y - p0.y)) / 2 || 1;
  return drift / edge;
}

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

function camToScreen(c: CamPt, w: number, h: number, fov: number): { x: number; y: number } {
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
 * Clip a polygon in camera space against the near plane (depth ≥ NEAR),
 * Sutherland–Hodgman style. Faces straddling the camera keep rendering the
 * part that is in front of it instead of disappearing entirely.
 */
export function clipPolygonNear(pts: CamPt[]): CamPt[] {
  const out: CamPt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const aIn = a.depth >= NEAR;
    const bIn = b.depth >= NEAR;
    if (aIn) out.push(a);
    if (aIn !== bIn) {
      const t = (NEAR - a.depth) / (b.depth - a.depth);
      out.push({
        x1: a.x1 + (b.x1 - a.x1) * t,
        up: a.up + (b.up - a.up) * t,
        depth: NEAR,
      });
    }
  }
  return out;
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

/**
 * Convert an eye position + look-at point into the orbit camera model.
 * Derived from the projection: forward = (cosP·sinYaw, cosP·cosYaw, −sinP).
 */
export function camFromEyeLook(eye: V3, look: V3): Camera3D {
  const fx = look.x - eye.x;
  const fy = look.y - eye.y;
  const fz = look.z - eye.z;
  const len = Math.hypot(fx, fy, fz) || 1;
  const sinP = Math.max(-1, Math.min(1, -fz / len));
  const pitch = Math.asin(sinP);
  const cosP = Math.cos(pitch);
  const yaw = Math.atan2(fx, fy);
  return { yaw, pitch, dist: len, tx: look.x, ty: look.y, tz: look.z };
}

/** Arc-length parameterized polyline sampler for camera flights. */
export function pathSampler(points: WorldPt[]) {
  const cum: number[] = [0];
  for (let i = 1; i < points.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  }
  const total = cum[cum.length - 1];
  const segAt = (s: number): number => {
    // index of the segment containing arc position s
    let lo = 0;
    let hi = cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid + 1] < s) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  /** Unit heading (x, y) of the path at arc position s. */
  const headingAt = (s: number): WorldPt => {
    if (points.length < 2) return { x: 1, y: 0 };
    const sc = Math.max(0, Math.min(total, s));
    const i = Math.min(segAt(sc === total ? total - 1e-6 : sc), points.length - 2);
    const dx = points[i + 1].x - points[i].x;
    const dy = points[i + 1].y - points[i].y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: dx / len, y: dy / len };
  };
  return {
    total,
    /** Point at arc position s; s beyond the ends extends straight along the end headings. */
    at(s: number): WorldPt {
      if (points.length === 1) return points[0];
      if (s <= 0) {
        const h = headingAt(0);
        return { x: points[0].x + h.x * s, y: points[0].y + h.y * s };
      }
      if (s >= total) {
        const h = headingAt(total);
        const over = s - total;
        const last = points[points.length - 1];
        return { x: last.x + h.x * over, y: last.y + h.y * over };
      }
      const i = segAt(s);
      const t = (s - cum[i]) / Math.max(cum[i + 1] - cum[i], 1e-9);
      return {
        x: points[i].x + (points[i + 1].x - points[i].x) * t,
        y: points[i].y + (points[i + 1].y - points[i].y) * t,
      };
    },
    headingAt,
  };
}

/* ---------------- colors ---------------- */

/** Scale a hex color's channels by `mult` (multiplicative darken/lighten). */
export function scaleColor(hex: string, mult: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v * mult)));
  const r = ch((n >> 16) & 255);
  const g = ch((n >> 8) & 255);
  const b = ch(n & 255);
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}

/**
 * Visual theme for the 3D scene. LIGHT is the classic look; DARK follows the
 * app's dark mode (dim fixtures, dark backdrop, light labels). Pure data —
 * every themed function takes one as an optional arg and defaults to LIGHT.
 */
export interface MapTheme {
  floorFill: string;
  gridFill: string;
  skyTop: string;
  skyBottom: string;
  /** key-light direction (need not be normalized; z is up) */
  light: V3;
  ambient: number; // brightness floor
  diffuse: number; // how strongly facing the light matters
  /** fixture colors are multiplied by this (dark themes dim the palette) */
  fixtureShade: number;
  /** dark backdrop → light labels, dark aisle chips */
  dark: boolean;
}

export const MODERN_THEME: MapTheme = {
  floorFill: '#f5f3ec',
  gridFill: '#dfe3d8',
  skyTop: '#e3e9ef',
  skyBottom: '#eef0e8',
  light: { x: -0.38, y: -0.5, z: 0.78 },
  ambient: 0.55,
  diffuse: 0.45,
  fixtureShade: 1,
  dark: false,
};

export const DARK_THEME: MapTheme = {
  floorFill: '#2e3236',
  gridFill: '#3d434a',
  skyTop: '#15181c',
  skyBottom: '#22252a',
  light: { x: -0.38, y: -0.5, z: 0.78 },
  ambient: 0.62,
  diffuse: 0.38,
  fixtureShade: 0.82,
  dark: true,
};

function lit(normal: V3, base: string, theme: MapTheme = MODERN_THEME, extra = 1): string {
  const l =
    Math.abs(normal.x * theme.light.x + normal.y * theme.light.y + normal.z * theme.light.z) /
    Math.hypot(normal.x, normal.y, normal.z);
  return scaleColor(base, (theme.ambient + theme.diffuse * l) * extra);
}

/** Flat-shaded box: side quads + top, from 4 base corners (world, y-down) and a height.
 *  Retro themes split every side quad into a sunlit upper band and darker base. */
export function boxFaces(
  base: WorldPt[],
  height: number,
  color: string,
  alpha = 1,
  theme: MapTheme = MODERN_THEME
): Face[] {
  if (base.length < 3 || height <= 0) return [];
  // The walls stop 1 mm BELOW the cap, and the cap keeps the FULL footprint.
  // A cap that merely touches the walls' top edges has no strictly separating
  // plane — the BSP can then order a wall after the cap and paint over it
  // (caps vanishing / floating below the front face). With the walls a hair
  // shorter, cap-vs-walls is strictly separable in z, so any splitter orders
  // them exactly from any camera — and unlike an inset cap (which shows a
  // dark seam through the gap at close zoom), the full-size cap just
  // overhangs the walls by an invisible millimetre.
  const WALL_SHORT_M = 0.001;
  const t = base.map((p) => ({ x: p.x, y: p.y, z: height }));
  const wt = base.map((p) => ({ x: p.x, y: p.y, z: height - WALL_SHORT_M }));
  const b = base.map((p) => ({ x: p.x, y: p.y, z: 0 }));
  const faces: Face[] = [];
  // top face (normal up) — deliberately much brighter than any side (≈1.18×):
  // at overview zoom the top is only a few pixels tall, so it needs strong
  // value separation from the front face to read as a surface. No outline —
  // tiled caps would show the stroke as grid lines across the top.
  faces.push({
    pts: t,
    fill: lit({ x: 0, y: 0, z: 1 }, color, theme, 1.18),
    alpha,
  });
  for (let i = 0; i < base.length; i++) {
    const j = (i + 1) % base.length;
    const n = { x: b[j].y - b[i].y, y: -(b[j].x - b[i].x), z: 0 }; // outward for CW bases in y-down coords
    faces.push({ pts: [wt[i], wt[j], b[j], b[i]], fill: lit(n, color, theme, 0.94), alpha });
  }
  return faces;
}

/** Painted strips stand this far off the side plane (m) so the BSP strictly
 *  orders them after the face they sit on — same trick as the stocking
 *  facings' 0.045 m stand-off and the 1 mm wall-shortening under the cap. */
const STRIP_OFF_M = 0.003;

/**
 * Solid box + painted shelf rows: dark horizontal strips (the shadow gaps
 * under each board, plus a plinth band) make the extrusion read as an open
 * gondola from any angle — a handful of extra near-coplanar faces instead of
 * real board geometry. The strips run along all four sides, so each line goes
 * right round the shelf and carries over its ends; they used to stop at them,
 * which left the ends solid and cut every line off short.
 */
export function shelfFaces(
  base: WorldPt[],
  height: number,
  color: string,
  rows: number,
  theme: MapTheme = MODERN_THEME
): Face[] {
  const faces = boxFaces(base, height, color, 1, theme);
  if (height < MIN_SHELF_HEIGHT || rows < 1) return faces;
  const { plinth, zs, gapH } = boardGeometry(height, rows);
  const strip = scaleColor(color, 0.48);
  const plinthFill = scaleColor(color, 0.62);
  const cx = base.reduce((a, p) => a + p.x / base.length, 0);
  const cy = base.reduce((a, p) => a + p.y / base.length, 0);
  for (let i = 0; i < base.length; i++) {
    const a = base[i]!;
    const b = base[(i + 1) % base.length]!;
    let nx = b.y - a.y;
    let ny = -(b.x - a.x);
    const mx = (a.x + b.x) / 2 - cx;
    const my = (a.y + b.y) / 2 - cy;
    if (nx * mx + ny * my < 0) {
      nx = -nx;
      ny = -ny; // orient outward
    }
    const len = Math.hypot(nx, ny) || 1;
    const ox = (nx / len) * STRIP_OFF_M;
    const oy = (ny / len) * STRIP_OFF_M;
    const band = (z0: number, z1: number, fill: string) =>
      faces.push({
        pts: [
          { x: a.x + ox, y: a.y + oy, z: z1 },
          { x: b.x + ox, y: b.y + oy, z: z1 },
          { x: b.x + ox, y: b.y + oy, z: z0 },
          { x: a.x + ox, y: a.y + oy, z: z0 },
        ],
        fill,
      });
    band(0, plinth, plinthFill); // base plinth
    for (const z of zs) band(z - gapH, z, strip); // shadow gap under each board
  }
  return faces;
}

/* ---------------- scene construction ---------------- */

const ROUTE_COLOR = '#e4572e';

export const ROUTE = { ribbon: ROUTE_COLOR, width: 0.45, z: 0.07 };

/** Ribbon quads hugging the floor along a route polyline.
 *  Retro adds a glossy highlight strip and dashed centerline above the base. */
export function routeFaces(route: WorldPt[], theme: MapTheme = MODERN_THEME): Face[] {
  const faces: Face[] = [];
  const hw = ROUTE.width / 2;
  const z = ROUTE.z;
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1];
    const b = route[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const nx = (-dy / len) * hw;
    const ny = (dx / len) * hw;
    faces.push({
      pts: [
        { x: a.x + nx, y: a.y + ny, z },
        { x: b.x + nx, y: b.y + ny, z },
        { x: b.x - nx, y: b.y - ny, z },
        { x: a.x - nx, y: a.y - ny, z },
      ],
      fill: ROUTE.ribbon,
      layer: 1,
    });
  }
  // square patches at interior vertices so corners join without notches
  for (let i = 1; i < route.length - 1; i++) {
    const v = route[i];
    faces.push({
      pts: [
        { x: v.x - hw, y: v.y - hw, z },
        { x: v.x + hw, y: v.y - hw, z },
        { x: v.x + hw, y: v.y + hw, z },
        { x: v.x - hw, y: v.y + hw, z },
      ],
      fill: ROUTE.ribbon,
      layer: 1,
    });
  }
  return faces;
}

function polyPrism(el: MapElement, pts: WorldPt[], height: number, theme: MapTheme = MODERN_THEME): Face[] {
  const base = scaleColor(el.color || TYPE_COLOR[el.type], theme.fixtureShade);
  if (height <= 0.12) {
    // flat decal (zone tint) — above the floor tiles so tiling can't cover it
    return [{ pts: pts.map((p) => ({ x: p.x, y: p.y, z: height })), fill: base, alpha: 0.35, layer: 0.5 }];
  }
  return boxFaces(pts, height, base, 1, theme);
}

/** Long faces break centroid-depth sorting — tile any quad whose edges exceed this. */
export const MAX_TILE_M = 4;
const MAX_TILES_PER_FACE = 128;

const lerp3 = (p: V3, q: V3, t: number): V3 => ({
  x: p.x + (q.x - p.x) * t,
  y: p.y + (q.y - p.y) * t,
  z: p.z + (q.z - p.z) * t,
});

/**
 * Split quads into ≤ MAX_TILE_M tiles (bilinear grid over the 4 corners).
 *
 * The painter's algorithm sorts faces by their centroid depth. A 54 m wall's
 * centroid sits at the store's middle, so a short shelf whose centroid happens
 * to be nearer than the wall's could paint over the wall section that is
 * actually in front of it. Tiling makes every centroid describe local depth,
 * which keeps occlusion correct between adjacent fixtures and walls.
 */
export function subdivideFaces(faces: Face[]): Face[] {
  const out: Face[] = [];
  for (const f of faces) {
    if (f.line || f.pts.length !== 4) {
      out.push(f);
      continue;
    }
    const [p0, p1, p2, p3] = f.pts;
    const uLen = Math.max(
      Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z),
      Math.hypot(p2.x - p3.x, p2.y - p3.y, p2.z - p3.z)
    );
    const vLen = Math.max(
      Math.hypot(p3.x - p0.x, p3.y - p0.y, p3.z - p0.z),
      Math.hypot(p2.x - p1.x, p2.y - p1.y, p2.z - p1.z)
    );
    const nu = Math.min(16, Math.max(1, Math.ceil(uLen / MAX_TILE_M)));
    // horizontal solid faces (shelf tops) split finely along their depth: the
    // over-the-wall sliver must not flip visibility per whole tile (dashes)
    let vTile = MAX_TILE_M;
    if (f.layer === undefined || f.layer >= 2) {
      const e1 = { x: p1.x - p0.x, y: p1.y - p0.y, z: p1.z - p0.z };
      const e2 = { x: p2.x - p1.x, y: p2.y - p1.y, z: p2.z - p1.z };
      const nz = e1.x * e2.y - e1.y * e2.x;
      const nLen = Math.hypot(e1.x * e2.x + e1.y * e2.y + e1.z * e2.z, nz) || 1;
      if (Math.abs(nz) / nLen > 0.9) vTile = 0.6;
    }
    const nv = Math.min(16, Math.max(1, Math.ceil(vLen / vTile)));
    if (nu * nv === 1 || nu * nv > MAX_TILES_PER_FACE) {
      out.push(f);
      continue;
    }
    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < nv; j++) {
        const u0 = i / nu;
        const u1 = (i + 1) / nu;
        const v0 = j / nv;
        const v1 = (j + 1) / nv;
        const bil = (u: number, v: number) => lerp3(lerp3(p0, p1, u), lerp3(p3, p2, u), v);
        out.push({ ...f, pts: [bil(u0, v0), bil(u1, v0), bil(u1, v1), bil(u0, v1)] });
      }
    }
  }
  return out;
}

/** Half-width (m) of a polyline wall's footprint — shared by rendering and
 *  picking so a wall is picked exactly where it is drawn. */
export const WALL_HALF_WIDTH = 0.11;

/** All drawable faces for a floor: slab + grid (layer 0), decals (layer 0.5) and extruded elements (layer 2). */
/**
 * Shelf detail level: 'full' paints the board strips/plinth on shelf faces;
 * 'solid' draws plain boxes (silhouette LOD — at far zoom the strips are
 * sub-pixel noise and thousands of band faces cost fill rate for nothing).
 */
export type ShelfDetail = 'full' | 'solid';

/**
 * Camera-distance thresholds (m) for the shelf-detail LOD. The painted bands
 * are ~0.04–0.06 m tall, so past solidBeyond they cover well under a pixel;
 * the ~25% hysteresis band is far wider than one wheel-notch zoom (~8% of
 * dist) or pinch jitter, so a camera resting near the boundary can't flap the
 * scene geometry (each flip rebuilds the scene faces + BSP).
 */
export const SHELF_LOD = { solidBeyond: 45, fullBelow: 34 } as const;

/** Hysteresis switch: go 'solid' past solidBeyond, back to 'full' only below
 *  fullBelow; anywhere in between holds the current level. */
export function shelfDetailForDist(dist: number, current: ShelfDetail): ShelfDetail {
  if (current === 'full' && dist >= SHELF_LOD.solidBeyond) return 'solid';
  if (current === 'solid' && dist <= SHELF_LOD.fullBelow) return 'full';
  return current;
}

export function buildSceneFaces(
  floor: Floor,
  elements: MapElement[],
  theme: MapTheme = MODERN_THEME,
  opts: { shelfDetail?: ShelfDetail } = {}
): Face[] {
  const faces: Face[] = [];
  const w = floor.width_m;
  const h = floor.height_m;

  // floor slab
  faces.push({
    pts: [
      { x: 0, y: 0, z: 0 },
      { x: w, y: 0, z: 0 },
      { x: w, y: h, z: 0 },
      { x: 0, y: h, z: 0 },
    ],
    fill: theme.floorFill,
    layer: 0,
  });
  // 1 m grid — above the floor tiles (they're markings, and their 54 m centroids
  // would otherwise lose the depth race against nearby floor tiles)
  for (let gx = 1; gx < w; gx++) {
    faces.push({
      pts: [{ x: gx, y: 0, z: 0 }, { x: gx, y: h, z: 0 }],
      stroke: theme.gridFill,
      lw: 1,
      layer: 0.25,
      line: true,
    });
  }
  for (let gy = 1; gy < h; gy++) {
    faces.push({
      pts: [{ x: 0, y: gy, z: 0 }, { x: w, y: gy, z: 0 }],
      stroke: theme.gridFill,
      lw: 1,
      layer: 0.25,
      line: true,
    });
  }

  for (const el of elements) {
    const color = scaleColor(el.color || TYPE_COLOR[el.type], theme.fixtureShade);
    if (el.shape === 'rect') {
      const r = el.geom as RectGeom;
      const height = elementHeight(el);
      if (r.w <= 0 || r.h <= 0) continue;
      if (height <= 0.12) {
        faces.push({
          pts: rectCorners(r).map((p) => ({ x: p.x, y: p.y, z: height })),
          fill: color,
          alpha: el.type === 'zone' ? 0.35 : 1,
          layer: 0.5,
        });
      } else if (el.type === 'shelf' && opts.shelfDetail !== 'solid') {
        faces.push(...shelfFaces(rectCorners(r), height, color, shelfLevels(el), theme));
      } else {
        faces.push(...boxFaces(rectCorners(r), height, color, 1, theme));
      }
    } else if (el.shape === 'polygon') {
      const pts = polyPoints(el);
      if (pts.length >= 3) faces.push(...polyPrism(el, pts, elementHeight(el), theme));
    } else if (el.shape === 'polyline') {
      const pts = polyPoints(el);
      if (el.type === 'wall') {
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1];
          const b = pts[i];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len = Math.hypot(dx, dy);
          if (len < 1e-6) continue;
          const nx = (-dy / len) * WALL_HALF_WIDTH;
          const ny = (dx / len) * WALL_HALF_WIDTH;
          const base = [
            { x: a.x + nx, y: a.y + ny },
            { x: b.x + nx, y: b.y + ny },
            { x: b.x - nx, y: b.y - ny },
            { x: a.x - nx, y: a.y - ny },
          ];
          faces.push(...boxFaces(base, elementHeight(el), color, 1, theme));
        }
      } else {
        // aisle / route-like marking: flat ribbon
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1];
          const b = pts[i];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len = Math.hypot(dx, dy);
          if (len < 1e-6) continue;
          const nx = (-dy / len) * 0.2;
          const ny = (dx / len) * 0.2;
          faces.push({
            pts: [
              { x: a.x + nx, y: a.y + ny, z: 0.03 },
              { x: b.x + nx, y: b.y + ny, z: 0.03 },
              { x: b.x - nx, y: b.y - ny, z: 0.03 },
              { x: a.x - nx, y: a.y - ny, z: 0.03 },
            ],
            fill: color,
            alpha: 0.6,
            layer: 0.5,
          });
        }
      }
    } else if (el.shape === 'point') {
      // markers are drawn as billboards in the overlay pass (see renderScene)
    }
  }
  return subdivideFaces(faces);
}


/* ---------------- depth ordering: BSP ---------------- */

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

/* ---------------- edit-mode fixture picking ---------------- */

/** Footprint corners + extrusion height for outline drawing (null for points). */
function elementFootprint(el: MapElement): { base: WorldPt[]; h: number } | null {
  const h = elementHeight(el);
  if (el.shape === 'rect') {
    return { base: rectCorners(el.geom as RectGeom), h: Math.max(h, 0.12) };
  }
  if (el.shape === 'polygon' || el.shape === 'polyline') {
    const pts = polyPoints(el);
    return pts.length >= 2 ? { base: pts, h: Math.max(h, 0.12) } : null;
  }
  return null;
}

/** Convex base polygons the element's 3D body occupies (walls: one per segment). */
function footprintSegments(el: MapElement): WorldPt[][] {
  if (el.shape === 'rect') return [rectCorners(el.geom as RectGeom)];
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
function rayPrismT(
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
      if (on < 0) return null; // parallel and outside this face's slab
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
      const g = el.geom as PointGeom;
      const top = project(cam, w, h, { x: g.x, y: g.y, z: 2.0 });
      if (top && Math.hypot(top.x - sx, top.y - sy) <= 12 && (!best || top.depth < best.t)) {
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

/* ---------------- drawing ---------------- */

export interface Pin3D {
  productId: string;
  x: number;
  y: number;
  color: string;
  label?: string;
  focused?: boolean;
  /** When set, the item is stocked on a shelf: the dot sits on that wall face. */
  ax?: number;
  ay?: number;
  /** Anchor height (m) for the floating label/hit position — the shelf's top board. */
  az?: number;
  /** location id — returned in PinHit for precise hover targeting */
  locId?: string;
}

export interface PinHit {
  productId: string;
  /** location id (when the caller supplied one) — precise hover targeting */
  locId?: string;
  sx: number;
  sy: number;
}

/** Hoverable aisle symbol position (screen px). */
export interface AisleHit {
  elementId: string;
  sx: number;
  sy: number;
}

/** Everything the caller needs for hit-testing after a frame. */
export interface SceneHits {
  pins: PinHit[];
  aisles: AisleHit[];
}

/** Decorative product facing standing on a shelf's wall face. */
export interface StockItem {
  x: number;
  y: number;
  nx: number; // outward normal of the shelf face at this spot
  ny: number;
  color: string;
  /** the searched/selected product — its stack glows and grows slightly */
  focused?: boolean;
  /** the product under the cursor — subtler lift than a search focus */
  hovered?: boolean;
  /** board-top heights (m) the facings stand on — defaults to a fixed 4-level ladder */
  zs?: number[];
  /** facing size (m): height, and length along the shelf */
  h?: number;
  w?: number;
  /** the product's photo (crop-first) — painted on the facing quads */
  photo?: string;
}

/** Eye position of the orbit camera in world space. */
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

/** Vertical product blocks along the shelf faces — makes fixtures look stocked.
 *  No camera culling: the scene BSP orders every block exactly, so back-facing
 *  blocks end up covered by the shelf's own front faces. */
export function stockFaces(items: StockItem[], theme: MapTheme = MODERN_THEME): Face[] {
  const faces: Face[] = [];
  const off = 0.045; // stand slightly proud of the wall
  for (const it of items) {
    const tx = -it.ny;
    const ty = it.nx;
    const ox = it.x + it.nx * off;
    const oy = it.y + it.ny * off;
    // one facing per board level; height/length come from the shelf's item size
    const zs = it.zs ?? [0.28, 0.58, 0.88, 1.18];
    const itemH = it.h ?? 0.24;
    const grow = it.focused ? 1.3 : it.hovered ? 1.12 : 1;
    const halfW = (grow * (it.w ?? 0.2)) / 2; // the searched item reads a touch longer
    for (const z of zs) {
      // a rectangle: half its width either way along the face, from the board up.
      // (Both long edges once took the same side, which collapsed the block to
      // a line on every east- or west-facing shelf.)
      faces.push({
        pts: [
          { x: ox + tx * halfW, y: oy + ty * halfW, z: z + itemH },
          { x: ox - tx * halfW, y: oy - ty * halfW, z: z + itemH },
          { x: ox - tx * halfW, y: oy - ty * halfW, z },
          { x: ox + tx * halfW, y: oy + ty * halfW, z },
        ],
        // focused item: strong glow; hovered: a gentle lift — both so the
        // search result / cursor target pops off the shelf
        fill: it.focused
          ? scaleColor(it.color, 0.35)
          : it.hovered
            ? scaleColor(it.color, 0.62)
            : scaleColor(it.color, 0.92),
        ...(it.photo ? { photo: it.photo } : {}),
      });
    }
  }
  return faces;
}

export interface SceneInput {
  route?: WorldPt[] | null;
  pins?: Pin3D[];
  routeStart?: WorldPt | null;
  labels?: boolean;
  /** Product blocks drawn on the shelf faces (visual stocking). */
  stocking?: StockItem[];
  /** Pre-built static geometry — pass a cached buildSceneFaces result to skip
   *  rebuilding it every frame (camera changes don't affect it). */
  faces?: Face[];
  /** Exact depth ordering: one BSP per draw layer, built by the caller from the
   *  scene + stocking + route faces. When present, the painter sort is skipped. */
  bsp?: LayeredBSP[] | null;
  /** Multi-stop trip: numbered markers drawn in the overlay pass. */
  tripStops?: { productId: string; name: string; point: WorldPt }[];
  /** Visual theme — LIGHT (default) or DARK, following the app appearance. */
  theme?: MapTheme;
  /** Stroke a selection outline around this element's cap (3D selection). */
  selectedId?: string | null;
  /** Stroke a subtler preview outline around this element (hover picking). */
  hoverId?: string | null;
  /** Loaded product photos by url — a face whose `photo` is here (and large
   *  enough, and near-parallelogram on screen) paints the image over its fill. */
  images?: Map<string, HTMLImageElement>;
}

/**
 * Draw one frame. Returns projected pin + aisle-symbol positions for hit-testing.
 * Faces straddling the camera are clipped against the near plane, not skipped;
 * with input.bsp the draw order is the exact BSP back-to-front traversal.
 */
export function renderScene(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  cam: Camera3D,
  floor: Floor,
  elements: MapElement[],
  input: SceneInput & { overlayFaces?: Face[] } = {}
): SceneHits {
  const fov = cam.fov ?? DEFAULT_FOV;
  const theme = input.theme ?? MODERN_THEME;
  interface Draw {
    face: Face;
    spts: { x: number; y: number }[];
    depth: number;
  }
  const projectFace = (face: Face): Draw | null => {
    const cams = face.pts.map((p) => toCamera(cam, p));
    if (cams.every((c) => c.depth < NEAR)) return null;
    let vis = cams;
    if (cams.some((c) => c.depth < NEAR)) vis = clipPolygonNear(cams);
    if (!vis || vis.length < 2) return null;
    const spts = vis.map((c) => camToScreen(c, w, h, fov));
    // screen-space cull: skip the path+fill entirely for faces fully outside
    // the canvas (a zoomed-in big-box scene keeps most of its faces off-screen)
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of spts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    if (maxX < -80 || minX > w + 80 || maxY < -80 || minY > h + 80) return null;
    return { face, spts, depth: vis.reduce((a, c) => a + c.depth, 0) / vis.length };
  };

  const draws: Draw[] = [];
  if (input.bsp) {
    // exact back-to-front order for this camera — nothing disappears, and
    // "which shape is in front" is resolved geometrically, not by heuristic
    const ordered: Face[] = [];
    for (const { node } of input.bsp) traverseFaceBSP(node, cameraEye(cam), ordered);
    for (const face of ordered) {
      const d = projectFace(face);
      if (d) draws.push(d);
    }
  } else {
    // legacy painter path — IMPORTANT: never mutate input.faces, callers cache it
    const all: Face[] = input.faces ? input.faces.slice() : buildSceneFaces(floor, elements, theme);
    if (input.stocking?.length) all.push(...stockFaces(input.stocking, theme));
    if (input.route && input.route.length > 1) all.push(...routeFaces(input.route, theme));
    for (const face of all) {
      const d = projectFace(face);
      if (d) draws.push(d);
    }
    // painter's algorithm: lower layers first, then farthest first within a layer
    draws.sort((a, b) => (a.face.layer ?? 2) - (b.face.layer ?? 2) || b.depth - a.depth);
  }

  // sky → ground backdrop
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, theme.skyTop);
  bg.addColorStop(1, theme.skyBottom);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  ctx.lineJoin = 'round';
  const drawFace = ({ face, spts }: { face: Face; spts: { x: number; y: number }[] }) => {
    ctx.beginPath();
    ctx.moveTo(spts[0].x, spts[0].y);
    for (let i = 1; i < spts.length; i++) ctx.lineTo(spts[i].x, spts[i].y);
    if (face.line) {
      ctx.strokeStyle = face.stroke ?? '#ccc';
      ctx.lineWidth = face.lw ?? 1;
      ctx.stroke();
      return;
    }
    ctx.closePath();
    if (face.fill) {
      ctx.globalAlpha = face.alpha ?? 1;
      ctx.fillStyle = face.fill;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    if (face.stroke) {
      ctx.strokeStyle = face.stroke;
      ctx.lineWidth = face.lw ?? 1;
      ctx.stroke();
    }
    // a facing's product photo, painted into the quad: only once it is big
    // enough to read (≥ 10 px on the short side) and only while the quad is
    // near-parallelogram — at a grazing angle the affine stretch would sit
    // visibly wrong, so the flat fill stands in until the camera is kinder
    const img = face.photo && spts.length === 4 ? input.images?.get(face.photo) : undefined;
    if (img && img.naturalWidth > 0) {
      const minSide = Math.min(
        Math.hypot(spts[1]!.x - spts[0]!.x, spts[1]!.y - spts[0]!.y),
        Math.hypot(spts[3]!.x - spts[0]!.x, spts[3]!.y - spts[0]!.y)
      );
      if (minSide >= 10 && quadSkew(spts) <= 0.25) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(spts[0]!.x, spts[0]!.y);
        for (let i = 1; i < spts.length; i++) ctx.lineTo(spts[i]!.x, spts[i]!.y);
        ctx.closePath();
        ctx.clip();
        const [a, b, c, d2, e, f] = affineFor(spts[0]!, spts[1]!, spts[3]!);
        ctx.transform(a, b, c, d2, e, f);
        ctx.drawImage(img, 0, 0, 1, 1);
        ctx.restore();
      }
    }
  };
  for (const d of draws) drawFace(d);
  // overlay pass (route): always visible, even across shelf blocks
  if (input.overlayFaces?.length) {
    for (const raw of input.overlayFaces) {
      const d = projectFace(raw);
      if (d) {
        if (d.face.fill) d.face = { ...d.face, alpha: Math.min(d.face.alpha ?? 1, 0.9) };
        drawFace(d);
      }
    }
  }

  // markers, labels and hit positions — the screen-space pass both engines share
  return drawOverlay(ctx, w, h, cam, elements, input, theme);
}

/* ---------------- overlay: markers, pins, labels (always on top) ---------------- */

/** Labels have a nominal size of 260 / depth px (clamped to at least 8.5).
 *  Under these nominal sizes there is no room for them: a shelf's name
 *  (written on the floor along it) appears closer than ~36 m, an aisle's
 *  (above its disc) closer than ~58 m. */
const SHELF_LABEL_MIN_PX = 7.2;
const AISLE_LABEL_MIN_PX = 4.5;

/**
 * Everything that sits in screen space over the raster: place markers and
 * aisle discs, trip stops, the route's ends, the element labels (laid out to
 * clear one another), the searched item's name and the selection outline.
 * Returns the pin and aisle-symbol positions for hit-testing.
 *
 * Both 3D engines end here. The classic one paints it straight over its own
 * Canvas2D raster; the WebGL one (threeScene.ts) over a transparent canvas
 * above the WebGL canvas — so taps, hover cards and labels are the same in
 * either.
 */
export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  cam: Camera3D,
  elements: MapElement[],
  input: SceneInput,
  theme: MapTheme
): SceneHits {
  const hits: SceneHits = { pins: [], aisles: [] };
  const pitchSin = Math.sin(cam.pitch);
  // entrance / exit / POI markers: ground disc + tall pole + glyph head —
  // big enough to spot from the default overview angle
  for (const el of elements) {
    if (el.shape !== 'point') continue;
    const g = el.geom as PointGeom;
    const base = project(cam, w, h, { x: g.x, y: g.y, z: 0 });
    const top = project(cam, w, h, { x: g.x, y: g.y, z: el.type === 'entrance' ? 2.7 : 2.0 });
    if (!base || !top) continue;
    const c = el.color || TYPE_COLOR[el.type];
    // common places read as symbols, not words — a matched glyph replaces the
    // name label entirely (see placeSymbols)
    const sym = placeGlyph(el.type, el.label);
    const glyph = sym ?? (el.type === 'entrance' ? '⬆' : el.type === 'exit' ? '⬇' : '★');
    // the entrance is the "you are here" marker — a taller pole and bigger head
    const big = el.type === 'entrance';
    const headR = big ? 14 : 10;
    // ground disc anchors the marker to its spot on the floor
    ctx.beginPath();
    ctx.ellipse(base.x, base.y, big ? 16 : 11, Math.max((big ? 16 : 11) * pitchSin, 2), 0, 0, Math.PI * 2);
    ctx.fillStyle = c;
    ctx.globalAlpha = 0.35;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = c;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(base.x, base.y);
    ctx.lineTo(top.x, top.y);
    ctx.stroke();
    // glyph head with a white ring
    ctx.beginPath();
    ctx.arc(top.x, top.y, headR, 0, Math.PI * 2);
    ctx.fillStyle = c;
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.fillStyle = '#fff';
    // entrance/exit read as crisp drawn arrows; other places keep their glyph
    if (el.type === 'entrance' || el.type === 'exit') {
      const s = headR / 14; // scale the arrow with the head
      ctx.save();
      ctx.translate(top.x, top.y + 0.5);
      if (el.type === 'exit') ctx.rotate(Math.PI);
      ctx.beginPath();
      ctx.moveTo(0, -6 * s);
      ctx.lineTo(5 * s, 1 * s);
      ctx.lineTo(2 * s, 1 * s);
      ctx.lineTo(2 * s, 6 * s);
      ctx.lineTo(-2 * s, 6 * s);
      ctx.lineTo(-2 * s, 1 * s);
      ctx.lineTo(-5 * s, 1 * s);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    } else {
      ctx.font = `700 ${big ? 15 : 11}px ui-sans-serif, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(glyph, top.x, top.y + 0.5);
    }
    if (el.label && !sym && !labelHidden(el)) drawLabel(ctx, top.x + headR + 5, top.y, el.label, 12, true, theme.dark);
  }

  // aisle symbols: floating disc above the aisle's midpoint; hovering it (see
  // AisleHit) shows what's stocked along the aisle
  for (const el of elements) {
    if (el.type !== 'aisle') continue;
    let mid: { x: number; y: number } | null = null;
    if (el.shape === 'polyline') mid = polyMidpoint(polyPoints(el));
    else if (el.shape === 'rect') {
      const r = el.geom as RectGeom;
      mid = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    }
    if (!mid) continue;
    const base = project(cam, w, h, { x: mid.x, y: mid.y, z: 0.1 });
    const top = project(cam, w, h, { x: mid.x, y: mid.y, z: 2.3 });
    if (!base || !top) continue;
    // a floor of numbered aisles drew a chain of plain discs across itself at
    // every zoom — an aisle with no icon only shows its disc once its name
    // would too; iconned aisles keep theirs as wayfinding at any distance
    const aisleHasIcon = !!aisleIcon(el);
    if (!aisleHasIcon && 260 / base.depth < AISLE_LABEL_MIN_PX * 1.4) continue;
    ctx.strokeStyle = 'rgba(93, 110, 100, 0.7)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(base.x, base.y);
    ctx.lineTo(top.x, top.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(top.x, top.y, 11, 0, Math.PI * 2);
    ctx.fillStyle = theme.dark ? '#1c1f23' : '#f4f6f1';
    ctx.fill();
    ctx.strokeStyle = theme.dark ? '#9ba3ad' : '#5d6e64';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = theme.dark ? '#e8eaed' : '#33413a';
    ctx.font = '800 12px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(aisleIcon(el) ?? '≡', top.x, top.y + 0.5);
    hits.aisles.push({ elementId: el.id, sx: top.x, sy: top.y });
    // the name comes in on zooming: from far off a floor of numbered aisles
    // would write them all over one another (the discs stay — they are the hover targets)
    if (el.label && !labelHidden(el) && 260 / base.depth >= AISLE_LABEL_MIN_PX) {
      drawLabel(ctx, top.x, top.y - 17, el.label, 11.5, false, theme.dark);
    }
  }

  // numbered trip stop markers (A1) — drawn above the route discs, each with
  // its item's name so a multi-stop trip reads entirely from the map
  for (const [i, stop] of (input.tripStops ?? []).entries()) {
    const pr = project(cam, w, h, { x: stop.point.x, y: stop.point.y, z: 0.1 });
    if (!pr) continue;
    ctx.beginPath();
    ctx.arc(pr.x, pr.y, 10, 0, Math.PI * 2);
    ctx.fillStyle = '#e4572e';
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = `700 11px 'Inter Variable', 'Inter', ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), pr.x, pr.y + 0.5);
    const name = stop.name.length > 24 ? `${stop.name.slice(0, 23)}…` : stop.name;
    drawLabel(ctx, pr.x + 17, pr.y, `${name}`, 11, false, theme.dark);
  }

  // route endpoint markers
  if (input.route && input.route.length > 1) {
    if (input.routeStart) drawFloorDisc(ctx, cam, w, h, input.routeStart, 0.5, '#2f6f3e', pitchSin);
    const goal = input.route[input.route.length - 1];
    drawFloorDisc(ctx, cam, w, h, goal, 0.5, ROUTE.ribbon, pitchSin);
  }

  // product pins carry no drawn markers in 3D — the item squares on the shelf
  // faces ARE the pins. This pass only keeps taps working and collects the
  // searched item's floating label — it draws AFTER the element labels below,
  // so the one you searched for sits in front of every other label.
  const focusLabels: { x: number; y: number; text: string }[] = [];
  for (const pin of input.pins ?? []) {
    const ax = pin.ax ?? pin.x;
    const ay = pin.ay ?? pin.y;
    const at = project(cam, w, h, { x: ax, y: ay, z: pin.az ?? 1.5 });
    if (!at) continue;
    hits.pins.push({ productId: pin.productId, locId: pin.locId, sx: at.x, sy: at.y });
    if (pin.focused && pin.label) focusLabels.push({ x: at.x, y: at.y - 10, text: pin.label });
  }

  // element labels (zones/shelves/markers) — readable wayfinding
  if (input.labels !== false) {
    const drawnAt = new Map<string, { x: number; y: number }>();
    const drawn: LabelBox[] = []; // what the labels already written take on screen
    for (const el of elements) {
      if (!el.label || labelHidden(el)) continue;
      if (el.shape === 'point') continue; // markers label themselves next to the pole — a second pass would double them
      if (el.type === 'wall') continue; // walls carry no floating labels in the 3D preview
      let c: WorldPt | null = null;
      let topZ = 0;
      let rot = 0;
      // shelf labels lie ON the floor: painted along the shelf's long axis as
      // seen from this camera (flipped so they never read upside-down), at
      // ground level — aisle signage on the tile, not pinned to the cap
      const onFloor = el.type === 'shelf';
      let runPx = 0; // a shelf's length on screen: the room its title has
      if (el.shape === 'rect') {
        const r = el.geom as RectGeom;
        c = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
        topZ = elementHeight(el);
        if (onFloor) {
          const a = (r.rot * Math.PI) / 180;
          const long = r.w >= r.h ? a : a + Math.PI / 2;
          const half = Math.max(r.w, r.h) / 2;
          const p1 = project(cam, w, h, { x: c.x - Math.cos(long) * half, y: c.y - Math.sin(long) * half, z: 0.05 });
          const p2 = project(cam, w, h, { x: c.x + Math.cos(long) * half, y: c.y + Math.sin(long) * half, z: 0.05 });
          if (p1 && p2) {
            rot = Math.atan2(p2.y - p1.y, p2.x - p1.x);
            rot = rot > Math.PI / 2 ? rot - Math.PI : rot < -Math.PI / 2 ? rot + Math.PI : rot;
            runPx = Math.hypot(p2.x - p1.x, p2.y - p1.y);
          }
        }
      } else if (el.shape === 'polygon') {
        const pts = polyPoints(el) as WorldPt[];
        c = pts.reduce((a, p) => ({ x: a.x + p.x / pts.length, y: a.y + p.y / pts.length }), { x: 0, y: 0 });
        topZ = elementHeight(el);
      }
      if (!c) continue;
      const pr = project(cam, w, h, { x: c.x, y: c.y, z: onFloor ? 0.05 : topZ + 0.05 });
      // deep-cull only past 200 — big floors (72×50 m) lost whole sections of
      // labels whenever the camera rotated to the far side
      if (!pr || pr.depth > 200) continue;
      if (pr.x < -40 || pr.x > w + 40 || pr.y < -20 || pr.y > h + 20) continue;
      // a shelf's name is written on the floor along it, and needs the shelf
      // to be wide enough on screen to hold it: from far off a floor of a
      // hundred shelves would pile its names up in the middle. They come in
      // on zooming; the department names (not on the floor) show at any distance.
      if (onFloor && 260 / pr.depth < SHELF_LABEL_MIN_PX) continue;
      // same text projected nearby (e.g. "Aisle 1" on adjacent segments) → draw once
      const key = el.label.trim().toLowerCase();
      const prev = drawnAt.get(key);
      if (prev && Math.hypot(prev.x - pr.x, prev.y - pr.y) < 140) continue;
      drawnAt.set(key, { x: pr.x, y: pr.y });
      let size = Math.max(8.5, Math.min(14, 260 / pr.depth));
      try {
        const m = JSON.parse(el.meta || '{}');
        if (typeof m.labelScale === 'number') size = Math.min(30, size * m.labelScale);
      } catch { /* default size */ }
      // …and only where it fits: a shelf's title has to lie along its shelf and
      // clear what is already written (zones come first in the elements, so an
      // area keeps its name; a title that would write over it comes in on zooming)
      const measured = typeof ctx.measureText === 'function' ? ctx.measureText(el.label)?.width : undefined;
      const textPx = typeof measured === 'number' && measured > 0 ? measured : el.label.length * size * 0.56;
      const box = labelBox(pr.x, pr.y, textPx, size, rot);
      if (!labelClears(box, drawn)) continue;
      if (onFloor && textPx > runPx) continue;
      drawn.push(box);
      drawLabel(ctx, pr.x, pr.y, el.label, size, false, theme.dark, rot);
    }
  }

  // the searched item's name draws after every other label — always on top
  for (const l of focusLabels) drawLabel(ctx, l.x, l.y, l.text, 13, true, theme.dark);

  // 3D selection / hover preview: outline the element's cap so what is (or
  // would be) selected is readable from any angle
  if (input.selectedId || input.hoverId) {
    const id = input.selectedId || input.hoverId;
    const sel = elements.find((el) => el.id === id);
    const fp = sel ? elementFootprint(sel) : null;
    const hoveredOnly = !input.selectedId && input.hoverId === id;
    if (sel && fp) {
      const capPoly = fp.base.map((p) => project(cam, w, h, { x: p.x, y: p.y, z: fp.h }));
      if (capPoly.every((p) => p !== null)) {
        const pts = capPoly.map((p) => ({ x: p!.x, y: p!.y }));
        ctx.beginPath();
        ctx.moveTo(pts[0]!.x, pts[0]!.y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]!.x, pts[i]!.y);
        ctx.closePath();
        if (!hoveredOnly) {
          ctx.fillStyle = 'rgba(228, 87, 46, 0.10)';
          ctx.fill();
        }
        ctx.strokeStyle = hoveredOnly ? 'rgba(228, 87, 46, 0.65)' : '#e4572e';
        ctx.lineWidth = hoveredOnly ? 1.8 : 2.5;
        if (!hoveredOnly) ctx.setLineDash([7, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    } else if (sel?.shape === 'point') {
      const g = sel.geom as PointGeom;
      const pr = project(cam, w, h, { x: g.x, y: g.y, z: 1.0 });
      if (pr) {
        ctx.beginPath();
        ctx.arc(pr.x, pr.y, hoveredOnly ? 12 : 15, 0, Math.PI * 2);
        ctx.strokeStyle = hoveredOnly ? 'rgba(228, 87, 46, 0.65)' : '#e4572e';
        ctx.lineWidth = hoveredOnly ? 1.8 : 2.5;
        if (!hoveredOnly) ctx.setLineDash([7, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }

  return hits;
}


function drawFloorDisc(
  ctx: CanvasRenderingContext2D,
  cam: Camera3D,
  w: number,
  h: number,
  at: WorldPt,
  rM: number,
  color: string,
  pitchSin: number
) {
  const c = project(cam, w, h, { x: at.x, y: at.y, z: 0 });
  const edge = project(cam, w, h, { x: at.x + rM, y: at.y, z: 0 });
  if (!c || !edge) return;
  const rx = Math.abs(edge.x - c.x);
  ctx.beginPath();
  ctx.ellipse(c.x, c.y, rx, Math.max(rx * pitchSin, 1), 0, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.9;
  ctx.fill();
  ctx.globalAlpha = 1;
}

/** A label's footprint on screen: the box round its text, turned as it is drawn. */
export interface LabelBox { x0: number; y0: number; x1: number; y1: number }

export function labelBox(x: number, y: number, w: number, h: number, rot = 0): LabelBox {
  const c = Math.abs(Math.cos(rot));
  const s = Math.abs(Math.sin(rot));
  const hw = (w * c + h * s) / 2;
  const hh = (w * s + h * c) / 2;
  return { x0: x - hw, y0: y - hh, x1: x + hw, y1: y + hh };
}

/** Whether `box` clears every label already laid down (a hair apart is enough). */
export function labelClears(box: LabelBox, drawn: LabelBox[], pad = 2): boolean {
  return !drawn.some((b) => box.x0 < b.x1 + pad && box.x1 > b.x0 - pad && box.y0 < b.y1 + pad && box.y1 > b.y0 - pad);
}

/**
 * Whether a shelf's title is written along its shelf. The shelf has to be long
 * enough on screen to hold its name (`runPx`), and the name has to clear every
 * label already laid down. Without this a floor of narrow shelves — the two
 * runs of one gondola, titles longer than their shelf — wrote its names over
 * each other; the ones that do not fit come in on zooming.
 */
export function shelfTitleFits(textPx: number, runPx: number, box: LabelBox, drawn: LabelBox[]): boolean {
  return textPx <= runPx && labelClears(box, drawn);
}

function drawLabel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  size: number,
  bold = false,
  dark = false,
  /** Screen-space rotation (rad) — floor-plane labels turn with their shelf. */
  rot = 0
) {
  ctx.save();
  if (rot) {
    ctx.translate(x, y);
    ctx.rotate(rot);
    x = 0;
    y = 0;
  }
  ctx.font = `${bold ? '700 ' : ''}${size}px 'Allo', 'Inter Variable', 'Inter', ui-sans-serif, system-ui, -apple-system, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = Math.max(2.5, size / 4);
  ctx.strokeStyle = dark ? 'rgba(19, 21, 24, 0.8)' : 'rgba(255,255,255,0.85)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = dark ? '#e8eaed' : '#333a33';
  ctx.fillText(text, x, y);
  ctx.restore();
}
