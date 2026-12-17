/** The 2D map's places: what a marker draws — an icon in a circle, one size
 *  on screen at every zoom — and what a text label draws, which is its name
 *  and nothing else. */
import { beforeAll, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import MapCanvas from './MapCanvas';
import { parseElement } from '../types';
import type { Floor, MapElement } from '../types';
import { MARKER_ICONS, MARKER_SIZE } from '../lib/markerIcons';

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

/** A place on the floor: an entrance, a point of interest, or a text label (a point of interest with `textOnly`). */
const place = (id: string, type: MapElement['type'], x: number, y: number, label = '', meta: Record<string, unknown> = {}): MapElement =>
  parseElement({
    id, floor_id: 'f1', type, shape: 'point',
    geometry: JSON.stringify({ x, y }), label, color: '', meta: JSON.stringify(meta), z_index: 0,
  });

/** The map at a zoom, with `selected` selected in the editor. */
function draw(elements: MapElement[], scale: number, selectedId: string | null = null, edit = false) {
  const view = render(
    <MapCanvas floor={floor} elements={elements} pins={[]} viewport={{ scale, tx: 0, ty: 0 }} onViewport={() => {}} edit={edit} selectedId={selectedId} />
  );
  return view.container;
}
/** Every marker's badge — the circle under its icon — and the group drawn just after it. */
const badges = (container: HTMLElement) =>
  [...container.querySelectorAll('circle.marker-badge')].map((badge) => ({ badge, icon: badge.nextElementSibling as SVGGElement }));
const strokes = (icon: SVGGElement) => [...icon.querySelectorAll('path')].map((path) => path.getAttribute('d'));
const names = (container: HTMLElement) => [...container.querySelectorAll('text.el-label')].map((t) => t.textContent);

describe('a place marker — an icon in a circle', () => {
  it('the entrance keeps one size on screen at every zoom: its circle, ringed in white, holds the way-in icon', () => {
    for (const scale of [6, 20, 72]) {
      const container = draw([place('e', 'entrance', 10, 7, 'Main Entrance')], scale);
      const [{ badge, icon }] = badges(container);
      // the circle's radius in metres shrinks as the map grows, to the same pixels
      expect(Number(badge.getAttribute('r')) * scale).toBeCloseTo(MARKER_SIZE.entrance.r, 9);
      expect(Number(badge.getAttribute('cx'))).toBe(10);
      expect(badge.getAttribute('stroke')).toBe('#fff');
      expect(Number(badge.getAttribute('stroke-width')) * scale).toBeCloseTo(2, 9);
      // the icon: the table's own strokes, in white, in a box centred on the place
      expect(strokes(icon)).toEqual([...MARKER_ICONS.entrance.d]);
      const m = /translate\(([-\d.]+) ([-\d.]+)\) scale\(([-\d.]+)\)/.exec(icon.getAttribute('transform')!)!;
      const [, x, y, s] = m.map(Number);
      expect((x! + 12 * s!) * scale).toBeCloseTo(10 * scale, 6);
      expect((y! + 12 * s!) * scale).toBeCloseTo(7 * scale, 6);
      expect(s! * 24 * scale).toBeCloseTo(MARKER_SIZE.entrance.box, 6);
      expect(icon.getAttribute('stroke')).toBe('#fff');
      expect(icon.getAttribute('fill')).toBe('none');
      // its icon stands in for its name: the name is not written as well
      expect(names(container)).toEqual([]);
      cleanup();
    }
  });

  it('points of interest: a fixture of the store gets its own icon, a department its emoji, and anything else the star — with its name beside it', () => {
    const container = draw([
      place('w', 'poi', 4, 5, 'Washrooms'),
      place('b', 'poi', 8, 5, 'Bakery'),
      place('g', 'poi', 12, 5, 'Garden Centre'),
    ], 20);
    const drawn = badges(container);
    expect(drawn.map(({ badge }) => badge.getAttribute('cx'))).toEqual(['4', '8', '12']);
    for (const { badge } of drawn) expect(Number(badge.getAttribute('r')) * 20).toBeCloseTo(MARKER_SIZE.place.r, 9);
    expect(strokes(drawn[0]!.icon)).toEqual([...MARKER_ICONS.wc.d]);
    expect(strokes(drawn[1]!.icon)).toEqual([]); // the baker's emoji, in the circle
    expect(drawn[1]!.icon.textContent).toBe('🥖');
    expect(strokes(drawn[2]!.icon)).toEqual([...MARKER_ICONS.star.d]);
    // only a place with no symbol for its name has the name written beside it — just off its badge
    const written = [...container.querySelectorAll('text.el-label')];
    expect(written.map((t) => t.textContent)).toEqual(['Garden Centre']);
    expect(Number(written[0]!.getAttribute('x'))).toBeCloseTo(12 + (MARKER_SIZE.place.r + 5) / 20, 9);
  });

  it('an exit is a way out whatever it is called', () => {
    const container = draw([place('x', 'exit', 10, 1, 'Entrance court')], 20);
    expect(strokes(badges(container)[0]!.icon)).toEqual([...MARKER_ICONS.exit.d]);
  });
});

describe('a text label — its name, and nothing else', () => {
  const label = (text: string) => place('l', 'poi', 6, 6, text, { textOnly: true });

  it('is written where it stands, bold, over a halo of the floor’s colour — no badge, no icon', () => {
    const container = draw([label('Cafe seating')], 20);
    expect(container.querySelector('circle')).toBeNull();
    expect(container.querySelector('g path')).toBeNull(); // (the grid's own paths live in <defs>)
    const text = container.querySelector('text.el-label')!;
    expect(text.textContent).toBe('Cafe seating');
    expect([text.getAttribute('x'), text.getAttribute('y')]).toEqual(['6', '6']);
    expect(text.getAttribute('text-anchor')).toBe('middle');
    expect(text.getAttribute('font-weight')).toBe('600');
    expect(text.getAttribute('stroke')).toBe('var(--map-floor)');
    expect(text.getAttribute('paint-order')).toBe('stroke');
    // as big on screen at every zoom
    const far = Number(draw([label('Cafe seating')], 60).querySelector('text.el-label')!.getAttribute('font-size'));
    const near = Number(text.getAttribute('font-size'));
    cleanup();
    expect(near * 20).toBeCloseTo(far * 60, 9);
  });

  it('newly placed, with nothing typed yet, it says what it is while it is the selection — and nothing at all once it is not', () => {
    const fresh = [label('')];
    expect(draw(fresh, 20, 'l', true).textContent).toContain('Label');
    cleanup();
    expect(draw(fresh, 20, null, true).textContent).not.toContain('Label');
  });
});
