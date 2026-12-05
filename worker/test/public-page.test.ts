/**
 * The public map payload of a store too big to ship whole, and the item pages
 * that continue it (GET /api/public/stores/:slug/products), over the real app,
 * in process.
 *
 * Two things are pinned here above all. A store that fits keeps exactly the
 * payload it had — the items in their old order, pins included, and no
 * `products_page` key. And a store that does not fit is paged without a gap
 * and without an overlap, through items that share a name.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Env } from '../src/config';
import { all } from '../src/db';
import { startApi, makeStore, noNetwork, type Api, type Caller } from './helpers/api';

let api: Api;
let owner: Caller;

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  noNetwork();
  api = await startApi();
  owner = await api.signIn('owner');
});
afterEach(() => {
  api.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

interface Item { id: string; name: string; sku?: string; pin?: boolean }

/** Items straight into the database — a pin each on the floor unless `pin` is
 *  false — without a request per item. The search index fills by trigger. */
async function seed(storeId: string, floorId: string, items: Item[]): Promise<void> {
  const { DB } = api.env;
  const stmts: D1PreparedStatement[] = [];
  for (const [i, it] of items.entries()) {
    stmts.push(DB.prepare('INSERT INTO products (id, store_id, name, sku) VALUES (?, ?, ?, ?)').bind(it.id, storeId, it.name, it.sku ?? ''));
    if (it.pin !== false) {
      stmts.push(
        DB.prepare('INSERT INTO product_locations (id, product_id, floor_id, x, y) VALUES (?, ?, ?, ?, ?)')
          .bind(`l-${it.id}`, it.id, floorId, i % 97, Math.floor(i / 97))
      );
    }
    if (stmts.length >= 200) {
      await DB.batch(stmts);
      stmts.length = 0;
    }
  }
  if (stmts.length) await DB.batch(stmts);
}

/** A published store (one floor) holding `items`. */
async function published(name: string, items: Item[]) {
  const { store, floorId } = await makeStore(owner, name);
  await seed(store.id, floorId, items);
  await owner.patch(`/api/stores/${store.id}`, { is_public: true });
  return { store, floorId };
}

const pad = (i: number) => String(i).padStart(4, '0');
/** "Item 0000" … "Item <n - 1>", ids p0000 … */
const items = (n: number): Item[] => Array.from({ length: n }, (_, i) => ({ id: `p${pad(i)}`, name: `Item ${pad(i)}` }));

/**
 * The payload's item lists as the route built them before there was a cap:
 * its two queries. The order each used to answer in is said in its ORDER BY
 * now: it was the query plan's own (items by name, ties in the order they were
 * added; pins in that item order), and the catalogue index (migration 028)
 * would answer the bare `ORDER BY name` another way — ties by id. What the
 * route answers for a store that fits is compared against this, ties on name
 * and all.
 */
async function beforeTheCap(env: Env, storeId: string, skuBelow?: string) {
  const own = skuBelow ? ' AND p.sku < ?' : '';
  const params = skuBelow ? [storeId, skuBelow] : [storeId];
  const products = await all(
    env,
    `SELECT p.id, p.name, p.brand, p.sku, p.description, p.price, p.image_url, p.image_crop_url,
            c.name AS category_name, c.color AS category_color
     FROM products p LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.store_id = ?${own} ORDER BY p.name COLLATE NOCASE, p.rowid`,
    ...params
  );
  const locations = await all(
    env,
    `SELECT l.id, l.product_id, l.floor_id, l.x, l.y, l.meta
     FROM product_locations l JOIN products p ON p.id = l.product_id
     WHERE p.store_id = ?${own} ORDER BY p.rowid, l.rowid`,
    ...params
  );
  return {
    products,
    locations: locations.map((l) => ({ ...l, shelfId: null })),
  };
}

interface Row { id: string; name?: string; product_id?: string; [k: string]: unknown }
interface Page { products: Row[]; locations: Row[]; next: string | null }
interface Payload extends Omit<Page, 'next'> {
  store: { id: string; slug: string };
  catalog: unknown;
  products_page?: { total: number; page_size: number; next: string | null };
}
interface Cursor { v: string; name: string; id: string }

const mapOf = async (slug: string): Promise<Payload> => (await api.anon.fetch(`/api/public/stores/${slug}`)).json();
/** One page; `limit` rides along as asked, whatever it is. */
const pageOf = async (slug: string, cursor: string, limit?: string) => {
  const res = await api.anon.fetch(`/api/public/stores/${slug}/products?cursor=${cursor}${limit === undefined ? '' : `&limit=${limit}`}`);
  return { res, body: (await res.json()) as Page & { error?: string; stale?: boolean } };
};
/** What a cursor says, to a test that looks inside one. */
const open = (cursor: string): Cursor =>
  JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(cursor.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0))));
const versionOf = async (storeId: string) =>
  String((await api.env.DB.prepare('SELECT updated_at FROM stores WHERE id = ?').bind(storeId).first())!.updated_at);

/**
 * 2,004 items whose order puts a shared name across the page boundary: 1,999
 * "Item"s, then three "Milk"s, then two "Zeta"s. The Milks are added as m-c,
 * m-a, m-b — neither the id order nor the order they must come in — and the
 * map's 2,000 end with m-a, so the first page begins inside the name.
 */
const acrossTheBoundary = (): Item[] => [
  ...items(1999),
  { id: 'm-c', name: 'Milk' },
  { id: 'm-a', name: 'Milk', pin: false },
  { id: 'm-b', name: 'milk' },
  { id: 'z1', name: 'Zeta One' },
  { id: 'z2', name: 'Zeta Two' },
];
const idsInOrder = [...items(1999).map((it) => it.id), 'm-a', 'm-b', 'm-c', 'z1', 'z2'];

/** Every page from the map's cursor on, `limit` a page: the pages, the ids
 *  they carried, and where the walk ended (null: the last page). */
async function walk(slug: string, payload: Payload, limit?: string) {
  const pages: Page[] = [];
  let next: string | null = payload.products_page!.next;
  for (let guard = 0; next && guard < 50; guard += 1) {
    const { res, body } = await pageOf(slug, next, limit);
    expect(res.status).toBe(200);
    pages.push(body);
    next = body.next;
  }
  return { pages, ids: pages.flatMap((p) => p.products.map((x) => x.id)), next };
}

/** A catalogue is loaded behind `slug`: from `fromSku` on, the items are generated. */
function loadCatalogue(slug: string, products: number): Promise<unknown> {
  return api.env.DB.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)')
    .bind(`seed:catalog:${slug}`, JSON.stringify({ products, fromSku: 'ZZ-GEN-0001', locations: 9, version: 1 }))
    .run();
}

describe('the map payload of a store without a catalogue', () => {
  it('is exactly what it was for a store that fits, and says nothing about pages', async () => {
    const { store } = await published('Small Mart', [
      { id: 'b', name: 'Milk 2%' },
      { id: 'c', name: 'Apples' },
      { id: 'a', name: 'Zebra Cakes', pin: false },
    ]);
    const payload = await mapOf(store.slug);
    expect(payload).not.toHaveProperty('products_page');
    const before = await beforeTheCap(api.env, store.id);
    expect(payload.products).toEqual(before.products);
    expect(payload.locations).toEqual(before.locations);
    // the rest of the payload is built as it was
    expect(Object.keys(payload)).toEqual(['store', 'floors', 'elements', 'categories', 'products', 'locations', 'catalog']);
    expect(payload.store.id).toBe(store.id);
    expect(payload.catalog).toBeNull();
  });

  it('keeps the order of same-named items that a fitting store always had', async () => {
    // added as m-c, a1, m-a, a2, m-b: that is the order they used to come in, ties on name and all
    const { store } = await published('Tied Mart', [
      { id: 'm-c', name: 'Milk' },
      { id: 'a1', name: 'apples' },
      { id: 'm-a', name: 'milk' },
      { id: 'a2', name: 'Apples' },
      { id: 'm-b', name: 'MILK' },
    ]);
    const payload = await mapOf(store.slug);
    expect(payload).not.toHaveProperty('products_page');
    expect(payload.products.map((p) => p.id)).toEqual(['a1', 'a2', 'm-c', 'm-a', 'm-b']);
    expect(payload.locations.map((l) => l.id)).toEqual(['l-m-c', 'l-a1', 'l-m-a', 'l-a2', 'l-m-b']);
    const before = await beforeTheCap(api.env, store.id);
    expect(payload.products).toEqual(before.products);
    expect(payload.locations).toEqual(before.locations);
  });

  it('carries the first 2,000 items by name, with their own pins only, and says how many the store has', async () => {
    const { store } = await published('Big Mart', acrossTheBoundary());
    const payload = await mapOf(store.slug);
    expect(payload.products).toHaveLength(2000);
    // by name, ties on name by id: the map's list ends inside the three Milks
    expect(payload.products.map((p) => p.id).slice(-2)).toEqual(['p1998', 'm-a']);
    // only the pins of the items carried — and every one of them (m-a has no pin)
    const carried = new Set(payload.products.map((p) => p.id));
    expect(payload.locations.every((l) => carried.has(l.product_id!))).toBe(true);
    expect(payload.locations.map((l) => l.id).sort()).toEqual([...carried].filter((id) => id !== 'm-a').map((id) => `l-${id}`).sort());
    expect(payload.locations).toHaveLength(1999);
    expect(payload.products_page).toEqual({ total: 2004, page_size: 2000, next: expect.any(String) });
    // the cursor is the store's version and where its last item stands
    expect(open(payload.products_page!.next!)).toEqual({ v: await versionOf(store.id), name: 'Milk', id: 'm-a' });
    expect(payload.catalog).toBeNull();
  });

  it('orders by name, not by when an item was added', async () => {
    // the 2,001st item added sorts first; "Item 1999" is the one the map then cannot hold
    const { store } = await published('Late Mart', [...items(2000), { id: 'aaa', name: 'AAA Zero' }]);
    const payload = await mapOf(store.slug);
    expect(payload.products.map((p) => p.id).slice(0, 2)).toEqual(['aaa', 'p0000']);
    expect(payload.products.map((p) => p.id).at(-1)).toBe('p1998');
    expect(payload.products).toHaveLength(2000);
    expect(payload.products_page!.total).toBe(2001);
    const { pages, next } = await walk(store.slug, payload);
    expect(pages).toHaveLength(1);
    expect(pages[0]!.products.map((p) => p.id)).toEqual(['p1999']);
    expect(next).toBeNull();
  });

  it('is exactly what it was for a store with a catalogue, however many items of its own it has', async () => {
    const { store } = await published('Catalogue Mart', items(2003));
    // a catalogue is loaded behind it: everything from this SKU on is generated
    await loadCatalogue(store.slug, 120_005);
    const payload = await mapOf(store.slug);
    expect(payload).not.toHaveProperty('products_page');
    expect(payload.products).toHaveLength(2003); // its own items, all of them
    const before = await beforeTheCap(api.env, store.id, 'ZZ-GEN-0001');
    expect(payload.products).toEqual(before.products);
    expect(payload.locations).toEqual(before.locations);
  });
});

describe('the item pages of a store too big for the map', () => {
  it('continue the map payload with no gap and no overlap, through items sharing a name', async () => {
    const { store } = await published('Big Mart', acrossTheBoundary());
    const payload = await mapOf(store.slug);
    const { pages, ids, next } = await walk(store.slug, payload);
    expect(pages).toHaveLength(1);
    // m-a was the map's last item: its two namesakes follow, by id
    expect(ids).toEqual(['m-b', 'm-c', 'z1', 'z2']);
    // every item once, in the payload's order
    expect([...payload.products.map((p) => p.id), ...ids]).toEqual(idsInOrder);
    expect(next).toBeNull();
  });

  it('walk all that follows the map at any page size, and end with next: null', async () => {
    const { store } = await published('Paged Mart', items(2030));
    const payload = await mapOf(store.slug);
    expect(payload.products_page!.total).toBe(2030);
    const { pages, ids, next } = await walk(store.slug, payload, '7');
    expect(pages.map((p) => p.products.length)).toEqual([7, 7, 7, 7, 2]);
    expect(ids).toEqual(items(2030).slice(2000).map((it) => it.id));
    expect(next).toBeNull();
    // one item a page walks the same items, each page ending in a cursor but the last
    const ones = await walk(store.slug, payload, '1');
    expect(ones.ids).toEqual(ids);
    expect(ones.pages).toHaveLength(30);
    expect(ones.pages.slice(0, -1).every((p) => p.next !== null)).toBe(true);
    expect(ones.next).toBeNull();
  });

  it('carry only the pins of their own items', async () => {
    const { store } = await published('Big Mart', acrossTheBoundary());
    const payload = await mapOf(store.slug);
    const { pages } = await walk(store.slug, payload);
    expect(pages[0]!.locations.map((l) => l.id).sort()).toEqual(['l-m-b', 'l-m-c', 'l-z1', 'l-z2']);
    // the same rows the map's own lists carry
    expect(Object.keys(pages[0]!.locations[0]!).sort()).toEqual(Object.keys(payload.locations[0]!).sort());
    expect(Object.keys(pages[0]!.products[0]!).sort()).toEqual(Object.keys(payload.products[0]!).sort());
  });

  it('take a limit of 1 to 200, and otherwise 200', async () => {
    const { store } = await published('Big Mart', acrossTheBoundary());
    const { products_page } = await mapOf(store.slug);
    // 4 items follow the map: how many each asked-for limit brings back
    for (const [asked, taken] of [['1', 1], ['2', 2], ['3', 3], ['200', 4], ['999', 4], ['0', 4], ['-5', 1], ['abc', 4], ['2.6', 3]] as const) {
      const { res, body } = await pageOf(store.slug, products_page!.next!, asked);
      expect(res.status, asked).toBe(200);
      expect(body.products, asked).toHaveLength(taken);
    }
  });

  it('refuse a cursor that is not one', async () => {
    const { store } = await published('Big Mart', acrossTheBoundary());
    const base = `/api/public/stores/${store.slug}/products`;
    // none; not base64; JSON that is not a cursor; bytes that are not text
    for (const cursor of ['', 'not-a-cursor', 'eyJub3QiOnRydWV9', '%ED%A0%80']) {
      const res = await api.anon.fetch(cursor ? `${base}?cursor=${cursor}` : base);
      expect(res.status, cursor).toBe(400);
      expect(await res.json(), cursor).toEqual({ error: 'Bad cursor' });
    }
  });

  it('answer 409 to the cursor of a store that has changed since, and are not cached', async () => {
    const { store } = await published('Big Mart', acrossTheBoundary());
    const { products_page } = await mapOf(store.slug);
    // a change that did not go through the API: the version is simply another one now
    await api.env.DB.prepare("UPDATE stores SET updated_at = '2000-01-01 00:00:00' WHERE id = ?").bind(store.id).run();
    const { res, body } = await pageOf(store.slug, products_page!.next!);
    expect(res.status).toBe(409);
    expect(body).toEqual({ error: 'This store just changed — reload its map', stale: true });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-cache')).toBeNull();
    // a cursor made for another time is the same answer
    const otherTime = btoa(JSON.stringify({ v: '2000-01-01 00:00:01', name: 'Milk', id: 'm-a' }));
    expect((await pageOf(store.slug, otherTime)).res.status).toBe(409);
  });

  it("answer the map's 404 for a store that is not published", async () => {
    const { store } = await published('Big Mart', acrossTheBoundary());
    const { products_page } = await mapOf(store.slug);
    await owner.patch(`/api/stores/${store.id}`, { is_public: false });
    for (const slug of [store.slug, 'no-such-store']) {
      const res = await api.anon.fetch(`/api/public/stores/${slug}/products?cursor=${products_page!.next}`);
      expect(res.status, slug).toBe(404);
      expect(await res.json(), slug).toEqual({ error: 'Store not found' });
    }
  });

  it('carry only the own items of a store with a catalogue, as its map does', async () => {
    // a generated item sorts after the own ones: a page that did not keep to the own items would carry it
    const { store } = await published('Catalogue Mart', [
      ...items(2002),
      { id: 'g1', name: 'Zed Generated One', sku: 'ZZ-GEN-0001' },
      { id: 'g2', name: 'Zed Generated Two', sku: 'ZZ-GEN-0002' },
    ]);
    await loadCatalogue(store.slug, 120_002);
    const payload = await mapOf(store.slug);
    expect(payload).not.toHaveProperty('products_page'); // its map is as it was
    expect(payload.products).toHaveLength(2002);
    // no cursor was ever issued for it — one made by hand walks the own items only
    const handMade = btoa(JSON.stringify({ v: await versionOf(store.id), name: 'Item 2000', id: 'p2000' } satisfies Cursor));
    const { res, body } = await pageOf(store.slug, handMade, '500');
    expect(res.status).toBe(200);
    expect(body.products.map((p) => p.id)).toEqual(['p2001']);
    expect(body.next).toBeNull();
  });
});

describe('the item pages at the edge', () => {
  /** An edge cache that keeps what is put into it, by URL. (startApi stubs
   *  Node's missing Cache API with one that never answers.) */
  function edgeCache() {
    const kept = new Map<string, Response>();
    vi.stubGlobal('caches', {
      default: {
        match: async (req: Request) => kept.get(req.url)?.clone(),
        put: async (req: Request, res: Response) => {
          kept.set(req.url, res);
        },
        delete: async (req: Request) => kept.delete(req.url),
      },
    });
    return kept;
  }

  it('are cached apart from the map, on their own address, for a minute', async () => {
    const { store } = await published('Big Mart', acrossTheBoundary());
    const { products_page } = await mapOf(store.slug); // a MISS, under the stub
    const cache = edgeCache();

    const map = await api.anon.fetch(`/api/public/stores/${store.slug}`);
    expect(map.headers.get('x-cache')).toBe('MISS');
    expect(map.headers.get('cache-control')).toBe('public, max-age=0, s-maxage=300');

    const cursor = products_page!.next!;
    const first = await pageOf(store.slug, cursor);
    expect(first.res.headers.get('x-cache')).toBe('MISS');
    expect(first.res.headers.get('cache-control')).toBe('public, max-age=0, s-maxage=60');
    // the map's address, the page's, and nothing else
    expect([...cache.keys()].sort()).toEqual([
      `http://map.example/api/public/stores/${store.slug}`,
      `http://map.example/api/public/stores/${store.slug}/products?cursor=${cursor}&limit=200`,
    ]);

    // again from the edge — and a limit past the maximum asks for the same page
    for (const suffix of ['', '&limit=200', '&limit=5000']) {
      const again = await api.anon.fetch(`/api/public/stores/${store.slug}/products?cursor=${cursor}${suffix}`);
      expect(again.headers.get('x-cache'), suffix).toBe('HIT');
      expect(((await again.json()) as Page).products).toEqual(first.body.products);
    }
    // a different limit is a different page
    const two = await pageOf(store.slug, cursor, '2');
    expect(two.res.headers.get('x-cache')).toBe('MISS');
    expect(two.body.products).toHaveLength(2);
    expect(cache.size).toBe(3);
  });

  it('never cache what is not a page', async () => {
    const { store } = await published('Big Mart', acrossTheBoundary());
    const { products_page } = await mapOf(store.slug);
    const cache = edgeCache();
    expect((await pageOf(store.slug, 'not-a-cursor')).res.status).toBe(400);
    await owner.patch(`/api/stores/${store.id}`, { is_public: false });
    expect((await api.anon.fetch(`/api/public/stores/${store.slug}/products?cursor=${products_page!.next}`)).status).toBe(404);
    expect(cache.size).toBe(0);
  });
});
