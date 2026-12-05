/**
 * The sandbox ("try it out") store: a full in-memory store that backs the map
 * editor without an account. It implements the subset of `api` the editor
 * uses, so EditorPage runs unmodified against local state — editing, undo,
 * products, floors and image "uploads" (data URLs) all work; nothing persists.
 * The transfer-bundle export (`storemap.export/1`, same shape as the server's
 * /export) lets visitors take their work with them and import it later.
 */
import type {
  Category, Floor, MapElementRow, Product, ProductLocation, PublicStorePayload, Store, StoreFull,
} from './types';
import { compressImage } from './lib/image';
import { metaOf } from './types';

type ApiShape = typeof import('./api').api;

/** The slice of `api` the editor (and its panels) call. */
export type EditorApi = Pick<
  ApiShape,
  | 'storeFull'
  | 'saveElements'
  | 'setProductLocation'
  | 'deleteLocation'
  | 'addFloor'
  | 'updateFloor'
  | 'deleteFloor'
  | 'addCategory'
  | 'deleteCategory'
  | 'addProduct'
  | 'updateProduct'
  | 'deleteProduct'
  | 'productImage'
  | 'removeProductImage'
  | 'productImageCrop'
  | 'removeProductImageCrop'
  | 'uploadImage'
  | 'floorSnapshots'
  | 'floorSnapshot'
  | 'updateStore'
  | 'deleteStore'
  | 'importCsv'
>;

const uid = () => crypto.randomUUID();

export interface SandboxLogEntry {
  ts: number;
  label: string;
  elements: number;
  products: number;
}

export class LocalSession implements EditorApi {
  readonly sandboxId: string;
  /** localStorage key this sandbox persists to, if it persists at all. */
  storageKey: string | null;
  /** What happened and when — the sandbox's save log (newest last). */
  log: SandboxLogEntry[] = [];
  private _persistFailed = false;
  /** The example's updated_at this copy was cloned at (null: a blank map). */
  sourceUpdatedAt: string | null;
  private store: Store;
  private floors: Floor[];
  private categories: Category[];
  private products: Product[];
  private locations: ProductLocation[];
  /** element rows by floor id (what saveElements replaces wholesale) */
  private rows = new Map<string, MapElementRow[]>();

  private constructor(
    init: {
      store: Omit<Store, 'owner_id' | 'is_public' | 'id'> & { id?: string };
      floors: Floor[];
      categories: Category[];
      products: Product[];
      locations: ProductLocation[];
      elements: MapElementRow[];
      /** the example's updated_at when this copy was cloned from it — a stale
       *  stamp is how a saved sandbox learns the example moved on */
      sourceUpdatedAt?: string | null;
    },
    storageKey: string | null = null
  ) {
    this.sandboxId = init.store.id ?? uid();
    this.sourceUpdatedAt = init.sourceUpdatedAt ?? null;
    this.storageKey = storageKey;
    this.store = { ...init.store, id: this.sandboxId, owner_id: 'sandbox', is_public: false } as Store;
    this.floors = init.floors;
    this.categories = init.categories;
    this.products = init.products;
    this.locations = init.locations;
    for (const f of init.floors) {
      this.rows.set(f.id, init.elements.filter((e) => e.floor_id === f.id));
    }
  }

  /** An empty one-floor store for "create my map". */
  static blank(storageKey: string | null = null): LocalSession {
    const floorId = uid();
    return new LocalSession(
      {
        store: {
          name: 'Untitled store',
          slug: '',
          address: '', description: '', phone: '', website: '', hours: '',
          logo_url: '', plan: 'free', created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        },
        floors: [{ id: floorId, store_id: 'sandbox', name: 'Ground floor', level: 0, width_m: 24, height_m: 16, background_url: '' }],
        categories: [], products: [], locations: [], elements: [],
      },
      storageKey
    );
  }

  /** A scratch copy of a published example store. */
  static async fromSlug(slug: string): Promise<LocalSession> {
    const { api } = await import('./api');
    return LocalSession.fromPublic(await api.publicStore(slug), slug);
  }

  static fromPublic(p: PublicStorePayload, storageKey: string | null = null): LocalSession {
    // the public payload strips product.category_id (only category_name ships),
    // so re-link products to their categories by name for the editor
    const catIdByName = new Map(p.categories.map((c) => [c.name, c.id]));
    const shelfRects = p.elements
      .filter((e) => e.type === 'shelf' && e.shape === 'rect')
      .map((e) => ({ id: e.id, geom: JSON.parse(e.geometry) }));
    return new LocalSession(
      {
        store: { ...p.store, slug: '' },
        sourceUpdatedAt: p.store.updated_at ?? null,
        floors: p.floors.map((f) => ({ ...f, store_id: 'sandbox' })),
        categories: p.categories.map((c) => ({ ...c, store_id: 'sandbox' })),
        products: p.products.map((pr) => ({
          ...pr,
          store_id: 'sandbox',
          category_id: pr.category_id ?? catIdByName.get(pr.category_name ?? '') ?? null,
        })),
        locations: p.locations.map((l) => {
        // stamp the owning shelf from where the live map has the pin — keep
        // the pin's own meta (planogram row, facing + marker size) intact
        const owner = shelfOwnerOf(l, shelfRects);
        const prev: Record<string, unknown> = metaOf(l);
        const stamped = owner ? { ...prev, shelfId: owner } : prev;
        return { ...l, meta: JSON.stringify(stamped) };
      }),
        elements: p.elements.map((e) => ({ ...e, id: e.id })),
      },
      storageKey
    );
  }

  /**
   * Device-only persistence: signed-out visitors keep their map between
   * visits in localStorage — nothing ever reaches a server. Null when the
   * browser blocks storage (private mode) or nothing was saved.
   */
  static loadSaved(storageKey: string): LocalSession | null {
    try {
      const raw = localStorage.getItem(`storemap.try.${storageKey}`);
      if (!raw) return null;
      const s = JSON.parse(raw) as ReturnType<LocalSession['snapshot']> & { slug: string };
      // a snapshot written by a newer version may have fields we can't
      // interpret — refuse it rather than build a broken session
      // (versionless snapshots are the original v1 format)
      if (s.v != null && s.v !== 1) return null;
      if (!Array.isArray(s.floors) || !s.floors.length) return null;
      if (!Array.isArray(s.categories) || !Array.isArray(s.products) || !Array.isArray(s.locations) || !Array.isArray(s.elements)) {
        return null;
      }
      const sess = new LocalSession(
        {
          store: s.store,
          floors: s.floors,
          categories: s.categories,
          products: s.products,
          locations: s.locations,
          elements: s.elements,
          sourceUpdatedAt: (s as { sourceUpdatedAt?: string | null }).sourceUpdatedAt ?? null,
        },
        storageKey
      );
      if (Array.isArray(s.log)) sess.log = s.log;
      return sess;
    } catch {
      return null; // corrupt or unavailable storage — start fresh
    }
  }

  /** True when this session mirrors itself to the device. */
  get canPersist() {
    return this.storageKey !== null;
  }

  /**
   * True once saving to this device has failed (storage quota, private mode).
   * The session keeps working in memory, but "saved on this device" no longer
   * holds — the editor surface warns the visitor.
   */
  get persistFailed(): boolean {
    return this._persistFailed;
  }

  discard() {
    if (!this.storageKey) return;
    try {
      localStorage.removeItem(`storemap.try.${this.storageKey}`);
    } catch { /* storage unavailable */ }
  }

  /** Writes the snapshot to device storage (a no-op when storage refused earlier). */
  persist() {
    if (!this.storageKey) return;
    try {
      localStorage.setItem(`storemap.try.${this.storageKey}`, JSON.stringify(this.snapshot()));
    } catch {
      // quota (large images) or private mode — the session stays in memory,
      // but surface the failure instead of silently dropping every future save
      this.storageKey = null;
      this._persistFailed = true;
    }
  }

  /** Whether the live example this copy came from still matches — false when
   *  the example was rebuilt or edited since the clone (or the copy predates
   *  the stamp entirely, i.e. it was made before examples were versioned). */
  matchesSource(p: PublicStorePayload): boolean {
    return (p.store.updated_at ?? null) === this.sourceUpdatedAt;
  }

  snapshot() {
    return {
      v: 1 as const,
      sourceUpdatedAt: this.sourceUpdatedAt,
      store: this.store,
      floors: this.floors,
      elements: this.floors.flatMap((f) => this.rows.get(f.id) ?? []),
      categories: this.categories,
      products: this.products,
      locations: this.locations,
      log: this.log,
    };
  }

  /** Append to the save log (called on every committed change). */
  logAction(label: string) {
    this.log = [...this.log.slice(-99), { ts: Date.now(), label, elements: this.rows.size ? this.elementCount() : 0, products: this.products.length }];
    this.persist();
  }

  private elementCount(): number {
    let n = 0;
    for (const list of this.rows.values()) n += list.length;
    return n;
  }

  async storeFull(): Promise<StoreFull> {
    return this.snapshot();
  }

  async saveElements(floorId: string, elements: MapElementRow[]) {
    this.rows.set(floorId, elements.map((e) => ({ ...e })));
    this.persist();
    return { elements };
  }

  async setProductLocation(productId: string, body: { floor_id: string; x: number; y: number; rot?: number; locationId?: string; shelfId?: string; shelfLevel?: number; facingW?: number; pinW?: number; pinH?: number; imgRot?: number; groupOnly?: boolean; groupPin?: boolean }) {
    // `locationId` MOVES that pin in place (meta merges, so planogram edits
    // survive plain re-pins). WITHOUT one a brand-new facing is inserted — a
    // product can hold several pins per floor, matching the server contract.
    // (Upshoting the product's first pin here used to make "Add copy"
    // overwrite the original and corrupt the planogram with duplicate ids.)
    const prev = body.locationId ? this.locations.find((l) => l.id === body.locationId) : undefined;
    const meta: Record<string, unknown> = {};
    if (prev) {
      Object.assign(meta, metaOf(prev));
    }
    // The server's rules (worker/src/routes/catalog.ts, POST /products/:id/locations):
    // a move carries the pin's whole state. No shelf in the request means the
    // pin stands on open floor (the editor sends the shelf under the drop
    // point, or nothing), and the pin's size is clamped. The sandbox used to
    // keep the old shelf through a drag onto open floor.
    meta.shelfId = body.shelfId || undefined;
    if (body.shelfLevel !== undefined) meta.shelf_level = body.shelfLevel || undefined;
    if (body.facingW !== undefined) meta.w = body.facingW || undefined;
    if (body.pinW !== undefined) meta.pinW = Math.min(40, Math.max(0.05, body.pinW));
    if (body.pinH !== undefined) meta.pinH = Math.min(3, Math.max(0.05, body.pinH));
    // the facing photo's quarter-turn — 0 is a real value (undo the turn), so
    // it is written whenever it is sent
    if (body.imgRot !== undefined) meta.imgRot = (((Math.round(body.imgRot / 90) * 90) % 360) + 360) % 360;
    // group-model flags: `true` stamps them, `false` clears them (undefined
    // drops the key when the meta is stringified)
    if (body.groupOnly !== undefined) meta.groupOnly = body.groupOnly || undefined;
    if (body.groupPin !== undefined) meta.groupPin = body.groupPin || undefined;
    const id = prev?.id ?? uid();
    const location: ProductLocation = {
      id,
      product_id: productId,
      floor_id: body.floor_id,
      x: body.x,
      y: body.y,
      rot: body.rot ?? 0, // the server's own rotation, not the facing photo's turn
      meta: JSON.stringify(meta),
    };
    this.locations = prev
      ? this.locations.map((l) => (l.id === location.id ? location : l))
      : [...this.locations, location];
    this.persist();
    return { location };
  }

  async deleteLocation(id: string) {
    this.locations = this.locations.filter((l) => l.id !== id);
    this.persist();
    return { ok: true as const };
  }

  async addFloor(_storeId: string, body: Partial<Floor>) {
    const prev = this.floors[this.floors.length - 1];
    const floor: Floor = {
      id: uid(),
      store_id: this.sandboxId,
      name: body.name || `Floor ${this.floors.length + 1}`,
      level: (prev?.level ?? -1) + 1,
      width_m: body.width_m ?? prev?.width_m ?? 24,
      height_m: body.height_m ?? prev?.height_m ?? 16,
      background_url: '',
    };
    this.floors = [...this.floors, floor];
    this.rows.set(floor.id, []);
    this.persist();
    return { floor };
  }

  async updateFloor(floorId: string, body: Partial<Floor>) {
    const floor = this.floors.find((f) => f.id === floorId);
    if (!floor) throw new Error('Floor not found');
    this.floors = this.floors.map((f) => (f.id === floorId ? { ...f, ...body } : f));
    this.persist();
    return { floor: { ...floor, ...body } };
  }

  async deleteFloor(floorId: string) {
    this.floors = this.floors.filter((f) => f.id !== floorId);
    this.rows.delete(floorId);
    this.locations = this.locations.filter((l) => l.floor_id !== floorId);
    this.persist();
    return { ok: true as const };
  }

  async addCategory(_storeId: string, body: Partial<Category>) {
    const category: Category = {
      id: uid(), store_id: this.sandboxId,
      name: body.name || 'Untitled', color: body.color || '#5b6b5f', icon: body.icon || '',
    };
    this.categories = [...this.categories, category];
    this.persist();
    return { category };
  }

  async deleteCategory(id: string) {
    this.categories = this.categories.filter((c) => c.id !== id);
    this.products = this.products.map((p) => (p.category_id === id ? { ...p, category_id: null } : p));
    this.persist();
    return { ok: true as const };
  }

  async addProduct(_storeId: string, body: Partial<Product>) {
    const product: Product = {
      id: uid(), store_id: this.sandboxId,
      category_id: body.category_id ?? null,
      name: body.name || 'Untitled product',
      brand: body.brand ?? '', sku: body.sku ?? '', barcode: body.barcode ?? '',
      description: body.description ?? '', price: body.price ?? null, image_url: body.image_url ?? '',
      image_crop_url: body.image_crop_url ?? '',
    };
    this.products = [...this.products, product];
    this.persist();
    return { product };
  }

  async updateProduct(id: string, body: Partial<Product>) {
    const product = this.products.find((p) => p.id === id);
    if (!product) throw new Error('Product not found');
    this.products = this.products.map((p) => (p.id === id ? { ...p, ...body } : p));
    this.persist();
    return { product: { ...product, ...body } };
  }

  async deleteProduct(id: string) {
    this.products = this.products.filter((p) => p.id !== id);
    this.locations = this.locations.filter((l) => l.product_id !== id);
    this.persist();
    return { ok: true as const };
  }

  /** The sandbox has no upload bucket: images become data URLs in memory.
   *  Phone photos are shrunk first — localStorage caps out around 5MB. */
  async uploadImage(file: File) {
    const url = await fileToDataUrl((await compressImage(file)) ?? file);
    return { url };
  }

  async productImage(productId: string, file: File) {
    const url = await fileToDataUrl((await compressImage(file)) ?? file);
    const product = await this.updateProduct(productId, { image_url: url });
    return { url, product: product.product };
  }

  async removeProductImage(productId: string) {
    await this.updateProduct(productId, { image_url: '' });
    return { ok: true as const };
  }

  /** The owner-cropped planogram variant — a data URL in the sandbox, exactly
   *  like the base photo; the original image_url is never touched. */
  async productImageCrop(productId: string, file: File) {
    const url = await fileToDataUrl((await compressImage(file)) ?? file);
    const product = await this.updateProduct(productId, { image_crop_url: url });
    return { url, product: product.product };
  }

  async removeProductImageCrop(productId: string) {
    await this.updateProduct(productId, { image_crop_url: '' });
    return { ok: true as const };
  }

  /** Autosave history is a server feature; the sandbox has undo/redo instead. */
  async floorSnapshots() {
    return { snapshots: [] };
  }

  async floorSnapshot(_floorId: string, _snapId: string): Promise<never> {
    throw new Error('Autosave history needs a saved account — use Export in the sandbox.');
  }

  async updateStore(_id: string, body: Partial<Store>) {
    this.store = { ...this.store, ...body } as Store;
    this.persist();
    return { store: this.store };
  }

  async deleteStore(): Promise<never> {
    throw new Error('This store only exists in your browser tab — nothing to delete. Export it or sign in to save it.');
  }

  async importCsv(): Promise<never> {
    throw new Error('CSV import needs a saved store — create a free account first.');
  }

  /**
   * Transfer bundle in the server's `storemap.export/1` shape (index-remapped,
   * media left as paths/data-urls) — importable via Dashboard → Import.
   */
  exportBundle() {
    const floors = this.floors;
    const floorIndex = new Map(floors.map((f, i) => [String(f.id), i]));
    const catIndex = new Map(this.categories.map((c, i) => [String(c.id), i]));
    const prodIndex = new Map(this.products.map((p, i) => [String(p.id), i]));
    const elements = floors.flatMap((f) =>
      (this.rows.get(f.id) ?? []).map((e) => ({
        floor: floorIndex.get(String(f.id)), type: e.type, shape: e.shape, geometry: e.geometry,
        label: e.label, color: e.color, meta: e.meta, z_index: e.z_index,
      }))
    );
    const elementIndex = new Map(
      floors.flatMap((f) => this.rows.get(f.id) ?? []).map((e, i) => [String(e.id), i])
    );
    return {
      format: 'storemap.export/1',
      version: 1,
      exportedAt: new Date().toISOString(),
      store: {
        name: this.store.name, address: this.store.address, description: this.store.description,
        phone: this.store.phone, website: this.store.website, hours: this.store.hours,
        logo_url: this.store.logo_url,
      },
      floors: floors.map((f) => ({
        name: f.name, level: f.level, width_m: f.width_m, height_m: f.height_m, background_url: f.background_url,
      })),
      categories: this.categories.map((c) => ({ name: c.name, color: c.color, icon: c.icon })),
      products: this.products.map((p) => ({
        name: p.name, brand: p.brand, sku: p.sku, barcode: p.barcode,
        description: p.description, price: p.price, image_url: p.image_url, image_crop_url: p.image_crop_url,
        category: p.category_id != null ? catIndex.get(String(p.category_id)) ?? null : null,
      })),
      elements,
      // A pin's shelf, facing size and group flags live in its meta. The shelf
      // travels as the bundle's own index into `elements` — ids are minted
      // afresh on import, so an id would point at nothing — and the rest of
      // the meta comes along beside it.
      locations: this.locations.map((l) => {
        const parsed: Record<string, unknown> = metaOf(l);
        const { shelfId, ...rest } = parsed;
        const shelf = typeof shelfId === 'string' ? elementIndex.get(shelfId) ?? null : null;
        return {
          product: prodIndex.get(String(l.product_id)), floor: floorIndex.get(String(l.floor_id)),
          x: l.x, y: l.y, rot: l.rot, shelf, meta: rest,
        };
      }),
      stock: [] as unknown[],
      media: [] as unknown[],
    };
  }

  /** Replace this sandbox's contents with a transfer bundle (storemap.export/1)
   *  — the sandbox counterpart of Dashboard → Import. */
  importBundle(bundle: {
    store?: { name?: string; address?: string; description?: string; phone?: string; website?: string; hours?: string; logo_url?: string };
    floors?: Array<{ name?: string; level?: number; width_m?: number; height_m?: number; background_url?: string }>;
    categories?: Array<{ name: string; color?: string; icon?: string }>;
    products?: Array<{ name: string; brand?: string; sku?: string; barcode?: string; description?: string; price?: number | null; image_url?: string; image_crop_url?: string; category?: number | null }>;
    elements?: Array<{ floor?: number; type: string; shape: string; geometry: string; label?: string; color?: string; meta?: string; z_index?: number }>;
    // a hand-edited bundle can carry anything in a pin's `shelf` and `meta`: both are checked (restoredPinMeta)
    locations?: Array<{ product?: number; floor?: number; x: number; y: number; rot?: number; shelf?: unknown; meta?: unknown }>;
  }) {
    const floors: Floor[] = (bundle.floors?.length ? bundle.floors : [{}]).map((f, i) => ({
      id: uid(), store_id: 'sandbox', name: f.name || `Floor ${i + 1}`, level: f.level ?? i + 1,
      width_m: f.width_m ?? 24, height_m: f.height_m ?? 16, background_url: f.background_url ?? '',
    }));
    const floorById = new Map(floors.map((f, i) => [i, f]));
    const categories: Category[] = (bundle.categories ?? []).map((c, i) => ({
      id: uid(), store_id: 'sandbox', name: c.name || `Category ${i + 1}`,
      color: c.color ?? '#57a86c', icon: c.icon ?? '',
    }));
    const catById = new Map(categories.map((c, i) => [i, c]));
    const products: Product[] = (bundle.products ?? []).map((p, i) => ({
      id: uid(), store_id: 'sandbox',
      name: p.name || `Product ${i + 1}`, brand: p.brand ?? '', sku: p.sku ?? '', barcode: p.barcode ?? '',
      description: p.description ?? '', price: p.price ?? null, image_url: p.image_url ?? '',
      image_crop_url: p.image_crop_url ?? '',
      category_id: p.category != null ? catById.get(p.category)?.id ?? null : null,
    }));
    const prodById = new Map(products.map((p, i) => [i, p]));
    // the elements come first: a pin's shelf is their index in the bundle, and
    // it has to be re-pointed at the id the element was given here
    const elements: Array<MapElementRow | null> = (bundle.elements ?? []).map((e, i) => {
      const floor = e.floor != null ? floorById.get(e.floor) : undefined;
      if (!floor) return null;
      return {
        id: uid(), floor_id: floor.id,
        type: e.type as MapElementRow['type'], shape: e.shape as MapElementRow['shape'],
        geometry: typeof e.geometry === 'string' ? e.geometry : JSON.stringify(e.geometry),
        label: e.label ?? '', color: e.color ?? '', meta: e.meta ?? '{}', z_index: e.z_index ?? i,
      };
    });
    const elementIdByIndex = elements.map((e) => e?.id);
    const locations: ProductLocation[] = (bundle.locations ?? []).flatMap((l) => {
      const prod = l.product != null ? prodById.get(l.product) : undefined;
      const floor = l.floor != null ? floorById.get(l.floor) : undefined;
      if (!prod || !floor) return [];
      return [{ id: uid(), product_id: prod.id, floor_id: floor.id, x: l.x, y: l.y, rot: l.rot ?? 0, meta: restoredPinMeta(l, elementIdByIndex) }];
    });
    const rows: MapElementRow[] = elements.filter((e): e is MapElementRow => e !== null);
    this.store = {
      ...this.store, ...(bundle.store ?? {}), id: this.sandboxId, owner_id: 'sandbox',
      is_public: false,
    } as Store;
    this.floors = floors;
    this.categories = categories;
    this.products = products;
    this.locations = locations;
    this.rows = new Map(floors.map((f) => [f.id, rows.filter((e) => e.floor_id === f.id)]));
    this.logAction('Imported transfer bundle');
  }

  /** Download the bundle, mirroring api.exportStore's filename scheme. */
  exportDownload() {
    const blob = new Blob([JSON.stringify(this.exportBundle())], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const name = (this.store.name || 'sandbox').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    a.download = `${name}-storemap.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }
}

/** The most a restored pin's carried meta may hold — the server's own limit. */
const PIN_META_MAX = 2000;

/** The meta a restored pin is given — the server's rule
 *  (`restoredPinMeta` in worker/src/transfer.ts), so a bundle behaves the same
 *  in the sandbox as on an account. It carries what came beside the shelf, and
 *  the shelf itself as the id the element was given in THIS import, found
 *  through the bundle's index into `elements`. A `shelfId` arriving inside the
 *  carried meta is some other store's id and is never believed; an index that
 *  is not an integer, or names no restored element, leaves the pin on open
 *  floor. Meta that is not an object keeps nothing, for there is nothing there
 *  to keep; more than a row may hold is dropped whole, never cut mid-JSON. An
 *  older bundle carries neither shelf nor meta, and its pin comes back empty. */
function restoredPinMeta(l: { shelf?: unknown; meta?: unknown }, elementIds: (string | undefined)[]): string {
  const carried = l.meta !== null && typeof l.meta === 'object' && !Array.isArray(l.meta) ? l.meta as Record<string, unknown> : {};
  const { shelfId: _stale, ...rest } = carried;
  const kept = JSON.stringify(rest).length > PIN_META_MAX ? {} : rest;
  const shelf = typeof l.shelf === 'number' && Number.isInteger(l.shelf) ? l.shelf : -1;
  const shelfId = shelf >= 0 ? elementIds[shelf] : undefined;
  return JSON.stringify(shelfId ? { ...kept, shelfId } : kept);
}

/** Which shelf rect contains this published pin? Used once when copying a
 *  live store, so example sandboxes open with their items already owned. */
function shelfOwnerOf(loc: { x: number; y: number }, shelves: { id: string; geom: unknown }[]): string | null {
  for (const sh of shelves) {
    const r = sh.geom as { x: number; y: number; w: number; h: number; rot?: number };
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    const a = (-(r.rot ?? 0) * Math.PI) / 180;
    const lx = r.w / 2 + (loc.x - cx) * Math.cos(a) - (loc.y - cy) * Math.sin(a);
    const ly = r.h / 2 + (loc.x - cx) * Math.sin(a) + (loc.y - cy) * Math.cos(a);
    if (lx >= -0.25 && lx <= r.w + 0.25 && ly >= -0.25 && ly <= r.h + 0.25) return sh.id;
  }
  return null;
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('Could not read that file'));
    r.readAsDataURL(file);
  });
}
