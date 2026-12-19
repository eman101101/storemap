/** Which of the 2D map's own names have room where they stand — the rule
 *  that keeps a floor zoomed out far from being a pile of text (A20). */
import { describe, it, expect } from 'vitest';
import { labelRoom, textEm, textPx, type NameBox } from './labelRoom';
import { parseElement } from '../types';
import type { ElementShape, ElementType, MapElement, RectGeom } from '../types';

/** A fixture as the seeders write one: a zone drawn as a box unless said otherwise. */
const element = (fields: { id: string; geometry: unknown; type?: ElementType; shape?: ElementShape; label?: string; meta?: string }): MapElement =>
  parseElement({
    id: fields.id, floor_id: 'f1', type: fields.type ?? 'zone', shape: fields.shape ?? 'rect', label: fields.label ?? '', color: '', z_index: 0,
    geometry: JSON.stringify(fields.geometry), meta: fields.meta ?? '{}',
  });
/** A named area of the floor: a box (a vertical one is rot 90). */
const zone = (id: string, r: RectGeom, label: string): MapElement => element({ id, type: 'zone', shape: 'rect', label, geometry: r });
/** An aisle drawn as a line. */
const aisle = (id: string, pts: number[][], label: string): MapElement => element({ id, type: 'aisle', shape: 'polyline', label, geometry: pts });
/** A place on the floor; a text label is a point of interest with `textOnly` (B13). */
const place = (id: string, type: 'entrance' | 'poi', x: number, y: number, label: string, meta: Record<string, unknown> = {}): MapElement =>
  element({ id, type, shape: 'point', label, geometry: { x, y }, meta: JSON.stringify(meta) });
const unnamed = () => undefined;
/** The room at 10 px per metre, no aisle signed. */
const room = (elements: MapElement[], scale = 10, showLabels = true) => labelRoom({ elements, scale, showLabels, signOf: unnamed });
const boxOf = (out: { taken: NameBox[] }, id: string): NameBox => {
  // the name's own box: a marker of the same id may stand in the list before it
  return out.taken.find((b) => b.id === id && b.kind !== 'marker')!;
};
/** The names the room has written — its markers, which are not names, left out. */
const names = (out: { taken: NameBox[] }) => out.taken.filter((b) => b.kind !== 'marker');
/** Its name's width on screen, the clear floor either side of it included. */
const widthPx = (b: NameBox, scale = 10) => (b.x1 - b.x0) * scale;

describe('textPx — how wide the browser sets a name', () => {
  it('adds up the font’s own letter widths: within three pixels of what the browser draws, in the map’s label style', () => {
    // measured in the browser (an SVG text in the page’s own `.el-label`, 12.5 px)
    const drawn: [string, number, boolean][] = [
      ['Electrical & Lighting', 118.3, false],
      ['Flooring & Storage', 110.3, false],
      ['Eye Wash', 57.6, false],
      ["Women's Restroom", 115.5, false],
      ['AISLE 2', 45.8, true],
      ['11 · Frozen · Tools', 102.3, false],
    ];
    for (const [text, px, bold] of drawn) expect(Math.abs(textPx(text, 12.5, bold) - px)).toBeLessThan(3);
    // and it grows with the name’s size
    expect(textPx('Eye Wash', 25)).toBeCloseTo(2 * textPx('Eye Wash', 12.5), 9);
  });

  it('stands an emoji as wide as the browser does, and a letter with its accent as wide as the letter', () => {
    expect(textEm('🥖')).toBeCloseTo(1.28, 9);
    expect(textEm('Décor')).toBeCloseTo(textEm('Decor'), 9);
    expect(textEm('ß')).toBeGreaterThan(textEm('i')); // a letter the table knows
  });
});

describe('labelRoom', () => {
  it('settles nothing while the map shows no labels', () => {
    const floor = [zone('z', { x: 0, y: 0, w: 40, h: 20, rot: 0 }, 'Produce'), aisle('a', [[20, 0], [20, 20]], 'Aisle 2')];
    const out = room(floor, 10, false);
    expect(out.taken).toEqual([]);
    expect([...out.off, ...out.at.keys(), ...out.shift.keys()]).toEqual([]);
  });

  it('keeps the larger area’s name where two would cross, and the smaller’s gives way', () => {
    const big = zone('big', { x: 0, y: 0, w: 40, h: 20, rot: 0 }, 'Flooring & Storage');
    const inside = zone('inside', { x: 14, y: 4, w: 12, h: 12, rot: 0 }, 'Eye Wash'); // named where the big one is
    const out = room([inside, big]);
    expect(out.taken.map((b) => [b.id, b.kind])).toEqual([['big', 'area']]);
    expect([...out.off]).toEqual(['inside']);
    expect(widthPx(boxOf(out, 'big'))).toBeCloseTo(textPx('Flooring & Storage', 12.5) + 4, 9); // 2 px of clear floor either side
    // apart from each other, both are written
    expect(room([big, zone('aside', { x: 26, y: 0, w: 12, h: 12, rot: 0 }, 'Eye Wash')]).taken.map((b) => b.id)).toEqual(['big', 'aside']);
  });

  it('claims nothing for a name the map would not write at all: one that does not fit its box, or one its owner hid', () => {
    const sliver = zone('sliver', { x: 0, y: 0, w: 0.5, h: 2, rot: 0 }, 'Produce');
    const hid = element({ id: 'hid', type: 'zone', shape: 'rect', label: 'Produce', geometry: { x: 4, y: 0, w: 12, h: 6, rot: 0 }, meta: JSON.stringify({ labelHidden: true }) });
    const out = room([sliver, hid]);
    expect(out.taken).toEqual([]);
    expect(out.off.size).toBe(0);
  });

  it('an aisle’s name waits for the aisles’ zoom like the map’s own rule', () => {
    const a = aisle('a', [[20, 0], [20, 20]], 'Aisle 2');
    expect(room([a], 2).taken).toEqual([]);
    expect(room([a], 3).taken.map((b) => [b.id, b.kind, b.vertical])).toEqual([['a', 'aisle', true]]);
  });

  it('moves an aisle’s name along its line to clear a name that is written — and gives way where nothing clears', () => {
    // an area’s name lies across the aisle’s middle
    const across = zone('z', { x: 8, y: 0, w: 24, h: 24, rot: 0 }, 'Storage & Organization');
    const half = textPx('AISLE 2', 12.5, true) / 10 / 2;
    const out = room([across, aisle('a', [[20, 0], [20, 24]], 'Aisle 2')]);
    // one half-length up is still over it, two clear: there it stands, on its own line
    expect(out.at.get('a')).toEqual({ x: 20, y: 12 + 2 * half });
    expect(boxOf(out, 'a').half).toBeCloseTo(half, 9);
    expect(out.off.has('a')).toBe(false);
    // a strip shorter than its name has nowhere to take it: it gives way, and takes its place again on zooming
    const short = room([across, aisle('s', [[20, 10.5], [20, 13.5]], 'Aisle 2')]);
    expect(short.at.size).toBe(0);
    expect([...short.off]).toEqual(['s']);
    expect(room([across, aisle('s', [[20, 4.5], [20, 19.5]], 'Aisle 2')]).off.has('s')).toBe(false);
  });

  it('aisles closer together than their names are tall stand every other one', () => {
    // a supermarket from a phone: 3.8 px to the metre, its aisles 2.6 m apart — 10 px, for names 12.5 px tall
    const aisles = [17, 16, 15, 14, 13, 12].map((n, i) => aisle(`a${n}`, [[4 + i * 2.6, 4], [4 + i * 2.6, 36]], `Aisle ${n}`));
    const out = room(aisles, 3.8);
    expect(out.taken.map((b) => b.id)).toEqual(['a17', 'a15', 'a13']);
    expect([...out.off]).toEqual(['a16', 'a14', 'a12']);
    // a step in — 6.5 px to the metre, 17 px apart, a line's width of clear floor between them — they all stand
    expect(room(aisles, 5).off.size).toBe(3);
    expect(room(aisles, 6.5).off.size).toBe(0);
  });

  it('shifts a box aisle’s name along its length the same way', () => {
    const floor = [
      zone('z', { x: 12, y: 6, w: 16, h: 8, rot: 0 }, 'Produce'),
      element({ id: 'r', type: 'aisle', shape: 'rect', label: 'Aisle 7', geometry: { x: 10, y: 10, w: 20, h: 1.6, rot: 0 } }),
    ];
    const half = textPx('Aisle 7', 12.5) / 10 / 2;
    const out = room(floor);
    expect(out.shift.get('r')).toBeCloseTo(3 * half, 9); // east along its own length, three half-lengths
    expect(out.at.size).toBe(0);
  });

  it('measures a signed aisle as its number in bold and what it holds after it', () => {
    const a = aisle('a', [[4, 6], [44, 6]], 'Aisle 11');
    const sign = { head: '11', categories: ['Frozen', 'Tools'] };
    const signed = labelRoom({ elements: [a], scale: 10, showLabels: true, signOf: (el) => (el.id === 'a' ? sign : undefined) });
    expect(widthPx(boxOf(signed, 'a'))).toBeCloseTo(textPx('11', 12.5, true) + textPx(' · Frozen · Tools', 12.5) + 4, 9);
    expect(boxOf(signed, 'a').vertical).toBe(false);
    // with no sign on the map, its name in bold capitals
    expect(widthPx(boxOf(room([a]), 'a'))).toBeCloseTo(textPx('AISLE 11', 12.5, true) + 4, 9);
  });

  it("the places’ names give way where they cross a name written before them, or each other — the first keeps its own", () => {
    const restrooms = zone('z', { x: 8, y: 8, w: 24, h: 8, rot: 0 }, 'Restrooms'); // named at (20, 12)
    const over = room([restrooms, place('p', 'poi', 15.6, 12, 'Eye Wash')]);
    expect(names(over).map((b) => b.id)).toEqual(['z']);
    expect([...over.off]).toEqual(['p']);
    const clear = room([restrooms, place('p', 'poi', 4, 12, 'Eye Wash')]);
    expect(names(clear).map((b) => [b.id, b.kind])).toEqual([['z', 'area'], ['p', 'place']]);
    // the name starts beside the marker, 5 px off it
    expect((boxOf(clear, 'p').x0 + 0.2) * 10).toBeCloseTo(40 + 11.5 + 5, 9);
    // two places too close together for both to be named (neither with a symbol to stand in for it): the first's
    // name would lie over the second's marker, and gives way; the second's, clear, is written — whichever comes first
    expect([...room([place('a', 'poi', 10, 5, 'Photo Center'), place('b', 'poi', 11, 5, 'Vision Center')]).off]).toEqual(['a']);
    expect(names(room([place('a', 'poi', 10, 5, 'Photo Center'), place('b', 'poi', 11, 5, 'Vision Center')])).map((b) => b.id)).toEqual(['b']);
    expect([...room([place('b', 'poi', 11, 5, 'Vision Center'), place('a', 'poi', 10, 5, 'Photo Center')]).off]).toEqual(['a']);
  });

  it('every name keeps off the markers: one that would lie under a marker gives way, until zoomed in past it', () => {
    // a marker 6 m right of the area's middle. The name is 118 px wide wherever the floor is zoomed; the
    // marker's circle 25 px: zoomed out the name reaches it, and is not written under it
    const floor = [zone('z', { x: 0, y: 0, w: 20, h: 10, rot: 0 }, 'Electrical & Lighting'), place('m', 'poi', 16, 5, 'Eye Wash')];
    // too wide for its box to carry it anywhere: not written
    expect([...room(floor, 4).off]).toEqual(['z']);
    // nearer, once its box has room to carry it: one half-length of itself to the left, clear of the marker
    expect([...room(floor, 10).off]).toEqual(['z']);
    const carried = room(floor, 12);
    expect(carried.off.size).toBe(0);
    expect(carried.shift.get('z')).toBeCloseTo(-textPx('Electrical & Lighting', 12.5) / 12 / 2, 9);
    const near = room(floor, 14);
    expect(near.off.size).toBe(0);
    expect(near.shift.size).toBe(0);
    // the marker is there in the room, its ring included; the place's own name starts clear of it
    const ring = boxOf(near, 'm');
    const mark = near.taken.find((b) => b.id === 'm' && b.kind === 'marker')!;
    expect((mark.x1 - mark.x0) * 14).toBeCloseTo(25, 9);
    expect(ring.x0).toBeGreaterThan(mark.x1);
    // a hidden place — its owner hid its name — is still a marker
    const hid = place('h', 'poi', 16, 5, 'Eye Wash', { labelHidden: true });
    expect([...room([floor[0]!, hid], 4).off]).toEqual(['z']); // the area's name still gives way to it
  });

  it('a box’s name is carried along its own length to clear a marker, as an aisle’s is along its strip', () => {
    // the marker clips the first letters of "Restrooms" where it stands across its box's middle
    const floor = [zone('z', { x: 8, y: 8, w: 24, h: 8, rot: 0 }, 'Restrooms'), place('m', 'poi', 15.6, 12, 'Eye Wash')];
    const out = room(floor);
    expect(names(out).map((b) => b.id)).toEqual(['z']);
    expect(out.shift.get('z')).toBeCloseTo(textPx('Restrooms', 12.5) / 10 / 2, 9); // one half-length of itself, to the right
    // a polygon's has nowhere to go
    const poly = element({ id: 'p', type: 'zone', shape: 'polygon', label: 'Restrooms', geometry: [[8, 8], [32, 8], [32, 16], [8, 16]] });
    const still = room([poly, place('m', 'poi', 15.6, 12, 'Eye Wash')]);
    expect(still.shift.size).toBe(0);
    expect([...still.off]).toEqual(['p']);
  });

  it('claims nothing for a place whose symbol stands in for its name', () => {
    const out = room([place('w', 'poi', 3, 3, 'Restrooms')]);
    expect(names(out)).toEqual([]);
    expect(out.off.size).toBe(0);
  });

  it('the owner’s text labels come first, the topmost of them: each stands where it was put, and an area’s name gives way to one', () => {
    const tag = (id: string, x: number, y: number) => place(id, 'poi', x, y, 'Cafe seating', { textOnly: true });
    const area = zone('z', { x: 5, y: 0, w: 20, h: 10, rot: 0 }, 'Dairy & Fresh'); // named at (15, 5)
    const out = room([tag('under', 10, 5), area, tag('over', 10.5, 5)]);
    expect(names(out).map((b) => [b.id, b.kind])).toEqual([['over', 'text']]);
    expect([...out.off].sort()).toEqual(['under', 'z']);
    expect(boxOf(out, 'over').fontPx).toBe(15);
  });

  it('keeps two names that but only touch — the clear floor either side of each is where the next may start', () => {
    const tag = (id: string, x: number) => place(id, 'poi', x, 5, 'AA', { textOnly: true });
    const touch = (textPx('AA', 15, true) + 4) / 10; // the two boxes, side by side
    expect(names(room([tag('a', 10), tag('b', 10 + touch)]))).toHaveLength(2);
    expect([...room([tag('a', 10), tag('b', 10 + touch - 0.05)]).off]).toEqual(['a']);
  });
});
