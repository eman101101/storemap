import type { StoreMember, MemberRole,
  AuthInfo, Category, Floor, MapElementRow, Product, ProductFacings, ProductLocation, PhotoPlan, PublicStorePayload, SearchResult, ShelfWindow,
  Store, StoreFull, StoreSummary, StockRow, StockMovement, ApiKeyRow, SearchAnalytics, ItemReport, DirectoryStore, AuditEntry, ProductsPage,
} from './types';
import { compressImage } from './lib/image';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** What a failed route answers: `{ error: the message }`. */
type ErrorBody = { error?: string };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const isFile = init?.body instanceof File;
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body && !isFile ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  // the route's answer as JSON — read as an error body below, or handed to
  // the caller as the type it asked for
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON response */
  }
  if (!res.ok) {
    throw new ApiError(res.status, (body as ErrorBody | null)?.error || `Request failed (${res.status})`);
  }
  return body as T;
}

const json = (body: unknown) => JSON.stringify(body);

/** A row of a CSV import the owner has to look at. `row` is numbered the way a
 *  spreadsheet numbers them: the header is row 1, the first row of data is 2. */
export interface CsvRowError {
  row: number;
  name: string;
  sku: string;
  error: string;
  /** false: the row was not saved. true: it was saved, with a value left out of the save. */
  imported: boolean;
}

/** What one CSV import request answers. */
export interface CsvImportResult {
  imported: number;
  total: number;
  /** At most 500 rows, in file order — see `errors_more`. */
  errors: CsvRowError[];
  /** How many more rows need attention than `errors` can list. */
  errors_more: number;
}

export const api = {
  me: () => request<AuthInfo>('/api/auth/me'),
  /** Start the Photo plan: a subscription, sold through Stripe Checkout.
   *  `returnPath` is where Stripe sends the browser back to. */
  planCheckout: (returnPath?: string) =>
    request<{ id: string; url: string }>('/api/auth/plan/checkout', {
      method: 'POST',
      body: json({ returnPath }),
    }),
  /** Confirm the Checkout Session Stripe sent the browser back with. */
  planConfirm: (sessionId: string) =>
    request<{ ok: boolean; photo_plan: PhotoPlan }>('/api/auth/plan/confirm', {
      method: 'POST',
      body: json({ sessionId }),
    }),
  /** End the plan when the month paid for runs out — and undo that. */
  planCancel: () => request<{ ok: boolean; photo_plan: PhotoPlan }>('/api/auth/plan/cancel', { method: 'POST' }),
  planResume: () => request<{ ok: boolean; photo_plan: PhotoPlan }>('/api/auth/plan/resume', { method: 'POST' }),
  /** Open Stripe's Customer Portal (change card, see invoices) — a link the
   *  browser is sent to. `returnPath` is where Stripe sends it back from. */
  planPortal: (returnPath?: string) =>
    request<{ url: string }>('/api/auth/plan/portal', {
      method: 'POST',
      body: json({ returnPath }),
    }),
  /** End every session of this account, on every device (see `logout`). */
  logoutEverywhere: () => request<{ ok: true }>('/api/auth/logout', { method: 'POST', body: json({ everywhere: true }) }),
  /** Exchange the Hanko session (the widget's `hanko` cookie rides along
   *  with the request) for an app session. */
  hankoExchange: (token?: string) =>
    request<{ user: { id: string; email: string; name: string } }>('/api/auth/hanko', {
      method: 'POST',
      body: json(token ? { token } : {}),
    }),
  /** Upload a product photo (raw bytes). It counts against the account's
   *  photo storage; a 402 means the quota is full. */
  productImage: async (productId: string, file: File) => {
    // same client-side shrink as uploadImage — product photos are the
    // highest-volume image type at catalog scale
    const compressed = await compressImage(file);
    const f = compressed ?? file;
    return request<{ url: string; product: Product }>(`/api/products/${productId}/image`, {
      method: 'POST',
      headers: { 'Content-Type': f.type || 'application/octet-stream' },
      body: f,
    });
  },
  removeProductImage: (productId: string) =>
    request<{ ok: true }>(`/api/products/${productId}/image`, { method: 'DELETE' }),
  /** Upload the owner-cropped variant of a product photo (raw bytes). The
   *  planogram tiles show this by default; the original image_url is kept. */
  productImageCrop: async (productId: string, file: File) => {
    const compressed = await compressImage(file);
    const f = compressed ?? file;
    return request<{ url: string; product: Product }>(`/api/products/${productId}/image-crop`, {
      method: 'POST',
      headers: { 'Content-Type': f.type || 'application/octet-stream' },
      body: f,
    });
  },
  removeProductImageCrop: (productId: string) =>
    request<{ ok: true }>(`/api/products/${productId}/image-crop`, { method: 'DELETE' }),
  logout: () => request<{ ok: true }>('/api/auth/logout', { method: 'POST' }),

  // Stores
  duplicateStore: (id: string, name?: string) =>
    request<{ store: Store }>(`/api/stores/${id}/duplicate`, { method: 'POST', body: json({ name }) }),
  /** Download a self-contained transfer bundle (map + catalog + images). */
  exportStore: async (id: string, slug: string) => {
    const res = await fetch(`/api/stores/${id}/export`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Export failed');
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${slug}-storemap.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  },
  /** Restore a transfer bundle as a new draft store on this instance. */
  importStore: (file: File) =>
    request<{ store: Store }>('/api/stores/import', { method: 'POST', body: file }),

  // Team (store organization)
  members: (storeId: string) =>
    request<{ members: StoreMember[]; role: MemberRole }>(`/api/stores/${storeId}/members`),
  inviteMember: (storeId: string, email: string, role: string) =>
    request<{ inviteUrl: string; role: string; email: string }>(`/api/stores/${storeId}/members/invite`, {
      method: 'POST', body: json({ email, role }),
    }),
  updateMemberRole: (storeId: string, userId: string, role: string) =>
    request<{ ok: true }>(`/api/stores/${storeId}/members/${userId}`, { method: 'PATCH', body: json({ role }) }),
  removeMember: (storeId: string, userId: string) =>
    request<{ ok: true }>(`/api/stores/${storeId}/members/${userId}`, { method: 'DELETE' }),
  invitationInfo: (token: string) =>
    request<{ invitation: { storeName: string; role: string; email: string } }>(`/api/invitations/${token}`),
  acceptInvitation: (token: string) =>
    request<{ storeId: string; role: string }>(`/api/invitations/${token}/accept`, { method: 'POST' }),
  /** The store's activity log (managers and owners), newest first.
   *  `before` is the id of the last entry already listed; `limit` caps the page. */
  storeAudit: (storeId: string, { limit, before }: { limit?: number; before?: string } = {}) => {
    const qs = new URLSearchParams();
    if (limit !== undefined) qs.set('limit', String(limit));
    if (before) qs.set('before', before);
    const query = qs.toString();
    return request<{ entries: AuditEntry[]; more: boolean }>(`/api/stores/${storeId}/audit${query ? `?${query}` : ''}`);
  },
  myStores: () => request<{ stores: StoreSummary[] }>('/api/stores/mine'),
  createStore: (body: Partial<Store>) =>
    request<{ store: Store }>('/api/stores', { method: 'POST', body: json(body) }),
  storeFull: (id: string) => request<StoreFull>(`/api/stores/${id}/full`),
  updateStore: (id: string, body: Partial<Store>) =>
    request<{ store: Store }>(`/api/stores/${id}`, { method: 'PATCH', body: json(body) }),
  /** A signed-in shopper reports an item that is not where the map says. */
  fileReport: (slug: string, body: { productId: string; note?: string }) =>
    request<{ report: { id: string; status: string; repeated: boolean } }>(`/api/public/stores/${slug}/reports`, {
      method: 'POST',
      body: json(body),
    }),
  /** The store's misplaced-item reports (owner / manager). */
  reports: (id: string) => request<{ reports: ItemReport[] }>(`/api/stores/${id}/reports`),
  setReportStatus: (reportId: string, status: 'resolved' | 'dismissed') =>
    request<{ report: { id: string; status: string; resolved_at: string | null } }>(`/api/reports/${reportId}`, {
      method: 'PATCH',
      body: json({ status }),
    }),
  /** The public directory: by name, or by location (verified stores within a radius). */
  directory: (params: { q?: string; lat?: number; lng?: number; radius?: number }): Promise<{ stores: DirectoryStore[] }> => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.lat !== undefined && params.lng !== undefined) {
      qs.set('lat', String(params.lat));
      qs.set('lng', String(params.lng));
      if (params.radius !== undefined) qs.set('radius', String(params.radius));
    }
    return request<{ stores: DirectoryStore[] }>(`/api/public/stores?${qs}`);
  },
  /** The Shopify connection for a store. */
  shopifyStatus: (id: string) => request<{ connected: boolean; shop?: string; last_sync_at?: string | null; last_error?: string; last_summary?: { created: number; updated: number; stock: number; variants?: number; at?: string } | null }>(`/api/stores/${id}/integrations/shopify`),
  shopifyConnect: (id: string, body: { shop: string; token: string; secret?: string }) =>
    request<{ connected: boolean; shop: string; shopName?: string | null }>(`/api/stores/${id}/integrations/shopify`, { method: 'POST', body: json(body) }),
  shopifySync: (id: string) =>
    request<{ created: number; updated: number; stock: number; variants: number }>(`/api/stores/${id}/integrations/shopify/sync`, { method: 'POST' }),
  shopifyDisconnect: (id: string) => request<{ ok: true }>(`/api/stores/${id}/integrations/shopify`, { method: 'DELETE' }),
  /** A typed place → coordinates (the server asks the geocoder). */
  geocode: (q: string) => request<{ lat: number; lng: number }>(`/api/public/geocode?q=${encodeURIComponent(q)}`),
  /** Start proving ownership of the store's website: get a token to publish there. */
  verifyToken: (id: string) => request<{ token: string; website: string }>(`/api/stores/${id}/verify/token`, { method: 'POST' }),
  /** Check the published token — a meta tag on the page, or a DNS TXT record. */
  verifySite: (id: string, method?: 'meta' | 'dns') =>
    request<{ verified: boolean; method?: string; detail: string }>(`/api/stores/${id}/verify`, { method: 'POST', body: json(method ? { method } : {}) }),
  leaveDirectory: (id: string) => request<{ ok: true }>(`/api/stores/${id}/directory`, { method: 'DELETE' }),
  /** Search analytics for a store (owner / manager). */
  searchAnalytics: (id: string, days = 30): Promise<SearchAnalytics> =>
    request<SearchAnalytics>(`/api/stores/${id}/analytics/search?days=${days}`),
  deleteStore: (id: string) =>
    request<{ ok: true }>(`/api/stores/${id}`, { method: 'DELETE' }),

  // Floors
  addFloor: (storeId: string, body: Partial<Floor>) =>
    request<{ floor: Floor }>(`/api/stores/${storeId}/floors`, { method: 'POST', body: json(body) }),
  updateFloor: (floorId: string, body: Partial<Floor>) =>
    request<{ floor: Floor }>(`/api/floors/${floorId}`, { method: 'PATCH', body: json(body) }),
  deleteFloor: (floorId: string) =>
    request<{ ok: true }>(`/api/floors/${floorId}`, { method: 'DELETE' }),

  // Map elements (bulk autosave)
  saveElements: (floorId: string, elements: MapElementRow[]) =>
    request<{ elements: MapElementRow[] }>(`/api/floors/${floorId}/elements`, {
      method: 'PUT',
      body: json({ elements }),
    }),

  // Categories
  addCategory: (storeId: string, body: Partial<Category>) =>
    request<{ category: Category }>(`/api/stores/${storeId}/categories`, {
      method: 'POST',
      body: json(body),
    }),
  deleteCategory: (id: string) =>
    request<{ ok: true }>(`/api/categories/${id}`, { method: 'DELETE' }),

  // Products
  addProduct: (storeId: string, body: Partial<Product>) =>
    request<{ product: Product }>(`/api/stores/${storeId}/products`, {
      method: 'POST',
      body: json(body),
    }),
  updateProduct: (id: string, body: Partial<Product>) =>
    request<{ product: Product }>(`/api/products/${id}`, { method: 'PATCH', body: json(body) }),
  deleteProduct: (id: string) =>
    request<{ ok: true }>(`/api/products/${id}`, { method: 'DELETE' }),

  // Locations
  /** `imgRot` is the facing photo's quarter-turn on its planogram (0/90/180/270) —
   *  not the pin's own `rot` on the map. */
  setProductLocation: (productId: string, body: { floor_id: string; x: number; y: number; locationId?: string; shelfId?: string; shelfLevel?: number; facingW?: number; pinW?: number; pinH?: number; imgRot?: number; groupOnly?: boolean; groupPin?: boolean }) =>
    request<{ location: ProductLocation }>(`/api/products/${productId}/locations`, {
      method: 'POST',
      body: json(body),
    }),
  deleteLocation: (id: string) =>
    request<{ ok: true }>(`/api/locations/${id}`, { method: 'DELETE' }),

  // Autosave snapshots (the editor's changelog)
  floorSnapshots: (floorId: string) =>
    request<{ snapshots: { id: string; element_count: number; created_at_ms: number }[] }>(
      `/api/floors/${floorId}/snapshots`
    ),
  floorSnapshot: (floorId: string, snapId: string) =>
    request<{ snapshot: { id: string; element_count: number; created_at_ms: number; elements: MapElementRow[] } }>(
      `/api/floors/${floorId}/snapshots/${snapId}`
    ),

  // Uploads — converted client-side first (lib/image.ts) so the store never stores a
  // 10 MB phone photo: max 2048 px, in the smallest of AVIF, a traced SVG and
  // WebP q0.85 (lib/image.ts). Store-scoped: the target store id is required
  // and rides along as the `store` multipart field (server checks role ≥ stock).
  // (`file` stays first so the sandbox's single-arg uploadImage keeps matching
  // this signature via the derived EditorApi type.)
  uploadImage: async (file: File, store: string): Promise<{ url: string }> => {
    const compressed = await compressImage(file);
    file = compressed ?? file;
    const form = new FormData();
    form.append('store', store);
    form.append('file', file);
    const res = await fetch('/api/uploads', {
      method: 'POST',
      credentials: 'same-origin',
      body: form,
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, body?.error || 'Upload failed');
    return body;
  },

  // Public
  /** A store's public map, asked for under this build's stamp so that no
   *  cache which outlives a deploy (the offline service worker's) can answer
   *  with an earlier build's map. Offline with nothing saved under the stamp,
   *  the plain address is tried: a saved map beats no map at all. The browser's
   *  own cache is passed over (cache: 'no-cache') on a page the service worker
   *  does not answer for yet: the site lets a browser keep a map for hours, and
   *  the map a shopper sees should be the one the store has now. */
  publicStore: (slug: string): Promise<PublicStorePayload> =>
    request<PublicStorePayload>(`/api/public/stores/${slug}?b=${__BUILD_ID__}`, { cache: 'no-cache' }).catch((e: unknown) =>
      e instanceof TypeError ? request<PublicStorePayload>(`/api/public/stores/${slug}`, { cache: 'no-cache' }) : Promise.reject(e)
    ),
  /** the store's search over its whole catalogue (a store with a loaded catalogue cannot be searched in the browser) */
  searchPublic: async (slug: string, q: string): Promise<SearchResult[]> =>
    (await request<{ results: SearchResult[] }>(`/api/public/stores/${slug}/search?q=${encodeURIComponent(q)}`)).results,
  /** a shelf's planogram window: the stretch of shelf around a place (0..1 from the left end) */
  shelfWindow: (slug: string, shelfId: string, u: number, each = 8): Promise<ShelfWindow> =>
    request<ShelfWindow>(`/api/public/stores/${slug}/shelves/${shelfId}/window?u=${u.toFixed(5)}&each=${each}`),
  /** a product with everywhere it faces — for an item the map payload did not carry */
  publicProduct: (slug: string, id: string): Promise<ProductFacings> => request<ProductFacings>(`/api/public/stores/${slug}/products/${id}`),
  /** the items after the map payload's (a store too big for the map: its
   *  `products_page`), a page at a time. No offline fallback, as the map has:
   *  the service worker keeps public store maps only, never a page — and a
   *  saved map's cursor would be out of date long before it was used. A 409
   *  says the store has changed since its map was loaded: load the map again. */
  publicProductsPage: (slug: string, cursor: string): Promise<ProductsPage> =>
    request<ProductsPage>(`/api/public/stores/${slug}/products?cursor=${encodeURIComponent(cursor)}`),
  /** Report a search to the store's analytics — fire-and-forget. sendBeacon
   *  survives the page unloading, and a failing call never delays a search. */
  searchEvent: (slug: string, body: { q: string; hits?: number; clicked?: string }): void => {
    try {
      const url = `/api/public/stores/${encodeURIComponent(slug)}/search/events`;
      const payload = JSON.stringify(body);
      if (typeof navigator !== 'undefined' && navigator.sendBeacon) {
        navigator.sendBeacon(url, new Blob([payload], { type: 'application/json' }));
      } else {
        void fetch(url, { method: 'POST', body: payload, headers: { 'Content-Type': 'application/json' }, keepalive: true }).catch(() => {});
      }
    } catch {
      /* analytics is best-effort */
    }
  },

  // ---- Stock tracking & integrations ----
  stock: (storeId: string) =>
    request<{ stock: StockRow[]; movements: StockMovement[] }>(`/api/stores/${storeId}/stock`),
  adjustStock: (storeId: string, body: { product_id: string; delta: number; reason?: string }) =>
    request<{ level: { quantity: number } }>(`/api/stores/${storeId}/stock/adjust`, { method: 'POST', body: json(body) }),
  setStock: (storeId: string, body: { product_id: string; quantity: number; reason?: string }) =>
    request<{ level: { quantity: number } }>(`/api/stores/${storeId}/stock/set`, { method: 'POST', body: json(body) }),

  apiKeys: (storeId: string) =>
    request<{ keys: ApiKeyRow[] }>(`/api/stores/${storeId}/keys`),
  createApiKey: (storeId: string, name: string) =>
    request<{ key: ApiKeyRow; api_key: string }>(`/api/stores/${storeId}/keys`, {
      method: 'POST',
      body: json({ name }),
    }),
  revokeApiKey: (keyId: string) =>
    request<{ ok: true }>(`/api/stores/keys/${keyId}`, { method: 'DELETE' }),

  /** Import products (and stock counts) from CSV text: a header row and at
   *  most 4,999 rows of data — a bigger file is cut into such requests before
   *  it is sent (lib/csvPreview.ts, chunkCsv). */
  importCsv: (storeId: string, csv: string) =>
    request<CsvImportResult>(`/api/stores/${storeId}/integrations/csv`, {
      method: 'POST',
      body: json({ csv }),
    }),
};
