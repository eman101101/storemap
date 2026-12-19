/** How the 2D map writes names on shelves and departments under them — the
 *  rules a floor of vertical gondolas needs to stay readable. */
import { describe, it, expect, beforeAll } from 'vitest';
import { render } from '@testing-library/react';
import MapCanvas from './MapCanvas';
import { readingAngle, shelfTitle } from '../lib/mapLabels';
import { textPx } from '../lib/labelRoom';
import { inkOn } from '../lib/mapColors';
import { parseElement } from '../types';
import type { Floor, MapElement, Product, ProductLocation } from '../types';
import type { RectGeom } from '../types';

// jsdom has no ResizeObserver — MapCanvas sizes itself with one
beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

const floor: Floor = {
  id: 'f1', store_id: 's1', name: 'Main', level: 0, width_m: 20, height_m: 14, background_url: '',
};

/** A shelf as the seeders write one: a long rect (a vertical run is rot 90), in its department's colour. */
const shelf = (id: string, r: RectGeom, label: string, department: string, color = '#e2663a', meta: Record<string, unknown> = {}): MapElement =>
  parseElement({
    id, floor_id: 'f1', type: 'shelf', shape: 'rect', geometry: JSON.stringify(r),
    label, color, meta: JSON.stringify({ department, ...meta }), z_index: 1,
  });
/** A vertical run through (cx, cy), `len` long and `depth` deep. */
const run = (cx: number, cy: number, len: number, depth = 0.65): RectGeom =>
  ({ x: cx - len / 2, y: cy - depth / 2, w: len, h: depth, rot: 90 });

const texts = (container: HTMLElement, content: string) =>
  [...container.querySelectorAll('text')].filter((t) => t.textContent === content);

const draw = (elements: MapElement[], scale: number, extra: { pins?: { location: ProductLocation; product: Product }[]; showLabels?: boolean; focusPinId?: string; selectedId?: string; viewport?: { scale: number; tx: number; ty: number } } = {}) =>
  render(
    <MapCanvas
      floor={floor}
      elements={elements}
      pins={extra.pins ?? []}
      viewport={extra.viewport ?? { scale, tx: 0, ty: 0 }}
      onViewport={() => {}}
      showDepartments
      showLabels={extra.showLabels}
      focusPinId={extra.focusPinId}
      selectedId={extra.selectedId}
    />
  ).container;

describe('shelfTitle — a long shelf carries its name along it', () => {
  it('is hidden while the shelf is too thin on screen to hold it, and shrinks with the shelf', () => {
    const vertical = run(10, 5, 8.5);
    expect(shelfTitle(vertical, 'Chips & Pretzels', 12.5 / 14, 14)).toBe('hidden'); // 6.5 px deep
    const near = shelfTitle(vertical, 'Chips & Pretzels', 12.5 / 20, 20);
    expect(near).not.toBe('hidden');
    expect((near as { size: number }).size * 20).toBeCloseTo(0.65 * 20 * 0.72, 5); // the depth decides, not the 12.5 px default
    // and never larger than the default
    expect(shelfTitle({ x: 0, y: 0, w: 12, h: 2, rot: 0 }, 'Meat', 12.5 / 20, 20)).toEqual({ size: 12.5 / 20, rotate: 0 });
  });

  it('is hidden when the name cannot fit the run, even at the smallest size', () => {
    expect(shelfTitle(run(10, 5, 2), 'x'.repeat(40), 12.5 / 20, 20)).toBe('hidden');
    const long = { x: 0, y: 0, w: 40, h: 1.3, rot: 0 };
    expect(shelfTitle(long, 'x'.repeat(40), 12.5 / 20, 20)).toEqual({ size: 12.5 / 20, rotate: 0 }); // it fits at full size
  });

  it('reads bottom to top on a vertical run and never upside down', () => {
    const turn = (rot: number) => {
      const t = shelfTitle({ x: 0, y: 0, w: 8, h: 1.3, rot }, 'Chips & Pretzels', 12.5 / 30, 30);
      expect(t).not.toBe('hidden');
      return (t as { rotate: number }).rotate; // in the rect's own frame
    };
    expect(turn(90)).toBe(180); // a rot-90 rect's text turned to read upward
    expect(turn(100)).toBe(180); // just past upright: turned back to read upward
    expect(turn(0)).toBe(0);
    expect(turn(45)).toBe(0); // down-right reads fine
    expect(turn(315)).toBe(0); // up-right reads fine
    expect(turn(180)).toBe(180);
    // steep is steep, whichever side of upright: 75° reads upward like 100° does
    expect(turn(75)).toBe(180);
    expect(turn(80)).toBe(180);
    expect(turn(60)).toBe(0); // and 60° is still a shallow enough slope to read down
    // already reading upward, just short of upright: left alone
    expect(turn(260)).toBe(0);
    expect(turn(300)).toBe(0);
    // a tall unrotated rect (a vertical shelf drawn as one) reads upward too
    expect(shelfTitle({ x: 0, y: 0, w: 1.3, h: 8, rot: 0 }, 'Chips & Pretzels', 12.5 / 30, 30)).toEqual({ size: 12.5 / 30, rotate: -90 });
  });

  it('writes a display table’s name across its middle — only once the name fits its width on screen', () => {
    expect(shelfTitle({ x: 0, y: 0, w: 2.9, h: 2.6, rot: 0 }, 'Melons & Citrus', 12.5 / 20, 20)).toBe('hidden'); // 105 px of name, 58 px of table
    expect(shelfTitle({ x: 0, y: 0, w: 6, h: 2.6, rot: 0 }, 'Melons & Citrus', 12.5 / 20, 20)).toEqual({ size: 12.5 / 20, rotate: 0 });
    expect(shelfTitle({ x: 0, y: 0, w: 2.6, h: 2.9, rot: 0 }, 'Melons & Citrus', 12.5 / 60, 60)).toEqual({ size: 12.5 / 60, rotate: 0 }); // a little deeper than wide: still across
    expect(shelfTitle({ x: 0, y: 0, w: 6, h: 2.6, rot: 180 }, 'Melons & Citrus', 12.5 / 20, 20)).toEqual({ size: 12.5 / 20, rotate: 180 }); // never upside down
  });
});

describe('inkOn — the ink is chosen from the fill it has to read on', () => {
  it('is dark on light fills and white on dark ones', () => {
    expect(inkOn('#efc24a')).toBe('#1b1f27'); // dairy yellow
    expect(inkOn('#5db1ec')).toBe('#1b1f27'); // frozen light blue
    expect(inkOn('#e7d5a8')).toBe('#1b1f27'); // the default shelf beige
    expect(inkOn('#3e4a52')).toBe('#ffffff'); // auto-care charcoal
    expect(inkOn('#7b5aa6')).toBe('#ffffff'); // wine purple
  });
});

describe('MapCanvas names', () => {
  it('writes a vertical shelf’s name along it, in the ink its fill reads with', () => {
    const container = draw([shelf('a', run(10, 5, 8.5), 'Chips & Pretzels', 'Snacks & Candy', '#e2663a')], 20);
    const [label] = texts(container, 'Chips & Pretzels');
    expect(label).toBeTruthy();
    expect(label!.getAttribute('transform')).toBe('rotate(180 10 5)'); // turned about the rect's centre to read upward
    expect(label!.getAttribute('fill')).toBe('#ffffff'); // white on the snacks orange-red
    expect(label!.classList.contains('el-label')).toBe(false); // the theme's label colour would not read on a coloured shelf
  });

  it('writes a dark shelf’s name in white', () => {
    const container = draw([shelf('a', { x: 2, y: 3, w: 10, h: 1.5, rot: 0 }, 'Motor Oil & Car Care', 'Auto Care', '#3e4a52')], 20);
    expect(texts(container, 'Motor Oil & Car Care')[0]!.getAttribute('fill')).toBe('#ffffff');
  });

  it('writes no name, and a department badge instead, while the shelf is too thin on screen', () => {
    const elements = [
      shelf('w', run(10, 5, 8.5), 'Chips & Pretzels', 'Snacks & Candy'),
      shelf('e', run(10.65, 5, 8.5), 'Candy & Chocolate', 'Snacks & Candy'),
    ];
    // 14 px per metre: the sections are open, and the shelf is still too thin for its name
    const far = draw(elements, 14);
    expect(texts(far, 'Chips & Pretzels')).toHaveLength(0);
    // the two faces of the gondola are named once, along the pair — where their own titles
    // will be, turned the same way — so zooming never turns the text over
    const badges = texts(far, 'Snacks & Candy');
    expect(badges).toHaveLength(1);
    expect(badges[0]!.getAttribute('x')).toBe('10.325'); // the pair spans 9.675..10.975
    expect(badges[0]!.getAttribute('y')).toBe('5'); // over the middle of the run
    expect(badges[0]!.getAttribute('transform')).toBe('rotate(-90 10.325 5)'); // reading upward
    expect(Number(badges[0]!.getAttribute('font-size')) * 14).toBeCloseTo(11, 5); // as wide as a badge is

    const near = draw(elements, 20);
    expect(texts(near, 'Chips & Pretzels')).toHaveLength(1);
    expect(texts(near, 'Candy & Chocolate')).toHaveLength(1);
    expect(texts(near, 'Snacks & Candy')).toHaveLength(0); // the titles say more than the department does
  });

  it('A16: a shelf’s title waits for the sections’ zoom — deep enough to hold it or not — and its department stands in', () => {
    // Walmart’s full view in 2D is 13 px to a metre: a 2 m shelf is 26 px deep there, and went unnamed
    const deep = [shelf('w', { x: 2, y: 3, w: 12, h: 2, rot: 0 }, 'Ground Meat & Pork', 'Meat & Seafood', '#d93a42')];
    const full = draw(deep, 13);
    expect(texts(full, 'Ground Meat & Pork')).toHaveLength(0);
    expect(texts(full, 'Meat & Seafood')).toHaveLength(1); // the floor’s directory, in place of titles
    const step = draw(deep, 14);
    expect(texts(step, 'Ground Meat & Pork')).toHaveLength(1);
    expect(texts(step, 'Meat & Seafood')).toHaveLength(0);
  });

  it('gives a display table its title or its department’s badge, never both', () => {
    // about as deep as it is long: the title sits across its middle once it fits, until then the badge names the department
    const table = (scale: number) => draw([shelf('t', { x: 2, y: 2, w: 4.5, h: 4.1, rot: 0 }, 'Root Vegetables', 'Fresh Produce', '#55a64f')], scale);
    expect(texts(table(14), 'Root Vegetables')).toHaveLength(0);
    expect(texts(table(14), 'Fresh Produce')).toHaveLength(1);
    expect(texts(table(30), 'Root Vegetables')).toHaveLength(1);
    expect(texts(table(30), 'Fresh Produce')).toHaveLength(0);
  });

  it('does not repeat a department under shelves inside an area that already names it', () => {
    // "Produce" holds Fresh Produce: the area records that in its meta, and the tables inside need no badge of their own
    const area = (department: string | null) =>
      parseElement({
        id: 'z', floor_id: 'f1', type: 'zone', shape: 'rect', geometry: JSON.stringify({ x: 0, y: 0, w: 20, h: 14, rot: 0 }),
        label: 'Produce', color: '#55a64f', meta: JSON.stringify({ department: department ?? 'Produce' }), z_index: 0,
      });
    // (3.4 m wide: a run has to show half its badge's length — A20 in lib/deptBadges — and 13 letters at 11 px need 43 px)
    const table = shelf('t', { x: 2, y: 2, w: 3.4, h: 2.6, rot: 0 }, 'Melons & Citrus', 'Fresh Produce', '#55a64f');
    expect(texts(draw([area('Fresh Produce'), table], 14), 'Fresh Produce')).toHaveLength(0);
    expect(texts(draw([area(null), table], 14), 'Fresh Produce')).toHaveLength(1); // an area of another name leaves the badge
    // an area is often a tint and a named piece: the tint alone speaks for the shelves it covers
    const tint = area('Fresh Produce');
    expect(texts(draw([{ ...tint, label: '' }, table], 14), 'Fresh Produce')).toHaveLength(0);
    expect(texts(draw([shelf('f', { x: 2, y: 6, w: 8, h: 1.3, rot: 0 }, 'Frozen Pizza', 'Frozen', '#5db1ec'), table], 14), 'Fresh Produce')).toHaveLength(1);
  });

  it('names each face of a gondola beside that face, and slides clear of the aisle’s own name', () => {
    // a 24 m gondola: two faces of different departments
    const gondola = [
      shelf('w', run(10, 12, 24), 'Chips & Pretzels', 'Snacks & Candy'),
      shelf('e', run(10.65, 12, 24), 'Cereal', 'Breakfast & Coffee', '#9a6b45'),
    ];
    const badge = (container: HTMLElement, name: string) => texts(container, name)[0]!;
    const plain = draw(gondola, 10);
    // one department per face: each is written just outside its own face, so the aisle on either
    // side of the gondola reads the department it leads past — never a pile of text under the run
    const west = badge(plain, 'Snacks & Candy');
    const east = badge(plain, 'Breakfast & Coffee');
    expect(Number(west.getAttribute('x'))).toBeLessThan(9.675); // outside the west face
    expect(Number(east.getAttribute('x'))).toBeGreaterThan(10.975); // outside the east face
    expect(west.getAttribute('transform')).toMatch(/^rotate\(-90 /);
    expect(east.getAttribute('transform')).toMatch(/^rotate\(-90 /);
    expect(west.getAttribute('y')).toBe('12');
    expect(east.getAttribute('y')).toBe('12');

    // an aisle's name stands in the aisle the east badge reaches into: the badge slides along its
    // run, away from it; the west badge, clear of the aisle, stays over the middle
    // (17 m of strip: at this zoom its sign has no room along it, so it is named. A16: where an
    // aisle IS signed, a shelf whose department the sign names goes without its badge altogether)
    const aisle = parseElement({
      id: 'a2', floor_id: 'f1', type: 'aisle', shape: 'polyline', geometry: JSON.stringify([[12, 3.5], [12, 20.5]]), label: 'Aisle 2', color: '', meta: '', z_index: 0,
    });
    const beside = draw([...gondola, aisle], 10);
    expect(badge(beside, 'Snacks & Candy').getAttribute('y')).toBe('12');
    // the aisle's name reaches as far either side of the aisle's middle as the browser sets "AISLE 2" (lib/labelRoom);
    // the badge 4.5 m either side of its centre, and 2 px between
    const nameHalf = textPx('AISLE 2', 12.5, true) / 10 / 2;
    expect(Number(badge(beside, 'Breakfast & Coffee').getAttribute('y'))).toBeCloseTo(12 + 4.5 + nameHalf + 0.2, 5);

    // zoomed out further the badges grow no pile: they shrink a little and stay on their runs
    const out = draw(gondola, 8);
    expect(Number(badge(out, 'Breakfast & Coffee').getAttribute('font-size')) * 8).toBeCloseTo(7.5, 5);
    expect(Number(badge(out, 'Snacks & Candy').getAttribute('font-size')) * 8).toBeCloseTo(7.5, 5);
  });

  it('turns an aisle’s name the same way as the titles beside it — reading upward', () => {
    const aisle = (pts: number[][]) =>
      parseElement({ id: 'a', floor_id: 'f1', type: 'aisle', shape: 'polyline', geometry: JSON.stringify(pts), label: 'Aisle 2', color: '', meta: '', z_index: 0 });
    expect(texts(draw([aisle([[12, 0.75], [12, 9.25]])], 10), 'AISLE 2')[0]!.getAttribute('transform')).toBe('rotate(-90 12 5)');
    expect(texts(draw([aisle([[12, 9.25], [12, 0.75]])], 10), 'AISLE 2')[0]!.getAttribute('transform')).toBe('rotate(-90 12 5)');
    expect(texts(draw([aisle([[2, 5], [14, 5]])], 10), 'AISLE 2')[0]!.getAttribute('transform')).toBeNull(); // across the floor: as drawn
    // the rule itself
    expect(readingAngle(90)).toBe(-90);
    expect(readingAngle(75)).toBe(-105);
    expect(readingAngle(45)).toBe(45);
    expect(readingAngle(180)).toBe(0);
    expect(readingAngle(270)).toBe(-90);
    expect(readingAngle(-90)).toBe(-90);
    expect(readingAngle(261)).toBe(-99); // upright but leaning left: still left to read upward
  });

  it('badges a department laid out in rows one behind another once — in the gap between the rows', () => {
    // the shelves' own titles are hidden, as an owner can hide one: the badge stands in for them
    const rows = (front: number) =>
      draw(
        [
          shelf('back', { x: 2, y: 4, w: 6, h: 1.3, rot: 0 }, 'Sheet Sets', 'Home & Bedding', '#7c8fcb', { labelHidden: true }),
          shelf('front', { x: 2, y: front, w: 6, h: 1.3, rot: 0 }, 'Pillows', 'Home & Bedding', '#7c8fcb', { labelHidden: true }),
        ],
        10
      );
    const badges = (container: HTMLElement) => texts(container, 'Home & Bedding');
    const wide = badges(rows(8));
    expect(wide).toHaveLength(1);
    expect(wide[0]!.getAttribute('y')).toBe('6.3'); // under the back row (it ends at 5.3 m): in the aisle between the two
    expect(badges(rows(6))[0]!.getAttribute('y')).toBe('6.3'); // a narrow aisle: the badge is not moved off the front row's thin run
  });

  it('A17: with the labels off nothing of the map’s own is written — and the item looked up keeps its name, on a ground of its own', () => {
    const bedding = [shelf('a', { x: 2, y: 4, w: 6, h: 1.3, rot: 0 }, 'Sheet Sets', 'Home & Bedding', '#7c8fcb', { labelHidden: true })];
    const milk = {
      location: { id: 'p1', product_id: 'm1', floor_id: 'f1', x: 5, y: 4.3, rot: 0, meta: '{}' } as ProductLocation,
      product: { id: 'm1', store_id: 's', category_id: null, name: 'Whole Milk 1L', brand: '', sku: '', barcode: '', description: '', price: 1, image_url: '', image_crop_url: '' } as Product,
    };
    const on = draw(bedding, 30, { pins: [milk], focusPinId: 'p1' });
    expect(texts(on, 'Home & Bedding')).toHaveLength(1); // the badge stands in for the hidden title
    expect(texts(on, 'Whole Milk 1L')).toHaveLength(2); // the name, over a ground of its own
    expect(texts(on, 'Whole Milk 1L')[0]!.getAttribute('aria-hidden')).toBe('true');
    expect(texts(on, 'Whole Milk 1L')[0]!.getAttribute('stroke')).toBe('rgba(29,42,32,0.2)');
    expect(texts(on, 'Whole Milk 1L')[1]!.getAttribute('stroke')).toBe('var(--map-floor)');
    const off = draw(bedding, 30, { pins: [milk], focusPinId: 'p1', showLabels: false });
    expect(texts(off, 'Home & Bedding')).toHaveLength(0);
    expect(texts(off, 'Whole Milk 1L')).toHaveLength(2);
  });

  it('writes a wall run’s badge under the run — below an area’s name there, never over it — or across the run itself where a shelf stands close in front of it', () => {
    // 14 px per metre: a 0.65 m run is too thin for its title, a 1 m shelf is not
    const S = 14;
    const wallRun = () => shelf('w', { x: 5.75, y: 12, w: 8.5, h: 0.65, rot: 0 }, 'Water & Sports Drinks', 'Drinks', '#3f8fd2');
    const under = 12.65 + 10 / S; // the run ends at 12.65 m; the badge sits 10 px below
    const yOf = (container: HTMLElement) => Number(texts(container, 'Drinks')[0]!.getAttribute('y'));

    // a shelf showing its title lies right under the run, back to back with it: the badge is written across the run
    // itself, where its own title will be — not over the shelf's title, and not below it, far from its own run
    const titled = draw([wallRun(), shelf('floral', { x: 5.2, y: 13.0, w: 5.2, h: 1.0, rot: 0 }, 'Floral', 'Outdoor & Garden', '#7fb241')], S);
    expect(texts(titled, 'Floral')).toHaveLength(1);
    expect(yOf(titled)).toBeCloseTo(12.325, 5);
    expect(texts(titled, 'Drinks')[0]!.getAttribute('transform')).toBeNull();

    // an area's name on the floor just under the run is cleared the same way
    const area = parseElement({
      id: 'z', floor_id: 'f1', type: 'zone', shape: 'rect', geometry: JSON.stringify({ x: 5.2, y: 12.9, w: 5.2, h: 1.2, rot: 0 }),
      label: 'Floral', color: '#7fb241', meta: '{}', z_index: 0,
    });
    expect(yOf(draw([wallRun(), area], S))).toBeGreaterThanOrEqual(13.5 + 7 / S - 1e-9); // "Floral" is written at 13.5 m

    // the area's floor alone is no obstacle, only its name: a wide area whose name sits well away
    const wide = parseElement({
      id: 'z2', floor_id: 'f1', type: 'zone', shape: 'rect', geometry: JSON.stringify({ x: 0, y: 13.4, w: 40, h: 6, rot: 0 }),
      label: 'Checkouts', color: '#9aa0a6', meta: '{}', z_index: 0,
    });
    expect(yOf(draw([wallRun(), wide], S))).toBeCloseTo(under, 5);

    // a diagonal shelf is tested by its real footprint, not by the box around it: the badge sits inside
    // that box here, well clear of the shelf's line, and stays where it is
    const diagonal = { x: 2.8, y: 7.35, w: 14.4, h: 1.3, rot: 315 }; // from (4.9, 13.1) up to (15.1, 2.9)
    expect(yOf(draw([wallRun(), shelf('angled', diagonal, 'Potatoes & Onions', 'Fresh Produce', '#55a64f')], S))).toBeCloseTo(under, 5);

    // no clear spot within a few lines (a deep table under the middle of the run, not back to back with it): back
    // under the run rather than far below it
    expect(yOf(draw([wallRun(), shelf('table', { x: 8, y: 13.0, w: 4, h: 5.0, rot: 0 }, 'Melons', 'Fresh Produce', '#55a64f')], S))).toBeCloseTo(under, 5);

    // a thin run under it, its own title not on the map, back to back with the run: the badge is across the run
    const thin = draw([wallRun(), shelf('other', { x: 5.2, y: 13.0, w: 5.2, h: 0.65, rot: 0 }, 'Paper Towels', 'Paper & Cleaning', '#9fb8c9')], S);
    expect(texts(thin, 'Paper Towels')).toHaveLength(0);
    expect(yOf(thin)).toBeCloseTo(12.325, 5);
  });

  it('runs a group’s title along its pin on a vertical gondola, by the shelf’s own title’s rule', () => {
    const shelfEl = shelf('a', run(10, 5, 8.5), 'Chips & Pretzels', 'Snacks & Candy');
    const pin = (id: string) => ({
      location: {
        id, product_id: id, floor_id: 'f1', x: 10.1625, y: 5, rot: 0,
        meta: JSON.stringify({ groupPin: 1, pinW: 6, pinH: 0.3 }),
      } as ProductLocation,
      product: { id, name: 'Sea Salt Crisps 150g', category_color: '#e2663a' } as Product,
    });
    // too thin on screen for a title: none on the pin either — the department's badge names it
    expect(texts(draw([shelfEl], 14, { pins: [pin('loc1')] }), 'Chips & Pretzels')).toHaveLength(0);
    expect(texts(draw([shelfEl], 14, { pins: [pin('loc1')] }), 'Snacks & Candy')).toHaveLength(1);
    // wide enough: the shelf's own title is on the map, in the same words — the pin adds no second copy
    expect(texts(draw([shelfEl], 20, { pins: [pin('loc1')] }), 'Chips & Pretzels')[0]!.getAttribute('transform')).toBe('rotate(180 10 5)');

    // a group named apart from its shelf ("Chips & Pretzels" on the shelf "Chips"): the pin carries that name,
    // along it, over the middle of the run, reading upward, as large as the shelf is deep
    const named = parseElement({
      id: 'b', floor_id: 'f1', type: 'shelf', shape: 'rect', geometry: JSON.stringify(run(10, 5, 8.5)),
      label: 'Chips', color: '#e2663a', meta: JSON.stringify({ department: 'Snacks & Candy', groupName: 'Chips & Pretzels' }), z_index: 1,
    });
    // A16: a group's title is the ITEMS of a floor, and waits for their zoom: the shelf's own
    // title is on the map at 20, and the group's name beside it only from 24
    const early = draw([named], 20, { pins: [pin('loc2')] });
    expect(texts(early, 'Chips')).toHaveLength(1);
    expect(texts(early, 'Chips & Pretzels')).toHaveLength(0);
    expect(texts(early, 'Snacks & Candy')).toHaveLength(0); // the shelf's own title stands for it
    const both = draw([named], 24, { pins: [pin('loc2')] });
    expect(texts(both, 'Chips')).toHaveLength(1); // along the shelf
    const [group] = texts(both, 'Chips & Pretzels');
    expect(group!.getAttribute('transform')).toBe('rotate(-90 10 5)');
    expect(Number(group!.getAttribute('font-size')) * 24).toBeCloseTo(0.65 * 24 * 0.72, 5);
  });

  it('keeps only one of two group titles that would lie over each other, until zoomed in far enough to part them', () => {
    // two display tables, 0.3 m apart: a table's name is set at full size above its pin whatever the zoom, so
    // here it falls to the titles to keep off each other — the lower one gives way until the zoom parts them.
    // Both are past the sections' zoom and short of the items': the shelf's own title is too wide for the
    // table, so each group's name stands in for it
    const table = (id: string, y: number, label: string) => shelf(id, { x: 5, y, w: 1.6, h: 2, rot: 0 }, label, 'Fresh Produce', '#55a64f');
    const back = table('melons', 4, 'Melons & Citrus');
    const front = table('berries', 6.3, 'Berries & Grapes');
    const group = (id: string, y: number) => ({
      location: {
        id, product_id: id, floor_id: 'f1', x: 5.8, y, rot: 0,
        meta: JSON.stringify({ groupPin: 1, pinW: 2, pinH: 0.3 }),
      } as ProductLocation,
      product: { id, name: 'Cantaloupe', category_color: '#55a64f' } as Product,
    });
    const pins = [group('loc1', 5.9), group('loc2', 6.4)];
    const close = draw([back, front], 24, { pins }); // the two names 7 px apart
    expect(texts(close, 'Melons & Citrus')).toHaveLength(1); // the upper keeps its name
    expect(texts(close, 'Berries & Grapes')).toHaveLength(0); // the lower lies over it at this zoom

    const apart = draw([back, front], 40, { pins }); // 12 px: clear of each other
    expect(texts(apart, 'Melons & Citrus')).toHaveLength(1);
    expect(texts(apart, 'Berries & Grapes')).toHaveLength(1);
  });

  it('A21: which of two crowded group titles gives way is the floor’s to say — where the shopper pans changes none of it, only the zoom', () => {
    // a heavy floor: more pins than the map draws at once, so it culls them to what is in view, and 2 m past
    // it. Two display tables 3.6 m apart, each with its pin near the table's front edge so its name is set
    // above it — and the two names overlie each other at 24 px to the metre. The one further left keeps its
    // name, and keeps it wherever on the floor the map is looking
    const table = (id: string, x: number, label: string) => shelf(id, { x, y: 4, w: 1.6, h: 2, rot: 0 }, label, 'Fresh Produce', '#55a64f');
    const melons = table('melons', 5, 'Melons & Citrus');
    const berries = table('berries', 8.6, 'Berries & Grapes');
    const group = (id: string, x: number, name: string) => ({
      location: {
        id, product_id: id, floor_id: 'f1', x: x + 0.8, y: 5.9, rot: 0,
        meta: JSON.stringify({ groupPin: 1, pinW: 2, pinH: 0.3 }),
      } as ProductLocation,
      product: { id, name, category_color: '#55a64f' } as Product,
    });
    const filler = (i: number) => ({
      location: { id: `f${i}`, product_id: `f${i}`, floor_id: 'f1', x: 60, y: 60, rot: 0, meta: '{}' } as ProductLocation,
      product: { id: `f${i}`, name: 'An item', category_color: '#55a64f' } as Product,
    });
    const pins = [group('loc1', 5, 'Cantaloupe'), group('loc2', 8.6, 'Blueberries'), ...Array.from({ length: 601 }, (_, i) => filler(i))];

    const both = draw([melons, berries], 24, { pins });
    expect(texts(both, 'Melons & Citrus')).toHaveLength(1);
    expect(texts(both, 'Berries & Grapes')).toHaveLength(0);

    // panned right until the first table's pin is off the map, further than the 2 m the cull keeps: its pin
    // is not drawn — and the second, on screen now, still goes without its name
    const panned = draw([melons, berries], 24, { pins, viewport: { scale: 24, tx: -205, ty: 0 } });
    expect(texts(panned, 'Melons & Citrus')).toHaveLength(0);
    expect(texts(panned, 'Berries & Grapes')).toHaveLength(0);

    // zoomed in far enough to part the two names: both are written
    const apart = draw([melons, berries], 60, { pins });
    expect(texts(apart, 'Melons & Citrus')).toHaveLength(1);
    expect(texts(apart, 'Berries & Grapes')).toHaveLength(1);
  });

});

describe('A13: an aisle’s sign in 2D — its number and what it holds, where its strip has room', () => {
  const aisle = (pts: number[][]) =>
    parseElement({ id: 'a', floor_id: 'f1', type: 'aisle', shape: 'polyline', geometry: JSON.stringify(pts), label: 'Aisle 2', color: '', meta: '', z_index: 0 });
  // two departments along a 12 m aisle: "2 · Dairy · Pet Care"
  const lined = [shelf('s1', { x: 2, y: 5.6, w: 12, h: 0.9, rot: 0 }, 'Milk', 'Dairy'), shelf('s2', { x: 2, y: 3.5, w: 12, h: 0.9, rot: 0 }, 'Pet Food', 'Pet Care')];

  it('is written along the strip once the zoom gives it room — the number in bold, the rest after — and is its name before that', () => {
    // 12 m of strip at 10 px to a metre: 110 px of room, and the sign wants 160
    expect(texts(draw([aisle([[2, 5], [14, 5]]), ...lined], 10), 'AISLE 2')).toHaveLength(1);
    const near = draw([aisle([[2, 5], [14, 5]]), ...lined], 20);
    const signed = texts(near, '2 · Dairy · Pet Care')[0]!;
    expect([...signed.querySelectorAll('tspan')].map((t) => [t.textContent, t.getAttribute('font-weight')])).toEqual([['2', '700'], [' · Dairy · Pet Care', null]]);
    expect(signed.getAttribute('font-weight')).toBeNull();
    expect(texts(near, 'AISLE 2')).toHaveLength(0);
    // one department alone fits sooner
    expect(texts(draw([aisle([[2, 5], [14, 5]]), lined[0]!], 10), '2 · Dairy')).toHaveLength(1);
  });

  it('is the same text at every zoom past the first that has room for it — a wider strip signs sooner than a narrow canvas', () => {
    const short = aisle([[2, 5], [7, 5]]);
    // 5 m at 20 px to a metre: 92 px of room — its name still; at 40, its sign, whole
    expect(texts(draw([short, ...lined], 20), 'AISLE 2')).toHaveLength(1);
    expect(texts(draw([short, ...lined], 40), '2 · Dairy · Pet Care')).toHaveLength(1);
    // and never far out: under seven pixels to a metre a long strip keeps the name
    expect(texts(draw([aisle([[0, 5], [19, 5]]), ...lined], 3), 'AISLE 2')).toHaveLength(1);
  });

  it('A16: writes no badge over an aisle’s sign — a shelf beside an aisle whose sign names its department goes without one', () => {
    // two thin runs a sign's aisle crosses: too thin for their own titles at any zoom here
    const strip = aisle([[12, 0.75], [12, 23.25]]);
    const faces = [
      shelf('w', { x: 0, y: 11.8, w: 24, h: 0.2, rot: 0 }, 'Paper Towels', 'Paper & Cleaning'),
      shelf('e', { x: 0, y: 12.0, w: 24, h: 0.2, rot: 0 }, 'Bleach', 'Paper & Cleaning'),
    ];
    // named, not signed: the department's badge stands in for the titles
    expect(texts(draw([...faces, strip], 6.9), 'AISLE 2')).toHaveLength(1);
    expect(texts(draw([...faces, strip], 6.9), 'Paper & Cleaning')).toHaveLength(1);
    // signed "2 · Paper": the sign says it, and no badge is written over it
    const near = draw([...faces, strip], 30);
    expect(texts(near, '2 · Paper')).toHaveLength(1);
    expect(texts(near, 'Paper & Cleaning')).toHaveLength(0);
    expect(texts(near, 'Paper Towels')).toHaveLength(0);
  });

  it('A16: an aisle’s name waits for three pixels to a metre — a floor of numbered aisles no longer writes them all over one another', () => {
    // Home Depot’s full view on a phone is 2.2 px to a metre: its strips are 10 px apart there
    expect(texts(draw([aisle([[2, 5], [14, 5]]), ...lined], 2.9), 'AISLE 2')).toHaveLength(0);
    expect(texts(draw([aisle([[2, 5], [14, 5]]), ...lined], 2.9), '2 · Dairy · Pet Care')).toHaveLength(0);
    expect(texts(draw([aisle([[2, 5], [14, 5]]), ...lined], 3), 'AISLE 2')).toHaveLength(1);
    // and the sign is the nearer step: a strip with room for the sign keeps the name until seven
    const room = [aisle([[2, 5], [14, 5]]), lined[0]!]; // "2 · Dairy" wants 70 px; the strip has 77
    expect(texts(draw(room, 6.9), 'AISLE 2')).toHaveLength(1);
    expect(texts(draw(room, 6.9), '2 · Dairy')).toHaveLength(0);
    expect(texts(draw(room, 7), '2 · Dairy')).toHaveLength(1);
    // an aisle drawn as a box (a rect) waits the same way; one deep enough to hold its name across it
    const strip = parseElement({ id: 'r', floor_id: 'f1', type: 'aisle', shape: 'rect', geometry: JSON.stringify({ x: 0, y: 4, w: 20, h: 6, rot: 0 }), label: 'Aisle 5', color: '', meta: '{}', z_index: 0 });
    expect(texts(draw([strip], 2.9), 'Aisle 5')).toHaveLength(0);
    expect(texts(draw([strip], 3), 'Aisle 5')).toHaveLength(1);
  });
});

describe('A20: a name gives way where it would cross one written before it', () => {
  const zone = (id: string, r: RectGeom, label: string): MapElement =>
    parseElement({ id, floor_id: 'f1', type: 'zone', shape: 'rect', geometry: JSON.stringify(r), label, color: '', meta: '{}', z_index: 0 });
  const line = (id: string, pts: number[][], label: string): MapElement =>
    parseElement({ id, floor_id: 'f1', type: 'aisle', shape: 'polyline', geometry: JSON.stringify(pts), label, color: '', meta: '{}', z_index: 0 });

  it('the smaller of two crossing areas is not named, and an aisle’s name is written clear along its line', () => {
    const floor = [
      zone('big', { x: 8, y: 0, w: 24, h: 24, rot: 0 }, 'Storage & Organization'),
      zone('small', { x: 14, y: 8, w: 12, h: 8, rot: 0 }, 'Eye Wash'), // named where the big one is
      line('a', [[20, 0], [20, 24]], 'Aisle 2'),
    ];
    const c = draw(floor, 10);
    expect(texts(c, 'Storage & Organization')).toHaveLength(1);
    expect(texts(c, 'Eye Wash')).toHaveLength(0);
    // two of its own half-lengths up its line, clear of the area's name — turned as the line is
    const name = texts(c, 'AISLE 2')[0]!;
    const half = textPx('AISLE 2', 12.5, true) / 10 / 2;
    expect(Number(name.getAttribute('x'))).toBe(20);
    expect(Number(name.getAttribute('y'))).toBeCloseTo(12 + 2 * half, 9);
    expect(name.getAttribute('transform')).toMatch(/^rotate\(-90 20 /);
  });

  it('the element in hand keeps its name: in the editor, what is selected is never nameless', () => {
    const big = zone('big', { x: 8, y: 0, w: 24, h: 24, rot: 0 }, 'Storage & Organization');
    const small = zone('small', { x: 14, y: 8, w: 12, h: 8, rot: 0 }, 'Eye Wash'); // gives way to the big one
    expect(texts(draw([big, small], 10), 'Eye Wash')).toHaveLength(0);
    expect(texts(draw([big, small], 10, { selectedId: 'small' }), 'Eye Wash')).toHaveLength(1);
    expect(texts(draw([big, small], 10, { selectedId: 'big' }), 'Eye Wash')).toHaveLength(0); // another in hand: as it was
  });

  it('a department badge is not written over a name that is on the map', () => {
    // a run with two areas' names under it, two lines apart: each line the badge could step to lies over one of them
    const w = shelf('w', { x: 4, y: 2, w: 10, h: 1.3, rot: 0 }, 'Paper Towels', 'Drinks', '#5db1ec');
    const names = [
      zone('a', { x: -1, y: 1.95, w: 20, h: 6, rot: 0 }, 'Storage & Organization'),
      zone('b', { x: -1, y: 4.55, w: 20, h: 6, rot: 0 }, 'Dairy & Fresh'),
    ];
    expect(texts(draw([w], 10), 'Drinks')).toHaveLength(1);
    const c = draw([w, ...names], 10);
    expect(texts(c, 'Drinks')).toHaveLength(0);
    expect(texts(c, 'Storage & Organization')).toHaveLength(1);
    expect(texts(c, 'Dairy & Fresh')).toHaveLength(1);
  });

  it('the owner’s text labels follow the same rule: the one under another says nothing, and keeps its say once it is empty', () => {
    const tag = (id: string, x: number, label: string): MapElement =>
      parseElement({ id, floor_id: 'f1', type: 'poi', shape: 'point', geometry: JSON.stringify({ x, y: 5 }), label, color: '', meta: JSON.stringify({ textOnly: true }), z_index: 0 });
    const c = draw([tag('under', 10, 'Cafe seating'), tag('over', 10.5, 'Cafe seating')], 10);
    const written = texts(c, 'Cafe seating');
    expect(written).toHaveLength(1);
    expect(written[0]!.getAttribute('x')).toBe('10.5');
  });
});
