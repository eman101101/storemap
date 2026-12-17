/** A slider or a typed field as one gesture in the editor's history
 *  (editor/useFieldEdit): when it begins, how it streams, and every way it
 *  ends. */
import { act, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useFieldEdit } from './useFieldEdit';

afterEach(() => {
  vi.useRealTimers();
});

describe('useFieldEdit — a slider', () => {
  it('a drag is one gesture: it begins on the first change, streams, and is filed once when the pointer is let go of — wherever that is', () => {
    const apply = vi.fn();
    const { result } = renderHook(() => useFieldEdit<number>(apply));
    act(() => {
      result.current(10);
      result.current(20);
      result.current(30);
    });
    expect(apply.mock.calls).toEqual([[10, 'begin'], [20, 'live'], [30, 'live']]);
    fireEvent.pointerUp(window);
    expect(apply.mock.calls).toEqual([[10, 'begin'], [20, 'live'], [30, 'live'], [30, 'push']]);
    // what changes after the release is a gesture of its own
    act(() => result.current(40));
    expect(apply.mock.calls.at(-1)).toEqual([40, 'begin']);
    fireEvent.pointerUp(window);
    expect(apply.mock.calls.at(-1)).toEqual([40, 'push']);
  });

  it('a held arrow key is one gesture, through every repeat of it, until the key goes up', () => {
    const apply = vi.fn();
    const { result } = renderHook(() => useFieldEdit<number>(apply));
    act(() => {
      result.current(5);
      result.current(10);
      result.current(15);
    });
    fireEvent.keyUp(window);
    expect(apply.mock.calls).toEqual([[5, 'begin'], [10, 'live'], [15, 'live'], [15, 'push']]);
    act(() => result.current(20));
    fireEvent.keyUp(window);
    expect(apply.mock.calls.slice(-2)).toEqual([[20, 'begin'], [20, 'push']]);
  });

  it('a cancelled pointer, and the window losing focus under a drag, each end the gesture', () => {
    const apply = vi.fn();
    const { result } = renderHook(() => useFieldEdit<number>(apply));
    act(() => result.current(1));
    fireEvent.pointerCancel(window);
    act(() => result.current(2));
    fireEvent.blur(window);
    expect(apply.mock.calls).toEqual([[1, 'begin'], [1, 'push'], [2, 'begin'], [2, 'push']]);
  });

  it('nothing between the changes and a change after are not a gesture of their own: a release with nothing streaming files nothing', () => {
    const apply = vi.fn();
    const { result } = renderHook(() => useFieldEdit<number>(apply));
    fireEvent.pointerUp(window);
    act(() => result.current(3));
    fireEvent.pointerUp(window);
    fireEvent.pointerUp(window);
    expect(apply.mock.calls).toEqual([[3, 'begin'], [3, 'push']]);
  });
});

describe('useFieldEdit — a typed field', () => {
  it('a visit to the field is one gesture: a key goes up after every character, so it ends when the field is left', () => {
    const apply = vi.fn();
    const { result } = renderHook(() => useFieldEdit<string>(apply, 'blur'));
    act(() => {
      result.current('1');
      result.current('12');
    });
    fireEvent.keyUp(window);
    fireEvent.pointerUp(window);
    // neither ends it: the value is still being typed
    expect(apply.mock.calls).toEqual([['1', 'begin'], ['12', 'live']]);
    fireEvent.focusOut(window);
    expect(apply.mock.calls).toEqual([['1', 'begin'], ['12', 'live'], ['12', 'push']]);
  });

  it('the window losing focus ends it too', () => {
    const apply = vi.fn();
    const { result } = renderHook(() => useFieldEdit<string>(apply, 'blur'));
    act(() => result.current('7'));
    fireEvent.blur(window);
    expect(apply.mock.calls).toEqual([['7', 'begin'], ['7', 'push']]);
  });
});

describe('useFieldEdit — a gesture nothing ends', () => {
  it('a change with no pointer, key or field to let go of settles on its own after a pause, and is filed', () => {
    vi.useFakeTimers();
    const apply = vi.fn();
    const { result } = renderHook(() => useFieldEdit<number>(apply));
    act(() => result.current(8));
    vi.advanceTimersByTime(599);
    expect(apply.mock.calls).toEqual([[8, 'begin']]);
    // a change just in time keeps the gesture open
    act(() => result.current(9));
    vi.advanceTimersByTime(599);
    expect(apply.mock.calls).toEqual([[8, 'begin'], [9, 'live']]);
    vi.advanceTimersByTime(1);
    expect(apply.mock.calls).toEqual([[8, 'begin'], [9, 'live'], [9, 'push']]);
    // …and the next change is not joined to it
    act(() => result.current(10));
    expect(apply.mock.calls.at(-1)).toEqual([10, 'begin']);
  });

  it('the field going away mid-gesture files what it changed — the gesture is not left open for the next edit to join', () => {
    const apply = vi.fn();
    const { result, unmount } = renderHook(() => useFieldEdit<number>(apply));
    act(() => result.current(4));
    expect(apply.mock.calls).toEqual([[4, 'begin']]);
    unmount();
    expect(apply.mock.calls).toEqual([[4, 'begin'], [4, 'push']]);
  });

  it('the applier that files the end of a gesture is the latest one, not the one the gesture began with', () => {
    const first = vi.fn();
    const latest = vi.fn();
    const { result, rerender } = renderHook(({ apply }) => useFieldEdit<number>(apply), { initialProps: { apply: first } });
    act(() => result.current(6));
    rerender({ apply: latest });
    fireEvent.pointerUp(window);
    expect(first.mock.calls).toEqual([[6, 'begin']]);
    expect(latest.mock.calls).toEqual([[6, 'push']]);
  });
});
