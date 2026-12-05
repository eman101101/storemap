/** The editor's side panel: a pull-out drawer on desktop, an on-demand drawer
 *  on phone and tablet — remembered per device. */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSidePanel } from './useSidePanel';

const KEY = 'storemap.side';

/** jsdom has no matchMedia; `phone` is what "(max-width: 860px)" answers. */
function mount(phone: boolean) {
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: phone }));
  return renderHook(() => useSidePanel());
}

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useSidePanel', () => {
  it('starts on the map tab, shut, on a device that never opened it', () => {
    const { result } = mount(false);
    expect(result.current.sideTab).toBe('map');
    expect(result.current.sideOpen).toBe(false);
  });

  it("remembers the drawer per device: open last time, open next time", () => {
    localStorage.setItem(KEY, 'open');
    expect(mount(false).result.current.sideOpen).toBe(true);
    localStorage.setItem(KEY, 'closed');
    expect(mount(false).result.current.sideOpen).toBe(false);
  });

  it('the handle opens and shuts the drawer, and remembers it', () => {
    const { result } = mount(false);
    act(() => result.current.switchSide(true));
    expect(result.current.sideOpen).toBe(true);
    expect(localStorage.getItem(KEY)).toBe('open');
    act(() => result.current.switchSide(false));
    expect(result.current.sideOpen).toBe(false);
    expect(localStorage.getItem(KEY)).toBe('closed');
  });

  it('on desktop, selecting on the map shows the panel with the tab asked for', () => {
    const { result } = mount(false);
    act(() => result.current.showTab('products'));
    expect(result.current.sideTab).toBe('products');
    expect(result.current.sideOpen).toBe(true);
    act(() => result.current.showTab('store'));
    expect(result.current.sideTab).toBe('store');
  });

  it('selecting on the map brings up the element panel — on desktop only', () => {
    const { result } = mount(false);
    act(() => result.current.autoShowPanel());
    expect(result.current.sideTab).toBe('map');
    expect(result.current.sideOpen).toBe(true);
  });

  it('on a phone the drawer stays shut over the map: tabs switch, the drawer waits for the handle', () => {
    const { result } = mount(true);
    act(() => result.current.showTab('products'));
    expect(result.current.sideTab).toBe('products');
    expect(result.current.sideOpen).toBe(false);
    act(() => result.current.autoShowPanel());
    expect(result.current.sideOpen).toBe(false);
    act(() => result.current.switchSide(true)); // the edge handle
    expect(result.current.sideOpen).toBe(true);
  });

  it('a device that refuses storage still gets a working panel', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
      setItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    });
    const { result } = mount(false);
    expect(result.current.sideOpen).toBe(false);
    act(() => result.current.switchSide(true));
    expect(result.current.sideOpen).toBe(true);
  });

  it('the tour can pull the drawer out for a tab, and gets back the way to put it', () => {
    const { result } = mount(false);
    let undo!: () => void;
    act(() => {
      undo = result.current.pullOutFor('products');
    });
    expect(result.current.sideOpen).toBe(true);
    expect(result.current.sideTab).toBe('products');
    act(() => undo());
    expect(result.current.sideOpen).toBe(false);

    // the drawer was already open: putting it back leaves it open
    act(() => result.current.switchSide(true));
    act(() => {
      undo = result.current.pullOutFor('products');
    });
    act(() => undo());
    expect(result.current.sideOpen).toBe(true);
  });

  it('the tab switchers keep their identity across renders, so the tour steps can be built once', () => {
    const { result, rerender } = mount(false);
    const { showTab, switchSide, pullOutFor } = result.current;
    rerender();
    expect(result.current.showTab).toBe(showTab);
    expect(result.current.switchSide).toBe(switchSide);
    expect(result.current.pullOutFor).toBe(pullOutFor);
  });
});
