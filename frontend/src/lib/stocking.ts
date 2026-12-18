/**
 * What stands on a floor's shelves in 3D: a facing per pinned product, one on
 * every board, painted with the product's photo. Pure, and apart from Map3D
 * so the rule that cuts it back can be tested on its own.
 *
 * Big floors are cut back. Thousands of facings and their photos cost more
 * than a shopper's device can be relied on to spend — faces to build, photos
 * to fetch and to scale — so past HEAVY_PINS pinned items a floor stocks only
 * the searched item's neighbourhood, and nothing at all until something is
 * searched. The floor reads clean, and the "found it" moment keeps its
 * glowing shelves.
 *
 * `fullStocking` lifts that: the experimental switch on the 3D map that stocks
 * every shelf of every store, to see what the whole thing costs.
 *
 * All of it is off for now — `SHELF_STOCKING`, below.
 */
import type { MapElement } from '../types';
import { metaOf } from '../types';
import type { StockItem } from './faces';
import { shelfAnchor } from './geometry';
import { productPhoto } from './productPhoto';
import { scaleColor } from './mapColors';
import { shelfBoardZs, shelfItemSize, shelfRunLength } from './shelfLayout';

/** Pinned items past this many on one floor: the stocking is cut back. */
export const HEAVY_PINS = 500;
/** Radius (m) of the "local area" a heavy floor stocks around a searched item
 *  — about its gondola pair and the neighbouring shelves. */
export const FOCUS_AREA_M = 10;

/** A12: whether a 3D map stands products on its shelves at all. Off for now —
 *  from a shopper's distance a store's worth of photos along its shelves reads
 *  as noise, and the shelves read better bare — and on again from here alone:
 *  every 3D map takes its default from it, and a big store's Photos switch
 *  comes back with it. */
export const SHELF_STOCKING = false;

/** A product pin as the 3D map takes it: where it stands, and enough of its product to draw it. */
export interface Pin {
  location: { id: string; x: number; y: number; product_id: string; meta?: string };
  product: {
    name: string;
    category_name?: string | null;
    category_color?: string | null;
    /** photos, when the caller carries them — the stocking facings paint the
     *  cropped one (see productPhoto) */
    image_url?: string | null;
    image_crop_url?: string | null;
  };
}

/** What the stocking is drawn around: the searched item (one pin, or a whole group), and the pin under the cursor. */
export interface StockingFocus {
  focusPinId?: string | null;
  focusPinIds?: string[] | null;
  hoverLoc: string | null;
}

/** Whether a floor's stocking is cut back to the searched item's neighbourhood. */
export function stockingIsHeavy(pinCount: number, showItems: boolean, fullStocking: boolean): boolean {
  return !showItems || (pinCount > HEAVY_PINS && !fullStocking);
}

/**
 * The facings of a floor: every pinned item that stands against a shelf (a
 * pin farther than shelfAnchor's reach from any shelf has none). `heavy` keeps
 * only the focused pins' neighbourhood — one board each, so the scene stays
 * light — and nothing when nothing is focused.
 */
export function buildStocking(stockPins: Pin[], elements: MapElement[], focus: StockingFocus, heavy: boolean): StockItem[] {
  const focusSet = focus.focusPinIds?.length ? new Set(focus.focusPinIds) : null;
  const isFocus = (id: string) => id === focus.focusPinId || (focusSet?.has(id) ?? false);
  let inArea = (_x: number, _y: number): boolean => true;
  if (heavy) {
    const focusPts = stockPins.filter((p) => isFocus(p.location.id));
    if (!focusPts.length) return [];
    inArea = (x, y) => focusPts.some((p) => Math.hypot(p.location.x - x, p.location.y - y) <= FOCUS_AREA_M);
  }
  // one facing per pin keeps the heavy scene light (full stacks otherwise)
  return stockPins
    .filter((p) => inArea(p.location.x, p.location.y))
    .map((p): StockItem | null => {
      const a = shelfAnchor({ x: p.location.x, y: p.location.y }, elements);
      if (!a) return null;
      const size = shelfItemSize(a.el);
      // per-pin marker size from the editor's "Size on map" (meta.pinW/pinH)
      // wins over the shelf-wide drawn size — visible in 3D like in 2D
      const pm = metaOf(p.location);
      const pinSize = typeof pm.pinW === 'number' && typeof pm.pinH === 'number' ? { w: pm.pinW, h: pm.pinH } : null;
      // facing runs scale with the shelf: a 19 m gondola carries wider
      // items than a 2 m checkout counter (clamped to stay sensible)
      const run = shelfRunLength(a.el);
      const scaleW = Math.max(0.9, Math.min(2.4, run / 12));
      const zs = shelfBoardZs(a.el);
      return {
        x: a.x,
        y: a.y,
        nx: a.nx,
        ny: a.ny,
        color: scaleColor(p.product.category_color || '#2f6f3e', 0.88 + (((p.location.x * 7 + p.location.y * 13) % 5) * 0.06)),
        focused: isFocus(p.location.id),
        hovered: p.location.id === focus.hoverLoc,
        zs: heavy ? [zs[Math.floor(zs.length / 2)] ?? zs[0]!] : zs,
        h: pinSize?.h ?? size.h,
        w: pinSize ? pinSize.w : size.w * scaleW,
        photo: productPhoto(p.product) || undefined,
        shelf: a.el.id,
      };
    })
    .filter((s): s is StockItem => s !== null);
}

/**
 * Whether two stockings are the same facing for facing: where each stands, how
 * it is sized and painted, and whether it is hovered or focused. The map keeps
 * a shelf's faces while its facings are the same as last time, so this is what
 * lets a hover cost the one shelf the cursor is on.
 */
export function sameStocking(a: StockItem[], b: StockItem[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((it, i) => {
    const o = b[i]!;
    const zs = it.zs;
    const ozs = o.zs;
    return (
      it === o ||
      (it.x === o.x &&
        it.y === o.y &&
        it.nx === o.nx &&
        it.ny === o.ny &&
        it.color === o.color &&
        it.photo === o.photo &&
        it.h === o.h &&
        it.w === o.w &&
        !!it.focused === !!o.focused &&
        !!it.hovered === !!o.hovered &&
        zs?.length === ozs?.length &&
        (zs === undefined || zs.every((z, j) => z === ozs![j])))
    );
  });
}
