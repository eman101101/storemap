/**
 * Shelf layout computation: turns a shelf map element plus the product pins
 * inside it into a planogram model — bays along the shelf, levels front-to-top,
 * and each product's facing position. Pure functions so they are trivially
 * testable and shared by the viewer and the editor.
 */
import type { MapElement, Product, ProductLocation, RectGeom } from '../types';
import type { WorldPt } from './geometry';
import { metaOf, asNumber, metaNumber } from '../types';

export interface ShelfPin {
  location: ProductLocation;
  product: Product;
}

export interface ShelfSlot {
  product: Product;
  /** the pin this facing was placed from — planogram edits write to it */
  locationId: string;
  /** facing position along the shelf, 0..1 from the left end */
  u: number;
  /** 1-based level from the bottom */
  level: number;
  /** horizontal metres the facing occupies (for drawing) */
  facingWidth: number;
  /** the facing photo's quarter-turn on the planogram, in degrees
   *  (0/90/180/270) — a photo saved sideways stands upright */
  rot: number;
}

export interface ShelfBay {
  index: number;
  /** bay start/end along the shelf width, in metres from the left end */
  from: number;
  to: number;
  slots: ShelfSlot[];
}

export interface ShelfLayout {
  shelfId: string;
  label: string;
  /** usable shelf width (m) */
  width: number;
  depth: number;
  levels: number;
  bays: ShelfBay[];
  /** pins belonging to this shelf's floor but geometrically outside the shelf */
  outside: ShelfPin[];
  /** how many columns the shelf has, drawn or not. Only a shelf fetched a
   *  stretch at a time sets it (shelfWindow.ts): its drawing is scaled by
   *  every column, so it never changes size as stretches arrive. */
  columns?: number;
  /** meta the layout was built from */
  meta: { bays: number; levels: number; planWidth: number; planDepth: number; rowH: number };
}

/** How a shelf's planogram is drawn: schematic tiles or full-bleed image
 *  tiles (details live in the selection panel). */
export type PlanogramView = 'diagram' | 'images';

const DEFAULT_BAY_WIDTH = 1.25; // metres of shelf per bay
export const DEFAULT_LEVELS = 4;
export const DEFAULT_ROW_H = 112; // drawn height of one planogram row band (px)
export const DEFAULT_SHELF_HEIGHT = 1.5; // m — typical grocery gondola (1.2–1.8 m range)
export const MIN_SHELF_HEIGHT = 0.3;
export const MAX_SHELF_HEIGHT = 3;
const DEFAULT_FACING = 1; // metres per product facing (planogram W)
/** Longest a pin marker may be drawn along the map (m) — a group pin can
 *  stand for a whole shelf run. Both servers clamp meta.pinW to this. */
export const MAX_PIN_LENGTH = 40;
/** Default drawn size of a product facing on a shelf face (m). */
export const DEFAULT_ITEM_H = 0.24;
export const DEFAULT_ITEM_W = 0.2;
const MIN_ITEM = 0.05;
const MAX_ITEM = 1.2;

/** Row count (levels) a shelf renders and plans with — meta override clamped to 1..8, else the default. */
export function shelfLevels(el: MapElement): number {
  return clampInt(metaOf(el).levels, 1, 8) ?? DEFAULT_LEVELS;
}

/** Extrusion height of a shelf (m) — meta override clamped, else the default. */
export function shelfHeight(el: MapElement): number {
  return clampNum(metaOf(el).height, MIN_SHELF_HEIGHT, MAX_SHELF_HEIGHT) ?? DEFAULT_SHELF_HEIGHT;
}

/** Drawn product-facing size on a shelf (m): height and length along the shelf. */
export function shelfItemSize(el: MapElement): { h: number; w: number } {
  const m = metaOf(el);
  return {
    h: clampNum(m.itemH, MIN_ITEM, MAX_ITEM) ?? DEFAULT_ITEM_H,
    w: clampNum(m.itemW, MIN_ITEM, MAX_ITEM) ?? DEFAULT_ITEM_W,
  };
}

/** The shelf's persisted planogram view mode — meta override, else null so
 *  callers fall back to their auto-detection. Stored 'photos' (a removed
 *  mode) migrates forward to 'images'. */
export function shelfPlanogramView(el: MapElement): PlanogramView | null {
  const v = metaOf(el).planogramView;
  if (v === 'photos') return 'images';
  return v === 'diagram' || v === 'images' ? v : null;
}

/**
 * Board geometry shared by the 3D renderer and the stocking facings, so painted
 * boards and product squares always line up: a base plinth, then `rows` board
 * lines evenly spaced up to a small top margin under the cap. `zs` are the
 * painted board lines (shadow strips); `stand` are the surface heights product
 * facings stand on — one band below each line, so the bottom band (above the
 * plinth) is used and nothing rises past the top board.
 */
export function boardGeometry(height: number, rows: number): { plinth: number; zs: number[]; stand: number[]; gapH: number } {
  const h = Math.max(height, MIN_SHELF_HEIGHT);
  const n = Math.min(8, Math.max(1, Math.round(rows)));
  const plinth = Math.min(0.14, h * 0.12);
  const spacing = (h - plinth - 0.06) / n;
  const zs = Array.from({ length: n }, (_, i) => plinth + (i + 1) * spacing);
  const stand = [plinth, ...zs.slice(0, -1)];
  const gapH = Math.min(0.14, Math.max(0.04, spacing * 0.3));
  return { plinth, zs, stand, gapH };
}

/** Surface heights (m) a shelf's product facings stand on — one per row. */
export function shelfBoardZs(el: MapElement): number[] {
  return boardGeometry(shelfHeight(el), shelfLevels(el)).stand;
}

/** Inverse-rotate a world point into the shelf's local frame, relative to its top-left rect corner. */
export function worldToShelfLocal(r: RectGeom, p: { x: number; y: number }): { x: number; y: number } {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const a = (-r.rot * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return {
    x: r.w / 2 + (p.x - cx) * cos - (p.y - cy) * sin,
    y: r.h / 2 + (p.x - cx) * sin + (p.y - cy) * cos,
  };
}

/** Rotate a local shelf point (metres from the rect's top-left corner) back to world space. */
export function shelfLocalToWorld(r: RectGeom, lx: number, ly: number): { x: number; y: number } {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const a = (r.rot * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const dx = lx - r.w / 2;
  const dy = ly - r.h / 2;
  return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
}

/** Does a pin sit inside this (rotated) rect shelf, within a small tolerance? */
export function pinInShelf(shelf: MapElement, pin: ShelfPin, tol = 0.35): boolean {
  if (shelf.shape !== 'rect') return false;
  const r = shelf.geom;
  const local = worldToShelfLocal(r, pin.location);
  return local.x >= -tol && local.x <= r.w + tol && local.y >= -tol && local.y <= r.h + tol;
}

/**
 * Build the planogram. Products already on the shelf keep their position;
 * everything is placed by its real pin coordinates, so what you see is what
 * the shopper sees on the map.
 */
export function computeShelfLayout(shelf: MapElement, pins: ShelfPin[], { fitRows = true }: { fitRows?: boolean } = {}): ShelfLayout | null {
  if (shelf.shape !== 'rect') return null;
  const r = shelf.geom;
  const meta = metaOf(shelf);

  // The planogram's length/depth are planogram-only options (meta.planWidth /
  // meta.planDepth) — they never touch the shelf's footprint on the map. The
  // physical rect width is what pins are positioned against; the planogram
  // drawing can be wider or narrower than it. Auto length (unset) draws at
  // most 2 m — one average store planogram section — so a long gondola's
  // planogram stays readable; drag Length in the editor for more.
  const physWidth = Math.max(r.w, 0.1);
  const width = clampNum(meta.planWidth, 0.3, 60) ?? Math.min(physWidth, 2);
  const depth = clampNum(meta.planDepth, 0.1, 20) ?? Math.max(r.h, 0.1);
  const bayCount = clampInt(meta.bays, 1, 40) ?? Math.max(1, Math.round(width / DEFAULT_BAY_WIDTH));
  const levelCount = shelfLevels(shelf);
  const facing = clampNum(meta.facing, 0.05, 3) ?? DEFAULT_FACING;

  const inside: ShelfPin[] = [];
  const outside: ShelfPin[] = [];
  // a duplicated pin (same location twice) must not double-draw — it would
  // also break React reconciliation in the planogram (duplicate keys)
  const seenLocs = new Set<string>();
  for (const pin of pins) {
    if (seenLocs.has(pin.location.id)) continue;
    seenLocs.add(pin.location.id);
    (pinInShelf(shelf, pin) ? inside : outside).push(pin);
  }

  const slots: ShelfSlot[] = inside.map(({ location, product }) => {
    const meta = metaOf(location);
    // a facing's place along the shelf is its pin's — unless it records one
    // itself (meta.u: a generated item of a loaded catalogue, which is placed
    // by number and not by a pin on the map)
    const local = worldToShelfLocal(r, location);
    // One shelf face: the persisted planogram row wins; unpinned rows sit on
    // the bottom board.
    const level = clampInt(meta.shelf_level, 1, levelCount) ?? 1;
    return {
      product,
      locationId: location.id,
      u: Math.min(1, Math.max(0, metaNumber(meta, 'u', local.x / physWidth))),
      level,
      // per-item width (meta.w, set in the planogram editor) wins over the
      // shelf-wide default
      facingWidth: clampNum(meta.w, 0.05, 3) ?? facing,
      // meta.imgRot is the photo's quarter-turn (not `rot`, which is the
      // pin's own bearing on the map)
      rot: photoTurn(meta.imgRot),
    };
  });

  // A row whose facings are wider than the shelf would pile up on top of one
  // another — generated catalogue items are 1 m wide each, and a 2 m shelf can
  // hold a dozen on a row. Fit the row by scaling its facings' widths down
  // together (their proportions kept), so what is drawn can be read and
  // clicked. A row that already fits is left exactly as its facings say.
  // (`fitRows` off: a layout for autoArranged, which must see the facings'
  // own widths to share the whole shelf out.)
  const rowWidth = new Map<number, number>();
  for (const s of slots) rowWidth.set(s.level, (rowWidth.get(s.level) ?? 0) + s.facingWidth);
  if (fitRows) {
    for (const s of slots) {
      const total = rowWidth.get(s.level) ?? 0;
      if (total > width) s.facingWidth = (s.facingWidth * width) / total;
    }
  }

  const bays: ShelfBay[] = Array.from({ length: bayCount }, (_, i) => ({
    index: i,
    from: (i * width) / bayCount,
    to: ((i + 1) * width) / bayCount,
    slots: [],
  }));
  for (const slot of slots) {
    const idx = Math.min(bayCount - 1, Math.floor(slot.u * bayCount));
    bays[idx].slots.push(slot);
  }
  for (const bay of bays) bay.slots.sort((a, b) => a.u - b.u);

  return {
    shelfId: shelf.id,
    label: shelf.label || 'Shelf',
    width,
    depth,
    levels: levelCount,
    bays,
    outside,
    meta: { bays: bayCount, levels: levelCount, planWidth: width, planDepth: depth, rowH: clampNum(meta.rowH, 64, 200) ?? DEFAULT_ROW_H },
  };
}

/** The shelf's run length (longest side of a rect shelf, rotation aware). */
export function shelfRunLength(shelf: MapElement): number {
  if (shelf.shape !== 'rect') return 1;
  const r = shelf.geom;
  return Math.max(r.w, r.h);
}

/** Which face of a rect shelf a world point sits on (front = near half in the
 *  shelf's local frame). Null when the shelf isn't a rect. */
export function shelfSideOf(shelf: MapElement, worldPt: WorldPt): 'front' | 'back' | null {
  if (shelf.shape !== 'rect') return null;
  const r = shelf.geom;
  const local = worldToShelfLocal(r, worldPt);
  return local.y * 2 <= r.h ? 'front' : 'back';
}

/** A facing photo's quarter-turn as stored (meta.imgRot), snapped to 0/90/180/270.
 *  Anything that is not a number — an old pin, a stray value — is no turn. */
export function photoTurn(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return ((Math.round(n / 90) * 90) % 360 + 360) % 360;
}

/** Where a facing photo is drawn inside its slot. The photo keeps its own
 *  proportions and stands on the shelf board, centred in the slot — and the
 *  frame drawn round it (tint + border) is this same rectangle, not the slot,
 *  so a slim bottle gets a slim frame. `natural` is the photo's own pixel
 *  size; a quarter-turn swaps which way those proportions run. `image` is the
 *  <image> element's own box, before its `rotate(deg cx cy)`. Coordinates are
 *  from the slot's top-left corner. */
export function fitFacingImage(
  box: { w: number; h: number },
  natural: { w: number; h: number },
  deg: number
): { x: number; y: number; w: number; h: number; cx: number; cy: number; deg: number; image: { x: number; y: number; w: number; h: number } } {
  const turn = photoTurn(deg);
  const turned = turn % 180 !== 0;
  const standW = turned ? natural.h : natural.w; // the photo as it stands
  const standH = turned ? natural.w : natural.h;
  const k = Math.min(box.w / standW, box.h / standH);
  const w = standW * k;
  const h = standH * k;
  const x = (box.w - w) / 2;
  const y = box.h - h; // on the board, not floating mid-slot
  const cx = x + w / 2;
  const cy = y + h / 2;
  const iw = natural.w * k;
  const ih = natural.h * k;
  return { x, y, w, h, cx, cy, deg: turn, image: { x: cx - iw / 2, y: cy - ih / 2, w: iw, h: ih } };
}

/**
 * Re-grid a shelf's facings into a compact board that fits them — no rows of
 * empty bays. Levels stay within the shelf's real row count; the remaining
 * facings flow left-to-right, bottom-up. Used by the planogram views so the
 * shelf area always fits the items.
 */
export function compactFilledLayout(src: ShelfLayout, slots: ShelfSlot[]): ShelfLayout {
  const levels = Math.max(1, Math.min(src.levels, Math.ceil(slots.length / 4)));
  const bays = Math.max(1, Math.ceil(slots.length / levels));
  const ordered = [...slots].sort((a, b) => a.u - b.u);
  const placed = ordered.map((s, i) => {
    const bay = i % bays;
    const level = Math.floor(i / bays) + 1;
    return {
      ...s,
      level,
      u: (bay + 0.5) / bays,
      facingWidth: (src.width / bays) * 0.85,
    };
  });
  const out: ShelfLayout = {
    ...src,
    levels,
    bays: Array.from({ length: bays }, (_, i) => ({
      index: i,
      from: (i * src.width) / bays,
      to: ((i + 1) * src.width) / bays,
      slots: [],
    })),
  };
  for (const s of placed) {
    const idx = Math.min(bays - 1, Math.floor(s.u * bays));
    out.bays[idx].slots.push(s);
  }
  for (const b of out.bays) b.slots.sort((a, b) => a.u - b.u);
  return out;
}

/**
 * A shelf section stocked the way a real one is: every product of `board`
 * repeated in a run of facings side by side, each row filled edge to edge at
 * a realistic facing width. The homepage's example planograms — a display
 * only: a copy is marked in its id ("#2"), so nothing here can be mistaken
 * for a pin that exists. Run lengths vary a little (a shelf of equal blocks
 * reads as a diagram); `perRow` facings fill the fullest row.
 */
export function stockedLayout(board: ShelfLayout, opts: { perRow?: number; facingM?: number } = {}): ShelfLayout {
  const perRow = Math.max(4, Math.round(opts.perRow ?? 12));
  const facingM = Math.max(0.03, opts.facingM ?? 0.14);
  const rows = Array.from({ length: board.levels }, (_, i) =>
    board.bays.flatMap((b) => b.slots).filter((s) => s.level === i + 1).sort((a, b) => a.u - b.u)
  );
  // the row's facings, shared out by weight and finished by largest remainder
  const runsOf = (n: number): number[] => {
    if (n === 0) return [];
    const weight = Array.from({ length: n }, (_, i) => [0.75, 1, 1.25][i % 3]!);
    const scale = perRow / weight.reduce((a, b) => a + b, 0);
    const exact = weight.map((w) => w * scale);
    const runs = exact.map((e) => Math.max(1, Math.floor(e)));
    let spare = perRow - runs.reduce((a, b) => a + b, 0);
    const order = exact.map((e, i) => [e - Math.floor(e), i] as const).sort((a, b) => b[0] - a[0]);
    for (const [, i] of order) {
      if (spare <= 0) break;
      runs[i]! += 1;
      spare -= 1;
    }
    return runs;
  };
  const rowRuns = rows.map((r) => runsOf(r.length));
  const totals = rowRuns.map((r) => r.reduce((a, b) => a + b, 0));
  const width = Math.max(1, ...totals) * facingM;

  const slots: ShelfSlot[] = [];
  rows.forEach((products, ri) => {
    const total = totals[ri]!;
    if (!total) return;
    const facingWidth = width / total;
    let k = 0;
    products.forEach((p, pi) => {
      const run = rowRuns[ri]![pi]!;
      for (let c = 0; c < run; c++, k++) {
        slots.push({ ...p, locationId: c === 0 ? p.locationId : `${p.locationId}#${c + 1}`, u: (k + 0.5) / total, facingWidth });
      }
    });
  });

  const bayCount = Math.max(1, Math.round(width / DEFAULT_BAY_WIDTH));
  const bays: ShelfBay[] = Array.from({ length: bayCount }, (_, i) => ({
    index: i,
    from: (i * width) / bayCount,
    to: ((i + 1) * width) / bayCount,
    slots: [],
  }));
  for (const s of slots) bays[Math.min(bayCount - 1, Math.floor(s.u * bayCount))].slots.push(s);
  for (const b of bays) b.slots.sort((a, b) => a.u - b.u);
  return { ...board, width, bays, meta: { ...board.meta, bays: bayCount, planWidth: width } };
}

/**
 * Where facings sit along a shelf — what findFreeFacingU dodges: each one's
 * place (0..1 of the shelf's length), how much of it it takes, and its row.
 * A facing without a width in its meta counts as `defaultW` metres.
 */
export function facingFootprints(
  r: RectGeom,
  locs: ProductLocation[],
  defaultW = 1,
): { u: number; w: number; level: number }[] {
  return locs.map((l) => {
    const m = metaOf(l);
    return {
      u: worldToShelfLocal(r, l).x / r.w,
      w: (metaNumber(m, 'w', defaultW)) / r.w,
      level: metaNumber(m, 'shelf_level', 1),
    };
  });
}

/**
 * Find a free along-shelf position (0..1) for a facing of `facingWidth` (in
 * u-fraction units) near `nearU`, avoiding the occupied [u - w/2, u + w/2]
 * intervals of already-placed facings. Scans outward from `nearU`; always
 * returns a clamped position, even when everything overlaps.
 */
export function findFreeFacingU(
  placed: { u: number; w: number }[],
  nearU: number,
  facingWidth: number,
): number {
  const fw = Math.min(0.5, Math.max(0.02, facingWidth));
  const overlaps = (u: number) => placed.some((p) => Math.abs(p.u - u) < (p.w + fw) / 2 - 1e-6);
  if (!overlaps(nearU)) return Math.min(1 - fw / 2, Math.max(fw / 2, nearU));
  for (let d = fw; d <= 1; d += fw) {
    const right = nearU + d;
    if (right <= 1 - fw / 2 && !overlaps(right)) return right;
    const left = nearU - d;
    if (left >= fw / 2 && !overlaps(left)) return left;
  }
  // everything overlaps — hug the nearest edge
  return nearU >= 0.5 ? 1 - fw / 2 : fw / 2;
}

function clampInt(v: unknown, min: number, max: number): number | null {
  const n = asNumber(v);
  if (n === undefined) return null;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function clampNum(v: unknown, min: number, max: number): number | null {
  const n = asNumber(v);
  if (n === undefined) return null;
  return Math.min(max, Math.max(min, n));
}

/** A shelf's facings as autoArranged places them. */
export interface AutoArrangement {
  slots: ShelfSlot[];
  /** the planogram they fill: its length as it stands — arranging never changes it */
  width: number;
  /** how many rows they take — the shelf's own count, or more */
  levels: number;
}

/**
 * Arrange a shelf's facings automatically, from the items on it — the order a
 * shelf is dressed in. Each category stands together in a block of its own
 * (by name; items with no category go last), and within a block by brand,
 * then name. The blocks are then flowed onto the boards like a stocked shelf:
 * the bottom row from the left end, the next row up when that one is full,
 * every facing at its own width (the width it was given — `layout` here is
 * built with `fitRows` off, so no row has been shrunk to fit already). A
 * block never straddles two rows while it would fit whole on a row of its own.
 *
 * The planogram keeps its length. A shelf too full for it is filled evenly
 * instead: every facing is narrowed by the same share, so the rows fill edge
 * to edge and nothing piles up. (A block may straddle two rows then — the
 * shelf is packed.) A block that starts a row of its own can take the count
 * of rows past the shelf's: the arrangement says so in `levels`.
 *
 * Pure: the caller writes the places to the pins (usePlanogramEditor). (E4)
 */
export function autoArranged(layout: ShelfLayout): AutoArrangement {
  const slots = layout.bays.flatMap((b) => b.slots);
  const levels = Math.max(1, layout.levels);
  const width = layout.width;
  const blockOf = (s: ShelfSlot) => (s.product.category_name ?? '').trim();
  const blocks = new Map<string, ShelfSlot[]>();
  for (const s of slots) blocks.set(blockOf(s), [...(blocks.get(blockOf(s)) ?? []), s]);
  // "": no category — after every named one
  const inOrder = [...blocks.keys()]
    .sort((a, b) => (a && b ? a.localeCompare(b) : a ? -1 : b ? 1 : 0))
    .map((key) =>
      (blocks.get(key) ?? []).sort(
        (a, b) => (a.product.brand ?? '').localeCompare(b.product.brand ?? '') || a.product.name.localeCompare(b.product.name)
      )
    );

  const total = slots.reduce((n, s) => n + s.facingWidth, 0);
  const fit = total > width * levels ? (width * levels) / total : 1;

  const placed: ShelfSlot[] = [];
  let level = 1;
  let x = 0;
  const nextRow = () => {
    level += 1;
    x = 0;
  };
  for (const block of inOrder) {
    const blockWidth = block.reduce((n, s) => n + s.facingWidth * fit, 0);
    // a block about to straddle two rows starts a row of its own, if it fits on one
    if (fit === 1 && x > 0 && x + blockWidth > width + 1e-6 && blockWidth <= width + 1e-6) nextRow();
    for (const s of block) {
      const w = s.facingWidth * fit;
      if (x > 0 && x + w > width + 1e-6) nextRow();
      placed.push({ ...s, u: (x + w / 2) / width, level, facingWidth: w });
      x += w;
    }
  }
  return { slots: placed, width, levels: Math.max(levels, placed.length ? level : 1) };
}
