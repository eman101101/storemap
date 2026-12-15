/**
 * Google's feeds for a store: what Google Merchant Center fetches on a
 * schedule to list the shop's items, and to say of each shop how many it
 * holds — "in store" on Google Search and Maps.
 *
 *   products   the primary feed: one row per item — its name, what it is,
 *              where it lives on the web (its page on this map), its photo,
 *              its price
 *   inventory  the local inventory feed: one row per item with the shop's
 *              store code (from its Google Business Profile), how many it
 *              holds and whether they can be picked up
 *
 * Both are tab-separated text in Google's own column names, at addresses
 * known to whoever is told them: a token per store, in the path, that can be
 * changed. Google fetches by address alone, so nothing can be sent in a
 * header — the address is the whole of the lock. Google's own words for
 * what each column takes are at
 * support.google.com/merchants/answer/14819809 (local inventory data).
 *
 * The row of a store's connection lives with the others, in `integrations`,
 * under the provider 'google': the token — its hash for the public address to
 * be found by, and sealed, so the owner's page can show the address again —
 * in `credentials`; what the owner chose in `config`.
 */
import type { Env } from './config';
import { all, first, run, type D1Row } from './db';
import { hashKey } from './stock';
import * as sealed from './sealed';
import { toHex } from './util';

/** What an owner chooses for a store's feeds. */
export interface GoogleSettings {
  /** The shop's store code in its Google Business Profile — case as Google has it. */
  store_code: string;
  /** Three letters, upper-case: prices are written "1.29 EUR". */
  currency: string;
  /** '' (in store only — nothing is said), 'buy' or 'reserve'. */
  pickup_method: string;
  pickup_sla: string;
  /** Leave out what Google would turn away anyway: an item with no price or no photo. */
  complete_only: boolean;
}

export const DEFAULT_GOOGLE_SETTINGS: GoogleSettings = {
  store_code: '', currency: 'USD', pickup_method: '', pickup_sla: 'same day', complete_only: true,
};

/** The waits Google knows for a pickup. */
export const PICKUP_SLAS = ['same day', 'next day', '2-day', '3-day', 'multi-week'] as const;
const PICKUP_METHODS = ['', 'buy', 'reserve'] as const;

export const FEED_PROVIDER = 'google';
export type FeedKind = 'products' | 'inventory';

/** The two addresses of a store's feeds, as Google is told them. */
export const feedUrls = (base: string, token: string): Record<FeedKind, string> => ({
  products: `${base}/api/feeds/google/${token}/products.tsv`,
  inventory: `${base}/api/feeds/google/${token}/inventory.tsv`,
});

/** What Google says is wanted in the photo's format — not the AVIF or SVG this site also stores. */
const LISTED_PHOTO = /\.(?:jpe?g|png|webp|gif|bmp|tiff?)(?:[?#]|$)/i;

/**
 * What an owner sent, checked: what comes back is whole, or `problem` says
 * what was wrong with it, in a sentence for the owner. A field not sent
 * keeps what the store had.
 */
export function readGoogleSettings(input: Record<string, unknown>, had: GoogleSettings = DEFAULT_GOOGLE_SETTINGS): { settings: GoogleSettings } | { problem: string } {
  const pick = (key: keyof GoogleSettings): unknown => (key in input ? input[key] : had[key]);
  const store_code = String(pick('store_code') ?? '').trim();
  if (store_code.length > 64) return { problem: 'The store code is at most 64 characters' };
  if (/[\t\r\n]/.test(store_code)) return { problem: 'The store code cannot contain tabs or line breaks' };
  const currency = String(pick('currency') ?? '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return { problem: 'The currency is its three letters, e.g. USD, GBP or EUR' };
  const pickup_method = String(pick('pickup_method') ?? '').trim();
  if (!(PICKUP_METHODS as readonly string[]).includes(pickup_method)) return { problem: 'Pickup is "buy", "reserve", or neither' };
  const pickup_sla = String(pick('pickup_sla') ?? '').trim();
  if (!(PICKUP_SLAS as readonly string[]).includes(pickup_sla)) return { problem: 'Choose how soon an order is ready to pick up' };
  const complete_only = typeof pick('complete_only') === 'boolean' ? pick('complete_only') as boolean : had.complete_only;
  return { settings: { store_code, currency, pickup_method, pickup_sla, complete_only } };
}

/** A new feed address's token, and the first of it by which an owner can tell one from another. */
/** 192 bits, as hex: nothing in it to be mis-copied, and long enough that no one tries addresses. */
export function newFeedToken(): { token: string; prefix: string } {
  const token = `gf_${toHex(crypto.getRandomValues(new Uint8Array(24)))}`;
  return { token, prefix: token.slice(0, 11) };
}

/** The connection row of a store, parsed; null where the store has none. */
export async function googleIntegrationFor(env: Env, storeId: string): Promise<{ settings: GoogleSettings; token: string | null; token_prefix: string; fetched: Partial<Record<FeedKind, string>> } | null> {
  const row = await first(env, "SELECT credentials, config FROM integrations WHERE store_id = ? AND provider = 'google'", storeId);
  if (!row) return null;
  let credentials: Record<string, unknown> = {};
  let config: Record<string, unknown> = {};
  try {
    credentials = JSON.parse(String(row.credentials ?? '{}'));
    config = JSON.parse(String(row.config ?? '{}'));
  } catch {
    /* a row that does not parse keeps its defaults: the owner can save over it */
  }
  return {
    settings: { ...DEFAULT_GOOGLE_SETTINGS, ...(config.settings as GoogleSettings | undefined) },
    token_prefix: String(credentials.prefix ?? ''),
    // for the owner's page to show the addresses again; a box that will not open is a page without them, not a failed request
    token: typeof credentials.token === 'string' ? await sealed.open(env, credentials.token).catch(() => null) : null,
    fetched: (config.fetched as Partial<Record<FeedKind, string>> | undefined) ?? {},
  };
}

/** What is kept of a token: its hash for the address to be found by, the
 *  token itself sealed for the owner's page, and its first letters in the
 *  clear, to tell one address from another. */
const keptToken = async (env: Env, { token, prefix }: { token: string; prefix: string }) =>
  JSON.stringify({ token_hash: await hashKey(token), token: await sealed.seal(env, token), prefix });

/** Write a store's settings, and give it its token where it has none — the
 *  first save is what turns the feeds on. `token` given, the address changes
 *  (the old one stops answering at once). Answers with the token's first
 *  letters, for the owner to tell one address from another. */
export async function saveGoogleIntegration(env: Env, storeId: string, settings: GoogleSettings, token?: { token: string; prefix: string }): Promise<string> {
  const had = await googleIntegrationFor(env, storeId);
  const made = token ?? (had ? null : newFeedToken());
  // the fetch times are kept: they are Google's doing, not the owner's
  const config = JSON.stringify({ settings, fetched: had?.fetched ?? {} });
  if (!had) {
    const first = made!;
    await run(
      env,
      "INSERT INTO integrations (id, store_id, provider, credentials, config) VALUES (?, ?, 'google', ?, ?)",
      crypto.randomUUID(), storeId, await keptToken(env, first), config,
    );
    return first.prefix;
  }
  if (made) {
    await run(
      env,
      "UPDATE integrations SET credentials = ?, config = ? WHERE store_id = ? AND provider = 'google'",
      await keptToken(env, made), config, storeId,
    );
    return made.prefix;
  }
  await run(env, "UPDATE integrations SET config = ? WHERE store_id = ? AND provider = 'google'", config, storeId);
  return had.token_prefix;
}

/** End a store's feeds: the addresses stop answering. */
export async function removeGoogleIntegration(env: Env, storeId: string): Promise<void> {
  await run(env, "DELETE FROM integrations WHERE store_id = ? AND provider = 'google'", storeId);
}

/** The store a feed address is for — by the token in it — or null. */
export async function storeForFeedToken(env: Env, token: string): Promise<{ store: D1Row; settings: GoogleSettings } | null> {
  if (!/^gf_[a-z0-9]{20,64}$/i.test(token)) return null;
  const row = await first(
    env,
    `SELECT i.config, s.id, s.name, s.slug FROM integrations i JOIN stores s ON s.id = i.store_id
     WHERE i.provider = 'google' AND json_extract(i.credentials, '$.token_hash') = ?`,
    await hashKey(token),
  );
  if (!row) return null;
  let config: { settings?: Partial<GoogleSettings> } = {};
  try {
    config = JSON.parse(String(row.config ?? '{}'));
  } catch {
    /* as saved by saveGoogleIntegration, it parses; anything else is the defaults */
  }
  return { store: row, settings: { ...DEFAULT_GOOGLE_SETTINGS, ...(config.settings ?? {}) } };
}

/** Note that Google came for a feed — best-effort, after the answer has gone. */
export function noteFeedFetched(env: Env, storeId: string, kind: FeedKind): Promise<void> {
  return run(
    env,
    "UPDATE integrations SET last_sync_at = datetime('now'), config = json_set(config, ?, ?) WHERE store_id = ? AND provider = 'google'",
    `$.fetched.${kind}`, new Date().toISOString(), storeId,
  );
}

// ---- what the feeds say ----

/** One item as the feeds read it. */
export interface FeedItem {
  id: string;
  name: string;
  brand: string;
  sku: string;
  barcode: string;
  description: string;
  price: number | null;
  image_url: string;
  /** What the shop holds; null where it has never been counted. */
  quantity: number | null;
  category_name: string | null;
}

/** Every item of a store with what the feeds say of it, in the order the catalogue lists them. */
export async function feedItems(env: Env, storeId: string): Promise<FeedItem[]> {
  const rows = await all(
    env,
    `SELECT p.id, p.name, p.brand, p.sku, p.barcode, p.description, p.price, p.image_url,
            (SELECT sl.quantity FROM stock_levels sl WHERE sl.product_id = p.id) AS quantity,
            c.name AS category_name
     FROM products p LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.store_id = ? ORDER BY p.rowid`,
    storeId,
  );
  return rows.map((r) => ({
    id: String(r.id), name: String(r.name ?? ''), brand: String(r.brand ?? ''), sku: String(r.sku ?? ''), barcode: String(r.barcode ?? ''),
    description: String(r.description ?? ''), price: typeof r.price === 'number' ? r.price : null, image_url: String(r.image_url ?? ''),
    quantity: typeof r.quantity === 'number' ? r.quantity : null, category_name: r.category_name == null ? null : String(r.category_name),
  }));
}

/** How many of a store's items the feeds can say something of — what the panel shows an owner. */
export function feedCounts(items: FeedItem[]): { products: number; priced: number; photographed: number; listed_photo: number; counted: number; ready: number } {
  const priced = items.filter((i) => (i.price ?? 0) > 0);
  const photographed = items.filter((i) => i.image_url !== '');
  return {
    products: items.length,
    priced: priced.length,
    photographed: photographed.length,
    listed_photo: photographed.filter((i) => LISTED_PHOTO.test(i.image_url)).length,
    counted: items.filter((i) => i.quantity !== null).length,
    ready: priced.filter((i) => i.image_url !== '').length,
  };
}

/** Google's availability from a count — its own lines: 3 or more is in stock, 1 or 2 limited, none out. */
export const availabilityOf = (quantity: number | null): 'in_stock' | 'limited_availability' | 'out_of_stock' =>
  quantity === null ? 'in_stock' : quantity <= 0 ? 'out_of_stock' : quantity < 3 ? 'limited_availability' : 'in_stock';

/** The barcode as a GTIN, where it is one: 8, 12, 13 or 14 digits. '' otherwise. */
export const gtinOf = (barcode: string): string => {
  const digits = barcode.trim();
  return /^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(digits) ? digits : '';
};

/** A price as Google writes it: "1.29 USD"; a currency without cents has none. */
export const money = (price: number, currency: string): string =>
  `${['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'HUF'].includes(currency) ? Math.round(price).toString() : price.toFixed(2)} ${currency}`;

/** The one description an item has: its own, or a line from its name and aisle where it has none — Google asks for one. */
export function describeItem(item: FeedItem, storeName: string): string {
  const own = item.description.trim();
  if (own) return own.slice(0, 5000);
  const named = [item.brand, item.name].filter(Boolean).join(' ');
  return `${named}${item.category_name ? ` — from the ${item.category_name} aisle` : ''}. On the shelf at ${storeName}; the store map shows where.`.slice(0, 5000);
}

/** A photo's address as Google needs it: whole, with the site's own address in front of a bare path. */
export const absoluteUrl = (base: string, url: string): string => (/^https?:\/\//i.test(url) ? url : `${base}${url.startsWith('/') ? '' : '/'}${url}`);

/** A value as a tab-separated field: no tab, no line break, no leading or trailing room. */
const field = (value: string | number | null | undefined): string => String(value ?? '').replace(/[\t\r\n]+/g, ' ').trim();

/** Tab-separated text, in Google's column names, with an empty column where an item has nothing to say. */
export function tsv(columns: string[], rows: Record<string, string | number | null | undefined>[]): string {
  const line = (cells: (string | number | null | undefined)[]) => cells.map(field).join('\t');
  return `${line(columns)}\n${rows.map((r) => line(columns.map((c) => r[c]))).join('\n')}${rows.length ? '\n' : ''}`;
}

/** Which items a feed carries: everything, with complete_only off; an item with a price (always — Google's one hard ask) and a photo otherwise. */
export function carried(items: FeedItem[], settings: GoogleSettings): FeedItem[] {
  return items.filter((i) => (i.price ?? 0) > 0 && (!settings.complete_only || i.image_url !== ''));
}

export const PRODUCT_COLUMNS = ['id', 'title', 'description', 'link', 'image_link', 'availability', 'price', 'condition', 'brand', 'gtin', 'mpn', 'identifier_exists'];

/** The primary feed: one row per item, in the shape of Google's product data. */
export function productsFeed(items: FeedItem[], settings: GoogleSettings, store: { name: string; slug: string }, base: string): string {
  const rows = carried(items, settings).map((item) => {
    const gtin = gtinOf(item.barcode);
    return {
      id: item.id,
      title: item.name.slice(0, 150),
      description: describeItem(item, store.name),
      link: `${base}/s/${encodeURIComponent(store.slug)}?p=${encodeURIComponent(item.id)}`,
      image_link: item.image_url ? absoluteUrl(base, item.image_url) : '',
      availability: availabilityOf(item.quantity),
      price: money(item.price ?? 0, settings.currency),
      condition: 'new',
      brand: item.brand,
      gtin,
      mpn: gtin ? '' : item.sku,
      identifier_exists: gtin || item.sku ? '' : 'no',
    };
  });
  return tsv(PRODUCT_COLUMNS, rows);
}

export const INVENTORY_COLUMNS = ['id', 'store_code', 'availability', 'quantity', 'price', 'pickup_method', 'pickup_sla'];

/** The local inventory feed: the same items, with what this shop holds. */
export function inventoryFeed(items: FeedItem[], settings: GoogleSettings): string {
  const rows = carried(items, settings).map((item) => ({
    id: item.id,
    store_code: settings.store_code,
    availability: availabilityOf(item.quantity),
    // a count is a whole number to Google; an item never counted says nothing (the column is optional)
    quantity: item.quantity === null ? '' : Math.max(0, Math.round(item.quantity)),
    price: money(item.price ?? 0, settings.currency),
    pickup_method: settings.pickup_method,
    pickup_sla: settings.pickup_method ? settings.pickup_sla : '',
  }));
  return tsv(INVENTORY_COLUMNS, rows);
}

/** The feed of one kind, as text — what the address answers with. */
export async function feedText(env: Env, store: D1Row, settings: GoogleSettings, kind: FeedKind, base: string): Promise<string> {
  const items = await feedItems(env, String(store.id));
  const named = { name: String(store.name ?? ''), slug: String(store.slug ?? '') };
  return kind === 'products' ? productsFeed(items, settings, named, base) : inventoryFeed(items, settings);
}
