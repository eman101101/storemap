/**
 * The gate of every router, over the real app (in process). The contract is a
 * table of statuses: a request without a session is 401; a caller without
 * access gets the 404 that a missing row gets; and what is public stays
 * public even though it shares the `/api` mount with routers that are not.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { startApi, makeStore, addMember, noNetwork, fakeBucket, JSONH, type Api, type Caller } from './helpers/api';
import { AVIF, JPEG, LINE_ART, LINE_ART_BYTES, NOT_LINE_ART_BYTES, REFUSED } from './helpers/images';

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

const call = (who: Caller, method: string, path: string, body?: unknown) =>
  who.fetch(path, { method, headers: JSONH, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });

/** The response as `{ status, body }`. */
const outcome = async (who: Caller, method: string, path: string, body?: unknown) => {
  const res = await call(who, method, path, body);
  const text = await res.text();
  return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
};

describe('what is public stays public', () => {
  it('answers the shopper and sign-in routes to a request with no session', async () => {
    expect((await api.anon.fetch('/api/public/stores')).status).toBe(200);
    expect(await outcome(api.anon, 'GET', '/api/public/stores/no-such-slug')).toEqual({ status: 404, body: { error: 'Store not found' } });
    expect((await api.anon.json('/api/auth/me')).user).toBeNull();
    expect(await outcome(api.anon, 'GET', '/api/public/geocode')).toEqual({ status: 400, body: { error: 'Enter a place to search' } });
    // the invitation a new member opens from their email needs no session…
    expect(await outcome(api.anon, 'GET', '/api/invitations/not-a-token')).toEqual({
      status: 404,
      body: { error: 'This invitation is invalid or has expired.' },
    });
    // …while accepting it does
    expect(await outcome(api.anon, 'POST', '/api/invitations/not-a-token/accept', {})).toEqual({ status: 401, body: { error: 'Authentication required' } });
    // and so does filing a report as a signed-in shopper (the check is on that route)
    expect(await outcome(api.anon, 'POST', '/api/public/stores/any/reports', { productId: 'p' })).toEqual({ status: 401, body: { error: 'Authentication required' } });
    expect(await outcome(api.anon, 'POST', '/api/auth/plan/checkout', {})).toEqual({ status: 401, body: { error: 'Authentication required' } });
  });
});

describe('members and invitations', () => {
  it('shows the list to a viewer, and the rest to a manager — or the owner alone', async () => {
    const { store } = await makeStore(owner);
    const stranger = await api.signIn('stranger');
    const viewer = await api.signIn('viewer');
    const manager = await api.signIn('manager');
    await addMember(api.env, store.id, 'viewer', 'viewer');
    await addMember(api.env, store.id, 'manager', 'manager');

    expect(await outcome(api.anon, 'GET', `/api/stores/${store.id}/members`)).toEqual({ status: 401, body: { error: 'Authentication required' } });
    expect(await outcome(stranger, 'GET', `/api/stores/${store.id}/members`)).toEqual({ status: 404, body: { error: 'Store not found' } });
    expect(await outcome(viewer, 'GET', `/api/stores/${store.id}/members`)).toMatchObject({ status: 200, body: { role: 'viewer' } });

    const invite = { email: 'new@example.com', role: 'stock' };
    expect(await outcome(viewer, 'POST', `/api/stores/${store.id}/members/invite`, invite)).toEqual({ status: 404, body: { error: 'Store not found' } });
    const sent = await outcome(manager, 'POST', `/api/stores/${store.id}/members/invite`, invite);
    expect(sent.status).toBe(201);
    expect(sent.body.inviteUrl).toMatch(/^http:\/\/map\.example\/invite\//);
    // the two refusals that are a 403 on purpose: these callers may use the route
    expect(await outcome(manager, 'POST', `/api/stores/${store.id}/members/invite`, { ...invite, role: 'manager' })).toEqual({
      status: 403,
      body: { error: 'Only the owner can invite managers' },
    });
    expect(await outcome(manager, 'PATCH', `/api/stores/${store.id}/members/viewer`, { role: 'stock' })).toEqual({
      status: 404,
      body: { error: 'Store not found' },
    });
    expect((await outcome(owner, 'PATCH', `/api/stores/${store.id}/members/viewer`, { role: 'stock' })).status).toBe(200);
    expect(await outcome(manager, 'DELETE', `/api/stores/${store.id}/members/manager`)).toEqual({
      status: 403,
      body: { error: 'Only the owner can remove managers' },
    });
    expect((await outcome(owner, 'DELETE', `/api/stores/${store.id}/members/manager`)).status).toBe(200);
  });

  it('accepts an invitation as the account it was sent to, and nobody else', async () => {
    const { store } = await makeStore(owner);
    const token = (await owner.post(`/api/stores/${store.id}/members/invite`, { email: 'joiner@example.com', role: 'stock' })).inviteUrl.split('/').pop();
    const joiner = await api.signIn('joiner', 'joiner@example.com');
    const other = await api.signIn('other');
    expect(await outcome(other, 'POST', `/api/invitations/${token}/accept`, {})).toEqual({
      status: 403,
      body: { error: 'This invitation was sent to joiner@example.com — sign in with that account.' },
    });
    expect(await outcome(joiner, 'POST', `/api/invitations/${token}/accept`, {})).toEqual({ status: 200, body: { storeId: store.id, role: 'stock' } });
    expect((await outcome(joiner, 'GET', `/api/stores/${store.id}/members`)).body.role).toBe('stock');
  });
});

describe('store features (analytics, Shopify, the directory, reports)', () => {
  it('are a manager’s: anyone else gets the 404 of a store that is not theirs', async () => {
    const { store } = await makeStore(owner);
    const stranger = await api.signIn('stranger');
    const viewer = await api.signIn('viewer');
    const manager = await api.signIn('manager');
    await addMember(api.env, store.id, 'viewer', 'viewer');
    await addMember(api.env, store.id, 'manager', 'manager');
    const gated: [string, string, unknown][] = [
      ['GET', `/api/stores/${store.id}/analytics/search`, undefined],
      ['GET', `/api/stores/${store.id}/integrations/shopify`, undefined],
      ['POST', `/api/stores/${store.id}/integrations/shopify/sync`, {}],
      ['DELETE', `/api/stores/${store.id}/integrations/shopify`, undefined],
      ['POST', `/api/stores/${store.id}/verify/token`, {}],
      ['POST', `/api/stores/${store.id}/verify`, {}],
      ['DELETE', `/api/stores/${store.id}/directory`, undefined],
      ['GET', `/api/stores/${store.id}/reports`, undefined],
    ];
    for (const [method, path, body] of gated) {
      const noSession = await outcome(api.anon, method, path, body);
      expect(noSession, `${method} ${path}`).toEqual({ status: 401, body: { error: 'Authentication required' } });
      for (const who of [stranger, viewer]) {
        expect(await outcome(who, method, path, body), `${method} ${path}`).toEqual({ status: 404, body: { error: 'Store not found' } });
      }
    }
    expect(await outcome(manager, 'GET', `/api/stores/${store.id}/analytics/search`)).toMatchObject({ status: 200, body: { totalSearches: 0 } });
    expect(await outcome(manager, 'GET', `/api/stores/${store.id}/integrations/shopify`)).toEqual({ status: 200, body: { connected: false } });
    expect(await outcome(manager, 'GET', `/api/stores/${store.id}/reports`)).toEqual({ status: 200, body: { reports: [] } });
    expect(await outcome(manager, 'POST', `/api/stores/${store.id}/integrations/shopify/sync`, {})).toEqual({ status: 400, body: { error: 'Shopify is not connected' } });
    expect(await outcome(manager, 'POST', `/api/stores/${store.id}/verify`, {})).toEqual({ status: 400, body: { error: 'Get a verification token first' } });
  });

  it('lets the owner resolve a report a shopper filed; the report id alone reaches nobody', async () => {
    const { store } = await makeStore(owner);
    const { product } = await owner.post(`/api/stores/${store.id}/products`, { name: 'Milk' });
    await owner.patch(`/api/stores/${store.id}`, { is_public: true });
    const shopper = await api.signIn('shopper');
    const filed = await shopper.post(`/api/public/stores/${store.slug}/reports`, { productId: product.id, note: 'It is on B3' });
    expect(filed.report.status).toBe('open');
    expect(await outcome(api.anon, 'PATCH', `/api/reports/${filed.report.id}`, { status: 'resolved' })).toEqual({
      status: 401,
      body: { error: 'Authentication required' },
    });
    // the report is there; the store it belongs to is not the shopper's to manage
    expect(await outcome(shopper, 'PATCH', `/api/reports/${filed.report.id}`, { status: 'resolved' })).toEqual({ status: 404, body: { error: 'Store not found' } });
    expect(await outcome(owner, 'PATCH', '/api/reports/no-such-report', { status: 'resolved' })).toEqual({ status: 404, body: { error: 'Report not found' } });
    expect(await outcome(owner, 'PATCH', `/api/reports/${filed.report.id}`, { status: 'nonsense' })).toEqual({
      status: 400,
      body: { error: 'status must be resolved or dismissed' },
    });
    expect(await outcome(owner, 'PATCH', `/api/reports/${filed.report.id}`, { status: 'resolved' })).toMatchObject({ status: 200, body: { report: { status: 'resolved' } } });
  });
});

describe('stock, API keys and CSV', () => {
  it('gives stock to everyone but Layout, and the keys to the same people', async () => {
    const { store } = await makeStore(owner);
    const layout = await api.signIn('layout');
    const stock = await api.signIn('stock');
    await addMember(api.env, store.id, 'layout', 'layout');
    await addMember(api.env, store.id, 'stock', 'stock');
    for (const [method, path, body] of [
      ['GET', `/api/stores/${store.id}/stock`, undefined],
      ['POST', `/api/stores/${store.id}/stock/adjust`, { product_id: 'nope', delta: 1 }],
      ['POST', `/api/stores/${store.id}/stock/set`, { product_id: 'nope', quantity: 1 }],
      ['GET', `/api/stores/${store.id}/keys`, undefined],
      ['POST', `/api/stores/${store.id}/keys`, {}],
    ] as const) {
      expect(await outcome(api.anon, method, path, body), `${method} ${path}`).toEqual({ status: 401, body: { error: 'Authentication required' } });
      expect(await outcome(layout, method, path, body), `${method} ${path}`).toEqual({ status: 404, body: { error: 'Store not found' } });
    }
    expect(await outcome(stock, 'GET', `/api/stores/${store.id}/stock`)).toEqual({ status: 200, body: { stock: [], movements: [] } });
    // a product the store does not have is "not there" (404), as it is on every route that names one; a field that is not a number is the request's fault (400)
    expect(await outcome(stock, 'POST', `/api/stores/${store.id}/stock/adjust`, { product_id: 'nope', delta: 1 })).toEqual({
      status: 404,
      body: { error: 'Product not found' },
    });
    expect(await outcome(stock, 'POST', `/api/stores/${store.id}/stock/adjust`, { delta: 'a lot' })).toEqual({ status: 400, body: { error: 'delta must be a number' } });

    const made = await outcome(stock, 'POST', `/api/stores/${store.id}/keys`, { name: 'Till' });
    expect(made.status).toBe(201);
    expect(made.body.api_key).toMatch(/^skm_/);
    // revoking is the owner's alone — by the key's own store. (The route is
    // /stores/keys/:id: the stock router is what is mounted at /api/stores.)
    expect(await outcome(stock, 'DELETE', `/api/stores/keys/${made.body.key.id}`)).toEqual({ status: 404, body: { error: 'Key not found' } });
    expect((await outcome(owner, 'DELETE', `/api/stores/keys/${made.body.key.id}`)).status).toBe(200);

    // The CSV routes are gated by rank, not by the catalogue capability: Layout
    // outranks Stock and may use them (as it always could).
    expect(await outcome(layout, 'POST', `/api/stores/${store.id}/integrations/csv`, { csv: 'name,sku\nPeas,PEA' })).toEqual({ status: 200, body: { imported: 1, total: 1, errors: [], errors_more: 0 } });
    const anonymous = { status: 401, body: { error: 'Authentication required' } };
    expect(await outcome(api.anon, 'POST', `/api/stores/${store.id}/integrations/csv`, { csv: 'name,sku' })).toEqual(anonymous);
    expect(await outcome(api.anon, 'GET', `/api/stores/${store.id}/catalog.csv`)).toEqual(anonymous);
    expect(await outcome(stock, 'POST', `/api/stores/${store.id}/integrations/csv`, { csv: 'name,sku,quantity\nBeans,ABC,10\nBread,BRD' })).toEqual({
      status: 200,
      body: { imported: 2, total: 2, errors: [], errors_more: 0 },
    });
    expect(await outcome(stock, 'POST', `/api/stores/${store.id}/integrations/csv`, { csv: 'name,sku' })).toEqual({
      status: 400,
      body: { error: 'No rows found in CSV (need a header row with name/sku columns)' },
    });
    const sheet = await stock.fetch(`/api/stores/${store.id}/catalog.csv`);
    expect(sheet.status).toBe(200);
    expect(sheet.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(sheet.headers.get('content-disposition')).toMatch(/^attachment; filename=".*-catalog.csv"$/);
    // the last three columns: the low-stock line, the supplier and the cost — blank where an item has none
    expect(await sheet.text()).toBe('name,brand,sku,barcode,price,category,quantity,minimum,supplier,cost\r\nBeans,,ABC,,,,10,,,\r\nBread,,BRD,,,,,,,\r\nPeas,,PEA,,,,,,,'); // joined by CRLF, none at the end
  });

  it('opens the v1 API to its key alone, and explains a product it cannot find', async () => {
    const { store } = await makeStore(owner);
    const { api_key: key } = await owner.post(`/api/stores/${store.id}/keys`, {});
    const keyHeaders = { authorization: `Bearer ${key}` };

    const refused = await api.anon.fetch('/api/v1/store');
    expect(refused.status).toBe(401);
    expect(refused.headers.get('www-authenticate')).toBe('Bearer realm="stocktrack-v1"');
    expect(await refused.json()).toEqual({ error: 'A valid API key is required (Authorization: Bearer skm_…)' });
    expect((await api.anon.fetch('/api/v1/store', { headers: keyHeaders })).status).toBe(200);

    // a product the store does not have is not there; a call that names no product at all is told what to pass
    const unknown = await api.anon.fetch('/api/v1/stock/adjust', { method: 'POST', headers: { ...JSONH, ...keyHeaders }, body: JSON.stringify({ sku: 'nope', delta: 1 }) });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: 'Unknown product: no product of this store has that product_id, sku or barcode' });
    const nameless = await api.anon.fetch('/api/v1/stock/adjust', { method: 'POST', headers: { ...JSONH, ...keyHeaders }, body: JSON.stringify({ delta: 1 }) });
    expect(nameless.status).toBe(400);
    expect(await nameless.json()).toEqual({ error: 'Unknown product: pass product_id, sku or barcode' });
    expect(await (await api.anon.fetch('/api/v1/products', { method: 'POST', headers: keyHeaders, body: 'not json' })).json()).toEqual({ error: 'JSON body required' });
  });
});

describe('uploads', () => {
  it('need a session, a store the caller may edit, and a real image', async () => {
    const media = fakeBucket();
    (api.env as { MEDIA: unknown }).MEDIA = media.bucket;
    const { store } = await makeStore(owner);
    const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'));
    const png = { 'content-type': 'image/png' };

    expect((await api.anon.fetch('/api/uploads', { method: 'POST', headers: png, body: PNG as unknown as BodyInit })).status).toBe(401);
    expect(await outcome(owner, 'POST', '/api/uploads?store=nope', 'x')).toEqual({ status: 404, body: { error: 'Store not found' } });
    const missing = await owner.fetch('/api/uploads', { method: 'POST', headers: png, body: PNG as unknown as BodyInit });
    expect(missing.status).toBe(400);
    expect((await missing.json() as { error: string }).error).toBe('Missing field: store');

    const stored = await owner.fetch(`/api/uploads?store=${store.id}`, { method: 'POST', headers: png, body: PNG as unknown as BodyInit });
    expect(stored.status).toBe(201);
    const { url } = (await stored.json()) as { url: string };
    expect(url).toMatch(/^\/uploads\/[0-9a-f-]+\.png$/);
    expect(media.put).toEqual([`uploads/${url.split('/').pop()}`]);
  });

  it('takes an AVIF and SVG line art as images of their own, and serves each back as itself', async () => {
    const media = fakeBucket();
    (api.env as { MEDIA: unknown }).MEDIA = media.bucket;
    const { store } = await makeStore(owner);
    /** An upload's answer: the stored url, or the reason it was refused. */
    type Answer = { status: number; body: { url: string; error?: string } };
    const upload = async (bytes: Uint8Array, type: string): Promise<Answer> => {
      const res = await owner.fetch(`/api/uploads?store=${store.id}`, { method: 'POST', headers: { 'content-type': type }, body: bytes as unknown as BodyInit });
      return { status: res.status, body: (await res.json()) as Answer['body'] };
    };

    const avif = await upload(AVIF, 'image/avif');
    expect(avif.status).toBe(201);
    expect(avif.body.url).toMatch(/^\/uploads\/[0-9a-f-]+\.avif$/);
    const avifBack = await api.anon.fetch(avif.body.url);
    expect(avifBack.status).toBe(200);
    expect(avifBack.headers.get('content-type')).toBe('image/avif');
    expect(avifBack.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(new Uint8Array(await avifBack.arrayBuffer())).toEqual(AVIF);

    const art = await upload(LINE_ART_BYTES, 'image/svg+xml');
    expect(art.status).toBe(201);
    expect(art.body.url).toMatch(/^\/uploads\/[0-9a-f-]+\.svg$/);
    const artBack = await api.anon.fetch(art.body.url);
    expect(artBack.status).toBe(200);
    expect(artBack.headers.get('content-type')).toBe('image/svg+xml');
    // an SVG is served inert, on top of the gate: it may run nowhere, not even as a document of its own
    expect(artBack.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(artBack.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await artBack.text()).toBe(LINE_ART);

    // a JPEG is an image, but not the AVIF it was declared to be
    expect(await upload(JPEG, 'image/avif')).toEqual({ status: 400, body: { error: REFUSED.mismatch } });
    // an SVG that is not line art is refused for what it holds, with a reason of its own
    expect(await upload(NOT_LINE_ART_BYTES, 'image/svg+xml')).toEqual({ status: 400, body: { error: REFUSED.svg } });
    expect(await upload(NOT_LINE_ART_BYTES, 'image/png')).toEqual({ status: 400, body: { error: REFUSED.mismatch } });
    expect(await upload(AVIF, 'image/heic')).toEqual({ status: 400, body: { error: REFUSED.types } });
    // only the two were kept
    expect(media.put.map((key) => key.slice(key.lastIndexOf('.')))).toEqual(['.avif', '.svg']);
  });
});
