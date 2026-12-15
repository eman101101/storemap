/**
 * Stock control: who the shop buys from, the orders raised to them and what
 * came in, the count that sets the book straight (src/orders.ts,
 * routes/orders.ts) — and the item's own supplier and cost, in the catalogue
 * and in a file.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { startApi, makeStore, noNetwork, rows, type Api, type Caller } from './helpers/api';
import { readCountLines, readOrderLines, readSupplier, countStock } from '../src/orders';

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

/** A store with items, each with a count, a cost and a low-stock line. */
async function shop() {
  const { store } = await makeStore(owner, 'Corner Shop');
  const ids: Record<string, string> = {};
  for (const [name, sku, barcode, quantity, cost, pack, minimum] of [
    ['Whole Milk 1L', 'MILK', '5012345678900', 2, 0.9, 12, 6],
    ['Bread', 'BREAD', '', 10, 0.6, null, 4],
    ['Salt', 'SALT', '', 0, 0.3, 24, 2],
    ['Honey', 'HONEY', '5010123456789', 9, 2.5, 6, 3],
  ] as const) {
    const { product } = await owner.post(`/api/stores/${store.id}/products`, { name, sku, barcode, price: 1.5, cost_price: cost, pack_size: pack });
    ids[name] = product.id;
    await owner.post(`/api/stores/${store.id}/stock/set`, { product_id: product.id, quantity });
    await owner.post(`/api/stores/${store.id}/stock/minimum`, { product_id: product.id, minimum });
  }
  return { store, ids };
}

const suppliersPath = (store: { id: string }) => `/api/stores/${store.id}/suppliers`;
const ordersPath = (store: { id: string }) => `/api/stores/${store.id}/orders`;
const post = (who: Caller, path: string, body: unknown) => who.fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const levels = (env: Api['env'], ids: Record<string, string>) =>
  rows(env, `SELECT p.sku, COALESCE(sl.quantity, 0) AS quantity FROM products p LEFT JOIN stock_levels sl ON sl.product_id = p.id WHERE p.id IN (SELECT value FROM json_each(?)) ORDER BY p.sku`, JSON.stringify(Object.values(ids)));

describe('the words of it', () => {
  it('a supplier needs a name; a field not sent keeps what there was', () => {
    expect(readSupplier({ name: '  Acme Foods ' })).toEqual({ supplier: { name: 'Acme Foods', contact: '', notes: '' } });
    expect(readSupplier({ contact: 'rep@acme.example' }, { name: 'Kept', notes: 'Fridays' })).toEqual({ supplier: { name: 'Kept', contact: 'rep@acme.example', notes: 'Fridays' } });
    expect(readSupplier({ name: '   ' })).toEqual({ problem: 'The supplier needs a name' });
  });

  it('order lines are whole units of a product, none twice; count lines are counts of 0 or more', () => {
    expect(readOrderLines({ lines: [] })).toEqual({ problem: 'An order needs at least one line' });
    expect(readOrderLines({ lines: [{ product_id: 'a', quantity: 0 }] })).toEqual({ problem: 'Each line needs a product and a number of units' });
    expect(readOrderLines({ lines: [{ product_id: 'a', quantity: 2 }, { product_id: 'a', quantity: 3 }] })).toEqual({ problem: 'An item is in the order twice' });
    expect(readOrderLines({ lines: [{ product_id: 'a', quantity: 2 }] })).toEqual({ lines: [{ product_id: 'a', quantity: 2 }] });
    expect(readCountLines({ lines: [{ product_id: 'a', quantity: -1 }] })).toEqual({ problem: 'Each line needs a product and a count of 0 or more' });
    expect(readCountLines({ lines: [{ product_id: 'a', quantity: 0 }, { product_id: 'a', quantity: 4 }] })).toEqual({ lines: [{ product_id: 'a', quantity: 0 }, { product_id: 'a', quantity: 4 }] }); // the last one wins, as a recount does
  });
});

describe('suppliers', () => {
  it('are added, changed and taken away — and taking one away leaves its items, with no supplier', async () => {
    const { store, ids } = await shop();
    const made = await owner.post(suppliersPath(store), { name: 'Acme Foods', contact: 'rep@acme.example', notes: 'Delivers Tuesdays' });
    expect(made.supplier).toMatchObject({ name: 'Acme Foods', contact: 'rep@acme.example', notes: 'Delivers Tuesdays', items: 0 });
    const acme = made.supplier.id as string;
    expect((await owner.post(suppliersPath(store), { name: '   ' })).error).toBe('The supplier needs a name');

    const { product } = await owner.post(`/api/stores/${store.id}/products`, { name: 'Butter', sku: 'BUTTER', supplier_id: acme });
    expect(product).toMatchObject({ supplier_id: acme, cost_price: null, pack_size: null, supplier_code: '' });
    const patched = await owner.fetch(`/api/products/${product.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cost_price: 1.2, pack_size: 0, supplier_code: 'ACM-4411' }) });
    expect(((await patched.json()) as { product: Record<string, unknown> }).product).toMatchObject({ cost_price: 1.2, pack_size: 0, supplier_code: 'ACM-4411', supplier_id: acme });
    expect((await owner.fetch(`/api/products/${product.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cost_price: -1 }) })).status).toBe(400);

    expect((await owner.json(suppliersPath(store))).suppliers).toEqual([expect.objectContaining({ id: acme, items: 1 })]);
    const changed = await owner.fetch(`${suppliersPath(store)}/${acme}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contact: 'new@acme.example' }) });
    expect(((await changed.json()) as { supplier: Record<string, unknown> }).supplier).toMatchObject({ name: 'Acme Foods', contact: 'new@acme.example' });

    expect((await owner.fetch(`${suppliersPath(store)}/${acme}`, { method: 'DELETE' })).status).toBe(200);
    expect((await owner.json(suppliersPath(store))).suppliers).toEqual([]);
    expect((await rows(api.env, 'SELECT supplier_id FROM products WHERE id = ?', product.id))[0].supplier_id).toBe('');
    expect((await owner.fetch(`${suppliersPath(store)}/${acme}`, { method: 'DELETE' })).status).toBe(404);
    void ids;
  });

  it('an item may name only a supplier of its own store', async () => {
    const { store } = await shop();
    const acme = (await owner.post(suppliersPath(store), { name: 'Acme' })).supplier.id as string;
    const other = await api.signIn('someone-else');
    const { store: theirs } = await makeStore(other, 'Their Shop');
    const refused = await other.post(`/api/stores/${theirs.id}/products`, { name: 'Cheese', sku: 'CH', supplier_id: acme });
    expect(refused.error).toBe('Supplier not found');
    expect((await other.post(`/api/stores/${theirs.id}/products`, { name: 'Cheese', sku: 'CH', supplier_id: '' })).product.supplier_id).toBe('');
  });
});

describe('purchase orders', () => {
  it('are raised as a draft from what is low, sent, and received as the goods come in — the count going up by each delivery', async () => {
    const { store, ids } = await shop();
    const acme = (await owner.post(suppliersPath(store), { name: 'Acme Foods' })).supplier.id as string;
    const made = await owner.post(ordersPath(store), { supplier_id: acme, lines: [{ product_id: ids['Whole Milk 1L'], quantity: 24 }, { product_id: ids.Salt, quantity: 48 }], note: 'Tuesday run' });
    expect(made.order).toMatchObject({ number: 1, status: 'draft', note: 'Tuesday run', supplier_name: 'Acme Foods', units: 72, received_units: 0, cost_total: 24 * 0.9 + 48 * 0.3 });
    expect(made.order.lines.map((l: { product_id: string; quantity: number; cost_price: number; received_quantity: number }) => [l.product_id, l.quantity, l.cost_price, l.received_quantity])).toEqual([
      [ids['Whole Milk 1L'], 24, 0.9, 0], [ids.Salt, 48, 0.3, 0],
    ]);
    const orderId = made.order.id as string;

    // nothing has come in: the book is as it was, and what is on order shows beside what is low
    expect(await levels(api.env, ids)).toEqual([{ sku: 'BREAD', quantity: 10 }, { sku: 'HONEY', quantity: 9 }, { sku: 'MILK', quantity: 2 }, { sku: 'SALT', quantity: 0 }]);
    const low = (await owner.json(`/api/stores/${store.id}/stock/low`)).low as { name: string; on_order: number; supplier_name: string }[];
    expect(low.find((l) => l.name === 'Salt')).toMatchObject({ on_order: 48, supplier_name: '' });
    expect((await owner.json(`/api/stores/${store.id}/stock`)).stock.find((s: { name: string }) => s.name === 'Bread')).toMatchObject({ on_order: 0, cost_price: 0.6, pack_size: null });

    // a draft cannot be received, and goods cannot be cancelled once they have come
    expect((await post(owner, `${ordersPath(store)}/${orderId}/receive`, {})).status).toBe(400);
    const sent = await owner.post(`${ordersPath(store)}/${orderId}/order`, {});
    expect(sent.order.status).toBe('ordered');
    expect(sent.order.ordered_at).toBeTruthy();
    expect((await owner.post(`${ordersPath(store)}/${orderId}/order`, {})).order.status).toBe('ordered'); // asked twice: as it is

    // a part-delivery: so many of one line
    const part = await owner.post(`${ordersPath(store)}/${orderId}/receive`, { lines: [{ line_id: made.order.lines[0].id, received: 12 }] });
    expect(part.movements).toEqual([{ product_id: ids['Whole Milk 1L'], name: 'Whole Milk 1L', received: 12, quantity: 14 }]);
    expect(part.order).toMatchObject({ status: 'ordered', received_units: 12, received_at: null });
    // a line that is not this order's is refused whole
    expect((await post(owner, `${ordersPath(store)}/${orderId}/receive`, { lines: [{ line_id: 'nope', received: 1 }] })).status).toBe(400);

    // the rest has come: all that is left of every line
    const done = await owner.post(`${ordersPath(store)}/${orderId}/receive`, {});
    expect(done.order).toMatchObject({ status: 'received', received_units: 72 });
    expect(done.order.received_at).toBeTruthy();
    // Milk: 2 it had, 12 in the part-delivery, the last 12 now
    expect(await levels(api.env, ids)).toEqual([{ sku: 'BREAD', quantity: 10 }, { sku: 'HONEY', quantity: 9 }, { sku: 'MILK', quantity: 26 }, { sku: 'SALT', quantity: 48 }]);
    expect((await rows(api.env, 'SELECT delta, resulting_quantity, reason, source FROM stock_movements WHERE product_id = ? ORDER BY rowid', ids.Salt)).slice(-2)).toEqual([
      { delta: 48, resulting_quantity: 48, reason: 'Received on order 1', source: 'purchase' },
    ]);
    // nothing on order now, and nothing low
    expect((await owner.json(`/api/stores/${store.id}/stock/low`)).low).toEqual([]);
    expect((await post(owner, `${ordersPath(store)}/${orderId}/receive`, {})).status).toBe(400); // closed
    expect((await post(owner, `${ordersPath(store)}/${orderId}/cancel`, {})).status).toBe(400); // goods have come in

    // the next order takes the next number; a cancelled one is taken back only while nothing has come
    const second = await owner.post(ordersPath(store), { supplier_id: acme, lines: [{ product_id: ids.Bread, quantity: 12 }] });
    expect(second.order.number).toBe(2);
    const cancelled = await owner.post(`${ordersPath(store)}/${second.order.id}/cancel`, {});
    expect(cancelled.order.status).toBe('cancelled');
    expect((await owner.json(ordersPath(store))).orders.map((o: { number: number; status: string }) => [o.number, o.status])).toEqual([[2, 'cancelled'], [1, 'received']]);

    // the log: raised, sent, received (twice), cancelled — never the refused asks
    expect((await rows(api.env, 'SELECT action, detail FROM audit_log ORDER BY rowid')).map((r) => [r.action, r.detail])).toEqual([
      ['order.create', 'order 1 to Acme Foods, 72 units'], ['order.send', 'order 1 to Acme Foods'],
      ['order.receive', 'order 1: 1 lines, 12 units in'], ['order.receive', 'order 1: 2 lines, 60 units in'],
      ['order.create', 'order 2 to Acme Foods, 12 units'], ['order.cancel', 'order 2 to Acme Foods'],
    ]);
  });

  it('are refused well: no lines, a product the store does not have, a supplier that is another store’s', async () => {
    const { store, ids } = await shop();
    const acme = (await owner.post(suppliersPath(store), { name: 'Acme Foods' })).supplier.id as string;
    expect((await owner.post(ordersPath(store), { supplier_id: acme, lines: [] })).error).toBe('An order needs at least one line');
    expect((await owner.post(ordersPath(store), { supplier_id: 'nope', lines: [{ product_id: ids.Milk ?? ids['Whole Milk 1L'], quantity: 1 }] })).error).toBe('Supplier not found');
    expect((await owner.post(ordersPath(store), { supplier_id: acme, lines: [{ product_id: 'nope', quantity: 1 }] })).error).toBe('Product not found');
    expect((await owner.fetch(`${ordersPath(store)}/nope`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(404);
  });
});

describe('a physical count', () => {
  it('writes only what differs from the book, each as a movement saying it was counted — and is anyone’s to make who may touch the stock', async () => {
    const { store, ids } = await shop();
    const counted = await owner.post(`/api/stores/${store.id}/stock/count`, { note: 'Friday close', lines: [
      { product_id: ids['Whole Milk 1L'], quantity: 2 }, // as the book says: nothing written
      { product_id: ids.Bread, quantity: 8 }, // two fewer
      { product_id: ids.Salt, quantity: 5 }, // five more
    ] });
    expect(counted).toMatchObject({ counted: 3, changed: 2 });
    expect(counted.lines).toEqual([
      { product_id: ids.Bread, name: 'Bread', sku: 'BREAD', had: 10, counted: 8, delta: -2 },
      { product_id: ids.Salt, name: 'Salt', sku: 'SALT', had: 0, counted: 5, delta: 5 },
    ]);
    expect(await levels(api.env, ids)).toEqual([{ sku: 'BREAD', quantity: 8 }, { sku: 'HONEY', quantity: 9 }, { sku: 'MILK', quantity: 2 }, { sku: 'SALT', quantity: 5 }]);
    expect((await rows(api.env, 'SELECT delta, resulting_quantity, reason, source FROM stock_movements WHERE product_id = ? ORDER BY rowid', ids.Bread)).slice(-1)).toEqual([
      { delta: -2, resulting_quantity: 8, reason: 'Counted: Friday close', source: 'stocktake' },
    ]);
    expect((await rows(api.env, 'SELECT action, detail FROM audit_log')).map((r) => [r.action, r.detail])).toEqual([['stock.count', '3 counted, 2 changed']]);
    // Salt is no longer low: Milk alone is
    expect((await owner.json(`/api/stores/${store.id}/stock/low`)).low.map((l: { name: string }) => l.name)).toEqual(['Whole Milk 1L']);

    // a count that is no count, or of something the store does not have
    expect((await owner.post(`/api/stores/${store.id}/stock/count`, { lines: [] })).error).toBe('A count needs at least one line');
    expect((await post(owner, `/api/stores/${store.id}/stock/count`, { lines: [{ product_id: 'nope', quantity: 1 }] })).status).toBe(404);
    await expect(countStock(api.env, store.id, [{ product_id: 'nope', quantity: 1 }])).rejects.toThrow('Product not found');
    // nobody off the street
    expect((await api.anon.fetch(`/api/stores/${store.id}/stock/count`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(401);
  });
});

describe('a file says who an item is bought from, and for how much', () => {
  it('a supplier column names one — made if the store has none by that name — and a cost column is kept; both go out with the catalogue', async () => {
    const { store } = await shop();
    const had = (await owner.post(suppliersPath(store), { name: 'Acme Foods' })).supplier.id as string;
    const imported = await owner.post(`/api/stores/${store.id}/integrations/csv`, {
      csv: 'sku,supplier,cost\nMILK,Acme Foods,0.85\nBREAD,Beaumont Bakery,0.55\nSALT,,\n',
    });
    expect(imported.imported).toBe(3);
    const after = (await rows(api.env, 'SELECT p.sku, p.supplier_id, s.name AS supplier, p.cost_price FROM products p LEFT JOIN suppliers s ON s.id = p.supplier_id WHERE p.store_id = ? ORDER BY p.sku', store.id));
    expect(after).toEqual([
      { sku: 'BREAD', supplier_id: expect.any(String), supplier: 'Beaumont Bakery', cost_price: 0.55 },
      { sku: 'HONEY', supplier_id: '', supplier: null, cost_price: 2.5 },
      { sku: 'MILK', supplier_id: had, supplier: 'Acme Foods', cost_price: 0.85 },
      { sku: 'SALT', supplier_id: '', supplier: null, cost_price: 0.3 }, // a row that says nothing leaves the item as it was
    ]);
    expect((await owner.json(suppliersPath(store))).suppliers.map((s: { name: string; items: number }) => [s.name, s.items])).toEqual([['Acme Foods', 1], ['Beaumont Bakery', 1]]);
    const csv = await (await owner.fetch(`/api/stores/${store.id}/catalog.csv`)).text();
    expect(csv).toContain('Whole Milk 1L,,MILK,5012345678900,1.5,,2,6,Acme Foods,0.85');
    expect(csv).toContain('Bread,,BREAD,,1.5,,10,4,Beaumont Bakery,0.55');
  });
});
