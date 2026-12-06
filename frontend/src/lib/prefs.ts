/**
 * Per-device preferences kept in localStorage — no account, no server
 * round-trip. (Appearance lives in theme.tsx; this is the rest.)
 */

const VIEW_KEY = 'storemap.view';

export type MapView = '2d' | '3d';

/** The view a store opens in: 3D unless this device switched it to 2D. */
export function getViewPref(): MapView {
  try {
    return localStorage.getItem(VIEW_KEY) === '2d' ? '2d' : '3d';
  } catch {
    return '3d'; // private mode
  }
}

export function setViewPref(view: MapView): void {
  try {
    localStorage.setItem(VIEW_KEY, view);
  } catch {
    /* private mode */
  }
}

const ENGINE_KEY = 'storemap.engine';
/** Why this device is on the engine it is — see EngineGuard. */
const ENGINE_GUARD_KEY = 'storemap.engine.guard';

/**
 * How the 3D map is drawn. 'webgl' is three.js on the GPU (threeScene.ts);
 * 'classic' is the Canvas2D painter the map has always used (render3d.ts).
 */
export type EnginePref = 'webgl' | 'classic';

/** Announced on window when the engine changes elsewhere (the Settings
 *  dialog, the map's own toggle) — a 3D map that is open switches at once. */
export const ENGINE_EVENT = 'storemap-engine';

/** WebGL unless this device chose the classic engine. A device without
 *  WebGL2 falls back on its own (see Map3D). */
export function getEnginePref(): EnginePref {
  try {
    return localStorage.getItem(ENGINE_KEY) === 'classic' ? 'classic' : 'webgl';
  } catch {
    return 'webgl'; // private mode
  }
}

/** Choosing an engine is a person's say, and it retires the frame guard: see setEnginePref. */
export function setEnginePref(engine: EnginePref): void {
  try {
    localStorage.setItem(ENGINE_KEY, engine);
    localStorage.setItem(ENGINE_GUARD_KEY, 'off');
  } catch {
    /* private mode */
  }
  window.dispatchEvent(new Event(ENGINE_EVENT));
}

/**
 * Whether the frame guard (frameGuard.ts) may switch this device from WebGL
 * to the classic engine when WebGL draws too slowly here.
 *
 *   'on'    a first visit — nothing stored, or anything but the two below
 *   'auto'  the guard switched this device
 *   'off'   a person chose an engine on it; the guard never overrides a person
 *
 * A test suite that must never be switched opts out by writing 'off' there
 * before the page loads.
 */
export type EngineGuard = 'on' | 'off' | 'auto';

export function getEngineGuard(): EngineGuard {
  try {
    const stored = localStorage.getItem(ENGINE_GUARD_KEY);
    return stored === 'off' || stored === 'auto' ? stored : 'on';
  } catch {
    return 'on'; // private mode
  }
}

export function engineGuardEnabled(): boolean {
  return getEngineGuard() === 'on';
}

/**
 * The frame guard found WebGL too slow on this device: switch to the classic
 * engine, and mark it the guard's doing so no one is left wondering why.
 * Announced like a choice is, so every open map switches at once — with
 * `detail.auto` on the event, so a map can tell its shopper the reason.
 */
export function autoDowngradeEngine(): void {
  try {
    localStorage.setItem(ENGINE_KEY, 'classic');
    localStorage.setItem(ENGINE_GUARD_KEY, 'auto');
  } catch {
    /* private mode: this page still hears the event below */
  }
  window.dispatchEvent(new CustomEvent(ENGINE_EVENT, { detail: { auto: true } }));
}

/** Whether an ENGINE_EVENT is the guard switching the engine, not a person choosing one. */
export function isAutoEngineEvent(e: Event): boolean {
  return e instanceof CustomEvent && (e.detail as { auto?: boolean } | null)?.auto === true;
}

const STOCKING_KEY = 'storemap.stocking';

/**
 * What a 3D map stocks on a big store — one with more pinned items on a floor
 * than the map cuts its stocking back at (stocking.ts, HEAVY_PINS).
 *   'near'  only the searched item's neighbourhood: how every map has behaved
 *   'all'   every shelf: the experimental switch on the 3D map
 * A small store stocks every shelf either way, so it is not shown the switch.
 */
export type StockingPref = 'near' | 'all';

/** Announced on window when it changes — a 3D map that is open redraws at once. */
export const STOCKING_EVENT = 'storemap-stocking';

export function getStockingPref(): StockingPref {
  try {
    return localStorage.getItem(STOCKING_KEY) === 'all' ? 'all' : 'near';
  } catch {
    return 'near'; // private mode
  }
}

export function setStockingPref(pref: StockingPref): void {
  try {
    if (pref === 'all') localStorage.setItem(STOCKING_KEY, 'all');
    else localStorage.removeItem(STOCKING_KEY);
  } catch {
    /* private mode */
  }
  window.dispatchEvent(new Event(STOCKING_EVENT));
}
