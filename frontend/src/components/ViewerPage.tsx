import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import BarcodeScanner from './BarcodeScanner';
import MapCanvas from './MapCanvas';
import { shelfContaining } from '../lib/departments';
import Map3D from './Map3D';
import ShelfDetail from './ShelfDetail';
import SearchBox, { searchHits } from './SearchBox';
import { useShelfWindow } from './useShelfWindow';
import { useTrip } from './useTrip';
import { BlockText } from './GridHero';
import { CameraPad, CameraToggle, ZoomPad, copyToClipboard } from './ui';
import type {
  Floor, MapElement, Product, ProductLocation, PublicStorePayload, SearchHit, SearchResult, ShelfWindowSlot,
} from '../types';
import { parseElement, locationFlags, groupDisplayName, metaOf, metaString, isShelfRect } from '../types';
import type { Viewport, WorldPt } from '../lib/geometry';
import { buildNavGrid, computeRoute, pickStartPoint, WALK_M_PER_MIN, type NavGrid } from '../lib/navgrid';
import { buildSections, searchSections, type Box, type Section } from '../lib/sections';
import { computeShelfLayout } from '../lib/shelfLayout';
import { closestFacing, facingPlace, shelfFacings, whereOnShelf } from '../lib/shelfWindow';
import { buildGroupPins } from '../lib/itemGroups';
import { BROWSE_ROWS, browseHits, mergePage, moreToSee, searchesOnServer } from '../lib/productPage';
import { parseListParam, listUrl, linesToList, fuzzyMatch } from '../lib/shopList';
import { formatStoreHours } from '../lib/storeHours';
import { getViewPref, setViewPref, getStockingPref, setStockingPref, STOCKING_EVENT, type StockingPref } from '../lib/prefs';
import { HEAVY_PINS, SHELF_STOCKING } from '../lib/stocking';
import { priceText } from '../lib/features';
import { fitCamera, cameraStep, MODERN_THEME, DARK_THEME, type Camera3D } from '../lib/render3d';
import { useAuth } from '../contexts';
import { useTheme } from '../theme';
import ThemeSettings from './ThemeSettings';
import { ReportModal } from './ReportModal';
import LabelZoomKey, { sectionsOfFloor, useReportedZoom } from './LabelZoomKey';
import { sectionAt } from '../lib/labelZoom';
import { t as tv, tLower, withArticle } from '../lib/vocab';

interface Pin {
  location: ProductLocation;
  product: Product;
}

interface FloorRoute {
  floorId: string;
  points: WorldPt[];
  distanceM: number;
}

/** What the list says when a page of a store's items could not be loaded — what is loaded stays. */
const MORE_FAILED = "Couldn't load more products — check your connection and try again.";

/**
 * Where the item in the sheet was sent to: the facing ringed in the planogram,
 * its shelf and — so the sheet and the planogram can say where to look — its
 * board and its place along the shelf. `elsewhere` is how many other places
 * stock the same item.
 */
interface SentTo {
  productId: string;
  facingId: string;
  shelfId: string | null;
  level: number | null;
  /** 0..1 from the left end of the shelf */
  u: number | null;
  /** how many OTHER shelves stock the same item (a second facing on this shelf is not another place) */
  elsewhere: number;
}

/** A row of the server's search as the results dropdown shows it. Where the
 *  item faces comes with the row: a catalogue item is not in the map payload. */
function remoteHit(row: SearchResult): SearchHit {
  const place = facingPlace({ meta: row.location_meta });
  return {
    product: {
      id: row.id, store_id: '', category_id: null, name: row.name, brand: row.brand, sku: row.sku,
      barcode: '', description: '', price: row.price, image_url: row.image_url, image_crop_url: '',
      category_name: row.category_name, category_color: row.category_color,
    },
    located: !!(place.shelfId || (row.x != null && row.y != null)),
    focusId: null,
    facing: { shelfId: place.shelfId, shelfLabel: row.shelf_label ?? null, level: place.level, u: place.u },
    sub: [
      row.brand,
      priceText(row.price),
      row.shelf_label ? `in ${row.shelf_label}` : row.category_name,
    ].filter(Boolean),
  };
}

/** Editor preview: the shopper view fed from the editor's live map instead
 *  of a published store — what the owner sees is exactly what shoppers get. */
export interface ViewerPreview {
  payload: PublicStorePayload;
  onExit: () => void;
}

export default function ViewerPage({ preview }: { preview?: ViewerPreview }) {
  const { slug } = useParams<{ slug: string }>();
  const [params] = useSearchParams();
  const [data, setData] = useState<PublicStorePayload | null>(preview?.payload ?? null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  // the camera is open on a barcode; and what became of the last one read
  const [scanning, setScanning] = useState(false);
  const [scanNote, setScanNote] = useState('');
  // A store too big for its map lists the items it has loaded while nothing
  // is searched, this many at a time. "Show more" at the end of the list
  // brings the next of them, and asks the server for a page only once all
  // that is loaded is on show (lib/productPage) — never more than one page
  // on its way at a time.
  const [shown, setShown] = useState(BROWSE_ROWS);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreNote, setMoreNote] = useState('');
  /** the page on its way, if one is (state is a render behind a double tap) */
  const moreInFlight = useRef(false);
  /** the payload as last rendered: what a page on its way is merged into */
  const dataRef = useRef(data);
  dataRef.current = data;
  const [activeFloorId, setActiveFloorId] = useState('');
  const [focusPinLocationId, setFocusPinLocationId] = useState<string | null>(null);
  // the ITEM facing to ring inside the planogram (the map focus lands on the
  // group's pin, the highlight stays on the searched item)
  const [highlightFacingId, setHighlightFacingId] = useState<string | null>(null);
  // `box` set: frame that part of the floor (a section picked in the search), not just centre on the point
  const [focusCmd, setFocusCmd] = useState<{ x: number; y: number; seq: number; box?: Box & { keepTop?: number } } | null>(null);
  /** the deferred 2D zoom-to-pin from focusResult — cleared on unmount */
  const focusTimer = useRef<number>(0);
  const [viewport, setViewport] = useState<Viewport>({ scale: 15, tx: 0, ty: 0 });
  const [elements, setElements] = useState<MapElement[]>(() => preview?.payload.elements.map(parseElement) ?? []);
  const [shelfPopupId, setShelfPopupId] = useState<string | null>(null);
  // A tap on a shelf — the fixture itself or its group's titled pin — shows
  // the GROUP: its name and one way in, "View shelf". It used to open the
  // planogram straight away (the fixture) or to route the shopper to one item
  // of it (the pin); the shopper asked for the group, not for an item.
  const [groupSheetId, setGroupSheetId] = useState<string | null>(null);
  // A store with a loaded catalogue keeps its generated SKUs on the server:
  // the search goes there, and a shelf's planogram is fetched a stretch at a
  // time, as the shopper scrolls the shelf (useShelfWindow).
  const shelfWindow = useShelfWindow(data?.store.slug ?? null);
  const { open: shelfWin } = shelfWindow;
  /** where a catalogue item faces, as the server said it (an item picked twice is not asked twice) */
  const facingsOf = useRef(new Map<string, ShelfWindowSlot[]>());
  /** the catalogue items the shopper has been sent to — each one's pin on the map */
  const [remotePins, setRemotePins] = useState<Pin[]>([]);
  /** the item the map is focused on, in the payload or in the catalogue */
  const [focusProduct, setFocusProduct] = useState<Product | null>(null);
  const [sentTo, setSentTo] = useState<SentTo | null>(null);
  const focusSeq = useRef(0);
  const deepLinkAsked = useRef('');
  // the 3D camera pad starts hidden behind the struck-through camera toggle
  const [camPadOpen, setCamPadOpen] = useState(false);
  // the store opens in 3D unless this device chose 2D (Account → Settings)
  const [view3d, setView3d] = useState(() => getViewPref() === '3d');
  const [route, setRoute] = useState<FloorRoute | null>(null);
  // a section picked in the search — an aisle, a department, an area, a shelf group: its shelves light
  // up on the map, the walk is drawn to it and its shelf groups are listed in a card
  const [section, setSection] = useState<Section | null>(null);
  const [sheetProduct, setSheetProduct] = useState<Product | null>(null);
  // A15: on a phone the item's sheet opens as one row — its name, a way onto
  // the list, and the rest behind a turn — and the list of stops as one row
  // too; each unfolds on request, and a new item starts folded again
  const [sheetOpen, setSheetOpen] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const [tripOpen, setTripOpen] = useState(false);
  useEffect(() => setSheetOpen(false), [sheetProduct]);
  useEffect(() => setGroupOpen(false), [groupSheetId, section]);
  const [offline, setOffline] = useState(!navigator.onLine);
  // owned here so toggling 2D↔3D keeps the 3D angle
  const [cam3d, setCam3d] = useState<Camera3D | null>(null);
  // 2D programmatic zoom (the ＋/− pad) — MapCanvas animates the glide. A16:
  // the labels key names a zoom to land at instead (`to`, pixels to a metre)
  const [zoomCmd, setZoomCmd] = useState<{ k?: number; to?: number; seq: number } | null>(null);
  // A16: the labels key's "Departments" is the fitted view — both maps refit on a new signal
  const [fitSignal, setFitSignal] = useState(0);
  // A17: the search's switch for the map's own labels (SearchBox) — off while
  // a shopper reads the results, back on with a tap. It is this visit's only
  const [labelsHidden, setLabelsHidden] = useState(false);
  // …and in 3D the map tells the zoom of each frame; only the section it is in is kept in state
  const reportedZoom = useReportedZoom();
  // Phone layout: the layers under the top bar hang from the bar's REAL bottom
  // edge, measured and published as a CSS variable on the map. Its height
  // moves with wrapping, touch targets and the safe area — a hard-coded offset
  // overlapped the moment it did. The map's own size shapes the camera fit.
  const mapRef = useRef<HTMLDivElement>(null);
  const topBarRef = useRef<HTMLDivElement>(null);
  const [chrome, setChrome] = useState<{ w: number; h: number; top: number } | null>(null);
  const { user } = useAuth();
  const navigate = useNavigate();
  const { resolved } = useTheme();
  const sceneTheme = resolved === 'dark' ? DARK_THEME : MODERN_THEME;

  /** One tap from the shopper view into the owner's editor (login first if needed). */
  const goEdit = () => {
    if (preview) {
      preview.onExit();
      return;
    }
    if (!data) return;
    // the example maps belong to the demo account nobody can log into — send
    // their "Edit map" to the no-account sandbox copy instead of a dashboard
    // the visitor doesn't own
    if (data.store.slug.endsWith('-example')) {
      navigate(`/try/${data.store.slug}`);
      return;
    }
    const target = `/dashboard/stores/${data.store.id}`;
    navigate(user ? target : `/login?next=${encodeURIComponent(target)}`);
  };

  const switchView = (v: boolean) => {
    setView3d(v);
    setViewPref(v ? '3d' : '2d');
  };

  // WebGL could not be had (none on this device, or the GPU took its context
  // back): the 2D map stands in, and the reason is said until dismissed.
  // Not saved: the next device may well draw it.
  const [glNotice, setGlNotice] = useState(false);
  const glUnavailable = () => {
    setView3d(false);
    setGlNotice(true);
  };

  // the experimental switch on the 3D map of a big store: stock every shelf
  // with its product photos, not only the searched item's neighbourhood
  // (stocking.ts). Per device, and followed while open.
  const [stocking, setStocking] = useState<StockingPref>(getStockingPref);
  useEffect(() => {
    const follow = () => setStocking(getStockingPref());
    window.addEventListener(STOCKING_EVENT, follow);
    return () => window.removeEventListener(STOCKING_EVENT, follow);
  }, []);

  useEffect(() => {
    if (preview) return; // the editor keeps its own title
    if (data?.store.name) document.title = `${data.store.name} · StoreMap`;
    return () => {
      document.title = 'StoreMap — Find products in-store';
    };
  }, [data?.store.name, preview]);

  // A6: /s/:slug?p=<productId> deep-links straight to an item's route
  const deepLinked = useRef(false);
  // /s/:slug?list=<id,name,…> — a shopping list in the link routes the shopper
  // through every item as one trip (see the effect below)
  const listSeeded = useRef(false);
  // ?p=<id>&report=1: opened once per store, once the shopper is signed in
  // (declared here — the slug-change block below resets it)
  const reportOpened = useRef(false);
  /** the report link's item when the payload did not carry it: asked of the server once a store */
  const reportAsked = useRef('');
  const [listMisses, setListMisses] = useState<string[]>([]);
  // the misplaced-item report modal: the item it is about, or closed
  const [reportProduct, setReportProduct] = useState<Product | null>(null);
  // list tools on the trip panel — state lives here, above the loading /
  // not-found returns, so the hook count never changes between renders
  const [listCopied, setListCopied] = useState(false);
  const [listPasteOpen, setListPasteOpen] = useState(false);
  const [listPaste, setListPaste] = useState('');
  // what the pasted text matches in the payload — a unique contains-match per
  // line; anything ambiguous or unknown is left for the shopper to search
  const pastePreview = useMemo(() => {
    const lines = data ? linesToList(listPaste) : [];
    const ids = lines.map((l) => fuzzyMatch(l, data?.products ?? [])).filter((x): x is string => !!x);
    return { total: lines.length, found: ids.length, ids };
  }, [listPaste, data]);
  // navigating between stores must re-arm the deep link (/s/a?p=x → /s/b?p=y)
  const lastSlug = useRef(slug);
  if (lastSlug.current !== slug) {
    lastSlug.current = slug;
    deepLinked.current = false;
    listSeeded.current = false;
    reportOpened.current = false;
  }
  /** The focus, the facing to send to and the trip as they are at the moment
   *  an effect runs (each is assigned below, where it is made). The link's
   *  two effects read them through here: keyed on the store and on the link
   *  alone, they do not run again each time the map changes under them. */
  const focusResultRef = useRef<(target: SearchHit | Product, facing?: ProductLocation) => void>(() => {});
  const addToTripRef = useRef<(product: Product, facing?: ProductLocation) => void>(() => {});
  const nearestFacingRef = useRef<<T extends { location: ProductLocation }>(facings: T[]) => T | undefined>(() => undefined);
  useEffect(() => {
    if (!data || deepLinked.current) return;
    const p = params.get('p');
    if (!p) {
      deepLinked.current = true;
      return;
    }
    const product = data.products.find((x) => x.id === p || x.name === p);
    if (product) {
      deepLinked.current = true;
      focusResultRef.current(product);
      return;
    }
    // an item the payload did not carry (a catalogue's, or one past the map's
    // first page): ask the server for it, once
    if (!searchesOnServer(data) || deepLinkAsked.current === `${slug}:${p}`) return;
    deepLinkAsked.current = `${slug}:${p}`;
    api.publicProduct(data.store.slug, p)
      .then(({ product: found }) => {
        deepLinked.current = true;
        focusResultRef.current({ product: found, located: true, focusId: null, sub: [] });
      })
      .catch(() => {
        deepLinked.current = true;
      });
  }, [data, params, slug]);

  // /s/:slug?list=<id,name,…> — a shopping list in the link routes the shopper
  // through every item as one trip. Payload items resolve at once; catalogue
  // items (not in the payload) are asked of the server, as ?p= does. Entries
  // that match nothing are listed so the shopper knows what was not found.
  // /s/:slug?q=<words> — a search waiting in the link. A printed category
  // label sends the shopper here with the category's name: it goes into the
  // box, and the answers open under it. Once per link: changing the search
  // afterwards is the shopper's own doing.
  // A10: /s/:slug?q=<words> opens the map with a search waiting — what a printed
  // category label leaves in the box
  const qAsked = useRef('');
  useEffect(() => {
    const asked = params.get('q');
    // a label's text, not a page of it: the box holds 80 characters
    if (!data || !asked || asked.length > 80 || qAsked.current === `${slug}:${asked}`) return;
    qAsked.current = `${slug}:${asked}`;
    setQ(asked);
    setSearchOpen(true);
  }, [data, params, slug]);

  useEffect(() => {
    const list = params.get('list');
    if (!data || listSeeded.current || !list) return;
    listSeeded.current = true;
    const entries = parseListParam(list, data.products);
    entries.filter((e) => e.found).forEach((e) => e.product && addToTripRef.current(e.product));
    const misses = entries.filter((e) => !e.found).map((e) => e.raw);
    setListMisses(misses);
    // a store that keeps items on the server (a catalogue's, or all past the
    // map's first page) — give each miss one ask. Such an item has no pin in
    // the payload, so its facing must come from the server too (as
    // focusRemote does): addToTrip(place-less) would no-op.
    if (searchesOnServer(data)) {
      misses.forEach((raw) => {
        api.publicProduct(data.store.slug, raw)
          .then(({ product, facings }) => {
            facingsOf.current.set(product.id, facings);
            const chosen = nearestFacingRef.current(facings);
            if (!chosen) return; // the item is stocked nowhere on the map
            addToTripRef.current(product, chosen.location);
            setListMisses((m) => m.filter((x) => x !== raw));
          })
          .catch(() => { /* genuinely not in the store — it stays in the misses */ });
      });
    }
  }, [data, params]);

  // /s/:slug?p=<id>&report=1 — the shopper asked to report, was sent to sign
  // in, and came back to the same URL. The ?p= effect has already latched by
  // then, so the report flag opens the modal here, once signed in.
  useEffect(() => {
    if (reportOpened.current || !user || !data || params.get('report') !== '1') return;
    const id = params.get('p');
    const product = id ? data.products.find((x) => x.id === id) : undefined;
    if (product) {
      reportOpened.current = true;
      setReportProduct(product);
      return;
    }
    // an item the payload did not carry: the server knows it — asked once
    if (!id || !searchesOnServer(data) || reportAsked.current === `${data.store.slug}:${id}`) return;
    reportAsked.current = `${data.store.slug}:${id}`;
    api.publicProduct(data.store.slug, id)
      .then(({ product: found }) => {
        if (reportOpened.current) return;
        reportOpened.current = true;
        setReportProduct(found);
      })
      .catch(() => { /* not in the store: there is nothing to open a report on */ });
  }, [user, data, params]);

  // A8: viewer keyboard shortcuts (when not typing) — the handler is kept in
  // a ref so subscription happens once, not on every render
  const onKeyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  onKeyRef.current = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.key === '/') {
      e.preventDefault();
      document.querySelector<HTMLInputElement>('.search-float input')?.focus();
    } else if (e.key === '2') {
      switchView(false);
    } else if (e.key === '3') {
      switchView(true);
    } else if (e.key === 'Escape') {
      trip.clear();
      clearRoute();
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => onKeyRef.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  useEffect(() => () => window.clearTimeout(focusTimer.current), []);

  const previewPayload = preview?.payload;
  useEffect(() => {
    if (previewPayload) {
      // the editor's live map; keep the floor the shopper is on when it still exists
      setData(previewPayload);
      setElements(previewPayload.elements.map(parseElement));
      setActiveFloorId((id) => (previewPayload.floors.some((f) => f.id === id) ? id : previewPayload.floors[0]?.id ?? ''));
      return;
    }
    if (!slug) return;
    let live = true;
    api.publicStore(slug)
      .then((d) => {
        if (!live) return;
        setData(d);
        setElements(d.elements.map(parseElement));
        setActiveFloorId(d.floors[0]?.id ?? '');
        setShown(BROWSE_ROWS); // a map lists its items from the top
      })
      .catch((e: unknown) => {
        if (!live) return;
        setError((e instanceof Error && e.message) || 'Store not found');
      });
    return () => {
      live = false;
    };
  }, [slug, previewPayload]);

  const floor: Floor | null = useMemo(
    () => data?.floors.find((f) => f.id === activeFloorId) ?? data?.floors[0] ?? null,
    [data, activeFloorId]
  );

  // this floor's own elements: what the pins, the sections and every route work on
  const floorEls = useMemo(() => elements.filter((e) => e.floor_id === floor?.id), [elements, floor?.id]);

  // Every shelf group shows ONE map pin; its items are planogram-only
  // facings. Searches hit items, so each hit resolves to its group's pin
  // here — what the map can light up and route to.
  const groupPins = useMemo(
    () => buildGroupPins(data?.locations ?? [], elements.filter(isShelfRect)),
    [data, elements]
  );

  // The shelf a group pin belongs to: the persisted meta.shelfId wins; seeded
  // and legacy pins carry none, so fall back to the shelf the pin sits on.
  const shelfIdOfPin = (loc: { x: number; y: number; floor_id: string; meta?: string | null }): string | null => {
    const sid = metaString(metaOf(loc), 'shelfId', ''); // absent: the pin's position decides
    if (sid) return sid;
    return shelfContaining(loc.x, loc.y, elements.filter((e) => e.floor_id === loc.floor_id));
  };

  // (measured once the map and its bar exist — they mount after the load)
  const mapMounted = !!data && !!floor;
  useEffect(() => {
    const map = mapRef.current;
    const bar = topBarRef.current;
    if (!map || !bar) return;
    const measure = () => {
      const m = map.getBoundingClientRect();
      if (!m.width || !m.height) return;
      const top = Math.ceil(bar.getBoundingClientRect().bottom - m.top);
      map.style.setProperty('--viewer-top', `${top}px`);
      setChrome((c) => (c && c.w === m.width && c.h === m.height && c.top === top ? c : { w: m.width, h: m.height, top }));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(map);
    ro.observe(bar);
    measure();
    return () => ro.disconnect();
  }, [mapMounted]);
  /** Canvas width ÷ height — what the 3D camera is fitted to. */
  const aspect = chrome ? chrome.w / chrome.h : undefined;
  /** The map laid out as a phone's (the stylesheet's own line, 760 px). */
  const narrow = !!chrome && chrome.w <= 760;
  /** The 2D fit on a phone (portrait or rotated landscape): clear of the bar and controls. */
  const mapFit = useMemo(
    () => (chrome && (chrome.w <= 760 || chrome.h <= 500) ? { pad: 12, insets: { top: chrome.top + 8, bottom: chrome.h <= 500 ? 48 : 96 } } : undefined),
    [chrome]
  );

  // a store whose payload does not hold every item — one with a loaded
  // catalogue (the big-box examples) keeps its generated SKUs on the server,
  // and one too big for its map all but its first 2,000: the search goes there
  const isRemote = searchesOnServer(data);
  // …but only a catalogue draws a shelf from a window fetched for it: a store
  // that merely pages draws the pins it has loaded, as any store does
  const isCatalog = !!data?.catalog;
  const search = q.trim().toLowerCase();
  const hasSearch = search.length > 0;
  // the store's own items answer from the payload at once — a query of one
  // letter, and every query of a store searched in the browser — and stand in
  // when the server cannot be asked (offline, a server search that is down)
  const localHits = useMemo(() => (data ? searchHits(data, search, groupPins) : []), [data, search, groupPins]);
  const localHitsRef = useRef(localHits);
  localHitsRef.current = localHits;
  // A22: the server's answer on show, and the query it answers. A store whose
  // search goes to the server keeps it while the next query is looked up, so
  // the list changes once for a query — when its answer lands. It changed
  // twice: first to the store's own items the moment a letter was typed, then
  // to the server's — another list, in another order — so the rows shifted
  // under the shopper's thumb with every letter
  const [answer, setAnswer] = useState<{ q: string; hits: SearchHit[] }>({ q: '', hits: [] });
  useEffect(() => setAnswer({ q: '', hits: [] }), [data]);
  const remotePinsRef = useRef(remotePins);
  remotePinsRef.current = remotePins;
  // the queries the server is asked: two letters or more, on a store searched there
  const asks = isRemote && search.length >= 2;
  useEffect(() => {
    // an in-browser search: the server never sees it, so report it here — once
    // the keystrokes settle (the same debounce the server search uses), or
    // every prefix of the word would count as a search of its own
    if (!isRemote && data && search.length >= 2) {
      const timer = window.setTimeout(() => {
        api.searchEvent(data.store.slug, { q: search, hits: localHits.length });
      }, 500);
      return () => window.clearTimeout(timer);
    }
    if (!asks || !data) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      api.searchPublic(data.store.slug, search)
        .then((rows) => {
          if (!alive) return;
          // nothing found that can be shown: the payload's own items answer
          const own = () => setAnswer({ q: search, hits: localHitsRef.current });
          if (!rows.length) {
            own();
            return;
          }
          setAnswer({
            q: search,
            hits: rows.map((row) => {
              const hit = remoteHit(row);
              // the row of the item the map is on reads selected, as any hit's does
              const pin = remotePinsRef.current.find((x) => x.product.id === row.id);
              return pin ? { ...hit, focusId: pin.location.id } : hit;
            }),
          });
        })
        .catch(() => {
          /* offline, or the server's search is down: the payload's own items answer */
          if (alive) setAnswer({ q: search, hits: localHitsRef.current });
        });
    }, 160);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [search, asks, isRemote, data, localHits.length]);
  // a store too big for its map, nothing searched: the items it has loaded,
  // the first of them — "Show more" under the list brings the next
  const paged = !!data?.products_page;
  const browse = useMemo(
    () => (data?.products_page && !hasSearch ? browseHits(data, groupPins, shown) : []),
    [data, groupPins, hasSearch, shown]
  );
  const hits = !paged || hasSearch ? (asks ? answer.hits : localHits) : browse;
  // A22: the answer on show is an earlier query's while this one is looked up
  const searching = asks && answer.q !== search;
  const matching = useMemo(() => hits.map((h) => h.product), [hits]);
  const productIds = useMemo(() => new Set(matching.map((p) => p.id)), [matching]);
  // E3: the nav grid only changes with the fixtures — build it once, reuse for
  // every route/trip computation on this floor.
  const navGrid = useMemo<NavGrid | null>(
    () => (floor ? buildNavGrid(floor, elements.filter((e) => e.floor_id === floor.id)) : null),
    [floor, elements]
  );
  // multi-stop trip: the shopper's stops, and the walk between them
  const trip = useTrip({ floor, elements, navGrid });

  // the map preview stays clean — items appear only while searching, and the
  // selected item's pin remains afterwards
  const searchedPins: Pin[] = useMemo(() => {
    if (!data || !floor) return [];
    const tripIds = trip.stops.map((t) => t.product.id);
    const wanted = hasSearch
      ? productIds
      : focusProduct
        ? new Set([focusProduct.id, ...tripIds])
        : trip.stops.length
          ? new Set(tripIds)
          : null;
    if (!wanted) return [];
    // a match shows up as its GROUP's pin — the titled pin of every group
    // stocking it, never the item's own facing (items live inside the group
    // planogram). A legacy shelf without a group pin falls back to its plain
    // facings; an item whose facing resolves to no pin at all stays hidden.
    const floorLocs = data.locations.filter((l) => l.floor_id === floor.id);
    const out: Pin[] = [];
    for (const productId of wanted) {
      // a catalogue item shows as the pin it was sent to
      const sent = remotePins.find((x) => x.product.id === productId);
      if (sent) {
        out.push(sent);
        continue;
      }
      const product = data.products.find((p) => p.id === productId);
      if (!product) continue;
      const seen = new Set<string>();
      for (const facing of floorLocs) {
        if (facing.product_id !== productId) continue;
        const pin = groupPins.of(facing);
        if (seen.has(pin.id) || locationFlags(pin).groupOnly) continue;
        seen.add(pin.id);
        out.push({ location: pin, product });
      }
    }
    return out;
  }, [data, floor, productIds, hasSearch, focusProduct, remotePins, trip.stops, groupPins]);

  // the loaded items by id — every pin looks its item up here: a store that
  // pages grows with every page, and a lookup each stays cheap where a search
  // of the list for each pin would not
  const productById = useMemo(() => {
    const byId = new Map<string, Product>();
    for (const p of data?.products ?? []) if (!byId.has(p.id)) byId.set(p.id, p);
    return byId;
  }, [data]);
  // The store's own facings on the current floor (unfiltered) — what the
  // shelves are stocked with and what the planogram draws.
  const ownFloorId = floor?.id;
  const ownPins: Pin[] = useMemo(() => {
    if (!data || !ownFloorId) return [];
    return data.locations.flatMap((location) => {
      if (location.floor_id !== ownFloorId) return [];
      const product = productById.get(location.product_id);
      return product ? [{ location, product }] : [];
    });
  }, [data, productById, ownFloorId]);
  /** The pins of some shelves — each one's own group pin (a shelf with none of
   *  its own: its first plain facing), at most one per shelf. */
  const groupPinsOf = useCallback(
    (shelfIds: string[]): Pin[] => {
      const wanted = new Set(shelfIds);
      const byShelf = new Map<string, Pin>();
      for (const p of ownPins) {
        if (locationFlags(p.location).groupOnly) continue;
        const shelfId = groupPins.shelfIdOf(p.location);
        if (!shelfId || !wanted.has(shelfId)) continue;
        const seen = byShelf.get(shelfId);
        if (!seen || locationFlags(p.location).groupPin) byShelf.set(shelfId, p);
      }
      return [...byShelf.values()];
    },
    [ownPins, groupPins]
  );
  // A section picked again is kept as the object it already was (focusSection),
  // so this is rebuilt only for another section, or when the floor's pins are.
  const sectionPins = useMemo(() => (section ? groupPinsOf(section.shelfIds) : []), [section, groupPinsOf]);
  // while a section is showing and nothing is being searched, the maps carry its shelves' pins
  const pins: Pin[] = useMemo(() => (!hasSearch && section ? sectionPins : searchedPins), [hasSearch, section, sectionPins, searchedPins]);
  // …and its shelves are outlined
  const sectionHighlight = useMemo(() => (section && !hasSearch ? new Set(section.shelfIds) : undefined), [section, hasSearch]);
  // …and, for the maps, a catalogue item's pin where it is not one of them: a
  // shelf with no group pin of its own stands the item's facing in at its centre
  const floorPins: Pin[] = useMemo(() => {
    const extra = remotePins.filter((p) => p.location.floor_id === floor?.id && !ownPins.some((x) => x.location.id === p.location.id));
    return extra.length ? [...ownPins, ...extra] : ownPins;
  }, [ownPins, remotePins, floor?.id]);

  // the store's sections — its aisles, departments, areas and shelf groups — and those answering the search
  const sections = useMemo(() => (floor ? buildSections(floorEls, ownPins) : []), [floor, floorEls, ownPins]);
  // A22: read from the query the answer on show belongs to, so the store's
  // places and its items change together, once
  const answered = asks ? answer.q : search;
  const sectionHits = useMemo(() => searchSections(sections, answered), [sections, answered]);
  // A16: the label sections this floor has — the key lists no aisles for a shop with none
  const labelSections = useMemo(
    () => sectionsOfFloor({
      aisles: floorEls.some((e) => e.type === 'aisle' && !!e.label.trim()),
      sections: floorEls.some((e) => e.type === 'shelf' && !!e.label.trim()),
      items: floorPins.some((p) => locationFlags(p.location).groupPin),
    }),
    [floorEls, floorPins]
  );

  const shelfById = useCallback(
    (id: string | null | undefined): MapElement | null =>
      (id ? elements.find((e) => e.id === id && e.type === 'shelf') ?? null : null),
    [elements]
  );
  const selectedShelf = useMemo(() => shelfById(shelfPopupId), [shelfPopupId, shelfById]);
  // the group whose card is showing
  const groupSheet = useMemo(() => shelfById(groupSheetId), [groupSheetId, shelfById]);
  // the shelf the item in the sheet was sent to — powers the sheet's "View shelf" button
  const sheetShelf = useMemo(
    () => (sentTo && sentTo.productId === sheetProduct?.id ? shelfById(sentTo.shelfId) : null),
    [sentTo, sheetProduct?.id, shelfById]
  );
  // …and the sheet says where on that shelf to look, in the words of the planogram
  const sheetPlace = useMemo(() => {
    if (!sentTo || sentTo.productId !== sheetProduct?.id || !sentTo.shelfId || sentTo.u == null) return null;
    const shelf = shelfById(sentTo.shelfId);
    if (!shelf) return null;
    const n = sentTo.elsewhere;
    return {
      u: sentTo.u,
      text: `in ${groupDisplayName(shelf) ?? 'its shelf'} · ${whereOnShelf(sentTo.u, sentTo.level ?? 1, computeShelfLayout(shelf, [])?.levels ?? 1)}`,
      more: n > 0 ? ` · also in ${n} other ${n === 1 ? 'place' : 'places'} — this is the closest` : '',
    };
  }, [sentTo, sheetProduct?.id, shelfById]);

  const activeRoute = route && floor && route.floorId === floor.id ? route : null;
  const walkMin = activeRoute ? Math.max(1, Math.round(activeRoute.distanceM / WALK_M_PER_MIN)) : 0;

  // live announcement for screen readers (A3/G1): route/trip state as text
  const liveMessage = trip.result
    ? `Trip with ${trip.result.tour.order.length} stops, ${Math.round(trip.result.tour.totalM)} meters total, about ${Math.max(1, Math.round(trip.result.tour.totalM / WALK_M_PER_MIN))} minutes.`
    : activeRoute
      ? `Route to ${section?.name ?? focusProduct?.name ?? 'item'}: ${Math.round(activeRoute.distanceM)} meters, about ${walkMin} minute${walkMin === 1 ? '' : 's'}.`
      : '';

  // NOTE: kept above the loading/error early returns — the deep-link effect
  // can call it on a render that returned early (e.g. a floor-less store)
  /** Where the map is looking — what an equal walk comes down to (the 3D
   *  camera target in 3D, the map centre in 2D). */
  const viewRef = (): { x: number; y: number } | null => {
    const camTarget = view3d && cam3d ? { x: cam3d.tx, y: cam3d.ty } : null;
    if (camTarget) return camTarget;
    const mapEl = document.querySelector('.viewer-map');
    const mrect = mapEl ? mapEl.getBoundingClientRect() : undefined;
    return mrect && viewport.scale
      ? { x: (mrect.width / 2 - viewport.tx) / viewport.scale, y: (mrect.height / 2 - viewport.ty) / viewport.scale }
      : null;
  };

  /**
   * The pin a shopper is sent to for a facing: its group's titled pin. A shelf
   * with no pin of its own gets the facing itself, standing in at the shelf's
   * centre as a plain pin — a generated item's facing is planogram-only and
   * would never draw.
   */
  const pinFor = (facing: ProductLocation): ProductLocation | null => {
    const group = groupPins.of(facing);
    if (!locationFlags(group).groupOnly) return group;
    const shelf = shelfById(groupPins.shelfIdOf(facing));
    return shelf ? { ...facing, meta: JSON.stringify({ shelfId: shelf.id }) } : null;
  };

  /**
   * Of an item's facings, the one to send the shopper to. An item stocked in
   * more than one place goes to the closest, as a shopper in the store would:
   * the one with the shortest walk from the entrance — the route the map
   * draws. Facings equally far to walk (two of one shelf, above all) go to
   * the board nearest the middle, then to the one nearest where the map looks.
   */
  const nearestFacing = <T extends { location: ProductLocation }>(facings: T[]): T | undefined => {
    if (facings.length < 2) return facings[0];
    const ref = viewRef();
    const dist = (f: T) => {
      const p = pinFor(f.location);
      return p && ref ? Math.hypot(p.x - ref.x, p.y - ref.y) : Infinity;
    };
    // only the facings on this floor are worth routing; of an item with many,
    // only the few nearest the view
    const here = facings.filter((f) => f.location.floor_id === floor?.id);
    const candidates = [...(here.length ? here : facings)].sort((a, b) => dist(a) - dist(b)).slice(0, 6);
    let shortest = Infinity;
    const walked = candidates.map((f) => {
      const pin = pinFor(f.location);
      const on = pin ? data?.floors.find((x) => x.id === pin.floor_id) : null;
      const route = pin && on
        ? computeRoute(
            on, elements.filter((e) => e.floor_id === on.id), { x: pin.x, y: pin.y }, {},
            on.id === floor?.id ? navGrid ?? undefined : undefined
          )
        : null;
      const m = route ? route.distanceM : Infinity;
      shortest = Math.min(shortest, m);
      return { f, m };
    });
    if (!Number.isFinite(shortest)) return candidates[0];
    const tied = walked.filter((w) => w.m - shortest <= 1e-6).map((w) => w.f);
    if (tied.length === 1) return tied[0];
    const shelf = shelfById(groupPins.shelfIdOf(tied[0].location));
    return closestFacing(tied, (l) => pinFor(l), ref, (shelf ? computeShelfLayout(shelf, [])?.levels : undefined) ?? 3) ?? tied[0];
  };

  /** Send the map to an item: focus its pin, zoom to it, and draw the walk from the entrance. */
  const landOn = (product: Product, loc: ProductLocation | null) => {
    setFocusProduct(product);
    setGroupSheetId(null); // an item takes over from a group's card
    if (!loc || !data) return;
    const locFloor = data.floors.find((f) => f.id === loc.floor_id) ?? floor;
    if (!locFloor) return;
    const switching = floor ? loc.floor_id !== floor.id : true;
    if (switching) setActiveFloorId(loc.floor_id);
    setFocusPinLocationId(loc.id);
    // 2D keeps its zoom-to-pin behaviour
    focusTimer.current = window.setTimeout(
      () => setFocusCmd({ x: loc.x, y: loc.y, seq: (focusCmd?.seq ?? 0) + 1 }),
      switching ? 80 : 0
    );
    // a new item search starts from the store's original 3D angle
    setCam3d(fitCamera(locFloor, aspect));

    // walking route from the entrance to this product, on the product's floor
    // (the cached grid belongs to the floor on screen — reuse it for that one only)
    const sameFloor = floor?.id === loc.floor_id;
    const r = computeRoute(
      locFloor, elements.filter((e) => e.floor_id === loc.floor_id), { x: loc.x, y: loc.y }, {}, sameFloor ? navGrid ?? undefined : undefined
    );
    setRoute(r ? { floorId: loc.floor_id, points: r.points, distanceM: r.distanceM } : null);
  };

  // (focusResult calls focusRemote, declared just below it — a function
  // expression, bound by the time any handler or effect runs)

  /** Focus a search hit or an item. `facing` is one the shopper picked on a
   *  planogram: for a catalogue item that is the one to go to, not the closest. */
  const focusResult = (target: SearchHit | Product, facing?: ProductLocation) => {
    const product: Product = 'product' in target ? target.product : target;
    if (!data) return;
    // a picked search result is a click on that query (analytics; best-effort)
    if (search) api.searchEvent(data.store.slug, { q: search, clicked: product.id });
    // a catalogue item is not in the payload — the server says where it faces
    if (isRemote && !data.products.some((p) => p.id === product.id)) {
      void focusRemote(product, facing ?? null);
      return;
    }
    // the planogram rings the item's own facing — of an item stocked more
    // than once, the closest; the map focus below lands on its GROUP pin
    const facings = data.locations.filter((l) => l.product_id === product.id).map((location) => ({ location }));
    const own = nearestFacing(facings)?.location ?? null;
    setHighlightFacingId(own?.id ?? null);
    // where that facing sits on its shelf, from the layout the planogram draws
    const shelf = own ? shelfById(groupPins.shelfIdOf(own)) : null;
    const placed = own && shelf ? computeShelfLayout(shelf, [{ location: own, product }])?.bays.flatMap((b) => b.slots)[0] : undefined;
    setSentTo(
      own
        ? {
            productId: product.id, facingId: own.id, shelfId: shelf?.id ?? null,
            level: placed?.level ?? null, u: placed?.u ?? null,
            elsewhere: facings.filter((f) => groupPins.shelfIdOf(f.location) !== shelf?.id).length,
          }
        : null
    );
    setQ('');
    setSearchOpen(false);
    setSheetProduct(product);
    setSection(null); // …and from a section
    // a planogram-only facing has no map pin — head to its group's
    landOn(product, own ? pinFor(own) : null);
  };

  /** A catalogue item (not in the payload): the server says where it faces,
   *  then it lands on the map like any item. */
  nearestFacingRef.current = nearestFacing;
  focusResultRef.current = focusResult;

  /** A9: a barcode read off the pack — the server names the item, and the map
   *  goes to it as if it had been searched for. An item the store does not
   *  carry is said so under the search box — nothing else moves. */
  const scanned = async (code: string) => {
    setScanning(false);
    if (!data) return;
    const seq = ++focusSeq.current;
    try {
      const { product, facings } = await api.publicLookup(data.store.slug, code);
      // where it faces is in hand already: the map will not ask again
      facingsOf.current.set(product.id, facings);
      if (seq !== focusSeq.current) return;
      setScanNote('');
      focusResult(product);
    } catch {
      if (seq !== focusSeq.current) return;
      setScanNote(`No ${tv(data.store, 'item')} here has that barcode.`);
    }
  };

  const focusRemote = async (product: Product, picked: ProductLocation | null): Promise<void> => {
    if (!data) return;
    const seq = ++focusSeq.current;
    setQ('');
    setSearchOpen(false);
    setSheetProduct(product);
    setSection(null); // …and from a section
    let facings: ShelfWindowSlot[] = [];
    try {
      facings = facingsOf.current.get(product.id) ?? (await api.publicProduct(data.store.slug, product.id)).facings;
      facingsOf.current.set(product.id, facings);
    } catch {
      /* the server could not say where it faces: the item is shown, not placed */
    }
    if (seq !== focusSeq.current) return; // a newer pick superseded this one
    const chosen = (picked && facings.find((f) => f.location.id === picked.id)) || nearestFacing(facings);
    const place = chosen ? facingPlace(chosen.location) : null;
    const pin = chosen ? pinFor(chosen.location) : null;
    setHighlightFacingId(chosen?.location.id ?? null);
    setSentTo(
      chosen
        ? {
            productId: product.id, facingId: chosen.location.id, shelfId: place?.shelfId ?? null,
            level: place?.level ?? null, u: place?.u ?? null,
            elsewhere: facings.filter((f) => facingPlace(f.location).shelfId !== place?.shelfId).length,
          }
        : null
    );
    if (pin) setRemotePins((list) => (list.some((x) => x.product.id === product.id) ? list : [...list, { location: pin, product }]));
    landOn(product, pin);
  };

  /**
   * Send the shopper to a section of the store — an aisle, a department, an
   * area, a shelf group. Its shelves light up and are outlined, 2D frames it
   * (3D keeps the store-wide angle, as for an item), and the walk is drawn
   * from the entrance to the shelf of it that is nearest. A place with no
   * shelves (the restrooms, the checkouts) is walked to its middle.
   */
  const focusSection = (picked: Section) => {
    if (!data || !floor) return;
    setQ('');
    setSearchOpen(false);
    setSheetProduct(null);
    setGroupSheetId(null);
    setFocusProduct(null);
    setHighlightFacingId(null);
    setSentTo(null);
    // the same section again is left as the object it was: nothing downstream is rebuilt for it
    setSection((current) => (current?.key === picked.key ? current : picked));
    const middle = { x: (picked.box.x0 + picked.box.x1) / 2, y: (picked.box.y0 + picked.box.y1) / 2 };
    // the shelves nearest the entrance the shopper is taken to come from — of
    // those, the one with the shortest walk is where the route ends
    const start = pickStartPoint(floorEls, floor, middle);
    const nearest = groupPinsOf(picked.shelfIds)
      .map((pin) => ({ pin, d: Math.hypot(pin.location.x - start.x, pin.location.y - start.y) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, 3);
    let best: { pin: Pin | null; route: ReturnType<typeof computeRoute> } = { pin: null, route: null };
    const walk = (pin: Pin) => computeRoute(floor, floorEls, { x: pin.location.x, y: pin.location.y }, {}, navGrid ?? undefined);
    for (const { pin } of nearest) {
      const route = walk(pin);
      if (route && (!best.route || route.distanceM < best.route.distanceM)) best = { pin, route };
    }
    if (!best.route) best = { pin: null, route: computeRoute(floor, floorEls, middle, {}, navGrid ?? undefined) };
    setFocusPinLocationId(best.pin?.location.id ?? null);
    window.clearTimeout(focusTimer.current);
    // a card listing shelves is taller than one that only names a place
    setFocusCmd({
      ...middle, seq: (focusCmd?.seq ?? 0) + 1,
      box: { ...picked.box, keepTop: picked.shelfIds.length ? undefined : 96 },
    });
    setCam3d(fitCamera(floor, aspect));
    setRoute(best.route ? { floorId: floor.id, points: best.route.points, distanceM: best.route.distanceM } : null);
  };

  /** Close the planogram: nothing is on screen to fetch for. */
  const closeShelf = () => {
    setShelfPopupId(null);
    shelfWindow.stop();
  };

  /** Open a shelf's planogram — for a catalogue store around `u`, by default
   *  around the item the shopper is being sent to if it is on this shelf. */
  const openShelf = (shelfId: string, u?: number | null) => {
    setGroupSheetId(null);
    if (isCatalog) shelfWindow.load(shelfId, u ?? (sentTo?.shelfId === shelfId ? sentTo.u : null));
    setShelfPopupId(shelfId);
  };

  /** A tap on a shelf or on its group's pin: the group's card. The planogram
   *  is the card's one button, so a catalogue store fetches its start now. */
  const tapShelf = (shelfId: string) => {
    setSheetProduct(null);
    setGroupSheetId(shelfId);
    if (isCatalog) shelfWindow.load(shelfId, sentTo?.shelfId === shelfId ? sentTo.u : null);
  };

  const onPinTap = (productId: string) => {
    // a group's titled pin is the group — never the one item it happens to carry
    const pin = floorPins.find((x) => x.location.product_id === productId && locationFlags(x.location).groupPin);
    const shelfId = pin ? shelfIdOfPin(pin.location) : null;
    if (shelfId) {
      tapShelf(shelfId);
      return;
    }
    // a catalogue item's stand-in pin, or a plain (legacy) pin: that item
    const sent = remotePins.find((x) => x.product.id === productId);
    if (sent) {
      focusResult(sent.product, sent.location);
      return;
    }
    const p = data?.products.find((pr) => pr.id === productId);
    if (p) focusResult(p);
  };

  // Declared above the early returns on purpose: the keyboard handler (onKeyRef
  // above) is re-bound on every render, the "Store not found" screen included,
  // and Escape clears the route there too.
  const clearRoute = () => {
    setSection(null);
    setRoute(null);
    setFocusPinLocationId(null);
    setFocusProduct(null);
    setHighlightFacingId(null);
    setSentTo(null);
    setSheetProduct(null);
    trip.clear();
  };

  /** Add an item as the next trip stop (A1). `facing` is one the shopper
   *  picked on a planogram: for an item the payload did not carry (a
   *  catalogue's, or one past the map's first page) that was never searched
   *  for, it is the only way to know where the item stands. */
  const addToTrip = (product: Product, facing?: ProductLocation) => {
    const notInPayload = !data?.products.some((p) => p.id === product.id);
    const first = data?.locations.find((l) => l.product_id === product.id);
    const loc = notInPayload
      ? facing
        ? pinFor(facing)
        : (remotePins.find((x) => x.product.id === product.id)?.location ?? null)
      : // the trip stops at the item's GROUP pin — the same spot a search routes to
        first
        ? groupPins.of(first)
        : null;
    if (!loc) return;
    if (notInPayload) setRemotePins((list) => (list.some((x) => x.product.id === product.id) ? list : [...list, { location: loc, product }]));
    trip.add(product, loc);
    setSheetProduct(null);
  };
  addToTripRef.current = addToTrip;

    if (error) {
    return (
      <main className="viewer-error">
        <div className="empty-state card">
          <h3>Store not found</h3>
          <p>This store doesn't exist or isn't published yet.</p>
          <Link className="btn" to="/">StoreMap home</Link>
        </div>
      </main>
    );
  }
  if (!data || !floor) {
    return (
      <main className="viewer-loading" role="status">
        <p className="muted">Loading map…</p>
      </main>
    );
  }

  /**
   * "Show more" under the list of a store too big for its map: the next of
   * the items loaded — and once all of them are on show, one page more from
   * the server, whose items then follow. Nothing asks for a page but this,
   * and never while one is on its way.
   */
  const showMore = async () => {
    const d = data;
    if (!d.products_page || moreInFlight.current) return;
    setMoreNote('');
    if (moreToSee(d, shown) !== 'fetch') {
      setShown((n) => Math.min(d.products.length, n + BROWSE_ROWS)); // more of what is loaded
      return;
    }
    const cursor = d.products_page.next;
    if (!cursor) return;
    moreInFlight.current = true;
    setMoreBusy(true);
    try {
      const page = await api.publicProductsPage(d.store.slug, cursor);
      // the map may have been loaded again meanwhile, or another store
      // opened: a page goes only to the payload that asked for it
      const current = dataRef.current;
      const waiting = current?.products_page;
      if (!current || !waiting || waiting.next !== cursor) return;
      setData(mergePage({ ...current, products_page: waiting }, page));
      setShown((n) => n + BROWSE_ROWS);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) {
        setMoreNote(MORE_FAILED);
        return;
      }
      // the store changed since its map was loaded. Every change purges the
      // map, so loading it again brings a fresh first page and cursor: the
      // list starts again from there.
      const fresh = await api.publicStore(d.store.slug).catch(() => null);
      if (dataRef.current !== d) return;
      if (!fresh) {
        setMoreNote(MORE_FAILED);
        return;
      }
      setData(fresh);
      setElements(fresh.elements.map(parseElement));
      setShown(BROWSE_ROWS);
      setMoreNote('This store just changed — its list starts again from the top.');
    } finally {
      moreInFlight.current = false;
      setMoreBusy(false);
    }
  };

  // ---- list tools (handlers; their state lives with the other list state above) ----
  const copyListLink = async () => {
    if (!slug) return; // the editor preview has no public link
    const url = listUrl(window.location.origin, slug, trip.stops.map((t) => t.product.id));
    if (await copyToClipboard(url)) {
      setListCopied(true);
      setTimeout(() => setListCopied(false), 1500);
    }
  };

  const applyPastedList = (e: React.FormEvent) => {
    e.preventDefault();
    pastePreview.ids.forEach((id) => {
      const product = data?.products.find((p) => p.id === id);
      if (product) addToTrip(product);
    });
    setListPaste('');
    setListPasteOpen(false);
  };

  /** One camera-pad tap = one smooth glide (~0.45 s); per-frame eased chunks
   *  sum to 1, so a pan covers ~18% of the view and a zoom step is ×0.78. */
  const cam3dMove = (dirX: number, dirY: number, zoom: number, dt: number) => {
    // a camera not set yet adopts Map3D's default view on its first move
    setCam3d((c) => cameraStep(c ?? fitCamera(floor, aspect), dirX, dirY, zoom, dt));
  };

  // a search with several hits, or a browsed category, is a GROUP — light up
  // every matching item on the 3D map, not just the individually selected one
  const groupPinIds = pins.length > 1 ? pins.map((p) => p.location.id) : null;



  // a search lists its first 40; a store too big for its map lists its items as far as "Show more" has brought them
  const results = paged && !hasSearch ? hits : hits.slice(0, 40);
  // …and what "Show more" does next: nothing, once the store is on show whole
  const more = paged && !hasSearch ? moreToSee(data, shown) : null;

  // the section's card: its shelf groups, and the line under its name
  const sectionGroups = (section?.shelfIds ?? []).map((id) => shelfById(id)).filter((g): g is MapElement => !!g);
  const sectionNote = !section
    ? ''
    : [
        ...section.sub,
        // an aisle's line names its departments; how many shelves line it is said here
        ...(section.kind === 'aisle' ? [sectionGroups.length === 1 ? `1 ${tLower(data?.store, 'shelf')}` : `${sectionGroups.length} ${tLower(data?.store, 'shelves')}`] : []),
      ]
        .join(' · ') || (section.kind === 'area' ? 'Area of the store' : '');

  // what a group's card says under its name: how much the shelf holds. A
  // catalogue store's total arrives with the window the card has fetched.
  const ownCount = groupSheet ? computeShelfLayout(groupSheet, ownPins)?.bays.reduce((n, b) => n + b.slots.length, 0) ?? 0 : 0;
  const groupNote = !groupSheet
    ? ''
    : isCatalog
      ? shelfWin?.shelfId === groupSheet.id && shelfWin.strip
        ? `≈${shelfFacings(shelfWin.strip).toLocaleString('en-US')} products`
        : ''
      : `${ownCount} product${ownCount === 1 ? '' : 's'}`;
  // the planogram's direction line, for an item that faces elsewhere too
  const elsewhereNote =
    sentTo && sentTo.facingId === highlightFacingId && sentTo.elsewhere > 0
      ? `Also in ${sentTo.elsewhere} other ${sentTo.elsewhere === 1 ? 'place' : 'places'} — this is the closest.`
      : null;
  // the sheet's "＋ Add to list" needs to know where the item stands
  const canList =
    !!sheetProduct && (sentTo?.productId === sheetProduct.id || !!data?.locations.some((l) => l.product_id === sheetProduct.id));

  return (
    <div className="viewer-full">
      <div className={'viewer-map' + (view3d && camPadOpen ? ' pad-open' : '')} ref={mapRef}>
        {view3d ? (
            <Map3D
              floor={floor}
              elements={floorEls}
              pins={pins}
              focusPinId={focusPinLocationId}
              focusPinIds={groupPinIds}
              route={trip.line ?? activeRoute?.points ?? null}
              tripStops={trip.result ? trip.result.tour.order : undefined}
              stockPins={floorPins}
              fullStocking={stocking === 'all'}
              camera={cam3d}
              onCamera={setCam3d}
              theme={sceneTheme}
              zoomCommand={zoomCmd ?? undefined}
              fitSignal={fitSignal}
              onZoom={reportedZoom.report}
              showLabels={!labelsHidden}
              // A24: the ways in alone among the floating icons — an aisle keeps its name or its sign
              floatingIcons="entrances"
              onUnavailable={glUnavailable}
              onElementClick={(el) => el.type === 'shelf' && tapShelf(el.id)}
              onPinClick={onPinTap}
            />
        ) : (
          <MapCanvas
            floor={floor}
            elements={elements.filter((e) => e.floor_id === floor.id)}
            pins={pins}
            stockPins={floorPins}
            showDepartments={!hasSearch}
            showLabels={!labelsHidden}
            viewport={viewport}
            onViewport={setViewport}
            focusPinId={focusPinLocationId}
            highlightElementIds={sectionHighlight}
            focus={focusCmd ?? undefined}
            route={trip.line ?? activeRoute?.points ?? null}
            tripStops={trip.result ? trip.result.tour.order : undefined}
            onElementClick={(el) => el.type === 'shelf' && tapShelf(el.id)}
            onPinClick={onPinTap}
            zoomCommand={zoomCmd ?? undefined}
            fitSignal={fitSignal}
            fit={mapFit}
          />
        )}
        {/* the control column: on a phone the pan pad (3D) stacks above the zoom
            buttons along the right edge — display: contents elsewhere */}
        <div className="viewer-side">
          {view3d && (camPadOpen ? (
            <CameraPad onMove={cam3dMove} onClose={() => setCamPadOpen(false)} />
          ) : (
            <CameraToggle onOpen={() => setCamPadOpen(true)} />
          ))}
          {/* A16: the labels-by-zoom key over the zoom buttons, on either map. In
              3D the zoom is the one the map reports; in 2D it is the viewport's */}
          <div className="zoom-stack">
            <LabelZoomKey
              current={view3d ? reportedZoom.section : sectionAt(viewport.scale)}
              sections={labelSections}
              onZoomTo={(ppm) => setZoomCmd({ to: ppm, seq: (zoomCmd?.seq ?? 0) + 1 })}
              onFit={() => setFitSignal((n) => n + 1)}
            />
            <ZoomPad onZoom={(dir) => setZoomCmd({ k: dir > 0 ? 1.3 : 0.77, seq: (zoomCmd?.seq ?? 0) + 1 })} />
          </div>
          {/* only where it makes a difference: a small store stocks every shelf as it is —
              and not at all while shelf photos are off for now (A12) */}
          {view3d && SHELF_STOCKING && floorPins.length > HEAVY_PINS && (
            <button
              type="button"
              className="stocking-toggle"
              aria-pressed={stocking === 'all'}
              aria-label={`Shelf photos: ${stocking === 'all' ? 'on every shelf' : 'only around a searched item'} (experimental). Click for ${stocking === 'all' ? 'only those around a searched item' : 'every shelf'}`}
              title={stocking === 'all'
                ? 'Experimental: every shelf of this store is stocked with its product photos. Click to draw them only around a searched item.'
                : 'A store this size shows its shelf photos only around a searched item. Click to stock every shelf with them — experimental, and demanding on this device.'}
              onClick={() => setStockingPref(stocking === 'all' ? 'near' : 'all')}
            >
              Photos
            </button>
          )}
        </div>

        <div className="viewer-ui-top" ref={topBarRef}>
          <div className="store-pill" title={data.store.hours || undefined}>
            {data.store.logo_url && <img src={data.store.logo_url} alt="" width={26} height={26} />}
            <span className="store-pill-name">
              {data.store.name}
              {formatStoreHours(data.store.hours) && (
                <span className="store-pill-hours">{formatStoreHours(data.store.hours)}</span>
              )}
            </span>
          </div>
          <button
            className={'edit-btn' + (preview ? '' : ' icon-only')}
            onClick={goEdit}
            title={preview ? 'Leave the shopper preview' : 'Open this map in the editor'}
            aria-label={preview ? undefined : 'Edit map'}
          >
            {preview ? '◀ Back to editor' : (
              <>
                ✎<span className="edit-btn-word"> Edit map</span>
              </>
            )}
          </button>
          <SearchBox
            value={q}
            onChange={setQ}
            hits={results}
            onPick={(hit) => focusResult(hit)}
            sections={sectionHits}
            searching={searching}
            onPickSection={focusSection}
            activeSectionKey={section?.key ?? null}
            open={searchOpen}
            setOpen={setSearchOpen}
            onScan={() => setScanning(true)}
            labelsHidden={labelsHidden}
            onToggleLabels={() => setLabelsHidden((hidden) => !hidden)}
            // a phone's field is narrow (A15): the example is the first thing to go
            placeholder={narrow
              ? `Search for ${withArticle(tv(data?.store, 'item'))}…`
              : `Search for ${withArticle(tv(data?.store, 'item'))}… e.g. ${tv(data?.store, 'example')}`}
            focusedId={focusPinLocationId}
            // under the list of a store too big for its map: the next of its items, a page at a time
            footer={
              more && (
                <div style={{ display: 'grid', justifyItems: 'center', gap: 6, padding: '6px 10px 4px' }}>
                  {moreNote && (
                    <span role="status" className="muted" style={{ fontSize: 13, textAlign: 'center' }}>
                      {moreNote}
                    </span>
                  )}
                  <button type="button" className="btn sm" onClick={showMore} disabled={moreBusy}>
                    {moreBusy ? 'Loading more…' : 'Show more products'}
                  </button>
                  <span className="muted" style={{ fontSize: 12 }}>
                    1–{Math.min(shown, data.products.length).toLocaleString('en-US')} of {data.products_page!.total.toLocaleString('en-US')} products
                  </span>
                </div>
              )
            }
          />
          <div className="view-toggle" aria-label="Map view mode">
            <button className={!view3d ? 'active' : ''} aria-pressed={!view3d} onClick={() => switchView(false)}>
              2D
            </button>
            <button className={view3d ? 'active' : ''} aria-pressed={view3d} onClick={() => switchView(true)}>
              3D
            </button>
          </div>
          <ThemeSettings />
          {/* phones: the bar wraps right here — identity and view on one row, search below */}
          <span className="viewer-top-break" aria-hidden />
        </div>

        {/* the stack: on a phone these share the bottom-left, one above the other — display: contents elsewhere */}
        <div className="viewer-stack">
          {/* a barcode the store does not carry — said here, where the shopper is looking */}
          {scanNote && (
            <div className="viewer-note" role="status">
              {scanNote}
              <button type="button" className="route-badge-x" onClick={() => setScanNote('')} aria-label="Dismiss">✕</button>
            </div>
          )}
          {activeRoute && !hasSearch && (
            <div className="route-badge">
              <span className="route-badge-dot" aria-hidden />
              <button className="route-badge-x" onClick={clearRoute} aria-label="Clear route">
                ✕
              </button>
            </div>
          )}

          {data.floors.length > 1 && (
            <div className="floor-float">
              <div className="floor-tabs">
                {data.floors.map((f) => (
                  <button
                    key={f.id}
                    className={`floor-tab ${f.id === floor.id ? 'active' : ''}`}
                    onClick={() => { setActiveFloorId(f.id); setFocusPinLocationId(null); setFocusProduct(null); setHighlightFacingId(null); }}
                  >
                    {f.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {offline && !preview && (
            <div className="offline-banner">⚡ Offline — showing the saved map. Search and routes still work.</div>
          )}

          {glNotice && !preview && (
            // the pill above it, with a way to shut it: the stack on a phone
            // ignores taps, so the banner opts back in for its button's sake
            <div
              className="offline-banner"
              role="status"
              style={{ pointerEvents: 'auto', width: 'max-content', maxWidth: 'calc(100% - 24px)', ...(offline ? { top: 'calc(var(--viewer-top, 66px) + 44px)' } : null) }}
            >
              This device can't draw the 3D map — showing the 2D plan instead.
              <button className="route-badge-x" style={{ color: 'inherit', verticalAlign: 'middle' }} onClick={() => setGlNotice(false)} aria-label="Dismiss">
                ✕
              </button>
            </div>
          )}

          {/* live text for screen readers (A3/G1) */}
          <div aria-live="polite" className="sr-only">{liveMessage}</div>

          {/* a tapped shelf or group: its name, and the one way in */}
          {groupSheet && (
            <div className={`product-sheet group-sheet card${groupOpen ? ' open' : ''}`} role="dialog" aria-label={groupDisplayName(groupSheet) ?? tv(data?.store, 'shelf')}>
              <span className="dot" style={{ background: groupSheet.color || '#2f6f3e' }} />
              <div className="sheet-info">
                <b>{groupDisplayName(groupSheet) ?? tv(data?.store, 'shelf')}</b>
                {groupNote && <span>{groupNote}</span>}
              </div>
              <button className="route-badge-x" onClick={() => setGroupSheetId(null)} aria-label="Close">✕</button>
              <div className="sheet-actions">
                <button className="btn sm primary" onClick={() => openShelf(groupSheet.id)}>
                  ▦ View shelf
                </button>
              </div>
            </div>
          )}

          {/* a section picked in the search: its name, and the shelf groups inside it (a group's card
              takes its place while that is open, and gives it back when closed) */}
          {section && !groupSheet && !sheetProduct && (
            <div className={`product-sheet group-sheet section-sheet card${groupOpen ? ' open' : ''}`} role="dialog" aria-label={section.name}>
              <span className="dot" style={{ background: section.color }} />
              <div className="sheet-info">
                <b>{section.name}</b>
                {sectionNote && <span>{sectionNote}</span>}
              </div>
              <button className="route-badge-x" onClick={clearRoute} aria-label="Close">✕</button>
              {sectionGroups.length > 0 && (
                <button
                  className="sheet-toggle"
                  onClick={() => setGroupOpen((v) => !v)}
                  aria-expanded={groupOpen}
                  aria-label={groupOpen ? 'Fewer' : `The ${sectionGroups.length === 1 ? 'shelf' : 'shelves'} in this section`}
                >
                  <span aria-hidden>{groupOpen ? '⌃' : '⌄'}</span>
                </button>
              )}
              {sectionGroups.length > 0 && (
                <div className="sheet-groups" aria-label="Shelves in this section">
                  {sectionGroups.map((g) => (
                    <button key={g.id} className="dir-cat" onClick={() => tapShelf(g.id)} title="Show this shelf">
                      <span className="dot" style={{ background: g.color || section.color }} aria-hidden />
                      {groupDisplayName(g) ?? tv(data?.store, 'shelf')}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* A4: selected-item sheet — photo · name · where to look · close, then the actions.
              A15: on a phone it opens as one row — the name, ＋ onto the list, and the rest behind a turn */}
          {sheetProduct && (
            <div className={`product-sheet card${sheetOpen ? ' open' : ''}`}>
              {sheetProduct.image_url || sheetProduct.image_crop_url
                ? <img src={sheetProduct.image_crop_url || sheetProduct.image_url} alt="" width={40} height={40} style={{ borderRadius: 8, objectFit: 'contain', background: 'var(--chip)' }} />
                : <span className="dot" style={{ background: sheetProduct.category_color || '#2f6f3e' }} />}
              <div className="sheet-info">
                <b>{sheetProduct.name}</b>
                <span className="sheet-fine">
                  {[sheetProduct.brand, priceText(sheetProduct.price), sheetProduct.category_name]
                    .filter(Boolean)
                    .join(' · ') || ' '}
                </span>
                  {sheetPlace && (
                    <span className="sheet-where">
                      {sheetPlace.text}
                      {sheetPlace.more}
                    </span>
                  )}
              </div>
              <button className="route-badge-x" onClick={() => setSheetProduct(null)} aria-label="Close">✕</button>
              <button
                className="sheet-toggle"
                onClick={() => setSheetOpen((v) => !v)}
                aria-expanded={sheetOpen}
                aria-label={sheetOpen ? 'Less about this item' : 'More about this item'}
              >
                <span aria-hidden>{sheetOpen ? '⌃' : '⌄'}</span>
              </button>
              <button className="btn sm primary sheet-quick" onClick={() => addToTrip(sheetProduct)} disabled={!canList} aria-label="Add to list" title="Add to list">
                ＋
              </button>
              <div className="sheet-actions">
                <button className="btn sm" onClick={() => addToTrip(sheetProduct)} disabled={!canList}>
                  ＋ Add to list
                </button>
                {sheetShelf && (
                  <button
                    className="btn sm"
                    title="See this shelf's planogram around the item"
                    onClick={() => openShelf(sheetShelf.id, sheetPlace?.u)}
                  >
                    ▦ View shelf
                  </button>
                )}
                {!preview && (
                  <button className="btn sm" title="Tell the store this item is not where the map shows it" onClick={() => setReportProduct(sheetProduct)}>
                    ⚑ Report
                  </button>
                )}
              </div>
            </div>
          )}

          {reportProduct && slug && (
            <ReportModal slug={slug} product={reportProduct} onClose={() => setReportProduct(null)} />
          )}

          {/* the camera on a barcode, until one is read or the shopper closes it */}
          {scanning && <BarcodeScanner onCode={scanned} onClose={() => setScanning(false)} />}

          {/* A1/A2/A3: multi-stop trip panel — and the "not in this store" note
              stacked above it. One positioned wrapper: the note follows the
              panel's height, so the two never overlap. */}
          <div className="trip-stack">
          {trip.stops.length > 0 && (
            <div className={`trip-panel card${tripOpen ? ' open' : ''}`}>
              {/* A15: on a phone the list is one row until it is asked to unfold */}
              <div className="row-between" style={{ marginBottom: 4 }}>
                <button type="button" className="trip-toggle" onClick={() => setTripOpen((v) => !v)} aria-expanded={tripOpen}>
                  <b>
                    Trip · {trip.stops.length} stop{trip.stops.length === 1 ? '' : 's'}
                    {trip.result ? ` · ${Math.round(trip.result.tour.totalM)} m · ≈${Math.max(1, Math.round(trip.result.tour.totalM / WALK_M_PER_MIN))} min` : ''}
                  </b>
                  <span className="trip-chev" aria-hidden>{tripOpen ? '⌃' : '⌄'}</span>
                </button>
                <button className="route-badge-x" onClick={trip.clear} aria-label="Clear trip">✕</button>
              </div>
              {trip.result ? (
                <ol className="trip-steps">
                  {trip.result.legs.map((leg, i) => (
                    <li key={i}>
                      <span className="step-n">{i + 1}</span>
                      <span className="step-text">
                        <b>{leg.to}</b>
                        <span>{leg.text}</span>
                      </span>
                      <button
                        className="route-badge-x"
                        aria-label={`Remove ${leg.to}`}
                        onClick={() => trip.remove(leg.productId)}
                      >
                        ✕
                      </button>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>Routing…</p>
              )}
              {/* share this list, or bring one in (a receipt, an order, a note) */}
              <div className="trip-tools">
                <button className="btn sm" onClick={copyListLink} disabled={listCopied}>
                  {listCopied ? 'Link copied ✓' : 'Copy list link'}
                </button>
                <button className="btn sm" onClick={() => setListPasteOpen((v) => !v)} aria-expanded={listPasteOpen}>
                  Paste a list
                </button>
              </div>
              {listPasteOpen && (
                <form className="trip-paste" onSubmit={applyPastedList}>
                  <textarea
                    className="textarea"
                    rows={3}
                    placeholder="One item per line — e.g. pasted from an order or a receipt"
                    value={listPaste}
                    onChange={(e) => setListPaste(e.target.value)}
                    aria-label="Paste a list"
                  />
                  <div className="row-between">
                    <span className="muted" style={{ fontSize: 12 }}>
                      {pastePreview.found} of {pastePreview.total} matched
                      {pastePreview.total > 0 && pastePreview.found < pastePreview.total ? ' — the rest stay as text to search for' : ''}
                    </span>
                    <button className="btn sm primary" type="submit" disabled={!pastePreview.total}>Add to trip</button>
                  </div>
                </form>
              )}
            </div>
          )}
          {listMisses.length > 0 && trip.stops.length > 0 && (
            <div className="trip-misses card" role="status">
              <b>Not in this store ({listMisses.length})</b>
              <p className="muted" style={{ fontSize: 12.5, margin: '4px 0 0' }}>
                {listMisses.join(', ')}
              </p>
            </div>
          )}
          </div>

          {!activeRoute && !searchOpen && (
            <div className="map-hint map-hint-center">
              {/* A24: in 3D the aisle marks that were hovered to peek inside are gone from a shopper's map, so
                  the fine pointer is told what the coarse one always was: the search is the way in */}
              <span className="hint-fine">
                {view3d
                  ? `Search for ${withArticle(tv(data?.store, 'item'))} to see the route`
                  : `Hover or tap ${withArticle(tv(data?.store, 'shelf'))} to see what's on it · pinch or scroll to zoom`}
              </span>
              <span className="hint-coarse">
                {view3d
                  ? `Search for ${withArticle(tv(data?.store, 'item'))} to see the route`
                  : `Tap ${withArticle(tv(data?.store, 'shelf'))} to see what's on it · pinch to zoom`}
              </span>
            </div>
          )}
        </div>

        {!preview && (
          <Link to="/" className="powered-by" aria-label="item.place — home">
            <span className="powered-mark" aria-hidden>▦</span>
            <BlockText text="item.place" cell={1.7} />
          </Link>
        )}

        {selectedShelf && (
          <ShelfDetail
            shelf={selectedShelf}
            pins={ownPins}
            // a catalogue store's planogram is its strip, fetched stretch by stretch
            shelfStrip={isCatalog ? (shelfWin?.shelfId === selectedShelf.id ? shelfWin.strip : null) : undefined}
            windowLoading={isCatalog && shelfWin?.shelfId === selectedShelf.id && shelfWin.loading}
            openAt={shelfWin?.shelfId === selectedShelf.id ? shelfWin.openAt : null}
            // …which is asked for around whatever of the shelf is on screen
            onVisibleStretch={isCatalog ? shelfWindow.seeStretch : undefined}
            elsewhere={elsewhereNote}
            // a catalogue shelf's planogram rings the item sent to, and only
            // that (the focused group's pin is no item of the planogram)
            highlightLocationId={isCatalog ? highlightFacingId : highlightFacingId ?? focusPinLocationId}
            onClose={closeShelf}
            onAddToList={addToTrip}
            onPickProduct={(p, facing) => {
              closeShelf();
              focusResult(p, facing);
            }}
          />
        )}
      </div>
    </div>
  );
}
