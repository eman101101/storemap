// The activity log's actions are listed once for both packages, in shared/.
import type { AuditAction } from '../../shared/auditActions';

/** Shared types mirroring the backend API rows. */

export interface User {
  id: string;
  email: string;
  name: string;
  avatar_url: string;
  provider: string;
  /** Photo storage: bytes used against the account's quota — 200 MB free
   *  (about 1,000 photos), 10 GB while the Photo plan is active. */
  photo_bytes_used?: number;
  photo_bytes_quota?: number;
  /** Present on every signed-in account: whether it is on the Photo plan. */
  photo_plan?: PhotoPlan;
}

export interface PhotoPlan {
  active: boolean;
  /** ISO date the current month is paid through ('' when not on the plan). */
  renews_at: string;
  /** Set once the plan has been cancelled: it ends on this date instead. */
  cancel_at: string;
  gb: number;
  price_cents: number;
}

export interface AuthInfo {
  user: User | null;
  /** Which sign-ins this instance offers. `hankoApiUrl` is the tenant URL the
   *  <hanko-auth> widget registers against (public — the browser calls it). */
  providers: {
    hanko: boolean;
    hankoApiUrl?: string;
    /** The Photo plan, when this instance sells it (Stripe configured). */
    photoPlan?: { available: boolean; priceCents: number; gb: number };
  };
}

export interface Store {
  id: string;
  owner_id: string;
  name: string;
  slug: string;
  address: string;
  description: string;
  phone: string;
  website: string;
  hours: string;
  logo_url: string;
  is_public: boolean;
  /** 'free' | 'pro' — pro unlocks paid-tier features on hosted instances. */
  plan: string;
  /** Canonical public link (server-built from PUBLIC_BASE_URL) — QR codes encode this. */
  shareUrl?: string;
  /** Listed in the public directory (verified ownership). */
  directory?: boolean;
  verified_at?: string | null;
  /** What kind of place this is — drives the vocabulary ('store' | 'warehouse' | …). */
  kind?: string;
  created_at: string;
  updated_at: string;
}

/** Search analytics for one store over a period (GET …/analytics/search). */
export interface SearchAnalytics {
  days: number;
  totalSearches: number;
  totalClicks: number;
  clickRate: number;
  top: { q: string; searches: number; hits: number; clicks: number }[];
  /** searched for and found nothing — the "not in store" list */
  notFound: { q: string; searches: number }[];
  daily: { day: string; searches: number; misses: number }[];
}

/** A misplaced-item report (GET …/reports). */
export interface ItemReport {
  id: string;
  product_id: string;
  product_name: string;
  note: string;
  status: 'open' | 'resolved' | 'dismissed';
  created_at: string;
  resolved_at: string | null;
  reporter_email: string | null;
  shelf_id: string | null;
}

/** A store in the public directory (GET /api/public/stores). */
export interface DirectoryStore {
  id: string;
  name: string;
  slug: string;
  address: string;
  description: string;
  logo_url: string;
  lat: number | null;
  lng: number | null;
  kind: string;
  verified_at: string | null;
  floor_count: number;
  product_count: number;
  distance_km?: number;
}

export interface StoreSummary extends Store {
  floor_count?: number;
  product_count?: number;
  views?: number;
}

export interface Floor {
  id: string;
  store_id: string;
  name: string;
  level: number;
  width_m: number;
  height_m: number;
  background_url: string;
}

export type ElementType = 'wall' | 'shelf' | 'aisle' | 'zone' | 'entrance' | 'exit' | 'poi';
export type ElementShape = 'rect' | 'polygon' | 'polyline' | 'point';

export interface RectGeom { x: number; y: number; w: number; h: number; rot: number }
export interface PointGeom { x: number; y: number }
export type PolyGeom = [number, number][];

export interface MapElementRow {
  id: string;
  floor_id: string;
  type: ElementType;
  shape: ElementShape;
  geometry: string; // JSON
  label: string;
  color: string;
  meta: string;
  z_index: number;
}

/** What every fixture on the floor carries, however it is drawn. */
export type ElementBase = Omit<MapElementRow, 'geometry' | 'shape'>;

/** An element with its geometry parsed. `shape` says which geometry `geom`
 *  holds, so a check of the one narrows the other: inside `el.shape === 'rect'`,
 *  `el.geom` is a RectGeom with no cast. */
export interface RectElement extends ElementBase { shape: 'rect'; geom: RectGeom }
export interface PointElement extends ElementBase { shape: 'point'; geom: PointGeom }
export interface PolyElement extends ElementBase { shape: 'polyline' | 'polygon'; geom: PolyGeom }
export type MapElement = RectElement | PointElement | PolyElement;

/** The three kinds of element, as guards — for a filtered list or a branch. */
export function isRectElement(el: MapElement): el is RectElement {
  return el.shape === 'rect';
}
export function isPointElement(el: MapElement): el is PointElement {
  return el.shape === 'point';
}
export function isPolyElement(el: MapElement): el is PolyElement {
  return el.shape === 'polyline' || el.shape === 'polygon';
}

/** A shelf drawn as a rectangle — the kind that has a planogram and holds pins.
 *  TypeScript narrows a filtered list only through a named predicate, so
 *  `els.filter(isShelfRect)` is a `RectElement[]` where
 *  `els.filter((el) => el.type === 'shelf' && el.shape === 'rect')` is not. */
export function isShelfRect(el: MapElement): el is RectElement {
  return el.type === 'shelf' && el.shape === 'rect';
}

export function isRect(g: unknown): g is RectGeom {
  return typeof g === 'object' && g !== null && 'w' in g && 'h' in g && 'rot' in g;
}
export function isPoint(g: unknown): g is PointGeom {
  return typeof g === 'object' && g !== null && 'x' in g && 'y' in g && !('w' in g) && !Array.isArray(g);
}
export function isPoly(g: unknown): g is PolyGeom {
  return Array.isArray(g);
}

/** An element of the given shape. The geometry is taken to match it — the one
 *  way to build one from loose parts (a database row, a template, a test). */
export function makeElement(base: ElementBase, shape: 'rect', geom: RectGeom): RectElement;
export function makeElement(base: ElementBase, shape: 'point', geom: PointGeom): PointElement;
export function makeElement(base: ElementBase, shape: 'polyline' | 'polygon', geom: PolyGeom): PolyElement;
export function makeElement(base: ElementBase, shape: ElementShape, geom: unknown): MapElement;
export function makeElement(base: ElementBase, shape: ElementShape, geom: unknown): MapElement {
  switch (shape) {
    case 'rect':
      return { ...base, shape, geom: geom as RectGeom };
    case 'point':
      return { ...base, shape, geom: geom as PointGeom };
    default:
      return { ...base, shape, geom: geom as PolyGeom };
  }
}

/** The same element with new geometry of its own kind. */
export function withGeom<E extends MapElement>(el: E, geom: E['geom']): E {
  return { ...el, geom } as E;
}

export function parseElement(row: MapElementRow): MapElement {
  const { geometry, shape, ...base } = row;
  let geom: unknown;
  try {
    geom = JSON.parse(geometry);
  } catch {
    geom = { x: 0, y: 0 };
  }
  return makeElement(base, shape, geom);
}

export function elementToRow(el: MapElement): MapElementRow {
  return { ...el, geometry: JSON.stringify(el.geom) };
}

export interface Category {
  id: string;
  store_id: string;
  name: string;
  color: string;
  icon: string;
}

export interface Product {
  id: string;
  store_id: string;
  category_id: string | null;
  name: string;
  brand: string;
  sku: string;
  barcode: string;
  description: string;
  price: number | null;
  image_url: string;
  /** owner-cropped variant — the planogram tiles show this by default */
  image_crop_url: string;
  category_name?: string;
  category_color?: string;
}

export interface ProductLocation {
  id: string;
  product_id: string;
  floor_id: string;
  x: number;
  y: number;
  rot: number;
  meta: string;
  /** Persisted pin→shelf association (mirrored in meta.shelfId). */
  shelfId?: string | null;
}

/** A product's pin on the map: where it stands, and the item it stands for. */
export interface MapPin {
  location: ProductLocation;
  product: Product;
}

/** Group-model flags on a location's meta — one `groupPin` per shelf group
 *  (the titled map pin, sized to the group) and `groupOnly` on planogram-only
 *  facings that never draw as pins. The whole app keys off these two flags. */
export function locationFlags(l: { meta?: string | null }): { groupPin: boolean; groupOnly: boolean } {
  const m = metaOf(l);
  return { groupPin: !!m.groupPin, groupOnly: !!m.groupOnly };
}

/** A group's display name: the owner shelf can carry a dedicated group name
 *  (meta.groupName) defined independently of the shelf's own label — renaming
 *  one never renames the other. Falls back to the shelf label. */
export function groupDisplayName(shelf: { label: string; meta?: string } | null | undefined): string | null {
  if (!shelf) return null;
  const m = metaOf(shelf);
  if (typeof m.groupName === 'string' && m.groupName.trim()) return m.groupName;
  return shelf.label || null;
}

export type MemberRole = 'owner' | 'manager' | 'layout' | 'stock' | 'viewer';

/** The two write powers, checked by name — Layout has the map, Stock the
 *  catalogue, Manager and Owner both (the servers enforce the same split). */
export const canEditMap = (r: MemberRole): boolean => r === 'owner' || r === 'manager' || r === 'layout';
export const canEditCatalog = (r: MemberRole): boolean => r === 'owner' || r === 'manager' || r === 'stock';
export const canManageSettings = (r: MemberRole): boolean => r === 'owner' || r === 'manager';

export interface StoreMember {
  user_id: string;
  email: string;
  name: string;
  role: MemberRole;
  joined_at?: string;
  /** Who invited this member (their user id) and their display name. Neither
   *  is there for the owner, nor for a member from before senders were recorded;
   *  the name is null once the inviter's account is gone. */
  invited_by?: string;
  invited_by_name?: string | null;
}

/** Every action the activity log records — the list the Worker writes is the one this shows (shared/auditActions.ts, which both compile). */
export type { AuditAction };

/** One entry of a store's activity log (GET /api/stores/:id/audit). */
export interface AuditEntry {
  id: string;
  action: AuditAction;
  actor_id: string;
  /** The actor's display name; "a removed account" once their account is gone. */
  actor_name: string;
  actor_email: string;
  /** What the action was done to: a user id, an email, a key's id… ('' when nothing in particular). */
  target: string;
  /** The target's display name where the target is an account ('' otherwise). */
  target_name: string;
  /** A short summary, in the shape its action gives it (see auditLine in components/Team.tsx). */
  detail: string;
  /** Seconds since the epoch. */
  created_at: number;
}

export interface StoreFull {
  store: Store;
  role?: MemberRole;
  floors: Floor[];
  elements: MapElementRow[];
  categories: Category[];
  products: Product[];
  locations: ProductLocation[];
}

/**
 * A store's generated catalogue once one is loaded (the example stores carry
 * 120,000 / 40,000 / 8,000 SKUs). Far too big to ship with the map, so the
 * payload holds the store's own demo items only and this record instead: the
 * viewer searches through the API and asks each shelf for a window.
 */
export interface CatalogInfo {
  /** SKUs in the whole store, the demo items included */
  products: number;
  /** the first SKU of the generated part (the demo items' SKUs sort before it) */
  fromSku: string;
  locations: number;
  version: number;
}

/**
 * Set when the store has more items than the map payload carries (its first
 * 2,000, by name): how many it has in all, and where to ask for the rest. The
 * viewer then searches through the API, as for a catalogue, and asks for a
 * page only when the shopper wants to see more.
 */
export interface ProductsPageInfo {
  /** items in the store, the payload's included */
  total: number;
  /** how many items the payload carried */
  page_size: number;
  /** the cursor of the page to ask for next — null once the last one is in */
  next: string | null;
}

export interface PublicStorePayload {
  store: Omit<Store, 'owner_id' | 'is_public'>;
  floors: Floor[];
  elements: MapElementRow[];
  categories: Category[];
  products: Product[];
  locations: ProductLocation[];
  /** set when a generated catalogue is loaded behind this store */
  catalog?: CatalogInfo | null;
  /** set when the store has more items than `products` carries (see ProductsPageInfo) */
  products_page?: ProductsPageInfo;
}

/**
 * One page of a big store's items, after the map payload's own (GET
 * /api/public/stores/:slug/products?cursor=…): the same rows the payload's
 * lists carry, and the pins of these items only.
 */
export interface ProductsPage {
  products: Product[];
  locations: ProductLocation[];
  /** the cursor of the page after this one; null after the last */
  next: string | null;
}

/** A facing with its product, as the shelf-window and product routes return them. */
export interface ShelfWindowSlot {
  location: ProductLocation;
  product: Product;
}

/**
 * The stretch of one shelf around a place: a few facings either side on
 * every level — not the whole shelf, which may hold thousands.
 */
export interface ShelfWindow {
  shelfId: string;
  /** the place asked for, 0..1 from the left end */
  u: number;
  /** the stretch actually covered, 0..1 from the left end */
  from: number;
  to: number;
  /** how many facings each level of the shelf carries */
  levels: { level: number; count: number }[];
  slots: ShelfWindowSlot[];
}

/** A product with everywhere it faces in the store. */
export interface ProductFacings {
  product: Product;
  facings: ShelfWindowSlot[];
}

/** Where a search hit faces — the shelf it is on and, for a generated item,
 *  its level and place along the shelf. */
export interface HitFacing {
  shelfId: string | null;
  shelfLabel: string | null;
  level: number | null;
  u: number | null;
}

/** One search result. `sub` is the grey line under the name. */
export interface SearchHit {
  product: Product;
  /** the item is on the map (false = listed as out of stock) */
  located: boolean;
  /** the map pin a pick routes to (the item's group pin), null if none */
  focusId: string | null;
  /** where the item faces when the payload did not carry it (a catalogue item
   *  found by the server): its shelf and, for a generated item, its level and
   *  place along the shelf */
  facing?: HitFacing | null;
  sub: string[];
}

export interface SearchResult {
  id: string;
  name: string;
  brand: string;
  sku: string;
  price: number | null;
  image_url: string;
  category_name: string;
  category_color: string;
  floor_id: string | null;
  x: number | null;
  y: number | null;
  floor_name: string | null;
  /** the facing's meta and its shelf's title (stores with a loaded catalogue) */
  location_meta?: string | null;
  shelf_label?: string | null;
}

/* ---------------- stock tracking ---------------- */

export interface StockRow {
  product_id: string;
  name: string;
  sku: string;
  barcode: string | null;
  category_name: string | null;
  quantity: number | null;
  reorder_point: number | null;
  updated_at: string | null;
}

export interface StockMovement {
  id: string;
  product_id: string;
  product_name: string;
  delta: number;
  resulting_quantity: number;
  reason: string;
  source: string;
  created_at: string;
}

export interface ApiKeyRow {
  id: string;
  name: string;
  key_prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked?: number;
}

/** What the editor and the planogram keep in an element's `meta`. All of it is
 *  optional — a fixture straight off the map has none. Keys not named here
 *  pass through unchecked. */
export interface ElementMeta {
  /** how tall the fixture stands (m) — else its type's default */
  height?: number;
  /** the map label: hidden, or drawn at this text scale (1 = default) */
  labelHidden?: boolean;
  labelScale?: number;
  /** an aisle's own glyph (see lib/placeSymbols); missing or blank = auto */
  icon?: string;
  /** the planner's lock: it can't be selected or moved while the map is panned */
  locked?: boolean;
  /** a group — a shelf holding one named group of items. Its display name is
   *  defined separately from the shelf's label, so renaming one never renames
   *  the other; `groupLabelHidden` hides that name's pin label on the map. */
  groupName?: string;
  groupLabelHidden?: boolean;
  /** a shelf's planogram options. They shape the planogram drawing only —
   *  never the shelf's footprint on the map (see lib/shelfLayout). */
  bays?: number;
  levels?: number;
  /** the default facing width along the shelf (m) */
  facing?: number;
  itemH?: number;
  itemW?: number;
  planWidth?: number;
  planDepth?: number;
  /** drawn height of one planogram row (px) */
  rowH?: number;
  /** the view a shopper's planogram opens in */
  planogramView?: 'diagram' | 'photos' | 'images';
  /** a section of the floor plan: its department, and its own name */
  department?: string;
  name?: string;
  [key: string]: unknown;
}

/** What a pin's `meta` holds: where it stands on its shelf, how big its marker
 *  is on the map, and its role in the group model. Only the server writes it
 *  (worker/src/routes/catalog.ts): from the fields an edit sends — a new pin's
 *  from exactly those, a moved pin's with them laid over what it already had,
 *  so a plain drag keeps its planogram row, size and group flags. An edit sends
 *  fields (`shelfLevel`, `facingW`…), never a meta string of its own. The group
 *  flags are stored as 1 — read them as truthy (locationFlags does). */
export interface LocationMeta {
  /** the shelf the user pinned it to (mirrors the row's top-level `shelfId`) */
  shelfId?: string;
  /** the planogram row it stands on (1 = the bottom board) */
  shelf_level?: number;
  /** the facing's width along the shelf (m) */
  w?: number;
  /** a generated catalogue item's place along the shelf (0..1): placed by
   *  number, not by where its pin sits */
  u?: number;
  /** the on-map marker's size (m) — the group pin's bar */
  pinW?: number;
  pinH?: number;
  /** the photo's quarter-turn (0 | 90 | 180 | 270) */
  imgRot?: number;
  /** the group's one map pin / a planogram-only facing that never draws as a pin */
  groupPin?: boolean | number;
  groupOnly?: boolean | number;
  [key: string]: unknown;
}

/** A row's `meta` as an object. Unparsable, missing or not an object reads as
 *  empty, so nothing downstream has to try/catch to look inside. */
export function metaOf(row: MapElement): ElementMeta;
export function metaOf(row: ProductLocation): LocationMeta;
export function metaOf(row: { meta?: string | null }): Record<string, unknown>;
export function metaOf(row: { meta?: string | null }): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(row?.meta || '{}');
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * A stored value as a number, or undefined when it is not one: a number is
 * taken as it is, one kept as text ("2", from an older write) is read as one,
 * and anything else — null, a blank, a boolean, an object — is not. (Read the
 * plain way, `Number(null)` is 0: a null passes for a real zero, and an
 * override of 0 clamps to the minimum where the type's default was meant.)
 */
export function asNumber(raw: unknown): number | undefined {
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  return Number.isFinite(value) ? value : undefined;
}

/**
 * A meta value as a number — or `fallback` when it is not one. The interfaces
 * above say what each key holds, but what a row was actually given is never
 * checked against them, so every number in a meta is read through here.
 */
export function metaNumber(meta: Record<string, unknown>, key: string): number | undefined;
export function metaNumber<T>(meta: Record<string, unknown>, key: string, fallback: T): number | T;
export function metaNumber(meta: Record<string, unknown>, key: string, fallback?: unknown): unknown {
  return asNumber(meta[key]) ?? fallback;
}

/** A meta value as text — `fallback` when it is missing, blank, or not a string. */
export function metaString<T>(meta: Record<string, unknown>, key: string, fallback: T): string | T {
  const raw = meta[key];
  return typeof raw === 'string' && raw.trim() !== '' ? raw : fallback;
}

/** Per-element label hide (meta.labelHidden, the panel's Hide label toggle). */
export function labelHidden(el: MapElement): boolean {
  return metaOf(el).labelHidden === true;
}

/** The scale a map label is drawn at (meta.labelScale, the panel's S / M / L): 1 unless a number is stored. */
export function labelScaleOf(el: MapElement): number {
  return metaNumber(metaOf(el), 'labelScale', 1);
}

/** Whether the planner locked the element (meta.locked, the outline's padlock): it cannot be dragged. */
export function elementLocked(el: MapElement): boolean {
  return metaOf(el).locked === true;
}

/** Whether a group's own name label is hidden on the map (meta.groupLabelHidden on the shelf that holds the
 *  group). It is the group's own toggle, separate from the shelf's label (labelHidden). */
export function groupLabelHidden(shelf: MapElement): boolean {
  return metaOf(shelf).groupLabelHidden === true;
}

/** A pin's marker as its meta sets it, in metres (meta.pinW by meta.pinH) — undefined unless both are numbers,
 *  where each map draws the pin its own default size. */
export function pinMarkerOf(loc: ProductLocation): { w: number; h: number } | undefined {
  const m = metaOf(loc);
  const w = metaNumber(m, 'pinW');
  const h = metaNumber(m, 'pinH');
  return w !== undefined && h !== undefined ? { w, h } : undefined;
}
