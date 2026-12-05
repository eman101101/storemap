/** Running a generator a slice at a time in idle time: the slice driver and
 *  the scheduler. jsdom has no requestIdleCallback, so the idle path is
 *  driven here through a stand-in, and the timer fallback is the real thing. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { sliceGenerator, runWhenIdle, IDLE_SLICE_MS, IDLE_TIMEOUT_MS } from './idleWork';

/** Counts up to `n`, one number per step; `tick` runs at every step. */
function* counter(n: number, tick?: () => void): Generator<number, string> {
  for (let i = 1; i <= n; i++) {
    tick?.();
    yield i;
  }
  return `done ${n}`;
}

type IdleGlobals = { requestIdleCallback?: unknown; cancelIdleCallback?: unknown };

/** A stand-in for the browser's idle callbacks: every request is queued, with
 *  its options, until the test fires it; a cancelled one is dropped. */
function idleBrowser() {
  let last = 0;
  const queued = new Map<number, { cb: IdleRequestCallback; opts: IdleRequestOptions | undefined }>();
  const request = vi.fn((cb: IdleRequestCallback, opts?: IdleRequestOptions) => {
    queued.set(++last, { cb, opts });
    return last;
  });
  const cancel = vi.fn((handle: number) => {
    queued.delete(handle);
  });
  Object.assign(globalThis as unknown as IdleGlobals, { requestIdleCallback: request, cancelIdleCallback: cancel });
  /** Fire the oldest queued callback, as a browser with `ms` of idle time left would. */
  const fire = (ms: number) => {
    const [handle, entry] = [...queued][0]!;
    queued.delete(handle);
    entry.cb({ timeRemaining: () => ms, didTimeout: ms === 0 });
  };
  return { request, cancel, fire, queued };
}

/** A clock the test moves by hand: `step` advances it `ms` — one step's worth. */
function steppedClock(ms: number) {
  let clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  return vi.fn(() => {
    clock += ms;
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  const g = globalThis as unknown as IdleGlobals;
  delete g.requestIdleCallback;
  delete g.cancelIdleCallback;
});

describe('sliceGenerator', () => {
  it('always takes at least one step, even with no budget at all', () => {
    const gen = counter(10);
    expect(sliceGenerator(gen, 0)).toEqual({ done: false, value: undefined });
    expect(gen.next().value).toBe(2); // exactly one step was taken: the next yields the second number
  });

  it('hands back the generator’s result once it has run out', () => {
    const gen = counter(3);
    // three numbers, one step each — and a fourth step to run past the last
    expect(sliceGenerator(gen, 0)).toEqual({ done: false, value: undefined });
    expect(sliceGenerator(gen, 0)).toEqual({ done: false, value: undefined });
    expect(sliceGenerator(gen, 0)).toEqual({ done: false, value: undefined });
    expect(sliceGenerator(gen, 0)).toEqual({ done: true, value: 'done 3' });
  });

  it('an endless budget drains the whole generator in one slice', () => {
    let steps = 0;
    expect(sliceGenerator(counter(500, () => steps++), Infinity)).toEqual({ done: true, value: 'done 500' });
    expect(steps).toBe(500);
  });

  it('keeps stepping while the budget lasts, and stops once a step has overrun it', () => {
    const step = steppedClock(2);
    const gen = counter(100, step);
    // 8 ms of budget: four 2 ms steps fit — the fourth lands exactly on it
    expect(sliceGenerator(gen, 8)).toEqual({ done: false, value: undefined });
    expect(step).toHaveBeenCalledTimes(4);
    // 3 ms: two steps, the second already overruns
    expect(sliceGenerator(gen, 3)).toEqual({ done: false, value: undefined });
    expect(step).toHaveBeenCalledTimes(6);
  });

  it('repeated slices on no budget at all still finish with the same result', () => {
    const gen = counter(37);
    for (let i = 0; i < 37; i++) expect(sliceGenerator(gen, 0).done).toBe(false);
    expect(sliceGenerator(gen, 0)).toEqual({ done: true, value: 'done 37' });
  });
});

describe('runWhenIdle', () => {
  it('where the browser has idle callbacks it uses them, with a timeout, so the work always progresses', () => {
    const step = steppedClock(2);
    const browser = idleBrowser();
    const onDone = vi.fn();
    runWhenIdle(counter(20, step), onDone);
    expect(browser.request).toHaveBeenCalledTimes(1);
    expect(browser.request.mock.calls[0]![1]?.timeout).toBe(IDLE_TIMEOUT_MS);
    // a browser that never finds idle time fires each callback at its timeout
    // with nothing left: every one still moves the work one step on
    for (let i = 0; i < 20; i++) browser.fire(0);
    expect(onDone).not.toHaveBeenCalled(); // twenty steps taken, the generator not yet run out
    expect(browser.request).toHaveBeenCalledTimes(21);
    browser.fire(0);
    expect(onDone).toHaveBeenCalledWith('done 20');
    expect(browser.request).toHaveBeenCalledTimes(21); // finished: nothing is rescheduled
    expect(browser.queued).toHaveLength(0);
  });

  it('takes no more of an idle period than the browser says is left, and never more than one slice', () => {
    const stepsTaken = (msLeft: number) => {
      const step = steppedClock(2);
      const browser = idleBrowser();
      runWhenIdle(counter(1000, step), vi.fn());
      browser.fire(msLeft);
      return step.mock.calls.length;
    };
    expect(stepsTaken(3)).toBe(2); // 3 ms left: the second step overruns it
    expect(stepsTaken(5)).toBe(3);
    expect(stepsTaken(IDLE_SLICE_MS)).toBe(IDLE_SLICE_MS / 2);
    expect(stepsTaken(60_000)).toBe(IDLE_SLICE_MS / 2); // all the time in the world: still one slice
  });

  it('reschedules itself until the generator is done, then delivers its result', () => {
    const step = steppedClock(2);
    const browser = idleBrowser();
    const onDone = vi.fn();
    // 5 ms of idle time a callback, 2 ms a step: three steps each
    runWhenIdle(counter(7, step), onDone);
    browser.fire(5);
    expect(step).toHaveBeenCalledTimes(3);
    expect(onDone).not.toHaveBeenCalled();
    expect(browser.request).toHaveBeenCalledTimes(2);
    browser.fire(5);
    expect(step).toHaveBeenCalledTimes(6);
    expect(onDone).not.toHaveBeenCalled();
    expect(browser.request).toHaveBeenCalledTimes(3);
    browser.fire(5); // the seventh number, then — budget still left — the call that runs past it
    expect(step).toHaveBeenCalledTimes(7);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledWith('done 7');
    expect(browser.request).toHaveBeenCalledTimes(3); // finished: nothing is rescheduled
  });

  it('falling back to a timer where idle callbacks are missing, it still finishes with the same result', async () => {
    expect((globalThis as unknown as IdleGlobals).requestIdleCallback).toBeUndefined();
    const setTimer = vi.spyOn(window, 'setTimeout');
    const result = await new Promise<string>((resolve) => runWhenIdle(counter(50_000), resolve));
    expect(result).toBe('done 50000');
    expect(setTimer).toHaveBeenCalledWith(expect.any(Function), 0);
  });

  it('cancelling stops the work: the pending callback is withdrawn and nothing is delivered', () => {
    const browser = idleBrowser();
    const onDone = vi.fn();
    const cancel = runWhenIdle(counter(10), onDone);
    cancel();
    expect(browser.cancel).toHaveBeenCalledWith(browser.request.mock.results[0]!.value);
    expect(browser.queued).toHaveLength(0); // nothing is left for the browser to fire
    expect(onDone).not.toHaveBeenCalled();
    expect(browser.request).toHaveBeenCalledTimes(1);
  });

  it('cancelling twice, or after the work is done, is harmless', () => {
    const step = steppedClock(2);
    const browser = idleBrowser();
    const onDone = vi.fn();
    const cancel = runWhenIdle(counter(1, step), onDone);
    cancel();
    cancel();
    expect(onDone).not.toHaveBeenCalled();
    const late = runWhenIdle(counter(1, step), onDone);
    browser.fire(0); // the one number
    expect(onDone).not.toHaveBeenCalled();
    browser.fire(0); // the step past it returns the result
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledWith('done 1');
    expect(() => late()).not.toThrow(); // withdrawing a slice that already ran
  });
});
