/**
 * The item pages of a store too big for its map (GET
 * /api/public/stores/:slug/products) on the runtime it deploys to: real D1,
 * real HTTP, and the edge cache a real Worker has (workerd's caches.default).
 * The pages are cached apart from the map, and cannot be purged as it is —
 * what that means after the store changes is pinned here.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type SignedIn, type TestServer } from '../harness';

const JSONH = { 'content-type': 'application/json' };
const N = 2050;
/** Item i is "Item 00000i" (p00000i), pinned at l00000i — the last one is the late item. */
const pad = (i: number) => String(i).padStart(6, '0');
const itemName = (i: number) => `Item ${pad(i)}`;
const itemId = (i: number) => `p${pad(i)}`;
const pinId = (i: number) => `l${pad(i)}`;

let server: TestServer;
let owner: SignedIn;

beforeAll(async () => {
  server = await startServer();
  owner = await server.signIn('pager@example.com', 'Pager');
}, 120_000);
afterAll(async () => { await server?.close(); });

/** A row as these routes answer it (the fields the test reads). */
interface Row { id: string; [k: string]: unknown }
interface Payload { products: Row[]; locations: Row[]; store: { name: string }; products_page: { total: number; next: string } }
interface Page { products: Row[]; locations: Row[]; next: string | null }
const read = async <T>(res: Response): Promise<T> => (await res.json()) as T;

/** The answer once the edge has `path`: cache.put finishes after the response. */
async function fromTheEdge(path: string): Promise<Response> {
  for (let tried = 0; tried < 50; tried += 1) {
    const res = await server.fetch(path);
    if (res.headers.get('x-cache') === 'HIT') return res;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`the edge never kept ${path}`);
}

describe('the item pages of a store too big for its map', () => {
  let storeId = '';
  let slug = '';
  /** "Zz Last Item" sorts after every "Item …": it is on no page the map carries. */
  const late = { id: 'late-item', name: 'Zz Last Item' };
  const mapPath = () => `/api/public/stores/${slug}`;
  const pagePath = (cursor: string, limit?: number) => `/api/public/stores/${slug}/products?cursor=${cursor}${limit ? `&limit=${limit}` : ''}`;

  it('are cached at the edge like the map, on an address of their own', async () => {
    const made = await owner.json('/api/stores', { method: 'POST', headers: JSONH, body: JSON.stringify({ name: 'Pager Mart' }) });
    storeId = made.store.id;
    slug = made.store.slug;
    const full = await owner.json(`/api/stores/${storeId}/full`);
    // 2,049 "Item"s and the late one, each with a pin on the floor
    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < N; i += 1) {
      const id = i === N - 1 ? late.id : itemId(i);
      const name = i === N - 1 ? late.name : itemName(i);
      stmts.push(server.env.DB.prepare('INSERT INTO products (id, store_id, name, sku) VALUES (?, ?, ?, ?)').bind(id, storeId, name, `SKU-${pad(i)}`));
      stmts.push(
        server.env.DB.prepare('INSERT INTO product_locations (id, product_id, floor_id, x, y) VALUES (?, ?, ?, ?, ?)')
          .bind(pinId(i), id, full.floors[0].id, 1 + (i % 30), 1 + (i % 20))
      );
      if (stmts.length >= 200) {
        await server.env.DB.batch(stmts);
        stmts.length = 0;
      }
    }
    if (stmts.length) await server.env.DB.batch(stmts);
    const published = await owner.fetch(`/api/stores/${storeId}`, { method: 'PATCH', headers: JSONH, body: JSON.stringify({ is_public: true }) });
    expect(published.status).toBe(200);

    const map = await server.fetch(mapPath());
    expect(map.status).toBe(200);
    expect(map.headers.get('x-cache')).toBe('MISS');
    expect(map.headers.get('cache-control')).toBe('public, max-age=0, s-maxage=300');
    const payload = await read<Payload>(map);
    expect(payload.products).toHaveLength(2000);
    expect(payload.products_page.total).toBe(N);
    const cursor = payload.products_page.next;
    expect(cursor).toEqual(expect.any(String));

    // a miss the first time, a hit the next
    const page = await server.fetch(pagePath(cursor));
    expect(page.status).toBe(200);
    expect(page.headers.get('x-cache')).toBe('MISS');
    expect(page.headers.get('cache-control')).toBe('public, max-age=0, s-maxage=60');
    const body = await read<Page>(page);
    expect(body.products).toHaveLength(N - 2000);
    expect(body.products.at(-1)!.id).toBe(late.id);
    expect(body.locations).toHaveLength(N - 2000);
    expect(body.next).toBeNull();
    // again from the edge, once it has been stored: the same page
    const again = await fromTheEdge(pagePath(cursor));
    expect((await read<Page>(again)).products).toEqual(body.products);
    // the map is kept too
    expect((await fromTheEdge(mapPath())).headers.get('x-cache')).toBe('HIT');
  }, 60_000);

  it('keep their edge copy through a change that makes the map miss again', async () => {
    const cursor = (await read<Payload>(await fromTheEdge(mapPath()))).products_page.next;
    expect((await fromTheEdge(pagePath(cursor))).headers.get('x-cache')).toBe('HIT');

    // A version is updated_at, to the whole second: an edit in the same second
    // as the one before it leaves it as it was. This edit gets a second of its own.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const changed = await owner.fetch(`/api/stores/${storeId}`, { method: 'PATCH', headers: JSONH, body: JSON.stringify({ name: 'Renamed Mart' }) });
    expect(changed.status).toBe(200);
    // the map is purged with every change
    const map = await server.fetch(mapPath());
    expect(map.headers.get('x-cache')).toBe('MISS');
    const fresh = await read<Payload>(map);
    expect(fresh.store.name).toBe('Renamed Mart');
    expect(fresh.products_page.next).not.toBe(cursor); // a new version, a new cursor
    // a page cannot be purged: inside its minute, the edge still has the old one
    const page = await server.fetch(pagePath(cursor));
    expect(page.status).toBe(200);
    expect(page.headers.get('x-cache')).toBe('HIT');
  }, 30_000);

  it('are answered 409 by the origin for the store as it was, and that answer is not kept', async () => {
    // a cursor of a version the edge has never been asked a page for
    const stale = pagePath(btoa(JSON.stringify({ v: '2000-01-01 00:00:00', name: itemName(0), id: itemId(0) })));
    const res = await server.fetch(stale);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'This store just changed — reload its map', stale: true });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-cache')).toBeNull();
    // asked again, the origin answers again: nothing was kept
    const again = await server.fetch(stale);
    expect(again.status).toBe(409);
    expect(again.headers.get('x-cache')).toBeNull();
    // …and the cursor of the map as it is now walks on from it
    const cursor = (await read<Payload>(await server.fetch(mapPath()))).products_page.next;
    const fresh = await server.fetch(pagePath(cursor));
    expect(fresh.status).toBe(200);
    expect((await read<Page>(fresh)).products).toHaveLength(N - 2000);
  }, 30_000);

  it("run on this runtime as written: the cursor's range, and json_each", async () => {
    // the statements the routes send, on the runtime's own D1
    const DB = server.env.DB;
    // the three after item 1, in the payload's order
    const keyset = await DB.prepare(
      `SELECT p.id FROM products p WHERE p.store_id = ? AND p.name COLLATE NOCASE >= ? AND (p.name COLLATE NOCASE > ? OR p.id > ?) ORDER BY p.name COLLATE NOCASE, p.id LIMIT ?`
    ).bind(storeId, itemName(1), itemName(1), itemId(1), 3).all<Row>();
    expect(keyset.results.map((r) => r.id)).toEqual([itemId(2), itemId(3), itemId(4)]);
    // the pins of item 5 and of the late one: each its own, in the items' order
    const pins = await DB.prepare(
      `SELECT l.id FROM json_each(?) j CROSS JOIN products p ON p.id = j.value CROSS JOIN product_locations l ON l.product_id = p.id
       WHERE p.store_id = ? ORDER BY p.name COLLATE NOCASE, p.id, l.rowid`
    ).bind(JSON.stringify([late.id, itemId(5)]), storeId).all<Row>();
    expect(pins.results.map((r) => r.id)).toEqual([pinId(5), pinId(N - 1)]);
  });

  it('leave the search finding an item the map did not carry', async () => {
    const res = await server.fetch(`/api/public/stores/${slug}/search?q=last`);
    expect(res.status).toBe(200);
    const { results } = await read<{ results: Row[] }>(res);
    expect(results.map((r) => [r.id, r.name])).toEqual([[late.id, late.name]]);
  });

  it("and the item's own route saying where it faces", async () => {
    const res = await server.fetch(`/api/public/stores/${slug}/products/${late.id}`);
    expect(res.status).toBe(200);
    const { product, facings } = await read<{ product: Row; facings: { location: Row }[] }>(res);
    expect(product.id).toBe(late.id);
    expect(product.name).toBe(late.name);
    expect(facings).toHaveLength(1);
    expect(facings[0]!.location.product_id).toBe(late.id);
  });
});
