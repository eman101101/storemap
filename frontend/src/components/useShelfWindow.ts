/**
 * The planogram of a shelf in a store with a loaded catalogue, fetched a
 * stretch at a time as the shopper scrolls it (lib/shelfWindow.ts draws it).
 *
 * What has been fetched of each shelf asked for is kept, so one opened again
 * starts where it was left. The stretch on screen is asked for around what is
 * missing of it — one window at a time, the widest there is — and each answer
 * is folded into the shelf's strip and the next gap is asked for, until the
 * stretch is covered. After a window that could not be fetched, asking waits a
 * few seconds: a scroll must not hammer a server that is down.
 */
import { useCallback, useRef, useState } from 'react';
import { api } from '../api';
import { addWindow, missingStretches, openStrip, stripColumns, windowFor, type ShelfStrip } from '../lib/shelfWindow';

/** After a window that could not be fetched, how long before asking may resume. */
const WIN_RETRY_MS = 4000;

/** The shelf whose planogram is open, and what of it is in hand. */
export interface ShelfWindowOpen {
  shelfId: string;
  /** where the planogram was asked to open, 0..1 from its left end (null: at the left end). */
  openAt: number | null;
  strip: ShelfStrip | null;
  /** a window is on its way. */
  loading: boolean;
}

/** `slug` is the store's; null while its map is not loaded, when nothing is asked for. */
export function useShelfWindow(slug: string | null) {
  const [open, setOpen] = useState<ShelfWindowOpen | null>(null);
  /** what has been fetched of each shelf asked for, so one opened again starts where it was left */
  const strips = useRef(new Map<string, ShelfStrip>());
  /** the stretch of the open shelf on screen, margin and all: what is fetched around */
  const winWant = useRef<{ shelfId: string; from: number; to: number } | null>(null);
  /** one window at a time. A scroll asks for a new stretch every frame, and each answer says what is still missing. */
  const winBusy = useRef(false);
  /** after a window that could not be fetched, the moment asking may resume */
  const winRetryAt = useRef(0);

  /**
   * Fetch what is missing of the stretch of shelf on screen — one window at a
   * time, and only what is missing: each answer is folded into the shelf's
   * strip and this runs again, until the stretch is covered. A scroll asks
   * for a new stretch every frame; the ask in hand is let finish first.
   */
  const pump = useCallback(() => {
    const want = winWant.current;
    if (winBusy.current || !slug || !want) return;
    const { shelfId } = want;
    const strip = strips.current.get(shelfId);
    const gap = (strip ? missingStretches(strip.loaded, want.from, want.to) : [[want.from, want.to] as [number, number]])[0];
    if (!gap || Date.now() < winRetryAt.current) return;
    // the widest window there is: it covers what is missing and what a scroll
    // is about to reach, laid onward from what the shelf already has
    const ask = windowFor(gap[0], gap[1], strip?.loaded, stripColumns(strip));
    winBusy.current = true;
    setOpen((s) => (s?.shelfId === shelfId ? { ...s, loading: true } : s));
    api.shelfWindow(slug, shelfId, ask.u, ask.each)
      .then((win) => {
        // kept for its own shelf, whatever is open now: one switched away from mid-fetch has it when it comes back
        strips.current.set(shelfId, addWindow(strips.current.get(shelfId) ?? openStrip(win), win));
        setOpen((s) => (s?.shelfId === shelfId ? { ...s, strip: strips.current.get(shelfId) ?? null, loading: false } : s));
      })
      .catch(() => {
        // keep what the shelf already shows; a first window that cannot be
        // fetched leaves the store's own facings, and the planogram says so
        winRetryAt.current = Date.now() + WIN_RETRY_MS;
        setOpen((s) => (s?.shelfId === shelfId ? { ...s, loading: false } : s));
      })
      .finally(() => {
        winBusy.current = false;
        pump();
      });
  }, [slug]);

  /**
   * Have a shelf's planogram around a place (0..1 from its left end) — that
   * of the item the shopper is being sent to, or the left end. Its first
   * window is fetched there; from then on what is fetched is whatever of the
   * shelf the planogram scrolls to (seeStretch).
   */
  const load = useCallback(
    (shelfId: string, u: number | null | undefined) => {
      if (!slug) return;
      const at = Math.min(1, Math.max(0, u ?? 0));
      winRetryAt.current = 0; // a shelf asked for afresh is asked for now, whatever went before
      winWant.current = { shelfId, from: at, to: at };
      const openAt = u == null ? null : at;
      setOpen((s) =>
        s?.shelfId === shelfId ? { ...s, openAt } : { shelfId, openAt, strip: strips.current.get(shelfId) ?? null, loading: true }
      );
      pump();
    },
    [slug, pump]
  );

  const askedFor = open?.shelfId ?? null;
  /** The planogram has scrolled: fetch what is missing of the stretch now on
   *  screen. The same function from render to render, so the planogram reports
   *  a stretch only when it changes. */
  const seeStretch = useCallback(
    (from: number, to: number) => {
      if (!askedFor) return;
      winWant.current = { shelfId: askedFor, from, to };
      pump();
    },
    [askedFor, pump]
  );

  /** The planogram is closed: nothing is on screen to fetch for. */
  const stop = useCallback(() => {
    winWant.current = null;
  }, []);

  return { open, load, seeStretch, stop };
}
