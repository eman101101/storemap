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
