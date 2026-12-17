/** The selection’s handles on the 2D map: what they show, and — under a
 *  finger — the larger, invisible targets spread about them. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import MapCanvas from './MapCanvas';
import { parseElement, type Floor, type MapElement } from '../types';

// jsdom has no ResizeObserver — MapCanvas sizes itself with one
beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const floor: Floor = {
  id: 'f1', store_id: 's1', name: 'Main', level: 0, width_m: 20, height_m: 14, background_url: '',
};
/** A shelf 10 m by 2 m from the corner (0, 0): at 20 px to the metre, 200 px by 40. */
const shelf: MapElement = parseElement({
  id: 's', floor_id: 'f1', type: 'shelf', shape: 'rect', geometry: JSON.stringify({ x: 0, y: 0, w: 10, h: 2, rot: 0 }), label: '', color: '', meta: '{}', z_index: 0,
});
/** Whether the pointer in hand answers as a finger: jsdom has no matchMedia. */
function pointer(coarse: boolean) {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: coarse && query === '(pointer: coarse)', media: query, onchange: null })));
}
/** The shelf, selected in the editor, at `scale` px to the metre. */
function draw(scale = 20) {
  render(<MapCanvas floor={floor} elements={[shelf]} pins={[]} viewport={{ scale, tx: 0, ty: 0 }} onViewport={() => {}} edit selectedId="s" />);
}
/** The handles of the selection, by name, with what each covers on screen (a square’s side, a disc’s diameter). */
function sizes(scale: number) {
  const px = (value: string | null) => Math.round(Number(value) * scale * 10) / 10;
  return [...document.querySelectorAll('[data-handle]')].map((h) =>
    `${h.getAttribute('data-handle')}${h.classList.contains('handle-touch') ? '·target' : ''}: ${px(h.tagName === 'rect' ? h.getAttribute('width') : String(Number(h.getAttribute('r')) * 2))}`
  );
}

describe('a selected shelf’s handles', () => {
  it('with a mouse: 9 px squares and a 12 px turn handle — nothing else catches the pointer', () => {
    pointer(false);
    draw();
    expect(document.querySelectorAll('.handle-touch')).toHaveLength(0);
    expect(sizes(20)).toEqual(['nw: 9', 'n: 9', 'ne: 9', 'e: 9', 'se: 9', 's: 9', 'sw: 9', 'w: 9', 'rot: 12']);
  });

  it('under a finger: 11 px squares to see, each with an invisible target about it — only as wide as the next handle allows', () => {
    pointer(true);
    // 40 px across the shelf: a corner is 20 px from the middle of its short side, so those targets are only twice the handle;
    // the top edge’s middle is 26 px under the turn handle, and the bottom edge’s has 40 px to itself
    draw();
    expect(sizes(20)).toEqual([
      'nw·target: 18', 'nw: 11', 'n·target: 23.4', 'n: 11', 'ne·target: 18', 'ne: 11',
      'e·target: 18', 'e: 11', 'se·target: 18', 'se: 11', 's·target: 36', 's: 11', 'sw·target: 18', 'sw: 11',
      'w·target: 18', 'w: 11', 'rot·target: 23.4', 'rot: 12',
    ]);
  });

  it('zoomed in, the same shelf has room for the full target — and the middle of it stays free to move it by', () => {
    pointer(true);
    // twice the zoom: 80 px across, 40 px from a corner to the middle of its side: 36 px targets, 4 px apart
    draw(40);
    expect(sizes(40).slice(0, 4)).toEqual(['nw·target: 36', 'nw: 11', 'n·target: 23.4', 'n: 11']);
    expect(sizes(40)[10]).toBe('s·target: 44'); // the bottom edge’s middle: the full target at last
    // the turn handle is 26 px above the edge at any zoom: 45 % of that each way
    expect(sizes(40).at(-2)).toBe('rot·target: 23.4');
  });
});
