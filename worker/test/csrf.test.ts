/**
 * The CSRF gate in front of the mutating /api routes (csrfGuard in
 * src/http.ts), over the real app, in process.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { startApi, makeStore, noNetwork, rows, JSONH, type Api, type Caller } from './helpers/api';

let api: Api;
let owner: Caller;

/** The in-process app is asked on this origin (helpers/api.ts). */
const OWN = 'http://map.example';
const SITE = 'https://item.place';
const EVIL = 'https://evil.example';
const REFUSED = { error: 'Cross-site request refused' };

/** POST /api/stores with the browser headers a request from that site would carry. */
const createStore = (who: Caller, headers: Record<string, string>, name = 'Corner Mart') =>
  who.fetch('/api/stores', { method: 'POST', headers: { ...JSONH, ...headers }, body: JSON.stringify({ name }) });

const storeNames = async () => (await rows(api.env, 'SELECT name FROM stores')).map((r) => r.name);

beforeEach(async () => {
  noNetwork();
  api = await startApi();
  owner = await api.signIn('owner');
});
afterEach(() => {
  api.close();
  vi.unstubAllGlobals();
});

describe('the CSRF gate', () => {
  it('refuses a POST from another site, and the store is not created', async () => {
    const res = await createStore(owner, { origin: EVIL });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(REFUSED);
    expect(await storeNames()).toEqual([]);
  });

  it('refuses what the browser itself calls cross-site, whatever Origin says', async () => {
    // the browser's own assertion comes first: a matching Origin does not undo it
    const headers: Record<string, string>[] = [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'cross-site', origin: OWN }];
    for (const h of headers) {
      const res = await createStore(owner, h);
      expect(res.status, JSON.stringify(h)).toBe(403);
      expect(await res.json(), JSON.stringify(h)).toEqual(REFUSED);
    }
    expect(await storeNames()).toEqual([]);
  });

  it('refuses a request from a sibling site: same-site, but another Origin', async () => {
    // the case the Lax cookie does not cover — a subdomain's page is same-site
    const res = await createStore(owner, { 'sec-fetch-site': 'same-site', origin: 'https://shop.item.place' });
    expect(res.status).toBe(403);
    expect(await storeNames()).toEqual([]);
  });

  it('refuses an Origin it cannot read: "null" says nothing about where a request is from', async () => {
    const res = await createStore(owner, { origin: 'null' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(REFUSED);
  });

  it('refuses every mutating method, and leaves the store as it was', async () => {
    const { store, floorId } = await makeStore(owner, 'Original Mart');
    const evil = { origin: EVIL };
    const calls = [
      ['PATCH', `/api/stores/${store.id}`, { name: 'Hacked Mart' }],
      ['PUT', `/api/floors/${floorId}/elements`, { elements: [{ id: 'wall-1', type: 'wall', label: '', shape: 'rect', geometry: { x: 0, y: 0, w: 4, h: 0.4 } }] }],
      ['DELETE', `/api/stores/${store.id}`, null],
    ] as const;
    for (const [method, path, body] of calls) {
      const res = await owner.fetch(path, { method, headers: { ...JSONH, ...evil }, body: body && JSON.stringify(body) });
      expect(res.status, method).toBe(403);
      expect(await res.json(), method).toEqual(REFUSED);
    }
    expect(await storeNames()).toEqual(['Original Mart']);
    expect(await rows(api.env, 'SELECT id FROM map_elements')).toEqual([]);
  });

  it('lets the site itself through: its own origin creates the store', async () => {
    const res = await createStore(owner, { origin: OWN, 'sec-fetch-site': 'same-origin' });
    expect(res.status).toBe(201);
    expect(await storeNames()).toEqual(['Corner Mart']);
  });

  it('trusts the browser over the request URL: same-origin passes an Origin that does not match', async () => {
    // a proxy or dev server in front can make the two differ
    const behind = await createStore(owner, { origin: 'https://behind.example', 'sec-fetch-site': 'same-origin' });
    expect(behind.status).toBe(201);
    // "null" is what a browser sends for the site's own request from a no-referrer page
    const unsaid = await createStore(owner, { origin: 'null', 'sec-fetch-site': 'same-origin' });
    expect(unsaid.status).toBe(201);
  });

  it('accepts the configured public origin too, and nothing else', async () => {
    api.close();
    api = await startApi({ PUBLIC_BASE_URL: SITE });
    owner = await api.signIn('owner');
    expect((await createStore(owner, { origin: SITE })).status).toBe(201);
    // the request's own origin is still the site
    expect((await createStore(owner, { origin: OWN, 'sec-fetch-site': 'same-origin' })).status).toBe(201);
    // the same host on another port is another origin
    const res = await createStore(owner, { origin: 'https://item.place:8443' });
    expect(res.status).toBe(403);
    expect(await storeNames()).toEqual(['Corner Mart', 'Corner Mart']);
  });

  it('lets a request carrying neither header through: it is not from a browser', async () => {
    const carrying: Record<string, string>[] = [{}, { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'none' }];
    for (const headers of carrying) {
      const res = await createStore(owner, headers);
      expect(res.status, JSON.stringify(headers)).toBe(201);
    }
  });

  it('does not look at a read request', async () => {
    const res = await owner.fetch('/api/stores/mine', { headers: { origin: EVIL, 'sec-fetch-site': 'cross-site' } });
    expect(res.status).toBe(200);
  });

  it('leaves the routes that carry no session to the checks of their own', async () => {
    // a webhook is verified by its signature, the v1 API by its key
    api.close();
    api = await startApi({ STRIPE_WEBHOOK_SECRET: 'whsec_test' });
    const from = { origin: EVIL, 'sec-fetch-site': 'cross-site' };
    const webhook = await api.anon.fetch('/api/webhooks/stripe', { method: 'POST', headers: { ...JSONH, ...from }, body: '{}' });
    expect(webhook.status).toBe(401);
    expect(await webhook.json()).toMatchObject({ error: 'Invalid Stripe signature' });
    const v1 = await api.anon.fetch('/api/v1/stock/set', { method: 'POST', headers: { ...JSONH, ...from }, body: '{}' });
    expect(v1.status).toBe(401);
    expect(await v1.json()).toMatchObject({ error: expect.stringContaining('API key') });
  });
});
