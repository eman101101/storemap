/**
 * The pointer gestures on the 2D map (MapCanvas): what a press, a drag and a
 * release do — selecting, dragging fixtures and product pins, panning, the
 * editor's tools. The maths each one runs on is lib/mapGestures' and
 * lib/mapPicking's; this is the order they go in, and what each step reports.
 */
import { useRef, type RefObject } from 'react';
import type { MapElement, MapPin, ProductLocation, RectGeom } from '../types';
import { locationFlags, withGeom } from '../types';
import { elementContains, resizeRect, snapPt, translateElement, type ShelfAnchor, type Viewport, type WorldPt } from '../lib/geometry';
import { hitElement, nearestPin, snapToShelves } from '../lib/mapPicking';
import {
  committedRect, draggedOffset, handleInteraction, marqueeHits, movedVertex, panDrag, pinchViewport,
  rectBetween, resizePointer, rotatedPoly, rotatedRect, startPinch, type Interaction, type Pinch,
} from '../lib/mapGestures';
import type { EditorTool } from './MapCanvas';

/** What the editor's drawing tools place. */
export const TOOL_DEF: Record<Exclude<EditorTool, 'select' | 'product'>, { type: MapElement['type']; shape: MapElement['shape'] }> = {
  shelf: { type: 'shelf', shape: 'rect' },
  wall: { type: 'wall', shape: 'rect' },
  aisle: { type: 'aisle', shape: 'rect' }, // placed as a reshaping labelled zone
  entrance: { type: 'entrance', shape: 'point' },
  poi: { type: 'poi', shape: 'point' },
  // B13: a label is a point of interest that is its name alone (types.ts, isTextLabel)
  label: { type: 'poi', shape: 'point' },
};

/** Everything the gestures read and report to, as it stands in the render a
 *  gesture's handlers were made in. Both callers re-render with fresh inline
 *  callbacks often: the handlers take them as they are each render, as they
 *  always did. */
export interface GestureInput {
  /** the canvas: its box turns client px into canvas px, and it captures the pointer */
  svgRef: RefObject<SVGSVGElement | null>;
  /** where a pointer event lands on the floor, in metres */
  toWorld: (e: { clientX: number; clientY: number }) => WorldPt;
  viewport: Viewport;
  onViewport: (v: Viewport) => void;
  edit: boolean;
  locked: boolean;
  tool: EditorTool;
  grid: number | null;
  pickFilter: 'all' | 'products';
  placeMode: 'group' | 'single';
  floorId: string;
  elements: MapElement[];
  pins: MapPin[];
  /** where each pin is drawn (its anchor on a shelf edge), by location id */
  pinAnchors: ReadonlyMap<string, ShelfAnchor | null>;
  showItems: boolean;
  selectedId: string | null | undefined;
  selectedIds: Set<string> | undefined;
  /** B17: the Select-multiple switch is on — for a finger, what Shift is for a
   *  mouse: a press on a fixture adds it to the selection or takes it off, a
   *  drag on the open floor draws a box over what joins it. */
  multiSelect?: boolean;
  /** the rect a drawing gesture has drafted so far */
  draftRect: RectGeom | null;
  /** the shelf the product tool would add to: the one hovered, or the group owning the nearest pin */
  placeHoverShelfId: string | null;
  /** the shelf a hovered group pin outlines */
  hoverGroupShelfId: string | null;
  ownerOfPin?: (locationId: string) => string | null;
  /** the shelf a group pin belongs to */
  groupOwnerShelf: (loc: ProductLocation) => MapElement | null;
  onSelect?: (id: string | null) => void;
  onMultiSelect?: (ids: Set<string>) => void;
  /** 'begin' snapshots undo history at gesture start, 'live' applies silently, 'push' snapshots + applies. */
  onElementsChange?: (els: MapElement[], history: 'begin' | 'live' | 'push', label?: string) => void;
  onAddElement?: (el: MapElement) => void;
  onPlaceProduct?: (p: WorldPt, targetShelfId?: string | null) => void;
  /** Drag/move a product pin. commit=false during the drag, true on release. */
  onPinMove?: (locationId: string, productId: string, x: number, y: number, commit: boolean, orig?: { x: number; y: number }) => void;
  onPinSelect?: (productId: string) => void;
  /** Viewer tap on a map element (e.g. open a shelf's layout). */
  onElementClick?: (el: MapElement) => void;
  // the hover cards a press puts away, the previews a move retargets, and the editor's own pick among the pins
  setHoverShelf: (hover: null) => void;
  setHoverAisle: (hover: null) => void;
  setHoverGroupShelfId: (id: string | null) => void;
  setPlaceHoverShelfId: (id: string | null) => void;
  setSelectedPinId: (id: string | null) => void;
  setDraftRect: (r: RectGeom | null) => void;
  setCursorWorld: (p: WorldPt) => void;
}

export function useMapGestures(input: GestureInput) {
  const {
    svgRef, toWorld, viewport, onViewport, edit, locked, tool, grid, pickFilter, placeMode, floorId, elements, pins, pinAnchors,
    showItems, selectedId, selectedIds, multiSelect, draftRect, placeHoverShelfId, hoverGroupShelfId, ownerOfPin, groupOwnerShelf,
    onSelect, onMultiSelect, onElementsChange, onAddElement, onPlaceProduct, onPinMove, onPinSelect, onElementClick,
    setHoverShelf, setHoverAisle, setHoverGroupShelfId, setPlaceHoverShelfId, setSelectedPinId, setDraftRect, setCursorWorld,
  } = input;

  const interaction = useRef<Interaction>(null);
  const pointers = useRef(new Map<number, WorldPt>());
  const pinch = useRef<Pinch | null>(null);
  const pendingPin = useRef<string | null>(null);
  const drawing = useRef(false); // suppress click-commit right after a pinch

  const replaceElement = (next: MapElement, history: 'begin' | 'live' | 'push') => {
    onElementsChange?.(elements.map((el) => (el.id === next.id ? next : el)), history);
  };

  const commitRect = (a: WorldPt, b: WorldPt) => {
    const def = TOOL_DEF[tool as keyof typeof TOOL_DEF];
    const maxZ = elements.reduce((m, el) => Math.max(m, el.z_index), 0);
    onAddElement?.({
      id: crypto.randomUUID(),
      floor_id: floorId,
      type: def.type,
      shape: 'rect',
      geom: committedRect(a, b),
      label: def.type === 'aisle' ? 'Aisle' : '',
      color: '',
      meta: '{}',
      z_index: maxZ + 1,
    });
  };

  const addPointElement = (w: WorldPt) => {
    const def = TOOL_DEF[tool as keyof typeof TOOL_DEF];
    const maxZ = elements.reduce((m, el) => Math.max(m, el.z_index), 0);
    onAddElement?.({
      id: crypto.randomUUID(),
      floor_id: floorId,
      type: def.type,
      shape: 'point',
      geom: { x: w.x, y: w.y },
      label: def.type === 'poi' ? '' : 'Entrance',
      color: '',
      meta: tool === 'label' ? JSON.stringify({ textOnly: true }) : '{}',
      z_index: maxZ + 1,
    });
  };

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current!;
    try {
      svg.setPointerCapture(e.pointerId);
    } catch {
      // synthetic/untracked pointer (e.g. automated events) — capture is best-effort
    }
    const pt = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, pt);
    // a press starts a gesture — hide hover cards until the pointer settles again
    setHoverShelf(null);
    setHoverGroupShelfId(null);
    setHoverAisle(null);

    // Two pointers → pinch zoom takes over (viewer and editor).
    if (pointers.current.size === 2) {
      const [first, second] = pointers.current.values();
      pinch.current = startPinch(viewport, first, second, svg.getBoundingClientRect());
      // the pinch takes over — settle any in-progress fixture gesture exactly
      // as a normal release would (final 'push': history entry, autosave, pin
      // re-homing), or the editor stays stuck mid-gesture
      const cur = interaction.current;
      if (
        cur &&
        (cur.kind === 'move' || cur.kind === 'move-many' || cur.kind === 'resize' || cur.kind === 'rotate' ||
          cur.kind === 'move-vertex' || cur.kind === 'rotate-poly') &&
        cur.began
      ) {
        onElementsChange?.(elements, 'push', cur.kind === 'move-many' ? 'move' : cur.kind);
      }
      interaction.current = null;
      setDraftRect(null);
      return;
    }
    if (pointers.current.size > 1 || drawing.current) return;

    // Viewer: one-finger / mouse drag pans. Locked edit: same — items are
    // unselectable and unmovable while the lock is on.
    if (!edit || locked) {
      onSelect?.(null);
      interaction.current = { kind: 'pan', start: pt, vp: viewport, moved: false };
      return;
    }

    const w = toWorld(e);
    // the middle button pans; in the items filter a Shift press pans too — B17's picking is of fixtures
    const isPanButton = e.button === 1 || (e.shiftKey && pickFilter === 'products');

    // products pick filter: grab the nearest VISIBLE pin, never the fixtures
    // under it — and never a hidden groupOnly facing (items have no pins).
    // Hit against the rendered pin (anchor bar), not the raw location.
    if (edit && tool === 'select' && pickFilter === 'products' && e.button === 0 && !isPanButton) {
      const bestPin = nearestPin(pins, w, pinAnchors, viewport.scale, 16, showItems);
      if (bestPin) {
        onSelect?.(null);
        setSelectedPinId(bestPin.location.id);
        interaction.current = { kind: 'move-pin', locationId: bestPin.location.id, productId: bestPin.product.id, moved: false, origX: bestPin.location.x, origY: bestPin.location.y };
        return;
      }
      interaction.current = { kind: 'pan', start: pt, vp: viewport, moved: false };
      return;
    }

    if (tool === 'select') {
      // handles take priority (they render above the selected element)
      if (selectedId && e.button === 0) {
        const target = e.target as Element;
        const handleEl = target.closest('[data-handle]') as HTMLElement | null;
        if (handleEl) {
          const sel = elements.find((el) => el.id === selectedId);
          const onHandle = handleInteraction(sel, handleEl.dataset.handle, w);
          if (onHandle) {
            interaction.current = onHandle;
            return;
          }
        }
      }
      if (isPanButton) {
        interaction.current = { kind: 'pan', start: pt, vp: viewport, moved: false };
        return;
      }
      // B17: a press picks up several things with Shift held, with Ctrl or ⌘, or — for a finger — with the
      // Select-multiple switch on. On a fixture it lets that one into the selection or out of it: B2's
      // rule, which no press reached while every Shift press panned. On the open floor it draws a box,
      // and what the box crosses joins the selection the box began with.
      const picking = e.button === 0 && pickFilter !== 'products' && (e.shiftKey || e.metaKey || e.ctrlKey || !!multiSelect);
      if (picking) {
        const hit = hitElement(elements, w, viewport.scale);
        if (hit && onMultiSelect) {
          const next = new Set(selectedIds ?? []);
          if (selectedId) next.add(selectedId); // what was selected on its own is one of them now
          if (next.has(hit.id)) next.delete(hit.id);
          else next.add(hit.id);
          onMultiSelect(next);
          return;
        }
        if (!hit) {
          pendingPin.current = null;
          interaction.current = {
            kind: 'marquee', anchor: w, start: pt, moved: false,
            keep: new Set([...(selectedIds ?? []), ...(selectedId ? [selectedId] : [])]),
          };
          setDraftRect({ x: w.x, y: w.y, w: 0.01, h: 0.01, rot: 0 });
          return;
        }
      }
      // a click (no drag) straight on a product pin selects the product — even
      // in the default Fixtures filter. Recorded as PENDING: if the pointer
      // turns into a real element drag, the shelf wins and the pin selection
      // is dropped.
      pendingPin.current = null;
      if (e.button === 0) {
        // only pins that actually render — a hidden groupOnly facing must
        // never swallow the click that was meant for the group pin.
        // Measured against the rendered bar: a group pin is metres long and
        // anchored to the shelf edge, so the raw location point misses it.
        const bestPin = nearestPin(pins, w, pinAnchors, viewport.scale, 12, showItems);
        if (bestPin) pendingPin.current = bestPin.product.id;
      }
      const hit = hitElement(elements, w, viewport.scale);
      if (hit && e.button === 0) {
        onSelect?.(hit.id);
        const group = (selectedIds?.size ?? 0) > 1 && selectedIds!.has(hit.id) ? selectedIds! : null;
        if (group) {
          interaction.current = {
            kind: 'move-many',
            ids: [...group],
            start: w,
            origs: elements.filter((el) => group.has(el.id)),
            began: false,
          };
        } else {
          interaction.current = { kind: 'move', id: hit.id, start: w, orig: hit, moved: false, began: false };
        }
      } else if (e.button === 0) {
        interaction.current = { kind: 'pan', start: pt, vp: viewport, moved: false };
      }
      return;
    }

    if (tool === 'product') {
      onPlaceProduct?.(snapPt(w, grid), placeHoverShelfId);
      setPlaceHoverShelfId(null);
      return;
    }

    const def = TOOL_DEF[tool as keyof typeof TOOL_DEF];
    if (!def) return;

    if (def.shape === 'point') {
      addPointElement(snapPt(w, grid));
      return;
    }
    if (def.shape === 'rect') {
      const a = snapPt(w, grid);
      interaction.current = { kind: 'draw-rect', anchor: a };
      setDraftRect({ x: a.x, y: a.y, w: 0.01, h: 0.01, rot: 0 });
      return;
    }
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    // Product placement hover: target the shelf under the pointer, or the
    // group owning the nearest pin — the glow shows where a click will add.
    // Pin proximity measures the rendered bar (see pinHitDistance).
    if (edit && tool === 'product' && !interaction.current) {
      const w = toWorld(e);
      // the single-item ghost follows the pointer — tracked here alone, so no other tool re-renders on every move
      if (placeMode === 'single') setCursorWorld(w);
      const shelf = elements.find((el) => el.type === 'shelf' && elementContains(el, w, 0.15));
      if (shelf) {
        setPlaceHoverShelfId(shelf.id);
      } else {
        const best = nearestPin(pins, w, pinAnchors, viewport.scale, 16, showItems);
        const owner = best ? ownerOfPin?.(best.location.id) ?? null : null;
        setPlaceHoverShelfId(owner);
      }
    } else if (placeHoverShelfId && tool !== 'product') {
      setPlaceHoverShelfId(null);
    }

    // group-pin hover preview: outline the shelf the click would select —
    // hit against the rendered bar so the whole visible pin previews, and
    // resolve the owner shelf even when meta.shelfId is missing (seeded pins)
    if (edit && tool === 'select' && !interaction.current) {
      const hov = toWorld(e);
      const hitPin = nearestPin(pins, hov, pinAnchors, viewport.scale, 12, showItems);
      let nextHover: string | null = null;
      if (hitPin && locationFlags(hitPin.location).groupPin) {
        nextHover = groupOwnerShelf(hitPin.location)?.id ?? null;
      }
      if (nextHover !== hoverGroupShelfId) setHoverGroupShelfId(nextHover);
    } else if (hoverGroupShelfId && (interaction.current || tool !== 'select')) {
      setHoverGroupShelfId(null);
    }

    const pt = { x: e.clientX, y: e.clientY };
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, pt);
    if (pinch.current && pointers.current.size === 2) {
      const [first, second] = pointers.current.values();
      const next = pinchViewport(pinch.current, first, second);
      if (next) onViewport(next);
      return;
    }

    const it = interaction.current;
    if (!it) return;
    if (it.kind === 'pan') {
      const drag = panDrag(it.vp, it.start, pt);
      if (drag.moved) it.moved = true;
      onViewport(drag.vp);
      return;
    }
    if (!edit) return;
    const w = toWorld(e);
    if (it.kind === 'move') {
      it.moved = true;
      // carried on the grid, and lined up with the shelves beside it — so
      // rows butt together with no gap in the middle and facing rows line up
      const dragged = draggedOffset(it.start, w, grid);
      const { dx, dy } = snapToShelves(it.orig, dragged.x, dragged.y, elements);
      replaceElement(translateElement(it.orig, dx, dy), it.began ? 'live' : 'begin');
      it.began = true;
    } else if (it.kind === 'move-pin') {
      it.moved = true;
      const snapped = snapPt(w, grid);
      onPinMove?.(it.locationId, it.productId, snapped.x, snapped.y, false);
    } else if (it.kind === 'move-many') {
      const dragged = draggedOffset(it.start, w, grid);
      const origById = new Map(it.origs.map((o) => [o.id, o]));
      const next = elements.map((el) => (origById.has(el.id) ? translateElement(origById.get(el.id)!, dragged.x, dragged.y) : el));
      onElementsChange?.(next, it.began ? 'live' : 'begin');
      it.began = true;
    } else if (it.kind === 'resize') {
      // grid-snap the pointer only at axis-aligned rotations — at odd angles
      // world snapping lands the local dimensions off-grid
      replaceElement(
        withGeom(elements.find((el) => el.id === it.id)!, resizeRect(it.orig, it.handle, resizePointer(it.orig, w, grid))),
        it.began ? 'live' : 'begin'
      );
      it.began = true;
    } else if (it.kind === 'rotate') {
      replaceElement(
        withGeom(elements.find((el) => el.id === it.id)!, rotatedRect(it.orig, w, e.shiftKey)),
        it.began ? 'live' : 'begin'
      );
      it.began = true;
    } else if (it.kind === 'move-vertex') {
      it.moved = true;
      const next = elements.map((el) => (el.id === it.id ? movedVertex(el, it.index, snapPt(w, grid)) : el));
      onElementsChange?.(next, it.began ? 'live' : 'begin');
      it.began = true;
    } else if (it.kind === 'rotate-poly') {
      it.moved = true;
      const pts = rotatedPoly(it.orig, it.center, it.startAngle, w);
      const next = elements.map((el) => (el.id === it.id ? withGeom(el, pts) : el));
      onElementsChange?.(next, it.began ? 'live' : 'begin');
      it.began = true;
    } else if (it.kind === 'draw-rect') {
      setDraftRect(rectBetween(it.anchor, snapPt(w, grid)));
    } else if (it.kind === 'marquee') {
      // B17: the box follows the pointer, and once it is a drag — not a click — what it crosses is the
      // selection as it goes, reported every frame so the fixtures light up under it before it is let go
      if (!it.moved && Math.abs(pt.x - it.start.x) + Math.abs(pt.y - it.start.y) > 4) it.moved = true;
      setDraftRect(rectBetween(it.anchor, w));
      if (it.moved) onMultiSelect?.(new Set([...it.keep, ...marqueeHits(elements, it.anchor, w, viewport.scale)]));
    }
  };

  const endPointer = (e: React.PointerEvent<SVGSVGElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) {
      if (pinch.current) {
        pinch.current = null;
        drawing.current = true;
        setTimeout(() => (drawing.current = false), 250);
      }
    }
    const it = interaction.current;
    if (!it) return;
    if (it.kind === 'draw-rect' && draftRect) {
      commitRect(it.anchor, snapPt(toWorld(e), grid));
      setDraftRect(null);
    } else if (it.kind === 'marquee') {
      // B17: a click on the open floor lets the selection go, as a click there always did, and so does a
      // box that crossed nothing; what a box crossed stays selected, with what was selected before it
      setDraftRect(null);
      const crossed = it.moved ? marqueeHits(elements, it.anchor, toWorld(e), viewport.scale) : [];
      if (!crossed.length) {
        onSelect?.(null);
        onMultiSelect?.(new Set());
      } else {
        onMultiSelect?.(new Set([...it.keep, ...crossed]));
      }
    } else if (it.kind === 'move-pin') {
      if (it.moved) {
        const snapped = snapPt(toWorld(e), grid);
        onPinMove?.(it.locationId, it.productId, snapped.x, snapped.y, true, { x: it.origX, y: it.origY });
      } else {
        onPinSelect?.(it.productId);
      }
    } else if (it.kind === 'pan' && !it.moved) {
      if (edit) {
        // a click on empty canvas deselects
        onSelect?.(null);
        if (pickFilter === 'products') setSelectedPinId(null);
      } else {
        // viewer tap: open the tapped element (e.g. a shelf's layout)
        const hit = hitElement(elements, toWorld(e), viewport.scale);
        if (hit) onElementClick?.(hit);
      }
    } else if (
      (it.kind === 'move' || it.kind === 'move-many' || it.kind === 'resize' || it.kind === 'rotate' ||
        it.kind === 'move-vertex' || it.kind === 'rotate-poly') &&
      it.began
    ) {
      // fixture gestures end with a 'push' of the final state: history entry,
      // autosave and pin re-homing all settle once, at release
      onElementsChange?.(elements, 'push', it.kind === 'move-many' ? 'move' : it.kind);
    }
    // a still pointer that started on a pin = product select (works in any filter)
    if (pendingPin.current) {
      const startedGesture = it && it.kind !== 'pan';
      const dragged = startedGesture && (it as { moved?: boolean }).moved;
      if (!dragged) onPinSelect?.(pendingPin.current);
      pendingPin.current = null;
    }
    interaction.current = null;
  };

  return {
    /** to spread on the <svg> */
    handlers: { onPointerDown, onPointerMove, onPointerUp: endPointer, onPointerCancel: endPointer },
    /** the gesture in progress (null between gestures) — the hover cards stand down while one runs */
    interaction,
  };
}
