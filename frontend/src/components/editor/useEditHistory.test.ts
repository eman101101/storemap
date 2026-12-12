/** The editor's undo history (useEditHistory): what a change keeps, and what
 *  going back — and on — puts back, pins and all. */
import { useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditorApi } from '../../localStore';
import type { Floor, MapElement, ProductLocation } from '../../types';
import { HISTORY_CAP } from './shared';
import { useEditHistory } from './useEditHistory';
import { usePinStore } from './usePinStore';

const floor: Floor = { id: 'f1', store_id: 's1', name: 'Ground', level: 0, width_m: 30, height_m: 10, background_url: '' };
/** A rect shelf `x` metres along, 4 m long and 1 m deep, on y 2–3. */
const shelf = (id: string, x: number): MapElement => ({
  id, floor_id: 'f1', type: 'shelf', shape: 'rect', geom: { x, y: 2, w: 4, h: 1, rot: 0 }, label: '', color: '', meta: '{}', z_index: 1,
});
const A = shelf('A', 0);
const B = shelf('B', 20);
const loc = (id: string, productId: string, x: number, y: number, meta = '{}'): ProductLocation => ({
  id, product_id: productId, floor_id: 'f1', x, y, rot: 0, meta,
});

function setup(elements: MapElement[] = [A, B]) {
  const apix = { setProductLocation: vi.fn(async (productId: string) => ({ location: loc('l', productId, 0, 0) })) };
  const markDirty = vi.fn();
  const { result } = renderHook(() => {
    const [els, setEls] = useState(elements);
    const pins = usePinStore({ apix: apix as unknown as EditorApi, floor, floorElements: els });
    const history = useEditHistory({ floor, elements: els, locations: pins.locations, setElements: setEls, pins, markDirty });
    return { els, setEls, pins, history };
  });
  /** A change made the way the editor makes one: what stands is kept, then replaced. */
  const change = (label: string, next: MapElement[], pinsTo?: ProductLocation[]) => {
    const { history, els, pins } = result.current;
    act(() => {
      history.record(label, els, pins.locations);
      result.current.setEls(next);
      if (pinsTo) result.current.pins.setLocations(pinsTo);
    });
  };
  /** The floor with shelf `id` moved to `x`. */
  const withShelfAt = (id: string, x: number) => result.current.els.map((e) => (e.id === id ? shelf(id, x) : e));
  /** Load pins the way the editor does: state first, then ownership. */
  const loadPins = (rows: ProductLocation[]) => {
    act(() => {
      result.current.pins.setLocations(rows);
      result.current.pins.deriveOwners(rows, result.current.els);
    });
  };
  /** Let the queued pin saves go out. */
  const flush = () => act(() => vi.advanceTimersByTime(700));
  return { result, apix, markDirty, change, withShelfAt, loadPins, flush };
}

beforeEach(() => {
  vi.useFakeTimers(); // the pin saves are debounced
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useEditHistory — the steps', () => {
  it('starts with nothing to go back to, and going back changes nothing', () => {
    const { result } = setup();
    expect(result.current.history.count).toEqual({ past: 0, future: 0 });
    expect(result.current.history.undoLabel).toBe('');
    act(() => result.current.history.undo());
    expect(result.current.els).toEqual([A, B]);
  });

  it('a change keeps the floor as it stood before it; going back puts that back', () => {
    const { result, change, withShelfAt } = setup();
    change('move', withShelfAt('A', 3));
    expect(result.current.els[0]!.geom).toMatchObject({ x: 3 });
    expect(result.current.history.count).toEqual({ past: 1, future: 0 });
    expect(result.current.history.undoLabel).toBe('move');
    act(() => result.current.history.undo());
    expect(result.current.els).toEqual([A, B]);
    expect(result.current.history.count).toEqual({ past: 0, future: 1 });
    expect(result.current.history.undoLabel).toBe('');
  });

  it('going back and going on are the one move each way: on puts the change back', () => {
    const { result, change, withShelfAt } = setup();
    change('move', withShelfAt('A', 3));
    change('resize', withShelfAt('B', 24));
    const afterMove = [shelf('A', 3), B];
    const afterResize = [shelf('A', 3), shelf('B', 24)];
    const h = () => result.current.history;

    act(() => h().undo()); // the resize is taken back
    expect(result.current.els).toEqual(afterMove);
    expect(h().count).toEqual({ past: 1, future: 1 });
    expect(h().undoLabel).toBe('move'); // the button names the step before that
    act(() => h().undo()); // the move is taken back
    expect(result.current.els).toEqual([A, B]);
    expect(h().count).toEqual({ past: 0, future: 2 });
    act(() => h().redo()); // the move is made again
    expect(result.current.els).toEqual(afterMove);
    expect(h().count).toEqual({ past: 1, future: 1 });
    expect(h().undoLabel).toBe('move');
    act(() => h().redo()); // and the resize
    expect(result.current.els).toEqual(afterResize);
    expect(h().count).toEqual({ past: 2, future: 0 });
    expect(h().undoLabel).toBe('resize');
  });

  it('a change made after going back drops the way on', () => {
    const { result, change, withShelfAt } = setup();
    change('move', withShelfAt('A', 3));
    act(() => result.current.history.undo());
    change('move again', withShelfAt('B', 22));
    expect(result.current.history.count).toEqual({ past: 1, future: 0 });
    act(() => result.current.history.redo());
    expect(result.current.els).toEqual(withShelfAt('B', 22)); // nothing to go on to
  });

  it('a floor switched away from leaves its history: clear empties both ways', () => {
    const { result, change, withShelfAt } = setup();
    change('move', withShelfAt('A', 3));
    act(() => result.current.history.clear());
    expect(result.current.history.count).toEqual({ past: 0, future: 0 });
    expect(result.current.history.undoLabel).toBe('');
    act(() => result.current.history.undo());
    expect(result.current.els[0]!.geom).toMatchObject({ x: 3 }); // still as it was left
  });

  it(`no more than ${HISTORY_CAP} steps are kept: the oldest fall away`, () => {
    const { result, change, withShelfAt } = setup();
    for (let i = 1; i <= HISTORY_CAP + 2; i++) change(`move ${i}`, withShelfAt('A', i));
    expect(result.current.history.count.past).toBe(HISTORY_CAP);
    expect(result.current.els[0]!.geom).toMatchObject({ x: HISTORY_CAP + 2 });
    for (let i = 0; i < HISTORY_CAP; i++) act(() => result.current.history.undo());
    // back to the floor as it stood before the third change: the first two steps are gone
    expect(result.current.els[0]!.geom).toMatchObject({ x: 2 });
    expect(result.current.history.count).toEqual({ past: 0, future: HISTORY_CAP });
  });

  it('going back marks the floor unsaved', () => {
    const { result, markDirty, change, withShelfAt } = setup();
    change('move', withShelfAt('A', 3));
    act(() => result.current.history.undo());
    expect(markDirty).toHaveBeenCalled();
  });
});

describe('useEditHistory — the pins', () => {
  const onA = loc('l1', 'milk', 1, 2.5, JSON.stringify({ shelfId: 'A' }));

  it('the pins moved by a change go back with it, and their old places are what gets saved', () => {
    const { result, apix, change, withShelfAt, loadPins, flush } = setup();
    loadPins([onA]);
    change('move', withShelfAt('A', 3), [loc('l1', 'milk', 4, 2.5, onA.meta)]);
    expect(result.current.pins.locations[0]!.x).toBe(4);
    act(() => result.current.history.undo());
    expect(result.current.pins.locations).toEqual([onA]);
    flush();
    expect(apix.setProductLocation).toHaveBeenCalledTimes(1);
    expect(apix.setProductLocation).toHaveBeenCalledWith('milk', expect.objectContaining({ locationId: 'l1', x: 1, y: 2.5, shelfId: 'A' }));
  });

  it('a pin unchanged is not saved again', () => {
    const { result, apix, change, withShelfAt, loadPins, flush } = setup();
    loadPins([onA]);
    change('move', withShelfAt('B', 24)); // B moved: the pin on A did not
    act(() => result.current.history.undo());
    flush();
    expect(apix.setProductLocation).not.toHaveBeenCalled();
  });

  it('a pin made after the change was recorded is kept when the change is taken back', () => {
    const { result, change, withShelfAt, loadPins } = setup();
    loadPins([]);
    change('move', withShelfAt('A', 3));
    const late = loc('l2', 'bread', 21, 2.5, JSON.stringify({ shelfId: 'B' }));
    loadPins([late]);
    act(() => result.current.history.undo());
    expect(result.current.pins.locations).toEqual([late]);
  });

  it('a restored pin belongs to the shelf it was put on, even if the map had re-homed it since', () => {
    const { result, change, withShelfAt, loadPins } = setup();
    loadPins([onA]);
    // the pin was re-homed on B, and the map's ownership was re-derived for it
    change('re-home', withShelfAt('A', 3), [loc('l1', 'milk', 21, 2.5, JSON.stringify({ shelfId: 'B' }))]);
    act(() => result.current.pins.deriveOwners(result.current.pins.locations, result.current.els));
    expect(result.current.pins.ownerOf(result.current.pins.locations[0]!)).toBe('B');
    act(() => result.current.history.undo());
    expect(result.current.pins.ownerOf(result.current.pins.locations[0]!)).toBe('A');
  });
});
