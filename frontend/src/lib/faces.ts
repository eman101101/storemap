/**
 * Faces — the flat quads a floor is built from (shelves, walls, the route
 * ribbon, stocked items) — and their shading. Both engines draw these: the
 * classic renderer projects them, the WebGL one (threeScene.ts) merges them.
 */
import { type V3 } from './camera3d';
import { MODERN_THEME, type MapTheme, scaleColor } from './mapColors';
import { type WorldPt } from './geometry';
import { MIN_SHELF_HEIGHT, boardGeometry } from './shelfLayout';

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

const ROUTE_COLOR = '#e4572e';

export const ROUTE = { ribbon: ROUTE_COLOR, width: 0.45, z: 0.07 };

/** Ribbon quads hugging the floor along a route polyline.
 *  Retro adds a glossy highlight strip and dashed centerline above the base. */

export function routeFaces(route: WorldPt[]): Face[] {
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

/** Long faces break centroid-depth sorting — tile any quad whose edges exceed this. */

export const MAX_TILE_M = 4;

const MAX_TILES_PER_FACE = 128;

export const lerp3 = (p: V3, q: V3, t: number): V3 => ({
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

/** Vertical product blocks along the shelf faces — makes fixtures look stocked.
 *  No camera culling: the scene BSP orders every block exactly, so back-facing
 *  blocks end up covered by the shelf's own front faces. */
export function stockFaces(items: StockItem[]): Face[] {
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
