/**
 * Building the faces of a floor from its elements: how tall each kind of
 * element stands, and how much shelf detail a distance is worth.
 */
import { type Face, boxFaces, shelfFaces, subdivideFaces } from './faces';
import { MODERN_THEME, type MapTheme, TYPE_COLOR, scaleColor } from './mapColors';
import { type WorldPt, polyPoints, rectCorners } from './geometry';
import { MAX_SHELF_HEIGHT, MIN_SHELF_HEIGHT, shelfLevels } from './shelfLayout';
import { type Floor, type MapElement, metaOf } from '../types';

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
  const v = Number(metaOf(el).height);
  if (Number.isFinite(v)) return Math.min(MAX_SHELF_HEIGHT, Math.max(MIN_SHELF_HEIGHT, v));
  return TYPE_HEIGHT[el.type] ?? 0; // the type default
}

function polyPrism(el: MapElement, pts: WorldPt[], height: number, theme: MapTheme = MODERN_THEME): Face[] {
  const base = scaleColor(el.color || TYPE_COLOR[el.type], theme.fixtureShade);
  if (height <= 0.12) {
    // flat decal (zone tint) — above the floor tiles so tiling can't cover it
    return [{ pts: pts.map((p) => ({ x: p.x, y: p.y, z: height })), fill: base, alpha: 0.35, layer: 0.5 }];
  }
  return boxFaces(pts, height, base, 1, theme);
}

/** Half-width (m) of a polyline wall's footprint — shared by rendering and
 *  picking so a wall is picked exactly where it is drawn. */

export const WALL_HALF_WIDTH = 0.11;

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

/** All drawable faces for a floor: slab + grid (layer 0), decals (layer 0.5) and extruded elements (layer 2). */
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
      const r = el.geom;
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
