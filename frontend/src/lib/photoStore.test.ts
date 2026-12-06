/** The photos a 3D map paints on its shelves (PhotoStore): asked for once,
 *  kept through redraws, and announced a few at a time. A fake image factory
 *  and a hand-turned clock stand in for the browser's. */
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { PhotoStore, type Clock, type Loadable } from './photoStore';

class FakeImage implements Loadable {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  src = '';
}
/** A clock that moves only when told, and runs what is due when it does. */
function fakeClock() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: Clock & { advance(ms: number): void } = {
    now: () => now,
    set: (fn, ms) => {
      const id = next++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clear: (id) => {
      timers.delete(id);
    },
    advance(ms) {
      now += ms;
      for (const [id, { at, fn }] of [...timers]) {
        if (at <= now) {
          timers.delete(id);
          fn();
        }
      }
    },
  };
  return clock;
}

const INTERVAL = 250;
const urls = (from: number, n: number) => Array.from({ length: n }, (_, i) => `/media/item-${from + i}.jpg`);

let made: FakeImage[];
let notify: ReturnType<typeof vi.fn<() => void>>;
let clock: ReturnType<typeof fakeClock>;
let store: PhotoStore<FakeImage>;

beforeEach(() => {
  made = [];
  notify = vi.fn<() => void>();
  clock = fakeClock();
  store = new PhotoStore<FakeImage>(notify, INTERVAL, () => {
    const img = new FakeImage();
    made.push(img);
    return img;
  }, clock);
  store.open();
});

/** Every photo asked for so far has now arrived. */
const allArrive = () => {
  for (const img of made) img.onload?.();
};

describe('PhotoStore', () => {
  it('asks for each photo once, however often it is asked', () => {
    store.request(urls(0, 3));
    store.request(urls(0, 3));
    expect(made.map((img) => img.src)).toEqual(urls(0, 3));
  });

  it('a photo still on its way when the map redraws arrives all the same — and is not asked for again', () => {
    store.request(urls(0, 2));
    // the map redraws with one photo more: nothing already here or on its way is asked for twice
    store.request(urls(0, 3));
    expect(made).toHaveLength(3);
    made[0]!.onload!();
    store.request(urls(0, 3));
    expect(made).toHaveLength(3);
    expect([...store.images.keys()]).toEqual(['/media/item-0.jpg']);
  });

  it('a thousand photos arriving together are two redraws: one at once, one for the rest of the burst', () => {
    store.request(urls(0, 1000));
    allArrive();
    expect(store.images.size).toBe(1000);
    expect(notify).toHaveBeenCalledTimes(1);
    clock.advance(INTERVAL - 1);
    expect(notify).toHaveBeenCalledTimes(1);
    clock.advance(1);
    expect(notify).toHaveBeenCalledTimes(2);
    clock.advance(10_000);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it('an arrival close behind the last notice waits for the interval — one wait covers the whole burst', () => {
    store.request(urls(0, 2));
    made[0]!.onload!(); // at 0 ms: said at once
    clock.advance(100);
    made[1]!.onload!(); // at 100 ms: too soon after the last notice
    clock.advance(100);
    expect(notify).toHaveBeenCalledTimes(1);
    clock.advance(50); // the interval has passed since the notice
    expect(notify).toHaveBeenCalledTimes(2);
    clock.advance(1000);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it('a photo that fails to load is asked for again when the map wants it', () => {
    store.request(['/media/gone.jpg']);
    made[0]!.onerror!();
    expect(store.images.size).toBe(0);
    store.request(['/media/gone.jpg']);
    expect(made).toHaveLength(2);
  });

  it('once the map has stopped drawing nothing more is announced — but a late arrival is kept', () => {
    store.request(urls(0, 2));
    made[0]!.onload!();
    store.close();
    made[1]!.onload!();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(store.images.size).toBe(2);
    clock.advance(10_000);
    expect(notify).toHaveBeenCalledTimes(1);
    // …and drawing again, it is what the map paints from
    store.open();
    store.request(urls(2, 1));
    made[2]!.onload!();
    expect(notify).toHaveBeenCalledTimes(2);
  });
});
