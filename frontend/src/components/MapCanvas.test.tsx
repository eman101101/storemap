/** Regression tests for the 2D canvas's keyboard and pointer interactions. */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { useState, type ComponentProps } from 'react';
import { render, fireEvent, act, waitFor } from '@testing-library/react';
import MapCanvas from './MapCanvas';
import { parseElement } from '../types';
import type { Floor, MapElement, MapPin, Product } from '../types';
import type { RectGeom } from '../types';
import type { Viewport } from '../lib/geometry';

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

const el = (id: string, x: number): MapElement =>
  parseElement({
    id, floor_id: 'f1', type: 'shelf', shape: 'rect',
    geometry: JSON.stringify({ x, y: 4, w: 2, h: 1, rot: 0 }),
    label: '', color: '', meta: '{}', z_index: 0,
  });

describe('MapCanvas keyboard (multi-select)', () => {
  it('Delete acts on the multi-selection after it changes — no stale closure', () => {
    const elements = [el('a', 2), el('b', 6)];
    const onElementsChange = vi.fn();
    let select: ((ids: Set<string>) => void) | null = null;
    const Host = () => {
      const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
      select = setSelectedIds;
      return (
        <MapCanvas
          floor={floor}
          elements={elements}
          pins={[]}
          viewport={{ scale: 10, tx: 0, ty: 0 }}
          onViewport={() => {}}
          edit
          tool="select"
          selectedIds={selectedIds}
          onMultiSelect={setSelectedIds}
          onElementsChange={onElementsChange}
        />
      );
    };
    render(<Host />);
    // a shift-click populated the multi-selection: ONLY selectedIds changed —
    // the keydown effect must have picked the new set up (its deps used to
    // omit selectedIds, so Delete ran the pre-multi-select closure)
    act(() => select!(new Set(['a', 'b'])));
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(onElementsChange).toHaveBeenCalledTimes(1);
    expect(onElementsChange.mock.calls[0]![0]).toEqual([]);
    expect(onElementsChange.mock.calls[0]![1]).toBe('push');
  });

  it('a key acts through the callbacks the editor holds as it is pressed — the listener is not re-attached for a parent re-render', () => {
    const elements = [el('a', 2), el('b', 6)];
    const before = vi.fn();
    const after = vi.fn();
    type Change = NonNullable<ComponentProps<typeof MapCanvas>['onElementsChange']>;
    // both callers pass an inline callback: a fresh one on each of their renders
    const Host = ({ onElementsChange }: { onElementsChange: Change }) => (
      <MapCanvas
        floor={floor} elements={elements} pins={[]} viewport={{ scale: 10, tx: 0, ty: 0 }} onViewport={() => {}}
        edit selectedId="a" onElementsChange={onElementsChange}
      />
    );
    const view = render(<Host onElementsChange={before} />);
    view.rerender(<Host onElementsChange={after} />); // nothing the listener depends on changed with it
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(before).not.toHaveBeenCalled();
    expect(after.mock.calls).toEqual([[[{ ...elements[0], geom: { x: 2.25, y: 4, w: 2, h: 1, rot: 0 } }, elements[1]], 'push']]);
  });
});

// ---- the pointer ----
// jsdom measures no box, so a client pixel is a canvas pixel: at 10 px per
// metre with no offset, a point of the floor is its coordinates times ten.
// (jsdom's PointerEvent carries what the canvas reads; it has no
// setPointerCapture, which the canvas takes as best-effort.)
const S = 10;
const at = (x: number, y: number, extra: { button?: number; shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean; pointerId?: number } = {}) => ({
  pointerId: 1, clientX: x * S, clientY: y * S, button: 0, ...extra,
});

/** A rect fixture of any type on the floor. */
const rect = (id: string, type: MapElement['type'], r: RectGeom, label = '', meta = '{}'): MapElement =>
  parseElement({ id, floor_id: 'f1', type, shape: 'rect', geometry: JSON.stringify(r), label, color: '', meta, z_index: 0 });

const product = (id: string): Product => ({
  id, store_id: 's1', category_id: null, name: 'Cola', brand: '', sku: '', barcode: '', description: '', price: null, image_url: '', image_crop_url: '',
});
/** A product's pin, free-standing where it stands. */
const pin = (id: string, x: number, y: number): MapPin => ({
  location: { id, product_id: 'p1', floor_id: 'f1', x, y, rot: 0, meta: '{}' },
  product: product('p1'),
});

/** The canvas in the editor, with a spy on every callback a gesture reports to. */
function setup(elements: MapElement[], extra: Partial<ComponentProps<typeof MapCanvas>> = {}) {
  const onSelect = vi.fn();
  const onElementsChange = vi.fn();
  const onViewport = vi.fn();
  const onPinMove = vi.fn();
  const onPinSelect = vi.fn();
  const onElementClick = vi.fn();
  const onMultiSelect = vi.fn();
  const view = render(
    <MapCanvas
      floor={floor} elements={elements} pins={[]} viewport={{ scale: S, tx: 0, ty: 0 }}
      edit
      onSelect={onSelect} onElementsChange={onElementsChange} onViewport={onViewport}
      onPinMove={onPinMove} onPinSelect={onPinSelect} onElementClick={onElementClick} onMultiSelect={onMultiSelect}
      {...extra}
    />
  );
  const svg = view.container.querySelector('svg')!;
  return { ...view, svg, onSelect, onElementsChange, onViewport, onPinMove, onPinSelect, onElementClick, onMultiSelect };
}
/** What each report to a callback carried: its history phase. */
const phases = (fn: { mock: { calls: unknown[][] } }) => fn.mock.calls.map((c) => c[1]);

describe('MapCanvas pointer (editor)', () => {
  const shelf = rect('a', 'shelf', { x: 2, y: 4, w: 2, h: 1, rot: 0 });
  /** The rect the shelf itself is drawn as — a press on it reaches the canvas from the shelf. */
  const body = (svg: SVGSVGElement) => svg.querySelector('rect[x="2"]')!;

  it('selects the element pressed, and deselects on a click on empty floor', () => {
    const { svg, onSelect, onElementsChange } = setup([shelf]);
    fireEvent.pointerDown(body(svg), at(3, 4.5));
    expect(onSelect).toHaveBeenCalledWith('a'); // as soon as it is pressed
    fireEvent.pointerUp(svg, at(3, 4.5));
    expect(onElementsChange).not.toHaveBeenCalled(); // a press that never moved is not a move

    fireEvent.pointerDown(svg, at(15, 1));
    expect(onSelect).toHaveBeenCalledTimes(1); // the deselection waits for the release: the press may still turn into a pan
    fireEvent.pointerUp(svg, at(15, 1));
    expect(onSelect).toHaveBeenLastCalledWith(null);
  });

  it('a press that only jitters is still a click — it deselects, though the view followed the jitter', () => {
    const { svg, onSelect, onViewport } = setup([shelf]);
    fireEvent.pointerDown(svg, at(15, 1));
    fireEvent.pointerMove(svg, at(15.2, 1.1)); // 3 px in all: under the 4 that make a drag
    expect(onViewport).toHaveBeenCalledWith({ scale: S, tx: 2, ty: 1 });
    fireEvent.pointerUp(svg, at(15.2, 1.1));
    expect(onSelect).toHaveBeenLastCalledWith(null);
  });

  it('dragging an element reports begin, live for each further frame, and a push of the final state on release', () => {
    const { svg, onSelect, onElementsChange } = setup([shelf]);
    fireEvent.pointerDown(body(svg), at(3, 4.5));
    expect(onSelect).toHaveBeenCalledWith('a');
    expect(onElementsChange).not.toHaveBeenCalled(); // nothing moves before the pointer does
    fireEvent.pointerMove(svg, at(3.6, 4.5));
    fireEvent.pointerMove(svg, at(4.6, 4.5));
    fireEvent.pointerUp(svg, at(4.6, 4.5));
    expect(phases(onElementsChange)).toEqual(['begin', 'live', 'push']);
    // each frame is the shelf as it was grabbed, moved by the pointer's offset from where it grabbed, on the grid
    expect(onElementsChange.mock.calls[0]![0].map((e: { geom: RectGeom }) => e.geom)).toEqual([{ x: 2.5, y: 4, w: 2, h: 1, rot: 0 }]);
    expect(onElementsChange.mock.calls[1]![0].map((e: { geom: RectGeom }) => e.geom)).toEqual([{ x: 3.5, y: 4, w: 2, h: 1, rot: 0 }]);
    // the release settles once, on the elements the editor holds now, and names the gesture
    expect(onElementsChange.mock.calls[2]!.slice(1)).toEqual(['push', 'move']);
  });

  it('a cancelled drag of an element settles the same way a release does, and ends there', () => {
    const { svg, onElementsChange } = setup([shelf]);
    fireEvent.pointerDown(body(svg), at(3, 4.5));
    fireEvent.pointerMove(svg, at(4, 4.5));
    fireEvent.pointerCancel(svg, at(4, 4.5));
    expect(phases(onElementsChange)).toEqual(['begin', 'push']);
    fireEvent.pointerMove(svg, at(5, 4.5));
    expect(onElementsChange).toHaveBeenCalledTimes(2); // no gesture is running any more
  });

  it('dragging a product pin (the products filter) reports each frame uncommitted, and the release committed', () => {
    const { svg, onPinMove, onPinSelect } = setup([], { pins: [pin('loc1', 5, 5)], pickFilter: 'products' });
    fireEvent.pointerDown(svg, at(5, 5));
    expect(onPinMove).not.toHaveBeenCalled();
    fireEvent.pointerMove(svg, at(5.6, 5.4));
    fireEvent.pointerMove(svg, at(6.4, 5.4));
    expect(onPinMove.mock.calls).toEqual([
      ['loc1', 'p1', 5.5, 5.5, false], // where the pointer is, on the grid
      ['loc1', 'p1', 6.5, 5.5, false],
    ]);
    fireEvent.pointerUp(svg, at(6.4, 5.4));
    expect(onPinMove.mock.calls[2]).toEqual(['loc1', 'p1', 6.5, 5.5, true, { x: 5, y: 5 }]); // once more, committed, with where it began
    expect(onPinMove).toHaveBeenCalledTimes(3);
    expect(onPinSelect).not.toHaveBeenCalled(); // a drag is not a pick
  });

  it('a still press on a pin selects its product, in the fixtures filter too — a drag of the shelf under it drops that', () => {
    const wide = rect('s', 'shelf', { x: 2, y: 4, w: 4, h: 1, rot: 0 });
    const pins = [pin('loc1', 4, 3.6)]; // it draws on the shelf's upper edge, at (4, 4)

    const tap = setup([wide], { pins });
    fireEvent.pointerDown(tap.svg, at(4, 4));
    fireEvent.pointerUp(tap.svg, at(4, 4));
    expect(tap.onSelect).toHaveBeenCalledWith('s'); // the shelf is selected by the press all the same
    expect(tap.onPinSelect).toHaveBeenCalledWith('p1');
    expect(tap.onElementsChange).not.toHaveBeenCalled();

    const drag = setup([wide], { pins });
    fireEvent.pointerDown(drag.svg, at(4, 4));
    fireEvent.pointerMove(drag.svg, at(5, 4));
    fireEvent.pointerMove(drag.svg, at(5.2, 4));
    fireEvent.pointerUp(drag.svg, at(5.2, 4));
    expect(drag.onPinSelect).not.toHaveBeenCalled(); // the shelf won
    expect(phases(drag.onElementsChange)).toEqual(['begin', 'live', 'push']);
  });

  it('the middle button pans wherever the drag begins — on a fixture as on the open floor', () => {
    const { svg, onViewport, onElementsChange, onMultiSelect } = setup([shelf]);
    fireEvent.pointerDown(body(svg), at(3, 4.5, { button: 1 }));
    fireEvent.pointerMove(svg, at(4, 4.5, { button: 1 }));
    fireEvent.pointerUp(svg, at(4, 4.5, { button: 1 }));
    expect(onViewport).toHaveBeenCalledWith({ scale: S, tx: 10, ty: 0 });
    expect(onElementsChange).not.toHaveBeenCalled();
    expect(onMultiSelect).not.toHaveBeenCalled();
  });

  it('a drag on empty floor pans — each frame from where the drag began — and reports the viewport', () => {
    const { svg, onViewport, onSelect } = setup([shelf]);
    fireEvent.pointerDown(svg, at(10, 10));
    fireEvent.pointerMove(svg, at(11, 13));
    expect(onViewport).toHaveBeenLastCalledWith({ scale: S, tx: 10, ty: 30 });
    fireEvent.pointerMove(svg, at(11.5, 13.5));
    expect(onViewport).toHaveBeenLastCalledWith({ scale: S, tx: 15, ty: 35 });
    fireEvent.pointerUp(svg, at(11.5, 13.5));
    // a drag is not a click: the selection is left alone
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('MapCanvas pointer (the editor’s other gestures)', () => {
  const shelf = (id = 'a', x = 2) => rect(id, 'shelf', { x, y: 4, w: 2, h: 1, rot: 0 });
  /** The rect a shelf is drawn as — a press on it reaches the canvas from the shelf. */
  const body = (svg: SVGSVGElement, x = 2) => svg.querySelector(`rect[x="${x}"]`)!;
  /** The geometry one report to onElementsChange carried, for the shelf asked for. */
  const geomAt = (call: unknown[], id = 'a') => (call[0] as MapElement[]).find((e) => e.id === id)!.geom as RectGeom;
  const places = (call: unknown[]) => (call[0] as { id: string; geom: RectGeom }[]).map((e) => [e.geom.x, e.geom.y]);

  it('a drag of one of a multi-selection moves them all together', () => {
    const { svg, onElementsChange, onSelect } = setup([shelf('a', 2), shelf('b', 6)], { selectedIds: new Set(['a', 'b']) });
    fireEvent.pointerDown(body(svg), at(3, 4.5));
    expect(onSelect).toHaveBeenCalledWith('a');
    fireEvent.pointerMove(svg, at(3.5, 4.5));
    fireEvent.pointerMove(svg, at(4, 4.5));
    fireEvent.pointerUp(svg, at(4, 4.5));
    expect(phases(onElementsChange)).toEqual(['begin', 'live', 'push']);
    expect(places(onElementsChange.mock.calls[0]!)).toEqual([[2.5, 4], [6.5, 4]]);
    expect(places(onElementsChange.mock.calls[1]!)).toEqual([[3, 4], [7, 4]]);
    expect(onElementsChange.mock.calls[2]!.slice(1)).toEqual(['push', 'move']);
  });

  describe('B17: several things in hand', () => {
    const a = shelf('a', 2), b = shelf('b', 6); // 2–4 m and 6–8 m along the floor, both 4–5 m down it
    const ids = (...calls: unknown[][]) => calls.map((c) => [...(c[0] as Set<string>)]);
    /** The pan the canvas was asked for: none — its one report on mounting is the floor's own fit. */
    const panned = (onViewport: { mock: { calls: unknown[][] } }) => onViewport.mock.calls.filter(([v]) => (v as Viewport).scale === S);

    it('Shift on a fixture lets it into the selection, and out again — the rule no press could reach while Shift panned', () => {
      const one = setup([a, b]);
      fireEvent.pointerDown(body(one.svg), at(3, 4.5, { shiftKey: true }));
      fireEvent.pointerUp(one.svg, at(3, 4.5, { shiftKey: true }));
      expect(ids(...one.onMultiSelect.mock.calls)).toEqual([['a']]);
      expect(one.onSelect).not.toHaveBeenCalled(); // it is not selected on its own: it is one of several
      expect(panned(one.onViewport)).toEqual([]); // and nothing is dragged — the press is no pan
      expect(one.onElementsChange).not.toHaveBeenCalled();

      const two = setup([a, b], { selectedIds: new Set(['a']) });
      fireEvent.pointerDown(body(two.svg, 6), at(7, 4.5, { shiftKey: true }));
      expect(ids(...two.onMultiSelect.mock.calls)).toEqual([['a', 'b']]);
      // what was selected on its own is one of them now
      const alone = setup([a, b], { selectedId: 'a' });
      fireEvent.pointerDown(body(alone.svg, 6), at(7, 4.5, { shiftKey: true }));
      expect(ids(...alone.onMultiSelect.mock.calls)).toEqual([['a', 'b']]);
      const off = setup([a, b], { selectedIds: new Set(['a', 'b']) });
      fireEvent.pointerDown(body(off.svg), at(3, 4.5, { shiftKey: true }));
      expect(ids(...off.onMultiSelect.mock.calls)).toEqual([['b']]);
    });

    it('Ctrl and ⌘ do what Shift does', () => {
      for (const key of ['ctrlKey', 'metaKey'] as const) {
        const { svg, onMultiSelect } = setup([a, b]);
        fireEvent.pointerDown(body(svg, 6), at(7, 4.5, { [key]: true }));
        expect(ids(...onMultiSelect.mock.calls)).toEqual([['b']]);
      }
    });

    it('a Shift-drag on the open floor draws a box; what it crosses is the selection as it goes, and nothing pans', () => {
      const { svg, onMultiSelect, onViewport, onSelect } = setup([a, b]);
      fireEvent.pointerDown(svg, at(1, 3.5, { shiftKey: true }));
      expect(onMultiSelect).not.toHaveBeenCalled(); // not yet a drag: the selection waits
      fireEvent.pointerMove(svg, at(5, 6, { shiftKey: true })); // a box across the first shelf alone
      expect(onMultiSelect).toHaveBeenLastCalledWith(new Set(['a']));
      expect(svg.querySelector('[data-marquee]')).toHaveAttribute('width', '4'); // the box is on the map while the pointer is down
      fireEvent.pointerMove(svg, at(11, 6, { shiftKey: true })); // grown across the second
      expect(onMultiSelect).toHaveBeenLastCalledWith(new Set(['a', 'b']));
      fireEvent.pointerUp(svg, at(11, 6, { shiftKey: true }));
      expect(svg.querySelector('[data-marquee]')).toBeNull();
      expect(panned(onViewport)).toEqual([]);
      expect(onSelect).not.toHaveBeenCalled();
      // a box adds to what was in hand
      const more = setup([a, b], { selectedIds: new Set(['b']) });
      fireEvent.pointerDown(more.svg, at(1, 3.5, { shiftKey: true }));
      fireEvent.pointerMove(more.svg, at(5, 6, { shiftKey: true }));
      fireEvent.pointerUp(more.svg, at(5, 6, { shiftKey: true }));
      expect(more.onMultiSelect).toHaveBeenLastCalledWith(new Set(['a', 'b']));
    });

    it('a box that crosses nothing, or a Shift-click on the open floor, lets the selection go', () => {
      const box = setup([a, b], { selectedIds: new Set(['a']) });
      fireEvent.pointerDown(box.svg, at(12, 10, { shiftKey: true }));
      fireEvent.pointerMove(box.svg, at(13, 11, { shiftKey: true }));
      fireEvent.pointerUp(box.svg, at(13, 11, { shiftKey: true }));
      expect(box.onMultiSelect).toHaveBeenLastCalledWith(new Set());
      expect(box.onSelect).toHaveBeenLastCalledWith(null);
      const click = setup([a, b], { selectedIds: new Set(['a']) });
      fireEvent.pointerDown(click.svg, at(12, 10, { shiftKey: true }));
      fireEvent.pointerUp(click.svg, at(12, 10, { shiftKey: true }));
      expect(click.onMultiSelect.mock.calls).toEqual([[new Set()]]);
      expect(click.onSelect).toHaveBeenLastCalledWith(null);
    });

    it('a locked fixture is left out of the box, as a press leaves it alone', () => {
      const c = rect('c', 'shelf', { x: 10, y: 4, w: 2, h: 1, rot: 0 }, '', '{"locked":true}');
      const { svg, onMultiSelect } = setup([a, b, c]);
      fireEvent.pointerDown(svg, at(1, 3.5, { shiftKey: true }));
      fireEvent.pointerMove(svg, at(13, 6, { shiftKey: true }));
      fireEvent.pointerUp(svg, at(13, 6, { shiftKey: true }));
      expect(onMultiSelect).toHaveBeenLastCalledWith(new Set(['a', 'b']));
    });

    it('with the Select-multiple switch on, a finger does the same with no Shift: a press lets a fixture in or out, a drag on the floor draws the box', () => {
      const tap = setup([a, b], { multiSelect: true });
      fireEvent.pointerDown(body(tap.svg), at(3, 4.5));
      fireEvent.pointerUp(tap.svg, at(3, 4.5));
      expect(ids(...tap.onMultiSelect.mock.calls)).toEqual([['a']]);
      expect(tap.onSelect).not.toHaveBeenCalled();
      expect(tap.onElementsChange).not.toHaveBeenCalled(); // a press on a fixture in hand is no drag of it
      const box = setup([a, b], { multiSelect: true });
      fireEvent.pointerDown(box.svg, at(1, 3.5));
      fireEvent.pointerMove(box.svg, at(11, 6));
      fireEvent.pointerUp(box.svg, at(11, 6));
      expect(box.onMultiSelect).toHaveBeenLastCalledWith(new Set(['a', 'b']));
      expect(panned(box.onViewport)).toEqual([]);
    });

    it('in the items filter Shift pans, as it always did — several are taken in hand among the fixtures alone', () => {
      const { svg, onViewport, onMultiSelect } = setup([a, b], { pickFilter: 'products' });
      fireEvent.pointerDown(body(svg), at(3, 4.5, { shiftKey: true }));
      fireEvent.pointerMove(svg, at(4, 4.5, { shiftKey: true }));
      fireEvent.pointerUp(svg, at(4, 4.5, { shiftKey: true }));
      expect(onViewport).toHaveBeenCalledWith({ scale: S, tx: 10, ty: 0 });
      expect(onMultiSelect).not.toHaveBeenCalled();
    });
  });

  it('dragging an edge handle resizes the selected shelf, its other edge staying put', () => {
    const { svg, onElementsChange } = setup([shelf()], { selectedId: 'a' });
    fireEvent.pointerDown(svg.querySelector('[data-handle="e"]')!, at(4, 4.5)); // the middle of its right-hand edge
    fireEvent.pointerMove(svg, at(5.2, 4.5)); // let out onto the grid at 5.25 m
    fireEvent.pointerUp(svg, at(5.2, 4.5));
    expect(phases(onElementsChange)).toEqual(['begin', 'push']);
    expect(geomAt(onElementsChange.mock.calls[0]!)).toEqual({ x: 2, y: 4, w: 3.25, h: 1, rot: 0 });
    expect(onElementsChange.mock.calls[1]![2]).toBe('resize');
  });

  it('dragging the rotation handle turns the selected shelf — in steps of 15° while Shift is held', () => {
    const turn = (shiftKey: boolean) => {
      const { svg, onElementsChange } = setup([shelf()], { selectedId: 'a' });
      fireEvent.pointerDown(svg.querySelector('[data-handle="rot"]')!, at(3, 1.4));
      fireEvent.pointerMove(svg, at(8, 5.4, { shiftKey })); // 10° past pointing east of its middle (3, 4.5)
      return geomAt(onElementsChange.mock.calls[0]!).rot;
    };
    expect(turn(false)).toBeCloseTo((Math.atan2(0.9, 5) * 180) / Math.PI + 90, 9); // 100.2° round from upright
    expect(turn(true)).toBe(105);
  });

  it('the shelf tool draws a fixture between press and release — or, for a click, one of the default size', () => {
    const onAddElement = vi.fn();
    const { svg } = setup([], { tool: 'shelf', onAddElement });
    const draft = () => svg.querySelector('rect[stroke-dasharray="6 4"]');
    expect(draft()).toBeNull();
    fireEvent.pointerDown(svg, at(2, 2));
    fireEvent.pointerMove(svg, at(6, 4));
    expect(['x', 'y', 'width', 'height'].map((a) => draft()!.getAttribute(a))).toEqual(['2', '2', '4', '2']);
    fireEvent.pointerUp(svg, at(6, 4));
    expect(draft()).toBeNull();
    expect(onAddElement).toHaveBeenCalledTimes(1);
    expect(onAddElement.mock.calls[0]![0]).toMatchObject({
      floor_id: 'f1', type: 'shelf', shape: 'rect', geom: { x: 2, y: 2, w: 4, h: 2, rot: 0 },
      label: '', color: '', meta: '{}', z_index: 1,
    });
    expect(onAddElement.mock.calls[0]![0].id).toEqual(expect.any(String));

    fireEvent.pointerDown(svg, at(10, 10));
    fireEvent.pointerUp(svg, at(10, 10));
    expect(onAddElement.mock.calls[1]![0]).toMatchObject({ type: 'shelf', geom: { x: 10, y: 10, w: 2, h: 1, rot: 0 }, z_index: 1 });
  });

  it('each drawing tool makes its own kind of element, where it was pressed', () => {
    const tools: [NonNullable<ComponentProps<typeof MapCanvas>['tool']>, MapElement['type'], MapElement['shape'], string][] = [
      ['wall', 'wall', 'rect', ''],
      ['aisle', 'aisle', 'rect', 'Aisle'],
      ['entrance', 'entrance', 'point', 'Entrance'],
      ['poi', 'poi', 'point', ''],
    ];
    for (const [tool, type, shape, label] of tools) {
      const onAddElement = vi.fn();
      const { svg } = setup([], { tool, onAddElement });
      fireEvent.pointerDown(svg, at(5, 3));
      fireEvent.pointerUp(svg, at(5, 3));
      expect(onAddElement).toHaveBeenCalledTimes(1);
      const added = onAddElement.mock.calls[0]![0] as MapElement;
      expect([added.type, added.shape, added.label]).toEqual([type, shape, label]);
      expect(added.geom).toEqual(shape === 'rect' ? { x: 5, y: 3, w: 2, h: 1, rot: 0 } : { x: 5, y: 3 });
    }
  });

  it('the product tool adds to the shelf under the pointer, or to the group owning the nearest pin', () => {
    const onPlaceProduct = vi.fn();
    const ownerOfPin = vi.fn((id: string) => (id === 'loc1' ? 'group-shelf' : null));
    const { svg } = setup([rect('s', 'shelf', { x: 2, y: 4, w: 4, h: 1, rot: 0 })], { tool: 'product', pins: [pin('loc1', 10, 8)], onPlaceProduct, ownerOfPin });
    const ghosts = () => svg.querySelectorAll('rect[fill="rgba(47, 158, 66, 0.4)"]');
    // over the shelf: the ghost facings show where the group will land, and a press adds there
    fireEvent.pointerMove(svg, at(4, 4.5));
    expect(ghosts()).toHaveLength(8); // two rows of four along a 4 m shelf
    fireEvent.pointerDown(svg, at(4.1, 4.6));
    expect(onPlaceProduct).toHaveBeenLastCalledWith({ x: 4, y: 4.5 }, 's'); // where it was pressed, on the grid
    // off every shelf, but on a pin: the group that pin belongs to
    fireEvent.pointerMove(svg, at(10, 8));
    expect(ownerOfPin).toHaveBeenCalledWith('loc1');
    fireEvent.pointerDown(svg, at(10, 8));
    expect(onPlaceProduct).toHaveBeenLastCalledWith({ x: 10, y: 8 }, 'group-shelf');
  });

  it('locked: a press on a shelf pans rather than taking it, and clears the selection', () => {
    const { svg, onSelect, onViewport, onElementsChange } = setup([shelf()], { locked: true });
    fireEvent.pointerDown(body(svg), at(3, 4.5));
    fireEvent.pointerMove(svg, at(4, 4.5));
    fireEvent.pointerUp(svg, at(4, 4.5));
    expect(onSelect).toHaveBeenCalledWith(null);
    expect(onViewport).toHaveBeenLastCalledWith({ scale: S, tx: 10, ty: 0 });
    expect(onElementsChange).not.toHaveBeenCalled();
  });

  it('a second finger landing mid-drag settles the drag as a release would, and the pinch takes over', () => {
    const { svg, onElementsChange, onViewport } = setup([shelf()]);
    fireEvent.pointerDown(body(svg), at(3, 4.5));
    fireEvent.pointerMove(svg, at(4, 4.5));
    expect(phases(onElementsChange)).toEqual(['begin']);
    fireEvent.pointerDown(svg, at(14, 4.5, { pointerId: 2 })); // 100 px from the first finger
    // settled at once — history entry, autosave, pin re-homing — or the editor would stay mid-gesture
    expect(phases(onElementsChange)).toEqual(['begin', 'push']);
    expect(onElementsChange.mock.calls[1]![2]).toBe('move');
    fireEvent.pointerMove(svg, at(8, 4.5)); // the first finger moves in: 60 px apart
    // 0.6 × the zoom, about the fingers’ middle (9 m, 4.5 m)
    expect(onViewport).toHaveBeenLastCalledWith({ scale: 6, tx: 36, ty: 18 });
  });
});

describe('MapCanvas pointer (viewer)', () => {
  const shelf = rect('a', 'shelf', { x: 2, y: 4, w: 2, h: 1, rot: 0 });

  it('a tap on a shelf opens it; a drag pans and opens nothing', () => {
    const { svg, onElementClick, onViewport } = setup([shelf], { edit: false });
    fireEvent.pointerDown(svg, at(3, 4.5));
    fireEvent.pointerUp(svg, at(3, 4.5));
    expect(onElementClick).toHaveBeenCalledTimes(1);
    expect(onElementClick.mock.calls[0]![0]).toBe(shelf);

    fireEvent.pointerDown(svg, at(3, 4.5));
    fireEvent.pointerMove(svg, at(4, 4.5)); // 10 px: a drag
    fireEvent.pointerUp(svg, at(4, 4.5));
    expect(onViewport).toHaveBeenLastCalledWith({ scale: S, tx: 10, ty: 0 });
    expect(onElementClick).toHaveBeenCalledTimes(1);
  });

  it('two fingers zoom about where they began, and the lift of a pinch is no tap', () => {
    const { svg, onViewport, onElementClick } = setup([shelf], { edit: false });
    fireEvent.pointerDown(svg, at(10, 10));
    fireEvent.pointerDown(svg, at(14, 10, { pointerId: 2 })); // 40 px apart, midway between the two points
    expect(onViewport).toHaveBeenCalledTimes(1); // only the fit made as the canvas mounted: a pinch is begun, not yet moved
    fireEvent.pointerMove(svg, at(8, 10)); // 60 px apart: half as close again
    expect(onViewport).toHaveBeenLastCalledWith({ scale: 15, tx: -60, ty: -50 }); // the point they began over (12 m, 10 m) stays under them
    fireEvent.pointerUp(svg, at(14, 10, { pointerId: 2 }));
    fireEvent.pointerUp(svg, at(8, 10));

    // the fingers lifting one after the other must not read as a tap on what is under the last one
    fireEvent.pointerDown(svg, at(3, 4.5));
    fireEvent.pointerUp(svg, at(3, 4.5));
    expect(onElementClick).not.toHaveBeenCalled();
  });
});

// ---- what makes the canvas move the view on its own ----
// Each of these runs for its trigger alone. Both callers render again many
// times over, with a fresh callback each time (they pass inline ones): none of
// that may fire one again, or the view the shopper panned and zoomed to would
// be fitted, framed or glided away under them.
describe('MapCanvas fit and commands', () => {
  /** The 20 × 14 m floor in the 800 × 600 px a canvas starts at, with 40 px of air around it. */
  const fitted: Viewport = { scale: 36, tx: 40, ty: 48 };
  type CanvasProps = ComponentProps<typeof MapCanvas>;
  const bare = (over: Partial<CanvasProps> = {}): CanvasProps =>
    ({ floor, elements: [], pins: [], viewport: { scale: S, tx: 0, ty: 0 }, onViewport: () => {}, ...over });
  const settle = (ms = 120) => act(async () => { await new Promise<void>((done) => setTimeout(done, ms)); });

  it('fits the floor as it mounts and whenever the fit is asked for — never because the parent rendered again', () => {
    const first = vi.fn();
    const later = vi.fn();
    const view = render(<MapCanvas {...bare({ onViewport: first })} />);
    expect(first.mock.calls).toEqual([[fitted]]);
    // the parent renders again with another callback, over another view: what is on screen stays where the shopper left it
    view.rerender(<MapCanvas {...bare({ onViewport: later, viewport: { scale: 25, tx: -30, ty: 7 } })} />);
    expect(later).not.toHaveBeenCalled();
    // …but the fit button asks, and it is the parent's callback as it stands then that hears it
    view.rerender(<MapCanvas {...bare({ onViewport: later, viewport: { scale: 25, tx: -30, ty: 7 }, fitSignal: 1 })} />);
    expect(later.mock.calls).toEqual([[fitted]]);
  });

  it('frames a focus once, for its seq — not again while the parent renders with the same command', () => {
    const onViewport = vi.fn();
    const focus = (x: number, seq: number) => bare({ onViewport, focus: { x, y: 7, seq } });
    const view = render(<MapCanvas {...focus(5, 1)} />);
    expect(onViewport).toHaveBeenCalledTimes(2); // the fit as it mounted, then the focus
    // 72 px per metre — twice the floor's fit — with (5, 7) in the middle of the canvas
    expect(onViewport).toHaveBeenLastCalledWith({ scale: 72, tx: 40, ty: -204 });
    view.rerender(<MapCanvas {...focus(9, 1)} />);
    expect(onViewport).toHaveBeenCalledTimes(2);
    view.rerender(<MapCanvas {...focus(9, 2)} />);
    expect(onViewport).toHaveBeenLastCalledWith({ scale: 72, tx: -248, ty: -204 });
  });

  it('glides a zoom command in over a quarter of a second, once — a parent rendering again meanwhile starts no second glide', async () => {
    // jsdom stamps its frames from another clock than the performance.now() a
    // glide starts from (in a browser the two are one clock), which throws the
    // glide to its zoom limit at the first frame: frames are driven here on the
    // clock the glide reads.
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(
      (cb) => window.setTimeout(() => cb(performance.now()), 16) as unknown as number
    );
    const caf = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => window.clearTimeout(id));
    try {
      // as the viewer holds it: the canvas reports a viewport, and the parent hands it straight back
      const seen: Viewport[] = [];
      const command = { k: 1.3, seq: 1 };
      const Host = ({ zoomCommand }: { zoomCommand: typeof command }) => {
        const [viewport, setViewport] = useState<Viewport>({ scale: S, tx: 0, ty: 0 });
        return <MapCanvas {...bare({ viewport, onViewport: (v) => { setViewport(v); seen.push(v); }, zoomCommand })} />;
      };
      const view = render(<Host zoomCommand={command} />);
      // the glide lands on the whole command — 1.3 × the fit, about the canvas's centre…
      await waitFor(() => expect(seen.at(-1)!.scale).toBeCloseTo(46.8, 9));
      expect(seen.at(-1)!.tx).toBeCloseTo(-68, 9);
      expect(seen.at(-1)!.ty).toBeCloseTo(-27.6, 9);
      // …in frames, not a jump: the fit, then one viewport per frame of the glide
      await settle();
      expect(seen.length).toBeGreaterThan(3);
      const frames = seen.length;
      // the same command rendered again (a parent re-render): nothing glides a second time
      view.rerender(<Host zoomCommand={command} />);
      await settle();
      expect(seen).toHaveLength(frames);
    } finally {
      raf.mockRestore();
      caf.mockRestore();
    }
  });

  it('A16: a zoom command naming the zoom to land at glides there about the centre — and never below the floor’s fitted view', async () => {
    // as the labels key sends one: the sections' zoom for this canvas
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(
      (cb) => window.setTimeout(() => cb(performance.now()), 16) as unknown as number
    );
    const caf = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => window.clearTimeout(id));
    try {
      const seen: Viewport[] = [];
      const Host = ({ zoomCommand }: { zoomCommand: { to: number; seq: number } }) => {
        const [viewport, setViewport] = useState<Viewport>(fitted);
        return <MapCanvas {...bare({ viewport, onViewport: (v) => { setViewport(v); seen.push(v); }, zoomCommand })} />;
      };
      const view = render(<Host zoomCommand={{ to: 54, seq: 1 }} />);
      // one and a half times the fit, about the floor's middle
      await waitFor(() => expect(seen.at(-1)!.scale).toBeCloseTo(54, 9));
      expect(seen.at(-1)!.tx).toBeCloseTo(-140, 9);
      expect(seen.at(-1)!.ty).toBeCloseTo(-78, 9);
      await settle();
      expect(seen.length).toBeGreaterThan(3); // in frames, not a jump
      // a zoom under the fit is the fit: a small shop is not shrunk to show its aisles
      seen.length = 0;
      view.rerender(<Host zoomCommand={{ to: 5, seq: 2 }} />);
      await waitFor(() => expect(seen.at(-1)!.scale).toBeCloseTo(fitted.scale, 9));
      expect(seen.at(-1)!.tx).toBeCloseTo(fitted.tx, 9);
      expect(seen.at(-1)!.ty).toBeCloseTo(fitted.ty, 9);
    } finally {
      raf.mockRestore();
      caf.mockRestore();
    }
  });
});
