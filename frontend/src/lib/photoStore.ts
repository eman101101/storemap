/**
 * The product photos a 3D map paints on its shelf facings, by url.
 *
 * A photo is asked for once and kept for the map's life — the renderer holds
 * this very map (`images`) and reads whatever has arrived when it draws. A
 * load outlives the facings it was started for: when the stocking changes (a
 * search, a hover) while photos are still in flight, they arrive all the
 * same. They used to be dropped for good, and never asked for again.
 *
 * Arrivals are announced through `notify` — the map redraws on it — at most
 * once every `intervalMs`, and once more after the last of a burst. A floor
 * with a thousand photos streaming in redraws a few dozen times, not a
 * thousand.
 */

/**
 * What the store needs of an image element: a handler it can set, and a
 * source. The handlers take `never` so that the browser's own typing (an
 * event) and a test's bare `() => void` both fit it.
 */
export interface Loadable {
  onload: ((event: never) => unknown) | null;
  onerror: ((event: never) => unknown) | null;
  src: string;
}

/** Time as the store spends it; the real one is the page's. */
export interface Clock {
  now(): number;
  set(callback: () => void, ms: number): number;
  clear(timer: number): void;
}

export class PhotoStore<T extends Loadable = HTMLImageElement> {
  /** Every photo that has arrived, by url — what the renderer draws from. */
  readonly images = new Map<string, T>();
  private pending = new Set<string>();
  private listening = false;
  private lastNotice = Number.NEGATIVE_INFINITY;
  private timer = 0;
  private notify: () => void;
  private intervalMs: number;
  private makeImage: () => T;
  private clock: Clock;

  constructor(
    notify: () => void,
    intervalMs: number,
    makeImage: () => T = () => new Image() as unknown as T,
    clock: Clock = { now: () => performance.now(), set: (fn, ms) => window.setTimeout(fn, ms), clear: (id) => window.clearTimeout(id) }
  ) {
    this.notify = notify;
    this.intervalMs = intervalMs;
    this.makeImage = makeImage;
    this.clock = clock;
  }

  /** The map is drawing: arrivals are announced. */
  open(): void {
    this.listening = true;
  }

  /** The map has stopped drawing — nothing more is announced. A late arrival is still kept: the map may draw again. */
  close(): void {
    this.listening = false;
    this.cancel();
  }

  /** Ask for every photo that is neither here nor on its way. */
  request(urls: Iterable<string>): void {
    for (const url of urls) {
      if (!url || this.images.has(url) || this.pending.has(url)) continue;
      this.pending.add(url);
      const img = this.makeImage();
      img.onload = () => this.arrived(url, img);
      img.onerror = () => {
        this.pending.delete(url); // asked for again, should the map want it once more
      };
      img.src = url;
    }
  }

  private arrived(url: string, img: T): void {
    this.pending.delete(url);
    this.images.set(url, img);
    if (!this.listening) return;
    const wait = this.lastNotice + this.intervalMs - this.clock.now();
    if (wait <= 0) {
      this.cancel(); // a trailing notice is superseded by this one
      this.announce();
    } else if (!this.timer) {
      // too soon after the last one: one more notice when the moment has passed
      this.timer = this.clock.set(() => {
        this.timer = 0;
        this.announce();
      }, wait);
    }
  }

  private announce(): void {
    this.lastNotice = this.clock.now();
    this.notify();
  }

  private cancel(): void {
    if (!this.timer) return;
    this.clock.clear(this.timer);
    this.timer = 0;
  }
}
