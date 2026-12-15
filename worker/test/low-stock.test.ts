/**
 * Low-stock alerts: each product's line (the least it may have on hand before
 * the owner wants to know), how it is set — one at a time, by the API, from a
 * file — and the list of what is at or under it (src/stock.ts, routes/stock.ts).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { startApi, makeStore, noNetwork, rows, type Api, type Caller } from './helpers/api';
import { setMinimum, lowStockForStore, lowStockCount } from '../src/stock';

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

/** A store with products by name, each with a count. */
async function stockOf(counts: Record<string, number>) {
  const { store } = await makeStore(owner, 'Corner Shop');
  const ids: Record<string, string> = {};
  for (const [name, quantity] of Object.entries(counts)) {
    const { product } = await owner.post(`/api/stores/${store.id}/products`, { name, sku: name.toUpperCase() });
    ids[name] = product.id;
    await owner.post(`/api/stores/${store.id}/stock/set`, { product_id: product.id, quantity });
  }
  return { store, ids };
}

describe('a low-stock line', () => {
  it('is set per product, changed, and taken away — and nothing is low while there is none', async () => {
    const { store, ids } = await stockOf({ Milk: 2, Bread: 10, Salt: 0 });
    // no line yet: nothing is low, though Salt is out and Milk is nearly
    expect(await owner.json(`/api/stores/${store.id}/stock/low`)).toEqual({ low: [], total: 0 });
    expect((await owner.json('/api/stores/mine')).stores[0].low_stock).toBe(0);

    const set = await owner.post(`/api/stores/${store.id}/stock/minimum`, { product_id: ids.Milk, minimum: 6 });
    expect(set.level).toMatchObject({ product_id: ids.Milk, quantity: 2, reorder_point: 6 });
    // a product with no count yet takes a line (and a count of 0 with it)
    await owner.post(`/api/stores/${store.id}/stock/minimum`, { product_id: ids.Salt, minimum: 0 });
    expect((await rows(api.env, 'SELECT quantity, reorder_point FROM stock_levels WHERE product_id = ?', ids.Salt))[0]).toEqual({ quantity: 0, reorder_point: 0 });

    const low = await owner.json(`/api/stores/${store.id}/stock/low`);
    // the emptier one first: Salt has none of nothing allowed, Milk 2 of 6 — and how many more would see each right
    expect(low).toMatchObject({ total: 2 });
    expect(low.low.map((l: Record<string, unknown>) => [l.name, l.quantity, l.minimum, l.shortfall])).toEqual([['Salt', 0, 0, 0], ['Milk', 2, 6, 4]]);
    expect((await owner.json('/api/stores/mine')).stores[0].low_stock).toBe(2);
    // the stock list carries the line with the product, for the page to show
    expect((await owner.json(`/api/stores/${store.id}/stock`)).stock.find((s: { name: string }) => s.name === 'Milk')).toMatchObject({ reorder_point: 6, quantity: 2 });

    // a sale takes Milk lower still; a delivery past its line takes it off the list
    await owner.post(`/api/stores/${store.id}/stock/adjust`, { product_id: ids.Milk, delta: -1 });
    expect((await owner.json(`/api/stores/${store.id}/stock/low`)).low.find((l: { name: string }) => l.name === 'Milk').shortfall).toBe(5);
    await owner.post(`/api/stores/${store.id}/stock/adjust`, { product_id: ids.Milk, delta: 10 });
    expect((await owner.json(`/api/stores/${store.id}/stock/low`)).low.map((l: { name: string }) => l.name)).toEqual(['Salt']);
    // …and the line can be taken away
    await owner.post(`/api/stores/${store.id}/stock/minimum`, { product_id: ids.Salt, minimum: null });
    expect(await owner.json(`/api/stores/${store.id}/stock/low`)).toEqual({ low: [], total: 0 });
    expect((await rows(api.env, 'SELECT reorder_point FROM stock_levels WHERE product_id = ?', ids.Salt))[0].reorder_point).toBeNull();
  });

  it('refuses what is not a line, and a product the store does not have', async () => {
    const { store } = await stockOf({ Milk: 2 });
    const path = `/api/stores/${store.id}/stock/minimum`;
    for (const minimum of [-1, 'six']) {
      const res = await owner.fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ product_id: 'x', minimum }) });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('minimum must be a non-negative number, or null for no low-stock line');
    }
    expect((await owner.post(path, { product_id: 'nope', minimum: 3 })).error).toBe('Product not found');
    await expect(setMinimum(api.env, 'nope', -2)).rejects.toThrow(/non-negative/);
  });

  it('comes in with a CSV file — under any of its names — and goes out with the catalogue', async () => {
    const { store, ids } = await stockOf({ Milk: 2 });
    const imported = await owner.post(`/api/stores/${store.id}/integrations/csv`, {
      csv: 'name,sku,quantity,minimum\r\nMilk,MILK,2,6\r\nBread,BREAD,0,5\r\nCheese,CHEESE,9,three\r\n',
    });
    // Milk's line is set on the product it matched; Bread is new, with a count and a line; Cheese's line was not a number
    expect(imported).toMatchObject({ imported: 3, total: 3 });
    expect(imported.errors.map((e: { row: number; error: string }) => [e.row, e.error])).toEqual([
      [4, 'Minimum is not a number — the product was saved, but its low-stock line was not set. Fix it and import the row again.'],
    ]);
    expect((await owner.json(`/api/stores/${store.id}/stock/low`)).low.map((l: { name: string }) => l.name).sort()).toEqual(['Bread', 'Milk']);
    // "reorder point" is the line's other name
    await owner.post(`/api/stores/${store.id}/integrations/csv`, { csv: `sku,reorder point\nMILK,1\n` });
    expect((await rows(api.env, 'SELECT reorder_point FROM stock_levels WHERE product_id = ?', ids.Milk))[0].reorder_point).toBe(1);
    // …and the catalogue carries it back out, so a file round-trips
    const csv = await (await owner.fetch(`/api/stores/${store.id}/catalog.csv`)).text();
    expect(csv.split('\r\n')[0]).toBe('name,brand,sku,barcode,price,category,quantity,minimum,supplier,cost');
    expect(csv).toContain('Bread,,BREAD,,,,0,5,,');
  });

  it('is the API’s to set too — by product, sku or barcode', async () => {
    const { store } = await stockOf({ Milk: 2, Bread: 10 });
    const { api_key } = await owner.post(`/api/stores/${store.id}/keys`, { name: 'Till' });
    const call = (body: unknown) =>
      api.anon.fetch('/api/v1/stock/minimum', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': api_key }, body: JSON.stringify(body) });
    expect(await (await call({ sku: 'MILK', minimum: 6 })).json()).toMatchObject({ level: { reorder_point: 6 } });
    expect(await (await call({ product_id: 'nope', minimum: 6 })).json()).toMatchObject({ error: 'Unknown product: no product of this store has that product_id, sku or barcode' });
    expect((await call({ sku: 'BREAD', minimum: -1 })).status).toBe(400);
    expect((await call({ sku: 'BREAD' })).status).toBe(400); // a line must be said: a number, or null for none
    await expect(lowStockForStore(api.env, store.id)).resolves.toHaveLength(1);
    expect(await lowStockCount(api.env, store.id)).toBe(1);
  });

  it('counts a store’s low products for its badge, and only its own', async () => {
    const one = await stockOf({ Milk: 2 });
    await owner.post(`/api/stores/${one.store.id}/stock/minimum`, { product_id: one.ids.Milk, minimum: 6 });
    const two = await stockOf({ Bread: 0 });
    expect(await lowStockCount(api.env, two.store.id)).toBe(0);
    expect(await lowStockCount(api.env, one.store.id)).toBe(1);
  });
});
