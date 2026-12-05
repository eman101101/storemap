import { describe, it, expect } from 'vitest';
import { BROWSE_ROWS, browseHits, mergePage, mergePages, moreToSee, searchesOnServer, type PagedPayload } from './productPage';
import { buildGroupPins } from './itemGroups';
import { parseElement } from '../types';
import type { CatalogInfo, Product, ProductLocation, ProductsPage } from '../types';

const p = (id: string, name: string): Product => ({
  id, store_id: 's', category_id: null, name, brand: '', sku: '', barcode: '', description: '',
  price: null, image_url: '', image_crop_url: '',
});
const l = (id: string, product_id: string): ProductLocation => ({
  id, product_id, floor_id: 'f1', x: 1, y: 2, rot: 0, meta: '{}',
});
/** A page: its items by id, its pins as [pin, item], and the cursor after it. */
const page = (ids: string[], pins: [pin: string, of: string][], next: string | null): ProductsPage => ({
  products: ids.map((id) => p(id, `Item ${id}`)),
  locations: pins.map(([pin, of]) => l(pin, of)),
  next,
});
const catalog: CatalogInfo = { products: 120_000, fromSku: 'ZZ-1', locations: 1, version: 1 };

/** A paged store's map: items a and b (b pinned twice), and a cursor. */
const payload = (): PagedPayload => ({
  store: {
    id: 's', name: 'Big Mart', slug: 'big-mart', address: '', description: '', phone: '', website: '', hours: '',
    logo_url: '', plan: 'free', created_at: '', updated_at: '',
  },
  floors: [],
  elements: [],
  categories: [],
  products: [p('a', 'Item a'), p('b', 'Item b')],
  locations: [l('l-a', 'a'), l('l-b', 'b'), l('l-b2', 'b')],
  catalog: null,
  products_page: { total: 6, page_size: 2, next: 'cursor-1' },
});
const ids = (rows: { id: string }[]) => rows.map((x) => x.id);

describe('searchesOnServer', () => {
  it('is false while the payload holds every item', () => {
    expect(searchesOnServer(null)).toBe(false);
    expect(searchesOnServer(undefined)).toBe(false);
    expect(searchesOnServer({})).toBe(false);
    expect(searchesOnServer({ catalog: null })).toBe(false);
  });

  it('is true for a loaded catalogue, and for a store with more items than the map carries', () => {
    expect(searchesOnServer({ catalog })).toBe(true);
    expect(searchesOnServer({ products_page: { total: 120_000, page_size: 2000, next: 'c' } })).toBe(true);
  });

  it('stays true once the last page is in: a store that pages keeps searching on the server', () => {
    expect(searchesOnServer({ products_page: { total: 2, page_size: 2000, next: null } })).toBe(true);
  });
});

describe('mergePage', () => {
  it("appends the page's items and their pins after the payload's, and takes its cursor", () => {
    const merged = mergePage(payload(), page(['c', 'd'], [['l-c', 'c'], ['l-d', 'd']], 'cursor-2'));
    expect(ids(merged.products)).toEqual(['a', 'b', 'c', 'd']);
    expect(ids(merged.locations)).toEqual(['l-a', 'l-b', 'l-b2', 'l-c', 'l-d']);
    expect(merged.products_page).toEqual({ total: 6, page_size: 2, next: 'cursor-2' });
    // the last page says so
    const last = mergePage(merged, page(['e', 'f'], [], null));
    expect(ids(last.products)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(last.products_page).toEqual({ total: 6, page_size: 2, next: null });
  });

  it('keeps the rest of the payload as it was, and touches neither of its inputs', () => {
    const data = payload();
    const incoming = page(['c'], [['l-c', 'c']], null);
    const before = JSON.stringify({ data, incoming });
    const merged = mergePage(data, incoming);
    expect(JSON.stringify({ data, incoming })).toBe(before);
    expect(merged).not.toBe(data);
    expect(merged.products).not.toBe(data.products);
    expect(merged.locations).not.toBe(data.locations);
    expect(merged.store).toBe(data.store);
    expect(merged.floors).toBe(data.floors);
    expect(merged.catalog).toBeNull();
  });

  it('adds an item the payload already holds once, not twice', () => {
    const merged = mergePage(payload(), page(['b', 'c'], [['l-b', 'b'], ['l-c', 'c']], 'x'));
    expect(ids(merged.products)).toEqual(['a', 'b', 'c']);
    // the pin of b came under an id the payload already has: once
    expect(ids(merged.locations)).toEqual(['l-a', 'l-b', 'l-b2', 'l-c']);
  });

  it('is idempotent: the same page twice is the same as once', () => {
    const incoming = page(['c', 'd'], [['l-c', 'c'], ['l-d', 'd'], ['l-b9', 'b']], null);
    const once = mergePage(payload(), incoming);
    expect(mergePage(once, incoming)).toEqual(once);
  });

  it("keeps only the pins of items it knows — the payload's or the page's", () => {
    const merged = mergePage(payload(), page(['c'], [['l-c', 'c'], ['l-zzz', 'zzz']], null));
    expect(ids(merged.locations)).toEqual(['l-a', 'l-b', 'l-b2', 'l-c']);
  });

  it('takes a new pin of an item the payload already holds', () => {
    const merged = mergePage(payload(), page(['c'], [['l-b9', 'b'], ['l-c', 'c']], null));
    expect(ids(merged.locations)).toEqual(['l-a', 'l-b', 'l-b2', 'l-b9', 'l-c']);
  });
});

describe('browseHits', () => {
  /** A shelf from x=0 to x=10: an item pinned on it is shown in its group. */
  const shelf = parseElement({
    id: 'sh1', floor_id: 'f1', type: 'shelf', shape: 'rect', label: 'Aisle 1', color: '', meta: '{}', z_index: 0,
    geometry: JSON.stringify({ x: 0, y: 0, w: 10, h: 2, rot: 0 }),
  });
  const pinned = (id: string, x: number): ProductLocation => ({ ...l(`l-${id}`, id), x, y: 1, meta: JSON.stringify({ shelfId: 'sh1' }) });
  const data: PagedPayload = {
    ...payload(),
    floors: [{ id: 'f1', store_id: 's', name: 'Ground floor', level: 1, width_m: 40, height_m: 30, background_url: '' }],
    products: [p('a', 'Item a'), p('b', 'Item b'), p('c', 'Item c'), p('d', 'Item d')],
    locations: [pinned('a', 1), pinned('c', 5)],
  };
  const groupPins = buildGroupPins(data.locations, [shelf]);

  it("lists the loaded items in the payload's order, each with where it sits — the row a search hit gets", () => {
    const rows = browseHits(data, groupPins, 3);
    expect(rows.map((r) => r.product.id)).toEqual(['a', 'b', 'c']);
    expect(rows[0]).toEqual({ product: data.products[0], located: true, focusId: 'l-a', sub: ['in Aisle 1'] });
    // an item with no pin is listed as out of stock: not a row the shopper can go to
    expect(rows[1]).toEqual({ product: data.products[1], located: false, focusId: null, sub: [] });
  });

  it('lists no more than asked, and nothing past what is loaded', () => {
    expect(browseHits(data, groupPins, 2).map((r) => r.product.id)).toEqual(['a', 'b']);
    expect(browseHits(data, groupPins, 10_000).map((r) => r.product.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(browseHits(data, groupPins, 0)).toEqual([]);
    expect(BROWSE_ROWS).toBeGreaterThan(0);
  });

  it('does not touch the payload', () => {
    const before = JSON.stringify(data);
    browseHits(data, groupPins, 4);
    expect(JSON.stringify(data)).toBe(before);
  });
});

describe('moreToSee', () => {
  it('reveals what is loaded before it asks for a page', () => {
    const data = payload(); // 2 items loaded, a cursor waiting
    expect(moreToSee(data, 0)).toBe('reveal');
    expect(moreToSee(data, 1)).toBe('reveal');
    // everything loaded is on show: the next click asks the server for a page
    expect(moreToSee(data, 2)).toBe('fetch');
    expect(moreToSee(data, 500)).toBe('fetch');
  });

  it('asks for nothing once the last page is in', () => {
    const done = mergePage(payload(), page(['c'], [], null));
    expect(moreToSee(done, 2)).toBe('reveal');
    expect(moreToSee(done, 3)).toBeNull();
    expect(moreToSee(done, 99)).toBeNull();
  });
});

describe('mergePages', () => {
  it('merges pages in the order they came, as one at a time would', () => {
    const pages = [
      page(['c', 'd'], [['l-c', 'c']], 'cursor-2'),
      page(['e', 'f'], [['l-d', 'd'], ['l-e', 'e'], ['l-f', 'f']], null),
    ];
    const merged = mergePages(payload(), pages);
    expect(merged).toEqual(pages.reduce(mergePage, payload()));
    expect(ids(merged.products)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(ids(merged.locations)).toEqual(['l-a', 'l-b', 'l-b2', 'l-c', 'l-d', 'l-e', 'l-f']);
    expect(merged.products_page!.next).toBeNull();
  });

  it('is the payload itself when there is no page', () => {
    const data = payload();
    expect(mergePages(data, [])).toBe(data);
  });
});
