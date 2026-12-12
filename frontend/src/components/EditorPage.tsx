import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { t as tv } from '../lib/vocab';
import { api } from '../api';
import { LocalSession } from '../localStore';
import MapCanvas, { type EditorTool } from './MapCanvas';
import Map3D from './Map3D';
import ShelfDetail from './ShelfDetail';
import ViewerPage from './ViewerPage';
import ShelfItemPicker from './ShelfItemPicker';
import GroupCreatorModal from './GroupCreatorModal';
import type { Category, Floor, MapElement, Product, ProductLocation, PublicStorePayload, Store, MemberRole } from '../types';
import { canEditMap, canEditCatalog, canManageSettings, makeElement, withGeom, isRectElement } from '../types';
import { elementToRow, groupDisplayName, metaOf, parseElement } from '../types';
import { bboxOf, elementPoints, translateElement, type Viewport } from '../lib/geometry';
import { fitCamera, MODERN_THEME, DARK_THEME, DIST_MIN, DIST_MAX, type Camera3D } from '../lib/render3d';
import { useTheme } from '../theme';
import { CameraPad, CameraToggle, Field, Modal, ZoomPad } from './ui';
import { EditorTour, GlossaryModal } from './EditorHelp';
import { shelfLocalToWorld, worldToShelfLocal } from '../lib/shelfLayout';
import { EditorApiContext, HISTORY_CAP, SaveBadge, TOOL_HINTS, toolsFor } from './editor/shared';
import { ElementPanel, shiftGeom } from './editor/ElementPanel';
import { AddFloorButton, FloorPanel } from './editor/FloorPanel';
import { HistoryPanel, SandboxHistory } from './editor/HistoryPanel';
import { Icon, RailIcon } from './editor/icons';
import { PinPanel } from './editor/PinPanel';
import { ElementOutline } from './editor/ElementOutline';
import { ProductModal, ProductsPanel } from './editor/ProductsPanel';
import { StorePanel } from './editor/StorePanel';
import { useAutosave } from './editor/useAutosave';
import { usePinStore } from './editor/usePinStore';
import { usePlanogramEditor } from './editor/usePlanogramEditor';
import { useProductPlacement } from './editor/useProductPlacement';
import { useSidePanel } from './editor/useSidePanel';
import { buildTourSteps } from './editor/tourSteps';

export function blankShelfTemplate(floorId: string, W: number, H: number, zBase: number): MapElement[] {
  const els: MapElement[] = [];
  let z = zBase;
  const add = (type: MapElement['type'], shape: MapElement['shape'], geom: MapElement['geom'], label = '') =>
    els.push(makeElement({ id: crypto.randomUUID(), floor_id: floorId, type, label, color: '', meta: '{}', z_index: z++ }, shape, geom));

  // walls ship unlabeled — the owner names them from the panel if wanted
  add('wall', 'rect', { x: 0, y: 0, w: W, h: 0.4, rot: 0 });
  add('wall', 'rect', { x: 0, y: H - 0.4, w: W, h: 0.4, rot: 0 });
  add('wall', 'rect', { x: 0, y: 0, w: 0.4, h: H, rot: 0 });
  add('wall', 'rect', { x: W - 0.4, y: 0, w: 0.4, h: H, rot: 0 });
  add('entrance', 'point', { x: W / 2, y: H - 1 }, 'Entrance');

  // shelf pairs facing each other across a 1.5 m aisle, scaled to the floor
  const len = Math.min(W - 6, 18);
  const x0 = (W - len) / 2;
  const pairs = Math.max(1, Math.min(4, Math.floor((H - 6) / 4.9)));
  for (let i = 0; i < pairs; i++) {
    const y0 = 4 + i * 4.9;
    if (y0 + 2.9 > H - 3) break;
    add('shelf', 'rect', { x: x0, y: y0, w: len, h: 0.7, rot: 0 }, `Aisle ${i + 1}`);
    add('shelf', 'rect', { x: x0, y: y0 + 2.2, w: len, h: 0.7, rot: 0 }, `Aisle ${i + 1}`);
    add('aisle', 'polyline', [[x0, y0 + 1.45], [x0 + len, y0 + 1.45]], `Aisle ${i + 1}`);
  }
  return els;
}

export default function EditorPage({ tryMode = false, session }: { tryMode?: boolean; session?: LocalSession } = {}) {
  const { storeId } = useParams<{ storeId: string }>();
  const navigate = useNavigate();
  const contextApi = useContext(EditorApiContext);
  const apix = session ?? contextApi;

  // the caller's seat at this store — owner via stores.owner_id (and the
  // whole /try sandbox), else the role /full reports. Everything editable
  // below keys off it: the servers enforce the same split.
  const [myRole, setMyRole] = useState<MemberRole>('owner');
  const canMap = canEditMap(myRole);
  const canCatalog = canEditCatalog(myRole);
  const canSettings = canManageSettings(myRole);
  const [store, setStore] = useState<Store | null>(null);
  const [floors, setFloors] = useState<Floor[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [elements, setElements] = useState<MapElement[]>([]);

  const [activeFloorId, setActiveFloorId] = useState<string>('');
  const floor = floors.find((f) => f.id === activeFloorId) ?? floors[0] ?? null;
  const floorElements = useMemo(() => elements.filter((e) => e.floor_id === floor?.id), [elements, floor?.id]);

  // ---- the pins and the write-back (see editor/usePinStore, editor/useAutosave) ----
  const pinStore = usePinStore({ apix, floor, floorElements });
  const {
    locations, setLocations, ownerOf, stampOwner, deriveOwners, metaOwnerOf, settleGroupFlags,
    schedulePinSaves, pinSaveFrom, movePin, setPinSize,
  } = pinStore;
  const { saveState, saveNow, markDirty } = useAutosave({ apix, floor, floorElements });
  const [tool, setTool] = useState<EditorTool>('select');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [viewport, setViewport] = useState<Viewport>({ scale: 20, tx: 0, ty: 0 });
  const [fitSignal, setFitSignal] = useState(0);
  const [zoomCmd, setZoomCmd] = useState({ k: 1, seq: 0 });
  const { sideTab, setSideTab, sideOpen, autoShowPanel, switchSide, showTab, pullOutFor } = useSidePanel();
  // "Add as item" from the Store tab's analytics hands a name to the product
  // form; the counter makes a repeated click on the same query re-open the form
  const [newProductName, setNewProductName] = useState<{ name: string; n: number } | null>(null);
  const [pickFilter, setPickFilter] = useState<'all' | 'products'>('all');
  const [flashProductId, setFlashProductId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState('');
  // 3D edit view: same elements/selection/undo pipeline, different viewport.
  // The editor always opens in 2D — that's where objects are placed.
  const [view3d, setView3d] = useState(false);
  // WebGL could not be had on this device (none is given, or the GPU took its
  // context back): the 3D view gives way to the 2D editor, and says why
  const [glFailed, setGlFailed] = useState(false);
  // 3D transform mode: rotate/resize the selected fixture from the card
  // (dragging in 3D keeps its move behaviour)
  const [transform3d, setTransform3d] = useState(false);
  const [cam3d, setCam3d] = useState<Camera3D | null>(null);
  const [focus3d, setFocus3d] = useState<{ id: string; seq: number } | null>(null);
  const [showControls, setShowControls] = useState(false);
  // the 3D camera pad starts hidden behind the struck-through camera toggle
  const [camPadOpen, setCamPadOpen] = useState(false);
  // onboarding tour + glossary; the tour offers itself once per device
  const [exportOpen, setExportOpen] = useState(false);
  const [hideLabels, setHideLabels] = useState(false);
  // lock toggle: items unselectable/unmovable so the map can be panned freely
  const [locked, setLocked] = useState(false);
  // map right-click menu
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(() => {
    try {
      return localStorage.getItem('storemap.tour.seen') !== '1';
    } catch {
      return false;
    }
  });
  const dragOrig3d = useRef<MapElement | null>(null);
  // gesture-start snapshot: containment for pin-follow is evaluated against
  // where the shelf was when the gesture BEGAN, so a shelf dragged across other
  // shelves can't Hoover up their products
  const pinGestureBase = useRef<MapElement[] | null>(null);
  const { resolved } = useTheme();
  const sceneTheme = resolved === 'dark' ? DARK_THEME : MODERN_THEME;
  const [shelfPreviewId, setShelfPreviewId] = useState<string | null>(null);
  /** shelf whose "＋ Add item" picker is open (renders in front of the planogram modal) */
  const [itemPickerFor, setItemPickerFor] = useState<string | null>(null);
  // a product pin selected on the map — shows the pin card (size + planogram)
  // in the side panel's Map tab
  const [selectedPinProductId, setSelectedPinProductId] = useState<string | null>(null);
  // the Products tab filters to the selected pin's group until cleared —
  // selecting another pin re-arms it
  const [productsGroupOpen, setProductsGroupOpen] = useState(true);
  const selectPin = (productId: string) => {
    setFlashProductId(productId);
    setSelectedPinProductId(productId);
    setProductsGroupOpen(true);
    setSelectedId(null); // the pin card wins over any selected fixture
  };
  // shelves mid-gesture: their owned pins hide while the shelf moves and
  // reappear (re-homed) when the gesture ends — no pins floating mid-drag
  const [movingShelfIds, setMovingShelfIds] = useState<Set<string>>(new Set());

  const history = useRef<{
    past: { els: MapElement[]; pins: ProductLocation[]; label: string }[];
    future: { els: MapElement[]; pins: ProductLocation[]; label: string }[];
  }>({
    past: [],
    future: [],
  });
  const [historyLen, setHistoryLen] = useState({ past: 0, future: 0 });
  const [undoLabel, setUndoLabel] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bgOpacity, setBgOpacity] = useState(0.95);

  // ---- load ----
  useEffect(() => {
    const load = session ? session.storeFull() : storeId ? api.storeFull(storeId) : null;
    if (!load) return;
    load
      .then((data) => {
        setMyRole(data.role ?? 'owner');
        setStore(data.store);
        setFloors(data.floors);
        setCategories(data.categories);
        setProducts(data.products);
        setLocations(data.locations);
        setElements(data.elements.map(parseElement));
        setActiveFloorId(data.floors[0]?.id ?? '');
        deriveOwners(data.locations, data.elements.map(parseElement));
      })
      .catch((e) => setLoadError(e.message || 'Failed to load store'));
  }, [storeId, session, deriveOwners, setLocations]);

  const pins = useMemo(
    () =>
      locations
        .map((location) => {
          const product = products.find((p) => p.id === location.product_id);
          return product ? { location, product } : null;
        })
        .filter(Boolean) as { location: ProductLocation; product: Product }[],
    [locations, products]
  );

  // which group (shelf label) an item lives in — its group pin's owning shelf
  const groupLabelOfProduct = useCallback(
    (productId: string): string | null => {
      const locs = locations.filter((l) => l.product_id === productId && l.floor_id === floor?.id);
      const pin = locs.find((l) => {
        return !metaOf(l).groupOnly;
      }) ?? locs[0];
      if (!pin) return null;
      const shelfId = ownerOf(pin);
      return groupDisplayName(floorElements.find((e) => e.id === shelfId));
    },
    [locations, floor?.id, floorElements, ownerOf]
  );
  // pins the map renders: owned pins of a shelf mid-gesture are hidden until
  // the move settles (they jump with the shelf at release)
  const visibleFloorPins = useMemo(
    () =>
      movingShelfIds.size
        ? pins.filter((p) => p.location.floor_id === floor?.id && !movingShelfIds.has(ownerOf(p.location) ?? ''))
        : pins.filter((p) => p.location.floor_id === floor?.id),
    [pins, floor?.id, movingShelfIds, ownerOf]
  );

  // ---- items / groups visibility ----
  // Groups view is THE view: every shelf group shows ONE titled pin on the
  // map (its groupPin facing) and the items live only inside the group's
  // planogram — items are never individually editable map objects.
  const showItems = false;

  // ---- preview mode: the real shopper view on this map ----
  const [preview, setPreview] = useState(false);
  // mobile: the map tools (duplicate / re-center / edit) start hidden
  const [mapToolsOpen, setMapToolsOpen] = useState(false);
  // the planogram editor's "Edit item" — opens the same product menu as the Items tab
  const [planogramEditProduct, setPlanogramEditProduct] = useState<Product | null>(null);
  const togglePreview = () => {
    setPreview((v) => {
      if (!v) {
        // entering preview closes every editing surface — the shopper view
        // (ViewerPage) takes over the whole workspace
        setSelectedId(null);
        setSelectedIds(new Set());
        setSelectedPinProductId(null);
        setTool('select');
        setGroupCreatorFor(null);
        setItemPickerFor(null);
        setNewItemAt(null);
        setShelfPreviewId(null);
        setCtxMenu(null);
      }
      return !v;
    });
  };

  /** The transfer bundle: the sandbox writes its own file; a signed-in store
   *  downloads through the API. (This used to call the sandbox alone, so the
   *  button did nothing for a signed-in owner.) */
  const exportMap = async () => {
    setExportOpen(false);
    if (session) {
      session.exportDownload();
      return;
    }
    if (!store) return;
    try {
      await api.exportStore(store.id, store.slug);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Export failed');
    }
  };
  /** Importing: the sandbox is replaced by the bundle; a signed-in account
   *  gets it back as a NEW draft store (the server never merges into an
   *  existing one) and the editor moves to it. */
  const importMap = (file: File) => {
    if (session) {
      file
        .text()
        .then((t) => {
          const b = JSON.parse(t) as Parameters<LocalSession['importBundle']>[0] & { format?: string };
          if (b?.format !== 'storemap.export/1') {
            throw new Error('That file is not a storemap export bundle');
          }
          session.importBundle(b);
          window.location.reload(); // the editor re-reads the sandbox on boot
        })
        .catch((err) => alert(err instanceof Error ? err.message : 'Import failed'));
      return;
    }
    api.importStore(file)
      .then(({ store: created }) => navigate(`/dashboard/stores/${created.id}`))
      .catch((err) => alert(err instanceof Error ? err.message : 'Import failed'));
  };

  // ---- element mutations + history ----
  const changeElements = useCallback(
    (nextFloorEls: MapElement[], mode: 'begin' | 'live' | 'push', label = 'edit') => {
      if (!floor) return;
      // gesture-start snapshot: while a drag streams 'live' frames the shelf
      // moves ALONE — pins are re-homed exactly once, when the gesture ends
      // ('push'), against the shelf's footprint at the gesture start. Moving
      // them per frame left pins behind: after the first frame they sat
      // outside the starting footprint and stopped following.
      if (mode === 'begin' && pinGestureBase.current === null) pinGestureBase.current = elements;
      const base = pinGestureBase.current;
      if (mode === 'push') {
        setMovingShelfIds(new Set());
      } else if (base) {
        const baseById = new Map(base.map((e) => [e.id, e]));
        const changed = new Set<string>();
        for (const el of nextFloorEls) {
          const b = baseById.get(el.id);
          if (!b || el.type !== 'shelf' || !isRectElement(el) || !isRectElement(b)) continue;
          const bg = b.geom;
          const ng = el.geom;
          if (
            bg.x !== ng.x || bg.y !== ng.y || bg.w !== ng.w || bg.h !== ng.h ||
            (bg.rot ?? 0) !== (ng.rot ?? 0)
          ) {
            changed.add(el.id);
          }
        }
        setMovingShelfIds(changed);
      }
      const pinFollows: { location: ProductLocation; x: number; y: number }[] = [];
      if (mode === 'push') {
        // no gesture (delete/add/panel edit): "before" is the current state
        const baseEls = base ?? elements;
        const baseById = new Map(baseEls.map((e) => [e.id, e]));
        // a shelf dropped onto another shelf does NOT merge groups — its pins
        // keep their own group and just follow the shelf. Moving an item
        // between groups is a deliberate per-item drag onto the other shelf.
        for (const el of nextFloorEls) {
          const start = baseById.get(el.id);
          if (!start || start.type !== 'shelf' || el.type !== 'shelf') continue;
          if (start.shape !== 'rect' || el.shape !== 'rect') continue;
          const bg = start.geom;
          const ng = el.geom;
          const dxT = ng.x - bg.x;
          const dyT = ng.y - bg.y;
          const dRot = (ng.rot ?? 0) - (bg.rot ?? 0);
          if (!dxT && !dyT && !dRot) continue;
          const bcx = bg.x + bg.w / 2;
          const bcy = bg.y + bg.h / 2;
          const ncx = ng.x + ng.w / 2;
          const ncy = ng.y + ng.h / 2;
          const a = (dRot * Math.PI) / 180;
          const cos = Math.cos(a);
          const sin = Math.sin(a);
          for (const loc of locations) {
            if (loc.floor_id !== floor.id) continue;
            // OWNED pins only — the ones the user put on this shelf. No
            // geometric containment: a shelf can never pick up (or drop)
            // items just by being moved around.
            if (ownerOf(loc) !== el.id) continue;
            const lx = loc.x - bcx;
            const ly = loc.y - bcy;
            // total gesture transform: rotate about the start center, then shift
            const nx = ncx + lx * cos - ly * sin;
            const ny = ncy + lx * sin + ly * cos;
            pinFollows.push({ location: loc, x: Math.round(nx * 100) / 100, y: Math.round(ny * 100) / 100 });
          }
        }
      }
      const before = (base ?? elements).filter((e) => e.floor_id === floor.id);
      if (mode === 'push') {
        // one history entry per gesture, captured from its start (pins included,
        // so undoing a shelf move brings its products back with it)
        history.current.past.push({ els: before, pins: locations, label });
        if (history.current.past.length > HISTORY_CAP) history.current.past.shift();
        if (tryMode) session?.logAction(label);
        history.current.future = [];
        setHistoryLen({ past: history.current.past.length, future: 0 });
        setUndoLabel(label);
        // the gesture is settled — the next push starts from a fresh baseline
        pinGestureBase.current = null;
      }
      const others = elements.filter((e) => e.floor_id !== floor.id);
      setElements([...others, ...nextFloorEls]);
      if (pinFollows.length) {
        const movedIds = new Set(pinFollows.map((f) => f.location.id));
        const posById = new Map(pinFollows.map((f) => [f.location.id, f]));
        setLocations((prev) => prev.map((l) => (movedIds.has(l.id) ? { ...l, x: posById.get(l.id)!.x, y: posById.get(l.id)!.y } : l)));
        schedulePinSaves(
          pinFollows.map((f) => pinSaveFrom(f.location, f.x, f.y))
        );
      }
      markDirty();
    },
    [elements, floor, locations, schedulePinSaves, pinSaveFrom, ownerOf, setLocations, markDirty, tryMode, session]
  );

  // ---- products onto the map, and the planogram of the shelf being edited ----
  const shelfPreview = shelfPreviewId ? elements.find((e) => e.id === shelfPreviewId) ?? null : null;
  const {
    placeProductId, setPlaceProductId, pinQueue, setPinQueue, newItemAt, setNewItemAt,
    addMode, setAddMode, groupCreatorFor, setGroupCreatorFor, hintFlash,
    placeProduct, createGroupOnShelf, addExistingToShelf, openNewItemFor,
  } = useProductPlacement({
    apix, session, tryMode, store, floor, floorElements, products, categories, setProducts,
    changeElements, setTool, selectPin, pins: pinStore,
  });
  const { moveFacing, addFacingCopy, removeFacing, resizeShelfArea, setShelfRowH, changeShelfRows, setPlanogramView } = usePlanogramEditor({
    apix, floor, floorElements, changeElements, shelfPreview, pins: pinStore, selectedPinProductId, setSelectedPinProductId,
  });

  // 3D drag: deltas are relative to the drag start, applied to the element as
  // it was when the gesture began (same contract as MapCanvas's move gesture).
  // changeElements expects ONLY the current floor's elements — mapping over the
  // full multi-floor array would duplicate every other floor once per frame.
  const dragElement3d = useCallback(
    (id: string, dx: number, dy: number, phase: 'begin' | 'live' | 'push') => {
      if (phase === 'begin') {
        dragOrig3d.current = floorElements.find((e) => e.id === id) ?? null;
      }
      const orig = dragOrig3d.current;
      if (!orig || orig.id !== id) return;
      changeElements(
        floorElements.map((e) => (e.id === id ? translateElement(orig, dx, dy) : e)),
        phase,
        'move'
      );
    },
    [floorElements, changeElements]
  );

  const switchView3d = useCallback((v: boolean) => {
    setView3d(v);
    if (v) setTool('select'); // drawing stays 2D-only
  }, []);

  const closeTour = useCallback(() => {
    setTourOpen(false);
    try {
      localStorage.setItem('storemap.tour.seen', '1');
    } catch {
      /* private mode */
    }
  }, []);

  const tourSteps = useMemo(
    () => buildTourSteps({ tryMode, openPanel: pullOutFor, enter3d: () => switchView3d(true) }),
    [tryMode, pullOutFor, switchView3d]
  );
  // a selection made anywhere (outline, panel, 3D click) aims the 3D camera —
  // except programmatic picks like Duplicate, which must not move the camera
  const skipFocus = useRef(false);
  useEffect(() => {
    if (!selectedId) return;
    if (skipFocus.current) { skipFocus.current = false; return; }
    setFocus3d((f) => ({ id: selectedId, seq: (f?.seq ?? 0) + 1 }));
  }, [selectedId]);

  const addElement = useCallback(
    (el: MapElement) => {
      changeElements([...floorElements, el], 'push');
    },
    [changeElements, floorElements]
  );

  const undo = useCallback(() => {
    const h = history.current;
    const entry = h.past.pop();
    if (!entry || !floor) return;
    const prev = entry.els;
    h.future.push({ els: floorElements, pins: locations, label: entry.label });
    if (h.future.length > HISTORY_CAP) h.future.shift();
    setUndoLabel(h.past[h.past.length - 1]?.label ?? '');
    const nextEls = [...elements.filter((e) => e.floor_id !== floor.id), ...prev];
    // pins created after the gesture snapshot were never part of it — keep
    // them (they were only dropped locally, never deleted server-side)
    const snapIds = new Set(entry.pins.map((p) => p.id));
    const restored = [...entry.pins, ...locations.filter((l) => !snapIds.has(l.id))];
    setElements(nextEls);
    setLocations(restored);
    // ownership follows the restored pins — the live map still holds the
    // post-gesture owners
    deriveOwners(restored, nextEls);
    setHistoryLen({ past: h.past.length, future: h.future.length });
    // persist the restored positions (only pins that actually changed)
    const curById = new Map(locations.map((l) => [l.id, l]));
    schedulePinSaves(
      entry.pins
        .filter((pl) => {
          const cur = curById.get(pl.id);
          return !cur || Math.abs(cur.x - pl.x) > 0.001 || Math.abs(cur.y - pl.y) > 0.001;
        })
        .map((pl) => pinSaveFrom(pl, pl.x, pl.y, metaOwnerOf(pl) ?? undefined))
    );
    markDirty();
    setSelectedId(null);
  }, [elements, floor, floorElements, locations, setLocations, schedulePinSaves, deriveOwners, metaOwnerOf, pinSaveFrom, markDirty]);

  const redo = useCallback(() => {
    const h = history.current;
    const entry = h.future.pop();
    if (!entry || !floor) return;
    const next = entry.els;
    h.past.push({ els: floorElements, pins: locations, label: entry.label });
    if (h.past.length > HISTORY_CAP) h.past.shift();
    setUndoLabel(entry.label);
    const nextEls = [...elements.filter((e) => e.floor_id !== floor.id), ...next];
    const snapIds = new Set(entry.pins.map((p) => p.id));
    const restored = [...entry.pins, ...locations.filter((l) => !snapIds.has(l.id))];
    setElements(nextEls);
    setLocations(restored);
    deriveOwners(restored, nextEls);
    setHistoryLen({ past: h.past.length, future: h.future.length });
    const curById = new Map(locations.map((l) => [l.id, l]));
    schedulePinSaves(
      entry.pins
        .filter((pl) => {
          const cur = curById.get(pl.id);
          return !cur || Math.abs(cur.x - pl.x) > 0.001 || Math.abs(cur.y - pl.y) > 0.001;
        })
        .map((pl) => pinSaveFrom(pl, pl.x, pl.y, metaOwnerOf(pl) ?? undefined))
    );
    markDirty();
  }, [elements, floor, floorElements, locations, setLocations, schedulePinSaves, deriveOwners, metaOwnerOf, pinSaveFrom, markDirty]);

  // Ctrl/Cmd+Z undo, Ctrl+Shift+Z redo, Escape cancels product placement.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target instanceof HTMLInputElement) || (e.target instanceof HTMLTextAreaElement) || (e.target instanceof HTMLSelectElement)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (e.key === 'Escape' && placeProductId) {
        setPlaceProductId(null);
        setTool('select');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo, placeProductId, setPlaceProductId]);

  /** One camera-pad tap = one smooth glide (~0.45 s). onMove arrives per frame
   *  with an eased progress chunk (sums to 1 over the tap): a pan covers ~18%
   *  of the current view, a zoom step is ×0.78 in or out. */
  const cam3dMove = (dirX: number, dirY: number, zoom: number, dt: number) => {
    if (!floor) return;
    setCam3d((c) => {
      const base = c ?? fitCamera(floor); // adopt Map3D's default view on first move
      const next = { ...base };
      if (zoom) next.dist = Math.min(DIST_MAX, Math.max(DIST_MIN, next.dist * Math.exp(-0.25 * zoom * dt)));
      if (dirX || dirY) {
        const step = next.dist * 0.18 * dt;
        const rx = Math.cos(next.yaw);
        const ry = -Math.sin(next.yaw); // screen-right on the ground
        const ux = Math.sin(next.yaw);
        const uy = Math.cos(next.yaw); // screen-up on the ground
        // up/down follow the content (map-drag feel): the target moves TOWARD the
        // viewer for ▲ so the scene itself slides up
        next.tx = next.tx + (rx * dirX - ux * dirY) * step;
        next.ty = next.ty + (ry * dirX - uy * dirY) * step;
      }
      return next;
    });
  };

  const switchFloor = async (id: string) => {
    await saveNow();
    setActiveFloorId(id);
    setSelectedId(null);
    history.current = { past: [], future: [] };
    setHistoryLen({ past: 0, future: 0 });
    setFitSignal((n) => n + 1);
  };

  /** B3: align / distribute the multi-selection (one undo step). */
  const alignSelection = (mode: 'left' | 'cx' | 'right' | 'dist') => {
    const picked = floorElements.filter((e) => selectedIds.has(e.id));
    if (picked.length < 2) return;
    const rectOf = (el: MapElement) => {
      const bb = bboxOf(elementPoints(el));
      return { minX: bb.minX, maxX: bb.maxX, cx: (bb.minX + bb.maxX) / 2, w: bb.maxX - bb.minX };
    };
    const boxes = picked.map((el) => ({ el, ...rectOf(el) }));
    const next = new Map<string, MapElement>();
    if (mode === 'left') {
      const target = Math.min(...boxes.map((b) => b.minX));
      boxes.forEach((b) => next.set(b.el.id, translateElement(b.el, target - b.minX, 0)));
    } else if (mode === 'right') {
      const target = Math.max(...boxes.map((b) => b.maxX));
      boxes.forEach((b) => next.set(b.el.id, translateElement(b.el, target - b.maxX, 0)));
    } else if (mode === 'cx') {
      const target = boxes.reduce((a, b) => a + b.cx, 0) / boxes.length;
      boxes.forEach((b) => next.set(b.el.id, translateElement(b.el, target - b.cx, 0)));
    } else {
      // horizontal distribute: even gaps between left edges across [min,max]
      const sorted = [...boxes].sort((a, b) => a.minX - b.minX);
      const first = sorted[0];
      const last = sorted[sorted.length - 1];
      const span = last.minX - first.minX;
      sorted.forEach((b, i) => {
        const want = first.minX + (span * i) / (sorted.length - 1);
        next.set(b.el.id, translateElement(b.el, want - b.minX, 0));
      });
    }
    changeElements(
      floorElements.map((el) => next.get(el.id) ?? el),
      'push',
      mode === 'dist' ? 'distribute' : `align ${mode}`
    );
  };

  /** Rename a group: the group's own display name (meta.groupName), defined
   *  independently of the shelf's label — renaming one never renames the
   *  other. */
  const renameGroup = (shelfId: string, name: string) => {
    changeElements(
      floorElements.map((el) =>
        el.id === shelfId
          ? { ...el, meta: JSON.stringify({ ...metaOf(el), groupName: name.slice(0, 80) }) }
          : el
      ),
      'push',
      'rename group'
    );
  };

  // the editor's live map in the shape the shopper view reads — the same
  // rows a visitor would be served, straight from the editing state. (Above
  // the early returns: a hook must run on every render, whatever loads.)
  const previewPayload = useMemo<PublicStorePayload | null>(() => {
    if (!store || !floors.length) return null;
    const { owner_id: _owner, is_public: _public, ...shopperStore } = store;
    return {
      store: shopperStore,
      floors,
      elements: elements.map(elementToRow),
      categories,
      products,
      locations,
    };
  }, [store, floors, elements, categories, products, locations]);
  if (loadError) {
    return (
      <main className="container">
        <div className="empty-state card">
          <h3>Could not open this store</h3>
          <p>{loadError}</p>
          <Link className="btn" to="/dashboard">Back to dashboard</Link>
        </div>
      </main>
    );
  }
  if (!store || !floor) {
    return <main className="container"><p className="muted">Loading editor…</p></main>;
  }

  // Preview IS the store view: the real shopper screen (store bar, search
  // with photos, routes, tap-a-shelf planograms) on the map as it stands
  // right now — not a stripped-down copy of the editor map.
  if (preview && previewPayload) {
    return (
      <EditorApiContext.Provider value={apix}>
        <div className="editor">
          <div className="editor-top">
            <span className="store-name">{store.name}</span>
            <span className="muted preview-note">Preview — this is exactly what shoppers see. Editing is paused until you go back.</span>
          </div>
          <div className="editor-body is-preview">
            <div className="viewer-preview">
              <ViewerPage preview={{ payload: previewPayload, onExit: () => setPreview(false) }} />
            </div>
          </div>
        </div>
      </EditorApiContext.Provider>
    );
  }

  const selected = elements.find((e) => e.id === selectedId) ?? null;
  const placing = placeProductId ? products.find((p) => p.id === placeProductId) : null;
  // the pin selected on the map (this floor's pin for that product) + its shelf
  // a product's map pin is its GROUP pin (Length = the group's length) —
  // planogram-only facings (groupOnly) never represent it on the map
  const selectedPin = selectedPinProductId && floor
    ? locations
        .filter((l) => l.product_id === selectedPinProductId && l.floor_id === floor.id)
        .find((l) => {
        return !metaOf(l).groupOnly;
        }) ?? null
    : null;
  const selectedPinShelf = selectedPin && ownerOf(selectedPin)
    ? floorElements.find((e) => e.id === ownerOf(selectedPin)) ?? null
    : null;
  // the selected pin's group: everything pinned to the same shelf, deduped
  // per product (copies collapse into one chip with a ×count)
  const selectedPinGroupAll = selectedPin && selectedPinShelf && floor
    ? locations.filter((l) => l.floor_id === floor.id && ownerOf(l) === selectedPinShelf.id)
    : [];
  const groupFacings = selectedPinGroupAll.length;
  const groupChips = (() => {
    const counts = new Map<string, number>();
    for (const l of selectedPinGroupAll) counts.set(l.product_id, (counts.get(l.product_id) ?? 0) + 1);
    return [...counts.entries()]
      .map(([pid, facings]) => ({ product: products.find((p) => p.id === pid), facings }))
      .filter((c): c is { product: Product; facings: number } => !!c.product);
  })();

  return (
    <EditorApiContext.Provider value={apix}>
    <div className="editor">
      <div className="editor-top">
        <span className="store-name">
          {store.name}
          {tryMode && <span className="try-chip" title="No account — your map is saved on this device only">sandbox</span>}
        </span>
        <div className="floor-tabs">
          {floors.map((f) => (
            <button key={f.id} className={`floor-tab ${f.id === floor.id ? 'active' : ''}`} onClick={() => switchFloor(f.id)}>
              {f.name}
            </button>
          ))}
          <AddFloorButton storeId={store.id} onCreated={(f) => { setFloors((prev) => [...prev, f]); setActiveFloorId(f.id); }} />
        </div>
        <div className="spacer" style={{ flex: 1 }} />
        <button
          className="btn sm"
          disabled={historyLen.past === 0}
          onClick={undo}
          title={undoLabel ? `Undo: ${undoLabel}` : 'Undo'}
        >
          ↩ Undo{undoLabel && historyLen.past > 0 ? `: ${undoLabel}` : ''}
        </button>
        <button className="btn sm" disabled={historyLen.future === 0} onClick={redo}>↪ Redo</button>
        <button
          className="btn sm map-tools-toggle"
          aria-expanded={mapToolsOpen}
          aria-label={mapToolsOpen ? 'Hide map tools' : 'Show map tools'}
          title={mapToolsOpen ? 'Hide map tools' : 'Show map tools'}
          onClick={() => setMapToolsOpen((v) => !v)}
        >
          <Icon name="tools" />
        </button>
        <div className={`map-tools ${mapToolsOpen ? 'open' : ''}`}>
        <button
          className="btn sm"
          disabled={!selected}
          title="Duplicate the selected element (offset copy)"
          onClick={() => {
            if (!selected) return;
            const copy: MapElement = {
              ...shiftGeom(selected),
              id: crypto.randomUUID(),
              z_index: Math.max(...floorElements.map((e) => e.z_index), 0) + 1,
            };
            changeElements([...floorElements, copy], 'push', 'duplicate');
            skipFocus.current = true; // duplicating must not fly the camera
            setSelectedId(copy.id);
          }}
        >
          ⧉ Duplicate
        </button>
        <button className="btn sm" onClick={() => setFitSignal((n) => n + 1)} title="Re-center the map on screen">⤢ Re center</button>
        <button
          className="btn sm"
          aria-pressed={preview}
          onClick={togglePreview}
          title="Preview — open the real shopper view on this map (search, routes, shelf planograms)"
        >
          {preview ? 'Edit' : '▶ Preview'}
        </button>
        <button className="btn sm" onClick={() => setExportOpen(true)} title="Download this map as a transfer bundle (.json)">⬇ Export</button>

        <label
          className="btn sm"
          title={tryMode ? 'Import a transfer bundle (.json) into this sandbox' : 'Restore a transfer bundle (.json) as a new store'}
        >
          ⬆ Import
          <input
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) importMap(f);
            }}
          />
        </label>
        </div>
        <button className="btn sm" onClick={() => setTourOpen(true)} title="Step-by-step tour of the editor"><Icon name="grad" size={13} /> Tutorial</button>
        <button className="btn sm" onClick={() => setGlossaryOpen(true)} title="What every label means"><Icon name="book" size={13} /> Glossary</button>
        {tryMode ? (
          <span className="muted" style={{ fontSize: 12, alignSelf: 'center' }}>sandbox</span>
        ) : (
          <SaveBadge state={saveState} onRetry={markDirty} />
        )}
      </div>

      {exportOpen && (
        <Modal title="Export this map?" onClose={() => setExportOpen(false)}>
          <p className="muted" style={{ marginTop: -6 }}>
            This downloads <b>{store.name}</b> as a transfer bundle (.json). Import it on any other
            device or instance to restore or move the map.
          </p>
          <div className="modal-actions">
            <button className="btn" onClick={() => setExportOpen(false)}>Cancel</button>
            <button className="btn primary" onClick={exportMap}>
              ⬇ Download export
            </button>
          </div>
        </Modal>
      )}
      {ctxMenu && (
        <>
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 90 }}
            onPointerDown={() => setCtxMenu(null)}
            onContextMenu={(e) => { e.preventDefault(); setCtxMenu(null); }}
          />
          <div className="map-ctx-menu" style={{ left: ctxMenu.x, top: ctxMenu.y }} role="menu">
            <button
              role="menuitem"
              onClick={() => {
                setLocked((v) => !v);
                setCtxMenu(null);
              }}
            >
              {locked ? '🔓 Unlock' : '🔒 Lock'}
            </button>
          </div>
        </>
      )}
      {tourOpen && <EditorTour steps={tourSteps} onClose={closeTour} />}
      {glossaryOpen && <GlossaryModal onClose={() => setGlossaryOpen(false)} />}

      <div className={`editor-body ${sideOpen ? "side-open" : "side-closed"}`}>
        <div className="map-wrap">
          {view3d ? (
            <Map3D
              floor={floor}
              elements={floorElements}
              pins={visibleFloorPins}
              stockPins={visibleFloorPins}
              showItems={showItems}
              pickFilter={pickFilter}
              camera={cam3d}
              onCamera={setCam3d}
              edit={!preview}
              grid={0.25}
              onUnavailable={() => {
                switchView3d(false);
                setGlFailed(true);
              }}
              selectedId={selectedId}
              onSelectElement={(id) => {
                setSelectedId(id);
                if (id) autoShowPanel();
                if (selectedIds.size) setSelectedIds(new Set());
              }}
              onElementDrag={dragElement3d}
              onElementsChange={changeElements}
              onPinClick={(productId) => {
                selectPin(productId);
                setSelectedId(null);
                showTab('map');
              }}
              focusElement={focus3d}
              fitSignal={fitSignal}
              zoomCommand={zoomCmd}
              theme={sceneTheme}
              locked={locked}
            />
          ) : (
            <MapCanvas
              floor={floor}
              elements={floorElements}
              pins={visibleFloorPins}
              showLabels={!hideLabels}
              showItems={showItems}
              showDepartments={!hideLabels}
              locked={locked}
              edit={!preview}
              grid={0.25}
              tool={tool}
              onMapContextMenu={(client) => setCtxMenu({ x: client.x, y: client.y })}
              viewport={viewport}
              onViewport={setViewport}
              selectedId={selectedId}
              onSelect={(id) => {
                setSelectedId(id);
                if (id) { setSelectedPinProductId(null); autoShowPanel(); }
                if (selectedIds.size) setSelectedIds(new Set());
              }}
              onElementsChange={changeElements}
              onAddElement={addElement}
              onPlaceProduct={placeProduct}
              placeMode={addMode}
              ownerOfPin={(locId) => {
                const loc = locations.find((l) => l.id === locId);
                return loc ? ownerOf(loc) : null;
              }}
              selectedIds={selectedIds}
              onMultiSelect={(ids) => {
                setSelectedIds(ids);
                if (ids.size === 1) setSelectedId([...ids][0]);
                if (ids.size === 0) setSelectedId(null);
              }}
              bgOpacity={bgOpacity}
              pickFilter={pickFilter}
              onPinMove={movePin}
              onPinSelect={(productId) => {
                selectPin(productId);
                setSelectedId(null);
                showTab('map');
              }}
              fitSignal={fitSignal}
              zoomCommand={zoomCmd}
            />
          )}
          {/* editing tools as a left icon rail: add-tools, delete, pick filter.
              In 3D only selection works — placement tools are 2D and hide. */}
          <div className="tool-rail" role="toolbar" aria-label="Map editing tools">
            {toolsFor(store).filter((t) => (!view3d || t.id === 'select') && (canMap || t.id === 'select')).map((t) => (
              <button
                key={t.id}
                className={`tool-btn ${tool === t.id ? 'active' : ''}`}
                onClick={() => { setTool(t.id); setSelectedId(t.id === 'select' ? selectedId : null); }}
                aria-label={t.id === 'product' ? `Add item group — click a ${tv(store, 'shelf').toLowerCase()} to add it, or switch to Single for one item` : t.label}
                data-tip={t.id === 'product' ? 'Add item group (toggle Group/Single next to 2D/3D)' : t.label}
              >
                <RailIcon id={t.id} />
              </button>
            ))}
            {view3d && (
              <button
                className={`tool-btn ${transform3d ? 'active' : ''}`}
                aria-pressed={transform3d}
                disabled={!selected}
                aria-label="Transform — rotate and resize the selected fixture"
                data-tip="Transform: rotate & resize selection"
                onClick={() => setTransform3d((v) => !v)}
              >
                <span aria-hidden>⤢</span>
              </button>
            )}
            <span className="rail-sep" aria-hidden />
            <button
              className="tool-btn danger"
              disabled={!selected}
              aria-label="Delete the selected element"
              data-tip="Delete selected"
              onClick={() => {
                if (!selected) return;
                changeElements(floorElements.filter((e) => e.id !== selected.id), 'push');
                setSelectedId(null);
              }}
            >
              <Icon name="trash" />
            </button>
            <button
              className={`tool-btn ${hideLabels ? 'active' : ''}`}
              aria-pressed={hideLabels}
              aria-label={hideLabels ? 'Show labels' : 'Hide labels'}
              data-tip={hideLabels ? 'Show labels' : 'Hide labels'}
              onClick={() => setHideLabels((v) => !v)}
            >
              <Icon name="label" />
            </button>
            <button
              className={`tool-btn ${locked ? 'active' : ''}`}
              aria-pressed={locked}
              aria-label={locked ? 'Unlock' : 'Lock'}
              data-tip={locked ? 'Unlock' : 'Lock — pan only'}
              onClick={() => setLocked((v) => !v)}
            >
              <Icon name={locked ? 'lock' : 'unlock'} />
            </button>
            {tool === 'select' && (
              <>
                <button
                  className={`tool-btn ${pickFilter === 'all' ? 'active' : ''}`}
                  onClick={() => setPickFilter('all')}
                  aria-label="Select structures"
                  data-tip="Select: Structures"
                >
                  <span aria-hidden>▦</span>
                </button>
                <button
                  className={`tool-btn ${pickFilter === 'products' ? 'active' : ''}`}
                  onClick={() => setPickFilter('products')}
                  aria-label="Select items"
                  data-tip="Select: Items"
                >
                  <span aria-hidden>◉</span>
                </button>
              </>
            )}
          </div>
          {/* the 2D hint hides in 3D — the centered 3D hint takes over, so the
              two never overlap */}
          {!placing && !view3d && <div className="tool-hint">{TOOL_HINTS[tool]}</div>}

          {/* pull-out handle for the side panel */}
          <button
            className={`side-handle ${sideOpen ? 'open' : ''}`}
            onClick={() => switchSide(!sideOpen)}
            aria-expanded={sideOpen}
            aria-label={sideOpen ? 'Hide the side panel' : 'Show the side panel'}
            title={sideOpen ? 'Hide panel' : 'Show panel'}
          >
            {sideOpen ? 'close »' : '« panel'}
          </button>
          {view3d && floor && (camPadOpen ? (
            <CameraPad onMove={cam3dMove} onClose={() => setCamPadOpen(false)} />
          ) : (
            <CameraToggle onOpen={() => setCamPadOpen(true)} />
          ))}
          <ZoomPad onZoom={(dir) => setZoomCmd((z) => ({ k: dir > 0 ? 1.3 : 0.77, seq: z.seq + 1 }))} />
          <button
            className="btn controls-btn"
            onClick={() => setShowControls((v) => !v)}
            title="Show controls"
          >
            ⌨ Controls
          </button>
          {showControls && (
            <div className="controls-card card" role="dialog" aria-label="Editor controls">
              <div className="row-between" style={{ marginBottom: 6 }}>
                <b>{view3d ? '3D controls' : '2D controls'}</b>
                <button className="route-badge-x" onClick={() => setShowControls(false)} aria-label="Close controls">✕</button>
              </div>
              {(view3d
                ? [
                    ['Click fixture', 'select it (outline + panel)'],
                    ['Drag fixture', 'move on the floor (snapped)'],
                    ['Drag empty space', 'orbit'],
                    ['Middle mouse drag', 'pan the camera'],
                    ['Wheel / pinch', 'zoom'],
                    ['R · Del · arrows', 'rotate · delete · nudge'],
                    ['Esc', 'deselect'],
                  ]
                : [
                    ['Tool + drag', 'draw shelves, walls, zones…'],
                    ['Click element', 'select; drag to move; handles resize'],
                    ['Round handle / R / panel', 'rotate (Shift = 15° snap)'],
                    ['Click a product pin', 'select the product'],
                    ['Del · arrows', 'delete · nudge (Shift = 1 m)'],
                    ['Cmd/Ctrl+Z', 'undo · Shift+Z redo'],
                    ['Drag empty space', 'pan · wheel zooms'],
                    ['Shift-click', 'multi-select'],
                  ]
              ).map(([k, d]) => (
                <div className="controls-row" key={k}>
                  <code>{k}</code>
                  <span>{d}</span>
                </div>
              ))}
            </div>
          )}
          <div className="view-toggle" style={{ position: 'absolute', top: 10, left: 12, zIndex: 5, boxShadow: 'var(--shadow)' }}>
            <button className={!view3d ? 'active' : ''} aria-pressed={!view3d} onClick={() => switchView3d(false)} title="2D editor">
              2D
            </button>
            <button
              className={view3d ? 'active' : ''}
              aria-pressed={view3d}
              disabled={glFailed}
              onClick={() => switchView3d(true)}
              title={glFailed ? "3D editor — this device can't draw it" : '3D editor — click to select, drag to move'}
            >
              3D
            </button>
          </div>
          {glFailed && (
            <div className="tool-hint" role="status" style={{ left: 112, top: 14 }}>
              This device can't draw the 3D view — the map is edited in 2D.
            </div>
          )}
          {/* Add-item-group tool: group-fill vs single-item toggle */}
          {tool === 'product' && !placing && !view3d && (
            <div className="view-toggle" style={{ position: 'absolute', top: 10, left: 180, zIndex: 5, boxShadow: 'var(--shadow)' }} role="group" aria-label="Add item mode">
              <button
                className={addMode === 'group' ? 'active' : ''}
                aria-pressed={addMode === 'group'}
                title="Click a shelf to fill it with a named group of items"
                onClick={() => setAddMode('group')}
              >
                <Icon name="basket" size={13} /> Group
              </button>
              <button
                className={addMode === 'single' ? 'active' : ''}
                aria-pressed={addMode === 'single'}
                title="Click to place one item (works off-shelf too)"
                onClick={() => setAddMode('single')}
              >
                📍 Single
              </button>
            </div>
          )}
          {hintFlash && tool === 'product' && !placing && (
            <div className="map-hint warn-note" style={{ left: '50%', transform: 'translateX(-50%)' }} role="status">
              {hintFlash}
            </div>
          )}
          {view3d && (
            <div className="map-hint" style={{ left: '50%', transform: 'translateX(-50%)' }}>
              Click to select · drag a fixture to move · drag empty space to orbit · middle-drag pans · R rotates · Del deletes
            </div>
          )}
          {/* 3D transform card: rotate & resize the selected fixture (the
              ⤢ rail toggle below Select turns the card on) */}
          {view3d && transform3d && selected?.shape === 'rect' && (() => {
            const g = selected.geom;
            const deg = Math.round(((g.rot % 360) + 360) % 360);
            const setRot = (rot: number) =>
              changeElements(
                floorElements.map((e) => (e.id === selected.id ? withGeom(e, { ...g, rot: ((Math.round(rot) % 360) + 360) % 360 }) : e)),
                'push',
                'rotate'
              );
            const setSize = (w: number, d: number) =>
              changeElements(
                floorElements.map((e) => (e.id === selected.id ? withGeom(e, { x: g.x - (w - g.w) / 2, y: g.y - (d - g.h) / 2, w, h: d, rot: g.rot }) : e)),
                'push',
                'resize'
              );
            return (
              <div
                className="transform-card"
                style={{
                  position: 'absolute', left: 12, bottom: 12, zIndex: 6, minWidth: 230,
                  background: 'var(--card, #fff)', border: '1px solid var(--line)', borderRadius: 12,
                  padding: 12, boxShadow: 'var(--shadow)', display: 'grid', gap: 8,
                }}
              >
                <b style={{ fontSize: 12.5 }}>Transform · {selected.label || selected.type}</b>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                  Rotate
                  <input type="range" min={0} max={359} step={5} value={deg} style={{ flex: 1 }} onChange={(e) => setRot(Number(e.target.value))} />
                  <b style={{ minWidth: 36, textAlign: 'right' }}>{deg}°</b>
                  <button className="btn sm" title="Rotate 90° counter-clockwise" onClick={() => setRot(g.rot - 90)}>↺</button>
                  <button className="btn sm" title="Rotate 90° clockwise" onClick={() => setRot(g.rot + 90)}>↻</button>
                </label>
                <div className="field-row">
                  <Field label="Width (m)">
                    <input className="input" type="number" step={0.25} min={0.2} value={Math.round(g.w * 100) / 100}
                      onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v > 0.1) setSize(v, g.h); }} />
                  </Field>
                  <Field label="Depth (m)">
                    <input className="input" type="number" step={0.25} min={0.2} value={Math.round(g.h * 100) / 100}
                      onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v > 0.1) setSize(g.w, v); }} />
                  </Field>
                </div>
                <span className="muted" style={{ fontSize: 11.5 }}>Dragging still moves the fixture — rotate &amp; resize here.</span>
              </div>
            );
          })()}
          {view3d && tool !== 'select' && (
            <div className="map-hint warn-note" style={{ left: '50%', transform: 'translateX(-50%)', bottom: 48, pointerEvents: 'auto' }}>
              Drawing is 2D-only — switch to 2D to draw.
            </div>
          )}
          {placing && (
            <div className="map-hint" style={{ pointerEvents: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
              📍 Click the map to pin <b>{placing.name}</b>
              {pinQueue.length > 1 && <span className="badge gray">{pinQueue.length - 1} more queued</span>}
              <button
                className="btn sm"
                onClick={() => {
                  setPinQueue([]);
                  setPlaceProductId(null);
                  setTool('select');
                }}
              >
                Cancel
              </button>
            </div>
          )}
          {shelfPreview && (
            <ShelfDetail
              shelf={shelfPreview}
              pins={visibleFloorPins}
              editing
              highlightLocationId={
                selectedPin && ownerOf(selectedPin) === shelfPreview.id ? selectedPin.id : null
              }
              onViewModeChange={setPlanogramView}
              onClose={() => setShelfPreviewId(null)}
              onEditFacing={(locationId, patch) => {
                const loc = locations.find((l) => l.id === locationId);
                if (!loc) return;
                const patchLevel = patch.shelfLevel;
                const patchW = patch.w;
                const patchImgRot = patch.imgRot;
                // optimistic local update, then persist through the pin queue
                setLocations((prev) =>
                  prev.map((l) => {
                    if (l.id !== locationId) return l;
                    const meta: Record<string, unknown> = metaOf(l);
                    if (patchLevel !== undefined) meta.shelf_level = patchLevel;
                    if (patchW !== undefined) meta.w = patchW;
                    if (patchImgRot !== undefined) meta.imgRot = patchImgRot;
                    return { ...l, meta: JSON.stringify(meta) };
                  })
                );
                schedulePinSaves([
                  {
                    productId: loc.product_id,
                    locationId,
                    x: loc.x,
                    y: loc.y,
                    floorId: loc.floor_id,
                    shelfId: ownerOf(loc) ?? undefined,
                    ...(patchLevel !== undefined ? { shelfLevel: patchLevel } : {}),
                    ...(patchW !== undefined ? { facingW: patchW } : {}),
                    ...(patchImgRot !== undefined ? { imgRot: patchImgRot } : {}),
                  },
                ]);
                markDirty();
              }}
              onMoveFacing={moveFacing}
              onAddCopy={addFacingCopy}
              onRemoveFacing={removeFacing}
              onShelfResize={resizeShelfArea}
              onRowHeightChange={setShelfRowH}
              onRowsChange={changeShelfRows}
              onAddItem={() => setItemPickerFor(shelfPreview.id)}
              onEditItem={(productId) => {
                const p = products.find((x) => x.id === productId) ?? null;
                if (p) setPlanogramEditProduct(p);
              }}
            />
          )}
          {planogramEditProduct && (
            <ProductModal
              onCategoryAdded={(c) => setCategories((prev) => (prev.some((x) => x.id === c.id) ? prev : [...prev, c]))}
              storeId={store.id}
              categories={categories}
              product={planogramEditProduct}
              onClose={() => setPlanogramEditProduct(null)}
              onSaved={(p) => {
                setProducts((prev) => prev.map((x) => (x.id === p.id ? p : x)));
                setPlanogramEditProduct(null);
              }}
            />
          )}
          {itemPickerFor && floor && (() => {
            const pickShelf = floorElements.find((e) => e.id === itemPickerFor) ?? null;
            if (!pickShelf) return null;
            return (
              <ShelfItemPicker
                products={products}
                onShelfProductIds={
                  new Set(
                    locations.filter((l) => l.floor_id === floor.id && ownerOf(l) === pickShelf.id).map((l) => l.product_id)
                  )
                }
                onPick={(productId) => {
                  addExistingToShelf(productId, pickShelf);
                  setItemPickerFor(null);
                }}
                onCreateNew={() => {
                  setItemPickerFor(null);
                  openNewItemFor(pickShelf);
                }}
                onClose={() => setItemPickerFor(null)}
              />
            );
          })()}
          {newItemAt && floor && (
            <ProductModal
              onCategoryAdded={(c) => setCategories((prev) => (prev.some((x) => x.id === c.id) ? prev : [...prev, c]))}
              storeId={store.id}
              categories={categories}
              product={null}
              autoPlace={{ floorId: floor.id, x: newItemAt.x, y: newItemAt.y, shelfId: newItemAt.shelfId }}
              onClose={() => setNewItemAt(null)}
              onSaved={(p, placed) => {
                setProducts((prev) => [...prev, p]);
                if (placed) {
                  setLocations((prev) => [...prev, placed]);
                  stampOwner(placed.id, newItemAt.shelfId ?? null);
                  // the modal inserts a plain facing — settle its group role
                  // (the shelf's first facing becomes the group's one pin)
                  settleGroupFlags(placed, newItemAt.shelfId ?? null);
                }
                setNewItemAt(null);
                // land on the new pin: panel shows the item + its group (the
                // created area stays selectable from the outline)
                selectPin(p.id);
                setSelectedId(null);
                setSideTab('map');
              }}
            />
          )}
          {groupCreatorFor && floor && (() => {
            const shelf = floorElements.find((e) => e.id === groupCreatorFor) ?? null;
            if (!shelf) return null;
            return (
              <GroupCreatorModal
                shelfLabel={shelf.label}
                categories={categories}
                products={products}
                shelfProductIds={
                  new Set(
                    locations.filter((l) => l.floor_id === floor.id && ownerOf(l) === shelf.id).map((l) => l.product_id)
                  )
                }
                onCreate={(name, items) => createGroupOnShelf(shelf, name, items)}
                onClose={() => setGroupCreatorFor(null)}
              />
            );
          })()}
        </div>

        <aside className={`editor-side ${sideOpen ? "open" : ""}`}>
          {(selectedIds?.size ?? 0) > 1 && (
            <div className="panel-section" style={{ borderBottom: '1px solid var(--line)' }}>
              <b style={{ fontSize: 13 }}>{selectedIds.size} selected</b>
              <div className="multi-row">
                {(
                  [
                    ['left', '⇤ left'],
                    ['cx', '↔ center'],
                    ['right', 'right ⇥'],
                    ['dist', '⇹ spread'],
                  ] as const
                ).map(([mode, label]) => (
                  <button key={mode} className="btn sm" onClick={() => alignSelection(mode)}>
                    {label}
                  </button>
                ))}
              </div>
              <p className="muted" style={{ fontSize: 11.5, margin: '4px 0 0' }}>
                Shift-click the map to add/remove. Drag or arrow-key moves the group.
              </p>
            </div>
          )}
          <div className="side-tabs">
            <button className={`side-tab ${sideTab === 'map' ? 'active' : ''}`} onClick={() => setSideTab('map')}>Map</button>
            {canCatalog && <button className={`side-tab ${sideTab === 'products' ? 'active' : ''}`} onClick={() => setSideTab('products')}>Items</button>}
            {canSettings && <button className={`side-tab ${sideTab === 'store' ? 'active' : ''}`} onClick={() => setSideTab('store')}>Store</button>}
            <button className={`side-tab ${sideTab === 'history' ? 'active' : ''}`} onClick={() => setSideTab('history')}>History</button>
          </div>
          <div className="side-content">
            {sideTab === 'map' && (
              selected ? (
                <ElementPanel
                  el={selected}
                  floor={floor}
                  elements={floorElements}
                  items={
                    selected.type === 'shelf'
                      ? locations
                          .filter((l) => l.floor_id === floor.id && ownerOf(l) === selected.id)
                          .map((l) => products.find((pr) => pr.id === l.product_id))
                          .filter(Boolean as unknown as (p: Product | undefined) => p is Product)
                      : undefined
                  }
                  onChange={(next) => changeElements(next, 'push')}
                  onDelete={() => { changeElements(floorElements.filter((e) => e.id !== selected.id), 'push'); setSelectedId(null); }}
                  onDuplicate={() => {
                    const copy: MapElement = {
                      ...shiftGeom(selected),
                      id: crypto.randomUUID(),
                      z_index: Math.max(...floorElements.map((e) => e.z_index), 0) + 1,
                    };
                    changeElements([...floorElements, copy], 'push');
                    skipFocus.current = true; // duplicating must not fly the camera
                    setSelectedId(copy.id);
                  }}
                />
              ) : selectedPin ? (
                <PinPanel
                  location={selectedPin}
                  product={products.find((p) => p.id === selectedPin.product_id) ?? null}
                  ownerShelf={selectedPinShelf}
                  groupChips={groupChips}
                  groupFacings={groupFacings}
                  onSelectMember={(productId) => selectPin(productId)}
                  onRenameGroup={selectedPinShelf ? (label) => renameGroup(selectedPinShelf.id, label) : undefined}
                  onHideLabel={selectedPinShelf ? () => {
                    // the group's name label on the map is its OWN toggle
                    // (meta.groupLabelHidden on the owner shelf) — separate
                    // from the shelf's own labelHidden (element panel)
                    const m = metaOf(selectedPinShelf);
                    changeElements(
                      floorElements.map((e) => (e.id === selectedPinShelf.id ? { ...e, meta: JSON.stringify({ ...m, groupLabelHidden: !m.groupLabelHidden }) } : e)),
                      'push',
                      'hide group label'
                    );
                  } : undefined}
                  onGroupColor={selectedPinShelf ? (color) => changeElements(
                    floorElements.map((e) => (e.id === selectedPinShelf.id ? { ...e, color } : e)),
                    'push',
                    'group colour'
                  ) : undefined}
                  onSize={(w, h) => setPinSize(selectedPin, w, h)}
                  onEditPlanogram={selectedPinShelf ? () => setShelfPreviewId(selectedPinShelf.id) : undefined}
                  onAddAnother={selectedPinShelf ? () => {
                    // create the next product just right of the selected pin
                    if (selectedPinShelf.shape !== 'rect') return;
                    const r = selectedPinShelf.geom;
                    const curU = Math.min(0.95, Math.max(0.05, worldToShelfLocal(r, selectedPin).x / r.w));
                    const p = shelfLocalToWorld(r, Math.min(0.95, curU + 0.12) * r.w, r.h / 2);
                    setNewItemAt({ x: p.x, y: p.y, shelfId: selectedPinShelf.id });
                  } : undefined}
                  onClose={() => setSelectedPinProductId(null)}
                />
              ) : (
                                <>
                <FloorPanel
                  floor={floor}
                  bgOpacity={bgOpacity}
                  onBgOpacity={setBgOpacity}
                  onUpdated={(f) => setFloors((prev) => prev.map((x) => (x.id === f.id ? f : x)))}
                  floorCount={floors.length}
                  onDeleted={() => {
                    const rest = floors.filter((f) => f.id !== floor.id);
                    setFloors(rest);
                    setSelectedId(null);
                    if (activeFloorId === floor.id) setActiveFloorId(rest[0]?.id ?? '');
                    // the floor's history entries are gone with it — start clean
                    history.current = { past: [], future: [] };
                    setHistoryLen({ past: 0, future: 0 });
                    setFitSignal((n) => n + 1);
                  }}
                />
                <ElementOutline
                  elements={floorElements}
                  onSelectEl={(id) => {
                    setSelectedId(id);
                    setSelectedPinProductId(null);
                    setSelectedIds(new Set());
                  }}
                  onToggleLock={(id, locked) => {
                    const el = floorElements.find((e) => e.id === id);
                    if (!el) return;
                    const meta: Record<string, unknown> = metaOf(el);
                    changeElements(
                      floorElements.map((e) => (e.id === id ? { ...e, meta: JSON.stringify({ ...meta, locked }) } : e)),
                      'push',
                      locked ? 'lock' : 'unlock'
                    );
                  }}
                />
                </>
              )
            )}
            {sideTab === 'products' && (
              <ProductsPanel
                storeId={store.id}
                newProductName={newProductName}
                products={products}
                categories={categories}
                locations={locations}
                onData={(d: { products?: Product[]; categories?: Category[]; locations?: ProductLocation[] }) => {
                  if (d.products) setProducts(d.products);
                  if (d.categories) setCategories(d.categories);
                  if (d.locations) {
                    setLocations(d.locations);
                    // wholesale replace: re-derive pin→shelf ownership for it
                    deriveOwners(d.locations, elements);
                  }
                }}
                placingId={placeProductId}
                flashId={flashProductId}
                groupFilter={selectedPin && selectedPinShelf && productsGroupOpen ? {
                  shelfLabel: selectedPinShelf.label || 'shelf',
                  memberIds: groupChips.map((c) => c.product.id),
                } : null}
                onClearGroup={() => setProductsGroupOpen(false)}
                groupOfProduct={groupLabelOfProduct}
                onSelectProduct={(id) => selectPin(id)}
                onStartPlacing={(id) => { setPinQueue([id]); setPlaceProductId(id); setTool('product'); }}
                onQueueMany={(ids) => {
                  if (!ids.length) return;
                  setPinQueue(ids);
                  setPlaceProductId(ids[0]);
                  setTool('product');
                }}
              />
            )}
            {sideTab === 'history' && (tryMode && session ? (
              <SandboxHistory session={session} />
            ) : (
              <HistoryPanel
                floorId={floor.id}
                currentElements={floorElements}
                onRestore={(rows) => {
                  changeElements(rows, 'push', 'restore snapshot');
                  setSelectedId(null);
                  showTab('map');
                }}
              />
            ))}
            {sideTab === 'store' && (
              <StorePanel
                store={store}
                productCount={products.length}
                products={products}
                tryMode={tryMode}
                onUpdated={(s) => setStore(s)}
                onDeleted={() => navigate('/dashboard')}
                onAddProduct={(name) => { setNewProductName((prev) => ({ name, n: (prev?.n ?? 0) + 1 })); setSideTab('products'); }}
                onShowProduct={(id) => { setSideTab('map'); selectPin(id); }}
              />
            )}
          </div>
        </aside>
      </div>

    </div>
    </EditorApiContext.Provider>
  );
}
