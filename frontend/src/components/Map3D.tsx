import { useMemo } from 'react';
import { isShelfRect, type Floor, type MapElement } from '../types';
import { fitCamera, MODERN_THEME, type Camera3D, type FloatingIcons, type MapTheme } from '../lib/render3d';
import type { WorldPt } from '../lib/geometry';
import { aisleContents, aisleIcon, aisleSign, shelfContents, AISLE_REACH_M, SHELF_TOL_M, type AisleSign } from '../lib/aisleInfo';
import { shelfDepartments } from '../lib/departments';
import { SHELF_STOCKING, type Pin } from '../lib/stocking';
import { useGlScene } from './map3d/useGlScene';
import { useSceneCamera } from './map3d/useSceneCamera';
import { useCameraCommands } from './map3d/useCameraCommands';
import { usePointerInteraction } from './map3d/usePointerInteraction';
import { useSceneLayers } from './map3d/useSceneLayers';
import { useScenePhotos } from './map3d/useScenePhotos';
import { useSceneFrame } from './map3d/useSceneFrame';

interface Props {
  floor: Floor;
  elements: MapElement[];
  pins: Pin[];
  focusPinId?: string | null;
  /** A whole group to highlight at once (search results / browsed category) — location ids. */
  focusPinIds?: string[] | null;
  route?: WorldPt[] | null;
  onPinClick?: (productId: string) => void;
  /** editor pick filter — Select: Items suppresses fixture grabs (pins only),
   *  Select: Structures suppresses pin taps (fixtures only) */
  pickFilter?: 'all' | 'products';
  /** All pins on the floor — drives the visual product blocks on the shelf faces. */
  stockPins?: Pin[];
  /** Items visibility (groups view): false hides the shelf stocking and the
   *  per-pin hit targets except the focused pins — the floor reads as clean
   *  fixtures + area labels instead of thousands of product blocks. */
  showItems?: boolean;
  /** A12: draw the per-product blocks on shelf faces. Off by default while
   *  shelf photos are off for now (`SHELF_STOCKING`, lib/stocking.ts); also
   *  off for clean, pin-free maps. */
  stockFaces?: boolean;
  /** Experimental: stock every shelf of a big floor — a full stack a pin, its
   *  photo included — instead of only the searched item's neighbourhood
   *  (the cut-back and its reasons: stocking.ts). */
  fullStocking?: boolean;
  /** Multi-stop trip: numbered markers at each ordered stop (A1). */
  tripStops?: { productId: string; name: string; point: WorldPt }[];
  /** Camera lives in the parent so toggling 2D↔3D doesn't reset the angle. */
  camera: Camera3D | null;
  onCamera: (c: Camera3D) => void;
  /** Visual theme for the scene — light (default) or dark, following app appearance. */
  theme?: MapTheme;
  /** Viewer tap on a fixture (e.g. open a shelf's layout) — parity with the 2D map. */
  onElementClick?: (el: MapElement) => void;
  // ---- edit mode (EditorPage) ----
  /** Enable click-select + floor-plane dragging of fixtures. */
  edit?: boolean;
  /** Snap increment for drags/nudges (meters). */
  grid?: number | null;
  selectedId?: string | null;
  onSelectElement?: (id: string | null) => void;
  /** B15: edit mode: the shelf of the item group selected on the map — it keeps
   *  the preview outline a hover gives it, as the 2D map keeps it (there is
   *  no hover under a finger, and a press puts one away). */
  highlightId?: string | null;
  /** Drag delta relative to drag start, in world meters (already snapped). */
  onElementDrag?: (id: string, dx: number, dy: number, phase: 'begin' | 'live' | 'push') => void;
  /** Element-level edits from keyboard shortcuts (rotate/delete/nudge). */
  onElementsChange?: (els: MapElement[], history: 'begin' | 'live' | 'push') => void;
  /** When seq changes, aim the camera target at this element (outline selection). */
  focusElement?: { id: string; seq: number } | null;
  /** When seq changes, refit the camera to the whole floor (the Fit button). */
  fitSignal?: number;
  /** 2D-parity zoom buttons: a new seq glides the camera distance by k. A16:
   *  the labels key names the zoom to land at instead — `to`, pixels to a
   *  metre of floor where the camera looks — never farther out than the
   *  floor's fitted view. */
  zoomCommand?: { k?: number; to?: number; seq: number } | null;
  /** A16: the view's zoom, reported as each frame is drawn — pixels to a
   *  metre of floor where the camera looks. (The parent keeps it: a moving
   *  camera is no reason for it to render.) */
  onZoom?: (ppm: number) => void;
  /** A17: false leaves the map's own labels off — aisle names and signs,
   *  shelf titles, areas' and places' names — as the search's switch asks.
   *  What the search puts on the map (the item's name, a list's stops) stays. */
  showLabels?: boolean;
  /** A24: which floating icons the map draws over its floor — the aisle discs
   *  and the places' markers. 'all' (the editor's: there they are what is being
   *  edited) or 'entrances', the ways in alone, as a shopper's map and the
   *  homepage's hero have them. */
  floatingIcons?: FloatingIcons;
  /** Wheel behaviour: 'always' zooms the camera (page scroll is captured);
   *  'ctrl' zooms only with ctrl/⌘ held so embedded maps don't trap scroll. */
  wheelZoom?: 'always' | 'ctrl';
  /** Canvas touch-action: 'pan-y' lets vertical swipes scroll the page while
   *  horizontal drags orbit the camera (for embedded/hero maps on mobile). */
  touchAction?: 'none' | 'pan-y';
  /** lock edit interactions: fixtures can't be selected or dragged */
  locked?: boolean;
  /**
   * WebGL could not be had on this device — none is given, or the context was
   * lost — so the map cannot be drawn. The caller shows the floor another way.
   */
  onUnavailable?: () => void;
}

export default function Map3D({ floor, elements, pins, focusPinId, focusPinIds, route, onPinClick, stockPins = [], showItems = true, stockFaces = SHELF_STOCKING, fullStocking = false, camera, onCamera, tripStops, theme = MODERN_THEME, onElementClick, edit = false, grid = 0.25, selectedId, onSelectElement, highlightId = null, onElementDrag, onElementsChange, focusElement, fitSignal = 0, zoomCommand = null, onZoom, showLabels = true, floatingIcons = 'all', wheelZoom = 'always', touchAction = 'none', locked = false, pickFilter = 'all', onUnavailable }: Props) {
  const { canvasRef, glCanvasRef, sceneRef, size, ready, failed, preparing, overlayContext } = useGlScene({ onUnavailable });
  // the camera is fitted to the canvas's SHAPE: a portrait canvas needs the
  // eye farther back to keep the whole floor in its narrow sideways view
  const cam = camera ?? fitCamera(floor, size.w / size.h); // parent owns the camera across 2D↔3D toggles
  const { camRef, distMax, distMaxRef, tweenSignal, hitsRef, drawRef, requestDraw, moveCam } = useSceneCamera({ cam, floor, size, onCamera });

  useCameraCommands({
    camRef, moveCam, tweenSignal, distMaxRef,
    floor, size, fitSignal, zoomCommand, focusElement,
    elements, edit, selectedId, grid, onElementsChange, onSelectElement,
  });

  const pointer = usePointerInteraction({
    canvasRef, size, cam, camRef, distMax, distMaxRef, tweenSignal, hitsRef, moveCam,
    elements, edit, locked, pickFilter, wheelZoom, grid, selectedId,
    onSelectElement, onElementDrag, onPinClick, onElementClick,
  });

  const { photoUrls, stockParts, pins3d, layer } = useSceneLayers({
    floor, elements, stockPins, pins, focusPinId, focusPinIds, showItems, stockFaces, fullStocking,
    route, theme, hoverPinLocId: pointer.hoverPinLocId, sceneRef, ready, requestDraw,
  });

  const { images } = useScenePhotos({ layer, photoUrls, stockParts, requestDraw });

  // A13: what each aisle's sign says — its number, and the departments of the
  // shelves that line it, as a store hangs it over the aisle
  const aisleSigns = useMemo(() => {
    const shelves = elements.filter(isShelfRect);
    const deptOf = shelfDepartments(elements, stockPins);
    const byId = new Map<string, AisleSign>();
    for (const el of elements) {
      if (el.type !== 'aisle' || !el.label.trim()) continue;
      const sign = aisleSign(el, shelves, deptOf);
      if (sign) byId.set(el.id, sign);
    }
    return byId;
  }, [elements, stockPins]);

  useSceneFrame({
    sceneRef, size, overlayContext, camRef, hitsRef, drawRef, requestDraw,
    cam, images, elements, route, pins: pins3d, tripStops, theme, edit, selectedId, ready, failed, aisleSigns, onZoom, labels: showLabels, floatingIcons,
    // what a click would select previews first; with the pointer on nothing else, the selected group's shelf holds the outline
    hoverPick: pointer.hoverPick ?? highlightId,
  });

  const { handlers, grabbing, hoverAisle, hoverShelf, hoverPinLocId, hoverPick, pickTipAt } = pointer;
  const hoverAisleEl = hoverAisle ? elements.find((el) => el.id === hoverAisle.id) ?? null : null;
  const hoverContents = useMemo(
    () => (hoverAisleEl ? aisleContents(hoverAisleEl, stockPins) : null),
    [hoverAisleEl, stockPins]
  );
  const hoverShelfEl = hoverShelf ? elements.find((el) => el.id === hoverShelf.id) ?? null : null;
  // The card reflects the face hovered — unless that face holds nothing while
  // the shelf does: a run that is one face of a double-sided gondola is a
  // shelf of its own, half a metre across, and the pointer lands on either
  // half of it. That shelf reads as one, with no side in its title.
  const hoverShelfCard = useMemo<{ contents: ReturnType<typeof shelfContents>; side?: 'front' | 'back' } | null>(() => {
    if (!hoverShelfEl) return null;
    if (hoverShelfEl.type === 'aisle') return { contents: aisleContents(hoverShelfEl, stockPins) };
    if (hoverShelfEl.type !== 'shelf') return null;
    const face = shelfContents(hoverShelfEl, stockPins, SHELF_TOL_M, hoverShelf?.side);
    if (face.count > 0 || !hoverShelf?.side) return { contents: face, side: hoverShelf?.side };
    const whole = shelfContents(hoverShelfEl, stockPins, SHELF_TOL_M);
    return { contents: whole, side: whole.count > 0 ? undefined : hoverShelf?.side };
  }, [hoverShelfEl, stockPins, hoverShelf?.side]);

  return (
    <>
      {/* the WebGL raster, under the canvas above it; the page's sky shows through where nothing is drawn */}
      <canvas
        ref={glCanvasRef}
        className="map3d-gl"
        aria-hidden="true"
        style={{ background: `linear-gradient(${theme.skyTop}, ${theme.skyBottom})` }}
      />
      <canvas
        ref={canvasRef}
        // 'loading' until three.js has drawn the raster; from then on 'webgl':
        // this canvas carries only the overlay (labels, markers) above it
        data-engine={ready ? 'webgl' : 'loading'}
        onContextMenu={(e) => e.preventDefault()}
        style={{
          width: '100%', height: '100%', display: 'block', touchAction,
          cursor: grabbing ? 'grabbing' : hoverPick && edit ? 'move' : (!edit && hoverPinLocId) || (hoverShelf && onElementClick) || hoverAisle ? 'pointer' : 'grab',
        }}
        onPointerDown={handlers.onPointerDown}
        onPointerMove={handlers.onPointerMove}
        onPointerUp={handlers.onPointerUp}
        onPointerCancel={handlers.onPointerCancel}
        onPointerLeave={handlers.onPointerLeave}
        aria-label="3D store map"
      />
      {preparing && (
        <div
          className="map-hint"
          role="status"
          style={{ left: '50%', top: '50%', bottom: 'auto', transform: 'translate(-50%, -50%)' }}
        >
          Preparing the 3D view…
        </div>
      )}
      {hoverPick && edit && (() => {
        const el = elements.find((x) => x.id === hoverPick);
        if (!el || el.id === selectedId) return null;
        return (
          <div className="pick-tip" style={{ left: pickTipAt?.sx, top: pickTipAt?.sy }}>
            {el.label || el.type}
          </div>
        );
      })()}
      {hoverAisle && hoverAisleEl && (
        <AisleTooltip
          style={{ left: hoverAisle.sx, top: hoverAisle.sy }}
          label={hoverAisleEl.label || 'Aisle'}
          icon={aisleIcon(hoverAisleEl)}
          contents={hoverContents}
        />
      )}
      {hoverShelf && hoverShelfCard && (hoverShelfEl?.type === 'shelf' || hoverShelfEl?.type === 'aisle') && (
        <AisleTooltip
          style={{ left: hoverShelf.sx, top: hoverShelf.sy }}
          label={`${hoverShelfEl.label || 'Shelf'}${hoverShelfCard.side ? ` · ${hoverShelfCard.side === 'back' ? 'Side B' : 'Side A'}` : ''}`}
          contents={hoverShelfCard.contents}
          kind={hoverShelfEl.type === 'aisle' ? 'aisle' : 'shelf'}
        />
      )}
    </>
  );
}

/** Shared hover card (3D canvas + 2D SVG both render it): what's in an aisle
 *  or on a shelf — categories, a taste of the actual products, and a hint. */
export function AisleTooltip({
  style,
  label,
  icon,
  contents,
  kind = 'aisle',
}: {
  style: React.CSSProperties;
  label: string;
  /** the aisle's icon (meta.icon, else one its label matches) — shelves have none */
  icon?: string | null;
  contents: { categories: { name: string; color: string; count: number }[]; count: number; examples: string[] } | null;
  kind?: 'aisle' | 'shelf';
}) {
  const empty = kind === 'shelf' ? 'No pinned products on this shelf yet' : 'No pinned products along this aisle yet';
  return (
    <div className="aisle-tip" style={style} role="tooltip">
      <b>{icon ? `${icon} ${label}` : label}</b>
      {contents && contents.count > 0 ? (
        <>
          <div className="aisle-tip-cats">
            {contents.categories.slice(0, 4).map((c) => (
              <span key={c.name} className="aisle-tip-cat">
                <span className="dot" style={{ background: c.color }} />
                {c.name} · {c.count}
              </span>
            ))}
          </div>
          {contents.examples.length > 0 && (
            <span className="aisle-tip-ex">{contents.examples.slice(0, 3).join(' · ')}</span>
          )}
          <span className="aisle-tip-count">
            {kind === 'shelf'
              ? `Tap for all ${contents.count} item${contents.count === 1 ? '' : 's'}`
              : `${contents.count} item${contents.count === 1 ? '' : 's'} within ${AISLE_REACH_M} m`}
          </span>
        </>
      ) : (
        <span className="aisle-tip-count">{empty}</span>
      )}
    </div>
  );
}
