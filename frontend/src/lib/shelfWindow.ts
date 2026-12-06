/**
 * Long shelves in a store with a loaded catalogue. The example stores'
 * shelves hold thousands of facings (a 120,000-SKU Walmart), far too many to
 * ship with the map, so the server sends the stretch of shelf around a place
 * — a window. The planogram is still the whole shelf, scrolled along: what
 * has been fetched is kept as a strip, each window lands where it belongs on
 * it, and a stretch is fetched as it scrolls into view. Pure functions,
 * shared by the viewer and the tests.
 */
import type { MapElement, ProductLocation, ShelfWindow, ShelfWindowSlot } from '../types';
import { computeShelfLayout, photoTurn, type ShelfLayout, type ShelfSlot } from './shelfLayout';
import { metaOf } from '../types';

/** The shelf, level and place along it that a facing's meta records (a
 *  generated item carries all three), and its photo's quarter-turn. */
export function facingPlace(location: { meta?: string | null }): { shelfId: string | null; level: number | null; u: number | null; rot: number } {
  const m = metaOf(location);
  return {
    shelfId: typeof m.shelfId === 'string' ? m.shelfId : null,
    level: Number.isFinite(Number(m.shelf_level)) ? Number(m.shelf_level) : null,
    u: typeof m.u === 'number' ? m.u : null,
    rot: photoTurn(m.imgRot),
  };
}

/** Where a place along a shelf is, 0..1 from the left end. */
export function shelfSide(u: number): 'left end' | 'middle' | 'right end' {
  return u < 0.3 ? 'left end' : u < 0.7 ? 'middle' : 'right end';
}

/** Which board of a shelf a level is (1 = the bottom board), in words. */
export function shelfBand(level: number, levels: number): 'bottom shelf' | 'middle shelf' | 'top shelf' {
  const n = Math.max(1, Math.round(levels));
  if (n === 1) return 'top shelf'; // one board: "the shelf" says it — whereOnShelf drops the word
  const up = (Math.min(n, Math.max(1, level)) - 0.5) / n;
  return up < 0.34 ? 'bottom shelf' : up < 0.67 ? 'middle shelf' : 'top shelf';
}

/**
 * Where an item sits on its shelf, in words a shopper can walk up to:
 * "on the top shelf, toward the left end", "on the bottom shelf, in the middle".
 */
export function whereOnShelf(u: number, level: number, levels: number): string {
  const side = shelfSide(u);
  const where = side === 'middle' ? 'in the middle' : `toward the ${side}`;
  return Math.round(levels) <= 1 ? `on the shelf, ${where}` : `on the ${shelfBand(level, levels)}, ${where}`;
}

/**
 * The facing to send a shopper to when an item faces more than once: the one
 * on the shelf nearest `ref` (the 3D camera target, the map centre — null
 * keeps the first). Two facings of one shelf tie, and the one on the board
 * nearest the middle wins — the easiest to reach.
 */
export function closestFacing<T extends { location: ProductLocation }>(
  facings: T[],
  shelfCentre: (location: ProductLocation) => { x: number; y: number } | null,
  ref: { x: number; y: number } | null,
  levels = 3
): T | null {
  if (!facings.length || !ref) return facings[0] ?? null;
  const rank = (f: T) => {
    const c = shelfCentre(f.location);
    return {
      far: c ? Math.hypot(c.x - ref.x, c.y - ref.y) : Infinity,
      off: Math.abs((facingPlace(f.location).level ?? 1) - (levels + 1) / 2),
    };
  };
  return facings.reduce((best, f) => {
    const a = rank(best);
    const b = rank(f);
    return b.far < a.far - 1e-9 || (Math.abs(b.far - a.far) <= 1e-9 && b.off < a.off) ? f : best;
  }, facings[0]);
}

/* ---- The strip of a shelf: what has been fetched of it ---- */

/**
 * A shelf as one long planogram. The server still sends a stretch at a time,
 * so what has been fetched is kept here and the drawing is laid out over the
 * whole shelf (stripLayout): the shopper scrolls along it, and a stretch is
 * fetched as it comes into view.
 */
export interface ShelfStrip {
  shelfId: string;
  /** how many facings each level of the shelf carries — the fullest says how many columns it has */
  levels: { level: number; count: number }[];
  /** the stretches fetched so far, [from, to] along the shelf: in order, none overlapping */
  loaded: [number, number][];
  /** every facing fetched so far, by location id */
  slots: Map<string, ShelfWindowSlot>;
}

/** The strip of a shelf, opened on its first window. */
export function openStrip(win: ShelfWindow): ShelfStrip {
  return {
    shelfId: win.shelfId,
    levels: win.levels,
    loaded: mergeStretches([[win.from, win.to]]),
    slots: new Map<string, ShelfWindowSlot>(win.slots.map((s) => [s.location.id, s])),
  };
}

/** The strip with a further window folded in: its facings, and its stretch. */
export function addWindow(strip: ShelfStrip, win: ShelfWindow): ShelfStrip {
  return {
    ...strip,
    levels: strip.levels.length ? strip.levels : win.levels,
    loaded: mergeStretches([...strip.loaded, [win.from, win.to]]),
    slots: new Map<string, ShelfWindowSlot>([...strip.slots, ...win.slots.map((s) => [s.location.id, s] as const)]),
  };
}

/**
 * A gap narrower than this, as a share of the shelf, is rounding, not shelf:
 * nothing is fetched for it, and two answers that meet within it are one
 * stretch. A window is asked for at a place cut to five decimals
 * (api.shelfWindow), so where one answer ends and the next begins can lie a
 * few millionths apart — read as shelf still to fetch, that had every other
 * answer asked for again. No real gap is so narrow: a column of the longest
 * shelf (1,870) is five times wider.
 */
const SLIVER = 1e-4;

/** Stretches sorted along the shelf: touching, overlapping, or meeting within the rounding of a window's place, made one. */
function mergeStretches(stretches: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [from, to] of [...stretches].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && from <= last[1] + SLIVER) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/** How many columns the shelf has: its fullest level. */
export function stripColumns(strip: ShelfStrip | null | undefined): number {
  return Math.max(0, ...(strip?.levels ?? []).map((l) => l.count));
}

/** The parts of [from, to] that no fetched stretch covers. */
export function missingStretches(loaded: [number, number][], from: number, to: number): [number, number][] {
  const out: [number, number][] = [];
  let at = from;
  for (const [a, b] of loaded) {
    if (b <= at) continue;
    if (a >= to) break;
    if (a - at > SLIVER) out.push([at, a]);
    at = Math.max(at, b);
    if (at >= to) break;
  }
  if (to - at > SLIVER) out.push([at, to]);
  return out;
}

/** The most the server sends in one window: facings a side of the place asked for (it caps `each` there). */
export const WINDOW_EACH_MAX = 30;

/**
 * The window that fetches a missing stretch [from, to] of a shelf `columns`
 * wide, whose fetched stretches are `loaded`: where to ask for it, and how
 * many facings a side. A stretch wider than one window gets its middle first
 * — that is what is on screen — and the rest by further asks.
 *
 * The width is not cut to the stretch. Scrolling along a shelf uncovers a few
 * columns at a time, and a window cut to each would be a request every few
 * columns; the widest one covers the gap and what the scroll is about to
 * reach, so a shelf is asked for a handful of times, not hundreds. Nor is it
 * centred when the shelf is fetched up to one side of the gap — the way a
 * scroll leaves it: that half would be sent again. It is laid from that edge
 * onward instead, so each answer is all new shelf.
 */
export function windowFor(
  from: number,
  to: number,
  loaded: [number, number][] = [],
  columns = 0
): { u: number; each: number } {
  const half = (WINDOW_EACH_MAX + 0.5) / Math.max(1, columns); // the server sends each + ½ columns a side
  const fetchedToTheLeft = loaded.some(([, b]) => Math.abs(b - from) <= 1e-9);
  const fetchedToTheRight = loaded.some(([a]) => Math.abs(a - to) <= 1e-9);
  const mid = (from + to) / 2;
  // (at either end of the shelf the window is clipped there: it still covers the gap)
  const u = fetchedToTheLeft === fetchedToTheRight ? mid : fetchedToTheLeft ? from + half : to - half;
  return { u: Math.min(1, Math.max(0, u)), each: WINDOW_EACH_MAX };
}

/** One column of the shelf: where it stands along it, and — for the store's own facings — which of its boards are taken. */
interface Column {
  at: number;
  boards: Set<number>;
}

/**
 * The whole shelf as one drawing, as many columns wide as it has — fetched
 * or not — so its scale never changes as stretches arrive. The catalogue's
 * facings stand in columns, one to a board: the fullest level says how many
 * columns there are and a facing's place says which is its own, so a stretch
 * fetched late lands exactly where it belongs. `inline` are the store's own
 * facings already laid out on the shelf (`computeShelfLayout`); each stands
 * where its pin puts it, in a column of its own, so nothing overlaps and
 * nothing is hidden.
 */
export function stripLayout(shelf: MapElement, strip: ShelfStrip, inline: ShelfSlot[] = []): ShelfLayout | null {
  const base = computeShelfLayout(shelf, []);
  if (!base) return null;
  const across = Math.max(1, stripColumns(strip));

  // the catalogue's facings, each in the column its place puts it in — in
  // order, so those of one board in one column (a catalogue laid out less
  // evenly than the generated ones) keep their order when they share it
  const facings = [...strip.slots.values()]
    .map(({ location, product }) => {
      const place = facingPlace(location);
      const u = Math.min(1, Math.max(0, place.u ?? 0.5));
      return {
        product, u, locationId: location.id, rot: place.rot,
        level: Math.min(8, Math.max(1, Math.round(place.level ?? 1))),
        column: Math.min(across - 1, Math.floor(u * across)),
      };
    })
    .sort((a, b) => a.u - b.u || a.locationId.localeCompare(b.locationId));
  const sharing = new Map<string, number>(); // "board:column" → how many stand there
  const catalogue = facings.map((f) => {
    const key = `${f.level}:${f.column}`;
    const index = sharing.get(key) ?? 0;
    sharing.set(key, index + 1);
    return { ...f, index };
  });

  // The columns in order along the shelf: the catalogue's, and one more
  // wherever a facing of the store's own stands (the other boards have an
  // empty slot there). Own facings at one place share a column, one to a
  // board; a second on a board already taken takes the next.
  const catalogueColumns: Column[] = Array.from({ length: across }, (_, c) => ({ at: (c + 0.5) / across, boards: new Set() }));
  const ownColumns: Column[] = [];
  const columnOf = new Map<string, Column>(); // a store's own facing → its column
  for (const s of [...inline].sort((a, b) => a.u - b.u || a.level - b.level)) {
    let column = ownColumns.find((c) => c.at === s.u && !c.boards.has(s.level));
    if (!column) {
      column = { at: s.u, boards: new Set() };
      ownColumns.push(column);
    }
    column.boards.add(s.level);
    columnOf.set(s.locationId, column);
  }
  // (the catalogue's keep their own list: a facing names its column by number)
  const columns = [...catalogueColumns, ...ownColumns].sort((a, b) => a.at - b.at);

  // every facing gets its even share of the board: neighbours never overlap
  const total = columns.length;
  const indexOf = new Map(columns.map((c, i) => [c, i]));
  const facingWidth = base.width / total;
  const slots: ShelfSlot[] = catalogue.map(({ product, locationId, level, rot, column, index }) => {
    const n = sharing.get(`${level}:${column}`)!;
    return { product, locationId, level, rot, u: (indexOf.get(catalogueColumns[column]!)! + (index + 0.5) / n) / total, facingWidth: facingWidth / n };
  });
  for (const s of inline) slots.push({ ...s, u: (indexOf.get(columnOf.get(s.locationId)!)! + 0.5) / total, facingWidth });
  const levels = Math.max(base.levels, ...slots.map((s) => s.level));
  const bays = Math.max(1, Math.ceil(total / 4));
  const out: ShelfLayout = {
    ...base,
    levels,
    columns: total,
    meta: { ...base.meta, levels },
    bays: Array.from({ length: bays }, (_, i) => ({ index: i, from: (i * base.width) / bays, to: ((i + 1) * base.width) / bays, slots: [] })),
  };
  for (const s of slots) out.bays[Math.min(bays - 1, Math.floor(s.u * bays))]!.slots.push(s);
  for (const b of out.bays) b.slots.sort((a, b) => a.u - b.u);
  return out;
}

/** How many facings the shelf carries, all told (what its levels report). */
export function shelfFacings(shelf: { levels: { count: number }[] } | null | undefined): number {
  return (shelf?.levels ?? []).reduce((n, l) => n + l.count, 0);
}
