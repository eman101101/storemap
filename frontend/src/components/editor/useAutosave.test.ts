/** The editor's autosave: a change is written once the edits settle, a failed
 *  write shows on the badge and can be sent again, and leaving with unsaved
 *  work warns first. */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditorApi } from '../../localStore';
import type { Floor, MapElement } from '../../types';
import { useAutosave } from './useAutosave';

const floor: Floor = { id: 'f1', store_id: 's1', name: 'Ground', level: 0, width_m: 20, height_m: 10, background_url: '' };
const shelfAt = (x: number): MapElement => ({
  id: 'A', floor_id: 'f1', type: 'shelf', shape: 'rect', geom: { x, y: 2, w: 4, h: 1, rot: 0 }, label: 'A1', color: '', meta: '{}', z_index: 1,
});

function setup() {
  const saveElements = vi.fn(async () => ({}));
  const apix = { saveElements } as unknown as EditorApi;
  const { result, rerender } = renderHook(
    ({ floorElements }: { floorElements: MapElement[] }) => useAutosave({ apix, floor, floorElements }),
    { initialProps: { floorElements: [shelfAt(0)] } },
  );
  return { result, rerender, saveElements };
}

const settle = (ms = 700) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useAutosave', () => {
  it('writes nothing while nothing has changed', async () => {
    const { result, saveElements } = setup();
    await settle(5000);
    expect(saveElements).not.toHaveBeenCalled();
    await act(async () => result.current.saveNow());
    expect(saveElements).not.toHaveBeenCalled();
    expect(result.current.saveState).toBe('saved');
  });

  it('a change is written once the edits settle — the floor, as its rows', async () => {
    const { result, saveElements } = setup();
    act(() => result.current.markDirty());
    expect(result.current.saveState).toBe('dirty');
    expect(result.current.isDirty()).toBe(true);

    await settle(699);
    expect(saveElements).not.toHaveBeenCalled();
    await settle(1);
    expect(saveElements).toHaveBeenCalledTimes(1);
    expect(saveElements).toHaveBeenCalledWith('f1', [expect.objectContaining({ id: 'A', geometry: '{"x":0,"y":2,"w":4,"h":1,"rot":0}' })]);
    expect(result.current.saveState).toBe('saved');
    expect(result.current.isDirty()).toBe(false);
  });

  it('edits in quick succession are one write, at the latest state', async () => {
    const { result, rerender, saveElements } = setup();
    act(() => result.current.markDirty());
    await settle(400);
    // still dragging: the map re-renders with the shelf elsewhere
    rerender({ floorElements: [shelfAt(5)] });
    await settle(400); // 800 ms after the first change, but only 400 after the last
    expect(saveElements).not.toHaveBeenCalled();
    await settle(300);
    expect(saveElements).toHaveBeenCalledTimes(1);
    expect(saveElements).toHaveBeenCalledWith('f1', [expect.objectContaining({ geometry: '{"x":5,"y":2,"w":4,"h":1,"rot":0}' })]);
  });

  it('a failed write shows on the badge, and a retry sends it again', async () => {
    const { result, saveElements } = setup();
    saveElements.mockRejectedValueOnce(new Error('offline'));
    act(() => result.current.markDirty());
    await settle(700);
    expect(result.current.saveState).toBe('error');
    expect(result.current.isDirty()).toBe(true); // the work is still unsaved

    // what the badge's Retry button does
    act(() => result.current.markDirty());
    await settle(700);
    expect(saveElements).toHaveBeenCalledTimes(2);
    expect(result.current.saveState).toBe('saved');
  });

  it('an edit made while a write is in flight goes out with the next one — it is not lost under "saved"', async () => {
    const { result, rerender, saveElements } = setup();
    let finishFirst!: () => void;
    saveElements.mockImplementationOnce(() => new Promise((resolve) => { finishFirst = () => resolve({}); }));
    act(() => result.current.markDirty());
    await settle(700);
    expect(saveElements).toHaveBeenCalledTimes(1);
    expect(result.current.saveState).toBe('saving');

    // the user keeps editing while the server is still writing
    act(() => result.current.markDirty());
    rerender({ floorElements: [shelfAt(5)] });
    await act(async () => {
      finishFirst();
      await vi.advanceTimersByTimeAsync(0);
    });
    // the finished write describes an older floor: the badge must not say saved
    expect(result.current.saveState).toBe('dirty');
    expect(result.current.isDirty()).toBe(true);

    await settle(700);
    expect(saveElements).toHaveBeenCalledTimes(2);
    expect(saveElements).toHaveBeenLastCalledWith('f1', [expect.objectContaining({ geometry: '{"x":5,"y":2,"w":4,"h":1,"rot":0}' })]);
    expect(result.current.saveState).toBe('saved');
  });

  it('leaving with unsaved work warns first; once written, it does not', async () => {
    const { result } = setup();
    const leaving = () => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(leaving()).toBe(false);

    act(() => result.current.markDirty());
    expect(leaving()).toBe(true);

    await settle(700);
    expect(leaving()).toBe(false);
  });
});
