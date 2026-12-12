/** How the editor changes its floor (useElementEdits): the one door every
 *  change files through — on its own, or as a gesture whose pins follow once
 *  it ends — and what each leaves behind. */
import { useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditorApi, LocalSession } from '../../localStore';
import type { Floor, MapElement, ProductLocation } from '../../types';
import type { ChangeElements } from './shared';
import { useEditHistory } from './useEditHistory';
import { useElementEdits } from './useElementEdits';
import { usePinStore } from './usePinStore';

const floor: Floor = { id: 'f1', store_id: 's1', name: 'Ground', level: 0, width_m: 20, height_m: 10, background_url: '' };
/** A rect shelf `x` metres along, 4 m long and 1 m deep, on y 2–3. */
const shelf = (id: string, x: number, floorId = 'f1'): MapElement => ({
  id, floor_id: floorId, type: 'shelf', shape: 'rect', geom: { x, y: 2, w: 4, h: 1, rot: 0 }, label: '', color: '', meta: '{}', z_index: 1,
});
const A = shelf('A', 0);
const B = shelf('B', 10);
const UPSTAIRS = shelf('U', 0, 'f2');
const loc = (id: string, productId: string, x: number, y: number, meta = '{}'): ProductLocation => ({
  id, product_id: productId, floor_id: 'f1', x, y, rot: 0, meta,
});

function setup({ elements = [A, B], tryMode = false, floor: open = floor }: { elements?: MapElement[]; tryMode?: boolean; floor?: Floor | null } = {}) {
  const apix = { setProductLocation: vi.fn(async (productId: string) => ({ location: loc('l', productId, 0, 0) })) };
  const markDirty = vi.fn();
  const session = { logAction: vi.fn() };
  const { result } = renderHook(() => {
    const [els, setEls] = useState(elements);
    const pins = usePinStore({ apix: apix as unknown as EditorApi, floor: open, floorElements: els });
    const history = useEditHistory({ floor: open, elements: els, locations: pins.locations, setElements: setEls, pins, markDirty });
    const edits = useElementEdits({
      floor: open, elements: els, setElements: setEls, locations: pins.locations, setLocations: pins.setLocations, pins,
      record: history.record, markDirty, tryMode, session: session as unknown as LocalSession,
    });
    return { els, pins, history, edits };
  });
  const floorEls = () => result.current.els.filter((e) => e.floor_id === 'f1');
  /** File a change the way the map does. */
  const file = (...args: Parameters<ChangeElements>) => act(() => result.current.edits.changeElements(...args));
  /** The floor with shelf `id` moved to `x`. */
  const withShelfAt = (id: string, x: number) => floorEls().map((e) => (e.id === id ? shelf(id, x) : e));
  /** Load pins the way the editor does: state first, then ownership. */
  const loadPins = (rows: ProductLocation[]) => {
    act(() => {
      result.current.pins.setLocations(rows);
      result.current.pins.deriveOwners(rows, result.current.els);
    });
  };
  /** Let the queued pin saves go out. */
  const flush = () => act(() => vi.advanceTimersByTime(700));
  return { result, apix, markDirty, session, file, withShelfAt, loadPins, flush, floorEls };
}

beforeEach(() => {
  vi.useFakeTimers(); // the pin saves are debounced
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useElementEdits — a change on its own', () => {
  it('replaces this floor\'s elements, keeps one step of history and marks the floor unsaved', () => {
    const { result, markDirty, file } = setup();
    file([B], 'push', 'delete');
    expect(result.current.els).toEqual([B]);
    expect(result.current.history.count.past).toBe(1);
    expect(result.current.history.undoLabel).toBe('delete');
    expect(markDirty).toHaveBeenCalled();
  });

  it('the other floors\' elements are left as they are', () => {
    const { result, floorEls, file } = setup({ elements: [UPSTAIRS, A, B] });
    file([shelf('A', 3)], 'push');
    expect(result.current.els[0]).toEqual(UPSTAIRS);
    expect(floorEls().map((e) => e.id)).toEqual(['A']);
  });

  it('a change named nothing is an "edit"', () => {
    const { result, file } = setup();
    file([B], 'push');
    expect(result.current.history.undoLabel).toBe('edit');
  });

  it('with no floor open, a change is dropped', () => {
    const { result, markDirty, file } = setup({ floor: null });
    file([B], 'push');
    expect(result.current.els).toEqual([A, B]);
    expect(result.current.history.count.past).toBe(0);
    expect(markDirty).not.toHaveBeenCalled();
  });
});

describe('useElementEdits — a gesture', () => {
  const onA = loc('milk-pin', 'milk', 1, 2.5, JSON.stringify({ shelfId: 'A' }));
  const onB = loc('bread-pin', 'bread', 11, 2.5, JSON.stringify({ shelfId: 'B' }));

  it('while the frames stream the shelf moves alone; when the gesture ends its pins jump with it, once', () => {
    const { result, apix, file, withShelfAt, loadPins, flush } = setup();
    loadPins([onA, onB]);
    file(withShelfAt('A', 1), 'begin');
    file(withShelfAt('A', 2), 'live');
    file(withShelfAt('A', 3), 'live');
    expect(result.current.edits.movingShelfIds).toEqual(new Set(['A']));
    expect(result.current.pins.locations).toEqual([onA, onB]); // not yet
    expect(result.current.history.count.past).toBe(0); // no step until it ends
    file(withShelfAt('A', 3), 'push', 'move');
    expect(result.current.edits.movingShelfIds.size).toBe(0);
    expect(result.current.pins.locations.map((l) => [l.id, l.x])).toEqual([['milk-pin', 4], ['bread-pin', 11]]);
    expect(result.current.history.count).toEqual({ past: 1, future: 0 }); // one step for the whole gesture
    flush();
    expect(apix.setProductLocation).toHaveBeenCalledTimes(1);
    expect(apix.setProductLocation).toHaveBeenCalledWith('milk', expect.objectContaining({ locationId: 'milk-pin', x: 4, y: 2.5, shelfId: 'A' }));
  });

  it('the step is taken from where the gesture began, so going back brings the shelf and its products back', () => {
    const { result, file, withShelfAt, loadPins, flush } = setup();
    loadPins([onA, onB]);
    file(withShelfAt('A', 1), 'begin');
    file(withShelfAt('A', 3), 'push', 'move');
    flush();
    act(() => result.current.history.undo());
    expect(result.current.els).toEqual([A, B]);
    expect(result.current.pins.locations).toEqual([onA, onB]);
  });

  it('a gesture left where it began records a step that undoes nothing', () => {
    const { result, file, withShelfAt, loadPins } = setup();
    loadPins([onA]);
    file(withShelfAt('A', 1), 'begin');
    file(withShelfAt('A', 0), 'push', 'move');
    expect(result.current.pins.locations).toEqual([onA]);
    expect(result.current.history.count.past).toBe(1);
  });

  it('a change after a gesture starts from the state as it stands, not the gesture\'s start', () => {
    const { result, file, withShelfAt } = setup();
    file(withShelfAt('A', 1), 'begin');
    file(withShelfAt('A', 1), 'push', 'move');
    file([withShelfAt('A', 1)[0]!, B], 'push', 'rename'); // a panel edit
    act(() => result.current.history.undo());
    expect(result.current.els[0]!.geom).toMatchObject({ x: 1 }); // back to after the move, not before it
  });
});

describe('useElementEdits — the sandbox', () => {
  it('each change is named in the save log; the frames of a gesture are not', () => {
    const { session, file, withShelfAt } = setup({ tryMode: true });
    file(withShelfAt('A', 1), 'begin');
    file(withShelfAt('A', 2), 'live');
    expect(session.logAction).not.toHaveBeenCalled();
    file(withShelfAt('A', 2), 'push', 'move');
    expect(session.logAction).toHaveBeenCalledTimes(1);
    expect(session.logAction).toHaveBeenCalledWith('move');
  });

  it('a signed-in store has no save log to write to', () => {
    const { session, file } = setup();
    file([B], 'push', 'delete');
    expect(session.logAction).not.toHaveBeenCalled();
  });
});
