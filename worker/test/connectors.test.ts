/**
 * Connectors to other stock systems (src/connectors.ts): a stock file at an
 * address, fetched and made the shop's counts; and a webhook told of every
 * change to them — signed, retried, and let go only after many tries.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { startApi, makeStore, noNetwork, rows, type Api, type Caller } from './helpers/api';
import { rowsFromSource, tsvAsCsv, signWebhook, deliverStockEvents, syncStockSource, hourlyConnectors, DELIVERY_TRIES, feedUrl } from '../src/connectors';

let api: Api;
let owner: Caller;

/** Every request the stood-in other system was sent, and what it answered. */
function endpoint(answer: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const stub = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    return answer(url, init);
  }) as unknown as typeof fetch;
  return { stub, calls };
}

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

/** A store with two items, counted. */
async function shop() {
  const { store } = await makeStore(owner, 'Corner Shop');
  const ids: Record<string, string> = {};
  for (const [name, sku, barcode, quantity] of [['Whole Milk 1L', 'MILK', '5012345678900', 2], ['Bread', 'BREAD', '', 10]] as const) {
    const { product } = await owner.post(`/api/stores/${store.id}/products`, { name, sku, barcode });
    ids[sku] = product.id;
    await owner.post(`/api/stores/${store.id}/stock/set`, { product_id: product.id, quantity });
  }
  return { store, ids };
}

const counts = (env: Api['env']) =>
  rows(env, "SELECT p.sku, COALESCE(sl.quantity, 0) AS quantity FROM products p LEFT JOIN stock_levels sl ON sl.product_id = p.id WHERE p.store_id = (SELECT id FROM stores WHERE slug = 'corner-shop') ORDER BY p.sku");
const post = (who: Caller, path: string, body: unknown) => who.fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

const csv = 'sku,stock\r\nMILK,7\r\nBREAD,3\r\nUNKNOWN-THING,9\r\nNO-COUNT,abc\r\n';

describe('what a stock file says', () => {
  it('reads CSV under any of its headers, a tab-separated file, and JSON — lists, or lists under items or products', () => {
    expect(rowsFromSource(csv)).toMatchObject([
      { sku: 'MILK', quantity: 7 }, { sku: 'BREAD', quantity: 3 }, { sku: 'UNKNOWN-THING', quantity: 9 }, { sku: 'NO-COUNT', quantity: NaN },
    ]);
    expect(rowsFromSource('item_code,qty\nMILK,7\n')).toMatchObject([{ sku: 'MILK', quantity: 7 }]);
    expect(rowsFromSource(tsvAsCsv('sku\tstock\nMILK\t7\n'))).toMatchObject([{ sku: 'MILK', quantity: 7 }]);
    expect(rowsFromSource('sku\tstock\nMILK\t7\n', 'text/tab-separated-values')).toMatchObject([{ sku: 'MILK', quantity: 7 }]);
    expect(rowsFromSource('[{"sku":"MILK","on_hand":7},{"barcode":"5012345678900","quantity":4},{"name":"Nothing to count"},{"qty":5}]', 'application/json')).toMatchObject([
      { sku: 'MILK', quantity: 7 }, { sku: '', barcode: '5012345678900', quantity: 4 },
    ]);
    expect(rowsFromSource('{"items":[{"product_name":"Oat Milk","Stock":12}]}')).toMatchObject([{ name: 'Oat Milk', quantity: 12 }]);
    expect(rowsFromSource('{"products":[{"sku":"X","quantity":1}]}')).toMatchObject([{ sku: 'X', quantity: 1 }]);
    expect(rowsFromSource('{"not":"a list"}')).toBeNull();
    expect(rowsFromSource('{"sku": "MILK", "stock": 7}', 'application/json')).toBeNull(); // one object is no list
    expect(feedUrl('https://till.example/stock.csv?key=1')).toBe('https://till.example/stock.csv?key=1');
    expect(feedUrl('ftp://till.example/stock.csv')).toBe('');
    expect(feedUrl('not an address')).toBe('');
  });
});

describe('a stock source', () => {
  it('is set up by its address, and its file made the shop’s counts — matched items only: a source never makes an item', async () => {
    const { store, ids } = await shop();
    const saved = await owner.post(`/api/stores/${store.id}/integrations/stock-source`, { url: 'https://till.example/stock.csv', token: ' till-secret ' });
    expect(saved).toMatchObject({ connected: true, url: 'https://till.example/stock.csv', has_token: true, last_error: '', last_summary: null });
    expect((await owner.json(`/api/stores/${store.id}/integrations/stock-source`)).connected).toBe(true);
    expect((await owner.post(`/api/stores/${store.id}/integrations/stock-source`, { url: 'file:///etc/passwd' })).error).toBe('Enter the address of the stock file, as https://…');

    const till = endpoint((_url, init) => {
      expect((init?.headers as Record<string, string>).authorization).toBe('Bearer till-secret');
      return new Response(csv);
    });
    expect(await syncStockSource(api.env, store.id, till.stub)).toEqual({ rows: 4, matched: 2, changed: 2 });
    expect(till.calls[0]!.url).toBe('https://till.example/stock.csv');
    expect(await counts(api.env)).toEqual([{ sku: 'BREAD', quantity: 3 }, { sku: 'MILK', quantity: 7 }]);
    expect((await rows(api.env, 'SELECT delta, source FROM stock_movements WHERE product_id = ? ORDER BY rowid', ids.MILK)).slice(-1)).toEqual([{ delta: 5, source: 'source' }]);
    // the two rows that match nothing made nothing
    expect((await rows(api.env, 'SELECT COUNT(*) AS n FROM products'))[0].n).toBe(2);
    const status = await owner.json(`/api/stores/${store.id}/integrations/stock-source`);
    expect(status).toMatchObject({ last_error: '', last_summary: { rows: 4, matched: 2, changed: 2 } });
    expect(status.last_sync_at).toBeTruthy();

    // a file that says the same again changes nothing
    expect(await syncStockSource(api.env, store.id, till.stub)).toMatchObject({ changed: 0 });
    expect((await rows(api.env, 'SELECT COUNT(*) AS n FROM stock_movements'))[0].n).toBe(4); // 2 first counts, 2 from the file

    // the address that cannot be read: said on the panel, and nothing moves
    const down = endpoint(() => new Response('gone', { status: 404 }));
    await expect(syncStockSource(api.env, store.id, down.stub)).rejects.toThrow('The address answered 404');
    // a sign-in page in the file's place: read as a file with one cell, and nothing in it to count
    await expect(syncStockSource(api.env, store.id, endpoint(() => new Response('<html>sign in</html>', { status: 200, headers: { 'content-type': 'text/html' } })).stub)).rejects.toThrow('The file says nothing: no rows with a count');
    expect(await counts(api.env)).toEqual([{ sku: 'BREAD', quantity: 3 }, { sku: 'MILK', quantity: 7 }]);
    await expect(syncStockSource(api.env, store.id, endpoint(() => new Response('{"a":1}', { status: 200, headers: { 'content-type': 'application/json' } })).stub)).rejects.toThrow('neither CSV nor JSON');

    expect((await owner.fetch(`/api/stores/${store.id}/integrations/stock-source`, { method: 'DELETE' })).status).toBe(200);
    expect(await owner.json(`/api/stores/${store.id}/integrations/stock-source`)).toEqual({ connected: false });
    expect((await owner.post(`/api/stores/${store.id}/integrations/stock-source/sync`, {})).error).toBe('No stock source is connected');
  });

  it('can be read now from the page, and is read on the hour', async () => {
    const { store } = await shop();
    await owner.post(`/api/stores/${store.id}/integrations/stock-source`, { url: 'https://till.example/stock.csv' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(csv)));
    const now = await owner.post(`/api/stores/${store.id}/integrations/stock-source/sync`, {});
    expect(now).toEqual({ rows: 4, matched: 2, changed: 2 });
    const called = vi.mocked(fetch).mock.calls.length;
    await hourlyConnectors(api.env);
    expect(vi.mocked(fetch).mock.calls.length).toBe(called + 1); // the source once; there is no webhook to tell
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
    const failed = await post(owner, `/api/stores/${store.id}/integrations/stock-source/sync`, {});
    expect(failed.status).toBe(400);
    expect(((await failed.json()) as { error: string }).error).toBe('The file could not be read: The address answered 500');
    expect((await owner.json(`/api/stores/${store.id}/integrations/stock-source`)).last_error).toBe('The address answered 500');
  });
});

describe('a stock webhook', () => {
  const expectedSignature = (secret: string, body: string) => `sha256=${createHmac('sha256', Buffer.from(secret, 'base64')).update(body).digest('hex')}`;

  it('is told of every change to the counts, signed with a secret shown once — and takes it from there', async () => {
    const { store, ids } = await shop();
    const other = endpoint(() => new Response('ok'));
    vi.stubGlobal('fetch', other.stub);
    const on = await owner.post(`/api/stores/${store.id}/integrations/webhook`, { url: 'https://erp.example/storemap' });
    expect(on).toMatchObject({ connected: true, url: 'https://erp.example/storemap', has_secret: true, pending: 0, failed: 0, last_error: '' });
    const secret = on.secret as string;
    expect(secret).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    // the secret is not kept where a page can read it back
    expect(await owner.json(`/api/stores/${store.id}/integrations/webhook`)).not.toHaveProperty('secret');
    expect((await rows(api.env, "SELECT credentials FROM integrations WHERE provider = 'stock-webhook'"))[0].credentials).not.toContain(secret);

    // before the webhook, the two first counts left nothing to tell
    expect((await rows(api.env, 'SELECT COUNT(*) AS n FROM stock_events'))[0].n).toBe(0);
    await owner.post(`/api/stores/${store.id}/stock/adjust`, { product_id: ids.MILK, delta: -1, reason: 'sold' });
    await settle();
    expect(other.calls).toHaveLength(1);
    const sent = other.calls[0]!;
    expect(sent.url).toBe('https://erp.example/storemap');
    const headers = sent.init?.headers as Record<string, string>;
    const body = JSON.parse(String(sent.init?.body)) as { type: string; store_id: string; movements: Record<string, unknown>[] };
    expect(sent.init?.method).toBe('POST');
    expect(headers['x-storemap-event']).toBe('stock.changed');
    expect(headers['x-storemap-signature']).toBe(expectedSignature(secret, String(sent.init?.body)));
    expect(headers['x-storemap-delivery']).toMatch(/^[0-9a-f-]{36}$/);
    expect(body).toMatchObject({ type: 'stock.changed', store_id: store.id });
    expect(body.movements).toMatchObject([{ product_id: ids.MILK, sku: 'MILK', barcode: '5012345678900', name: 'Whole Milk 1L', delta: -1, quantity: 1, reason: 'sold', source: 'manual' }]);
    expect(String(body.movements[0]!.at)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(await owner.json(`/api/stores/${store.id}/integrations/webhook`)).toMatchObject({ pending: 0, failed: 0, last_summary: { delivered: 1 }, last_error: '' });

    // a count that changes nothing is nothing to tell
    await owner.post(`/api/stores/${store.id}/stock/set`, { product_id: ids.MILK, quantity: 1 });
    await settle();
    expect(other.calls).toHaveLength(1);
    expect(await signWebhook(secret, 'x')).toMatch(/^sha256=[0-9a-f]{64}$/);
  });

  it('a change the other system does not take is kept and tried again — and let go after many tries, with the reason on the panel', async () => {
    const { store, ids } = await shop();
    const on = await owner.post(`/api/stores/${store.id}/integrations/webhook`, { url: 'https://erp.example/storemap' });
    const secret = on.secret as string;
    const refuse = endpoint(() => new Response('db down', { status: 500 }));
    vi.stubGlobal('fetch', refuse.stub); // what the other system says, behind the response too
    await owner.post(`/api/stores/${store.id}/stock/adjust`, { product_id: ids.BREAD, delta: -2, reason: 'sold' });
    await owner.post(`/api/stores/${store.id}/stock/adjust`, { product_id: ids.BREAD, delta: -3, reason: 'sold' });
    await settle();
    const events = async () => (await rows(api.env, 'SELECT state, attempts FROM stock_events ORDER BY rowid')).map((e) => [e.state, Number(e.attempts)] as const);
    const tried = await events();
    expect(tried.map(([state]) => state)).toEqual(['pending', 'pending']); // refused, and so kept
    expect(tried.every(([, attempts]) => attempts >= 1)).toBe(true);

    expect(await deliverStockEvents(api.env, store.id, refuse.stub)).toEqual({ delivered: 0, waiting: 2, error: 'The address answered 500' });
    expect(await events()).toEqual(tried.map(([state, attempts]) => [state, attempts + 1])); // one try more each
    expect((await owner.json(`/api/stores/${store.id}/integrations/webhook`)).last_error).toBe('The address answered 500');
    // both movements in one delivery, oldest first: applied in order, the last leaves the count where it is
    const sent = JSON.parse(String(refuse.calls.at(-1)!.init?.body)) as { movements: { delta: number }[] };
    expect(sent.movements.map((m) => m.delta)).toEqual([-2, -3]);

    // the last try that fails lets them go: kept, as failed, and said so
    await api.env.DB.prepare('UPDATE stock_events SET attempts = ? WHERE store_id = ?').bind(DELIVERY_TRIES - 1, store.id).run();
    expect(await deliverStockEvents(api.env, store.id, refuse.stub)).toMatchObject({ delivered: 0, waiting: 0 });
    expect((await rows(api.env, 'SELECT state, attempts FROM stock_events')).map((e) => [e.state, e.attempts])).toEqual([['failed', 8], ['failed', 8]]);
    expect((await owner.json(`/api/stores/${store.id}/integrations/webhook`))).toMatchObject({ pending: 0, failed: 2, last_error: 'Gave up after 8 tries. The address answered 500' });
    // nothing waits now: nothing more is sent
    expect(await deliverStockEvents(api.env, store.id, refuse.stub)).toEqual({ delivered: 0, waiting: 0, error: null });
    expect(secret).toBeTruthy();
  });

  it('can be sent to now from the page; a new address or secret makes the old signature worthless; a store with no webhook keeps no events at all', async () => {
    const { store, ids } = await shop();
    const on = await owner.post(`/api/stores/${store.id}/integrations/webhook`, { url: 'https://erp.example/storemap' });
    const other = endpoint(() => new Response(null, { status: 204 }));
    // refused behind the response, so that there is something waiting to send
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 503 })));
    await owner.post(`/api/stores/${store.id}/stock/adjust`, { product_id: ids.MILK, delta: 1, reason: 'found' });
    await settle();
    vi.stubGlobal('fetch', other.stub);
    const sent = await owner.post(`/api/stores/${store.id}/integrations/webhook/send`, {});
    expect(sent).toMatchObject({ delivered: 1, waiting: 0, error: null });
    expect(sent.status).toMatchObject({ connected: true, pending: 0, failed: 0 });

    // pointed somewhere else: a new secret, and the old one signs nothing the other system should take
    const again = await owner.post(`/api/stores/${store.id}/integrations/webhook`, { url: 'https://other.example/hook' });
    expect(again.secret).not.toBe(on.secret);
    expect(again.url).toBe('https://other.example/hook');

    // off: nothing is told any more, and what waited is left
    expect((await owner.fetch(`/api/stores/${store.id}/integrations/webhook`, { method: 'DELETE' })).status).toBe(200);
    await owner.post(`/api/stores/${store.id}/stock/adjust`, { product_id: ids.MILK, delta: 1, reason: 'found' });
    expect((await rows(api.env, 'SELECT COUNT(*) AS n FROM stock_events'))[0].n).toBe(1);
    expect((await owner.post(`/api/stores/${store.id}/integrations/webhook/send`, {})).error).toBe('No webhook is connected');

    // the hourly round tells a webhook what waits
    const otherStore = await api.signIn('someone-else');
    const { store: second } = await makeStore(otherStore, 'Second Shop');
    const { product } = await otherStore.post(`/api/stores/${second.id}/products`, { name: 'Salt', sku: 'SALT' });
    await otherStore.post(`/api/stores/${second.id}/integrations/webhook`, { url: 'https://erp.example/second' });
    await otherStore.post(`/api/stores/${second.id}/stock/set`, { product_id: product.id, quantity: 4 }); // a first count is a movement
    expect((await rows(api.env, 'SELECT state FROM stock_events WHERE store_id = ?', second.id)).map((e) => e.state)).toEqual(['pending']);
    vi.stubGlobal('fetch', endpoint(() => new Response('ok')).stub);
    await hourlyConnectors(api.env);
    expect((await rows(api.env, 'SELECT state FROM stock_events WHERE store_id = ?', second.id)).map((e) => e.state)).toEqual(['delivered']);
  });
});

describe('connectors and the membership', () => {
  it('are the stock API’s kin: the membership’s to set up — and what is set keeps running', async () => {
    const limited = await startApi({ STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_YEAR_PRICE_ID: 'price_year' });
    try {
      const free = await limited.signIn('free-owner');
      const { store } = await makeStore(free, 'Free Mart');
      for (const path of ['stock-source', 'webhook']) {
        const refused = await post(free, `/api/stores/${store.id}/integrations/${path}`, { url: 'https://till.example/stock.csv' });
        expect(refused.status, path).toBe(402);
        expect(await refused.json(), path).toMatchObject({ upgrade: true });
      }
      await limited.env.DB.prepare("UPDATE users SET member_until = '2999-01-01' WHERE id = 'free-owner'").run();
      expect((await post(free, `/api/stores/${store.id}/integrations/stock-source`, { url: 'https://till.example/stock.csv' })).status).toBe(200);
      // the membership ends: the source is still read on the hour, and can be turned off
      await limited.env.DB.prepare("UPDATE users SET member_until = '2000-01-01' WHERE id = 'free-owner'").run();
      expect(await free.json(`/api/stores/${store.id}/integrations/stock-source`)).toMatchObject({ connected: true });
      expect((await post(free, `/api/stores/${store.id}/integrations/stock-source`, { url: 'https://elsewhere.example/stock.csv' })).status).toBe(402);
      expect((await free.fetch(`/api/stores/${store.id}/integrations/stock-source`, { method: 'DELETE' })).status).toBe(200);
    } finally {
      limited.close();
    }
  });
});
