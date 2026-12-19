/**
 * Aisle & shelf affordances shared by the 2D and 3D views: where an aisle's
 * label / symbol sits, and what "is in the aisle / on the shelf" — the
 * products pinned within arm's reach. Pure functions, trivially testable.
 */
import type { MapElement, RectGeom } from '../types';
import { distToPolyline, elementContains, polyPoints, type WorldPt } from './geometry';
import { worldToShelfLocal } from './shelfLayout';
import { placeGlyph } from './placeSymbols';
import { metaOf } from '../types';
import { LABEL_ZOOM } from './labelZoom';

/** The icon an aisle shows: the editor's own choice (meta.icon) first, then a
 *  glyph its label matches ("Dairy" → 🥛), else null — the plain ≡ disc. One
 *  rule for the 2D label, the 3D disc, the hover card and the search rows. */
export function aisleIcon(aisle: MapElement): string | null {
  const icon = metaOf(aisle).icon;
  if (typeof icon === 'string' && icon.trim()) return icon.trim();
  return placeGlyph('aisle', aisle.label);
}

/** An aisle's number, when its name is one ("Aisle 34" → "34"): the head of
 *  its sign. A name that is not a number has none. */
export function aisleNumber(label: string): string | null {
  const m = /^\s*(?:aisle|row)?\s*(-?\d+[a-z]?)\s*$/i.exec(label);
  return m ? m[1]! : null;
}

/** How far from an aisle's line a shelf still lines it — half a shopper's aisle. */
export const AISLE_LINING_M = 2.0;

/** The shelves that line an aisle: within reach of its line, or inside it
 *  where it is drawn as a strip. One rule for the search's aisle rows and for
 *  the aisle's sign. */
export function aisleLining(aisle: MapElement, shelves: MapElement[]): MapElement[] {
  const centre = (s: MapElement): WorldPt => {
    const r = s.geom as RectGeom;
    return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  };
  if (aisle.shape === 'polyline') {
    const line = polyPoints(aisle);
    return shelves.filter((s) => {
      if (s.shape !== 'rect') return false;
      const r = s.geom as RectGeom;
      return distToPolyline(centre(s), line) <= AISLE_LINING_M + Math.min(r.w, r.h) / 2;
    });
  }
  return aisle.shape === 'rect' ? shelves.filter((s) => s.shape === 'rect' && elementContains(aisle, centre(s), 0)) : [];
}

/** What an aisle's sign says. */
export interface AisleSign {
  /** the aisle's number where its name is one, else its name as it is written */
  head: string;
  /** what the aisle holds: the departments of the shelves that line it, the
   *  one with the most shelves first */
  categories: string[];
}

/** A sign is read from the far end of the aisle: this many characters, and
 *  never more than three departments. */
export const SIGN_CHARS = 26;
const SIGN_DEPARTMENTS = 3;
// A13: from how many pixels to a metre of floor an aisle is signed with what
// it holds — the zoom alone decides, never how the map is turned — is the
// labels-by-zoom rule (A16, lib/labelZoom.ts), shared with the 2D map.

/** A16: is an aisle's SIGN on the 2D map at this zoom? Past the zoom that
 *  signs an aisle, it still has to have room: the strip has to be long enough
 *  on screen to hold the whole of it. One rule for the map's own drawing and
 *  for the department badges, which stand aside where a sign says their word. */
export function aisleSigned(aisle: MapElement, sign: AisleSign | null | undefined, scale: number, px: number): boolean {
  if (!sign || !sign.categories.length || scale < LABEL_ZOOM.signs || aisle.shape !== 'polyline') return false;
  const pts = polyPoints(aisle);
  if (pts.length < 2) return false;
  let runPx = 0;
  for (let i = 1; i < pts.length; i++) runPx += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
  runPx *= scale;
  const text = sign.head.length + sign.categories.join(' · ').length + 3; // the head, " · ", and what it holds
  return text * 0.62 * px <= runPx * 0.92;
}

/** A department as a sign writes it: the first of the names it goes by
 *  together — "Breakfast & Coffee" is "Breakfast". */
export function signWord(department: string): string {
  return department.split(/\s*&\s*/)[0]!.trim() || department.trim();
}

/**
 * An aisle's sign (A13): its number, and what it holds — the departments of
 * the shelves that line it, those with the most shelves first, as many as a
 * sign has room for. `deptOf` is each shelf's department (departments.ts).
 * Null for an aisle with nothing to its name.
 */
export function aisleSign(aisle: MapElement, shelves: MapElement[], deptOf: Map<string, string>): AisleSign | null {
  const label = aisle.label.trim();
  const head = aisleNumber(label) ?? label;
  if (!head) return null;
  const tally = new Map<string, { shelves: number; first: number }>();
  aisleLining(aisle, shelves).forEach((s, i) => {
    const dept = deptOf.get(s.id);
    if (!dept) return;
    const t = tally.get(dept) ?? { shelves: 0, first: i };
    t.shelves++;
    tally.set(dept, t);
  });
  const held = [...tally]
    .sort((a, b) => b[1].shelves - a[1].shelves || a[1].first - b[1].first)
    .map(([dept]) => signWord(dept));
  const categories: string[] = [];
  for (const word of new Set(held)) {
    if (categories.length >= SIGN_DEPARTMENTS) break;
    // the first department is always named, however long; the rest while the sign has room
    if (categories.length && `${head} · ${[...categories, word].join(' · ')}`.length > SIGN_CHARS) break;
    categories.push(word);
  }
  return { head, categories };
}

/** What the aisle tools need to know about a pin: where it stands, and what it is. */
export interface AislePin {
  location: { x: number; y: number };
  product: { name: string; category_name?: string | null; category_color?: string | null };
}

export interface AisleContents {
  /** categories touching the aisle, biggest first */
  categories: { name: string; color: string; count: number }[];
  /** total pinned products within reach of the aisle */
  count: number;
  /** a few example product names (biggest categories first) */
  examples: string[];
}

/** How far from the aisle path a pin still counts as "in" it — a 1.5 m aisle
 *  plus the shopper's reach on either side. */
export const AISLE_REACH_M = 2.0;

/**
 * Products pinned within AISLE_REACH_M of the aisle's path, grouped by
 * category. `pins` should be every pin on the floor, not the search filter.
 */
export function aisleContents(aisle: MapElement, pins: AislePin[], reach = AISLE_REACH_M): AisleContents {
  if (aisle.shape === 'polyline') {
    const pts = polyPoints(aisle);
    return collectContents(pins, (pin) => distToPolyline({ x: pin.location.x, y: pin.location.y }, pts) <= reach);
  }
  if (aisle.shape === 'rect') {
    const r = aisle.geom;
    return collectContents(pins, (pin) => distToRect({ x: pin.location.x, y: pin.location.y }, r) <= reach);
  }
  return { categories: [], count: 0, examples: [] };
}

/** Distance from a point to a rect (0 inside), in the rect's rotated frame. */
function distToRect(p: WorldPt, r: RectGeom): number {
  const local = worldToShelfLocal(r, p);
  const dx = Math.max(0, Math.max(-local.x, local.x - r.w));
  const dy = Math.max(0, Math.max(-local.y, local.y - r.h));
  return Math.hypot(dx, dy);
}

/** Pins sitting on a rect shelf count from its edge by this much — the same
 *  tolerance the planogram (ShelfDetail) uses for "on this shelf". */
export const SHELF_TOL_M = 0.35;

/** Products pinned on a shelf (within SHELF_TOL_M of its footprint, rotation
 *  aware), grouped by category — the shelf-hover hover card's data. `side`
 *  narrows it to one face of the shelf (aisles stock both). */
export function shelfContents(
  shelf: MapElement,
  pins: AislePin[],
  tol = SHELF_TOL_M,
  side?: 'front' | 'back'
): AisleContents {
  if (shelf.shape !== 'rect') return { categories: [], count: 0, examples: [] };
  const r = shelf.geom;
  return collectContents(pins, (pin) => {
    const local = worldToShelfLocal(r, pin.location);
    const inside = local.x >= -tol && local.x <= r.w + tol && local.y >= -tol && local.y <= r.h + tol;
    if (!inside || !side) return inside;
    return side === 'front' ? local.y <= r.h / 2 : local.y > r.h / 2;
  });
}

/** Shared accumulator: filter pins, group by category (biggest first). */
function collectContents(pins: AislePin[], include: (pin: AislePin) => boolean): AisleContents {
  const byCat = new Map<string, { color: string; count: number }>();
  const examples: string[] = [];
  let count = 0;
  for (const pin of pins) {
    if (!include(pin)) continue;
    count++;
    const name = pin.product.category_name?.trim() || 'Other';
    const color = pin.product.category_color || '#5b6b5f';
    const entry = byCat.get(name) ?? { color, count: 0 };
    entry.count++;
    byCat.set(name, entry);
    if (examples.length < 6) examples.push(pin.product.name);
  }
  return {
    categories: [...byCat.entries()]
      .map(([name, { color, count: c }]) => ({ name, color, count: c }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    count,
    examples,
  };
}
