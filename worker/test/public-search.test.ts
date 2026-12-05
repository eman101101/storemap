/**
 * The shopper search (GET /api/public/stores/:slug/search) over the real app,
 * in process.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { startApi, makeStore, noNetwork, type Api, type Caller } from './helpers/api';

let api: Api;
let owner: Caller;

/** A published store with one product and one shelf to find things on. */
async function published() {
  const { store, floorId } = await makeStore(owner, 'Searchable Mart');
  const { product } = await owner.post(`/api/stores/${store.id}/products`, { name: 'Oat Milk 2%' });
  await owner.post(`/api/products/${product.id}/locations`, { floor_id: floorId, x: 3, y: 4 });
  await owner.patch(`/api/stores/${store.id}`, { is_public: true });
  return { store, product };
}

const search = (slug: string, q: string, ip: string) =>
  api.anon.fetch(`/api/public/stores/${slug}/search?q=${encodeURIComponent(q)}`, { headers: { 'cf-connecting-ip': ip } });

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

describe('the shopper search', () => {
  it('finds a product by a keystroke, and records what was searched', async () => {
    const { store, product } = await published();
    const res = await search(store.slug, 'oat', '203.0.113.10');
    expect(res.status).toBe(200);
    const { results } = (await res.json()) as { results: { id: string }[] };
    expect(results.map((r: { id: string }) => r.id)).toEqual([product.id]);
    expect(await api.env.DB.prepare('SELECT q, hits FROM search_events').all()).toMatchObject({ results: [{ q: 'oat', hits: 1 }] });
    // an unknown store is a 404, as before
    expect((await search('no-such-store', 'oat', '203.0.113.10')).status).toBe(404);
  });

  it('is answered even when the analytics row cannot be written', async () => {
    const { store, product } = await published();
    // every write of a search event now fails at the database
    await api.env
      .DB.prepare("CREATE TRIGGER analytics_down BEFORE INSERT ON search_events BEGIN SELECT RAISE(ABORT, 'analytics is down'); END")
      .run();
    // the search itself
    const res = await search(store.slug, 'oat', '203.0.113.11');
    expect(res.status).toBe(200); // used to fail with the write
    const { results } = (await res.json()) as { results: { id: string }[] };
    expect(results.map((r: { id: string }) => r.id)).toEqual([product.id]);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('allows 120 searches a minute from one address, then asks to slow down', async () => {
    const { store } = await published();
    const ip = '203.0.113.12';
    const statuses: number[] = [];
    for (let i = 0; i < 121; i += 1) statuses.push((await search(store.slug, `q${i}`, ip)).status);
    expect(statuses.slice(0, 120)).toEqual(Array.from({ length: 120 }, () => 200));
    const slowed = await search(store.slug, 'once more', ip);
    expect(slowed.status).toBe(429);
    expect(slowed.headers.get('retry-after')).toMatch(/^\d+$/);
    expect(await slowed.json()).toEqual({ error: 'Too many requests' });
    // …and it is per address: somebody else is not affected
    expect((await search(store.slug, 'oat', '203.0.113.13')).status).toBe(200);
  });
});
