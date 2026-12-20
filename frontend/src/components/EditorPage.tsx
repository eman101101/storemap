import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { LocalSession } from '../localStore';
import MapCanvas, { type EditorTool } from './MapCanvas';
import Map3D from './Map3D';
import ShelfDetail from './ShelfDetail';
import ViewerPage from './ViewerPage';
import ShelfItemPicker from './ShelfItemPicker';
import GroupCreatorModal from './GroupCreatorModal';
import type { Category, Floor, MapElement, Product, ProductLocation, PublicStorePayload, Store, MemberRole } from '../types';
import { canEditMap, canEditCatalog, canManageSettings, makeElement, withGeom } from '../types';
import { elementToRow, groupDisplayName, isTextLabel, locationFlags, metaOf, parseElement } from '../types';
import { bboxOf, elementPoints, oneTurn, translateElement, type Viewport } from '../lib/geometry';
import { fitCamera, cameraStep, MODERN_THEME, DARK_THEME, type Camera3D } from '../lib/render3d';
import { useTheme } from '../theme';
import { CameraPad, CameraToggle, ZoomPad } from './ui';
import LabelZoomKey, { sectionsOfFloor, useReportedZoom } from './LabelZoomKey';
import { sectionAt } from '../lib/labelZoom';
import { EditorTour, GlossaryModal } from './EditorHelp';
import { computeShelfLayout, shelfLocalToWorld, worldToShelfLocal } from '../lib/shelfLayout';
import { EditorApiContext, TOOL_HINTS, type EditMode } from './editor/shared';
import { ElementPanel, shiftGeom } from './editor/ElementPanel';
import { FloorPanel } from './editor/FloorPanel';
import { HistoryPanel, SandboxHistory } from './editor/HistoryPanel';
import { Icon } from './editor/icons';
import { PinPanel } from './editor/PinPanel';
import { ElementOutline } from './editor/ElementOutline';
import { ProductModal, ProductsPanel } from './editor/ProductsPanel';
import { StorePanel } from './editor/StorePanel';
import { useAutosave } from './editor/useAutosave';
import { useMediaQuery } from './useMediaQuery';
import { useEditHistory } from './editor/useEditHistory';
import { useElementEdits } from './editor/useElementEdits';
import { usePinStore } from './editor/usePinStore';
import { usePlanogramEditor } from './editor/usePlanogramEditor';
import { useProductPlacement } from './editor/useProductPlacement';
import { useSidePanel } from './editor/useSidePanel';
import { buildTourSteps } from './editor/tourSteps';
import { EditorControlsCard } from './editor/ControlsCard';
import { EditorTopBar } from './editor/EditorTopBar';
import { EditorToolRail } from './editor/ToolRail';
import { EmptyFloorCard } from './editor/EmptyFloorCard';
import { PlanPhotoModal } from './editor/PlanPhotoModal';
import { PlanTraceBar } from './editor/PlanTraceBar';
import { Transform3DCard } from './editor/Transform3DCard';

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

/** B16: how a phone fits the floor: a little air, and the strips the rail
 *  (left) and the panel's handle (right) take. */
const PHONE_FIT = { pad: 4, insets: { left: 58, right: 34, top: 8, bottom: 8 } };

export default function EditorPage({
  tryMode = false, session, askForPhoto = false,
}: {
  tryMode?: boolean;
  session?: LocalSession;
  /** The start screen sent someone here to trace a photo (B11): the tracing dialog opens as soon as the floor is. */
  askForPhoto?: boolean;
} = {}) {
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
  const { locations, setLocations, ownerOf, stampOwner, deriveOwners, settleGroupFlags, promoteGroupPin, forgetOwner, schedulePinSaves, movePin, setPinSize } = pinStore;
  const { saveState, saveNow, markDirty } = useAutosave({ apix, floor, floorElements });
  // ---- undo history, and the one way the floor's elements change
  // (see editor/useEditHistory, editor/useElementEdits) ----
  const { count: historyCount, undoLabel, record: recordEdit, undo: undoStep, redo: redoStep, clear: clearHistory } =
    useEditHistory({ floor, elements, locations, setElements, pins: pinStore, markDirty });
  const { movingShelfIds, changeElements } = useElementEdits({
    floor, elements, setElements, locations, setLocations, pins: pinStore, record: recordEdit, markDirty, tryMode, session,
  });
  const [tool, setTool] = useState<EditorTool>('select');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [viewport, setViewport] = useState<Viewport>({ scale: 20, tx: 0, ty: 0 });
  const [fitSignal, setFitSignal] = useState(0);
  // A16: `to` is a zoom to land at, from the labels key (pixels to a metre)
  const [zoomCmd, setZoomCmd] = useState<{ k?: number; to?: number; seq: number }>({ k: 1, seq: 0 });
  // …and in 3D the map tells the zoom of each frame; only the section it is in is kept in state
  const reportedZoom = useReportedZoom();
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
  // lock toggle: items unselectable/unmovable so the map can be panned freely
  const [locked, setLocked] = useState(false);
  // map right-click menu
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  // onboarding tour + glossary; the tour offers itself once per device. It
  // keeps out of the way of the tracing dialog it was sent beside: that visit
  // is unmarked, and the tour offers itself on the next
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(() => {
    if (askForPhoto) return false;
    try {
      return localStorage.getItem('storemap.tour.seen') !== '1';
    } catch {
      return false;
    }
  });
  const dragOrig3d = useRef<MapElement | null>(null);
  const { resolved } = useTheme();
  const sceneTheme = resolved === 'dark' ? DARK_THEME : MODERN_THEME;
  const [shelfPreviewId, setShelfPreviewId] = useState<string | null>(null);
  /** shelf whose "＋ Add item" picker is open (renders in front of the planogram modal) */
  const [itemPickerFor, setItemPickerFor] = useState<string | null>(null);
  // B18: whether that picker was opened from a group's panel, where the group stays in hand after a pick
  const [pickerForGroup, setPickerForGroup] = useState(false);
  // a whole category is on its way onto the shelf: the picker waits for it
  const [stockingCategory, setStockingCategory] = useState(false);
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
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // B17: the Select-multiple switch — for a finger, what Shift is for a mouse. It goes off again
  // whenever another tool is taken up: a placement tool has no use for a box on the floor.
  const [multiSelect, setMultiSelect] = useState(false);
  // B18: an item of a group handed over to the Items tab — its own form opens there
  const [editItem, setEditItem] = useState<{ product: Product; n: number } | null>(null);
  const [bgOpacity, setBgOpacity] = useState(0.95);
  // B16: a phone lays the editor out its own way (the bar, the rail — see the
  // stylesheet): its fitted floor sits between the tool rail and the panel's
  // handle, not under them
  const phone = useMediaQuery('(max-width: 760px)');
  const mapFit = useMemo(() => (phone ? PHONE_FIT : undefined), [phone]);
  // a photo of the floor plan being put under the floor (B11): the tracing
  // dialog is open, or it is not
  const [planPhotoOpen, setPlanPhotoOpen] = useState(askForPhoto);
  // the strength the photo last showed at, for "Show" to bring back
  const photoShownAt = useRef(0.95);
  // the empty floor's offer stays put aside once drawing begins on that floor
  const [offerAway, setOfferAway] = useState('');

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

  // an item by its id, looked up once: the pins pair every facing with its item, and on a store with a generated
  // catalogue that is a hundred thousand facings against as many items — searched for one by one, it was minutes
  // of an editor that drew its map and then answered nothing (the sandbox never met it: it is handed the store's
  // own items only)
  const productsById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const pins = useMemo(
    () =>
      locations.flatMap((location) => {
        const product = productsById.get(location.product_id);
        return product ? [{ location, product }] : [];
      }),
    [locations, productsById]
  );

  // which group (shelf label) an item lives in — its group pin's owning shelf
  const groupLabelOfProduct = useCallback(
    (productId: string): string | null => {
      const locs = locations.filter((l) => l.product_id === productId && l.floor_id === floor?.id);
      const pin = locs.find((l) => {
        return !locationFlags(l).groupOnly;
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
  // A16: the label sections this floor has — the key lists no aisles for a shop with none
  const labelSections = useMemo(
    () => sectionsOfFloor({
      aisles: floorElements.some((e) => e.type === 'aisle' && !!e.label.trim()),
      sections: floorElements.some((e) => e.type === 'shelf' && !!e.label.trim()),
      items: pins.some((p) => p.location.floor_id === floor?.id && locationFlags(p.location).groupPin),
    }),
    [floorElements, pins, floor?.id]
  );

  // ---- preview mode: the real shopper view on this map ----
  const [preview, setPreview] = useState(false);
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

  // ---- products onto the map, and the planogram of the shelf being edited ----
  const shelfPreview = shelfPreviewId ? elements.find((e) => e.id === shelfPreviewId) ?? null : null;
  const {
    placeProductId, setPlaceProductId, pinQueue, setPinQueue, newItemAt, setNewItemAt,
    addMode, setAddMode, groupCreatorFor, setGroupCreatorFor, hintFlash,
    placeProduct, createGroupOnShelf, addExistingToShelf, addManyToShelf, openNewItemFor,
  } = useProductPlacement({
    apix, session, tryMode, store, floor, floorElements, products, categories, setProducts,
    changeElements, setTool, selectPin, pins: pinStore,
  });
  const { moveFacing, addFacingCopy, removeFacing, autoArrange, arrangeFacings, resizeShelfArea, setShelfRowH, changeShelfRows, setPlanogramView } = usePlanogramEditor({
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
      // B13: a label says nothing until it is named: it lands selected, with
      // the panel open on its name — on a phone too, where a drawer covers the
      // map but there is nothing else to do with a label until it is typed
      if (isTextLabel(el)) {
        setSelectedId(el.id);
        setSelectedPinProductId(null);
        setSideTab('map');
        switchSide(true);
      }
    },
    [changeElements, floorElements, setSideTab, switchSide]
  );

  /** Going back also drops the selection: what was selected may be gone with the change. */
  const undo = useCallback(() => {
    undoStep();
    setSelectedId(null);
  }, [undoStep]);

  // Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z redo, Escape cancels product placement.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // B14: a field being typed in keeps its keys to itself. A slider is not one:
      // it holds the focus after its drag, and has no text of its own to undo —
      // the shortcut there is the editor's, and takes the drag back
      const field = e.target;
      const typing =
        field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement ||
        (field instanceof HTMLInputElement && !['range', 'checkbox', 'radio', 'button', 'file'].includes(field.type));
      if (typing) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redoStep();
        else undo();
      } else if (e.key === 'Escape' && placeProductId) {
        setPlaceProductId(null);
        setTool('select');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redoStep, placeProductId, setPlaceProductId]);

  /** One camera-pad tap = one smooth glide (~0.45 s). onMove arrives per frame
   *  with an eased progress chunk (sums to 1 over the tap): a pan covers ~18%
   *  of the current view, a zoom step is ×0.78 in or out. */
  const cam3dMove = (dirX: number, dirY: number, zoom: number, dt: number) => {
    if (!floor) return;
    // a camera not set yet adopts Map3D's default view on its first move
    setCam3d((c) => cameraStep(c ?? fitCamera(floor), dirX, dirY, zoom, dt));
  };

  const switchFloor = async (id: string) => {
    await saveNow();
    setActiveFloorId(id);
    setSelectedId(null);
    clearHistory(); // the history is the floor's — the other floor has its own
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
  /** the selected fixture when it is a rect — what the 3D transform card turns and resizes */
  const selectedRect = selected?.shape === 'rect' ? selected : null;
  const placing = placeProductId ? products.find((p) => p.id === placeProductId) : null;
  // the pin selected on the map (this floor's pin for that product) + its shelf
  // a product's map pin is its GROUP pin (Length = the group's length) —
  // planogram-only facings (groupOnly) never represent it on the map
  const selectedPin = selectedPinProductId && floor
    ? locations
        .filter((l) => l.product_id === selectedPinProductId && l.floor_id === floor.id)
        .find((l) => {
        return !locationFlags(l).groupOnly;
        }) ?? null
    : null;
  const selectedPinShelf = selectedPin && ownerOf(selectedPin)
    ? floorElements.find((e) => e.id === ownerOf(selectedPin)) ?? null
    : null;
  // B15: the selected item group's shelf keeps the outline a hover gives it: under
  // a finger there is no hover, and a press on the map puts one away — the
  // selection is what says which shelf the group is on
  const selectedGroupShelf = selectedPinShelf ? new Set([selectedPinShelf.id]) : undefined;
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

  /** The selected element beside itself and on top of everything: what Duplicate adds. */
  const duplicateSelected = () => {
    if (!selected) return;
    const copy: MapElement = {
      ...shiftGeom(selected),
      id: crypto.randomUUID(),
      z_index: Math.max(...floorElements.map((e) => e.z_index), 0) + 1,
    };
    changeElements([...floorElements, copy], 'push', 'duplicate');
    skipFocus.current = true; // duplicating must not fly the camera
    setSelectedId(copy.id);
  };
  /** Take the selection off the map: the one fixture selected, or every one of a multi-selection — the
   *  whole group in one step, so one Undo brings them all back (B17). */
  const deleteSelected = () => {
    if (selectedIds.size > 1) {
      changeElements(floorElements.filter((e) => !selectedIds.has(e.id)), 'push');
      setSelectedIds(new Set());
      setSelectedId(null);
      return;
    }
    if (!selected) return;
    changeElements(floorElements.filter((e) => e.id !== selected.id), 'push');
    setSelectedId(null);
  };
  /** B17: the whole floor in hand — every fixture of it, as one group. */
  const selectAll = () => {
    const ids = floorElements.map((e) => e.id);
    setSelectedIds(ids.length > 1 ? new Set(ids) : new Set());
    setSelectedId(ids.length === 1 ? ids[0]! : null);
    setSelectedPinProductId(null);
  };
  /** B18: take an item off the shelf its group is on — every facing of it there — and leave it among the
   *  store's items. A group keeps one map pin: when this item carried it, it goes on to another member of
   *  the group, and with the last item the group goes too. The panel stays on the group either way — by
   *  that member, or, on a shelf whose facings carry no group pin, by whichever other item was on it. */
  const takeOffShelf = async (productId: string, shelf: MapElement) => {
    const doomed = locations.filter((l) => l.product_id === productId && l.floor_id === floor?.id && ownerOf(l) === shelf.id);
    if (!doomed.length) return;
    // what the server took off is off; one it kept — offline, or refused — stays on the shelf here
    // too, rather than vanish until the next load
    const taken = await Promise.all(doomed.map(async (l) => {
      try { await apix.deleteLocation(l.id); return true; } catch { return false; }
    }));
    const gone = doomed.filter((_, i) => taken[i]);
    if (!gone.length) return;
    const pin = gone.find((l) => locationFlags(l).groupPin);
    if (pin || selectedPinProductId === productId) {
      const heir = locations.find((l) => l.product_id !== productId && l.floor_id === floor?.id && ownerOf(l) === shelf.id && !locationFlags(l).groupPin);
      setSelectedPinProductId(heir ? heir.product_id : null);
      if (pin) promoteGroupPin(pin);
    }
    gone.forEach((l) => forgetOwner(l.id));
    setLocations((prev) => prev.filter((l) => !gone.some((d) => d.id === l.id)));
  };
  /** Turn the selected fixture to `rot` degrees. The transform card's slider
   *  files a drag as a gesture (begin, live… push at release); a quarter-turn
   *  button, as one change. */
  const rotateSelected = (rot: number, mode: EditMode = 'push') => {
    if (!selectedRect) return;
    const g = selectedRect.geom;
    changeElements(
      floorElements.map((e) => (e.id === selectedRect.id ? withGeom(e, { ...g, rot: oneTurn(rot) }) : e)),
      mode,
      'rotate'
    );
  };
  /** Give the selected fixture a footprint of `w` × `d` metres, about its centre — filed as the turn is. */
  const resizeSelected = (w: number, d: number, mode: EditMode = 'push') => {
    if (!selectedRect) return;
    const g = selectedRect.geom;
    changeElements(
      floorElements.map((e) => (e.id === selectedRect.id ? withGeom(e, { x: g.x - (w - g.w) / 2, y: g.y - (d - g.h) / 2, w, h: d, rot: g.rot }) : e)),
      mode,
      'resize'
    );
  };

  /** The straightened plan goes under the floor (B11): uploaded, then made
   *  the floor's photo — with `size`, the floor the photo makes. Only a floor
   *  with nothing on it takes it (the dialog decides). */
  const tracePhoto = async (photo: File, size: { width_m: number; height_m: number } | null) => {
    const { url } = await apix.uploadImage(photo, store.id);
    const { floor: f } = await apix.updateFloor(floor.id, size ? { background_url: url, ...size } : { background_url: url });
    setFloors((prev) => prev.map((x) => (x.id === f.id ? f : x)));
    setBgOpacity(0.95);
    photoShownAt.current = 0.95;
    // a photo is drawn under the map in 2D alone: go there, holding the tool
    // that draws, with the floor — which may be a new shape — in view
    switchView3d(false);
    if (canMap) setTool('shelf');
    setSelectedId(null);
    setPlanPhotoOpen(false);
    setFitSignal((n) => n + 1);
  };
  /** The photo off the floor for good. What was drawn over it stays where it is. */
  const removePhoto = async () => {
    if (!confirm('Take the photo off this floor? What you drew over it stays.')) return;
    const { floor: f } = await apix.updateFloor(floor.id, { background_url: '' });
    setFloors((prev) => prev.map((x) => (x.id === f.id ? f : x)));
  };
  const showPhoto = (v: number) => {
    setBgOpacity(v);
    if (v > 0) photoShownAt.current = v;
  };
  const togglePhoto = () => setBgOpacity((v) => (v > 0 ? 0 : photoShownAt.current));

  return (
    <EditorApiContext.Provider value={apix}>
    <div className="editor">
      <EditorTopBar
        store={store}
        tryMode={tryMode}
        floors={floors}
        floorId={floor.id}
        onSwitchFloor={switchFloor}
        onFloorCreated={(f) => { setFloors((prev) => [...prev, f]); setActiveFloorId(f.id); }}
        count={historyCount}
        undoLabel={undoLabel}
        onUndo={undo}
        onRedo={redoStep}
        hasSelection={!!selected}
        onDuplicate={duplicateSelected}
        onRecenter={() => setFitSignal((n) => n + 1)}
        preview={preview}
        onTogglePreview={togglePreview}
        onExport={exportMap}
        onImport={importMap}
        onTour={() => setTourOpen(true)}
        onGlossary={() => setGlossaryOpen(true)}
        saveState={saveState}
        onRetrySave={markDirty}
        view={{ is3d: view3d, failed: glFailed, onSwitch: switchView3d }}
        onControls={() => setShowControls(true)}
      />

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
      {planPhotoOpen && (
        <PlanPhotoModal
          floor={floor}
          floorIsDrawn={floorElements.length > 0 || locations.some((l) => l.floor_id === floor.id)}
          onTrace={tracePhoto}
          onClose={() => setPlanPhotoOpen(false)}
        />
      )}

      <div className={`editor-body ${sideOpen ? "side-open" : "side-closed"}`}>
        <div className="map-wrap">
          {/* the editor's map shows each group's one pin, never a group's
              items on their own — they live in the group's planogram */}
          {view3d ? (
            <Map3D
              floor={floor}
              elements={floorElements}
              pins={visibleFloorPins}
              stockPins={visibleFloorPins}
              showItems={false}
              pickFilter={pickFilter}
              camera={cam3d}
              onCamera={setCam3d}
              edit
              grid={0.25}
              onUnavailable={() => {
                switchView3d(false);
                setGlFailed(true);
              }}
              selectedId={selectedId}
              highlightId={selectedPinShelf?.id ?? null}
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
              onZoom={reportedZoom.report}
              theme={sceneTheme}
              locked={locked}
            />
          ) : (
            <MapCanvas
              floor={floor}
              elements={floorElements}
              pins={visibleFloorPins}
              showItems={false}
              showDepartments
              locked={locked}
              edit
              grid={0.25}
              tool={tool}
              onMapContextMenu={(client) => setCtxMenu({ x: client.x, y: client.y })}
              viewport={viewport}
              onViewport={setViewport}
              selectedId={selectedId}
              highlightElementIds={selectedGroupShelf}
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
              multiSelect={multiSelect}
              onMultiSelect={(ids) => {
                setSelectedIds(ids);
                if (ids.size === 1) setSelectedId([...ids][0]);
                if (ids.size === 0) setSelectedId(null);
                // B17: several in hand — the panel says how many, and offers what can be done with them
                if (ids.size > 1) { setSelectedPinProductId(null); autoShowPanel(); }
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
              fit={mapFit}
            />
          )}
          {/* editing tools as a left icon rail: add-tools, delete, pick filter.
              In 3D only selection works — placement tools are 2D and hide. */}
          <EditorToolRail
            store={store}
            tool={tool}
            onTool={(next) => { setTool(next); setSelectedId(next === 'select' ? selectedId : null); if (next !== tool) setMultiSelect(false); }}
            view3d={view3d}
            canMap={canMap}
            hasSelection={!!selected || selectedIds.size > 1}
            transform3d={transform3d}
            onTransform3d={() => setTransform3d((v) => !v)}
            locked={locked}
            onLocked={() => setLocked((v) => !v)}
            pickFilter={pickFilter}
            onPickFilter={setPickFilter}
            onDelete={deleteSelected}
            multiSelect={multiSelect}
            onMultiSelect={setMultiSelect}
          />
          {/* over a floor plan photo (B11): how much of it shows. The photo is
              drawn under the 2D map alone, so in 3D there is nothing to control */}
          {!view3d && floor.background_url && (
            <PlanTraceBar
              opacity={bgOpacity}
              onOpacity={showPhoto}
              onToggle={togglePhoto}
              onRemove={canMap ? removePhoto : undefined}
            />
          )}
          {/* an empty floor says how to begin — until the tour is done with it,
              and while nothing is being placed or traced */}
          {!view3d && canMap && !placing && !tourOpen && !planPhotoOpen && !floor.background_url &&
            floorElements.length === 0 && offerAway !== floor.id && (
              <EmptyFloorCard
                canMap
                onTrace={() => setPlanPhotoOpen(true)}
                onDraw={() => { setTool('shelf'); setSelectedId(null); setOfferAway(floor.id); }}
              />
            )}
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
          {/* A16: the labels-by-zoom key over the zoom buttons — an owner steps
              through the sections to see that each of them reads */}
          <div className="zoom-stack">
            <LabelZoomKey
              current={view3d ? reportedZoom.section : sectionAt(viewport.scale)}
              sections={labelSections}
              onZoomTo={(ppm) => setZoomCmd((z) => ({ to: ppm, seq: z.seq + 1 }))}
              onFit={() => setFitSignal((n) => n + 1)}
            />
            <ZoomPad onZoom={(dir) => setZoomCmd((z) => ({ k: dir > 0 ? 1.3 : 0.77, seq: z.seq + 1 }))} />
          </div>
          {/* the controls card's own button — a desk's: over the map, beside the view switch */}
          <button
            className="btn controls-btn"
            onClick={() => setShowControls((v) => !v)}
            title="Show controls"
          >
            ⌨ Controls
          </button>
          {showControls && <EditorControlsCard view3d={view3d} onClose={() => setShowControls(false)} />}
          <div className="view-toggle map-view">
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
            <div className="view-toggle mode-toggle" role="group" aria-label="Add item mode">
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
            <div className="map-hint map-hint-center">
              {/* what the pointer in hand can do: a mouse and keys, or a finger (the stylesheet picks one) */}
              <span className="hint-fine">Click to select · drag a fixture to move · drag empty space to orbit · middle-drag pans · R rotates · Del deletes</span>
              <span className="hint-coarse">Tap to select · drag to move · drag empty space to orbit · pinch to zoom</span>
            </div>
          )}
          {/* 3D transform card: rotate & resize the selected fixture (the
              ⤢ rail toggle below Select turns the card on) */}
          {view3d && transform3d && selectedRect && (
            <Transform3DCard element={selectedRect} onRotate={rotateSelected} onResize={resizeSelected} />
          )}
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
              onAutoArrange={() => {
                // (the shelf is a rectangle here — its planogram is open — so this always
                // lays out; fitRows off, so the arrangement sees each facing's own width)
                const layout = computeShelfLayout(shelfPreview, visibleFloorPins, { fitRows: false });
                if (layout) autoArrange(layout);
              }}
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
                  // B18: opened from the group panel, the group stays in hand — the item joined it
                  addExistingToShelf(productId, pickShelf, pickerForGroup);
                  setItemPickerFor(null);
                  setPickerForGroup(false);
                }}
                busy={stockingCategory}
                onPickMany={(ids) => {
                  // the planogram is made from the items: put them all on the
                  // shelf, then arrange everything on it — them included
                  setStockingCategory(true);
                  void addManyToShelf(ids, pickShelf).then((added) => {
                    setStockingCategory(false);
                    setItemPickerFor(null);
                    const merged = [...locations.filter((l) => !added.some((a) => a.id === l.id)), ...added];
                    const facings = merged
                      .map((location) => ({ location, product: productsById.get(location.product_id) }))
                      .filter((x): x is { location: ProductLocation; product: Product } => !!x.product);
                    const layout = computeShelfLayout(pickShelf, facings, { fitRows: false });
                    if (layout) arrangeFacings(layout, merged);
                  });
                }}
                onCreateNew={() => {
                  setItemPickerFor(null);
                  openNewItemFor(pickShelf);
                }}
                onClose={() => { setItemPickerFor(null); setPickerForGroup(false); }}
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
          {selectedIds.size > 1 && (
            // above the tabs, outside the padded body every other section sits in — so it carries that padding itself
            <div className="panel-section" style={{ padding: '12px 14px', borderBottom: '1px solid var(--line)' }}>
              {/* B17: several in hand can go together, and the whole floor can be taken in hand */}
              <div className="multi-row" style={{ marginTop: 0 }}>
                <b style={{ fontSize: 13 }}>{selectedIds.size} selected</b>
                <button className="btn sm" onClick={selectAll}>Select all</button>
                <button className="btn sm danger" onClick={deleteSelected}>Delete</button>
              </div>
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
                Shift-click a fixture to add or remove it, Shift-drag the open floor for a box — or turn on
                Select multiple (⬚) to do both with a finger. Drag or arrow-key moves the group.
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
                          .map((l) => productsById.get(l.product_id))
                          .filter(Boolean as unknown as (p: Product | undefined) => p is Product)
                      : undefined
                  }
                  onChange={(next, mode) => changeElements(next, mode ?? 'push')}
                  onDelete={deleteSelected}
                  onDuplicate={duplicateSelected}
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
                  // B18: one of the store's own items goes on the shelf through the picker the planogram uses
                  onAddExisting={() => { setPickerForGroup(true); setItemPickerFor(selectedPinShelf!.id); }}
                  onEditItem={(productId) => {
                    const p = products.find((x) => x.id === productId);
                    if (!p) return;
                    setEditItem({ product: p, n: Date.now() });
                    showTab('products');
                  }}
                  onRemoveItem={(productId) => { if (selectedPinShelf) void takeOffShelf(productId, selectedPinShelf); }}
                  onClose={() => setSelectedPinProductId(null)}
                />
              ) : (
                                <>
                <FloorPanel
                  floor={floor}
                  bgOpacity={bgOpacity}
                  onBgOpacity={showPhoto}
                  onChoosePhoto={() => setPlanPhotoOpen(true)}
                  onRemovePhoto={removePhoto}
                  onUpdated={(f) => setFloors((prev) => prev.map((x) => (x.id === f.id ? f : x)))}
                  floorCount={floors.length}
                  onDeleted={() => {
                    const rest = floors.filter((f) => f.id !== floor.id);
                    setFloors(rest);
                    setSelectedId(null);
                    if (activeFloorId === floor.id) setActiveFloorId(rest[0]?.id ?? '');
                    // the floor's history entries are gone with it — start clean
                    clearHistory();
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
                openEdit={editItem}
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
