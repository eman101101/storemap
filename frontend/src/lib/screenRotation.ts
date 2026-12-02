/**
 * Software 90° clockwise screen rotation for phones whose orientation lock is
 * on or where a horizontal map view is easier to hold.
 *
 * Turning `#root` by `rotate(90deg)` around `(0, 0)` placed at `left: 100vw`
 * maps a local point `(lx, ly)` inside the rotated layout (width = viewport H,
 * height = viewport W) to screen coordinates `(cx, cy) = (W - ly, lx)`.
 *
 * Inverting that gives:
 *   lx = cy
 *   ly = W - cx
 *
 * And inverting an element's screen bounding rect `r` recovers its local box:
 *   left = r.top, top = W - r.right, width = r.height, height = r.width
 *
 * Note that `position: fixed` descendants inside `#root` automatically use
 * `#root` as their containing block once it has a CSS `transform`, so passing
 * local coordinates into fixed popovers/context menus/tour spotlights places
 * them right on target.
 */
import { useEffect, useState } from 'react';

export const ROTATE_CLASS = 'rotate-90';
export const ROTATE_STORAGE_KEY = 'storemap.rotate';
export const ROTATE_EVENT = 'storemap-screen-rotation';

export interface LocalRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

/** Pure inverse of `#root`'s 90° clockwise transform for a viewport pointer point. */
export function toLocalPoint(
  clientX: number,
  clientY: number,
  rotated: boolean,
  viewportW: number,
): { x: number; y: number } {
  if (!rotated) return { x: clientX, y: clientY };
  return { x: clientY, y: viewportW - clientX };
}

/** Pure inverse of `#root`'s 90° clockwise transform for a screen DOMRect. */
export function toLocalRect(
  r: Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>,
  rotated: boolean,
  viewportW: number,
): LocalRect {
  if (!rotated) {
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  }
  return {
    left: r.top,
    top: viewportW - r.right,
    right: r.bottom,
    bottom: viewportW - r.left,
    width: r.height,
    height: r.width,
  };
}

/** Viewport dimensions in the app's local coordinate system. */
export function toLocalViewport(w: number, h: number, rotated: boolean): { width: number; height: number } {
  return rotated ? { width: h, height: w } : { width: w, height: h };
}

export function isScreenRotated(): boolean {
  return typeof document !== 'undefined' && document.documentElement.classList.contains(ROTATE_CLASS);
}

function viewportWidth(): number {
  if (typeof window === 'undefined') return 0;
  return document.documentElement.clientWidth || window.innerWidth;
}

/** Pointer position in the app's local coordinate space (matches `#root`). */
export function appPoint(e: { clientX: number; clientY: number }): { x: number; y: number } {
  return toLocalPoint(e.clientX, e.clientY, isScreenRotated(), viewportWidth());
}

/** Element bounding box in the app's local coordinate space. */
export function localRect(el: Element): LocalRect {
  return toLocalRect(el.getBoundingClientRect(), isScreenRotated(), viewportWidth());
}

/** Pointer position relative to an element's local top-left corner. */
export function elPoint(el: Element, e: { clientX: number; clientY: number }): { x: number; y: number } {
  const p = appPoint(e);
  const r = localRect(el);
  return { x: p.x - r.left, y: p.y - r.top };
}

/** App viewport width and height in local coordinates. */
export function appViewport(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 0, height: 0 };
  const w = document.documentElement.clientWidth || window.innerWidth;
  const h = document.documentElement.clientHeight || window.innerHeight;
  return toLocalViewport(w, h, isScreenRotated());
}

/** Scroll offset of the active vertical scroll container (`#root` when rotated, else `window`). */
export function rootScrollTop(): number {
  if (typeof window === 'undefined') return 0;
  if (isScreenRotated()) return document.getElementById('root')?.scrollTop ?? 0;
  return window.scrollY;
}

export function setScreenRotated(on: boolean): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle(ROTATE_CLASS, on);
  try {
    if (on) localStorage.setItem(ROTATE_STORAGE_KEY, '1');
    else localStorage.removeItem(ROTATE_STORAGE_KEY);
  } catch {
    // private browsing / blocked storage
  }
  window.dispatchEvent(new CustomEvent(ROTATE_EVENT, { detail: on }));
  window.dispatchEvent(new Event('resize'));
}

/** Restore saved rotation preference on startup (before first render if called early). */
export function initScreenRotation(): void {
  if (typeof document === 'undefined') return;
  try {
    if (localStorage.getItem(ROTATE_STORAGE_KEY) === '1') {
      document.documentElement.classList.add(ROTATE_CLASS);
    }
  } catch {
    // ignore
  }
}

export function useScreenRotation(): [boolean, () => void] {
  const [rotated, setRotated] = useState<boolean>(() => isScreenRotated());
  useEffect(() => {
    const sync = () => setRotated(isScreenRotated());
    window.addEventListener(ROTATE_EVENT, sync);
    return () => window.removeEventListener(ROTATE_EVENT, sync);
  }, []);
  return [rotated, () => setScreenRotated(!isScreenRotated())];
}
