/**
 * Aisle & shelf affordances shared by the 2D and 3D views: where an aisle's
 * label / symbol sits, and what "is in the aisle / on the shelf" — the
 * products pinned within arm's reach. Pure functions, trivially testable.
 */
import type { MapElement, RectGeom } from '../types';
import { distToPolyline, polyPoints, type WorldPt } from './geometry';
import { worldToShelfLocal } from './shelfLayout';
import { placeGlyph } from './placeSymbols';
import { metaOf } from '../types';

/** The icon an aisle shows: the editor's own choice (meta.icon) first, then a
 *  glyph its label matches ("Dairy" → 🥛), else null — the plain ≡ disc. One
 *  rule for the 2D label, the 3D disc, the hover card and the search rows. */
export function aisleIcon(aisle: MapElement): string | null {
  const icon = metaOf(aisle).icon;
  if (typeof icon === 'string' && icon.trim()) return icon.trim();
  return placeGlyph('aisle', aisle.label);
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
