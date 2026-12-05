/** The planogram editor's actions on the shelf being edited: moving, copying
 *  and removing a facing, and the shelf's planogram options. */
import { useState } from 'react';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { EditorApi } from '../../localStore';
import type { ElementBase } from '../../types';
import type { Floor, MapElement, ProductLocation } from '../../types';
import type { ChangeElements } from './shared';
import { usePinStore } from './usePinStore';
import { usePlanogramEditor } from './usePlanogramEditor';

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

function setup(opts: { shelfPreview?: MapElement | null; elements?: MapElement[] } = {}) {
  const elements = opts.elements ?? [A, B];
  let seq = 0;
  const apix = {
    // answers with the row the editor sent, as the server does
    setProductLocation: vi.fn(async (productId: string, body: Record<string, unknown>) => ({
      location: loc(
        (body.locationId as string | undefined) ?? `new-${++seq}`, productId, body.x as number, body.y as number,
        JSON.stringify({ shelfId: body.shelfId, shelf_level: body.shelfLevel, w: body.facingW, groupPin: body.groupPin, groupOnly: body.groupOnly }),
      ),
    })),
    deleteLocation: vi.fn(async () => ({})),
  };
  const changeElements = vi.fn<ChangeElements>();
  const shelfPreview: MapElement | null = 'shelfPreview' in opts ? opts.shelfPreview ?? null : A;
  const { result } = renderHook(() => {
    const [selectedPinProductId, setSelectedPinProductId] = useState<string | null>(null);
    const pins = usePinStore({ apix: apix as unknown as EditorApi, floor, floorElements: elements });
    const planogram = usePlanogramEditor({
      apix: apix as unknown as EditorApi, floor, floorElements: elements, changeElements, shelfPreview, pins,
      selectedPinProductId, setSelectedPinProductId,
    });
    return { pins, planogram, selectedPinProductId, setSelectedPinProductId };
  });
  const load = (rows: ProductLocation[]) => {
    const { pins } = result.current;
    act(() => {
      pins.setLocations(rows);
      pins.deriveOwners(rows, elements);
    });
  };
  const lastBody = () => apix.setProductLocation.mock.lastCall![1] as Record<string, unknown>;
  /** the shelf as the last edit left it, with how it was filed */
  const edited = () => {
    const [next, mode, label] = changeElements.mock.lastCall!;
    return { after: next.find((e) => e.id === 'A')!, mode, label, next };
  };
  return { result, apix, changeElements, load, lastBody, edited };
}

describe('usePlanogramEditor — facings', () => {
  it('a drag in the planogram places the facing at that spot, on that row', async () => {
    const h = setup();
    h.load([loc('f1', 'p1', 1, 2.5, JSON.stringify({ shelfId: 'A', shelf_level: 1, w: 0.3 }))]);

    await act(async () => h.result.current.planogram.moveFacing('f1', 0.25, 2));
    expect(h.apix.setProductLocation).toHaveBeenLastCalledWith('p1', {
      floor_id: 'f1', locationId: 'f1', x: 1, y: 2.5, shelfId: 'A', shelfLevel: 2, facingW: 0.3,
    });
    expect(h.result.current.pins.locations[0]).toMatchObject({ x: 1, y: 2.5 });
  });

  it('a drag past either end stops at the shelf\'s end', async () => {
    const h = setup();
    h.load([loc('f1', 'p1', 1, 2.5, JSON.stringify({ shelfId: 'A', shelf_level: 1 }))]);

    await act(async () => h.result.current.planogram.moveFacing('f1', 1.4, 1));
    expect(h.lastBody()).toMatchObject({ x: 4 });
    await act(async () => h.result.current.planogram.moveFacing('f1', -0.2, 1));
    expect(h.lastBody()).toMatchObject({ x: 0 });
  });

  it('"Add copy" puts a second facing beside the original on the same row — never on top of it', async () => {
    const h = setup();
    // the only facing on its row: with nothing else to dodge, a copy used to land exactly here
    const lone = loc('f1', 'p1', 1, 2.5, JSON.stringify({ shelfId: 'A', shelf_level: 1, w: 0.3 }));
    h.load([lone]);

    await act(async () => h.result.current.planogram.addFacingCopy('f1'));
    expect(h.apix.setProductLocation).toHaveBeenCalledTimes(1);
    const [productId, body] = h.apix.setProductLocation.mock.lastCall!;
    expect(productId).toBe('p1');
    expect(body.locationId).toBeUndefined(); // a new facing, not a move
    expect(body).toMatchObject({ shelfId: 'A', shelfLevel: 1, facingW: 0.3, groupOnly: true }); // copies are never map pins
    expect(body.y).toBeCloseTo(2.5);
    expect(body.x).toBeCloseTo(1.3); // one facing width along
    expect(h.result.current.pins.locations).toHaveLength(2);
    expect(h.result.current.pins.ownerOf(h.result.current.pins.locations[1])).toBe('A');
  });

  it('the copy keeps to its own row: a busy row below does not push it around', async () => {
    const h = setup();
    h.load([
      loc('r2', 'p1', 1, 2.5, JSON.stringify({ shelfId: 'A', shelf_level: 2, w: 0.3 })),
      loc('r1', 'p2', 1.3, 2.5, JSON.stringify({ shelfId: 'A', shelf_level: 1, w: 0.3 })),
    ]);

    await act(async () => h.result.current.planogram.addFacingCopy('r2'));
    expect(h.lastBody()).toMatchObject({ shelfLevel: 2, x: 1.3 });
  });

  it('removing a facing deletes it here and on the server, and takes it out of its shelf', async () => {
    const h = setup();
    const facing = loc('f1', 'p1', 1, 2.5, JSON.stringify({ shelfId: 'A', shelf_level: 1 }));
    h.load([facing]);

    await act(async () => h.result.current.planogram.removeFacing('f1'));
    expect(h.apix.deleteLocation).toHaveBeenCalledWith('f1');
    expect(h.result.current.pins.locations).toEqual([]);
    expect(h.result.current.pins.ownerOf(facing)).toBeNull();
    expect(h.apix.setProductLocation).not.toHaveBeenCalled(); // a plain facing has no heir to settle
  });

  it("removing the group's pin promotes the shelf's next facing in its place", async () => {
    const h = setup();
    h.load([
      loc('g1', 'p1', 1, 2.5, JSON.stringify({ shelfId: 'A', groupPin: true })),
      loc('f1', 'p2', 1.2, 2.5, JSON.stringify({ shelfId: 'A', groupOnly: true })),
    ]);

    await act(async () => h.result.current.planogram.removeFacing('g1'));
    expect(h.apix.deleteLocation).toHaveBeenCalledWith('g1');
    expect(h.apix.setProductLocation).toHaveBeenCalledWith('p2', expect.objectContaining({ locationId: 'f1', groupPin: true, groupOnly: false }));
    expect(h.result.current.pins.locations.map((l) => l.id)).toEqual(['f1']);
  });

  it('the selected pin clears once its product has nothing left on the map', async () => {
    const h = setup();
    h.load([
      loc('g1', 'p1', 1, 2.5, JSON.stringify({ shelfId: 'A', groupPin: true })),
      loc('f1', 'p1', 1.2, 2.5, JSON.stringify({ shelfId: 'A', groupOnly: true })),
    ]);
    act(() => h.result.current.setSelectedPinProductId('p1'));

    await act(async () => h.result.current.planogram.removeFacing('g1'));
    expect(h.result.current.selectedPinProductId).toBe('p1'); // one facing of it is still there

    await act(async () => h.result.current.planogram.removeFacing('f1'));
    expect(h.result.current.selectedPinProductId).toBeNull();
  });
});

describe("usePlanogramEditor — the shelf's planogram options", () => {
  it('the planogram length is planogram-only: written as planWidth, clamped to 0.3–60 m', async () => {
    const h = setup();
    act(() => h.result.current.planogram.resizeShelfArea(12.34));
    expect(h.edited()).toMatchObject({ after: { meta: JSON.stringify({ planWidth: 12.34 }) }, mode: 'push', label: 'set planogram length' });

    act(() => h.result.current.planogram.resizeShelfArea(500));
    expect(JSON.parse(h.edited().after.meta).planWidth).toBe(60);
    act(() => h.result.current.planogram.resizeShelfArea(0.01));
    expect(JSON.parse(h.edited().after.meta).planWidth).toBe(0.3);
  });

  it('the row height is clamped to 64–200 px and rounded', () => {
    const h = setup();
    act(() => h.result.current.planogram.setShelfRowH(100.4));
    expect(JSON.parse(h.edited().after.meta)).toMatchObject({ rowH: 100 });
    expect(h.edited()).toMatchObject({ label: 'set planogram row height' });
    act(() => h.result.current.planogram.setShelfRowH(10));
    expect(JSON.parse(h.edited().after.meta).rowH).toBe(64);
    act(() => h.result.current.planogram.setShelfRowH(999));
    expect(JSON.parse(h.edited().after.meta).rowH).toBe(200);
  });

  it('the shelf has 1–8 rows', () => {
    const h = setup();
    act(() => h.result.current.planogram.changeShelfRows(2.6));
    expect(JSON.parse(h.edited().after.meta)).toMatchObject({ levels: 3 });
    act(() => h.result.current.planogram.changeShelfRows(0));
    expect(JSON.parse(h.edited().after.meta).levels).toBe(1);
    act(() => h.result.current.planogram.changeShelfRows(12));
    expect(JSON.parse(h.edited().after.meta).levels).toBe(8);
  });

  it('the default planogram view is stored beside them', () => {
    const h = setup();
    act(() => h.result.current.planogram.setPlanogramView('photos'));
    expect(h.edited()).toMatchObject({ after: { meta: JSON.stringify({ planogramView: 'photos' }) }, label: 'set planogram view' });
  });

  it('an option leaves the others alone, and the other shelves too', () => {
    const stocked = shelf('A', 0, { meta: JSON.stringify({ facing: 0.4, levels: 3 }) });
    const h = setup({ shelfPreview: stocked, elements: [stocked, B] });
    act(() => h.result.current.planogram.resizeShelfArea(5));
    const { after, next } = h.edited();
    expect(JSON.parse(after.meta)).toMatchObject({ facing: 0.4, levels: 3, planWidth: 5 });
    expect(next.find((e) => e.id === 'B')).toBe(B);
  });

  it('with no shelf open for editing, nothing moves and nothing is edited', async () => {
    const h = setup({ shelfPreview: null });
    h.load([loc('f1', 'p1', 1, 2.5, JSON.stringify({ shelfId: 'A' }))]);
    await act(async () => h.result.current.planogram.moveFacing('f1', 0.5, 2));
    await act(async () => h.result.current.planogram.addFacingCopy('f1'));
    act(() => {
      h.result.current.planogram.resizeShelfArea(5);
      h.result.current.planogram.setShelfRowH(100);
      h.result.current.planogram.changeShelfRows(3);
      h.result.current.planogram.setPlanogramView('photos');
    });
    expect(h.apix.setProductLocation).not.toHaveBeenCalled();
    expect(h.changeElements).not.toHaveBeenCalled();
  });
});
