/**
 * The WebGL frame guard. WebGL is the default engine, but whether a device
 * can really carry it is learned only from that device's own frames — and
 * nobody chooses a slow 3D map on purpose. So the map feeds this its WebGL
 * frame times while a shopper is dragging or scrolling; a device that keeps
 * drawing them too slowly is switched to the classic engine, once, and told
 * why (prefs.autoDowngradeEngine). The same numbers are what Settings shows,
 * so the owner can read real ones off a real phone.
 *
 * The rule leans towards staying on WebGL: a capable device must never be
 * switched by mistake, and a janky one will show itself again on the next
 * drag. Nothing in a hidden tab, nothing outside an interaction, and no
 * interval long enough to be something else counts against it.
 */
import { engineGuardEnabled } from './prefs';

/** A frame slower than this is a slow one: under 25 a second. */
export const SLOW_FRAME_MS = 40;
/** A longer interval is not a frame — a tab switched, a task the map is not to blame for. */
export const MAX_GAP_MS = 250;
/** How long after an interaction the map's frames still count as its experience of it. */
export const INTERACTION_MS = 1500;
/** No verdict before this many frames… */
export const MIN_FRAMES = 60;
/** …across this many separate interactions… */
export const MIN_BURSTS = 3;
/** …and then a slow one once at least this share of them were slow (or their mean is over SLOW_FRAME_MS). */
export const SLOW_SHARE = 0.3;
/** The figure shown is the mean over this many of the latest frames: about two seconds of dragging at 60 a second. */
const WINDOW_FRAMES = 120;
/** Listeners are told at most this often while the frames flow. */
const NOTIFY_MS = 250;

export interface FrameStats {
  /** Mean interval between the latest counted frames (ms) — null before any.
   *  Once the guard has tripped, the mean that tripped it. */
  avgMs: number | null;
  /** Frames counted: visible, and while someone was interacting. */
  frames: number;
  /** Separate interactions they were counted in. */
  bursts: number;
  /** The verdict: WebGL is too slow on this device. */
  tripped: boolean;
}

export class FrameGuard {
  private frames = 0;
  private bursts = 0;
  private slow = 0;
  private total = 0;
  private recent: number[] = [];
  private inBurst = false;
  private lastAt = 0;
  private tripped = false;
  private meanAtTrip: number | null = null;
  private lastNotify = Number.NEGATIVE_INFINITY;
  private readonly statListeners = new Set<() => void>();
  private readonly tripListeners = new Set<() => void>();

  /** One WebGL frame: `dtMs` since the previous one, at `atMs` on the page's clock. */
  observe(dtMs: number, atMs: number, visible: boolean, interacting: boolean): void {
    if (this.tripped) return;
    if (!visible || !interacting) {
      // whatever interaction was being measured is over
      this.inBurst = false;
      return;
    }
    if (!(dtMs > 0) || dtMs > MAX_GAP_MS) return; // not a frame interval: a gap, or a clock that stood still
    if (!this.inBurst || atMs - this.lastAt > INTERACTION_MS) {
      this.bursts++;
      this.inBurst = true;
    }
    this.lastAt = atMs;
    this.frames++;
    this.total += dtMs;
    if (dtMs > SLOW_FRAME_MS) this.slow++;
    this.recent.push(dtMs);
    if (this.recent.length > WINDOW_FRAMES) this.recent.shift();
    if (this.frames >= MIN_FRAMES && this.bursts >= MIN_BURSTS) {
      const mean = this.total / this.frames;
      if (this.slow / this.frames >= SLOW_SHARE || mean > SLOW_FRAME_MS) this.trip(mean);
    }
    if (atMs - this.lastNotify >= NOTIFY_MS) this.notify(atMs);
  }

  stats(): FrameStats {
    const avgMs = this.tripped
      ? this.meanAtTrip
      : this.recent.length
        ? this.recent.reduce((a, b) => a + b, 0) / this.recent.length
        : null;
    return { avgMs, frames: this.frames, bursts: this.bursts, tripped: this.tripped };
  }

  /** Told as the figure moves (at most every NOTIFY_MS) and once more if the guard trips. */
  subscribe(listener: () => void): () => void {
    this.statListeners.add(listener);
    return () => {
      this.statListeners.delete(listener);
    };
  }

  /** Told once, if and when the guard trips. */
  onTrip(listener: () => void): () => void {
    this.tripListeners.add(listener);
    return () => {
      this.tripListeners.delete(listener);
    };
  }

  /** Back to a device nothing is known about. In the app a guard that has tripped stays tripped. */
  reset(): void {
    this.frames = 0;
    this.bursts = 0;
    this.slow = 0;
    this.total = 0;
    this.recent = [];
    this.inBurst = false;
    this.tripped = false;
    this.meanAtTrip = null;
    this.lastNotify = Number.NEGATIVE_INFINITY;
  }

  private trip(mean: number): void {
    this.tripped = true;
    this.meanAtTrip = mean;
    this.statListeners.forEach((listener) => listener());
    this.tripListeners.forEach((listener) => listener());
  }

  private notify(atMs: number): void {
    this.lastNotify = atMs;
    this.statListeners.forEach((listener) => listener());
  }
}

/** The app's one guard. Nothing is fed to it directly: see noteWebGLFrame. */
const frameGuard = new FrameGuard();

/** What is known about this device's WebGL, for Settings to show. */
export function getFrameStats(): FrameStats {
  return frameGuard.stats();
}

/** Settings' way in: told as the figure moves, without a prop drilled through the map. */
export function subscribeFrameStats(listener: () => void): () => void {
  return frameGuard.subscribe(listener);
}

/** The map's way out: called once, if the guard finds WebGL too slow here. */
export function onFrameGuardTrip(handler: () => void): () => void {
  return frameGuard.onTrip(handler);
}

/** A device nothing is known about (the tests). In the app a guard that has tripped stays tripped. */
export function resetFrameGuard(): void {
  frameGuard.reset();
}

/**
 * The map's WebGL frames come in here. Nothing is counted once this device
 * has chosen an engine for itself (prefs.engineGuardEnabled): a person's
 * choice is never second-guessed.
 */
export function noteWebGLFrame(dtMs: number, atMs: number, visible: boolean, interacting: boolean): void {
  if (engineGuardEnabled()) frameGuard.observe(dtMs, atMs, visible, interacting);
}
