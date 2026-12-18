/**
 * Department labels for general-area mapping: heavy floors hide their item
 * pins (groups view) and label each shelf with the department it carries
 * instead. A shelf's department is its seeded meta.department when present,
 * otherwise the dominant category among the items pinned to it — so every
 * store gets area labels without any seeding contract.
 */
import type { MapElement } from '../types';
import { metaOf } from '../types';

/** What a department needs of a pin: where it stands, and its category. The
 *  map's own pins have all of this and more; so has the sparer pin the 3D
 *  map is stocked from. */
export interface DepartmentPin {
  location: { id: string; x: number; y: number };
  product: { category_name?: string | null };
}

/** Which shelf a pin belongs to: the pin's stamped owner when available,
 *  else point-in-rect containment (rotation aware, same tolerance as the
 *  shelf editor's 0.35 m). */
export function shelfDepartments(elements: MapElement[], pins: DepartmentPin[], ownerOfPin?: (locationId: string) => string | null): Map<string, string> {
  // fast path: every shelf already carries a seeded department — no need to
  // walk pins at all (Grand Mart scale: 3000 pins × 400 shelves of point-in-
  // rect tests would be pure waste)
  const allStamped = elements.every((el) => {
    if (el.type !== 'shelf' || el.shape !== 'rect') return true;
    const dept = metaOf(el).department;
    return typeof dept === 'string' && !!dept.trim();
  });
  const out = new Map<string, string>();
  if (allStamped) {
    for (const el of elements) {
      if (el.type !== 'shelf' || el.shape !== 'rect') continue;
      const dept = metaOf(el).department;
      if (typeof dept === 'string' && dept.trim()) out.set(el.id, dept.trim());
    }
    return out;
  }
  const byShelf = new Map<string, Map<string, number>>(); // shelfId → category → count
  const push = (shelfId: string, cat: string) => {
    const m = byShelf.get(shelfId) ?? new Map<string, number>();
    m.set(cat, (m.get(cat) ?? 0) + 1);
    byShelf.set(shelfId, m);
  };
  for (const { location, product } of pins) {
    const owner = ownerOfPin?.(location.id) ?? shelfAtPoint(location.x, location.y, elements);
    if (!owner) continue;
    const cat = (product.category_name ?? '').trim();
    if (cat) push(owner, cat);
  }
  for (const el of elements) {
    if (el.type !== 'shelf' || el.shape !== 'rect') continue;
    // a seeded department wins outright; derived dominant category otherwise
    const stamped = metaOf(el).department;
    const seeded = typeof stamped === 'string' ? stamped.trim() : '';
    if (seeded) { out.set(el.id, seeded); continue; }
    const counts = byShelf.get(el.id);
    if (!counts?.size) continue;
    let best = '';
    let bestN = 0;
    for (const [cat, n] of counts) {
      if (n > bestN) { best = cat; bestN = n; }
    }
    if (best) out.set(el.id, best);
  }
  return out;
}

/** Which rect shelf contains this world point (rotation aware)? Null when
 *  the point sits outside every shelf. Exported for focus/search flows that
 *  need to resolve a facing to its group's shelf. */
export function shelfContaining(x: number, y: number, elements: MapElement[]): string | null {
  return shelfAtPoint(x, y, elements);
}

function shelfAtPoint(x: number, y: number, elements: MapElement[]): string | null {
  let best: string | null = null;
  let bestD = Infinity;
  for (const el of elements) {
    if (el.type !== 'shelf' || el.shape !== 'rect') continue;
    const r = el.geom;
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    const a = (-(r.rot ?? 0) * Math.PI) / 180;
    const lx = r.w / 2 + (x - cx) * Math.cos(a) - (y - cy) * Math.sin(a);
    const ly = r.h / 2 + (x - cx) * Math.sin(a) + (y - cy) * Math.cos(a);
    if (lx < -0.35 || lx > r.w + 0.35 || ly < -0.35 || ly > r.h + 0.35) continue;
    const d = Math.max(-Math.min(lx, r.w - lx), -Math.min(ly, r.h - ly), 0);
    if (d < bestD) { bestD = d; best = el.id; }
  }
  return best;
}
