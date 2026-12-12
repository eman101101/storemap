/**
 * Faces — the flat quads a floor is built from (shelves, walls, the route
 * ribbon, stocked items) — and their shading. threeScene.ts draws them,
 * already coloured, as merged meshes on WebGL.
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
  /** Below 1 the face is see-through: a flat marking on the floor. */
  alpha?: number;
  line?: boolean; // draw as polyline instead of polygon
  /** A product photo painted over the fill (a facing on a shelf edge). The
   *  photo is read from a page of them the facings share (threeScene.ts);
   *  until it has arrived the facing shows its fill. */
  photo?: string;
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
  // The walls stop 1 mm BELOW the cap, and the cap keeps the FULL footprint:
  // a cap that merely touched the walls' top edges would share a plane with
  // them, and the depth buffer would let the two flicker for it. A
  // millimetre apart they never do — and the full-size cap just overhangs the
  // walls by that invisible millimetre (an inset cap would show a seam).
  const WALL_SHORT_M = 0.001;
  const t = base.map((p) => ({ x: p.x, y: p.y, z: height }));
  const wt = base.map((p) => ({ x: p.x, y: p.y, z: height - WALL_SHORT_M }));
  const b = base.map((p) => ({ x: p.x, y: p.y, z: 0 }));
  const faces: Face[] = [];
  // top face (normal up) — deliberately much brighter than any side (≈1.18×):
  // at overview zoom the top is only a few pixels tall, so it needs strong
  // value separation from the front face to read as a surface. No outline —
  // it would read as a grid line across the top.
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

/** Painted strips stand this far off the side plane (m), so they never share
 *  a depth with the face they sit on and flicker against it — the same trick
 *  as the stocking facings' 0.045 m stand-off. */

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
    });
  }
  return faces;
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
  /** the shelf the facing stands against: what the map keeps a shelf's faces together by */
  shelf?: string;
}

/** Vertical product blocks along the shelf faces — makes fixtures look stocked.
 *  They stand 4.5 cm proud of the shelf they lean on, and the depth buffer
 *  hides the ones behind it; no face is culled for which way it is wound. */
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
