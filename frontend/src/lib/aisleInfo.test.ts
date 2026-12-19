/** Aisle affordances: midpoint on the line, distance to the path, contents. */
import { describe, expect, it } from 'vitest';
import type { MapElement } from '../types';
import { polyMidpoint, distToPolyline } from './geometry';
import { aisleContents, aisleNumber, aisleSign, aisleSigned, aisleLining, shelfContents, signWord, AISLE_LINING_M, AISLE_REACH_M, SHELF_TOL_M, SIGN_CHARS } from './aisleInfo';
import { shelfDepartments } from './departments';
import { LABEL_ZOOM } from './labelZoom';

const el = (type: string, shape: string, geom: unknown): MapElement =>
  ({ id: `x-${Math.random().toString(36).slice(2, 7)}`, floor_id: 'f', type, shape, geom, label: '', color: '', meta: '', z_index: 1 }) as MapElement;

describe('polyMidpoint', () => {
  it('returns the point at half the arc length — on the line, not the vertex average', () => {
    // L-shaped path: 10 m east then 10 m south. Midpoint is the corner.
    const mid = polyMidpoint([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }])!;
    expect(mid).toEqual({ x: 10, y: 0 });
    // 4 m east then 4 m west-ish: midpoint 2 m along the first segment
    const mid2 = polyMidpoint([{ x: 0, y: 0 }, { x: 4, y: 0 }])!;
    expect(mid2).toEqual({ x: 2, y: 0 });
  });

  it('handles single points and empty input', () => {
    expect(polyMidpoint([{ x: 3, y: 4 }])).toEqual({ x: 3, y: 4 });
    expect(polyMidpoint([])).toBeNull();
  });
});

describe('distToPolyline', () => {
  it('measures perpendicular distance to the nearest segment', () => {
    const line = [{ x: 0, y: 0 }, { x: 10, y: 0 }];
    expect(distToPolyline({ x: 5, y: 2 }, line)).toBeCloseTo(2, 5);
    // beyond the ends it falls back to the endpoint distance
    expect(distToPolyline({ x: 13, y: 4 }, line)).toBeCloseTo(5, 5);
  });
});

describe('aisleContents', () => {
  const aisle = el('aisle', 'polyline', [[0, 10], [20, 10]]);

  it('groups nearby pins by category, biggest first, and counts them', () => {
    const pins = [
      { location: { x: 2, y: 10 }, product: { name: 'Milk', category_name: 'Dairy', category_color: '#3b6fd4' } },
      { location: { x: 4, y: 10.5 }, product: { name: 'Cheese', category_name: 'Dairy', category_color: '#3b6fd4' } },
      { location: { x: 8, y: 11.4 }, product: { name: 'Chips', category_name: 'Snacks', category_color: '#d4a017' } },
      // far away — belongs to another aisle
      { location: { x: 8, y: 20 }, product: { name: 'Bleach', category_name: 'Household', category_color: '#3a7ca5' } },
    ];
    const c = aisleContents(aisle, pins);
    expect(c.count).toBe(3);
    expect(c.categories[0]).toMatchObject({ name: 'Dairy', count: 2 });
    expect(c.categories.map((x) => x.name)).toEqual(['Dairy', 'Snacks']);
    expect(c.examples).toContain('Milk');
  });

  it('empty aisles report zero without crashing', () => {
    const c = aisleContents(aisle, []);
    expect(c).toEqual({ categories: [], count: 0, examples: [] });
  });

  it('the reach radius is applied from the aisle path', () => {
    const pin = (d: number) => [{ location: { x: 5, y: 10 + d }, product: { name: 'X', category_name: 'C', category_color: '#111111' } }];
    expect(aisleContents(aisle, pin(AISLE_REACH_M - 0.01)).count).toBe(1);
    expect(aisleContents(aisle, pin(AISLE_REACH_M + 0.01)).count).toBe(0);
  });

  it('rect aisle zones count pins inside and within reach of their edges', () => {
    const zone = el('aisle', 'rect', { x: 10, y: 0, w: 6, h: 2, rot: 0 });
    const pins = [
      pin(12, 1, 'Milk', 'Dairy'),           // inside → 0
      pin(16 + AISLE_REACH_M - 0.01, 1, 'Bleach', 'Household', '#3a7ca5'), // just past the east edge
      pin(16 + AISLE_REACH_M + 0.01, 1, 'Far', 'Other'),                   // out of reach
    ];
    const c = aisleContents(zone, pins);
    expect(c.count).toBe(2);
    expect(c.categories.map((x) => x.name)).toEqual(['Dairy', 'Household']);
  });
});

const pin = (x: number, y: number, name: string, cat: string, color = '#3b6fd4') => ({
  location: { x, y },
  product: { name, category_name: cat, category_color: color },
});

describe('shelfContents', () => {
  const shelf = el('shelf', 'rect', { x: 0, y: 0, w: 4, h: 1, rot: 0 });

  it('counts the pins on the shelf footprint, grouped by category', () => {
    const c = shelfContents(shelf, [
      pin(0.5, 0.5, 'Milk', 'Dairy'),
      pin(3.5, 0.4, 'Cheese', 'Dairy'),
      pin(2, 0.9, 'Chips', 'Snacks', '#d4a017'),
      pin(2, 5, 'Bleach', 'Household'), // another shelf entirely
    ]);
    expect(c.count).toBe(3);
    expect(c.categories.map((x) => [x.name, x.count])).toEqual([['Dairy', 2], ['Snacks', 1]]);
    expect(c.examples).toEqual(['Milk', 'Cheese', 'Chips']);
  });

  it('applies the planogram tolerance from the shelf edge, rotation aware', () => {
    expect(shelfContents(shelf, [pin(4 + SHELF_TOL_M - 0.01, 0.5, 'A', 'C')]).count).toBe(1);
    expect(shelfContents(shelf, [pin(4 + SHELF_TOL_M + 0.01, 0.5, 'A', 'C')]).count).toBe(0);
    // same shelf turned 90°: it now runs vertically through its centre (2, 0.5)
    const turned = el('shelf', 'rect', { x: 0, y: 0, w: 4, h: 1, rot: 90 });
    expect(shelfContents(turned, [pin(2, 2.3, 'A', 'C')]).count).toBe(1);
    expect(shelfContents(turned, [pin(3.8, 0.5, 'A', 'C')]).count).toBe(0);
  });

  it('non-rect elements report empty', () => {
    expect(shelfContents(el('aisle', 'polyline', [[0, 0], [1, 1]]), [pin(0, 0, 'A', 'C')])).toEqual({ categories: [], count: 0, examples: [] });
  });
});

describe('aisleSign — what an aisle’s sign says (A13)', () => {
  /** A shelf `w` long centred on (x, y), in a department. */
  const shelf = (id: string, x: number, y: number, w: number, department: string): MapElement => ({
    ...el('shelf', 'rect', { x: x - w / 2, y: y - 0.45, w, h: 0.9, rot: 0 }), id, meta: JSON.stringify({ department }),
  });
  const aisle = (label: string): MapElement => ({ ...el('aisle', 'polyline', [[0, 10], [20, 10]]), label });
  const signed = (a: MapElement, shelves: MapElement[]) => aisleSign(a, shelves, shelfDepartments(shelves, []));

  it('a name that is a number is the head of its sign; a name that is not one is the head whole', () => {
    expect(aisleNumber('Aisle 34')).toBe('34');
    expect(aisleNumber('Aisle 12B')).toBe('12B');
    expect(aisleNumber('Row 7')).toBe('7');
    expect(aisleNumber('34')).toBe('34');
    expect(aisleNumber('Main Street')).toBeNull();
    expect(aisleNumber('Aisle 3 & 4')).toBeNull();
    expect(signed(aisle('Main Street'), [])).toEqual({ head: 'Main Street', categories: [] });
    expect(signed(aisle(''), [])).toBeNull();
  });

  it('the shelves that line an aisle are within half a shopper\'s aisle and half a shelf of its line — nothing further', () => {
    const near = shelf('near', 10, 8.2, 6, 'Dairy');
    const far = shelf('far', 10, 30, 6, 'Dairy');
    expect(AISLE_LINING_M).toBe(2.0);
    expect(aisleLining(aisle('Aisle 3'), [near, far]).map((s) => s.id)).toEqual(['near']);
  });

  it('the sign is what the shelves along the aisle hold — the department with the most shelves first', () => {
    const shelves = [
      shelf('a', 3, 8.2, 6, 'Baby'), shelf('b', 3, 11, 6, 'Baby'),
      shelf('c', 9, 8.2, 6, 'Pet Care'), shelf('d', 9, 11, 6, 'Pet Care'), shelf('e', 9, 11.8, 6, 'Pet Care'),
      shelf('f', 16, 8.2, 6, 'Paper & Cleaning'),
    ];
    // three each of Pet Care and Baby, one of Paper & Cleaning — which the sign has no room for
    expect(signed(aisle('Aisle 7'), shelves)).toEqual({ head: '7', categories: ['Pet Care', 'Baby'] });
    // a shelf with no department to its name says nothing
    const bare: MapElement = { ...shelf('bare', 10, 11, 6, 'x'), meta: '' };
    expect(signed(aisle('Aisle 7'), [bare])).toEqual({ head: '7', categories: [] });
  });

  it('a sign has room for 26 characters and three departments — and names the first whatever its length', () => {
    const shelves = [
      shelf('p1', 3, 8.2, 6, 'Pantry'), shelf('p2', 3, 11, 6, 'Pantry'), shelf('p3', 9, 8.2, 6, 'Pantry'),
      shelf('b', 9, 11, 6, 'Breakfast & Coffee'), shelf('s', 16, 8.2, 6, 'Snacks & Candy'),
    ];
    expect(SIGN_CHARS).toBe(26);
    expect(signed(aisle('Aisle 2'), shelves)).toEqual({ head: '2', categories: ['Pantry', 'Breakfast'] });
    // never a fourth, though there is room
    const four = ['a', 'b', 'c', 'd'].map((id, i) => shelf(id, 2 + i * 4, 11, 3, `D${i}`));
    expect(signed(aisle('Aisle 9'), four)).toEqual({ head: '9', categories: ['D0', 'D1', 'D2'] });
    // the first is named however long it is
    expect(signed(aisle('Aisle 16'), [shelf('k', 10, 11, 6, 'Kitchen & Dining & Entertaining & More')])).toEqual({ head: '16', categories: ['Kitchen'] });
    // two departments written the same way are named once
    expect(signed(aisle('Aisle 10'), [shelf('x', 3, 11, 6, 'Auto Care'), shelf('y', 9, 11, 6, 'Auto & Tires')])).toEqual({ head: '10', categories: ['Auto Care', 'Auto'] });
  });

  it('a department is written by the first of the names it goes by together', () => {
    expect(signWord('Breakfast & Coffee')).toBe('Breakfast');
    expect(signWord('Frozen')).toBe('Frozen');
    expect(signWord('Home Office')).toBe('Home Office');
  });
});

describe('aisleSigned — is an aisle’s sign on the 2D map at this zoom? (A16)', () => {
  const strip = (pts: number[][]): MapElement => ({ ...el('aisle', 'polyline', pts), label: 'Aisle 2' });
  const sign = { head: '2', categories: ['Dairy', 'Pet Care'] };

  it('waits for the zoom that signs an aisle — and then for room along its strip', () => {
    // "2 · Dairy · Pet Care" is 19 characters, 147 px at 12.5; 19 m of strip at 9 px to a metre is 171 px, 157 of them its own
    expect(aisleSigned(strip([[0, 5], [19, 5]]), sign, LABEL_ZOOM.signs - 0.1, 12.5)).toBe(false);
    expect(aisleSigned(strip([[0, 5], [19, 5]]), sign, LABEL_ZOOM.signs, 12.5)).toBe(false); // 133 px: no room yet
    expect(aisleSigned(strip([[0, 5], [19, 5]]), sign, 9, 12.5)).toBe(true);
    // the same sign on a strip bent in two is measured along both legs
    expect(aisleSigned(strip([[0, 5], [10, 5], [10, 14]]), sign, 10, 12.5)).toBe(true);
  });

  it('is no sign where nothing is held, where there is no sign, or on a strip that is not a line', () => {
    expect(aisleSigned(strip([[0, 5], [40, 5]]), { head: '2', categories: [] }, 40, 12.5)).toBe(false);
    expect(aisleSigned(strip([[0, 5], [40, 5]]), null, 40, 12.5)).toBe(false);
    expect(aisleSigned({ ...el('aisle', 'rect', { x: 0, y: 4, w: 40, h: 2, rot: 0 }), label: 'Aisle 2' }, sign, 40, 12.5)).toBe(false);
  });

  it('a sign drawn larger, as an owner may size a label, needs the more room', () => {
    // 19 characters at 19 px is 224 px; 19 m of strip at 12 px to a metre is 228, 210 of them its own
    expect(aisleSigned(strip([[0, 5], [19, 5]]), sign, 12, 19)).toBe(false);
    expect(aisleSigned(strip([[0, 5], [19, 5]]), sign, 12, 12.5)).toBe(true);
  });
});
