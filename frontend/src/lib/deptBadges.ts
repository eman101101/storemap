/**
 * Where the 2D map writes each shelf's department: the badges a floor shows in
 * place of group titles while it is zoomed out — its directory, read at a glance.
 */
import { elementContains, rectCorners } from './geometry';
import { overRect } from './mapLabels';
import { aisleLining, signWord } from './aisleInfo';
import { type NameBox } from './labelRoom';
import { isShelfRect, metaOf, type MapElement, type RectElement } from '../types';

/** A department's name on the map: the shelf it speaks for, where it stands, how it is turned, and how large (px). */
export interface DeptBadge { id: string; dept: string; x: number; y: number; rotate: number; size: number }

/** How much of its name's length a run must show on screen to carry its
 *  badge: half. A run shorter than that is not read by at this zoom, and its
 *  badge would stand for more floor than there is. */
const BADGE_SHARE = 0.5;

/** A shelf's footprint as the box round it, in metres of the floor. */
interface Box { x0: number; x1: number; y0: number; y1: number }

/**
 * Department badges name the area each shelf belongs to — what a floor shows
 * in place of group titles while it is zoomed out. A shelf gets none when
 * its own title is on the map (that says more than its department), when a
 * zone that names its department covers it, when an aisle beside it is signed
 * with that department (A16: the sign says it, and the badge was written over
 * the sign), or when it stands directly beside or behind another of its
 * department: a gondola's two faces of one department are named once.
 * Where it is written depends on the shelf. An upright run (a gondola face)
 * carries it ALONG the face — where that face's own title will be once the
 * floor is zoomed in enough for it, turned the same way — set just beside
 * the face when another stands back to back with it, so each side of an
 * aisle reads its own department. (Under the run's end instead, a floor of
 * gondolas gets lines of text wider than its aisles: legible at the full
 * view, piled over each other and over the aisles' names a step further
 * out.) A face lying back to back with another, along the floor (a corner
 * shop's gondolas), is treated the same way (A18): it has it ACROSS its own
 * face, over the stretch of the row its department holds, where its own
 * title will be. (Under the run instead, one face's fell in the aisle behind
 * the row and the other's was pushed into the next row, three names deep in
 * an aisle a line and a half wide.) Too thin on screen for a line, or with a
 * name too long for its stretch, it has it in the aisle its face looks
 * onto — the side of it nothing stands back to back with. Any other shelf —
 * a wall run, a table — has it under its run.
 *
 * A20: every badge steps round the names the map writes — the areas' and the
 * aisles' (`taken`, lib/labelRoom) — as a shelf's title steps round its
 * neighbours. And a badge is written only over a run at least half as long
 * on screen as its name (BADGE_SHARE): one longer than what it names is no
 * directory. Zoomed out far, the badges were the pile — written over the
 * aisles' names, and larger than their own shelves whatever the zoom. One
 * that cannot find a clear place is not written, and comes back on zooming in.
 */
export function layoutDeptBadges({
  departments, elements, scale, titleOnShelf, signedAisles = [], taken = [],
}: {
  /** shelf id → the department its area is named by (shelfDepartments); null while no badges show */
  departments: Map<string, string> | null;
  /** the floor's fixtures, drawn bottom to top */
  elements: MapElement[];
  /** screen px per metre */
  scale: number;
  /** is the shelf's own title on the map at this zoom? — it says more than its department does */
  titleOnShelf: (el: MapElement) => boolean;
  /** the aisles whose sign is on the map at this zoom, and the departments each sign names */
  signedAisles?: { el: MapElement; categories: string[] }[];
  /** A20: every name the map writes at this zoom, and the floor it lies over (lib/labelRoom) */
  taken?: NameBox[];
}): DeptBadge[] | null {
  if (!departments) return null;
  const shelfById = new Map(elements.map((el) => [el.id, el]));
  // what the signed aisles say, shelf by shelf: the words of the shelves each one lines
  const saidBy = new Map<string, Set<string>>();
  if (signedAisles.length) {
    const shelves = elements.filter(isShelfRect);
    for (const aisle of signedAisles) {
      for (const shelf of aisleLining(aisle.el, shelves)) {
        const words = saidBy.get(shelf.id) ?? new Set<string>();
        for (const word of aisle.categories) words.add(word);
        saidBy.set(shelf.id, words);
      }
    }
  }
  // every area: one that names a department — by its label or by the department
  // it records — speaks for the shelves inside it. (An area is often two
  // rects, a tint and a named piece on open floor; the tint covers the shelves.)
  const zones = elements.filter((e) => e.type === 'zone' && e.shape === 'rect');
  interface Run extends Box { id: string; dept: string; gone: boolean; shiftX: number; upright: boolean }
  const runs: Run[] = [];
  for (const [id, dept] of departments) {
    const el = shelfById.get(id);
    if (!el || el.shape !== 'rect') continue;
    const r = el.geom;
    const center = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    if (dept === el.label || titleOnShelf(el)) continue;
    if (saidBy.get(id)?.has(signWord(dept))) continue;
    if (zones.some((z) => (z.label === dept || zoneDepartment(z) === dept) && elementContains(z, center, 0))) continue;
    const xs = rectCorners(r).map((p) => p.x);
    const ys = rectCorners(r).map((p) => p.y);
    // a long shelf runs along its width (a tall one, upward): upright when that is within 30° of vertical
    const along = ((r.h > r.w ? r.rot + 90 : r.rot) * Math.PI) / 180;
    runs.push({ id, dept, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), gone: false, shiftX: 0, upright: Math.abs(Math.sin(along)) > 0.87 });
  }
  // two runs of one department side by side (a gondola's two faces): the left
  // one drops its badge and the right one centres over the pair
  for (const a of runs) {
    for (const b of runs) {
      if (a === b || a.gone || b.gone || a.dept !== b.dept) continue;
      if (b.x0 - a.x1 < -0.05 || b.x0 - a.x1 > 0.6) continue;
      const sideBySide = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (sideBySide < 0.5 * Math.min(a.y1 - a.y0, b.y1 - b.y0)) continue;
      a.gone = true;
      b.shiftX = (a.x0 + a.x1 - b.x0 - b.x1) / 4;
    }
  }
  // one department in rows set one behind another (within 4.5 m): the lower
  // row drops its badge, so the upper one's sits in the gap between the pair
  for (const a of runs) {
    if (a.upright) continue; // an upright run's badge is on the run, not in the gap
    for (const b of runs) {
      if (a === b || a.gone || b.gone || a.dept !== b.dept) continue;
      const shared = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      if (shared < 0.5 * Math.min(a.x1 - a.x0, b.x1 - b.x0)) continue;
      if (a.y0 + a.y1 - (b.y0 + b.y1) > 0 && Math.hypot(a.x0 + a.x1 - b.x0 - b.x1, a.y0 + a.y1 - b.y0 - b.y1) < 9) { a.gone = true; break; }
    }
  }
  const kept = runs.filter((x) => !x.gone);
  const out: DeptBadge[] = [];
  const boxOf = (el: RectElement): Box => {
    const xs = rectCorners(el.geom).map((p) => p.x);
    const ys = rectCorners(el.geom).map((p) => p.y);
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  };
  const shelfBoxes = elements.filter(isShelfRect).map((el) => ({ id: el.id, ...boxOf(el) }));

  // every badge written so far, the floor it lies over: the later ones step round these
  const placed: Box[] = [];

  // ── what a badge steps round ──
  // do two stretches of floor overlap? (two that but only touch — a badge set
  // exactly a line's width from an aisle's name — are clear of each other)
  const overlaps = (a: Box, b: Box) => a.x1 > b.x0 + 1e-6 && a.x0 < b.x1 - 1e-6 && a.y1 > b.y0 + 1e-6 && a.y0 < b.y1 - 1e-6;
  // does a line of text, `x0`..`x1` wide and centred on y, lie over this?
  type Blocker = (x0: number, x1: number, y: number) => boolean;
  // (two lines that but only touch — two badges sharing an aisle to the pixel — are clear of each other)
  const hits = (b: Box, x0: number, x1: number, y: number) => x1 > b.x0 && x0 < b.x1 && y + 6 / scale - 1e-6 > b.y0 && y - 6 / scale + 1e-6 < b.y1;
  const named: Blocker[] = [];
  for (const el of elements) {
    if (isShelfRect(el) && titleOnShelf(el)) named.push(overRect(el.geom, 6 / scale));
  }
  // A20: the names the map writes at this zoom — the areas' and the aisles',
  // each where it stands (lib/labelRoom)
  for (const b of taken) named.push((x0, x1, y) => hits(b, x0, x1, y));
  // ── upright runs: along the face ──
  if (kept.some((k) => k.upright)) {
    const uprightShelves = shelfBoxes.map(({ x0, x1, y0, y1 }) => ({ x0, x1, y0, y1 }));
    // the aisles' own names, standing upright in the aisles between the runs —
    // where each is written at this zoom (lib/labelRoom)
    const aisleNames = taken
      .filter((b) => b.kind === 'aisle' && b.vertical)
      .map((b) => ({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, half: b.half, fontPx: b.fontPx }));
    // a little smaller as the floor is zoomed out: a badge, the aisle's name
    // and the next face's badge share the aisle's width
    const widest = Math.min(11, Math.max(7.5, (11 * scale) / 13.2));
    for (const run of kept) {
      if (!run.upright) continue;
      const runPx = (run.y1 - run.y0) * scale;
      const size = Math.max(7.5, Math.min(widest, (runPx - 8) / (run.dept.length * 0.6)));
      // A20: the run has to show at least half the name's length, or the badge waits for a nearer zoom
      if ((run.y1 - run.y0) * scale < run.dept.length * size * 0.6 * BADGE_SHARE) continue;
      const half = ((run.dept.length * size * 0.6) / 2) / scale; // its length along the run
      const axisX = (run.x0 + run.x1) / 2 + run.shiftX;
      // beside its own face when another shelf stands back to back with it
      let side = 0;
      if (!run.shiftX) {
        const backs = (b: Box, east: boolean) => {
          const gap = east ? b.x0 - run.x1 : run.x0 - b.x1;
          return gap >= -0.05 && gap <= 0.6 && Math.min(run.y1, b.y1) - Math.max(run.y0, b.y0) >= 0.5 * (run.y1 - run.y0);
        };
        const east = uprightShelves.some((b) => b !== run && backs(b, true));
        const west = uprightShelves.some((b) => b !== run && backs(b, false));
        side = east && !west ? -1 : west && !east ? 1 : 0;
      }
      const x = axisX + side * (((run.x1 - run.x0) / 2) + (size / 2 + 0.5) / scale);
      // over the middle of the run, slid along it where an aisle's name stands there
      const cy = (run.y0 + run.y1) / 2;
      let y = cy;
      for (const a of aisleNames) {
        // the two columns of text: does this one reach the aisle's?
        if (Math.abs(a.x - x) > ((size + a.fontPx) / 2 + 0.5) / scale) continue;
        const need = half + a.half + 2 / scale;
        if (Math.abs(y - a.y) >= need) continue;
        const room = Math.max(0, (run.y1 - run.y0) / 2 - half) + 1.5; // may run a little past its own ends
        y = Math.min(cy + room, Math.max(cy - room, a.y + (y >= a.y ? need : -need)));
      }
      // A20: slid as far as its run allows, it still lies over a name that is
      // written, or over a badge placed before it — the other face's, in an
      // aisle too narrow for both: it gives way
      const across = size / 2 / scale;
      const along = (run.dept.length * size * 0.6) / 2 / scale;
      const box = { x0: x - across, x1: x + across, y0: y - along, y1: y + along };
      if (taken.some((b) => overlaps(box, b)) || placed.some((b) => overlaps(box, b))) continue;
      placed.push(box);
      out.push({ id: run.id, dept: run.dept, x, y, rotate: -90, size });
    }
  }

  // ── a face lying back to back with another: across its own face (A18) ──
  // Placed first, on the face, where its title will be: the badges written
  // below step round them. It has to fit: the face all but a line high on
  // screen (7 px, of the smallest name's 7.5), and the name within the
  // stretch of the row its department holds, clear of the department beside
  // it. Too long for that stretch, it goes to the aisle — unless the rest of
  // the row is the department's own, showing its titles: "Candy Bars" beside
  // it, the row is named, and the badge would be a second name for it.
  const lying = kept.filter((k) => !k.upright);
  const onFace = new Set<string>();
  const namedRow = new Set<string>();
  for (const run of lying) {
    if (!backedSides(run, shelfBoxes).on) continue;
    const facePx = (run.y1 - run.y0) * scale;
    const span = stretchOf(run, runs);
    const stretchPx = (span.x1 - span.x0) * scale;
    const size = Math.max(7.5, Math.min(11, facePx - 2, (stretchPx - 6) / (run.dept.length * 0.6)));
    if (facePx < 7) continue;
    if (run.dept.length * size * 0.6 > stretchPx - 4) {
      if (rowShowsTitles(run, span, departments, shelfBoxes, shelfById, titleOnShelf)) namedRow.add(run.id);
      continue;
    }
    const x = (span.x0 + span.x1) / 2;
    const halfW = (run.dept.length * size * 0.6) / 2 / scale;
    placed.push({ x0: x - halfW, x1: x + halfW, y0: run.y0, y1: run.y1 });
    out.push({ id: run.id, dept: run.dept, x, y: (run.y0 + run.y1) / 2, rotate: 0, size });
    onFace.add(run.id);
  }

  // ── every other shelf: under its run ──
  // each badge sits under its run, clear of the ones already placed, of a
  // shelf below it that is showing its own title (a table, a wall run) and of
  // the names the map writes: over any of them it would blot that name out.
  // Thin runs whose titles are not on the map at this zoom are not avoided:
  // a badge is wider than its run, and the gondolas step along diagonally
  // beside it, so avoiding them would push every badge below its whole row.
  // A face that could not carry its badge is written in the aisle it looks
  // onto instead, and stays in it: on the side of the face nothing stands
  // back to back with, 10 px from its edge — or as little of those 10 px as
  // 6, where the aisle is too narrow for the line opposite to keep its own
  // 10 — and never past the shelves across.
  for (const run of lying.filter((k) => !onFace.has(k.id) && !namedRow.has(k.id)).sort((a, b) => a.y1 - b.y1 || a.x0 - b.x0)) {
    // A20: as above — over the stretch of row the badge names (its run, and the runs of its department merged into it)
    const span = stretchOf(run, runs);
    const spanM = span.x1 - span.x0;
    if (spanM * scale < run.dept.length * 11 * 0.6 * BADGE_SHARE) continue;
    const backs = backedSides(run, shelfBoxes);
    const side: -1 | 1 = backs.below && !backs.above ? -1 : 1;
    const halfW = (run.dept.length * 3.2 + 3) / scale;
    const x = (run.x0 + run.x1) / 2 + run.shiftX;
    const aisle = backs.on ? openAcross(run, side, x - halfW, x + halfW, shelfBoxes) * scale : Infinity;
    const off = Math.max(6, Math.min(10, aisle - 22)) / scale;
    const start = (side < 0 ? run.y0 : run.y1) + side * off;
    const free = (y: number, aside: boolean) =>
      !placed.some((p) => hits(p, x - halfW, x + halfW, y)) && (aside || !named.some((under) => under(x - halfW, x + halfW, y)));
    // a clear spot within a few lines of the run, on into the open floor;
    // failing that, back where it started — a long shelf in the way must not
    // carry the badge far from its own. Where it started is clear of the
    // badges placed before it, or the badge is not written at all (A20): an
    // aisle too narrow for the line above's badge and its own has one name.
    const reach = Math.max(0, aisle - off * scale - 6) / scale;
    const settle = (lines: number, aside: boolean): number | null => {
      const limit = Math.min((13 * lines) / scale, reach);
      for (let y = start; side * (y - start) < limit; y += (side * 13) / scale) if (free(y, aside)) return y;
      return null;
    };
    const y = settle(4, false) ?? settle(10, true) ?? start;
    // A20: nowhere clear — of a badge placed before it, or of a name that is
    // written — it gives way, rather than lie over it
    if (placed.some((p) => hits(p, x - halfW, x + halfW, y)) || taken.some((b) => hits(b, x - halfW, x + halfW, y))) continue;
    placed.push({ x0: x - halfW, x1: x + halfW, y0: y - 6 / scale, y1: y + 6 / scale });
    out.push({ id: run.id, dept: run.dept, x, y, rotate: 0, size: 11 });
  }
  return out;
}

/** Whether another shelf stands back to back with a run lying along the floor
 *  — touching it, or within 0.6 m of it, over at least half its length —
 *  above it, below it, or both. */
function backedSides(run: Box & { id: string }, shelves: (Box & { id: string })[]): { above: boolean; below: boolean; on: boolean } {
  // how much of the run's length the shelves on one side of it lie along, taken together
  const cover = (side: -1 | 1): number => {
    const spans: [number, number][] = [];
    for (const b of shelves) {
      const gap = side < 0 ? run.y0 - b.y1 : b.y0 - run.y1;
      if (b.id === run.id || gap < -0.05 || gap > 0.6) continue;
      const a = Math.max(run.x0, b.x0);
      const c = Math.min(run.x1, b.x1);
      if (c > a) spans.push([a, c]);
    }
    spans.sort((p, q) => p[0] - q[0]);
    let total = 0;
    let end = -Infinity;
    for (const [a, c] of spans) {
      total += Math.max(0, c - Math.max(a, end));
      end = Math.max(end, c);
    }
    return total;
  };
  const above = cover(-1) >= 0.5 * (run.x1 - run.x0) - 1e-6;
  const below = cover(1) >= 0.5 * (run.x1 - run.x0) - 1e-6;
  return { above, below, on: above || below };
}

/** The stretch of its row a run's department holds around it: the run, and
 *  every run of the department set end to end with it on the same line — a
 *  badge written across a face is one name for the lot of them. */
function stretchOf(run: Box & { dept: string }, runs: (Box & { dept: string })[]): Box {
  const line = runs
    .filter((r) => r.dept === run.dept && Math.abs(r.y0 - run.y0) < 0.05 && Math.abs(r.y1 - run.y1) < 0.05)
    .sort((a, b) => a.x0 - b.x0);
  const i = line.indexOf(run);
  let a = i;
  let b = i;
  while (a > 0 && line[a]!.x0 - line[a - 1]!.x1 <= 0.05) a--;
  while (b < line.length - 1 && line[b + 1]!.x0 - line[b]!.x1 <= 0.05) b++;
  return { x0: line[a]!.x0, x1: line[b]!.x1, y0: run.y0, y1: run.y1 };
}

/** Whether a shelf of the run's department, set beside its stretch on the
 *  same line, shows its own title on the map — so naming the row. */
function rowShowsTitles(
  run: Box & { dept: string }, span: Box, departments: Map<string, string>, shelves: (Box & { id: string })[],
  shelfById: Map<string, MapElement>, titleOnShelf: (el: MapElement) => boolean,
): boolean {
  return shelves.some((b) => {
    const el = shelfById.get(b.id);
    return !!el && departments.get(b.id) === run.dept && Math.abs(b.y0 - run.y0) < 0.05 && Math.abs(b.y1 - run.y1) < 0.05
      && b.x1 > span.x0 - 0.05 && b.x0 < span.x1 + 0.05 && titleOnShelf(el);
  });
}

/** How far the floor lies open from one side of a run to the nearest shelf
 *  across it over a stretch of its row — the width of the aisle there.
 *  Open floor, without a shelf across, has no end. */
function openAcross(run: Box & { id: string }, side: -1 | 1, x0: number, x1: number, shelves: (Box & { id: string })[]): number {
  let far = Infinity;
  for (const b of shelves) {
    if (b.id === run.id || b.x1 <= x0 || b.x0 >= x1) continue;
    if (side < 0 ? b.y1 <= run.y0 + 0.05 : b.y0 >= run.y1 - 0.05) far = Math.min(far, side < 0 ? run.y0 - b.y1 : b.y0 - run.y1);
  }
  return far;
}

/** The department a zone records in its meta — the one its shelves belong to
 *  — where that is not the zone's own name ("Produce" holding Fresh Produce). */
function zoneDepartment(z: MapElement): string {
  const d = metaOf(z).department;
  return typeof d === 'string' ? d : '';
}
