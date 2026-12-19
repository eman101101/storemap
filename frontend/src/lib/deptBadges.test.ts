/** Where the 2D map writes each shelf's department — the badges a floor shows
 *  in place of group titles while it is zoomed out. */
import { describe, it, expect } from 'vitest';
import { layoutDeptBadges, type DeptBadge } from './deptBadges';
import { labelOptions, shelfTitle } from './mapLabels';
import { labelRoom, textPx } from './labelRoom';
import { parseElement } from '../types';
import type { MapElement, RectGeom } from '../types';

/** A shelf as the seeders write one: a rect (a vertical run is rot 90). */
const shelf = (id: string, r: RectGeom, label = '', meta: Record<string, unknown> = {}): MapElement =>
  parseElement({ id, floor_id: 'f1', type: 'shelf', shape: 'rect', geometry: JSON.stringify(r), label, color: '', meta: JSON.stringify(meta), z_index: 1 });
/** A vertical run through (cx, cy), `len` long and `depth` deep. */
const run = (cx: number, cy: number, len: number, depth = 0.65): RectGeom =>
  ({ x: cx - len / 2, y: cy - depth / 2, w: len, h: depth, rot: 90 });
const zone = (id: string, r: RectGeom, label: string, department?: string): MapElement =>
  parseElement({
    id, floor_id: 'f1', type: 'zone', shape: 'rect', geometry: JSON.stringify(r), label, color: '',
    meta: JSON.stringify(department ? { department } : {}), z_index: 0,
  });
const aisle = (id: string, pts: number[][], label: string): MapElement =>
  parseElement({ id, floor_id: 'f1', type: 'aisle', shape: 'polyline', geometry: JSON.stringify(pts), label, color: '', meta: '{}', z_index: 0 });

/** Is the shelf's own title on the map at this zoom? — as the canvas works it out. */
const titleOnShelf = (scale: number, showLabels: boolean) => (el: MapElement): boolean => {
  if (el.shape !== 'rect' || !el.label || !showLabels) return false;
  const o = labelOptions(el);
  if (o.hidden) return false;
  return shelfTitle(el.geom, el.label, o.px / scale, scale) !== 'hidden';
};
/** The badges for a floor: each shelf in the department `depts` names it by (Drinks unless said), at `scale` px per metre — beside the aisles whose signs are on the map, if any. */
function badges(elements: MapElement[], depts: Record<string, string> = {}, scale = 10, showLabels = true, signedAisles: { el: MapElement; categories: string[] }[] = []): DeptBadge[] {
  const departments = new Map(
    elements.filter((el) => el.type === 'shelf').map((el) => [el.id, depts[el.id] ?? 'Drinks'] as [string, string])
  );
  // as the canvas does: the names the map writes at this zoom are worked out first, and the badges step round them
  const room = labelRoom({ elements, scale, showLabels, signOf: () => undefined });
  return layoutDeptBadges({ departments, elements, scale, titleOnShelf: titleOnShelf(scale, showLabels), signedAisles, taken: room.taken }) ?? [];
}
/** One badge as it should be: its shelf and department exactly, its place to within rounding. */
const expectBadge = (b: DeptBadge, id: string, dept: string, x: number, y: number, rotate: number, size: number) => {
  expect(b.id).toBe(id);
  expect(b.dept).toBe(dept);
  expect(b.x).toBeCloseTo(x, 9);
  expect(b.y).toBeCloseTo(y, 9);
  expect(b.rotate).toBe(rotate);
  expect(b.size).toBeCloseTo(size, 9);
};
const ids = (out: DeptBadge[]) => out.map((b) => b.id);
const WALL_RUN = { x: 5.75, y: 12, w: 8.5, h: 0.65, rot: 0 };

describe('layoutDeptBadges — which shelves get a badge', () => {
  it('none while the floor shows no departments', () => {
    const w = shelf('w', WALL_RUN, 'Water & Sports Drinks');
    expect(layoutDeptBadges({ departments: null, elements: [w], scale: 10, titleOnShelf: () => false })).toBeNull();
  });

  it('none for a shelf whose own name already says its department', () => {
    expect(badges([shelf('w', WALL_RUN, 'Drinks')])).toEqual([]);
    // another name for the same department still takes its badge
    expect(ids(badges([shelf('w', WALL_RUN, 'Water & Sports Drinks')]))).toEqual(['w']);
  });

  it('none for a shelf whose own title is on the map — until the labels are off, or the floor is zoomed out past it', () => {
    // 14 px per metre: a 1 m shelf is deep enough to carry its title
    const titled = shelf('t', { x: 5.2, y: 4, w: 5.2, h: 1.0, rot: 0 }, 'Floral');
    expect(badges([titled], {}, 14)).toEqual([]);
    expect(badges([titled], {}, 14, false).map((b) => b.dept)).toEqual(['Drinks']);
    expect(badges([titled], {}, 5)).toHaveLength(1); // 5 px deep: too thin for its title
  });

  it('none for a shelf inside an area that names its department — by its own name, or by the one it records', () => {
    const table = shelf('t', { x: 2, y: 2, w: 2.9, h: 2.6, rot: 0 }, 'Melons & Citrus');
    const over = { x: 0, y: 0, w: 20, h: 14, rot: 0 };
    expect(badges([zone('z', over, 'Produce', 'Drinks'), table])).toEqual([]);
    expect(badges([zone('z', over, 'Drinks'), table])).toEqual([]);
    // an area of another department leaves the badge…
    expect(badges([zone('z', over, 'Produce', 'Fresh Produce'), table])).toHaveLength(1);
    // …and so does one that does not reach the shelf's middle
    expect(badges([zone('z', { x: 0, y: 0, w: 2, h: 14, rot: 0 }, 'Drinks'), table])).toHaveLength(1);
  });

  it('none for a department whose shelf is not on the floor, or is not a rectangle', () => {
    const departments = new Map([['missing', 'Drinks'], ['line', 'Drinks']]);
    const line = parseElement({ id: 'line', floor_id: 'f1', type: 'shelf', shape: 'polyline', geometry: JSON.stringify([[0, 0], [5, 5]]), label: '', color: '', meta: '{}', z_index: 0 });
    expect(layoutDeptBadges({ departments, elements: [line], scale: 10, titleOnShelf: () => false })).toEqual([]);
  });

  it('A16: none for a shelf beside an aisle whose sign names its department — the sign says it, where the badge was written over it', () => {
    const paper = { w: 'Paper & Cleaning', e: 'Paper & Cleaning' };
    const gondola = [shelf('w', run(10, 5, 8.5), 'Paper Towels'), shelf('e', run(10.65, 5, 8.5), 'Bleach')];
    expect(ids(badges(gondola, paper))).toEqual(['e']); // the pair named once
    const beside = aisle('a6', [[12, 0], [12, 24]], 'Aisle 6'); // 1.35 m from the east face: it lines the aisle
    expect(ids(badges(gondola, paper, 10, true, [{ el: beside, categories: ['Paper'] }]))).toEqual([]);
    // a sign that says other departments leaves the badge, and so does an aisle further off
    expect(ids(badges(gondola, paper, 10, true, [{ el: beside, categories: ['Dairy', 'Pet Care'] }]))).toEqual(['e']);
    const far = aisle('a8', [[16, 0], [16, 24]], 'Aisle 8');
    expect(ids(badges(gondola, paper, 10, true, [{ el: far, categories: ['Paper'] }]))).toEqual(['e']);
    // and the shelf's own department is matched by the word a sign writes it with
    expect(ids(badges(gondola, { w: 'Paper', e: 'Paper' }, 10, true, [{ el: beside, categories: ['Paper & Cleaning'] }]))).toEqual(['e']);
  });
});

describe('layoutDeptBadges — where the badge is written', () => {
  it('under a shelf that lies across the floor: 10 px below its run, 11 px high, at its middle', () => {
    const w = shelf('w', WALL_RUN, 'Water & Sports Drinks');
    // the run ends at 12.65 m and spans 5.75..14.25
    const out = badges([w], {}, 14);
    expect(out).toHaveLength(1);
    expectBadge(out[0]!, 'w', 'Drinks', 10, 12.65 + 10 / 14, 0, 11);
  });

  it('along a gondola: its two faces of one department are named once, over the pair, reading upward', () => {
    const gondola = [
      shelf('w', run(10, 5, 8.5), 'Chips & Pretzels'),
      shelf('e', run(10.65, 5, 8.5), 'Candy & Chocolate'),
    ];
    const both = { w: 'Snacks & Candy', e: 'Snacks & Candy' };
    // the pair spans 9.675..10.975: the west face's badge is dropped and the east one centres over the pair
    // (labels off: zoomed in far enough, the shelves' own titles are on the map and the badges stand down)
    const at = (scale: number) => badges(gondola, both, scale, false);
    expect(at(10)).toHaveLength(1);
    expectBadge(at(10)[0]!, 'e', 'Snacks & Candy', 10.325, 5, -90, (11 * 10) / 13.2);
    // a little smaller as the floor zooms out, but never under 7.5 px…
    expectBadge(at(8)[0]!, 'e', 'Snacks & Candy', 10.325, 5, -90, 7.5);
    // …and no larger than 11 px
    expectBadge(at(20)[0]!, 'e', 'Snacks & Candy', 10.325, 5, -90, 11);
  });

  it('a short run keeps 7.5 px, though its name cannot fit it', () => {
    expectBadge(badges([shelf('s', run(10, 5, 2))], {}, 10)[0]!, 's', 'Drinks', 10, 5, -90, 7.5);
  });

  it('each face of a gondola of two departments is named beside its own face, and slides clear of the aisle’s name', () => {
    // a 24 m gondola: two faces of different departments
    const gondola = [
      shelf('w', run(10, 12, 24), 'Chips & Pretzels'),
      shelf('e', run(10.65, 12, 24), 'Cereal'),
    ];
    const two = { w: 'Snacks & Candy', e: 'Breakfast & Coffee' };
    const byId = (out: DeptBadge[]) => Object.fromEntries(out.map((b) => [b.id, b]));
    // one department per face: each is written just outside its own face, so the aisle on either side of the
    // gondola reads the department it leads past — never a pile of text under the run
    const plain = byId(badges(gondola, two));
    expect(Object.keys(plain).sort()).toEqual(['e', 'w']);
    expect(plain.w!.x).toBeLessThan(9.675); // outside the west face
    expect(plain.e!.x).toBeGreaterThan(10.975); // outside the east face
    expect([plain.w!.rotate, plain.e!.rotate]).toEqual([-90, -90]); // reading upward
    expect(plain.w!.y).toBeCloseTo(12, 9); // over the middle of the run
    expect(plain.e!.y).toBeCloseTo(12, 9);

    // an aisle's name stands in the aisle the east badge reaches into: the badge slides along its run, away from it.
    // The badge reaches 4.5 m either side of its centre; the aisle's name — "AISLE 2", 46 px in the map's bold —
    // as far as the browser sets it (lib/labelRoom); and 0.2 m is left between.
    const nameHalf = textPx('AISLE 2', 12.5, true) / 10 / 2;
    const withAisle = byId(badges([...gondola, aisle('a2', [[12, 0], [12, 24]], 'Aisle 2')], two));
    expect(withAisle.e!.y).toBeCloseTo(12 + 4.5 + nameHalf + 0.2, 9);
    expect(withAisle.w!.y).toBeCloseTo(12, 9); // the west badge, clear of the aisle, stays put
    // …only while names are on the map
    const noLabels = byId(badges([...gondola, aisle('a2', [[12, 0], [12, 24]], 'Aisle 2')], two, 10, false));
    expect(noLabels.e!.y).toBeCloseTo(12, 9);
  });

  it('A20: an upright badge that would lie over a name that is written gives way where its run has no room to slide', () => {
    // an 8 m gondola of two departments, and an aisle's name lying across the aisle the east badge reaches into
    const gondola = [shelf('w', run(10, 6, 8), 'Chips & Pretzels'), shelf('e', run(10.65, 6, 8), 'Cereal')];
    const two = { w: 'Snacks & Candy', e: 'Breakfast & Coffee' };
    expect(ids(badges(gondola, two))).toEqual(['w', 'e']);
    const across = aisle('a9', [[10.5, 7], [14, 7]], 'Aisle 9');
    // the east badge would lie over it at every place its run allows: it is not written. The west badge, clear of it, stays.
    const out = badges([...gondola, across], two);
    expect(ids(out)).toEqual(['w']);
    expectBadge(out[0]!, 'w', 'Snacks & Candy', 10 - 0.325 - (8.333333333 / 2 + 0.5) / 10, 6, -90, 11 * 10 / 13.2);
    // the name gone from the map, it is written again
    expect(ids(badges([...gondola, across], two, 10, false))).toEqual(['w', 'e']);
  });

  it('A20: in an aisle too narrow for two badges, only the first is written', () => {
    const near = [shelf('aw', run(10, 5, 12), 'Chips & Pretzels'), shelf('ae', run(10.65, 5, 12), 'Cereal')];
    const far = (west: number) => [shelf('bw', run(west, 5, 12), 'Paper Towels'), shelf('be', run(west + 0.65, 5, 12), 'Bleach')];
    const four = { aw: 'Snacks & Candy', ae: 'Breakfast & Coffee', bw: 'Paper & Cleaning', be: 'Household' };
    // 0.7 m between the gondolas — 7 px at this zoom: one column of text fits, and the badge placed first keeps it
    expect(ids(badges([...near, ...far(12)], four))).toEqual(['aw', 'ae', 'be']);
    // 2 m between them: both are written
    expect(ids(badges([...near, ...far(13.3)], four))).toEqual(['aw', 'ae', 'bw', 'be']);
  });

  it('A20: a badge with nowhere under its run clear of the names written there is not written at all', () => {
    const under = () => shelf('w', { x: 4, y: 2, w: 10, h: 1.3, rot: 0 }, 'Paper Towels');
    // two areas' names under the run, two lines apart: each of the four lines the badge could step to lies over one of them
    const names = [
      zone('a', { x: -1, y: 1.95, w: 20, h: 6, rot: 0 }, 'Storage & Organization'),
      zone('b', { x: -1, y: 4.55, w: 20, h: 6, rot: 0 }, 'Dairy & Fresh'),
    ];
    expectBadge(badges([under()], {}, 10)[0]!, 'w', 'Drinks', 9, 4.3, 0, 11);
    expect(badges([under(), ...names], {}, 10)).toEqual([]);
  });

  it('A20: a badge waits for a nearer zoom while its run is shorter on screen than half its name', () => {
    // the shelves' own titles are hidden, so the badge stands in for them at any zoom
    const table = shelf('t', { x: 4, y: 2, w: 2.4, h: 1.3, rot: 0 }, 'Melons & Citrus', { labelHidden: true });
    const stores = { t: 'Storage & Organization' }; // 22 letters: 145 px at 11 px
    expect(badges([table], stores, 10)).toEqual([]); // the run is 24 px on screen
    expect(badges([table], stores, 30)).toEqual([]); // 72 px: still under half the name
    expectBadge(badges([table], stores, 40)[0]!, 't', 'Storage & Organization', 5.2, 3.3 + 10 / 40, 0, 11); // 96 px
    // the same rule along an upright run
    const upright = shelf('u', run(10, 5, 3), 'Cereal', { labelHidden: true });
    expect(badges([upright], { u: 'Breakfast & Coffee' }, 10)).toEqual([]); // 30 px, for a name of 81
    expect(badges([upright], { u: 'Breakfast & Coffee' }, 40)).toHaveLength(1);
  });

  it('one department in rows one behind another is named once: under the back row, in the aisle between them', () => {
    const rows = (front: number) => [
      shelf('back', { x: 2, y: 4, w: 6, h: 1.3, rot: 0 }, 'Sheet Sets'),
      shelf('front', { x: 2, y: front, w: 6, h: 1.3, rot: 0 }, 'Pillows'),
    ];
    const one = { back: 'Home & Bedding', front: 'Home & Bedding' };
    // the back row ends at 5.3 m: the badge sits 10 px below it, in the aisle
    const wide = badges(rows(8), one, 10, false);
    expect(wide).toHaveLength(1);
    expectBadge(wide[0]!, 'back', 'Home & Bedding', 5, 6.3, 0, 11);
    expect(ids(badges(rows(6), one, 10, false))).toEqual(['back']); // a narrow aisle: the badge is not moved off the back row
    // 8.35 m between the rows' middles — further than 4.5 m: both are named
    expect(ids(badges(rows(13), one, 10, false)).sort()).toEqual(['back', 'front']);
    // so are two rows that do not stand over one another
    const aside = [
      shelf('back', { x: 2, y: 4, w: 6, h: 1.3, rot: 0 }),
      shelf('front', { x: 7, y: 6, w: 6, h: 1.3, rot: 0 }),
    ];
    expect(ids(badges(aside, one, 10, false)).sort()).toEqual(['back', 'front']);
  });

  it('a badge under a run steps down below an area’s name on the floor there', () => {
    // 14 px per metre
    const S = 14;
    const under = 12.65 + 10 / S; // the run ends at 12.65 m; the badge sits 10 px below…
    const line = 13 / S; // …and one line of text further down for each step
    const wallRun = () => shelf('w', WALL_RUN, 'Water & Sports Drinks');
    const badgeOf = (rest: MapElement[]) => badges([wallRun(), ...rest], { angled: 'Fresh Produce' }, S).find((b) => b.id === 'w')!;

    // an area's name on the floor just under the run is cleared
    expect(badgeOf([zone('z', { x: 5.2, y: 12.9, w: 5.2, h: 1.2, rot: 0 }, 'Floral')]).y).toBeCloseTo(under + 2 * line, 9);
    // the area's floor alone is no obstacle, only its name: a wide area whose name sits well away
    expect(badgeOf([zone('z2', { x: 0, y: 13.4, w: 40, h: 6, rot: 0 }, 'Checkouts')]).y).toBeCloseTo(under, 9);
    // a diagonal shelf is tested by its real footprint, not by the box around it: a line that crosses that box
    // but never the shelf itself is clear of it
    expect(badgeOf([shelf('angled', { x: 2.8, y: 7.35, w: 14.4, h: 1.3, rot: 315 }, 'Potatoes & Onions')]).y).toBeCloseTo(under, 9);
  });

  it('with no clear spot within four lines, the badge comes back under its own run rather than far below it', () => {
    const S = 14;
    // a deep table under the middle of the run, showing its title: each of the four lines would lie over it
    const out = badges(
      [shelf('w', WALL_RUN, 'Water & Sports Drinks'), shelf('table', { x: 8, y: 13.0, w: 4, h: 5.0, rot: 0 }, 'Melons')],
      { table: 'Fresh Produce' }, S
    );
    expectBadge(out.find((b) => b.id === 'w')!, 'w', 'Drinks', 10, 12.65 + 10 / S, 0, 11);
  });

  it('two badges never lie over each other: the lower run’s steps down past the upper’s', () => {
    const dairy = shelf('a', { x: 2, y: 2, w: 4, h: 0.5, rot: 0 });
    const bakery = (y: number) => shelf('b', { x: 2, y, w: 4, h: 0.5, rot: 0 });
    const two = { a: 'Dairy', b: 'Bakery' };
    // "Dairy" sits 1 m below its run (y = 3.5). "Bakery" would sit at 4.65, over its lower edge: it goes a line lower
    const over = badges([bakery(3.15), dairy], two);
    expectBadge(over.find((b) => b.id === 'a')!, 'a', 'Dairy', 4, 3.5, 0, 11);
    expectBadge(over.find((b) => b.id === 'b')!, 'b', 'Bakery', 4, 4.65 + 13 / 10, 0, 11);
    // 0.4 m lower and it clears "Dairy": it stays 1 m below its own run
    const clear = badges([bakery(3.55), dairy], two);
    expectBadge(clear.find((b) => b.id === 'b')!, 'b', 'Bakery', 4, 5.05, 0, 11);
  });

  it('a face lying back to back with another along the floor — a gondola’s, turned across the map — carries its badge across its own face, where its title will be', () => {
    // a gondola lying east to west: a north face of two shelves in one department, a south face in another.
    // Labels off: zoomed in far enough for the shelves' own titles, the badges stand down.
    const gondola = [
      shelf('north', { x: 4, y: 6, w: 6, h: 0.6, rot: 0 }, 'Cereal & Breakfast Bars'),
      shelf('north-e', { x: 10, y: 6, w: 6, h: 0.6, rot: 0 }, 'Canned Soup & Beans'),
      shelf('south', { x: 4, y: 6.6, w: 12, h: 0.6, rot: 0 }, 'Potato Chips & Pretzels'),
    ];
    const three = { north: 'Grocery', 'north-e': 'Grocery', south: 'Snacks' };
    // 20 px per metre: each face is 12 px deep, and holds a 10 px name over the middle of it
    const out = badges(gondola, three, 20, false);
    expect(ids(out)).toEqual(['north-e', 'south']); // the row's Grocery shelves are named once
    expectBadge(out[0]!, 'north-e', 'Grocery', 10, 6.3, 0, 10);
    expectBadge(out[1]!, 'south', 'Snacks', 10, 6.9, 0, 10);
    // under the run instead, the north face's fell over the south face, and the south face's over it: never under it
    for (const b of out) expect(b.y).not.toBeCloseTo(6.6 + 10 / 20, 3);
  });

  it('the name across a face is sized to it, and written over the whole stretch of the row its department holds', () => {
    // two 1.1 m shelves of one department along a 0.53 m face, at 32 px per metre (the face is 17 px deep)
    const row = () => [
      shelf('a', { x: 4, y: 6, w: 1.1, h: 0.53, rot: 0 }, 'First Aid & Pain Relief'),
      shelf('b', { x: 5.1, y: 6, w: 1.1, h: 0.53, rot: 0 }, 'Vitamins & Cold Medicine'),
      shelf('south', { x: 4, y: 6.53, w: 2.2, h: 0.53, rot: 0 }, 'Motor Oil & Wiper Blades'),
    ];
    const out = badges(row(), { a: 'Personal Care', b: 'Personal Care', south: 'Auto Care' }, 32, false);
    // "Personal Care" is too long for either shelf alone: at 8.26 px it fits the 2.2 m the two hold, over their middle
    const care = (2.2 * 32 - 6) / (13 * 0.6);
    expectBadge(out.find((b) => b.id === 'b')!, 'b', 'Personal Care', 5.1, 6.265, 0, care);
    // a short name is 11 px, the largest a badge is
    expectBadge(out.find((b) => b.id === 'south')!, 'south', 'Auto Care', 5.1, 6.795, 0, 11);
    // a shelf of the department showing its own title is no part of the stretch: the badge is not written over its name.
    // Too long for what is left of the row, it goes above the row instead, in the aisle the face looks onto
    const titled = badges(
      [
        shelf('bars', { x: 4, y: 6, w: 3, h: 0.53, rot: 0 }, 'Candy Bars'),
        shelf('gummy', { x: 7, y: 6, w: 2, h: 0.53, rot: 0 }, 'Gummy Candy & Peanut Butter Cups'),
        shelf('hard', { x: 4, y: 6.53, w: 5, h: 0.53, rot: 0 }, 'Hard Candy & Licorice'),
      ],
      { bars: 'Candy & Chocolate', gummy: 'Candy & Chocolate', hard: 'Sweets' }, 32
    );
    // the row is the department's own, and shows its titles: named by them, it takes no second name
    expect(titled).toEqual([]);
    // a row of another department beside it is no name for this one: the badge goes above the row, in the aisle
    const beside = badges(
      [
        shelf('bars', { x: 4, y: 6, w: 3, h: 0.53, rot: 0 }, 'Candy Bars'),
        shelf('gummy', { x: 7, y: 6, w: 2, h: 0.53, rot: 0 }, 'Gummy Candy & Peanut Butter Cups'),
        shelf('hard', { x: 4, y: 6.53, w: 5, h: 0.53, rot: 0 }, 'Hard Candy & Licorice'),
      ],
      { bars: 'Sweets', gummy: 'Candy & Chocolate', hard: 'Sweets' }, 32
    );
    expectBadge(beside.find((b) => b.id === 'gummy')!, 'gummy', 'Candy & Chocolate', 8, 6 - 10 / 32, 0, 11);
  });

  it('a face too thin on screen for a line is named in the aisle it looks onto — the side of it nothing stands back to back with', () => {
    const gondola = [
      shelf('north', { x: 4, y: 6, w: 6, h: 0.4, rot: 0 }, 'Cereal & Breakfast Bars'),
      shelf('south', { x: 4, y: 6.4, w: 6, h: 0.4, rot: 0 }, 'Potato Chips & Pretzels'),
    ];
    const two = { north: 'Grocery', south: 'Snacks' };
    // 0.4 m faces at 20 px per metre are 8 px: a line fits — 7.5 px, the smallest name, over the middle of each
    const onFace = badges(gondola, two, 20, false);
    expectBadge(onFace.find((b) => b.id === 'north')!, 'north', 'Grocery', 7, 6.2, 0, 7.5);
    expectBadge(onFace.find((b) => b.id === 'south')!, 'south', 'Snacks', 7, 6.6, 0, 7.5);
    // at 17 px per metre they are 6.8 px: too thin. The north face's badge goes above it, the south face's below —
    // each into its own aisle, 10 px from the face — never between the two, over the other's face
    const inAisle = badges(gondola, two, 17, false);
    expectBadge(inAisle.find((b) => b.id === 'north')!, 'north', 'Grocery', 7, 6 - 10 / 17, 0, 11);
    expectBadge(inAisle.find((b) => b.id === 'south')!, 'south', 'Snacks', 7, 6.8 + 10 / 17, 0, 11);
    // a shelf that stands alone on the floor, with open floor on either side of it, keeps its badge under its run
    expectBadge(badges([shelf('table', { x: 4, y: 6, w: 6, h: 0.4, rot: 0 })], {}, 17, false)[0]!, 'table', 'Drinks', 7, 6.4 + 10 / 17, 0, 11);
  });

  it('in an aisle narrower than two lines at 10 px, the badge sits nearer its face, clear of the badge opposite', () => {
    // a wall run 1.4 m above the gondola's north face: 28 px between them at 20 px per metre, and the face 6.8 px deep
    const S = 20;
    const floor = [
      shelf('wall', { x: 0, y: 4.6, w: 12, h: 0.6, rot: 0 }, 'Milk, Yogurt & Cheese'),
      shelf('north', { x: 4, y: 6.6, w: 6, h: 0.34, rot: 0 }, 'Cereal & Breakfast Bars'),
      shelf('south', { x: 4, y: 6.94, w: 6, h: 0.34, rot: 0 }, 'Potato Chips & Pretzels'),
    ];
    const depts = { wall: 'Dairy', north: 'Grocery', south: 'Snacks' };
    const out = badges(floor, depts, S, false);
    // the wall run's badge is under the run as always, 10 px below it; the face's would lie over it — it sits 6 px
    // above its own face instead, a line clear of the wall run's, but for the hair between them
    expectBadge(out.find((b) => b.id === 'wall')!, 'wall', 'Dairy', 6, 5.2 + 10 / S, 0, 11);
    expectBadge(out.find((b) => b.id === 'north')!, 'north', 'Grocery', 7, 6.6 - 6 / S, 0, 11);
    expectBadge(out.find((b) => b.id === 'south')!, 'south', 'Snacks', 7, 7.28 + 10 / S, 0, 11);
    // with the aisle to itself the face's badge is the full 10 px from the face
    const alone = badges(floor.slice(1), depts, S, false);
    expectBadge(alone.find((b) => b.id === 'north')!, 'north', 'Grocery', 7, 6.6 - 10 / S, 0, 11);
  });

  it('a shelf standing close in front of a wall run has the wall run’s badge moved onto the run itself, where its title will be', () => {
    // 14 px per metre: a 0.65 m run is 9 px deep — a line fits across it
    const S = 14;
    const w = shelf('w', WALL_RUN, 'Water & Sports Drinks');
    // under the run the badge lay over the shelf in front (it shows its title, or is too thin to)
    for (const front of [
      shelf('floral', { x: 5.2, y: 13.0, w: 5.2, h: 1.0, rot: 0 }, 'Floral'),
      shelf('other', { x: 5.2, y: 13.0, w: 5.2, h: 0.65, rot: 0 }, 'Paper Towels'),
    ]) {
      const out = badges([w, front], { floral: 'Outdoor & Garden', other: 'Paper & Cleaning' }, S);
      expectBadge(out.find((b) => b.id === 'w')!, 'w', 'Drinks', 10, 12.325, 0, 7.5);
    }
    // a shelf in front that covers less than half the run does not: the badge is under the run, as any lone shelf's is
    const aside = badges([w, shelf('other', { x: 8, y: 13.0, w: 4, h: 0.65, rot: 0 }, 'Paper Towels')], { other: 'Paper & Cleaning' }, S);
    expectBadge(aside.find((b) => b.id === 'w')!, 'w', 'Drinks', 10, 12.65 + 10 / S, 0, 11);
  });
});
