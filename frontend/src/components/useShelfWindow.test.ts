/** The planogram windows of a catalogue store's shelf (useShelfWindow): what
 *  is asked for, when, and what is kept. The viewer's own tests cover the
 *  planogram that scrolls; this is the asking, on its own. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { api } from '../api';
import { useShelfWindow } from './useShelfWindow';
import type { Product, ShelfWindow } from '../types';

const shelfWindow = vi.spyOn(api, 'shelfWindow');

const product = (id: string): Product => ({
  id, store_id: 's', category_id: null, name: id, brand: '', sku: '', barcode: '', description: '', price: 1, image_url: '', image_crop_url: '',
});
/** A window of one shelf covering `from`..`to`, with `n` facings on its one level. */
const windowOf = (shelfId: string, from: number, to: number, n = 2): ShelfWindow => ({
  shelfId,
  u: (from + to) / 2,
  from,
  to,
  levels: [{ level: 1, count: n }],
  slots: Array.from({ length: n }, (_, i) => ({
    location: { id: `${shelfId}-${i}`, product_id: `${shelfId}-${i}`, floor_id: 'f1', x: 0, y: 0, rot: 0, meta: '{}' },
    product: product(`${shelfId}-${i}`),
  })),
});

/** A promise the test settles when it chooses. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  shelfWindow.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useShelfWindow', () => {
  it('asks for nothing until a shelf is loaded', () => {
    const { result } = renderHook(() => useShelfWindow('store'));
    expect(result.current.open).toBeNull();
    result.current.seeStretch(0, 1);
    expect(shelfWindow).not.toHaveBeenCalled();
  });

  it('a shelf is opened around a place: its first window is asked for there, and shown when it arrives', async () => {
    const first = deferred<ShelfWindow>();
    shelfWindow.mockReturnValueOnce(first.promise);
    const { result } = renderHook(() => useShelfWindow('store'));
    act(() => result.current.load('sh1', 0.5));
    expect(shelfWindow).toHaveBeenCalledTimes(1);
    expect(shelfWindow.mock.calls[0]!.slice(0, 3)).toEqual(['store', 'sh1', 0.5]);
    expect(result.current.open).toMatchObject({ shelfId: 'sh1', openAt: 0.5, strip: null, loading: true });
    await act(async () => first.resolve(windowOf('sh1', 0.3, 0.7)));
    expect(result.current.open).toMatchObject({ shelfId: 'sh1', openAt: 0.5, loading: false });
    expect(result.current.open!.strip!.loaded).toEqual([[0.3, 0.7]]);
  });

  it('one window at a time: a stretch scrolled to while one is on its way is asked for once that has landed', async () => {
    const first = deferred<ShelfWindow>();
    const second = deferred<ShelfWindow>();
    shelfWindow.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result } = renderHook(() => useShelfWindow('store'));
    act(() => result.current.load('sh1', 0.5));
    act(() => result.current.seeStretch(0, 0.7)); // scrolled to the left while the first is out
    expect(shelfWindow).toHaveBeenCalledTimes(1);
    await act(async () => first.resolve(windowOf('sh1', 0.3, 0.7)));
    // 0..0.3 is still missing: that, and no more, is asked for
    expect(shelfWindow).toHaveBeenCalledTimes(2);
    expect(shelfWindow.mock.calls[1]!.slice(0, 2)).toEqual(['store', 'sh1']);
    await act(async () => second.resolve(windowOf('sh1', 0, 0.3)));
    expect(result.current.open!.strip!.loaded).toEqual([[0, 0.7]]);
    expect(shelfWindow).toHaveBeenCalledTimes(2); // the stretch is covered
  });

  it('a window that could not be fetched is not asked for again at once', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    const first = deferred<ShelfWindow>();
    shelfWindow.mockReturnValueOnce(first.promise);
    const { result } = renderHook(() => useShelfWindow('store'));
    act(() => result.current.load('sh1', 0.5));
    await act(async () => first.reject(new TypeError('offline')));
    // what the shelf already shows is kept, and the shopper is not left waiting
    expect(result.current.open).toMatchObject({ shelfId: 'sh1', openAt: 0.5, loading: false });
    act(() => result.current.seeStretch(0, 1));
    expect(shelfWindow).toHaveBeenCalledTimes(1); // a scroll must not hammer a server that is down
    vi.setSystemTime(1_700_000_000_000 + 4000);
    act(() => result.current.seeStretch(0, 1));
    expect(shelfWindow).toHaveBeenCalledTimes(2);
  });

  it('a shelf opened again starts from what was fetched of it', async () => {
    const first = deferred<ShelfWindow>();
    shelfWindow.mockReturnValueOnce(first.promise);
    const { result } = renderHook(() => useShelfWindow('store'));
    act(() => result.current.load('sh1', 0.5));
    await act(async () => first.resolve(windowOf('sh1', 0.3, 0.7)));
    const strip = result.current.open!.strip;
    act(() => result.current.stop()); // closed
    act(() => result.current.load('sh1', 0.5)); // opened again at the same place
    expect(result.current.open!.strip).toBe(strip);
    expect(shelfWindow).toHaveBeenCalledTimes(1); // nothing is missing there: nothing is asked
  });

  it('stop: an answer that lands after the planogram closed is kept for its shelf, and nothing further is asked', async () => {
    const first = deferred<ShelfWindow>();
    shelfWindow.mockReturnValueOnce(first.promise);
    const { result } = renderHook(() => useShelfWindow('store'));
    act(() => result.current.load('sh1', 0.5));
    act(() => result.current.seeStretch(0, 1));
    act(() => result.current.stop());
    await act(async () => first.resolve(windowOf('sh1', 0.3, 0.7)));
    expect(shelfWindow).toHaveBeenCalledTimes(1);
    act(() => result.current.load('sh1', 0.5));
    expect(result.current.open!.strip!.loaded).toEqual([[0.3, 0.7]]);
  });

  it('with no store loaded, nothing is asked for', () => {
    const { result } = renderHook(() => useShelfWindow(null));
    act(() => result.current.load('sh1', 0.5));
    expect(result.current.open).toBeNull();
    expect(shelfWindow).not.toHaveBeenCalled();
  });
});
