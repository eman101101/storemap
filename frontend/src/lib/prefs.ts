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

export function setEnginePref(engine: EnginePref): void {
  try {
    localStorage.setItem(ENGINE_KEY, engine);
  } catch {
    /* private mode */
  }
  window.dispatchEvent(new Event(ENGINE_EVENT));
}
