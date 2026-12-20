import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Floor, MapElement, MapPin, PolyGeom, Product, RectGeom, ProductLocation } from '../types';
import { groupDisplayName, groupLabelHidden as groupNameHidden, isTextLabel, labelHidden, labelScaleOf, locationFlags, metaOf, metaString, pinMarkerOf, isRectElement, isShelfRect } from '../types';
import {
  elementPoints, fitViewport, handleCursor, polyPoints, polyMidpoint, rectCorners,
  shelfAnchor, translateElement, focusZoom, sectionMinFrame,
  type FitInsets, type HandleType, type Viewport, type WorldPt,
} from '../lib/geometry';
import { TITLE_MIN_PX, acrossMiddle, labelOptions, pinTitleBox, readingAngle, shelfTitle, type TitleBox } from '../lib/mapLabels';
import { layoutDeptBadges } from '../lib/deptBadges';
import { labelRoom } from '../lib/labelRoom';
import { HANDLE_HALF_PX, handleReach, zoomAbout } from '../lib/mapGestures';
import { TYPE_COLOR, TYPE_STROKE, shade, inkOn } from '../lib/mapColors';
import { productPhoto } from '../lib/productPhoto';
import { aisleContents, aisleIcon, aisleSign, aisleSigned, shelfContents, type AisleSign } from '../lib/aisleInfo';
import { LABEL_ZOOM } from '../lib/labelZoom';
import { placeGlyph, placeMarker } from '../lib/placeSymbols';
import { MARKER_SIZE } from '../lib/markerIcons';
import { TEXT_LABEL_PX } from '../lib/mapPicking';
import { shelfDepartments } from '../lib/departments';
import { AisleTooltip } from './Map3D';
import { TOOL_DEF, useMapGestures } from './useMapGestures';

export type EditorTool = 'select' | 'shelf' | 'wall' | 'aisle' | 'entrance' | 'poi' | 'label' | 'product';

interface Props {
  floor: Floor;
  elements: MapElement[];
  pins: MapPin[];
  viewport: Viewport;
  onViewport: (v: Viewport) => void;
  edit?: boolean;
  tool?: EditorTool;
  grid?: number | null;
  selectedId?: string | null;
  /** B2: multi-select set (shift-click). Drag/arrows/Delete act on the group. */
  selectedIds?: Set<string>;
  onMultiSelect?: (ids: Set<string>) => void;
  /** B17: the Select-multiple switch is on — a press on a fixture adds it to the selection or takes it
   *  off, and a drag on the open floor draws a box over what joins it, as Shift does for a mouse. */
  multiSelect?: boolean;
  /** B7: floor-plan tracing image opacity (0..1). */
  bgOpacity?: number;
  onSelect?: (id: string | null) => void;
  /** 'begin' snapshots undo history at gesture start, 'live' applies silently, 'push' snapshots + applies. */
  onElementsChange?: (els: MapElement[], history: 'begin' | 'live' | 'push', label?: string) => void;
  onAddElement?: (el: MapElement) => void;
  /** hide every text label (2D) — the editor's labels toggle */
  showLabels?: boolean;
  /** lock edit interactions: items can't be selected/moved, drag pans */
  locked?: boolean;
  /** right-click on the map (editor) — client px + world pt */
  onMapContextMenu?: (pt: { x: number; y: number }, world: WorldPt) => void;
  onPlaceProduct?: (p: WorldPt, targetShelfId?: string | null) => void;
  /** Editor add-item mode: 'group' fills a shelf with a new item group,
   *  'single' places one item — picks the ghost-preview shape. */
  placeMode?: 'group' | 'single';
  /** Resolve a pin's owning shelf (editor-only) so hovering a pin during
   *  product placement targets the group it belongs to. */
  ownerOfPin?: (locationId: string) => string | null;
  onPinClick?: (productId: string) => void;
  /** Editor pick filter: 'all' selects fixtures, 'products' selects/drags pins only
   *  (clicks pass over floors and walls instead of grabbing them). */
  pickFilter?: 'all' | 'products';
  /** Drag/move a product pin. commit=false during the drag, true on release. */
  onPinMove?: (locationId: string, productId: string, x: number, y: number, commit: boolean, orig?: { x: number; y: number }) => void;
  onPinSelect?: (productId: string) => void;
  /** Viewer tap on a map element (e.g. open a shelf's layout). */
  onElementClick?: (el: MapElement) => void;
  /** Every pin on the floor (unfiltered) — drives the aisle hover contents. */
  stockPins?: MapPin[];
  /** Items visibility: false = groups view — pins hide (focused/selected
   *  stay) and department area labels can show instead. Heavy floors also
   *  viewport-cull pins while items are shown. */
  showItems?: boolean;
  /** Department area labels on shelves (groups view) — general area names
   *  from meta.department or the dominant pinned category. */
  showDepartments?: boolean;
  focusPinId?: string | null;
  highlightElementIds?: Set<string>;
  fitSignal?: number;
  /** How the fit frames the floor: `pad` is the air around it (default 40px),
   *  `insets` the screen edges kept clear for controls laid over the map. */
  fit?: { pad?: number; insets?: FitInsets };
  /** A zoom command from the pad buttons (a new seq glides the zoom by `k`),
   *  or from the labels key (A16): `to` is the zoom to land at — pixels to a
   *  metre — never below the floor's fitted view. */
  zoomCommand?: { k?: number; to?: number; seq: number };
  /** centre + zoom on a world point; with `box`, frame that part of the floor instead (a section).
   *  `keepTop` is how much of the canvas under the top edge that framing keeps clear, for the card
   *  naming the section (default 220 px: a card with a list of shelves in it). */
  focus?: { x: number; y: number; seq: number; box?: { x0: number; y0: number; x1: number; y1: number; keepTop?: number } };
  /** Walking route polyline (world meters) drawn under the pins. */
  route?: WorldPt[] | null;
  /** Multi-stop trip: numbered markers at each ordered stop (A1). */
  tripStops?: { productId: string; name: string; point: WorldPt }[];
}

const isTypingTarget = (t: EventTarget | null) =>
  t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;

export default function MapCanvas(props: Props) {
  const {
    floor, elements, pins, viewport, onViewport, edit = false, tool = 'select', grid = 0.25,
    selectedId, selectedIds, onMultiSelect, multiSelect = false, bgOpacity = 0.95, onSelect, onElementsChange, onAddElement, showLabels = true, locked = false, onMapContextMenu,
    onPlaceProduct, placeMode = 'group', ownerOfPin, onPinClick, onElementClick,
    focusPinId, highlightElementIds, fitSignal = 0, zoomCommand, focus, route = null, fit: fitProps,
    pickFilter = 'all', onPinMove, onPinSelect, tripStops, stockPins = [],
    showItems = true, showDepartments = false,
  } = props;
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [hoverAisle, setHoverAisle] = useState<{ id: string; sx: number; sy: number } | null>(null);
  /** Viewer: the shelf under the pointer, and where to pin its card. */
  const [hoverShelf, setHoverShelf] = useState<{ id: string; sx: number; sy: number } | null>(null);
  /** Editor, product tool: the group (shelf) a click would join — hovering a
   *  shelf or one of its pins targets that shelf instead of creating an area. */
  const [placeHoverShelfId, setPlaceHoverShelfId] = useState<string | null>(null);
  // hovering a group pin outlines its shelf — the click target preview
  const [hoverGroupShelfId, setHoverGroupShelfId] = useState<string | null>(null);

  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  // latest viewport for the always-attached wheel listener (ref pattern, Map3D-style)
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const [draftRect, setDraftRect] = useState<RectGeom | null>(null);
  const [cursorWorld, setCursorWorld] = useState<WorldPt | null>(null);

  // Observe container size for fit-to-screen math.
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width && r.height) setSize({ w: r.width, h: r.height });
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);

  const fit = useCallback(() => {
    onViewport(fitViewport(floor.width_m, floor.height_m, size.w, size.h, fitProps?.pad, fitProps?.insets));
  }, [floor.width_m, floor.height_m, size.w, size.h, onViewport, fitProps?.pad, fitProps?.insets]);

  // The fit runs for its triggers alone — the floor, the canvas's size, the
  // fit signal — and takes `fit` through a ref as it stands when it fires: a
  // parent re-render (a fresh onViewport), or another pad or insets, must not
  // fit the floor again under a shopper who has panned or zoomed.
  const fitRef = useRef(fit);
  fitRef.current = fit;
  useEffect(() => {
    fitRef.current();
  }, [floor.id, size.w, size.h, fitSignal]);

  // the viewport is read through viewportRef at call time, so the wheel listener
  // and the zoom glide below never work from a stale one
  const zoomAt = useCallback((p: WorldPt, k: number) => {
    const vp = viewportRef.current;
    onViewport(zoomAbout(vp, p, Math.min(60, Math.max(1.2, vp.scale * k))));
  }, [onViewport]);

  // A zoom command, a focus and a keypress each run for their own trigger
  // alone — a command's seq, the selection, the elements. Everything else
  // they use is taken through this ref as it stands when one fires or a key
  // is struck: a parent re-render (a fresh onViewport, another fit) neither
  // fires one again nor leaves one working from stale values.
  const latest = useRef({ zoomCommand, focus, floor, size, fitProps, onViewport, zoomAt, onSelect, onElementsChange, onMultiSelect });
  latest.current = { zoomCommand, focus, floor, size, fitProps, onViewport, zoomAt, onSelect, onElementsChange, onMultiSelect };

  // Wheel zoom (non-passive so preventDefault works).
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const p = { x: e.clientX - r.left, y: e.clientY - r.top };
      const k = Math.exp(-e.deltaY * 0.0016);
      zoomAt(p, k);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  // Keyboard: clear the selection (Esc), delete/rotate/nudge it.
  useEffect(() => {
    if (!edit) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      // the callbacks as they stand at the keypress: both callers pass inline
      // ones, fresh on each of their renders, and the listener is not
      // re-attached for a parent re-render alone
      const { onSelect, onElementsChange, onMultiSelect } = latest.current;
      const replaceElement = (next: MapElement, history: 'begin' | 'live' | 'push') =>
        onElementsChange?.(elements.map((el) => (el.id === next.id ? next : el)), history);
      if (e.key === 'Escape') {
        onSelect?.(null);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && (selectedIds?.size ?? 0) > 1) {
        e.preventDefault();
        onElementsChange?.(elements.filter((el) => !selectedIds!.has(el.id)), 'push');
        onMultiSelect?.(new Set());
        onSelect?.(null);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        e.preventDefault();
        onElementsChange?.(elements.filter((el) => el.id !== selectedId), 'push');
        onSelect?.(null);
      } else if (e.key.startsWith('Arrow') && (selectedIds?.size ?? 0) > 1) {
        e.preventDefault();
        const step = e.shiftKey ? 1 : grid ?? 0.25;
        const dx = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0;
        const dy = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0;
        onElementsChange?.(
          elements.map((el) => (selectedIds!.has(el.id) ? translateElement(el, dx, dy) : el)),
          'push'
        );
      } else if ((e.key === 'r' || e.key === 'R') && selectedId) {
        const el = elements.find((x) => x.id === selectedId);
        const g = el?.geom as RectGeom;
        if (el?.shape === 'rect' && g) {
          replaceElement({ ...el, geom: { ...g, rot: (((g.rot + 90) % 360) + 360) % 360 } }, 'push');
        }
      } else if (e.key.startsWith('Arrow') && selectedId) {
        // nudge the selected element along the grid (Shift = a full meter)
        e.preventDefault();
        const el = elements.find((x) => x.id === selectedId);
        if (!el) return;
        const step = e.shiftKey ? 1 : grid ?? 0.25;
        const dx = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0;
        const dy = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0;
        replaceElement(translateElement(el, dx, dy), 'push');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [edit, selectedId, selectedIds, elements, grid]);

  // Programmatic zoom (pad buttons, the labels key): one tap glides the zoom
  // over ~0.25 s, eased, centered on the current view — no jump.
  useEffect(() => {
    // the command, the canvas it glides over and the zoom it uses, as they
    // stand now: this runs for a new seq alone
    const { zoomCommand, size, zoomAt, floor, fitProps } = latest.current;
    if (!zoomCommand) return;
    // A16: a command may name the zoom to land at. A floor is never zoomed
    // out below its own fitted view by one — a small shop is past every
    // section at its full view, and its "Departments" is that view.
    const fitted = fitViewport(floor.width_m, floor.height_m, size.w, size.h, fitProps?.pad, fitProps?.insets).scale;
    const now = viewportRef.current.scale;
    const target = zoomCommand.to !== undefined ? Math.max(zoomCommand.to, fitted) : now * (zoomCommand.k ?? 1);
    const k = target / now;
    if (Math.abs(Math.log(k)) < 1e-3) return;
    const start = performance.now();
    const DUR = 250;
    const total = Math.log(k);
    let done = 0;
    let raf = 0;
    const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / DUR);
      const e = easeInOut(t);
      const chunk = e - done;
      done = e;
      if (chunk > 0) zoomAt({ x: size.w / 2, y: size.h / 2 }, Math.exp(total * chunk));
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [zoomCommand?.seq]);

  // Center + zoom on a world point (e.g. a tapped search result).
  useEffect(() => {
    // as they stand when the focus arrives: this runs once, for its seq
    const { focus, floor, size, fitProps, onViewport } = latest.current;
    if (!focus) return;
    if (focus.box) {
      // a section of the floor: frame it whole, in the room the controls and
      // the cards laid over the map leave — never closer in than sectionMinFrame
      // (14 × 10 m on a big-box floor, half of a small one)
      const b = focus.box;
      const base = fitProps?.insets ?? { top: 0, bottom: 60, left: 16, right: 84 };
      // the section's own card sits under the top bar (or across the width, on a phone, where the
      // badges also stack at the foot)
      const insets = fitProps
        ? { ...base, top: (base.top ?? 0) + (b.keepTop ?? 220) + 4, bottom: (base.bottom ?? 0) + 56 }
        : { ...base, top: b.keepTop ?? 220 };
      const least = sectionMinFrame(floor.width_m, floor.height_m);
      const fit = fitViewport(Math.max(b.x1 - b.x0, least.w), Math.max(b.y1 - b.y0, least.h), size.w, size.h, fitProps?.pad ?? 24, insets);
      const s = focusZoom('box', fit.scale, fitViewport(floor.width_m, floor.height_m, size.w, size.h, fitProps?.pad, fitProps?.insets).scale);
      const cx = (insets.left ?? 0) + (size.w - (insets.left ?? 0) - (insets.right ?? 0)) / 2;
      const cy = (insets.top ?? 0) + (size.h - (insets.top ?? 0) - (insets.bottom ?? 0)) / 2;
      onViewport({ scale: s, tx: cx - ((b.x0 + b.x1) / 2) * s, ty: cy - ((b.y0 + b.y1) / 2) * s });
      return;
    }
    const s = focusZoom('pin', size.w / 22, fitViewport(floor.width_m, floor.height_m, size.w, size.h, fitProps?.pad, fitProps?.insets).scale);
    onViewport({ scale: s, tx: size.w / 2 - focus.x * s, ty: size.h / 2 - focus.y * s });
  }, [focus?.seq]);

  const toWorld = (e: { clientX: number; clientY: number }): WorldPt => {
    const r = svgRef.current!.getBoundingClientRect();
    const p = { x: e.clientX - r.left, y: e.clientY - r.top };
    return {
      x: (p.x - viewport.tx) / viewport.scale,
      y: (p.y - viewport.ty) / viewport.scale,
    };
  };

  const scale = viewport.scale;
  const floorEls = elements;
  const photoShown = !!floor.background_url && bgOpacity > 0;
  const floorPins = useMemo(() => pins.filter((p) => p.location.floor_id === floor.id), [pins, floor.id]);

  // pins actually drawn: groups view keeps only the focused/selected pins;
  // heavy floors viewport-cull the rest to the visible world rect (+2 m
  // margin) so panning a 3000-pin floor doesn't drag 12k SVG nodes around.
  // A21: the cull says what is DRAWN and nothing else — which names have room
  // is settled from the whole floor first (crowded, below), as the 3D map
  // keeps the claim of a label that is off its picture
  const alwaysPinIds = useMemo(() => {
    const s = new Set<string>();
    if (focusPinId) s.add(focusPinId);
    if (edit && selectedPinId) s.add(selectedPinId);
    return s;
  }, [focusPinId, edit, selectedPinId]);
  // planogram-only facings (meta.groupOnly) never render as map pins — the
  // map shows only the group pins (sized to the group's full length)
  const groupOnlyIds = useMemo(() => {
    const s = new Set<string>();
    for (const p of floorPins) {
      if (locationFlags(p.location).groupOnly) s.add(p.location.id);
    }
    return s;
  }, [floorPins]);
  const shownPins = useMemo(() => {
    const base = floorPins.filter((p) => !groupOnlyIds.has(p.location.id) || alwaysPinIds.has(p.location.id));
    if (base.length <= 600) return base;
    const m = 2;
    const x0 = -viewport.tx / viewport.scale - m;
    const y0 = -viewport.ty / viewport.scale - m;
    const x1 = (size.w - viewport.tx) / viewport.scale + m;
    const y1 = (size.h - viewport.ty) / viewport.scale + m;
    const out: typeof base = [];
    for (const p of base) {
      const { x, y } = p.location;
      if ((x >= x0 && x <= x1 && y >= y0 && y <= y1) || alwaysPinIds.has(p.location.id)) out.push(p);
    }
    return out;
  }, [floorPins, groupOnlyIds, viewport.tx, viewport.ty, viewport.scale, size.w, size.h, alwaysPinIds]);
  // groups view: the groups' ONE pin each (groupPin facings — the titled map
  // pins) plus whatever is focused/selected; item facings stay inside the
  // planograms
  const groupPinIds = useMemo(() => {
    const s = new Set<string>();
    for (const p of floorPins) {
      if (locationFlags(p.location).groupPin) s.add(p.location.id);
    }
    return s;
  }, [floorPins]);
  const groupsPins = useMemo(
    () => floorPins.filter((p) => groupPinIds.has(p.location.id) || alwaysPinIds.has(p.location.id)),
    [floorPins, groupPinIds, alwaysPinIds]
  );
  const renderedPins = showItems ? shownPins : groupsPins;

  // groups view keeps the shelf's stocked facings visible in 2D — as bare
  // non-interactive rects (the planogram groups), far cheaper than full pins
  // (no hit targets, no pulses). Anchors are cached once per pins/elements
  // change; the viewport filter then runs per pan on plain numbers.
  const pinAnchors = useMemo(
    () => new Map(floorPins.map((p) => [p.location.id, shelfAnchor({ x: p.location.x, y: p.location.y }, floorEls)])),
    [floorPins, floorEls]
  );
  const strips = useMemo(() => {
    if (showItems) return null;
    const m = 2;
    const x0 = -viewport.tx / viewport.scale - m;
    const y0 = -viewport.ty / viewport.scale - m;
    const x1 = (size.w - viewport.tx) / viewport.scale + m;
    const y1 = (size.h - viewport.ty) / viewport.scale + m;
    const out: { key: string; x: number; y: number; w: number; h: number; rot: number; color: string }[] = [];
    for (const p of floorPins) {
      const { x, y } = p.location;
      if (x < x0 || x > x1 || y < y0 || y > y1) continue;
      // facings only: groupOnly never draws, and each group's groupPin draws
      // right below as a real (titled) pin — no double image
      if (groupOnlyIds.has(p.location.id) || groupPinIds.has(p.location.id)) continue;
      const a = pinAnchors.get(p.location.id);
      let w = 0.5;
      let h = 0.2;
      const size = pinMarkerOf(p.location);
      if (size) { w = size.w; h = size.h; }
      out.push({
        key: p.location.id,
        x: a?.x ?? x,
        y: a?.y ?? y,
        w,
        h,
        rot: a ? (Math.atan2(a.ny, a.nx) * 180) / Math.PI + 90 : 0,
        color: p.product.category_color || '#2f6f3e',
      });
    }
    return out;
  }, [showItems, floorPins, groupOnlyIds, groupPinIds, pinAnchors, viewport.tx, viewport.ty, viewport.scale, size.w, size.h]);

  // department area labels: shelfId → department name. Callers decide when
  // they show — the editor in groups view, the viewer whenever it isn't mid-
  // search (its pins prop is already search-filtered). Double-sided pairs
  // (same department, directly behind one another) label once — the badge
  // sits in the gap between the pair and repeats would just double the text.
  const departments = useMemo(
    () => (showDepartments ? shelfDepartments(floorEls, stockPins.length ? stockPins : floorPins, ownerOfPin) : null),
    [showDepartments, floorEls, stockPins, floorPins, ownerOfPin]
  );
  const shelfById = useMemo(() => new Map(floorEls.map((el) => [el.id, el])), [floorEls]);
  // A13: what each aisle's sign says — its number and the departments of the
  // shelves along it — as the 3D map hangs it; written along the strip where
  // the strip has room for it (ElementNode)
  const aisleSigns = useMemo(() => {
    const shelves = floorEls.filter(isShelfRect);
    const deptOf = shelfDepartments(floorEls, stockPins.length ? stockPins : floorPins, ownerOfPin);
    const byId = new Map<string, AisleSign>();
    for (const el of floorEls) {
      if (el.type !== 'aisle' || !el.label.trim()) continue;
      const sign = aisleSign(el, shelves, deptOf);
      if (sign) byId.set(el.id, sign);
    }
    return byId;
  }, [floorEls, stockPins, floorPins, ownerOfPin]);
  // the editor's owner lookup is a fresh closure on each of its renders, so it
  // is read through a ref: the title helpers below keep one identity until the
  // pins, the shelves or the zoom really change, and `crowded` is not worked
  // out again on every parent render
  const ownerOfPinRef = useRef(ownerOfPin);
  ownerOfPinRef.current = ownerOfPin;
  // The shelf a group pin belongs to: the persisted meta.shelfId wins; seeded
  // and legacy pins carry none, so fall back to the editor's derived owner
  // and then to the shelf the pin renders against.
  const groupOwnerShelf = useCallback((loc: ProductLocation): MapElement | null => {
    let shelfId = metaString(metaOf(loc), 'shelfId', '');
    if (!shelfId) shelfId = ownerOfPinRef.current?.(loc.id) ?? '';
    if (!shelfId) shelfId = pinAnchors.get(loc.id)?.el.id ?? '';
    return shelfById.get(shelfId) ?? null;
  }, [pinAnchors, shelfById]);

  // the pointer gestures (useMapGestures): what a press, a drag and a release
  // do. Each is handed what it reads as it stands in this render, as its
  // handler always closed over it.
  const { handlers: pointerHandlers, interaction } = useMapGestures({
    svgRef, toWorld,
    viewport, onViewport,
    edit, locked, tool, grid, pickFilter, placeMode,
    floorId: floor.id,
    elements, pins, pinAnchors, showItems,
    selectedId, selectedIds, multiSelect,
    draftRect, placeHoverShelfId, hoverGroupShelfId,
    ownerOfPin, groupOwnerShelf,
    onSelect, onMultiSelect, onElementsChange, onAddElement, onPlaceProduct, onPinMove, onPinSelect, onElementClick,
    setHoverShelf, setHoverAisle, setHoverGroupShelfId, setPlaceHoverShelfId, setSelectedPinId, setDraftRect, setCursorWorld,
  });

  // is the shelf's own title on the map at this zoom?
  const titleOnShelf = useCallback((el: MapElement): boolean => {
    if (el.shape !== 'rect' || !el.label || !showLabels) return false;
    const o = labelOptions(el);
    if (o.hidden) return false;
    return shelfTitle(el.geom, el.label, o.px / scale, scale) !== 'hidden';
  }, [showLabels, scale]);
  // a group pin's title is its GROUP's name — the owning shelf's group name
  // (or label). meta.groupLabelHidden on the shelf hides JUST this pin title:
  // it is independent of the shelf's own labelHidden (the element panel's
  // "Hide label"), so hiding one never hides the other.
  const groupPinName = useCallback((loc: ProductLocation): string | undefined => {
    // A17: with the labels off (the search's switch) a group's name is off with them
    if (!showLabels) return undefined;
    const el = groupOwnerShelf(loc);
    if (!el || groupNameHidden(el)) return undefined;
    const title = groupDisplayName(el) || undefined;
    // the shelf's own title is written along it and says the same: no second copy
    if (title && title === el.label && titleOnShelf(el)) return undefined;
    return title;
  }, [showLabels, groupOwnerShelf, titleOnShelf]);
  // a group pin's title is set as the shelf's own title is: along a long shelf
  // it shrinks with the shelf's depth on screen and is not written once too
  // small to read. A16: it is the ITEMS of a floor, and waits for their zoom —
  // a floor zoomed out shows departments, zoomed in the groups' names
  const groupPinSpec = useCallback((loc: ProductLocation): { title: string; px: number } | undefined => {
    if (scale < LABEL_ZOOM.items) return undefined;
    const title = groupPinName(loc);
    if (!title) return undefined;
    const r = groupOwnerShelf(loc)?.geom as RectGeom | undefined;
    if (!r || groupOwnerShelf(loc)?.shape !== 'rect') return { title, px: 13 };
    const across = Math.min(r.w, r.h);
    const run = Math.max(r.w, r.h);
    if (run < across * 1.3) return { title, px: 13 }; // a display table: its name above it, as any pin's
    const px = Math.min(13, across * scale * 0.72, (run * scale - 6) / (title.length * 0.56));
    return px < TITLE_MIN_PX ? undefined : { title, px };
  }, [groupPinName, groupOwnerShelf, scale]);
  // two group titles closer than a text height — the two faces of a gondola,
  // zoomed out — would lie over each other: the one further right or down
  // gives way, as a shelf's own title does when the shelf is too thin for it
  // A21: asked of every group pin of the floor, drawn or not. Asked instead
  // of the pins in view, a title gave way to one that was off the map and
  // took its name back the moment that one was panned in — the map's names
  // moved with the shopper. They move with the zoom alone, as the 3D map's do
  const crowded = useMemo(() => {
    const kept: TitleBox[] = [];
    const out = new Set<string>();
    const shown = groupsPins
      .filter((p) => groupPinIds.has(p.location.id))
      .map((p) => {
        const loc = p.location;
        const spec = groupPinSpec(loc);
        return spec && pinTitleBox(loc.id, pinAnchors.get(loc.id) ?? shelfAnchor({ x: loc.x, y: loc.y }, elements), spec, scale);
      })
      .filter((b): b is TitleBox => !!b)
      .sort((a, b) => a.cx - b.cx || a.cy - b.cy);
    for (const b of shown) {
      if (kept.some((k) => b.x0 < k.x1 && b.x1 > k.x0 && b.y0 < k.y1 && b.y1 > k.y0)) out.add(b.id);
      else kept.push(b);
    }
    return out;
  }, [groupsPins, groupPinIds, groupPinSpec, pinAnchors, elements, scale]);
  const groupPinTitle = (loc: ProductLocation) => (crowded.has(loc.id) ? undefined : groupPinSpec(loc));
  // …and its colour follows the owning shelf's colour when the owner set one
  const groupPinColor = (loc: ProductLocation): string | undefined => groupOwnerShelf(loc)?.color || undefined;
  // where each of those is written on the map — and which shelves go without
  // a badge — is worked out in lib/deptBadges
  // A16: the aisles that are signed at this zoom, and what each sign says. A
  // shelf beside one whose sign names its department goes without its badge:
  // it was written over the sign, and says nothing the sign has not
  const signedAisles = useMemo(() => {
    const out: { el: MapElement; categories: string[] }[] = [];
    if (!showLabels || scale < LABEL_ZOOM.signs) return out;
    for (const el of floorEls) {
      if (el.type !== 'aisle' || labelHidden(el)) continue;
      const sign = aisleSigns.get(el.id);
      if (sign && aisleSigned(el, sign, scale, Math.max(labelOptions(el).px, 11))) out.push({ el, categories: sign.categories });
    }
    return out;
  }, [floorEls, aisleSigns, scale, showLabels]);
  // A20: which of the map's own names have room where they stand, settled
  // before any is written (lib/labelRoom) — the markers before them all, then
  // the text labels, the areas', the aisles', the places'. An element whose
  // name gives way is told so; the badges step round the rest.
  const room = useMemo(
    () => labelRoom({ elements: floorEls, scale, showLabels, signOf: (el) => aisleSigns.get(el.id) }),
    [floorEls, scale, showLabels, aisleSigns]
  );
  // A17: the badges are labels too — the search's switch for the labels takes them off
  const deptBadges = useMemo(
    () => (showLabels ? layoutDeptBadges({ departments, elements: floorEls, scale, titleOnShelf, signedAisles, taken: room.taken }) : null),
    [departments, floorEls, scale, showLabels, titleOnShelf, signedAisles, room]
  );

  const sel = selectedId ? floorEls.find((el) => el.id === selectedId) : null;

  // viewer-only: wide invisible hit paths over aisle ribbons → hover tooltip
  const aisleEls = useMemo(() => floorEls.filter((el) => el.type === 'aisle'), [floorEls]);
  const hoverAisleEl = hoverAisle ? floorEls.find((el) => el.id === hoverAisle.id) ?? null : null;
  const hoverContents = useMemo(
    () => (hoverAisleEl ? aisleContents(hoverAisleEl, stockPins) : null),
    [hoverAisleEl, stockPins]
  );
  // viewer-only: invisible hit areas over shelves → "what's on this shelf" hover
  const shelfEls = useMemo(() => floorEls.filter(isShelfRect), [floorEls]);
  const hoverShelfEl = hoverShelf ? floorEls.find((el) => el.id === hoverShelf.id) ?? null : null;
  const hoverShelfContents = useMemo(
    () => (hoverShelfEl?.type === 'shelf' ? shelfContents(hoverShelfEl, stockPins) : null),
    [hoverShelfEl, stockPins]
  );
  const svgPoint = (e: React.PointerEvent) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  return (
    <>
      <svg
        ref={svgRef}
        {...pointerHandlers}
        onContextMenu={(e) => {
          e.preventDefault(); // the browser menu breaks gesture state here
          onMapContextMenu?.(
            { x: e.clientX, y: e.clientY },
            toWorld(e as unknown as React.PointerEvent<SVGSVGElement>)
          );
        }}
        style={{ cursor: tool === 'select' ? 'default' : 'crosshair' }}
      >
      <defs>
        {/* strokes are in world meters: pattern content ignores vectorEffect */}
        <pattern id="grid-min" width={1} height={1} patternUnits="userSpaceOnUse">
          <path d="M 1 0 L 0 0 0 1" fill="none" stroke="var(--map-grid-min)" strokeWidth={0.02} />
        </pattern>
        <pattern id="grid-maj" width={5} height={5} patternUnits="userSpaceOnUse">
          <path d="M 5 0 L 0 0 0 5" fill="none" stroke="var(--map-grid-maj)" strokeWidth={0.035} />
        </pattern>
      </defs>

      <g transform={`translate(${viewport.tx} ${viewport.ty}) scale(${viewport.scale})`}>
        {/* the floor plan photo (B11), stretched to the floor; hidden it is not
            drawn at all, and the floor shows its own surface again */}
        {photoShown && (
          <image
            href={floor.background_url}
            x={0}
            y={0}
            width={floor.width_m}
            height={floor.height_m}
            preserveAspectRatio="none"
            opacity={bgOpacity}
          />
        )}
        <rect
          x={0}
          y={0}
          width={floor.width_m}
          height={floor.height_m}
          fill={photoShown ? 'none' : 'var(--map-floor)'}
          stroke="var(--map-floor-line)"
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
        />
        <rect x={0} y={0} width={floor.width_m} height={floor.height_m} fill="url(#grid-min)" pointerEvents="none" />
        <rect x={0} y={0} width={floor.width_m} height={floor.height_m} fill="url(#grid-maj)" pointerEvents="none" />

        {floorEls.map((el) => (
          <ElementNode
            key={el.id}
            el={el}
            scale={scale}
            selected={el.id === selectedId}
            highlighted={highlightElementIds?.has(el.id) || el.id === hoverGroupShelfId}
            showLabels={showLabels}
            sign={aisleSigns.get(el.id)}
            // the element in hand keeps its name, whatever it would cross: in the editor what is selected is never nameless
            nameOff={room.off.has(el.id) && el.id !== selectedId && !selectedIds?.has(el.id)}
            nameAt={room.at.get(el.id)}
            nameShift={room.shift.get(el.id)}
          />
        ))}

        {(selectedIds?.size ?? 0) > 1 &&
          floorEls
            .filter((el) => selectedIds!.has(el.id))
            .map((el) => {
              const pts = elementPoints(el);
              if (pts.length < 3) return null;
              return (
                <polygon
                  key={`ms-${el.id}`}
                  points={pts.map((p) => `${p.x},${p.y}`).join(' ')}
                  fill="transparent"
                  stroke="#e4572e"
                  strokeWidth={1.5}
                  strokeDasharray="4 3"
                  vectorEffect="non-scaling-stroke"
                  pointerEvents="none"
                />
              );
            })}

        {!edit &&
          shelfEls.map((el) => {
            const r = el.geom;
            return (
              <rect
                key={`shelf-hit-${el.id}`}
                x={r.x}
                y={r.y}
                width={r.w}
                height={r.h}
                transform={r.rot ? `rotate(${r.rot} ${r.x + r.w / 2} ${r.y + r.h / 2})` : undefined}
                fill="transparent"
                style={{ cursor: 'pointer' }}
                onPointerEnter={(e) => { if (!interaction.current) { const p = svgPoint(e); setHoverShelf({ id: el.id, sx: p.x, sy: p.y }); } }}
                onPointerMove={(e) => { if (!interaction.current && hoverShelf?.id !== el.id) { const p = svgPoint(e); setHoverShelf({ id: el.id, sx: p.x, sy: p.y }); } }}
                onPointerLeave={() => setHoverShelf(null)}
              />
            );
          })}

        {draftRect && (
          <RectPreview
            r={draftRect}
            type={TOOL_DEF[tool as keyof typeof TOOL_DEF]?.type ?? 'shelf'}
            selecting={interaction.current?.kind === 'marquee'}
          />
        )}

        {route && route.length > 1 && (
          <g pointerEvents="none">
            <polyline
              className="route-casing"
              points={route.map((p) => `${p.x},${p.y}`).join(' ')}
              fill="none"
              vectorEffect="non-scaling-stroke"
            />
            <polyline
              className="route-line"
              points={route.map((p) => `${p.x},${p.y}`).join(' ')}
              fill="none"
              vectorEffect="non-scaling-stroke"
            />
            <circle cx={route[0].x} cy={route[0].y} r={0.4} fill="#2f6f3e" stroke="#fff" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
          </g>
        )}

        {tripStops?.map((stop, i) => (
          <g key={stop.productId} pointerEvents="none">
            <circle cx={stop.point.x} cy={stop.point.y} r={0.62} fill="#e4572e" stroke="#fff" strokeWidth={2} vectorEffect="non-scaling-stroke" />
            <text x={stop.point.x} y={stop.point.y} textAnchor="middle" dominantBaseline="central" fontSize={0.5} fill="#fff" fontWeight={700}>
              {i + 1}
            </text>
            {/* every stop carries its item's name — a trip reads from the map
                alone — on a ground of its own (A17): the floor's colour under
                it, edged, so it reads over the labels it lands on */}
            <text
              x={stop.point.x + 0.95} y={stop.point.y} dominantBaseline="central" fontSize={0.55} fontWeight={600}
              fill="none" stroke="rgba(29,42,32,0.2)"
              strokeWidth={0.3} strokeLinejoin="round" aria-hidden
            >
              {stop.name.length > 26 ? `${stop.name.slice(0, 25)}…` : stop.name}
            </text>
            <text
              x={stop.point.x + 0.95} y={stop.point.y} dominantBaseline="central" fontSize={0.55} fontWeight={600}
              fill="#333a33" stroke="var(--map-floor)"
              strokeWidth={0.22} paintOrder="stroke" strokeLinejoin="round"
            >
              {stop.name.length > 26 ? `${stop.name.slice(0, 25)}…` : stop.name}
            </text>
          </g>
        ))}

        {/* department badges — while a floor is zoomed out they are its
            directory, in place of the group titles (which need more room) */}
        {deptBadges && (
          <g pointerEvents="none">
            {deptBadges.map((b) => (
              <text
                key={`dept-${b.id}`}
                x={b.x}
                y={b.y}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={b.size / scale}
                fontWeight={600}
                className="el-label"
                stroke="var(--map-floor)"
                strokeWidth={3 / scale}
                paintOrder="stroke"
                strokeLinejoin="round"
                transform={b.rotate ? `rotate(${b.rotate} ${b.x} ${b.y})` : undefined}
              >
                {b.dept}
              </text>
            ))}
          </g>
        )}

        {/* groups view: stocked facings as bare strips (the planogram groups
            stay visible on the shelf without full pin machinery) */}
        {strips && (
          <g pointerEvents="none">
            {strips.map((st) => (
              <rect
                key={st.key}
                x={st.x - st.w / 2}
                y={st.y - st.h / 2}
                width={st.w}
                height={st.h}
                rx={0.05}
                fill={st.color}
                stroke="#fff"
                strokeWidth={1.2}
                vectorEffect="non-scaling-stroke"
                transform={st.rot ? `rotate(${st.rot} ${st.x} ${st.y})` : undefined}
              />
            ))}
          </g>
        )}

        {(strips ? groupsPins : renderedPins).map(({ location, product }) => (
          <ProductPin
            key={location.id}
            location={location}
            product={product}
            scale={scale}
            focused={location.id === focusPinId || (edit && location.id === selectedPinId)}
            clickable={!edit}
            anchor={pinAnchors.get(location.id) ?? shelfAnchor({ x: location.x, y: location.y }, elements)}
            groupTitle={groupPinIds.has(location.id) ? groupPinTitle(location)?.title : undefined}
            groupTitlePx={groupPinIds.has(location.id) ? groupPinTitle(location)?.px : undefined}
            colorOverride={groupPinIds.has(location.id) ? groupPinColor(location) : undefined}
            isGroupPin={groupPinIds.has(location.id)}
            onClick={() => onPinClick?.(product.id)}
          />
        ))}

        {sel?.shape === 'rect' && edit && (
          <SelectionOverlay r={sel.geom} scale={scale} />
        )}
        {sel?.type === 'wall' && sel.shape === 'polyline' && edit && (
          <PolyOverlay pts={sel.geom} scale={scale} />
        )}

        {/* product-placement preview: ghost facings where the group or item
            will land — NOT the whole shelf (that outline read as noise) */}
        {edit && tool === 'product' && placeMode === 'group' && placeHoverShelfId &&
          (() => {
            const target = elements.find((el) => el.id === placeHoverShelfId);
            if (!target || !isRectElement(target)) return null; // a shelf that is not a rectangle holds no facings
            const r = target.geom;
            const cx = r.x + r.w / 2;
            const cy = r.y + r.h / 2;
            const cos = Math.cos((r.rot * Math.PI) / 180);
            const sin = Math.sin((r.rot * Math.PI) / 180);
            // local (lx, ly) metres from the rect's top-left → world
            const toWorld = (lx: number, ly: number) => ({
              x: cx + (lx - r.w / 2) * cos - (ly - r.h / 2) * sin,
              y: cy + (lx - r.w / 2) * sin + (ly - r.h / 2) * cos,
            });
            const horizontal = r.w >= r.h;
            const runLen = horizontal ? r.w : r.h;
            const n = Math.max(3, Math.min(10, Math.round(runLen / 0.9)));
            const ghosts = [];
            for (const off of [0.1, (horizontal ? r.h : r.w) - 0.1]) {
              for (let i = 0; i < n; i++) {
                const at = 0.35 + ((i + 0.5) * (runLen - 0.7)) / n;
                const c = horizontal ? toWorld(at, off) : toWorld(off, at);
                ghosts.push(
                  <rect
                    key={`${off}-${i}`}
                    x={c.x - (horizontal ? 0.25 : 0.1)}
                    y={c.y - (horizontal ? 0.1 : 0.25)}
                    width={horizontal ? 0.5 : 0.2}
                    height={horizontal ? 0.2 : 0.5}
                    transform={r.rot ? `rotate(${r.rot} ${c.x} ${c.y})` : undefined}
                    fill="rgba(47, 158, 66, 0.4)"
                    stroke="#2f9e44"
                    strokeWidth={1 / scale}
                    pointerEvents="none"
                  />
                );
              }
            }
            return <g>{ghosts}</g>;
          })()}
        {edit && tool === 'product' && placeMode === 'single' && cursorWorld &&
          (() => {
            // the hovered shelf tilts the ghost to its long axis
            const hovered = placeHoverShelfId ? elements.find((el) => el.id === placeHoverShelfId) : undefined;
            const r = hovered && isRectElement(hovered) ? hovered.geom : undefined;
            const horizontal = !r || r.w >= r.h;
            return (
              <rect
                x={cursorWorld.x - (horizontal ? 0.25 : 0.1)}
                y={cursorWorld.y - (horizontal ? 0.1 : 0.25)}
                width={horizontal ? 0.5 : 0.2}
                height={horizontal ? 0.2 : 0.5}
                transform={r?.rot ? `rotate(${r.rot} ${cursorWorld.x} ${cursorWorld.y})` : undefined}
                fill="rgba(47, 158, 66, 0.4)"
                stroke="#2f9e44"
                strokeWidth={1 / scale}
                pointerEvents="none"
              />
            );
          })()}

        {!edit &&
          aisleEls.map((el) => {
            if (el.shape === 'point') return null; // an aisle is a line or a strip
            const pts = el.shape === 'rect' ? rectCorners(el.geom) : polyPoints(el);
            return (
              <polygon
                key={`aisle-hit-${el.id}`}
                points={pts.map((p) => `${p.x},${p.y}`).join(' ')}
                fill="transparent"
                stroke="transparent"
                strokeWidth={2.2}
                strokeLinecap="round"
                style={{ cursor: 'pointer' }}
                onPointerEnter={(e) => { const p = svgPoint(e); setHoverAisle({ id: el.id, sx: p.x, sy: p.y }); }}
                onPointerMove={(e) => { const p = svgPoint(e); setHoverAisle({ id: el.id, sx: p.x, sy: p.y }); }}
                onPointerLeave={() => setHoverAisle(null)}
              />
            );
          })}
      </g>
      </svg>
      {hoverAisle && hoverAisleEl && (
        <AisleTooltip
          style={{ left: hoverAisle.sx, top: hoverAisle.sy }}
          label={hoverAisleEl.label || 'Aisle'}
          contents={hoverContents}
        />
      )}
      {hoverShelf && hoverShelfEl?.type === 'shelf' && (
        <AisleTooltip
          style={{ left: hoverShelf.sx, top: hoverShelf.sy }}
          label={hoverShelfEl.label || 'Shelf'}
          contents={hoverShelfContents}
          kind="shelf"
        />
      )}
    </>
  );
}

/* ---------------- rendering helpers ---------------- */

function ElementNode({
  el, scale, selected, highlighted, showLabels = true, sign = null, nameOff = false, nameAt, nameShift = 0,
}: {
  el: MapElement; scale: number; selected: boolean; highlighted?: boolean; showLabels?: boolean; sign?: AisleSign | null;
  /** A20: the element's own name gives way — it would cross one written before it (lib/labelRoom) — unless it is the one in hand */
  nameOff?: boolean;
  /** A20: an aisle's name is written at this point of its line, not at its middle */
  nameAt?: WorldPt;
  /** A20: a box's name is written this far along its own length from its middle, in metres */
  nameShift?: number;
}) {
  const fill =
    el.color || (el.type === 'wall' ? 'var(--el-wall-fill)' : TYPE_COLOR[el.type]);
  const stroke =
    el.color ? shade(el.color, -0.25) : el.type === 'wall' ? 'var(--el-wall-stroke)' : TYPE_STROKE[el.type];
  // walls never carry an on-map label — the "Outer walls" text just piled up
  // over the department names
  const label = el.type === 'wall' ? '' : el.label;
  // an aisle's icon (its own pick, else one its label matches) walks in front
  // of its name everywhere the name is written
  const aisleGlyph = el.type === 'aisle' ? aisleIcon(el) : null;
  // its label at the scale the panel set for it (the default when none is stored)
  const fs = (12.5 / scale) * labelScaleOf(el);
  const hidden = labelHidden(el);

  if (el.shape === 'rect') {
    const r = el.geom;
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    // a shelf's name runs along it (or across a display table); anything else keeps its name across the middle
    const along = el.type === 'shelf' && label ? shelfTitle(r, label, fs, scale) : null;
    const across = acrossMiddle(r, label, fs);
    const shelf = el.type === 'shelf';
    return (
      <g transform={r.rot ? `rotate(${r.rot} ${cx} ${cy})` : undefined} opacity={selected ? 1 : highlighted ? 1 : 0.97}>
        <rect
          x={r.x} y={r.y} width={r.w} height={r.h}
          fill={fill}
          fillOpacity={el.type === 'zone' ? (highlighted ? 0.45 : 0.3) : 1}
          stroke={highlighted ? '#e4572e' : stroke}
          strokeWidth={el.type === 'wall' ? 2.4 : highlighted ? 3 : 1.4}
          strokeDasharray={el.type === 'aisle' ? '7 5' : undefined}
          vectorEffect="non-scaling-stroke"
          rx={shelf ? 0 : Math.min(0.15, r.w / 4)}
        />
        {/* an aisle drawn as a strip (a rect) is named like any box, but its
            name is an aisle's: A16, it waits for the aisles' zoom like a line's */}
        {label && showLabels && !hidden && !nameOff && !(el.type === 'aisle' && scale < LABEL_ZOOM.aisles) && (along ? along !== 'hidden' : across) && (() => {
          // written along the shelf (a long one) or across its middle (anything else)
          const written = along && along !== 'hidden' ? along : null;
          return (
            <text
              x={cx + nameShift} y={cy} textAnchor="middle" dominantBaseline="central"
              fontSize={written ? written.size : fs}
              // a shelf's fill is its department's colour: it picks the ink that reads on it
              className={shelf ? undefined : 'el-label'}
              fill={shelf ? inkOn(fill) : undefined}
              transform={written ? `rotate(${written.rotate} ${cx} ${cy})` : undefined}
            >
              {aisleGlyph ? `${aisleGlyph} ${label}` : label}
            </text>
          );
        })()}
      </g>
    );
  }
  if (el.shape === 'point') {
    const p = el.geom;
    // B13: a label is its name, written where it stands, over whatever is
    // under it (a halo keeps it legible) — no marker, no colour. Empty, it
    // says what it is while it is the selection: a name is typed into the panel
    if (isTextLabel(el)) {
      return (
        <g>
        {/* A20: one that would cross a name written before it says nothing (lib/labelRoom) */}
        {!nameOff && <text
          x={p.x} y={p.y} textAnchor="middle" dominantBaseline="central"
          fontSize={(TEXT_LABEL_PX * labelScaleOf(el)) / scale} fontWeight={600} opacity={label ? 1 : 0.6}
            className="el-label" stroke="var(--map-floor)" strokeWidth={3.5 / scale} strokeLinejoin="round" paintOrder="stroke"
          >
            {label || (selected ? 'Label' : '')}
          </text>}
        </g>
      );
    }
    // A11: a place's marker: a drawn icon in a coloured circle with a white
    // ring — one size on screen at every zoom, like a pin — and its name
    // beside it when no symbol stands in for it (see lib/placeSymbols)
    const marker = placeMarker(el.type, el.label);
    const size = el.type === 'entrance' ? MARKER_SIZE.entrance : MARKER_SIZE.place;
    return (
      <g>
        <circle cx={p.x} cy={p.y} r={size.r / scale} fill={fill} stroke="#fff" strokeWidth={2 / scale} className="marker-badge" />
        {marker.kind === 'icon' ? (
          <g
            transform={`translate(${p.x - size.box / scale / 2} ${p.y - size.box / scale / 2}) scale(${size.box / scale / 24})`}
            fill="none" stroke="#fff" strokeWidth={(size.stroke * 24) / size.box}
            strokeLinecap="round" strokeLinejoin="round" pointerEvents="none"
          >
            {marker.icon.d.map((d) => <path key={d} d={d} />)}
          </g>
        ) : (
          <text x={p.x} y={p.y} textAnchor="middle" dominantBaseline="central" fontSize={(size.box - 1) / scale} fill="#fff" pointerEvents="none">
            {marker.emoji}
          </text>
        )}
        {label && !placeGlyph(el.type, el.label) && showLabels && !hidden && !nameOff && (
          <text x={p.x + (size.r + 5) / scale} y={p.y} dominantBaseline="central" fontSize={fs} className="el-label">
            {label}
          </text>
        )}
      </g>
    );
  }
  const pts = polyPoints(el);
  const closed = el.shape === 'polygon';
  const centroid = pts.reduce((a, p) => ({ x: a.x + p.x / pts.length, y: a.y + p.y / pts.length }), { x: 0, y: 0 });
  // aisle labels sit ON the line (arc-length midpoint), between the shelf rows,
  // rotated to run along the strip's first segment
  const mid = el.type === 'aisle' ? polyMidpoint(pts) : null;
  // A20: an aisle's name may have been moved along its line to clear a name written before it
  const labelAt = nameAt ?? mid ?? centroid;
  let labelRot = 0;
  if (mid && pts.length >= 2) {
    const a = pts[0];
    const b = pts[1];
    // along the strip, reading the way every turned line on the map does
    labelRot = readingAngle((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI);
  }
  return (
    <g>
      <polyline
        points={pts.map((p) => `${p.x},${p.y}`).join(' ')}
        fill={closed ? fill : 'none'}
        fillOpacity={el.type === 'zone' ? (highlighted ? 0.5 : 0.28) : closed ? 1 : 0}
        stroke={stroke}
        strokeWidth={el.shape === 'polyline' ? 0.18 : 1.4}
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
      {/* A13: an aisle is signed with what it holds where its strip has room
          for it at this zoom — "7 · Baby · Pet Care", the number in bold — and
          named anywhere else. A16: both are the AISLES of a floor and wait for
          their zoom, the sign for a nearer one. The zoom alone decides, as it
          does in 3D. */}
      {label && showLabels && !hidden && !nameOff && (!mid || scale >= LABEL_ZOOM.aisles) && (() => {
        const px = Math.max(fs, 11 / scale) * scale;
        const parts = mid && sign && sign.categories.length ? [sign.head, ` · ${sign.categories.join(' · ')}`] : null;
        const signed = parts && aisleSigned(el, sign, scale, px);
        return (
          <text
            x={labelAt.x}
            y={labelAt.y}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize={mid ? Math.max(fs, 11 / scale) : fs}
            className={mid ? 'el-label isle' : 'el-label'}
            strokeWidth={mid ? 0.14 / scale : undefined}
            paintOrder={mid ? 'stroke' : undefined}
            fontWeight={mid && !signed ? 700 : undefined}
            transform={labelRot ? `rotate(${labelRot} ${labelAt.x} ${labelAt.y})` : undefined}
          >
            {signed ? (
              <>
                <tspan fontWeight={700}>{parts![0]}</tspan>
                <tspan>{parts![1]}</tspan>
              </>
            ) : mid ? (
              aisleGlyph ? `${aisleGlyph} ${label.toUpperCase()}` : label.toUpperCase()
            ) : (
              label
            )}
          </text>
        );
      })()}
    </g>
  );
}

/** The rect a gesture is drawing: a fixture in its tool's colour — or, with `selecting`, B17's box on the
 *  open floor, dashed in the selection's colour with a light fill, as the outlines of a multi-selection are. */
function RectPreview({ r, type, selecting = false }: { r: RectGeom; type: MapElement['type']; selecting?: boolean }) {
  return (
    <rect
      x={r.x}
      y={r.y}
      width={Math.max(r.w, 0.01)}
      height={Math.max(r.h, 0.01)}
      fill={selecting ? '#e4572e' : TYPE_COLOR[type]}
      fillOpacity={selecting ? 0.08 : 0.55}
      stroke={selecting ? '#e4572e' : TYPE_STROKE[type]}
      strokeWidth={selecting ? 1.5 : 1.6}
      strokeDasharray={selecting ? '4 3' : '6 4'}
      data-marquee={selecting || undefined}
      vectorEffect="non-scaling-stroke"
      pointerEvents="none"
    />
  );
}

/** Selection overlay for a (split) wall segment: endpoint handles reshape the
 *  segment, the mid-handle rotates it around its centre — the polyline
 *  equivalent of the rect resize/rotate handles. */
function PolyOverlay({ pts, scale }: { pts: PolyGeom; scale: number }) {
  const hs = 4.5 / scale;
  const [x0, y0] = pts[0];
  const [x1, y1] = pts[pts.length - 1];
  const mx = (x0 + x1) / 2;
  const my = (y0 + y1) / 2;
  const len = Math.hypot(x1 - x0, y1 - y0) || 1;
  const nx = -(y1 - y0) / len;
  const ny = (x1 - x0) / len;
  const D = 26 / scale;
  const rx = mx + nx * D;
  const ry = my + ny * D;
  const ends = [{ t: 'p0', x: x0, y: y0 }, { t: 'p1', x: x1, y: y1 }];
  const reach = handleReach([...ends.map((e) => ({ x: e.x, y: e.y })), { x: rx, y: ry }], scale, HANDLE_HALF_PX, coarsePointer());
  return (
    <g>
      <line x1={x0} y1={y0} x2={x1} y2={y1} stroke="#2f6fd4" strokeWidth={1.5} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
      {ends.map((end, i) => (
        <g key={end.t}>
          {reach[i]! > HANDLE_HALF_PX && (
            <rect data-handle={end.t} className="handle-touch" x={end.x - reach[i]! / scale} y={end.y - reach[i]! / scale}
              width={(reach[i]! / scale) * 2} height={(reach[i]! / scale) * 2} fill="transparent" pointerEvents="all" />
          )}
          <rect data-handle={end.t} x={end.x - hs} y={end.y - hs} width={hs * 2} height={hs * 2} rx={2 / scale} fill="#fff" stroke="#2f6fd4" strokeWidth={1.5} vectorEffect="non-scaling-stroke" style={{ cursor: 'move' }} />
        </g>
      ))}
      <line x1={mx} y1={my} x2={rx} y2={ry} stroke="#2f6fd4" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      {reach[2]! > HANDLE_HALF_PX * 1.1 && (
        <circle data-handle="rot" className="handle-touch" cx={rx} cy={ry} r={reach[2]! / scale} fill="transparent" pointerEvents="all" />
      )}
      <circle data-handle="rot" cx={rx} cy={ry} r={hs * 1.1} fill="#fff" stroke="#2f6fd4" strokeWidth={1.5} vectorEffect="non-scaling-stroke" style={{ cursor: 'grab' }} />
    </g>
  );
}

function ProductPin({
  location, product, scale, focused, clickable, anchor, groupTitle, groupTitlePx, colorOverride, isGroupPin, onClick,
}: { location: ProductLocation; product: Product; scale: number; focused: boolean; clickable: boolean; anchor: (WorldPt & { nx?: number; ny?: number; el?: MapElement }) | null; groupTitle?: string; groupTitlePx?: number; colorOverride?: string; isGroupPin?: boolean; onClick: () => void }) {
  const color = colorOverride || product.category_color || '#2f6f3e';
  // the marker sits on the shelf's outline — the wall the item is stocked against
  const px = anchor?.x ?? location.x;
  const py = anchor?.y ?? location.y;
  // per-pin marker size set from the editor's pin panel (meta.pinW/pinH, metres)
  const pinSize = pinMarkerOf(location) ?? null;
  // flat facing: a slim bar ALONG the shelf edge (anchored, like stock on a
  // shelf); free-standing pins keep a small square
  const anchored = anchor && typeof anchor.nx === 'number' && typeof anchor.ny === 'number';
  const along = Math.atan2(anchor?.ny ?? 0, anchor?.nx ?? 0) * (180 / Math.PI) + 90;
  const w = pinSize?.w ?? (focused ? 0.62 : 0.5); // facing width along the shelf edge
  const h = pinSize?.h ?? (focused ? 0.26 : 0.2); // depth off the face
  // zoomed in, the facing IS the product's photo (crop-first), centred on the
  // coloured bar; further out the bar alone keeps a 200-pin floor light
  const [photoBroken, setPhotoBroken] = useState(false);
  const photo = !photoBroken && Math.min(w, h) * scale >= 9 ? productPhoto(product) : '';
  return (
    <g
      onPointerDown={clickable ? (e) => { e.stopPropagation(); onClick(); } : undefined}
      style={{ cursor: clickable ? 'pointer' : 'default' }}
    >
      {focused && <circle className="pin-pulse" cx={px} cy={py} r={0.5} fill={color} />}
      {anchored ? (
        <g transform={along ? `rotate(${along} ${px} ${py})` : undefined}>
          <rect
            x={px - w / 2}
            y={py - h / 2}
            width={w}
            height={h}
            rx={0.05}
            fill={color}
            stroke="#fff"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
          {photo && (
            <image
              href={photo}
              x={px - w / 2}
              y={py - h / 2}
              width={w}
              height={h}
              preserveAspectRatio="xMidYMid meet"
              onError={() => setPhotoBroken(true)}
            />
          )}
        </g>
      ) : (
        <g>
          <rect
            x={px - (pinSize?.w ?? 0.42) / 2}
            y={py - (pinSize?.h ?? 0.42) / 2}
            width={pinSize?.w ?? 0.42}
            height={pinSize?.h ?? 0.42}
            rx={0.08}
            fill={color}
            stroke="#fff"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
          {photo && (
            <image
              href={photo}
              x={px - (pinSize?.w ?? 0.42) / 2}
              y={py - (pinSize?.h ?? 0.42) / 2}
              width={pinSize?.w ?? 0.42}
              height={pinSize?.h ?? 0.42}
              preserveAspectRatio="xMidYMid meet"
              onError={() => setPhotoBroken(true)}
            />
          )}
        </g>
      )}
      {/* invisible fat hit target so the slim bar is still easy to click */}
      <circle cx={px} cy={py} r={0.45} fill="transparent" pointerEvents={clickable ? 'all' : 'none'} />
      {/* a group pin carries its GROUP's title at all times — it IS the
          group's map pin, never an item's name (even when focused). Other
          pins label only while focused. On a vertical gondola a group's title
          runs along the pin, over the shelf it names: horizontal text there
          would lie across the neighbouring runs. */}
      {(groupTitle || (!isGroupPin && focused && product.name)) && (() => {
        const upright = anchored && groupTitle && Math.abs(Math.sin((along * Math.PI) / 180)) > 0.85;
        if (!upright) {
          return (
            <>
              {/* A17: the item's name carries a ground of its own — the floor's
                  colour under it, edged — so it reads over the labels it lands on */}
              {!groupTitle && (
                <text x={px} y={py - 0.85} textAnchor="middle" fontSize={(groupTitlePx ?? 13) / scale} className="el-label" fill="none" stroke="rgba(29,42,32,0.2)" strokeWidth={7 / scale} strokeLinejoin="round" aria-hidden>
                  {product.name}
                </text>
              )}
              <text x={px} y={py - 0.85} textAnchor="middle" fontSize={(groupTitlePx ?? 13) / scale} className="el-label" stroke="var(--map-floor)" strokeWidth={(groupTitle ? 3.5 : 4.5) / scale} paintOrder="stroke" strokeLinejoin="round" fontWeight={700}>
                {groupTitle ?? product.name}
              </text>
            </>
          );
        }
        const rg = anchor?.el?.shape === 'rect' ? (anchor.el.geom) : null;
        const depth = rg ? Math.min(rg.w, rg.h) : 0;
        const tx = px - anchor!.nx! * depth / 2;
        const ty = py - anchor!.ny! * depth / 2;
        // parallel to the bar, reading upward
        let tilt = ((((along + 90) % 180) + 180) % 180) - 90;
        if (Math.sin((tilt * Math.PI) / 180) > 0.2) tilt -= 180;
        return (
          <text x={tx} y={ty} textAnchor="middle" dominantBaseline="central" fontSize={(groupTitlePx ?? 13) / scale} className="el-label" stroke="var(--map-floor)" strokeWidth={3.5 / scale} paintOrder="stroke" strokeLinejoin="round" fontWeight={700} transform={`rotate(${tilt} ${tx} ${ty})`}>
            {groupTitle}
          </text>
        );
      })()}
    </g>
  );
}

/** Selection outline + 8 resize handles + rotation handle (screen-constant sizes). */

/** B16: whether the pointer in hand is a finger (a phone, a tablet): the
 *  selection's handles show a little larger for one — and reach further
 *  (lib/mapGestures, handleReach). */
const coarsePointer = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

/** The half-width each of the selection's handles shows as: a finger's are a little larger to see. */
const handleShown = () => (coarsePointer() ? 5.5 : HANDLE_HALF_PX);

function SelectionOverlay({ r, scale }: { r: RectGeom; scale: number }) {
  const corners = rectCorners(r);
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const shown = handleShown();
  const hs = shown / scale; // handle half-size
  const edgeMids = corners.map((p, i) => {
    const q = corners[(i + 1) % 4];
    return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
  });
  const handles: { t: HandleType; p: WorldPt }[] = [
    { t: 'nw', p: corners[0] }, { t: 'n', p: edgeMids[0] }, { t: 'ne', p: corners[1] },
    { t: 'e', p: edgeMids[1] }, { t: 'se', p: corners[2] }, { t: 's', p: edgeMids[2] },
    { t: 'sw', p: corners[3] }, { t: 'w', p: edgeMids[3] },
  ];
  const a = (r.rot * Math.PI) / 180;
  // handle orbits the center CLOCKWISE with the rect (SVG rotate() is CW in
  // y-down coords) — the old -sin() put it on the mirrored side, drifting out
  // of place as soon as rot !== 0
  const D = r.h / 2 + 26 / scale;
  const rotHandle = { x: cx + Math.sin(a) * D, y: cy - Math.cos(a) * D };
  const rotStem = { x: cx + (r.h / 2) * Math.sin(a), y: cy - (r.h / 2) * Math.cos(a) };
  // how far each can be reached from (the turn handle's is the last)
  const reach = handleReach([...handles.map((h) => h.p), rotHandle], scale, shown, coarsePointer());
  const ROT_SHOWN = 6;
  return (
    <g pointerEvents="none">
      <polygon
        points={handles.map((h) => `${h.p.x},${h.p.y}`).join(' ')}
        fill="transparent"
        stroke="#2f6f3e"
        strokeWidth={1.8}
        strokeDasharray="5 3"
        vectorEffect="non-scaling-stroke"
      />
      {handles.map((h, i) => (
        <g key={h.t}>
          {reach[i]! > shown && (
            <rect
              data-handle={h.t}
              className="handle-touch"
              x={h.p.x - reach[i]! / scale}
              y={h.p.y - reach[i]! / scale}
              width={(reach[i]! / scale) * 2}
              height={(reach[i]! / scale) * 2}
              fill="transparent"
              pointerEvents="all"
            />
          )}
          <rect
            data-handle={h.t}
            x={h.p.x - hs}
            y={h.p.y - hs}
            width={hs * 2}
            height={hs * 2}
            fill="#fff"
            stroke="#2f6f3e"
            strokeWidth={1.6}
            vectorEffect="non-scaling-stroke"
            pointerEvents="all"
            style={{ cursor: handleCursor(h.t, r.rot) }}
          />
        </g>
      ))}
      <line x1={rotStem.x} y1={rotStem.y} x2={rotHandle.x} y2={rotHandle.y} stroke="#2f6f3e" strokeWidth={1.4} vectorEffect="non-scaling-stroke" />
      {reach[8]! > ROT_SHOWN && (
        <circle data-handle="rot" className="handle-touch" cx={rotHandle.x} cy={rotHandle.y} r={reach[8]! / scale} fill="transparent" pointerEvents="all" />
      )}
      <circle
        data-handle="rot"
        cx={rotHandle.x}
        cy={rotHandle.y}
        r={ROT_SHOWN / scale}
        fill="#2f6f3e"
        stroke="#fff"
        strokeWidth={1.6}
        vectorEffect="non-scaling-stroke"
        pointerEvents="all"
        style={{ cursor: 'grab' }}
      />
    </g>
  );
}
