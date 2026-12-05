/** The WebGL frame guard: what it counts, when it decides that this device is
 *  too slow for WebGL, and what it reports. Fed frames by hand — no device
 *  here can be profiled for real; the rule is all that can be checked. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  FrameGuard, noteWebGLFrame, getFrameStats, subscribeFrameStats, onFrameGuardTrip, resetFrameGuard,
  INTERACTION_MS, MAX_GAP_MS, MIN_FRAMES, MIN_BURSTS, SLOW_FRAME_MS,
} from './frameGuard';
import { setEnginePref } from './prefs';

/** Frames of a steady device: 60 Hz, and a 30 Hz one that misses every other refresh. */
const HZ_60 = 1000 / 60;
const HZ_30 = 1000 / 30;
/** A lull longer than an interaction lasts: the next frames are a new one. */
const LULL = INTERACTION_MS + 1;

/** `frames` frames at `ms` each, from `at` on the clock: returns the clock when they end. */
function burst(guard: FrameGuard, frames: number, ms: number, at = 1000, visible = true, interacting = true): number {
  let t = at;
  for (let i = 0; i < frames; i++) {
    t += ms;
    guard.observe(ms, t, visible, interacting);
  }
  return t;
}
/** `count` interactions of `frames` frames each, a lull between them. */
function drags(guard: FrameGuard, count: number, frames: number, ms: number): void {
  let t = 1000;
  for (let b = 0; b < count; b++) t = burst(guard, frames, ms, t + LULL);
}
/** `count` interactions of the given frame times, a lull between them. */
function dragsOf(guard: FrameGuard, count: number, pattern: number[]): void {
  let t = 1000;
  for (let b = 0; b < count; b++) {
    t += LULL;
    for (const ms of pattern) {
      t += ms;
      guard.observe(ms, t, true, true);
    }
  }
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  resetFrameGuard();
  vi.restoreAllMocks();
});

describe('frame guard — the decision', () => {
  it('a smooth device is never switched, however long it is used', () => {
    const guard = new FrameGuard();
    drags(guard, 12, 120, HZ_60);
    expect(guard.stats().tripped).toBe(false);
    expect(guard.stats().frames).toBe(12 * 120);
  });

  it('30 frames a second is not jank: a device that misses every other refresh stays', () => {
    const guard = new FrameGuard();
    drags(guard, 8, 100, HZ_30);
    expect(guard.stats().tripped).toBe(false);
  });

  it('a janky one is switched: every frame slower than 40 ms', () => {
    const guard = new FrameGuard();
    drags(guard, 3, 20, 50);
    expect(guard.stats().tripped).toBe(true);
  });

  it('it waits for enough frames across enough separate interactions', () => {
    // plenty of frames, but all in two drags…
    const twoDrags = new FrameGuard();
    drags(twoDrags, MIN_BURSTS - 1, 80, 50);
    expect(twoDrags.stats().tripped).toBe(false);
    // …or four taps with too few frames in them…
    const fourTaps = new FrameGuard();
    drags(fourTaps, 4, 12, 50);
    expect(fourTaps.stats().tripped).toBe(false);
    expect(fourTaps.stats().frames).toBe(48);
    // …are no verdict. Nor is one frame short of the count…
    const oneShort = new FrameGuard();
    drags(oneShort, MIN_BURSTS, MIN_FRAMES / MIN_BURSTS - 1, 50);
    expect(oneShort.stats().tripped).toBe(false);
    expect(oneShort.stats().frames).toBe(MIN_FRAMES - MIN_BURSTS);
    // …but the frame that makes MIN_FRAMES across MIN_BURSTS interactions is
    const justSo = new FrameGuard();
    drags(justSo, MIN_BURSTS, MIN_FRAMES / MIN_BURSTS, 50);
    expect(justSo.stats().tripped).toBe(true);
    expect(justSo.stats().frames).toBe(MIN_FRAMES);
  });

  it('trips once slow frames — over 40 ms — are at least 30 % of them', () => {
    // three slow frames in ten, at a mean of 26 ms: 30 %, over the line…
    const onTheLine = new FrameGuard();
    dragsOf(onTheLine, 3, [70, 16, 16, 70, 16, 16, 70, 16, 16, 16, 70, 16, 16, 70, 16, 16, 70, 16, 16, 16]);
    expect(onTheLine.stats().tripped).toBe(true);
    expect(SLOW_FRAME_MS).toBe(40);
    // …two in ten, at a mean of 21 ms: not
    const underTheLine = new FrameGuard();
    dragsOf(underTheLine, 3, [70, 16, 16, 16, 16, 70, 16, 16, 16, 16, 70, 16, 16, 16, 16, 70, 16, 16, 16, 16]);
    expect(underTheLine.stats().tripped).toBe(false);
    expect(underTheLine.stats().frames).toBe(60);
  });

  it('or when the mean interval is over 40 ms, though fewer than 30 % of the frames are slow', () => {
    // one 160 ms frame in five — 20 % slow — at a mean of 63 ms
    const guard = new FrameGuard();
    dragsOf(guard, 3, [160, 39, 39, 39, 39, 160, 39, 39, 39, 39, 160, 39, 39, 39, 39, 160, 39, 39, 39, 39]);
    expect(guard.stats().tripped).toBe(true);
  });
});

describe('frame guard — what counts as a frame', () => {
  it('a long gap is not a frame: a tab switch, or a task the map is not to blame for, is left out', () => {
    const guard = new FrameGuard();
    let t = 1000;
    // three drags with a two-second stall in the middle of each
    for (let b = 0; b < 3; b++) {
      t = burst(guard, 20, HZ_60, t + LULL);
      t += 2000;
      guard.observe(2000, t, true, true);
      t = burst(guard, 20, HZ_60, t);
    }
    expect(guard.stats().tripped).toBe(false);
    expect(guard.stats().frames).toBe(120); // the stalls are not among them
    expect(guard.stats().avgMs).toBeCloseTo(HZ_60, 5);
  });

  it('the line is 250 ms: up to it an interval is a slow frame, past it a gap', () => {
    const upTo = new FrameGuard();
    burst(upTo, 1, MAX_GAP_MS);
    expect(upTo.stats().frames).toBe(1);
    const past = new FrameGuard();
    burst(past, 1, MAX_GAP_MS + 0.001);
    expect(past.stats().frames).toBe(0);
    expect(past.stats().avgMs).toBeNull();
  });

  it('an interval with no length is nothing: a clock that stood still counts no frame', () => {
    const guard = new FrameGuard();
    burst(guard, 5, 0);
    burst(guard, 1, NaN);
    burst(guard, 1, -5);
    expect(guard.stats().frames).toBe(0);
  });

  it('frames while the tab is hidden are ignored, and end the interaction', () => {
    const guard = new FrameGuard();
    burst(guard, 30, 50, 1000, false);
    expect(guard.stats().frames).toBe(0);
    // back in view, 60 janky frames — but in two interactions, the hidden one between them lost
    burst(guard, 30, 50, 4000);
    burst(guard, 30, 50, 4000 + 30 * 50 + LULL);
    expect(guard.stats().bursts).toBe(2);
    expect(guard.stats().tripped).toBe(false);
  });

  it('frames nobody is interacting for are ignored, and a lull ends the interaction', () => {
    const guard = new FrameGuard();
    let t = burst(guard, 40, 50);
    t = burst(guard, 40, 50, t, true, false); // the camera glides on after the hand has left
    burst(guard, 40, 50, t + LULL);
    expect(guard.stats().frames).toBe(80);
    expect(guard.stats().bursts).toBe(2);
    expect(guard.stats().tripped).toBe(false);
  });

  it('one long drag is one interaction, however long it lasts', () => {
    const guard = new FrameGuard();
    burst(guard, 400, HZ_60);
    expect(guard.stats().bursts).toBe(1);
  });
});

describe('frame guard — what it reports, and when it stops', () => {
  it('the average is over the latest frames — and there is none before a frame is counted', () => {
    const guard = new FrameGuard();
    expect(guard.stats().avgMs).toBeNull();
    burst(guard, 1, 16);
    expect(guard.stats().avgMs).toBe(16);
    // then a long spell at 30 ms and a long one at 10: the figure is the recent spell's
    const t = burst(guard, 200, 30, 3000);
    burst(guard, 200, 10, t);
    expect(guard.stats().avgMs).toBeCloseTo(10, 5);
  });

  it('once it has tripped it stops observing, says so exactly once, and keeps the figure that decided it', () => {
    const guard = new FrameGuard();
    const onTrip = vi.fn();
    const stop = guard.onTrip(onTrip);
    drags(guard, 3, 20, 50);
    expect(onTrip).toHaveBeenCalledTimes(1);
    burst(guard, 50, 16, 10_000);
    expect(guard.stats().frames).toBe(MIN_FRAMES);
    expect(onTrip).toHaveBeenCalledTimes(1);
    expect(guard.stats().tripped).toBe(true);
    expect(guard.stats().avgMs).toBe(50);
    stop();
  });

  it('a listener is told as the numbers move — not on every frame — and not at all once it is taken off', () => {
    const guard = new FrameGuard();
    const heard = vi.fn();
    const stop = guard.subscribe(heard);
    burst(guard, 60, HZ_60); // a second of dragging
    expect(heard.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(heard.mock.calls.length).toBeLessThan(10);
    heard.mockClear();
    stop();
    drags(guard, 3, 20, 50);
    expect(heard).not.toHaveBeenCalled();
  });
});

describe('the app’s one frame guard', () => {
  /** Three drags of 25 frames at 50 ms, fed the way the map feeds them. */
  const jankyDrags = () => {
    let t = 1000;
    for (let b = 0; b < 3; b++) {
      t += LULL;
      for (let i = 0; i < 25; i++) {
        t += 50;
        noteWebGLFrame(50, t, true, true);
      }
    }
  };

  it('noteWebGLFrame counts only while this device has left the choice to the guard', () => {
    setEnginePref('webgl'); // a person picked an engine: the guard keeps out of it from then on
    jankyDrags();
    expect(getFrameStats().frames).toBe(0);

    resetFrameGuard();
    localStorage.clear(); // a first visit again: the guard is on
    jankyDrags();
    expect(getFrameStats().tripped).toBe(true);

    resetFrameGuard();
    expect(getFrameStats()).toEqual({ avgMs: null, frames: 0, bursts: 0, tripped: false });
  });

  it('tells the app when it trips — once', () => {
    const tripped = vi.fn();
    const stop = onFrameGuardTrip(tripped);
    jankyDrags();
    expect(tripped).toHaveBeenCalledTimes(1);
    // nothing more is observed once it has tripped, so nothing more is said
    let t = 1000;
    for (let i = 0; i < 50; i++) {
      t += 50;
      noteWebGLFrame(50, t, true, true);
    }
    expect(tripped).toHaveBeenCalledTimes(1);
    stop();
  });

  it('Settings reads the figure without a prop drilled through the map, and hears it change', () => {
    const heard = vi.fn();
    const stop = subscribeFrameStats(heard);
    let t = 1000;
    for (let i = 0; i < 10; i++) {
      t += 12;
      noteWebGLFrame(12, t, true, true);
    }
    expect(getFrameStats().avgMs).toBe(12);
    expect(heard).toHaveBeenCalled();
    stop();
  });
});
