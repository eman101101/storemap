/**
 * Building the faces of a floor from its elements: how tall each kind of
 * element stands, and the shelf boards painted on them.
 */
import { type Face, boxFaces, shelfFaces } from './faces';
import { MODERN_THEME, type MapTheme, TYPE_COLOR, scaleColor } from './mapColors';
import { type WorldPt, polyPoints, rectCorners } from './geometry';
import { MAX_SHELF_HEIGHT, MIN_SHELF_HEIGHT, shelfLevels } from './shelfLayout';
import { type Floor, type MapElement, metaOf, metaNumber } from '../types';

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
  const v = metaNumber(metaOf(el), 'height');
  if (v !== undefined) return Math.min(MAX_SHELF_HEIGHT, Math.max(MIN_SHELF_HEIGHT, v));
  return TYPE_HEIGHT[el.type] ?? 0; // the type default
}

function polyPrism(el: MapElement, pts: WorldPt[], height: number, theme: MapTheme = MODERN_THEME): Face[] {
  const base = scaleColor(el.color || TYPE_COLOR[el.type], theme.fixtureShade);
  if (height <= 0.12) {
    // flat decal (zone tint), see-through, a little above the floor
    return [{ pts: pts.map((p) => ({ x: p.x, y: p.y, z: height })), fill: base, alpha: 0.35 }];
  }
  return boxFaces(pts, height, base, 1, theme);
}

/** Half-width (m) of a polyline wall's footprint — shared by rendering and
 *  picking so a wall is picked exactly where it is drawn. */

export const WALL_HALF_WIDTH = 0.11;

/**
 * The floor slab and the 1 m grid on it. A layer of their own: nothing here
 * changes while the store's fixtures are moved about.
 */
export function groundFaces(floor: Floor, theme: MapTheme = MODERN_THEME): Face[] {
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
  });
  // 1 m grid — above the floor tiles (they're markings, and their 54 m centroids
  // would otherwise lose the depth race against nearby floor tiles)
  for (let gx = 1; gx < w; gx++) {
    faces.push({
      pts: [{ x: gx, y: 0, z: 0 }, { x: gx, y: h, z: 0 }],
      stroke: theme.gridFill,
      lw: 1,
      line: true,
    });
  }
  for (let gy = 1; gy < h; gy++) {
    faces.push({
      pts: [{ x: 0, y: gy, z: 0 }, { x: w, y: gy, z: 0 }],
      stroke: theme.gridFill,
      lw: 1,
      line: true,
    });
  }
  return faces;
}

/**
 * What one element is drawn as, in lists of faces. A shelf, a box or a marking
 * is one list; a line of wall or of aisle is one a segment. Each list is put
 * on the GPU on its own, so moving one shelf across the floor costs that
 * shelf, and a long wall is skipped a segment at a time when it is off-screen.
 *
 * A shelf always carries its painted boards, however far away it is seen from.
 */
export function fixtureParts(el: MapElement, theme: MapTheme = MODERN_THEME): [string, Face[]][] {
  const color = scaleColor(el.color || TYPE_COLOR[el.type], theme.fixtureShade);
  if (el.shape === 'rect') {
    const r = el.geom;
    const height = elementHeight(el);
    if (r.w <= 0 || r.h <= 0) return [];
    if (height <= 0.12) {
      return [[el.id, [{
        pts: rectCorners(r).map((p) => ({ x: p.x, y: p.y, z: height })),
        fill: color,
        alpha: el.type === 'zone' ? 0.35 : 1,
      }]]];
    }
    const base = rectCorners(r);
    return [[el.id, el.type === 'shelf' ? shelfFaces(base, height, color, shelfLevels(el), theme) : boxFaces(base, height, color, 1, theme)]];
  }
  if (el.shape === 'polygon') {
    const pts = polyPoints(el);
    return pts.length >= 3 ? [[el.id, polyPrism(el, pts, elementHeight(el), theme)]] : [];
  }
  if (el.shape === 'polyline') {
    const pts = polyPoints(el);
    const parts: [string, Face[]][] = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) continue;
      const nx = (-dy / len) * (el.type === 'wall' ? WALL_HALF_WIDTH : 0.2);
      const ny = (dx / len) * (el.type === 'wall' ? WALL_HALF_WIDTH : 0.2);
      if (el.type === 'wall') {
        parts.push([`${el.id}#${i}`, boxFaces([
          { x: a.x + nx, y: a.y + ny },
          { x: b.x + nx, y: b.y + ny },
          { x: b.x - nx, y: b.y - ny },
          { x: a.x - nx, y: a.y - ny },
        ], elementHeight(el), color, 1, theme)]);
      } else {
        // aisle / route-like marking: a flat ribbon, see-through
        parts.push([`${el.id}#${i}`, [{
          pts: [
            { x: a.x + nx, y: a.y + ny, z: 0.03 },
            { x: b.x + nx, y: b.y + ny, z: 0.03 },
            { x: b.x - nx, y: b.y - ny, z: 0.03 },
            { x: a.x - nx, y: a.y - ny, z: 0.03 },
          ],
          fill: color,
          alpha: 0.6,
        }]]);
      }
    }
    return parts;
  }
  return []; // a point marker is drawn as a billboard in the overlay (drawOverlay)
}
