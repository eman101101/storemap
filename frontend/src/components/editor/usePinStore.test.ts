/** The editor's pin store: which shelf owns a pin, the group's one map pin,
 *  and the saves that keep the pins and the server in step. */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditorApi } from '../../localStore';
import type { ElementBase } from '../../types';
import type { Floor, MapElement, ProductLocation } from '../../types';
import { shelfIdAtPoint, usePinStore, type PinSave } from './usePinStore';

const floor: Floor = { id: 'f1', store_id: 's1', name: 'Ground', level: 0, width_m: 20, height_m: 10, background_url: '' };
/** A rect shelf `x` metres along, 4 m long and 1 m deep, on y 2–3. */
const shelf = (id: string, x: number, extra: Partial<ElementBase> = {}): MapElement => ({
  id, floor_id: 'f1', type: 'shelf', shape: 'rect', geom: { x, y: 2, w: 4, h: 1, rot: 0 }, label: '', color: '', meta: '{}', z_index: 1, ...extra,
});
const A = shelf('A', 0);
const B = shelf('B', 10);
const loc = (id: string, productId: string, x: number, y: number, meta = '{}'): ProductLocation => ({
  id, product_id: productId, floor_id: 'f1', x, y, rot: 0, meta,
});

let seq = 0;
/** An API double that answers every placement with the row the editor sent. */
function setup(elements: MapElement[] = [A, B]) {
  const saved: Record<string, unknown>[] = [];
  const apix = {
    setProductLocation: vi.fn(async (productId: string, body: Record<string, unknown>) => {
      saved.push(body);
      return {
        location: loc(
          (body.locationId as string | undefined) ?? `new-${++seq}`,
          productId,
          body.x as number,
          body.y as number,
          JSON.stringify({
            ...(body.shelfId ? { shelfId: body.shelfId } : {}),
            ...(body.shelfLevel !== undefined ? { shelf_level: body.shelfLevel } : {}),
            ...(body.facingW !== undefined ? { w: body.facingW } : {}),
            ...(body.pinW !== undefined ? { pinW: body.pinW } : {}),
            ...(body.pinH !== undefined ? { pinH: body.pinH } : {}),
            ...(body.groupPin ? { groupPin: true } : {}),
            ...(body.groupOnly ? { groupOnly: true } : {}),
          }),
        ),
      };
    }),
  };
  const { result } = renderHook(() => usePinStore({ apix: apix as unknown as EditorApi, floor, floorElements: elements }));
  return { result, apix, saved, setProductLocation: apix.setProductLocation };
}

/** Load rows the way the editor does: state first, then ownership. */
function load(result: ReturnType<typeof setup>['result'], rows: ProductLocation[], elements: MapElement[] = [A, B]) {
  act(() => {
    result.current.setLocations(rows);
    result.current.deriveOwners(rows, elements);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('shelfIdAtPoint', () => {
  it('names the shelf a point lies in, and nothing on open floor', () => {
    expect(shelfIdAtPoint({ x: 2, y: 2.5 }, [A, B])).toBe('A');
    expect(shelfIdAtPoint({ x: 12, y: 2.5 }, [A, B])).toBe('B');
    expect(shelfIdAtPoint({ x: 8, y: 8 }, [A, B])).toBeNull();
  });

  it('forgives a quarter of a metre outside the edge — no more', () => {
    expect(shelfIdAtPoint({ x: -0.2, y: 2.5 }, [A])).toBe('A');
    expect(shelfIdAtPoint({ x: -0.4, y: 2.5 }, [A])).toBeNull();
    expect(shelfIdAtPoint({ x: 2, y: 1.8 }, [A])).toBe('A');
    expect(shelfIdAtPoint({ x: 2, y: 1.7 }, [A])).toBeNull();
  });

  it('a point inside two overlapping shelves belongs to the first one drawn', () => {
    const C = shelf('C', 3);
    expect(shelfIdAtPoint({ x: 3.5, y: 2.5 }, [A, C])).toBe('A');
    expect(shelfIdAtPoint({ x: 3.5, y: 2.5 }, [C, A])).toBe('C');
    // …but a shelf the point is merely near loses to one it is inside
    expect(shelfIdAtPoint({ x: 5, y: 2.5 }, [A, C])).toBe('C');
  });

  it('only shelves count — a wall under the point is no home for a pin', () => {
    const wall: MapElement = { ...shelf('W', 0), type: 'wall' };
    expect(shelfIdAtPoint({ x: 2, y: 2.5 }, [wall])).toBeNull();
  });
});

describe('usePinStore — who owns a pin', () => {
  it('derives owners: the pinning the user made wins; only a gap falls back to where the pin sits', () => {
    const { result } = setup();
    const sitsOnA = loc('l1', 'p1', 1, 2.5);
    const pinnedToB = loc('l2', 'p2', 1, 2.5, JSON.stringify({ shelfId: 'B' })); // sits over A, belongs to B
    const shelfGone = loc('l3', 'p3', 1, 2.5, JSON.stringify({ shelfId: 'no-longer-here' })); // falls back to A
    const free = loc('l4', 'p4', 8, 8);
    load(result, [sitsOnA, pinnedToB, shelfGone, free]);

    expect(result.current.ownerOf(sitsOnA)).toBe('A');
    expect(result.current.ownerOf(pinnedToB)).toBe('B');
    expect(result.current.ownerOf(shelfGone)).toBe('A');
    expect(result.current.ownerOf(free)).toBeNull();
  });

  it("a top-level shelfId outranks the meta copy, and an unparsable meta is no owner at all", () => {
    const { result } = setup();
    const topWins = { ...loc('l1', 'p1', 1, 2.5, JSON.stringify({ shelfId: 'A' })), shelfId: 'B' };
    const corrupt = loc('l2', 'p2', 8, 8, '{not json');
    load(result, [topWins, corrupt]);

    expect(result.current.ownerOf(topWins)).toBe('B');
    expect(result.current.ownerOf(corrupt)).toBeNull();
  });

  it('an owner is stamped by hand when a pin is placed, and forgotten when it is removed', () => {
    const { result } = setup();
    const pin = loc('l1', 'p1', 8, 8);
    load(result, [pin]);
    expect(result.current.ownerOf(pin)).toBeNull();

    act(() => result.current.stampOwner('l1', 'B'));
    expect(result.current.ownerOf(pin)).toBe('B');
    act(() => result.current.forgetOwner('l1'));
    expect(result.current.ownerOf(pin)).toBeNull();
  });

  it('metaOwnerOf reads what is persisted on the row: shelfId first, then meta.shelfId', () => {
    const { result } = setup();
    const top = { ...loc('l1', 'p1', 8, 8), shelfId: 'B' };
    const inMeta = loc('l2', 'p2', 8, 8, JSON.stringify({ shelfId: 'A' }));
    const neither = loc('l3', 'p3', 8, 8);
    const corrupt = loc('l4', 'p4', 8, 8, '{not json');
    load(result, [top, inMeta, neither, corrupt]);
    act(() => result.current.stampOwner('l4', 'B'));

    expect(result.current.metaOwnerOf(top)).toBe('B');
    expect(result.current.metaOwnerOf(inMeta)).toBe('A');
    expect(result.current.metaOwnerOf(neither)).toBeNull();
    // unparsable meta: the live map has the answer
    expect(result.current.metaOwnerOf(corrupt)).toBe('B');
  });

  it('a shelf has a group pin only when one of its own facings carries the flag', () => {
    const { result } = setup();
    const groupPin = loc('g1', 'p1', 1, 2.5, JSON.stringify({ groupPin: true }));
    const strayFlag = loc('s1', 'p2', 11, 2.5, JSON.stringify({ groupPin: true, shelfId: 'A' }));
    load(result, [groupPin, strayFlag]);

    expect(result.current.shelfHasGroupPin('A')).toBe(true);
    // the flag alone is not enough: the facing pinned to A is not B's
    expect(result.current.shelfHasGroupPin('B')).toBe(false);
  });
});

describe('usePinStore — saving pins', () => {
  it('a save built from a pin carries its planogram placement and size forward', () => {
    const { result } = setup();
    const placed = loc('l1', 'p1', 1, 2.5, JSON.stringify({ shelfId: 'A', shelf_level: 2, w: 0.32, pinW: 3, pinH: 0.3 }));
    const bare = loc('l2', 'p2', 8, 8);
    load(result, [placed, bare]);

    // the server rebuilds meta from the fields it is sent — a bare move would erase these
    expect(result.current.pinSaveFrom(placed, 5, 6)).toEqual({
      productId: 'p1', locationId: 'l1', x: 5, y: 6, floorId: 'f1', shelfId: 'A', shelfLevel: 2, facingW: 0.32, pinW: 3, pinH: 0.3,
    });
    const free: PinSave = result.current.pinSaveFrom(bare, 5, 6);
    expect(free).toEqual({ productId: 'p2', locationId: 'l2', x: 5, y: 6, floorId: 'f1' });
    expect(free.shelfId).toBeUndefined(); // a free pin has no shelf to carry
  });

  it('queued saves go out together after the debounce, the latest per pin', async () => {
    const { result, setProductLocation } = setup();
    act(() => {
      result.current.schedulePinSaves([{ productId: 'p1', locationId: 'l1', x: 1, y: 2, floorId: 'f1' }]);
      result.current.schedulePinSaves([{ productId: 'p2', locationId: 'l2', x: 3, y: 4, floorId: 'f1' }]);
    });
    // the same pin dragged on: its earlier position is superseded, not saved twice
    act(() => result.current.schedulePinSaves([{ productId: 'p1', locationId: 'l1', x: 9, y: 9, floorId: 'f1' }]));
    expect(setProductLocation).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(setProductLocation).toHaveBeenCalledTimes(2);
    // in queue order: the other pin, then the re-queued one at its latest position
    expect(setProductLocation).toHaveBeenNthCalledWith(1, 'p2', expect.objectContaining({ locationId: 'l2', x: 3, y: 4 }));
    expect(setProductLocation).toHaveBeenNthCalledWith(2, 'p1', expect.objectContaining({ locationId: 'l1', x: 9, y: 9 }));

    // the queue is spent
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(setProductLocation).toHaveBeenCalledTimes(2);
  });

  it('nothing queued, nothing sent', async () => {
    const { result, setProductLocation } = setup();
    act(() => result.current.schedulePinSaves([]));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(setProductLocation).not.toHaveBeenCalled();
  });

  it('dragging a pin is local until it is released, then one save names the shelf it landed on', async () => {
    const { result, setProductLocation } = setup();
    const pin = loc('l1', 'p1', 1, 2.5, JSON.stringify({ shelfId: 'A', shelf_level: 2, w: 0.32 }));
    load(result, [pin]);

    act(() => result.current.movePin('l1', 'p1', 1.5, 2.6, false));
    expect(result.current.locations[0]).toMatchObject({ id: 'l1', x: 1.5, y: 2.6 });
    expect(setProductLocation).not.toHaveBeenCalled();

    // dropped onto shelf B: the move carries the pin's planogram placement along
    await act(async () => result.current.movePin('l1', 'p1', 11, 2.5, true));
    expect(setProductLocation).toHaveBeenCalledTimes(1);
    expect(setProductLocation).toHaveBeenCalledWith('p1', {
      floor_id: 'f1', locationId: 'l1', x: 11, y: 2.5, shelfId: 'B', shelfLevel: 2, facingW: 0.32,
    });
    expect(result.current.ownerOf(result.current.locations[0])).toBe('B');

    // dropped on open floor: no shelf in the request — the server reads that as open floor
    await act(async () => result.current.movePin('l1', 'p1', 8, 8, true));
    expect(setProductLocation).toHaveBeenLastCalledWith('p1', expect.objectContaining({ locationId: 'l1', x: 8, y: 8 }));
    expect(setProductLocation.mock.lastCall![1].shelfId).toBeUndefined();
    expect(result.current.ownerOf(result.current.locations[0])).toBeNull();
  });

  it("resizing a pin's marker writes the size at once and saves the whole pin", async () => {
    const { result, setProductLocation } = setup();
    const pin = loc('l1', 'p1', 1, 2.5, JSON.stringify({ shelfId: 'A', shelf_level: 2, w: 0.32 }));
    load(result, [pin]);

    act(() => result.current.setPinSize(result.current.locations[0], 4, 0.5));
    expect(JSON.parse(result.current.locations[0].meta)).toEqual({ shelfId: 'A', shelf_level: 2, w: 0.32, pinW: 4, pinH: 0.5 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(setProductLocation).toHaveBeenCalledWith('p1', {
      floor_id: 'f1', locationId: 'l1', x: 1, y: 2.5, shelfId: 'A', shelfLevel: 2, facingW: 0.32, pinW: 4, pinH: 0.5,
    });
  });

  it('persistPinUpdate patches only the fields it is given, and sends what the pin now holds', async () => {
    const { result, setProductLocation } = setup();
    const pin = loc('l1', 'p1', 1, 2.5, JSON.stringify({ shelfId: 'A', shelf_level: 1, w: 0.3, pinW: 3, pinH: 0.3 }));
    load(result, [pin]);

    // a drag in the planogram: new spot and row; the width and the marker keep theirs
    await act(async () => result.current.persistPinUpdate(result.current.locations[0], { x: 2, y: 2.5, shelfLevel: 3 }));
    expect(JSON.parse(result.current.locations[0].meta)).toEqual({ shelfId: 'A', shelf_level: 3, w: 0.3, pinW: 3, pinH: 0.3 });
    expect(result.current.locations[0]).toMatchObject({ x: 2, y: 2.5 });
    expect(setProductLocation).toHaveBeenLastCalledWith('p1', {
      floor_id: 'f1', locationId: 'l1', x: 2, y: 2.5, shelfId: 'A', shelfLevel: 3, facingW: 0.3, pinW: 3, pinH: 0.3,
    });
    expect(setProductLocation.mock.lastCall![1]).not.toHaveProperty('imgRot');
  });

  it('a photo turn goes to the server only with its own edit — zero is a real turn', async () => {
    const { result, setProductLocation } = setup();
    const pin = loc('l1', 'p1', 1, 2.5, JSON.stringify({ shelfId: 'A', shelf_level: 1 }));
    load(result, [pin]);

    await act(async () => result.current.persistPinUpdate(result.current.locations[0], { imgRot: 0 }));
    expect(JSON.parse(result.current.locations[0].meta)).toEqual({ shelfId: 'A', shelf_level: 1, imgRot: 0 });
    expect(setProductLocation).toHaveBeenLastCalledWith('p1', expect.objectContaining({ imgRot: 0 }));
  });
});

describe('usePinStore — the group keeps exactly one map pin', () => {
  it('when the group pin goes, the shelf\'s first remaining facing is promoted in its place — same bar size', async () => {
    const { result, setProductLocation } = setup();
    const groupPin = loc('g1', 'p1', 1, 2.5, JSON.stringify({ groupPin: true, pinW: 4, pinH: 0.4 }));
    const facing = loc('f1', 'p2', 1.2, 2.5, JSON.stringify({ groupOnly: true }));
    const onOtherShelf = loc('o1', 'p3', 11, 2.5, JSON.stringify({ groupOnly: true }));
    load(result, [groupPin, facing, onOtherShelf]);

    await act(async () => result.current.promoteGroupPin(groupPin));
    expect(setProductLocation).toHaveBeenCalledTimes(1);
    expect(setProductLocation).toHaveBeenCalledWith('p2', {
      floor_id: 'f1', locationId: 'f1', x: 1.2, y: 2.5, shelfId: 'A', groupPin: true, groupOnly: false, pinW: 4, pinH: 0.4,
    });
    // the promoted facing takes the pin's place without leaving its shelf
    expect(result.current.ownerOf(result.current.locations.find((l) => l.id === 'f1')!)).toBe('A');
  });

  it('a group that died with its last item promotes nothing', async () => {
    const { result, setProductLocation } = setup();
    const groupPin = loc('g1', 'p1', 1, 2.5, JSON.stringify({ groupPin: true }));
    const onOtherShelf = loc('o1', 'p3', 11, 2.5, JSON.stringify({ groupOnly: true }));
    load(result, [groupPin, onOtherShelf]);

    await act(async () => result.current.promoteGroupPin(groupPin));
    expect(setProductLocation).not.toHaveBeenCalled();
  });

  it('a plain facing settles into its role: the first on a shelf is the group pin, later ones are planogram-only', async () => {
    const { result, setProductLocation } = setup();
    const groupPin = loc('g1', 'p1', 1, 2.5, JSON.stringify({ groupPin: true }));
    const plain = loc('f1', 'p2', 11, 2.5);
    load(result, [groupPin, plain]);

    // shelf B has no group pin yet
    await act(async () => result.current.settleGroupFlags(result.current.locations.find((l) => l.id === 'f1')!, 'B'));
    expect(setProductLocation).toHaveBeenLastCalledWith('p2', {
      floor_id: 'f1', locationId: 'f1', x: 11, y: 2.5, shelfId: 'B', groupPin: true, groupOnly: false, pinW: 3, pinH: 0.3,
    });

    // shelf A already has one
    await act(async () => result.current.settleGroupFlags(result.current.locations.find((l) => l.id === 'f1')!, 'A'));
    expect(setProductLocation).toHaveBeenLastCalledWith('p2', {
      floor_id: 'f1', locationId: 'f1', x: 11, y: 2.5, shelfId: 'A', groupOnly: true, groupPin: false,
    });
  });

  it('a free pin (no shelf) stays plain — nothing is sent', async () => {
    const { result, setProductLocation } = setup();
    const plain = loc('f1', 'p2', 8, 8);
    load(result, [plain]);
    await act(async () => result.current.settleGroupFlags(plain, null));
    expect(setProductLocation).not.toHaveBeenCalled();
  });
});
