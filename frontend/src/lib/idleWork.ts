/**
 * Running a generator a little at a time in the browser's idle time — for
 * work too big for one task but not worth a worker (the classic engine's
 * depth ordering of a big floor: see bsp.ts).
 */

/** What one slice of a generator came to: its result, once the generator has
 *  run out — or nothing, with the generator left paused where it stopped. */
export type Slice<T> = { done: true; value: T } | { done: false; value: undefined };

/**
 * Advance a generator until `budgetMs` has passed or it runs out. The clock
 * is read after every step, so a slice is never empty: on no budget at all
 * (or a clock that stands still) it still takes one step, and repeated calls
 * always finish.
 */
export function sliceGenerator<T>(gen: Generator<unknown, T>, budgetMs: number): Slice<T> {
  const start = performance.now();
  for (;;) {
    const r = gen.next();
    if (r.done) return { done: true, value: r.value };
    if (performance.now() - start >= budgetMs) return { done: false, value: undefined };
  }
}

/** How much one slice may take. An idle period between frames has more room
 *  than this on any display from 60 Hz up; a slice that overruns its budget
 *  does so by one step only. */
export const IDLE_SLICE_MS = 8;

/** How long a slice may wait for idle time before it runs regardless. A page
 *  that is being dragged never idles: without this the work would wait until
 *  the drag ended — with it, it creeps forward at a slice per timeout. */
export const IDLE_TIMEOUT_MS = 200;

/**
 * Run a generator to its end in idle time, then hand its result to `onDone`.
 * Returns the function that withdraws the pending slice: call it when the
 * work is no longer wanted (the component that asked has gone, or its input
 * has changed) or the result still arrives.
 *
 * `requestIdleCallback` with a `timeout` wherever the browser has one — idle
 * time comes and goes, and the timeout is what gets a busy page through. A
 * slice takes at most the time the browser says the period has left, never
 * more than IDLE_SLICE_MS. Where idle callbacks are missing (Safari) a
 * zero-delay timer stands in: the next task after whatever input is waiting.
 */
export function runWhenIdle<T>(gen: Generator<unknown, T>, onDone: (value: T) => void): () => void {
  const hasIdle = typeof requestIdleCallback === 'function';
  let handle = 0;
  const step = (deadline?: IdleDeadline) => {
    // kept waiting to its timeout, a slice has no idle time left to respect:
    // it still moves the work on (sliceGenerator never returns an empty slice)
    const budget = deadline ? Math.min(IDLE_SLICE_MS, Math.max(1, deadline.timeRemaining())) : IDLE_SLICE_MS;
    const slice = sliceGenerator(gen, budget);
    if (slice.done) {
      onDone(slice.value);
      return;
    }
    schedule();
  };
  const schedule = () => {
    handle = hasIdle ? requestIdleCallback(step, { timeout: IDLE_TIMEOUT_MS }) : window.setTimeout(step, 0);
  };
  schedule();
  return () => {
    if (hasIdle) cancelIdleCallback(handle);
    else window.clearTimeout(handle);
  };
}
