/**
 * A store of 120,000 SKUs, none of it generated (no catalogue), on the runtime
 * it deploys to: the map stays the size of its first 2,000 items however many
 * the store has, the pages walk its whole length without a gap, and search,
 * an item's own route and a shelf's window still reach past the first page.
 *
 * What this measures it also prints, one SCALE line a test, since the numbers
 * are the point: seed time, payload bytes, and the latency of each route.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type SignedIn, type TestServer } from '../harness';

const JSONH = { 'content-type': 'application/json' };
const N = 120_000;
/** The last 2,000 items are facings of one shelf, laid along it like a generated catalogue's. */
const SHELF = 2000;
const CAP = 2000;
const PAGE = 200;

let server: TestServer;
let owner: SignedIn;

beforeAll(async () => {
  server = await startServer();
  owner = await server.signIn('scale@example.com', 'Scale');
}, 120_000);
afterAll(async () => { await server?.close(); });

const pad = (i: number) => String(i).padStart(7, '0');
const itemId = (i: number) => `p${pad(i)}`;
const isShelf = (i: number) => i >= N - 1 - SHELF && i < N - 1;
/** "Item A 0000000", "Item B 0000001" … spread over the alphabet; then the shelf's "Zz Shelf …"; the last one "Zz Zinger Zebra". */
const itemName = (i: number) => (i === N - 1 ? 'Zz Zinger Zebra' : isShelf(i) ? `Zz Shelf ${pad(i)}` : `Item ${String.fromCharCode(65 + (i % 26))} ${pad(i)}`);

/** The store's whole item list in the payload's order — by name, ties on name by id — as this test knows it. */
const inOrder = Array.from({ length: N }, (_, i) => ({ id: itemId(i), name: itemName(i) }))
  .sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : a.id < b.id ? -1 : 1))
  .map((x) => x.id);

/** A row as these routes answer it (the fields the test reads). */
interface Row { id: string; product_id: string; meta: string; [k: string]: unknown }
/** What the bodies the test reads hold. */
interface Body {
  products: Row[];
  locations: Row[];
  results: Row[];
  product: Row;
  facings: { location: Row }[];
  slots: { product: Row; location: Row }[];
  levels: unknown[];
  next: string | null;
  products_page: { total: number; page_size: number; next: string | null };
}

/** A request with its body read: how long it took, and how big the answer was. */
async function timed(path: string) {
  const t = performance.now();
  const res = await server.fetch(path);
  const text = await res.text();
  return { res, ms: Math.round(performance.now() - t), bytes: text.length, body: JSON.parse(text) as Body };
}
const line = (label: string, row: Record<string, unknown>) => console.log(`SCALE ${label} ${JSON.stringify(row)}`);
/** The answer once the edge has `path` (cache.put finishes after the response): how long a hit takes. */
async function fromTheEdge(path: string) {
  for (let tried = 0; ; tried += 1) {
    const answer = await timed(path);
    if (answer.res.headers.get('x-cache') === 'HIT' || tried >= 50) return answer;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** What a cursor says. */
const decode = (cursor: string): { v: string; name: string; id: string } =>
  JSON.parse(atob(cursor.replace(/-/g, '+').replace(/_/g, '/')));
/** The cursor the route issues, made here for a place in the list no page has reached yet. */
const cursorAt = (version: string, rank: number) =>
  btoa(JSON.stringify({ v: version, name: itemName(Number(inOrder[rank]!.slice(1))), id: inOrder[rank] }));
const pagePath = (slug: string, cursor: string, limit = PAGE) => `/api/public/stores/${slug}/products?cursor=${encodeURIComponent(cursor)}&limit=${limit}`;

describe('a store of 120,000 items without a catalogue', () => {
  let storeId = '';
  const slug = 'scale-120k';
  let floorId = '';
  let shelfId = '';
  let version = '';
  let mapCursor = '';
  /** what the map's 2,000 carried */
  const inline = inOrder.slice(0, CAP);

  it('is seeded straight into the database, and published', async () => {
    const made = await owner.json('/api/stores', { method: 'POST', headers: JSONH, body: JSON.stringify({ name: 'Scale 120k' }) });
    storeId = made.store.id;
    const full = await owner.json(`/api/stores/${storeId}/full`);
    floorId = full.floors[0].id as string;
    // one shelf, as the editor would save it: its facings carry its id and their place along it
    shelfId = crypto.randomUUID();
    const saved = await owner.fetch(`/api/floors/${floorId}/elements`, {
      method: 'PUT', headers: JSONH,
      body: JSON.stringify({ elements: [{ id: shelfId, type: 'shelf', shape: 'rect', label: 'Aisle 1', geometry: { x: 5, y: 6, w: 20, h: 1, rot: 0 } }] }),
    });
    expect(saved.status).toBe(200);

    // Two statements, not a batch per 200 rows: each batch is a durable
    // commit here, and 1,200 of them took the better part of ten minutes on a
    // loaded machine. The search index fills by trigger either way.
    const t = performance.now();
    const DB = server.env.DB;
    const seq = 'WITH RECURSIVE seq(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM seq WHERE i < ?)';
    await DB.prepare(
      `INSERT INTO products (id, store_id, name, brand, sku, barcode, price) ${seq}
       SELECT 'p' || printf('%07d', i), ?,
              CASE WHEN i = ? THEN 'Zz Zinger Zebra'
                   WHEN i >= ? THEN 'Zz Shelf ' || printf('%07d', i)
                   ELSE 'Item ' || char(65 + (i % 26)) || ' ' || printf('%07d', i) END,
              'Brand ' || (i % 97), 'SKU-' || printf('%07d', i), CAST(4000000000000 + i AS TEXT), (i % 500) + 0.99
       FROM seq`
    ).bind(N - 1, storeId, N - 1, N - 1 - SHELF).run();
    await DB.prepare(
      `INSERT INTO product_locations (id, product_id, floor_id, x, y, meta) ${seq}
       SELECT 'l' || printf('%07d', i), 'p' || printf('%07d', i), ?, 5 + (i % 200) / 10.0, 6,
              CASE WHEN i >= ? AND i < ? THEN json_object('shelfId', ?, 'shelf_level', i % 4, 'u', ((i * 7919) % 1999) / 1999.0)
                   ELSE '{}' END
       FROM seq`
    ).bind(N - 1, floorId, N - 1 - SHELF, N - 1, shelfId).run();
    await DB.prepare("UPDATE stores SET is_public = 1, slug = ? WHERE id = ?").bind(slug, storeId).run();
    version = String((await DB.prepare('SELECT updated_at FROM stores WHERE id = ?').bind(storeId).first())!.updated_at);
    const counts = await DB.prepare('SELECT (SELECT COUNT(*) FROM products WHERE store_id = ?) AS p, (SELECT COUNT(*) FROM product_locations l JOIN products pr ON pr.id = l.product_id WHERE pr.store_id = ?) AS l, (SELECT COUNT(*) FROM products_fts) AS f').bind(storeId, storeId).first();
    line('seed', { items: N, ms: Math.round(performance.now() - t), rows: counts });
    expect(counts).toMatchObject({ p: N, l: N, f: N });
  }, 180_000);

  it('has a map no bigger than its first 2,000 items, which say how many follow', async () => {
    const path = `/api/public/stores/${slug}`;
    const miss = await timed(path);
    expect(miss.res.status).toBe(200);
    expect(miss.res.headers.get('x-cache')).toBe('MISS');
    expect(miss.body.products.map((p: { id: string }) => p.id)).toEqual(inline);
    expect(miss.body.locations).toHaveLength(CAP);
    expect(miss.body.products_page.total).toBe(N);
    expect(miss.body.products_page.page_size).toBe(CAP);
    mapCursor = miss.body.products_page.next as string;
    expect(decode(mapCursor)).toEqual({ v: version, name: itemName(Number(inline.at(-1)!.slice(1))), id: inline.at(-1) });
    const hit = await fromTheEdge(path);
    expect(hit.res.headers.get('x-cache')).toBe('HIT');
    line('map', { missMs: miss.ms, hitMs: hit.ms, bytes: miss.bytes, items: miss.body.products.length, pins: miss.body.locations.length, total: miss.body.products_page.total });
  }, 120_000);

  it('walks its pages from the map on with no gap and no overlap', async () => {
    const pages: { ms: number; bytes: number; n: number }[] = [];
    let ids: string[] = [];
    let next = mapCursor;
    for (let p = 0; p < 5; p += 1) {
      const { res, ms, bytes, body } = await timed(pagePath(slug, next));
      expect(res.status).toBe(200);
      expect(res.headers.get('x-cache')).toBe('MISS');
      expect(body.products).toHaveLength(PAGE);
      // only the page's own pins
      const own = new Set(body.products.map((x) => x.id));
      expect(body.locations.every((l) => own.has(l.product_id))).toBe(true);
      expect(body.locations).toHaveLength(PAGE);
      ids = ids.concat(body.products.map((x) => x.id));
      pages.push({ ms, bytes, n: body.products.length });
      if (!body.next) throw new Error('the pages ended early');
      next = body.next;
    }
    // the map's 2,000, then the five pages: the first 3,000 items, each once, in order
    expect(ids).toEqual(inOrder.slice(CAP, CAP + 5 * PAGE));
    // the same page again, from the edge
    const hit = await fromTheEdge(pagePath(slug, mapCursor));
    line('pages', { first: pages[0], deep: pages.at(-1), pages, hitMs: hit.ms, walked: ids.length });
    expect(hit.res.headers.get('x-cache')).toBe('HIT');
  }, 120_000);

  it('ends with a page whose next is null', async () => {
    // the 500 last items, 200 a page: three pages, the last one short
    let next: string | null = cursorAt(version, N - 501);
    const ids: string[] = [];
    const ms: number[] = [];
    for (let guard = 0; next && guard < 10; guard += 1) {
      const { res, ms: took, body } = await timed(pagePath(slug, next));
      expect(res.status).toBe(200);
      ids.push(...body.products.map((x: { id: string }) => x.id));
      ms.push(took);
      next = body.next;
    }
    expect(ms).toHaveLength(3);
    expect(ids).toEqual(inOrder.slice(N - 500));
    line('lastPages', { ms, items: ids.length });
  }, 120_000);

  it('is searched to its last item', async () => {
    const one = await timed(`/api/public/stores/${slug}/search?q=zinger`);
    expect(one.res.status).toBe(200);
    expect(one.body.results.map((r) => [r.id, r.name])).toEqual([[itemId(N - 1), 'Zz Zinger Zebra']]);
    // how a word most items begin with fares (the answer is the first 40 by name)
    const broad = await timed(`/api/public/stores/${slug}/search?q=item`);
    expect(broad.res.status).toBe(200);
    expect(broad.body.results).toHaveLength(40);
    line('search', { zingerMs: one.ms, broadMs: broad.ms, broadBytes: broad.bytes });
  }, 120_000);

  it("gives an item past the first page its route and its shelf's window", async () => {
    const rank = 5000; // on no page the map carries
    expect(inline).not.toContain(inOrder[rank]);
    const item = await timed(`/api/public/stores/${slug}/products/${inOrder[rank]}`);
    expect(item.res.status).toBe(200);
    expect(item.body.product.id).toBe(inOrder[rank]);
    expect(item.body.facings).toHaveLength(1);
    expect(item.body.facings[0].location.product_id).toBe(inOrder[rank]);

    // the shelf's stretch around its middle, as a shopper sent to a facing of it opens it
    const window = await timed(`/api/public/stores/${slug}/shelves/${shelfId}/window?u=0.5&each=8`);
    expect(window.res.status).toBe(200);
    expect(window.body.slots.length).toBeGreaterThan(8);
    const shelfItemIds = new Set(inOrder.slice(N - 1 - SHELF, N - 1));
    expect(window.body.slots.every((s: { product: { id: string } }) => shelfItemIds.has(s.product.id))).toBe(true);
    expect(window.body.slots.every((s: { location: { meta: string } }) => JSON.parse(s.location.meta).shelfId === shelfId)).toBe(true);
    line('itemAndWindow', { itemMs: item.ms, windowMs: window.ms, windowSlots: window.body.slots.length, levels: window.body.levels });
  }, 120_000);
});
