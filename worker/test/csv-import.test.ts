/**
 * The CSV import at catalogue scale (src/stock.ts and its route): the bulk
 * path must leave the database exactly as a row-at-a-time import would, in a
 * handful of D1 round trips; a count that does not change is not a movement;
 * and the route reports every row that needs the owner, by row number.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Env } from '../src/config';
import { migrate } from '../src/migrate';
import { sqliteEnv, insertUser } from './helpers/d1';
import { rowsFromCsv, MAX_CSV_ERRORS } from '../src/csv';
import { upsertProduct, setStock, importCsvRows } from '../src/stock';
import { startApi, makeStore, noNetwork, rows, JSONH, type Api, type Caller } from './helpers/api';

/** A migrated database whose user (`u1`) owns one store (`s1`). */
async function fresh() {
  const { env, close } = sqliteEnv();
  await migrate(env);
  await insertUser(env, 'u1');
  await env.DB.prepare("INSERT INTO stores (id, owner_id, name, slug) VALUES ('s1', 'u1', 'Test Mart', 'test-mart')").run();
  return { env, close };
}

const productId = async (env: Env, input: Record<string, unknown>) => String((await upsertProduct(env, 's1', input))!.product.id);
const movements = (env: Env) =>
  rows(env, 'SELECT product_id, delta, resulting_quantity, reason, source FROM stock_movements ORDER BY rowid');
const level = (env: Env, id: string) => env.DB.prepare('SELECT * FROM stock_levels WHERE product_id = ?').bind(id).first();
const COUNT = { reason: 'count', source: 'manual' };

describe('setStock', () => {
  // (the D1 double answers a batch's closing SELECT with its rows, as the
  //  service does — so what setStock answers can be asserted here directly)

  it('records a movement only when the count changes', async () => {
    const { env, close } = await fresh();
    const beans = await productId(env, { name: 'Beans', sku: 'BEANS' });

    // the first count is a movement — from nothing to 5
    expect(await setStock(env, 's1', beans, 5, COUNT)).toMatchObject({ product_id: beans, quantity: 5 });
    // the same count again is not one: a re-import or the hourly sync sets it as it was — and the level is still answered
    expect(await setStock(env, 's1', beans, 5, COUNT)).toMatchObject({ product_id: beans, quantity: 5 });
    expect(await setStock(env, 's1', beans, 9, COUNT)).toMatchObject({ product_id: beans, quantity: 9 });
    expect(await setStock(env, 's1', beans, 4, COUNT)).toMatchObject({ product_id: beans, quantity: 4 });

    expect(await movements(env)).toEqual([
      { product_id: beans, delta: 5, resulting_quantity: 5, reason: 'count', source: 'manual' },
      { product_id: beans, delta: 4, resulting_quantity: 9, reason: 'count', source: 'manual' },
      { product_id: beans, delta: -5, resulting_quantity: 4, reason: 'count', source: 'manual' },
    ]);
    expect(await level(env, beans)).toMatchObject({ product_id: beans, quantity: 4, reorder_point: null });
    close();
  });

  it('a first count of 0 makes the level and no movement', async () => {
    const { env, close } = await fresh();
    const rice = await productId(env, { name: 'Rice', sku: 'RICE' });
    expect(await level(env, rice)).toBeNull();
    expect(await setStock(env, 's1', rice, 0, COUNT)).toMatchObject({ product_id: rice, quantity: 0 });
    expect(await setStock(env, 's1', rice, 0, COUNT)).toMatchObject({ product_id: rice, quantity: 0 });
    expect(await movements(env)).toEqual([]);
    close();
  });

  it('still answers null for a product the store does not have', async () => {
    const { env, close } = await fresh();
    expect(await setStock(env, 's1', 'nope', 5, COUNT)).toBeNull();
    expect(await movements(env)).toEqual([]);
    close();
  });
});

describe('importCsvRows — the bulk import path', () => {
  /** What the store already has before the import: a SKU to update, a barcode to match, a SKU-less product to match by name — with and without a count. */
  const SEED = [
    { name: 'Oat Milk 1L', brand: 'Oatly', sku: 'OAT-1', barcode: '111', price: 2.5 },
    { name: 'White Bread', brand: '', sku: '', barcode: '222', price: 1 },
    { name: 'Bananas', brand: '', sku: '', barcode: '', price: null },
    { name: 'Rye Bread', brand: 'Bakery', sku: 'RYE-1', barcode: '', price: 3, quantity: 7 },
  ];

  /** One of every kind of row: new and existing SKUs, barcode-only, name-only, with and without a count, values that are not numbers, rows that cannot be saved, and a SKU that comes round again inside the same file. */
  const CATALOG = [
    'sku,name,brand,barcode,price,quantity,notes',
    'A-1,Apples,Fresh,,1.2,10,',
    'OAT-1,,Oatly Organic,,3.0,',
    'OAT-1,Oat Milk 1L,Oatly,111,2.5,4',
    ',White Bread,,,1.5,',
    ',,,"222",,2',
    'RYE-1,Rye Loaf,Rye Bakery,,3.5,',
    ',,Cacao,333,2,',
    'B-2,,Beta,,0.5,',
    'A-1,Green Apples,,,,',
    ',Kiwis,Kiwi Co,,abc,3',
    ',Bananas,,,,x',
    ',,,,only a note',
    'C-3,Carrots,Fresh,,abc,5',
    ',Durians,,444,,',
    ',Figs,Fig Co,222,,',
    ',Rye Loaf,,,,',
    'D-4,Dates,D Co,,1,0',
    'E-5,Edam,E Co,,2,-3',
  ].join('\n');

  /** Every row of every table the import touches, without what differs between two runs (ids, timestamps) — ordered, so two databases compare. */
  const snapshot = async (env: Env) => ({
    products: await rows(
      env,
      `SELECT name, brand, sku, barcode, price, category_id, description, image_url, external_id, image_bytes, image_paid_by,
              created_at <> '' AS has_created_at, updated_at <> '' AS has_updated_at
       FROM products ORDER BY name, sku, barcode`,
    ),
    levels: await rows(
      env,
      `SELECT p.name, p.sku, p.barcode, sl.quantity, sl.reorder_point, sl.updated_at <> '' AS has_updated_at
       FROM stock_levels sl JOIN products p ON p.id = sl.product_id ORDER BY p.name, p.sku, p.barcode`,
    ),
    movements: await rows(
      env,
      `SELECT p.name, p.sku, p.barcode, m.delta, m.resulting_quantity, m.reason, m.source, m.created_at <> '' AS has_created_at
       FROM stock_movements m JOIN products p ON p.id = m.product_id ORDER BY m.rowid`,
    ),
    search: await rows(env, 'SELECT name, brand, sku, barcode, category_name FROM products_fts ORDER BY name, sku, barcode'),
  });

  it('leaves the database exactly as a row-at-a-time import would', async () => {
    const one = await fresh();
    const many = await fresh();
    for (const row of SEED) {
      await upsertProduct(one.env, 's1', row, { source: 'seed' });
      await upsertProduct(many.env, 's1', row, { source: 'seed' });
    }
    // what the import has to work with: four products, one with a count
    expect((await movements(one.env)).length).toBe(1);

    const expected: boolean[] = [];
    for (const row of rowsFromCsv(CATALOG)) expected.push(Boolean(await upsertProduct(one.env, 's1', row, { source: 'sync:csv' })));
    const written = await importCsvRows(many.env, 's1', rowsFromCsv(CATALOG), { source: 'sync:csv' });

    // per row, whether it saved — upsertProduct's own answer
    expect(written).toEqual(expected);
    expect(written).toEqual([
      true, true, true, true, true, true, // the first six rows save
      false, false,                        // a barcode / a SKU nobody has, with no name
      true, true, true,                    // the SKU again; a price that is no number; a count that is no number
      false,                               // nothing to save against
      true, true, true, true, true, true,
    ]);
    // and everything the two paths wrote is the same
    expect(await snapshot(many.env)).toEqual(await snapshot(one.env));

    // the import did what an owner expects of it, whichever path wrote it
    const after = await snapshot(many.env);
    expect(after.products.find((p) => p.sku === 'A-1')).toMatchObject({ name: 'Green Apples', brand: 'Fresh', price: 1.2 });
    expect(after.products.find((p) => p.sku === 'OAT-1')).toMatchObject({ name: 'Oat Milk 1L', brand: 'Oatly', price: 2.5 });
    expect(after.levels.find((l) => l.sku === 'A-1')?.quantity).toBe(10);
    expect(after.levels.find((l) => l.sku === 'RYE-1')?.quantity).toBe(7); // no count in the file: the count stays
    expect(after.movements.filter((m) => m.source === 'sync:csv').map((m) => [m.sku || m.name, m.delta, m.resulting_quantity])).toEqual([
      ['A-1', 10, 10],
      ['OAT-1', 4, 4],
      ['Figs', 2, 2], // the loaf, by its barcode — renamed by a later row of the same file
      ['Kiwis', 3, 3],
      ['C-3', 5, 5],
      ['E-5', -3, -3],
    ]);
    one.close();
    many.close();
  });

  it('writes nothing for a file with nothing to save', async () => {
    const { env, close } = await fresh();
    // three rows that cannot be saved: two SKUs with no name, and a row with only an unmapped cell
    const written = await importCsvRows(env, 's1', rowsFromCsv('sku,name\nX-1,,\nY-2,,\n,,also nothing'), { source: 'sync:csv' });
    expect(written).toEqual([false, false, false]);
    expect(await rows(env, 'SELECT * FROM products')).toEqual([]);
    expect(await movements(env)).toEqual([]);
    close();
  });
});

describe('the CSV import route', () => {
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

  const importCsv = (who: Caller, storeId: string, csv: string) => who.post(`/api/stores/${storeId}/integrations/csv`, { csv });
  /** A file of `n` products — every row a new SKU, with a price and a count. */
  const file = (n: number) => ['sku,name,price,quantity', ...Array.from({ length: n }, (_, i) => `N-${i},Item ${i},${(i % 90) + 0.5},${i % 40}`)].join('\n');

  it('reports every row that needs the owner, numbered as a spreadsheet numbers them', async () => {
    const { store } = await makeStore(owner);
    // the header is row 1, so the first row of data is row 2
    const csv = [
      'sku,name,barcode,price,quantity',
      'A-1,Apples,,1.2,10',
      'B-2,Beans,,0.8,',
      ',,,,only a note', // row 4
      'C-3,,,1,', // row 5
      ',,99001,,4', // row 6
    ].join('\n');
    expect(await importCsv(owner, store.id, csv)).toEqual({
      imported: 2,
      total: 5,
      errors: [
        { row: 4, name: '', sku: '', error: 'No name, SKU or barcode — there is nothing to save this row against.', imported: false },
        { row: 5, name: '', sku: 'C-3', error: 'No product has this SKU yet and the row has no name — a new product needs a name.', imported: false },
        { row: 6, name: '', sku: '', error: 'No product has this barcode yet and the row has no name — a new product needs a name.', imported: false },
      ],
      errors_more: 0,
    });
    // the rest went in, and the rows that need a name left nothing behind
    expect((await rows(api.env, 'SELECT name FROM products WHERE store_id = ? ORDER BY name', store.id)).map((r) => r.name)).toEqual(['Apples', 'Beans']);
  });

  it('a value that is not a number is reported on a row that did save — an empty cell is not', async () => {
    const { store } = await makeStore(owner);
    const csv = ['sku,name,price,quantity', 'D-4,Dates,abc,', 'E-5,Edam,2,five', 'F-6,Figs,,', 'G-7,Gooseberries,,'].join('\n');
    const res = await importCsv(owner, store.id, csv);
    expect(res).toEqual({
      imported: 4,
      total: 4,
      errors: [
        { row: 2, name: 'Dates', sku: 'D-4', error: 'Price is not a number — the product was saved with no price. Fix it and import the row again.', imported: true },
        { row: 3, name: 'Edam', sku: 'E-5', error: 'Quantity is not a number — the product was saved, but its stock count was not set. Fix it and import the row again.', imported: true },
      ],
      errors_more: 0,
    });
    // saved as told: the price left blank, the count not set
    expect(await rows(api.env, 'SELECT sku, price FROM products WHERE store_id = ? ORDER BY sku', store.id)).toEqual([
      { sku: 'D-4', price: null },
      { sku: 'E-5', price: 2 },
      { sku: 'F-6', price: null },
      { sku: 'G-7', price: null },
    ]);
    expect(await rows(api.env, 'SELECT COUNT(*) AS n FROM stock_levels')).toEqual([{ n: 0 }]);
  });

  it('cuts the report at 500 rows and says how many more there are', async () => {
    const { store } = await makeStore(owner);
    const csv = ['sku,name', ...Array.from({ length: 600 }, (_, i) => `X-${i},,`)].join('\n');
    const res = await importCsv(owner, store.id, csv);
    expect(res.imported).toBe(0);
    expect(res.total).toBe(600);
    expect(res.errors).toHaveLength(MAX_CSV_ERRORS);
    // listed in file order: rows 2 to 501
    expect(res.errors[0]).toMatchObject({ row: 2, sku: 'X-0', imported: false });
    expect(res.errors.at(-1)).toMatchObject({ row: 501, sku: 'X-499', imported: false });
    expect(res.errors_more).toBe(100);
  });

  it('still refuses more rows than one request may carry', async () => {
    const { store } = await makeStore(owner);
    // the cap is 5,000 lines of CSV, the header among them: 4,999 rows of data
    const res = await owner.fetch(`/api/stores/${store.id}/integrations/csv`, { method: 'POST', headers: JSONH, body: JSON.stringify({ csv: file(5000) }) });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'CSV import is capped at 5000 rows' });
  });

  it("the largest request there is — 4,999 rows, each with a count — is about forty D1 round trips, where row-at-a-time was thousands", async () => {
    const { store } = await makeStore(owner);

    // what the route used to do — upsertProduct once per row — on a tenth of the file. Six round trips a row
    // that carries a count (three without one): is there a product with this SKU, the write, read it back, is
    // there a count, does the product exist, and the batch that sets the count.
    const slow = await startApi();
    try {
      const slowOwner = await slow.signIn('owner');
      const { store: slowStore } = await makeStore(slowOwner);
      const from = slow.sql.length;
      for (const row of rowsFromCsv(file(500))) await upsertProduct(slow.env, slowStore.id, row, { source: 'sync:csv' });
      expect(slow.sql.length - from).toBe(500 * 6); // → 30,000 for the whole file
    } finally {
      slow.close();
    }

    const before = api.sql.length;
    expect(await importCsv(owner, store.id, file(4999))).toEqual({ imported: 4999, total: 4999, errors: [], errors_more: 0 });
    const made = api.sql.slice(before);
    // one read of the SKUs the file names, then the writes: four statements a row, about 560 to a batch
    const reads = made.filter((s) => !s.startsWith('batch of'));
    expect(reads.filter((s) => s.startsWith('SELECT id, sku, barcode, name, price'))).toHaveLength(1);
    // …plus the four lookups every signed-in request makes: the session, the store, the caller's role (twice); and the
    // one that asks, behind the response, whether the store has a webhook to tell of what changed
    expect(reads).toHaveLength(6);
    expect(made.filter((s) => s.startsWith('batch of'))).toHaveLength(36);
    expect(made.length).toBe(42);
    // …the whole invocation stays inside the Free plan's 50 queries an invocation

    expect(await rows(api.env, 'SELECT COUNT(*) AS n FROM products WHERE store_id = ?', store.id)).toEqual([{ n: 4999 }]);
    expect(await rows(api.env, 'SELECT COUNT(*) AS n FROM stock_levels sl JOIN products p ON p.id = sl.product_id WHERE p.store_id = ?', store.id)).toEqual([{ n: 4999 }]);
    // a count of 0 on a product that had none is a level and not a movement
    expect(await rows(api.env, 'SELECT COUNT(*) AS n FROM stock_movements')).toEqual([{ n: 4999 - 125 }]);
  }, 30_000); // the largest request there is, twice over: a loaded machine takes its time

  it('a file keyed only by barcodes and counts fits the same budget', async () => {
    const { store } = await makeStore(owner);
    const csv = ['barcode,name,price,quantity', ...Array.from({ length: 4999 }, (_, i) => `${4000000000000 + i},Item ${i},${(i % 90) + 0.5},${i % 40}`)].join('\n');
    const before = api.sql.length;
    expect(await importCsv(owner, store.id, csv)).toMatchObject({ imported: 4999, total: 4999 });
    // one read of the barcodes and names — a single pass over the store's products, not one a row…
    const reads = api.sql.slice(before).filter((s) => !s.startsWith('batch of'));
    expect(reads.filter((s) => s.includes("sku = '' AND name IN (SELECT value FROM json_each(?))"))).toHaveLength(1);
    expect(reads).toHaveLength(6); // …plus the session, store and role lookups, and the store's webhook asked for behind the response
    // …and the whole invocation stays inside the Free plan's 50 queries
    expect(api.sql.length - before).toBeLessThan(50);
    expect(await rows(api.env, 'SELECT COUNT(*) AS n FROM products WHERE store_id = ?', store.id)).toEqual([{ n: 4999 }]);
  }, 30_000);

  it('names too many and too long for one bound string are looked up a group at a time', async () => {
    const { store } = await makeStore(owner);
    // 4,999 products named but not coded, every name 190 characters of the widest kind (three bytes a
    // character): near 3 MB of names, past the 2 MB D1 takes to one bound string
    const csv = [
      'name,price,quantity',
      ...Array.from({ length: 4999 }, (_, i) => `${'煮'.repeat(190)}${String(i).padStart(4, '0')},${(i % 9) + 0.5},${i % 7}`),
    ].join('\n');
    const before = api.sql.length;
    expect(await importCsv(owner, store.id, csv)).toEqual({ imported: 4999, total: 4999, errors: [], errors_more: 0 });
    const lookups = api.sql.slice(before).filter((s) => s.includes("sku = '' AND name IN (SELECT value FROM json_each(?))"));
    expect(lookups.length).toBeGreaterThanOrEqual(2); // not one enormous bound string…
    expect(lookups.length).toBeLessThanOrEqual(4); // …and not one a row
    expect(api.sql.length - before).toBeLessThan(50); // still inside the Free plan's 50 queries
    expect(await rows(api.env, 'SELECT COUNT(*) AS n FROM products WHERE store_id = ?', store.id)).toEqual([{ n: 4999 }]);
  }, 30_000);
});
