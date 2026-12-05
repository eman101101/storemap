/**
 * The v1 API's two lists at catalogue size (routes/data.ts): `/products` and
 * `/stock` used to answer with the whole store in one body. They now answer a
 * page and a cursor — and a store that fits in one page answers as it always
 * did, with `next: null` added.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Env } from '../src/config';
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

const pad = (i: number) => String(i).padStart(4, '0');

/** `n` products straight into the store — "Item 0001"… — and with `twins`, a twin of every tenth whose name differs only by case (a tie the order breaks by id). Returns how many rows were made. */
async function seedProducts(env: Env, storeId: string, n: number, twins = true) {
  const one = (id: string, name: string, sku: string, barcode: string, price: number | null) =>
    env.DB.prepare('INSERT INTO products (id, store_id, name, brand, sku, barcode, price) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, storeId, name, `Brand ${sku}`, sku, barcode, price);
  const statements: D1PreparedStatement[] = [];
  for (let i = 1; i <= n; i++) {
    statements.push(one(`p-${pad(i)}`, `Item ${pad(i)}`, `S-${pad(i)}`, `8${pad(i)}`, i % 7 === 0 ? null : (i % 90) + 0.5));
    if (twins && i % 10 === 0) statements.push(one(`q-${pad(i)}`, `item ${pad(i)}`, '', '', (i % 3) + 0.25));
  }
  for (let at = 0; at < statements.length; at += 400) await env.DB.batch(statements.slice(at, at + 400));
  return statements.length;
}

/** A store with an API key, as the v1 API is opened in practice: `get('products', { limit })` calls it. */
async function keyedStore(name = 'Paged Mart') {
  const { store } = await makeStore(owner, name);
  const { api_key: key } = await owner.post(`/api/stores/${store.id}/keys`, {});
  const get = (path: string, query: Record<string, string | number> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) qs.set(k, String(v));
    return api.anon.fetch(`/api/v1/${path}${qs.size ? `?${qs}` : ''}`, { headers: { authorization: `Bearer ${key}` } });
  };
  return { store, get };
}

type Page<T> = { rows: T[]; next: string | null };

/** Every page of a list, its cursor followed to the end. */
async function everyPage<T>(get: (query: Record<string, string | number>) => Promise<Response>, list: string): Promise<Page<T>[]> {
  const pages: Page<T>[] = [];
  let cursor: string | undefined;
  do {
    const body = (await (await get(cursor ? { cursor } : {})).json()) as { next: string | null } & Record<string, unknown>;
    pages.push({ rows: body[list] as T[], next: body.next });
    cursor = body.next ?? undefined;
  } while (cursor);
  return pages;
}

/** The order the lists are in: the catalogue's own (name, ignoring case), then id. */
const idsInOrder = (env: Env, storeId: string) =>
  rows(env, 'SELECT id FROM products WHERE store_id = ? ORDER BY name COLLATE NOCASE, id', storeId).then((r) => r.map((x) => x.id));

describe('GET /api/v1/products', () => {
  it('answers a page of up to 2,000 and a cursor; followed to the end, every product comes once', async () => {
    const { store, get } = await keyedStore();
    const seeded = await seedProducts(api.env, store.id, 2_050); // 2,050 + the 205 twins
    const pages = await everyPage<{ id: string }>((q) => get('products', q), 'products');
    expect(pages.map((p) => p.rows.length)).toEqual([2000, seeded - 2000]);
    expect(pages[0].next).toEqual(expect.any(String));
    expect(pages.at(-1)!.next).toBeNull();
    // the catalogue's order, with nothing repeated or skipped across a page break — ties included
    expect(pages.flatMap((p) => p.rows.map((r) => r.id))).toEqual(await idsInOrder(api.env, store.id));
  }, 30_000); // a few thousand rows are put in first: a loaded machine takes its time over that

  it('a product looks as it always did', async () => {
    const { store, get } = await keyedStore();
    await seedProducts(api.env, store.id, 7, false);
    const { products, next } = (await (await get('products')).json()) as { products: Record<string, unknown>[]; next: unknown };
    expect(products.map((p) => Object.keys(p).sort())).toEqual(Array.from({ length: 7 }, () => ['barcode', 'brand', 'category_name', 'id', 'name', 'price', 'sku']));
    expect(products[0]).toEqual({ id: 'p-0001', name: 'Item 0001', brand: 'Brand S-0001', sku: 'S-0001', barcode: '80001', price: 1.5, category_name: null });
    expect(products[6]).toMatchObject({ id: 'p-0007', price: null }); // no price is null, as before
    expect(next).toBeNull();
  });

  it('`limit` sets the page size — from 1 to the 2,000 maximum; more is the maximum, anything else is refused', async () => {
    const { store, get } = await keyedStore();
    await seedProducts(api.env, store.id, 2_300); // 2,530 rows
    const size = async (limit: number) => ((await (await get('products', { limit })).json()) as { products: unknown[] }).products.length;
    expect(await size(100)).toBe(100);
    expect(await size(1)).toBe(1);
    expect(await size(5000)).toBe(2000);
    expect(await size(2000)).toBe(2000);
    for (const limit of ['0', '-1', 'abc', '2.5', '']) {
      const res = await get('products', { limit });
      expect(res.status, `limit=${JSON.stringify(limit)}`).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('limit must be a whole number from 1 to 2000');
    }
    // the default page is the maximum…
    expect((await everyPage((q) => get('products', q), 'products')).map((p) => p.rows.length)).toEqual([2000, 530]);
    // …and a limit holds across the cursor
    expect((await everyPage((q) => get('products', { limit: 1000, ...q }), 'products')).map((p) => p.rows.length)).toEqual([1000, 1000, 530]);
  }, 30_000);

  it('a cursor that is not one this API issued is refused, not guessed at', async () => {
    const { get } = await keyedStore();
    for (const cursor of ['abc', 'e30', 'aW52YWxpZA', '%%%', 'eyJub3QiOjd9']) {
      const res = await get('products', { cursor });
      expect(res.status, cursor).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('cursor is not valid');
    }
  });

  it('a store that fits in one page answers as it always did, with next: null added', async () => {
    const { store, get } = await keyedStore();
    await seedProducts(api.env, store.id, 12, false);
    const body = (await (await get('products')).json()) as { products: unknown[]; next: unknown };
    // the answer before pages existed: one query, the whole store
    const before = await rows(
      api.env,
      `SELECT p.id, p.name, p.brand, p.sku, p.barcode, p.price, c.name AS category_name
       FROM products p LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.store_id = ? ORDER BY p.name COLLATE NOCASE`,
      store.id,
    );
    expect(Object.keys(body).sort()).toEqual(['next', 'products']);
    expect(body.products).toEqual(before);
    expect(body.next).toBeNull();
  });

  it('leaves the rest of the v1 API as it was', async () => {
    const { get } = await keyedStore();
    expect(Object.keys((await (await get('store')).json()) as object)).toEqual(['store']);
    expect(Object.keys((await (await get('map')).json()) as object)).toEqual(['floors', 'elements']);
    expect((await api.anon.fetch('/api/v1/products')).status).toBe(401);
  });
});

describe('GET /api/v1/stock', () => {
  /** A count of 12 on every product whose number ends in 1, and none anywhere else. */
  const countSome = (env: Env, storeId: string) =>
    env.DB.prepare("INSERT INTO stock_levels (product_id, quantity, reorder_point) SELECT id, 12, 3 FROM products WHERE store_id = ? AND id LIKE 'p-%__1'").bind(storeId).run();

  it('pages the same way, in either shape', async () => {
    const { store, get } = await keyedStore();
    const seeded = await seedProducts(api.env, store.id, 2_050);
    await countSome(api.env, store.id);

    const brief = await everyPage<Record<string, unknown>>((q) => get('stock', q), 'items');
    expect(brief.map((p) => p.rows.length)).toEqual([2000, seeded - 2000]);
    expect(brief.flatMap((p) => p.rows.map((r) => r.product_id))).toEqual(await idsInOrder(api.env, store.id));
    expect(brief[0].rows[0]).toEqual({ product_id: 'p-0001', sku: 'S-0001', barcode: '80001', quantity: 12 });
    expect(brief[0].rows[1]).toEqual({ product_id: 'p-0002', sku: 'S-0002', barcode: '80002', quantity: 0 }); // no count yet: 0, as before

    const full = await everyPage<Record<string, unknown>>((q) => get('stock', { include_products: '1', ...q }), 'items');
    expect(full.flatMap((p) => p.rows.map((r) => r.product_id))).toEqual(await idsInOrder(api.env, store.id));
    expect(full[0].rows[0]).toEqual({
      product_id: 'p-0001', name: 'Item 0001', sku: 'S-0001', barcode: '80001', category_name: null, quantity: 12, reorder_point: 3,
      updated_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
    });
    expect(full[0].rows[1]).toMatchObject({ product_id: 'p-0002', quantity: null, reorder_point: null, updated_at: null });
  }, 30_000);

  it('a store that fits in one page answers as it always did, with next: null added', async () => {
    const { store, get } = await keyedStore();
    await seedProducts(api.env, store.id, 12, false);
    await countSome(api.env, store.id);
    const body = (await (await get('stock', { include_products: '1' })).json()) as { items: unknown[]; next: unknown };
    // the answer before pages existed: stockForStore's one query, the whole store
    const before = await rows(
      api.env,
      `SELECT p.id AS product_id, p.name, p.sku, p.barcode, c.name AS category_name,
              sl.quantity, sl.reorder_point, sl.updated_at
       FROM products p
       LEFT JOIN stock_levels sl ON sl.product_id = p.id
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.store_id = ? ORDER BY p.name COLLATE NOCASE`,
      store.id,
    );
    expect(Object.keys(body).sort()).toEqual(['items', 'next']);
    expect(body.items).toEqual(before);
    expect(body.next).toBeNull();
  });
});
