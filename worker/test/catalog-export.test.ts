/**
 * `GET /api/stores/:id/catalog.csv` at catalogue size (routes/data.ts): the
 * export is written page by page as the browser reads it, instead of being
 * built whole in memory first. What comes out must be what always came out —
 * the test keeps the old one-shot builder (one SELECT, then toCsv) as its oracle.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Env } from '../src/config';
import { toCsv } from '../src/csv';
import { startApi, makeStore, noNetwork, rows, type Api, type Caller } from './helpers/api';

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

/** The export as it was built before it streamed: every row in one answer, then toCsv. */
const ONE_SHOT = `SELECT p.name, p.brand, p.sku, p.barcode, p.price, c.name AS category,
          COALESCE(sl.quantity, '') AS quantity, COALESCE(sl.reorder_point, '') AS minimum,
          COALESCE(s.name, '') AS supplier, COALESCE(p.cost_price, '') AS cost
   FROM products p
   LEFT JOIN categories c ON c.id = p.category_id
   LEFT JOIN stock_levels sl ON sl.product_id = p.id
   LEFT JOIN suppliers s ON s.id = p.supplier_id
   WHERE p.store_id = ? ORDER BY p.name COLLATE NOCASE`;

/** `n` products for a store, with cells that need every kind of quoting: commas, quotes, line breaks, unicode, names that start like a formula, blanks. */
async function seedCatalogue(env: Env, storeId: string, n: number) {
  const pad = (i: number) => String(i).padStart(5, '0');
  const id = (i: number) => `cat-${pad(i)}`;
  const categories = ['Dairy', 'Fresh produce', 'Bakery, bread & "viennoiserie"'];
  await env.DB.batch([
    ...categories.map((name, at) => env.DB.prepare('INSERT INTO categories (id, store_id, name, color) VALUES (?, ?, ?, ?)').bind(`c-${at}`, storeId, name, '#112233')),
    // every fifth item is one supplier's, at a cost — so those columns have both kinds of cell
    env.DB.prepare('INSERT INTO suppliers (id, store_id, name) VALUES (?, ?, ?)').bind('sup-1', storeId, 'Acme Foods, Inc.'),
  ]);
  const names = [
    (i: number) => `Milk, oat "barista" ${pad(i)}`,                  // a comma and quotes
    (i: number) => `Yoghurt\nlow-fat ${pad(i)}`,                      // a line break inside a cell
    (i: number) => `Crème fraîche ${pad(i)}`,                         // unicode
    (i: number) => `=SUM(A1:A${i + 1}) ${pad(i)}`,                    // starts like a formula
    (i: number) => `+bonus item ${pad(i)}`,
    (i: number) => `-reduced ${pad(i)}`,
    (i: number) => `@handle ${pad(i)}`,
    (i: number) => `401-2 ${pad(i)}`,                                 // a minus that is not first
    (i: number) => `Zucchini ${pad(i)}`,
    (i: number) => `apple ${pad(i)}`,                                 // sorts under "Milk…": case is ignored
  ];
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < n; i++) {
    const withPrice = i % 5 !== 0;
    const withCount = i % 3 === 0;
    statements.push(
      env.DB.prepare('INSERT INTO products (id, store_id, name, brand, sku, barcode, price, category_id, supplier_id, cost_price) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
        id(i), storeId, names[i % names.length](i), i % 4 === 0 ? '' : `Brand "${i % 9}", Inc.`, i % 6 === 0 ? '' : `SKU-${pad(i)}`, i % 7 === 0 ? '' : `4${pad(i)}`,
        withPrice ? Number((i % 90) + 0.5) : null, i % 8 === 0 ? null : `c-${i % 3}`,
        i % 5 === 0 ? 'sup-1' : '', i % 5 === 0 ? Number((i % 7) + 0.25) : null,
      ),
    );
    // every fourth counted product has a low-stock line, so the column has both kinds of cell
    if (withCount) statements.push(env.DB.prepare('INSERT INTO stock_levels (product_id, quantity, reorder_point) VALUES (?, ?, ?)').bind(id(i), i % 11 === 0 ? 0 : i % 40, i % 4 === 0 ? 6 : null));
  }
  for (let at = 0; at < statements.length; at += 400) await env.DB.batch(statements.slice(at, at + 400));
}

const exportCsv = (who: Caller, storeId: string) => who.fetch(`/api/stores/${storeId}/catalog.csv`);

describe('catalog.csv', () => {
  it('a 3,000-product store exports byte for byte as the one-shot builder wrote it', async () => {
    const { store } = await makeStore(owner, 'Catalogue Mart');
    await seedCatalogue(api.env, store.id, 3_000);
    const expected = toCsv(await rows(api.env, ONE_SHOT, store.id));
    expect(expected.split('\r\n')).toHaveLength(3_001); // a header, then a row a product

    const res = await exportCsv(owner, store.id);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="${store.slug}-catalog.csv"`);
    const text = await res.text();
    expect(text).toBe(expected);
    // the last three columns are the low-stock line, the supplier and the cost: blank where a product has none
    expect(text.split('\r\n').filter((l) => l.endsWith(',6,,')).length).toBeGreaterThan(100);
    expect(text.split('\r\n').filter((l) => l.endsWith(',,,')).length).toBeGreaterThan(1000);
    // a supplier with a comma in its name is quoted, as any cell is
    expect(text).toContain('"Acme Foods, Inc.",3.25');
    // the guards are still in it: a formula-looking name, a line break and quotes inside cells
    expect(text.split('\r\n')[0]).toBe('name,brand,sku,barcode,price,category,quantity,minimum,supplier,cost');
    expect(text).toContain("'=SUM(A1:A4) 00003");
    expect(text).toContain('"Yoghurt\nlow-fat 00001"');
    expect(text).toContain('"Bakery, bread & ""viennoiserie"""');
    expect(text).toContain('Zucchini 00008,,SKU-00008,400008,8.5,,,,,\r\n'); // nothing to quote: nothing quoted
    expect(text.endsWith('\r\n')).toBe(false); // joined by CRLF, none at the end
  }, 30_000); // a few thousand rows are put in first: a loaded machine takes its time over that

  it('reads the catalogue a page at a time — 5,000 rows — not in one answer', async () => {
    const { store } = await makeStore(owner, 'Paged Mart');
    await seedCatalogue(api.env, store.id, 12_500); // two and a half pages
    const before = api.sql.length;
    const res = await exportCsv(owner, store.id);
    expect(res.status).toBe(200);
    expect((await res.text()).split('\r\n')).toHaveLength(12_501);
    const reads = api.sql.slice(before).filter((s) => s.includes('COALESCE(sl.quantity'));
    expect(reads[0]).not.toContain('COLLATE NOCASE >'); // the first page starts at the top…
    expect(reads[1]).toContain('COLLATE NOCASE > ?'); // …each one after where the last stopped
    expect(reads).toHaveLength(3);
  }, 30_000);

  it('a store with nothing in it yet gives the header alone', async () => {
    const { store } = await makeStore(owner, 'Empty Mart');
    const res = await exportCsv(owner, store.id);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('name,brand,sku,barcode,price,category,quantity,minimum,supplier,cost');
  });

  it('is the owner’s and their members’ alone', async () => {
    const { store } = await makeStore(owner);
    const stranger = await api.signIn('stranger');
    expect((await exportCsv(api.anon, store.id)).status).toBe(401);
    expect((await exportCsv(stranger, store.id)).status).toBe(404);
    expect((await exportCsv(owner, store.id)).status).toBe(200);
  });
});
