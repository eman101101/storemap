/**
 * Google's feeds: off until an owner turns them on, then two addresses in
 * Google's own shape — the items, and what the shop holds — known to whoever
 * is told them, changeable, and stoppable (src/feeds.ts, routes/feeds.ts,
 * routes/features.ts).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { startApi, makeStore, noNetwork, rows, type Api, type Caller } from './helpers/api';
import { availabilityOf, describeItem, gtinOf, money, readGoogleSettings, tsv, DEFAULT_GOOGLE_SETTINGS } from '../src/feeds';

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

interface Seeded {
  name: string; sku?: string; barcode?: string; brand?: string; description?: string; price?: number | null;
  image?: string; quantity?: number | null;
}

/** A store with items as the feeds read them: `quantity` null = never counted. */
async function shopWith(items: Seeded[]) {
  const { store } = await makeStore(owner, 'Corner Shop');
  const ids: Record<string, string> = {};
  for (const item of items) {
    const id = `p-${item.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    ids[item.name] = id;
    await api.env.DB.prepare(
      `INSERT INTO products (id, store_id, name, brand, sku, barcode, description, price, image_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, store.id, item.name, item.brand ?? '', item.sku ?? '', item.barcode ?? '', item.description ?? '', item.price ?? null, item.image ?? '').run();
    if (item.quantity !== null && item.quantity !== undefined) {
      await api.env.DB.prepare('INSERT INTO stock_levels (product_id, quantity) VALUES (?, ?)').bind(id, item.quantity).run();
    }
  }
  return { store, ids };
}

const ITEMS: Seeded[] = [
  { name: 'Whole Milk 1L', sku: 'MILK-1', barcode: '5012345678900', brand: 'Dairy Fresh', price: 1.29, image: '/uploads/milk.avif', quantity: 5 },
  { name: 'Bread', sku: 'BREAD', price: 1.1, image: '/media/bread.jpg', quantity: 2 },
  { name: 'Salt', price: 0.89, image: 'https://cdn.example/salt.png', quantity: 0 },
  { name: 'Honey', sku: 'HONEY-9', price: 4.5, image: '/media/gen/honey.webp', quantity: null, description: 'Local wildflower honey, 340g jar.' },
  { name: 'No Photo', sku: 'NOPHOTO', price: 3 }, // left out while only whole items go
  { name: 'No Price', sku: 'NOPRICE', image: '/media/x.jpg' }, // never goes: a price is Google's one hard ask
];

const settingsPath = (store: { id: string }) => `/api/stores/${store.id}/integrations/google`;
const text = (res: Response) => res.text();
// only the last line break goes: an empty last column is a tab at a line's end, and is a column all the same
const lines = (tsvText: string) => tsvText.replace(/\n$/, '').split('\n').map((l) => l.split('\t'));

describe('the words of a feed', () => {
  it('availability follows Google’s own lines: three or more in stock, one or two limited, none out — and an item never counted says nothing, so it is in stock', () => {
    expect([null, 5, 3, 2, 1, 0, -1].map(availabilityOf)).toEqual([
      'in_stock', 'in_stock', 'in_stock', 'limited_availability', 'limited_availability', 'out_of_stock', 'out_of_stock',
    ]);
  });

  it('a barcode is a GTIN where it has 8, 12, 13 or 14 digits — and a price is written as Google writes it', () => {
    expect(gtinOf('5012345678900')).toBe('5012345678900');
    expect(gtinOf(' 036000291452 ')).toBe('036000291452');
    expect(gtinOf('96385074')).toBe('96385074');
    expect(gtinOf('01234567890123')).toBe('01234567890123');
    expect(gtinOf('ABC-123')).toBe('');
    expect(gtinOf('12345')).toBe('');
    expect(money(1.29, 'GBP')).toBe('1.29 GBP');
    expect(money(150, 'JPY')).toBe('150 JPY'); // a currency without cents has none
  });

  it('an item with no description of its own gets one line from what is known of it — Google asks for one', () => {
    const store = { name: 'Corner Shop' };
    const honey = { id: 'h', name: 'Honey', brand: 'Bee & Co', sku: '', barcode: '', description: '', price: 4.5, image_url: '', quantity: null, category_name: 'Condiments' };
    expect(describeItem({ ...honey, description: ' Own words. ' }, store.name)).toBe('Own words.');
    expect(describeItem(honey, store.name)).toBe('Bee & Co Honey — from the Condiments aisle. On the shelf at Corner Shop; the store map shows where.');
    expect(describeItem({ ...honey, brand: '', category_name: null }, store.name)).toBe('Honey. On the shelf at Corner Shop; the store map shows where.');
  });

  it('tab-separated text carries no tab or line break inside a field, and an empty column where there is nothing to say', () => {
    const out = tsv(['id', 'title', 'gtin'], [{ id: 'a', title: 'Milk\t1L\nfresh', gtin: '' }, { id: 'b', title: 'Bread' }]);
    expect(out).toBe('id\ttitle\tgtin\na\tMilk 1L fresh\t\nb\tBread\t\n');
    expect(tsv(['id'], [])).toBe('id\n');
  });

  it('settings are checked as they are read, and a field not sent keeps what the store had', () => {
    expect(readGoogleSettings({}, DEFAULT_GOOGLE_SETTINGS)).toEqual({ settings: DEFAULT_GOOGLE_SETTINGS });
    expect(readGoogleSettings({ store_code: ' Shop-01 ', currency: 'gbp', pickup_method: 'reserve', pickup_sla: 'next day', complete_only: false })).toEqual({
      settings: { store_code: 'Shop-01', currency: 'GBP', pickup_method: 'reserve', pickup_sla: 'next day', complete_only: false },
    });
    expect(readGoogleSettings({ store_code: 'x'.repeat(65) }, DEFAULT_GOOGLE_SETTINGS)).toEqual({ problem: 'The store code is at most 64 characters' });
    expect(readGoogleSettings({ store_code: 'a\tb' }, DEFAULT_GOOGLE_SETTINGS)).toMatchObject({ problem: /tabs or line breaks/ });
    expect(readGoogleSettings({ currency: 'pounds' }, DEFAULT_GOOGLE_SETTINGS)).toEqual({ problem: 'The currency is its three letters, e.g. USD, GBP or EUR' });
    expect(readGoogleSettings({ pickup_method: 'ship' }, DEFAULT_GOOGLE_SETTINGS)).toEqual({ problem: 'Pickup is "buy", "reserve", or neither' });
    expect(readGoogleSettings({ pickup_sla: 'tomorrow' }, DEFAULT_GOOGLE_SETTINGS)).toEqual({ problem: 'Choose how soon an order is ready to pick up' });
  });
});

describe('a store’s Google feeds', () => {
  it('are off until the owner turns them on: no addresses, and nothing answers at one', async () => {
    const { store } = await shopWith(ITEMS);
    expect(await owner.json(settingsPath(store))).toMatchObject({ connected: false, urls: null, settings: null });
    // what the feeds could say of the items, for the owner to see before deciding
    expect((await owner.json(settingsPath(store))).counts).toEqual({ products: 6, priced: 5, photographed: 5, listed_photo: 4, counted: 3, ready: 4 });
    const res = await api.anon.fetch('/api/feeds/google/gf_abcdefghijklmnopqrstuvwxyz012345/products.tsv');
    expect(res.status).toBe(404);
  });

  it('on: two addresses, and the item feed in Google’s shape — one row per item that can go, each saying what Google asks of it', async () => {
    const { store, ids } = await shopWith(ITEMS);
    const on = await owner.post(settingsPath(store), { store_code: 'Shop-01', currency: 'GBP' });
    expect(on).toMatchObject({ connected: true, settings: { store_code: 'Shop-01', currency: 'GBP', complete_only: true } });
    expect(on.urls).toEqual({
      products: `http://map.example/api/feeds/google/${tokenOf(on.urls.products)}/products.tsv`,
      inventory: `http://map.example/api/feeds/google/${tokenOf(on.urls.inventory)}/inventory.tsv`,
    });
    expect(tokenOf(on.urls.products)).toMatch(/^gf_[0-9a-f]{48}$/);

    const res = await api.anon.fetch(pathOf(on.urls.products));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/tab-separated-values; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="corner-shop-products.tsv"`);
    const [head, ...body] = lines(await text(res));
    expect(head).toEqual(['id', 'title', 'description', 'link', 'image_link', 'availability', 'price', 'condition', 'brand', 'gtin', 'mpn', 'identifier_exists']);
    const row = (name: string) => Object.fromEntries(head.map((h, i) => [h, body.find((r) => r[0] === ids[name])![i]]));
    // only what can go: "No Photo" has no photo while whole items are asked for, "No Price" never does
    expect(body).toHaveLength(4);
    expect(row('Whole Milk 1L')).toEqual({
      id: ids['Whole Milk 1L'], title: 'Whole Milk 1L',
      description: 'Dairy Fresh Whole Milk 1L. On the shelf at Corner Shop; the store map shows where.',
      link: `http://map.example/s/corner-shop?p=${ids['Whole Milk 1L']}`, image_link: 'http://map.example/uploads/milk.avif',
      availability: 'in_stock', price: '1.29 GBP', condition: 'new', brand: 'Dairy Fresh', gtin: '5012345678900', mpn: '', identifier_exists: '',
    });
    // a store's own number stands in where there is no GTIN; with neither, Google is told the item has no identifier
    expect(row('Bread')).toMatchObject({ brand: '', gtin: '', mpn: 'BREAD', identifier_exists: '' });
    expect(row('Salt')).toMatchObject({ gtin: '', mpn: '', identifier_exists: 'no', image_link: 'https://cdn.example/salt.png' });
    // its own words are kept, an item never counted is in stock, and a bare photo path is made whole
    expect(row('Honey')).toMatchObject({ description: 'Local wildflower honey, 340g jar.', availability: 'in_stock', image_link: 'http://map.example/media/gen/honey.webp' });

    // Google's coming is noted, for the owner to see
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect((await owner.json(settingsPath(store))).last_fetch.products).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('the inventory feed says what the shop holds, under its store code — and waits for one', async () => {
    const { store, ids } = await shopWith(ITEMS);
    const on = await owner.post(settingsPath(store), { currency: 'USD', pickup_method: 'reserve', pickup_sla: 'next day' });
    expect(on.settings.store_code).toBe('');
    const refused = await api.anon.fetch(pathOf(on.urls.inventory));
    expect(refused.status).toBe(422);
    expect(((await refused.json()) as { error: string }).error).toMatch(/store code is not set/);

    const set = await owner.post(settingsPath(store), { store_code: 'Shop-01' });
    const [head, ...body] = lines(await text(await api.anon.fetch(pathOf(set.urls.inventory))));
    expect(head).toEqual(['id', 'store_code', 'availability', 'quantity', 'price', 'pickup_method', 'pickup_sla']);
    expect(body).toHaveLength(4);
    const byName = (name: string) => body.find((r) => r[0] === ids[name])!.slice(1);
    expect(byName('Whole Milk 1L')).toEqual(['Shop-01', 'in_stock', '5', '1.29 USD', 'reserve', 'next day']);
    expect(byName('Bread')).toEqual(['Shop-01', 'limited_availability', '2', '1.10 USD', 'reserve', 'next day']);
    expect(byName('Salt')).toEqual(['Shop-01', 'out_of_stock', '0', '0.89 USD', 'reserve', 'next day']);
    // never counted: the column is optional, so it says nothing — and a shop that is only a shop says nothing of pickup
    expect(byName('Honey')).toEqual(['Shop-01', 'in_stock', '', '4.50 USD', 'reserve', 'next day']);
    await owner.post(settingsPath(store), { pickup_method: '' });
    const quiet = lines(await text(await api.anon.fetch(pathOf(on.urls.inventory))));
    expect(quiet[0]!.slice(5)).toEqual(['pickup_method', 'pickup_sla']);
    expect(quiet.slice(1).every((r) => r[5] === '' && r[6] === '')).toBe(true);
  });

  it('what goes in the feeds is the owner’s to widen: with every item asked for, the ones without a photo go too', async () => {
    const { store, ids } = await shopWith(ITEMS);
    const on = await owner.post(settingsPath(store), { store_code: 'Shop-01', complete_only: false });
    const [, ...body] = lines(await text(await api.anon.fetch(pathOf(on.urls.products))));
    expect(body.map((r) => r[0]).sort()).toEqual(['Bread', 'Honey', 'No Photo', 'Salt', 'Whole Milk 1L'].map((n) => ids[n]).sort());
    // a price is never gone without
    expect(body.some((r) => r[0] === ids['No Price'])).toBe(false);
  });

  it('a wrong token, or a file that is not a feed, is not found — and reads the same as a store with no feeds', async () => {
    const { store } = await shopWith(ITEMS.slice(0, 1));
    const on = await owner.post(settingsPath(store), { store_code: 'Shop-01' });
    const token = tokenOf(on.urls.products);
    const wrong = await api.anon.fetch(`/api/feeds/google/${token.slice(0, -1)}${token.endsWith('0') ? '1' : '0'}/products.tsv`);
    expect(wrong.status).toBe(404);
    expect(((await wrong.json()) as { error: string }).error).toBe('Not found');
    expect((await api.anon.fetch(`/api/feeds/google/${token}/other.tsv`)).status).toBe(404);
    expect((await api.anon.fetch(`/api/feeds/google/${token}/products.csv`)).status).toBe(404);
  });

  it('a new address can be had — the old one stops answering at once — and the feeds can be turned off', async () => {
    const { store } = await shopWith(ITEMS.slice(0, 1));
    const on = await owner.post(settingsPath(store), { store_code: 'Shop-01' });
    const fresh = await owner.post(`${settingsPath(store)}/rotate`, {});
    expect(fresh.connected).toBe(true);
    expect(tokenOf(fresh.urls.products)).not.toBe(tokenOf(on.urls.products));
    expect((await api.anon.fetch(pathOf(on.urls.products))).status).toBe(404);
    expect((await api.anon.fetch(pathOf(fresh.urls.products))).status).toBe(200);

    const off = await owner.fetch(settingsPath(store), { method: 'DELETE' });
    expect(off.status).toBe(200);
    expect(await owner.json(settingsPath(store))).toMatchObject({ connected: false, urls: null });
    expect((await api.anon.fetch(pathOf(fresh.urls.products))).status).toBe(404);
    // turning off what is off is nothing; asking for a new address of nothing is refused
    expect((await owner.fetch(settingsPath(store), { method: 'DELETE' })).status).toBe(200);
    expect(((await owner.post(`${settingsPath(store)}/rotate`, {})) as { error: string }).error).toBe('The Google feeds are not on');

    // the log has the acts: on, and off — not the second off
    expect((await rows(api.env, 'SELECT action, detail FROM audit_log ORDER BY rowid')).map((r) => [r.action, r.detail])).toEqual([
      ['google.connect', 'store code Shop-01'], ['google.disconnect', 'Shop-01'],
    ]);
  });

  it('keeps what is wrong out: nothing is saved on a bad setting, and the addresses stay as they were', async () => {
    const { store } = await shopWith(ITEMS.slice(0, 1));
    const on = await owner.post(settingsPath(store), { store_code: 'Shop-01', currency: 'USD' });
    const bad = await owner.post(settingsPath(store), { currency: 'pounds' });
    expect(bad.error).toBe('The currency is its three letters, e.g. USD, GBP or EUR');
    const again = await owner.json(settingsPath(store));
    expect(again.settings).toEqual({ ...DEFAULT_GOOGLE_SETTINGS, store_code: 'Shop-01' });
    expect(again.urls).toEqual(on.urls);
  });

  it('is the store’s managers’ to see and change: nobody else is told the addresses', async () => {
    const { store } = await shopWith(ITEMS.slice(0, 1));
    const other = await api.signIn('someone-else');
    expect((await other.fetch(settingsPath(store))).status).toBe(404);
    expect((await other.fetch(settingsPath(store), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ store_code: 'Shop-01' }) })).status).toBe(404);
    expect((await api.anon.fetch(settingsPath(store))).status).toBe(401);
  });
});

describe('the feeds and the membership', () => {
  it('are the membership’s to turn on — and what is on already keeps answering, whoever the owner is now', async () => {
    const limited = await startApi({ STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_YEAR_PRICE_ID: 'price_year' });
    try {
      const free = await limited.signIn('free-owner');
      const { store } = await makeStore(free, 'Free Mart');
      // on the free plan the status is still shown — what the feeds could say — with nothing for sale hidden from view
      expect(await free.json(settingsPath(store))).toMatchObject({ connected: false });
      const refused = await free.fetch(settingsPath(store), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ store_code: 'Shop-01' }) });
      expect(refused.status).toBe(402);
      expect(await refused.json()).toMatchObject({ upgrade: true });

      // a membership given by hand: on it goes
      await limited.env.DB.prepare("UPDATE users SET member_until = '2999-01-01' WHERE id = 'free-owner'").run();
      const on = await free.post(settingsPath(store), { store_code: 'Shop-01' });
      expect(on.connected).toBe(true);
      // the membership ends: Google's addresses keep answering, the page still shows them, and nothing can be changed
      await limited.env.DB.prepare("UPDATE users SET member_until = '2000-01-01' WHERE id = 'free-owner'").run();
      expect((await limited.anon.fetch(pathOf(on.urls.products))).status).toBe(200);
      expect(await free.json(settingsPath(store))).toMatchObject({ connected: true });
      const change = await free.fetch(settingsPath(store), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ store_code: 'Changed' }) });
      expect(change.status).toBe(402);
      expect((await free.json(settingsPath(store))).settings.store_code).toBe('Shop-01');
      // turning off is always allowed: leaving is nobody's to refuse
      expect((await free.fetch(settingsPath(store), { method: 'DELETE' })).status).toBe(200);
    } finally {
      limited.close();
    }
  });
});

function tokenOf(url: string): string {
  return new URL(url).pathname.split('/')[4];
}
function pathOf(url: string): string {
  return new URL(url).pathname;
}
