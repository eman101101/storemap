/** The editor's side panel: a pull-out drawer beside the map on desktop, an
 *  on-demand drawer over it on phone and tablet — remembered per device. */
import { useCallback, useRef, useState } from 'react';
import type { SideTab } from './shared';

/** On phone/tablet the panel is a drawer over the map (see the CSS breakpoint). */
const isDrawer = () => window.matchMedia('(max-width: 860px)').matches;

export function useSidePanel() {
  const [sideTab, setSideTab] = useState<SideTab>('map');
  const [sideOpen, setSideOpen] = useState(() => {
    try {
      return localStorage.getItem('storemap.side') === 'open';
    } catch {
      return false;
    }
  });
  const sideOpenRef = useRef(sideOpen);
  sideOpenRef.current = sideOpen;
  /** the tour's panel step pulled the drawer out itself (it was shut) — so
   *  putting the editor back means shutting it again */
  const tourOpenedPanel = useRef(false);

  /** Selecting on the map auto-shows the element panel only on desktop —
   *  on phone/tablet the panel is a drawer that would cover the map. */
  const autoShowPanel = useCallback(() => {
    if (isDrawer()) return;
    setSideTab('map');
    setSideOpen(true);
  }, []);

  const switchSide = useCallback((open: boolean) => {
    setSideOpen(open);
    try {
      localStorage.setItem('storemap.side', open ? 'open' : 'closed');
    } catch { /* private mode */ }
  }, []);

  /** map interactions that need details pull the drawer out automatically */
  const showTab = useCallback((t: SideTab) => {
    setSideTab(t);
    // on phone/tablet the panel is a drawer over the map — map-driven opens
    // (select, pin click) don't pop it; the edge handle opens it on demand
    if (isDrawer()) return;
    setSideOpen(true);
  }, []);

  /** The tour's panel step: pull the drawer out on a tab, and get back the
   *  step's undo — which shuts it again only if it was shut to begin with, so
   *  the tour leaves the editor as it found it. */
  const pullOutFor = useCallback((tab: SideTab) => {
    setSideTab(tab);
    tourOpenedPanel.current = !sideOpenRef.current;
    setSideOpen(true);
    return () => {
      if (tourOpenedPanel.current) setSideOpen(false);
      tourOpenedPanel.current = false;
    };
  }, []);

  return {
    sideTab, setSideTab, sideOpen, setSideOpen,
    autoShowPanel, switchSide, showTab, pullOutFor,
  };
}

export type SidePanel = ReturnType<typeof useSidePanel>;
