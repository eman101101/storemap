/**
 * The CSV import and export, the v1 lists and setStock on the runtime they
 * deploy to (wrangler's harness: real D1, real HTTP). The in-process suites
 * prove the SQL against an in-memory SQLite; these prove the same statements on
 * D1 itself — the batched import among them, a few hundred statements a call.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type SignedIn, type TestServer } from '../harness';
import { toCsv } from '../../src/csv';

const JSONH = { 'content-type': 'application/json' };
/** The most rows one request may carry: the cap is 5,000 lines, the header among them. */
const MAX_ROWS = 4999;

let server: TestServer;
let owner: SignedIn;

beforeAll(async () => {
  server = await startServer();
  owner = await server.signIn('owner@example.com', 'Owner');
}, 120_000);
afterAll(async () => { await server?.close(); });

const makeStore = async (name: string) => {
  const { store } = await owner.json('/api/stores', { method: 'POST', headers: JSONH, body: JSON.stringify({ name }) });
  return store as { id: string; slug: string };
};
const count = async (sql: string, ...params: unknown[]) =>
  Number(((await server.env.DB.prepare(sql).bind(...params).first()) as { n?: number } | null)?.n ?? 0);
const importCsv = (storeId: string, csv: string) =>
  owner.fetch(`/api/stores/${storeId}/integrations/csv`, { method: 'POST', headers: JSONH, body: JSON.stringify({ csv }) });
/** `n` products straight into D1 — "Item 00001"… with a price — in one statement, a recursive counter standing for a row each. (A batch per thousand rows is a durable commit each, and enough of them die on the harness's connection when the machine is loaded.) Ids are the store's own (a test server keeps several stores). */
async function seedProducts(storeId: string, n: number) {
  await server.env.DB.prepare(
    `INSERT INTO products (id, store_id, name, brand, sku, barcode, price)
     WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < ?)
     SELECT 'p-' || substr(?, 1, 8) || '-' || printf('%05d', i), ?,
            'Item ' || printf('%05d', i), 'Brand ' || (i % 9), 'S-' || printf('%05d', i), '4' || printf('%05d', i), (i % 90) + 0.5
     FROM seq`
  ).bind(n, storeId, storeId).run();
}

describe('the CSV import on D1', () => {
  it('the largest request there is imports in one go — and importing it again moves no stock', async () => {
    const { id } = await makeStore('Scale Mart');
    const csv = ['sku,name,price,quantity', ...Array.from({ length: MAX_ROWS }, (_, i) => `S-${i},Item ${i},${(i % 90) + 0.5},${i % 40}`)].join('\n');
    const res = await importCsv(id, csv);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ imported: MAX_ROWS, total: MAX_ROWS, errors: [], errors_more: 0 });
    expect(await count('SELECT COUNT(*) AS n FROM products WHERE store_id = ?', id)).toBe(MAX_ROWS);
    expect(await count('SELECT COUNT(*) AS n FROM stock_levels sl JOIN products p ON p.id = sl.product_id WHERE p.store_id = ?', id)).toBe(MAX_ROWS);
    // every count was a first count except the 125 that were 0
    const moved = () => count('SELECT COUNT(*) AS n FROM stock_movements m JOIN products p ON p.id = m.product_id WHERE p.store_id = ?', id);
    expect(await moved()).toBe(MAX_ROWS - 125);

    // the same file again: every row updates its product and no count changes, so nothing is logged
    const again = await importCsv(id, csv);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ imported: MAX_ROWS, total: MAX_ROWS, errors: [], errors_more: 0 });
    expect(await count('SELECT COUNT(*) AS n FROM products WHERE store_id = ?', id)).toBe(MAX_ROWS);
    expect(await moved()).toBe(MAX_ROWS - 125);
  }, 120_000);

  it('a file keyed by barcodes imports too, and the rows that need the owner are reported', async () => {
    const { id } = await makeStore('Barcode Mart');
    const csv = [
      'barcode,name,price,quantity',
      ...Array.from({ length: 600 }, (_, i) => `${4000000000000 + i},Item ${i},${(i % 90) + 0.5},${i % 7}`),
      '9900099,,1.5,', // row 602: a barcode nobody has, and no name
      '4000000000000,Item 0 renamed,not a number,', // row 603: the first product, renamed — and a price that is no number
    ].join('\n');
    const res = await importCsv(id, csv);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      imported: 601,
      total: 602,
      errors: [
        { row: 602, name: '', sku: '', error: 'No product has this barcode yet and the row has no name — a new product needs a name.', imported: false },
        { row: 603, name: 'Item 0 renamed', sku: '', error: 'Price is not a number — the product was saved with no price. Fix it and import the row again.', imported: true },
      ],
      errors_more: 0,
    });
    expect(await count('SELECT COUNT(*) AS n FROM products WHERE store_id = ?', id)).toBe(600); // the nameless barcode made none
    // every row set a count — the 86 that were 0 made a level and no movement
    expect(await count('SELECT COUNT(*) AS n FROM stock_levels sl JOIN products p ON p.id = sl.product_id WHERE p.store_id = ?', id)).toBe(600);
    expect(await count('SELECT COUNT(*) AS n FROM stock_movements m JOIN products p ON p.id = m.product_id WHERE p.store_id = ?', id)).toBe(600 - 86);
  }, 60_000);
});

describe('setStock over HTTP', () => {
  it('answers with the level it set — and setting a count that is already right adds no movement', async () => {
    const { id } = await makeStore('Count Mart');
    expect((await importCsv(id, 'sku,name\nA-1,Apples')).status).toBe(200);
    const productId = String(
      ((await server.env.DB.prepare('SELECT id FROM products WHERE store_id = ? AND sku = ?').bind(id, 'A-1').first()) as { id: string }).id,
    );
    const set = async (quantity: number) => {
      const res = await owner.fetch(`/api/stores/${id}/stock/set`, { method: 'POST', headers: JSONH, body: JSON.stringify({ product_id: productId, quantity }) });
      return { status: res.status, ...((await res.json()) as Record<string, unknown>) };
    };
    const level = (quantity: number) => ({ level: { product_id: productId, quantity, reorder_point: null, updated_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/) } });
    expect(await set(5)).toEqual({ status: 200, ...level(5) });
    expect(await set(5)).toEqual({ status: 200, ...level(5) });
    expect(await set(0)).toEqual({ status: 200, ...level(0) });
    const movements = (await server.env.DB.prepare('SELECT delta, resulting_quantity FROM stock_movements WHERE product_id = ? ORDER BY rowid').bind(productId).all()).results;
    expect(movements).toEqual([{ delta: 5, resulting_quantity: 5 }, { delta: -5, resulting_quantity: 0 }]);
  });
});

describe('catalog.csv on D1', () => {
  /** The export as it was built before it streamed: one SELECT over the whole store, then toCsv. */
  const ONE_SHOT = `SELECT p.name, p.brand, p.sku, p.barcode, p.price, c.name AS category,
       COALESCE(sl.quantity, '') AS quantity, COALESCE(sl.reorder_point, '') AS minimum,
       COALESCE(s.name, '') AS supplier, COALESCE(p.cost_price, '') AS cost
     FROM products p
     LEFT JOIN categories c ON c.id = p.category_id
     LEFT JOIN stock_levels sl ON sl.product_id = p.id
     LEFT JOIN suppliers s ON s.id = p.supplier_id
     WHERE p.store_id = ? ORDER BY p.name COLLATE NOCASE`;

  it('streams out a page at a time, byte for byte as the one-shot builder wrote it', async () => {
    const { id, slug } = await makeStore('Export Mart');
    await seedProducts(id, 5_001); // a full page of 5,000, and one row more
    const expected = toCsv(((await server.env.DB.prepare(ONE_SHOT).bind(id).all()).results as Record<string, unknown>[]));
    expect(expected.split('\r\n')).toHaveLength(5_002);

    const res = await owner.fetch(`/api/stores/${id}/catalog.csv`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="${slug}-catalog.csv"`);
    expect(await res.text()).toBe(expected);
  }, 120_000);
});

describe('the v1 lists on D1', () => {
  it('page by cursor to the end, missing nothing twice', async () => {
    const { id } = await makeStore('Paged Mart');
    await seedProducts(id, 2_050);
    const { api_key: key } = await owner.json(`/api/stores/${id}/keys`, { method: 'POST', headers: JSONH, body: '{}' });
    type Page = { next: string | null; products?: { id: string }[]; items?: { product_id: string }[] };
    const get = async (path: string, query: Record<string, string> = {}) => {
      const qs = new URLSearchParams(query);
      const res = await server.fetch(`/api/v1/${path}${qs.size ? `?${qs}` : ''}`, { headers: { authorization: `Bearer ${key}` } });
      return { status: res.status, body: (await res.json()) as Page };
    };

    for (const { path, query, keyOf } of [
      { path: 'products', query: {}, keyOf: (page: Page) => (page.products ?? []).map((r) => r.id) },
      { path: 'stock', query: {}, keyOf: (page: Page) => (page.items ?? []).map((r) => r.product_id) },
      { path: 'stock', query: { include_products: '1' }, keyOf: (page: Page) => (page.items ?? []).map((r) => r.product_id) },
    ]) {
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page = await get(path, cursor ? { ...query, cursor } : query);
        expect(page.status).toBe(200);
        seen.push(...keyOf(page.body));
        cursor = page.body.next;
        pages += 1;
      } while (cursor);
      expect(pages).toBe(2); // 2,000, then 50
      expect(new Set(seen).size).toBe(2_050);
    }
    // the brief stock shape is the default, as before — and a bad limit is still refused
    const brief = await get('stock');
    expect(brief.body.items![0]).toMatchObject({ sku: 'S-00001', barcode: '400001', quantity: 0 });
    expect((await get('products', { limit: '0' })).status).toBe(400);
  }, 60_000);
});
