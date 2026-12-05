/**
 * The Worker end to end, on the runtime it deploys to: real D1, real R2,
 * real HTTP through wrangler's test harness. The routes are exercised the way
 * the SPA exercises them, and the account rows are inspected where a bug would
 * hide (the session table, the photo meter).
 */
// @ts-expect-error — Node's http types are not in the worker's tsconfig; tests run under Node
import http from 'node:http';
// @ts-expect-error — Node's crypto types are not in the worker's tsconfig; tests run under Node
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type SignedIn, type TestServer } from '../harness';
import { FREE_PHOTO_BYTES, PLAN_PHOTO_BYTES } from '../../src/photos';
import { saveIntegration, removeIntegration } from '../../src/shopify';
import { AVIF, JPEG, LINE_ART_BYTES, NOT_LINE_ART_BYTES, REFUSED } from '../helpers/images';

/** A 1×1 PNG. */
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'));
const JSONH = { 'content-type': 'application/json' };

let server: TestServer;
let owner: SignedIn;
let stranger: SignedIn;

const userRowOn = (srv: TestServer, id: string) =>
  srv.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first() as Promise<Record<string, any>>;
const userRow = (id: string) => userRowOn(server, id);
const sessionsOf = async (id: string) =>
  (await server.env.DB.prepare('SELECT id FROM sessions WHERE user_id = ?').bind(id).all()).results;

/** A store with one floor, two shelves and an entrance, as the editor would save it. */
async function makeStore(who: SignedIn, name = 'Harness Mart') {
  const { store } = await who.json('/api/stores', { method: 'POST', headers: JSONH, body: JSON.stringify({ name }) });
  const full = await who.json(`/api/stores/${store.id}/full`);
  const el = (type: string, geometry: unknown, label = '') => ({
    id: crypto.randomUUID(), type, label, geometry,
    shape: geometry && !Array.isArray(geometry) && 'w' in (geometry as object) ? 'rect' : Array.isArray(geometry) ? 'polyline' : 'point',
  });
  const saved = await who.fetch(`/api/floors/${full.floors[0].id}/elements`, {
    method: 'PUT', headers: JSONH,
    body: JSON.stringify({ elements: [
      el('wall', { x: 0, y: 0, w: 40, h: 0.4, rot: 0 }),
      el('shelf', { x: 5, y: 6, w: 20, h: 1, rot: 0 }, 'Aisle 1'),
      el('entrance', { x: 20, y: 19 }),
    ] }),
  });
  expect(saved.status).toBe(200);
  await who.fetch(`/api/stores/${store.id}`, { method: 'PATCH', headers: JSONH, body: JSON.stringify({ is_public: true }) });
  return { store, floorId: full.floors[0].id as string };
}

beforeAll(async () => {
  server = await startServer();
  owner = await server.signIn('owner@example.com', 'Owner');
  stranger = await server.signIn('stranger@example.com', 'Stranger');
}, 120_000);
afterAll(async () => { await server?.close(); });

describe('the service', () => {
  it('answers its health check and hardens every response', async () => {
    const res = await server.fetch('/api/health');
    expect(res.status).toBe(200);
    expect(JSON.parse(await res.text())).toMatchObject({ ok: true, runtime: 'cloudflare-workers' });
    for (const header of ['x-content-type-options', 'referrer-policy', 'x-frame-options']) expect(res.headers.get(header)).toBeTruthy();
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('serves the built SPA, with deep links falling back to it', async () => {
    for (const p of ['/', '/dashboard', '/s/nowhere-yet']) {
      const res = await fetch(server.origin + p);
      expect(res.status, p).toBe(200);
      expect(await res.text(), p).toContain('<div id="root">');
    }
  });
});

describe('sign-in and sessions', () => {
  it('is Hanko only: there is no local login to call', async () => {
    for (const route of ['dev-login', 'demo-login']) {
      const res = await server.fetch(`/api/auth/${route}`, { method: 'POST', headers: JSONH, body: JSON.stringify({ email: 'anyone@example.com' }) });
      expect(res.status, route).toBe(404);
    }
    const me = await server.json('/api/auth/me');
    expect(me.user).toBeNull();
    expect(me.providers).toEqual({ hanko: false, hankoApiUrl: '', photoPlan: { available: false, priceCents: 200, gb: 10 } });
  });

  it('a session is a row: logging out ends it for good and leaves other sessions alone', async () => {
    const second = await server.signIn('owner@example.com');
    expect(await sessionsOf(owner.user.id)).toHaveLength(2);

    expect((await owner.fetch('/api/auth/me')).status).toBe(200);
    expect((await second.json('/api/auth/me')).user.id).toBe(owner.user.id);

    const out = await owner.fetch('/api/auth/logout', { method: 'POST' });
    expect(out.status).toBe(200);
    // …and tells the browser to drop the cookie, scoped as it was set (whatever order the attributes come in)
    const dropped = (out.headers.get('set-cookie') ?? '').split(';').map((part) => part.trim().toLowerCase());
    expect(dropped.sort()).toEqual(['st_session=', 'max-age=0', 'path=/', 'httponly', 'secure', 'samesite=lax'].sort());
    expect(await sessionsOf(owner.user.id)).toHaveLength(1);
    // the old cookie is signed and unexpired — and worthless: its row is gone
    expect((await owner.json('/api/auth/me')).user).toBeNull();
    expect((await second.json('/api/auth/me')).user.id).toBe(owner.user.id);

    await second.fetch('/api/auth/logout', { method: 'POST', headers: JSONH, body: JSON.stringify({ everywhere: true }) });
    expect(await sessionsOf(owner.user.id)).toHaveLength(0);
    // the later suites need a signed-in owner: the same account, a new session
    owner = await server.signIn('owner@example.com', 'Owner');
  });

  it('the hourly job drops expired sessions and keeps live ones', async () => {
    const live = await server.signIn('owner@example.com');
    await server.env.DB.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, 1, 1)').bind('expired-1', owner.user.id).run();
    await server.worker.scheduled({ cron: '0 * * * *', scheduledTime: new Date() });
    const left = await sessionsOf(owner.user.id);
    expect(left).toHaveLength(2); // the owner's own, and the one made for this test
    expect((await live.json('/api/auth/me')).user.id).toBe(owner.user.id);
  });
});

describe('stores, maps and the catalogue', () => {
  let storeId = '';
  let floorId = '';
  let productId = '';
  let slug = '';

  it('creates a store for its owner, and nobody else can see or change it', async () => {
    const made = await makeStore(owner);
    storeId = made.store.id;
    floorId = made.floorId;
    slug = made.store.slug;
    const mine = await owner.json('/api/stores/mine');
    expect(mine.stores.map((s: { id: string }) => s.id)).toContain(storeId);
    expect((await stranger.json('/api/stores/mine')).stores.map((s: { id: string }) => s.id)).not.toContain(storeId);

    expect((await stranger.fetch(`/api/stores/${storeId}/full`)).status).toBe(404);
    expect((await stranger.fetch(`/api/stores/${storeId}`, { method: 'PATCH', headers: JSONH, body: JSON.stringify({ name: 'Taken' }) })).status).toBe(404);
    expect((await owner.json(`/api/stores/${storeId}/full`)).store.name).toBe('Harness Mart');
  });

  it('saves map elements in bulk and refuses geometry that is not valid', async () => {
    const ok = await owner.fetch(`/api/floors/${floorId}/elements`, {
      method: 'PUT', headers: JSONH,
      body: JSON.stringify({ elements: [
        { id: crypto.randomUUID(), type: 'shelf', shape: 'rect', geometry: { x: 1, y: 1, w: 4, h: 0.6, rot: 0 }, label: 'A' },
        { id: crypto.randomUUID(), type: 'entrance', shape: 'point', geometry: { x: 2, y: 2 } },
      ] }),
    });
    expect(ok.status).toBe(200);
    const bad = await owner.fetch(`/api/floors/${floorId}/elements`, {
      method: 'PUT', headers: JSONH,
      body: JSON.stringify({ elements: [{ id: crypto.randomUUID(), type: 'shelf', shape: 'rect', geometry: { x: 'a', y: 1, w: -4, h: 0.6 }, label: 'X' }] }),
    });
    expect(bad.status).toBe(400);
    const full = await owner.json(`/api/stores/${storeId}/full`);
    expect(full.elements).toHaveLength(2);
  });

  it('adds products and pins, and publishes one payload for shoppers', async () => {
    const { category } = await owner.json(`/api/stores/${storeId}/categories`, { method: 'POST', headers: JSONH, body: JSON.stringify({ name: 'Snacks', color: '#d4a017' }) });
    const { product } = await owner.json(`/api/stores/${storeId}/products`, {
      method: 'POST', headers: JSONH, body: JSON.stringify({ name: 'Choc Bar', category_id: category.id, price: 2.5 }),
    });
    productId = product.id;
    const pinned = await owner.fetch(`/api/products/${productId}/locations`, {
      method: 'POST', headers: JSONH, body: JSON.stringify({ floor_id: floorId, x: 6, y: 6 }),
    });
    expect(pinned.status).toBe(201); // a new pin

    const pub = await server.json(`/api/public/stores/${slug}`);
    expect(pub.store.id).toBe(storeId);
    expect(pub.products.map((p: { name: string }) => p.name)).toEqual(['Choc Bar']);
    expect(pub.locations).toHaveLength(1);
    // the photo-metering ledger is internal
    expect(pub.products[0]).not.toHaveProperty('image_paid_by');

    const beacon = await server.fetch(`/api/public/stores/${slug}/search/events`, {
      method: 'POST', headers: JSONH, body: JSON.stringify({ q: 'choc', hits: 1 }),
    });
    expect([200, 204]).toContain(beacon.status); // a beacon: no body to wait for
    const analytics = await owner.json(`/api/stores/${storeId}/analytics/search?days=30`);
    expect(JSON.stringify(analytics)).toContain('choc');
  });

  it('product photos are metered: charged on upload, swapped on replace, returned on remove', async () => {
    const meter = async () => {
      const u = await userRow(owner.user.id);
      return { used: u.photo_bytes_used, quota: u.photo_bytes_quota };
    };
    expect(await meter()).toEqual({ used: 0, quota: FREE_PHOTO_BYTES });

    const upload = (bytes: Uint8Array, type = 'image/png') =>
      owner.fetch(`/api/products/${productId}/image`, { method: 'POST', headers: { 'content-type': type }, body: bytes as unknown as BodyInit });

    // only a real image of the claimed type is stored
    expect((await upload(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]))).status).toBe(400);
    expect((await upload(PNG, 'image/jpeg')).status).toBe(400);
    expect(await meter()).toEqual({ used: 0, quota: FREE_PHOTO_BYTES });

    const first = await upload(PNG);
    expect(first.status).toBe(200);
    expect((JSON.parse(await first.text())).photo_bytes_used).toBe(PNG.length);
    const second = await upload(PNG);
    expect((JSON.parse(await second.text())).photo_bytes_used).toBe(PNG.length); // a replace swaps, it does not add
    expect(await meter()).toEqual({ used: PNG.length, quota: FREE_PHOTO_BYTES });
    const stored = await server.env.MEDIA.list({ prefix: 'uploads/' });
    expect(stored.objects.length).toBe(1);

    const removed = await owner.fetch(`/api/products/${productId}/image`, { method: 'DELETE' });
    expect((JSON.parse(await removed.text())).photo_bytes_used).toBe(0);
    expect(await meter()).toEqual({ used: 0, quota: FREE_PHOTO_BYTES });
  });

  it('a photo that does not fit is refused and nothing is charged', async () => {
    await server.env.DB.prepare('UPDATE users SET photo_bytes_quota = 40 WHERE id = ?').bind(owner.user.id).run();
    const res = await owner.fetch(`/api/products/${productId}/image`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: PNG as unknown as BodyInit });
    expect(res.status).toBe(402);
    const body = JSON.parse(await res.text());
    expect(body.upgrade).toBe(true);
    expect(body.photo_bytes_used).toBe(0);
    await server.env.DB.prepare('UPDATE users SET photo_bytes_quota = ? WHERE id = ?').bind(FREE_PHOTO_BYTES, owner.user.id).run();
  });

  it('a crop is cut from a photo, so it needs one', async () => {
    const crop = () => owner.fetch(`/api/products/${productId}/image-crop`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: PNG as unknown as BodyInit });
    expect((await crop()).status).toBe(400);
    await owner.fetch(`/api/products/${productId}/image`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: PNG as unknown as BodyInit });
    expect((await crop()).status).toBe(200);
    // the crop is not metered
    expect((await userRow(owner.user.id)).photo_bytes_used).toBe(PNG.length);
  });

  it('deleting the product gives its photo back', async () => {
    expect((await userRow(owner.user.id)).photo_bytes_used).toBe(PNG.length);
    expect((await owner.fetch(`/api/products/${productId}`, { method: 'DELETE' })).status).toBe(200);
    expect((await userRow(owner.user.id)).photo_bytes_used).toBe(0);
  });

  it('a bundle import stores only real images and meters the product photos it brings', async () => {
    const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
    const bundle = {
      format: 'storemap.export/1', version: 1,
      store: { name: 'Imported Mart' },
      floors: [{ name: 'Ground', level: 0, width_m: 20, height_m: 10 }],
      categories: [{ name: 'Snacks', color: '#112233' }],
      products: [
        { name: 'With photo', category: 0, image_url: '/uploads/a.png' },
        { name: 'Fake photo', category: 0, image_url: '/uploads/b.png' },
        { name: 'No photo', category: 0 },
      ],
      locations: [], stock: [],
      media: [
        { path: '/uploads/a.png', ext: '.png', data: b64(PNG) },
        { path: '/uploads/b.png', ext: '.png', data: b64(Uint8Array.from(Buffer.from('<script>alert(1)</script>xxxx'))) },
      ],
    };
    const res = await stranger.fetch('/api/stores/import', { method: 'POST', headers: JSONH, body: JSON.stringify(bundle) });
    expect(res.status).toBe(201);
    const { store } = JSON.parse(await res.text());
    const products = (await server.env.DB.prepare('SELECT name, image_url, image_bytes, image_paid_by FROM products WHERE store_id = ? ORDER BY name').bind(store.id).all()).results as Record<string, any>[];
    expect(products.find((p) => p.name === 'Fake photo')!.image_url).toBe(''); // not an image: never stored
    expect(products.find((p) => p.name === 'No photo')!.image_url).toBe('');
    const withPhoto = products.find((p) => p.name === 'With photo')!;
    expect(withPhoto.image_url).toMatch(/^\/uploads\/.+\.png$/);
    expect(withPhoto).toMatchObject({ image_bytes: PNG.length, image_paid_by: stranger.user.id });
    const meter = await userRow(stranger.user.id);
    expect(meter.photo_bytes_used).toBe(PNG.length);

    // more photos than the account has room for: refused before anything is written
    await server.env.DB.prepare('UPDATE users SET photo_bytes_quota = ? WHERE id = ?').bind(PNG.length, stranger.user.id).run();
    const tooBig = await stranger.fetch('/api/stores/import', { method: 'POST', headers: JSONH, body: JSON.stringify({ ...bundle, store: { name: 'Too big' } }) });
    expect(tooBig.status).toBe(402);
    expect((JSON.parse(await tooBig.text())).upgrade).toBe(true);
    const count = (await server.env.DB.prepare('SELECT COUNT(*) AS n FROM stores').first()) as { n: number };
    expect(count.n).toBe(2); // Harness Mart + Imported Mart
    await server.env.DB.prepare('UPDATE users SET photo_bytes_quota = ? WHERE id = ?').bind(FREE_PHOTO_BYTES, stranger.user.id).run();
  });

  it('deleting a store gives its photos back and takes its products with it', async () => {
    const imported = (await server.env.DB.prepare("SELECT id FROM stores WHERE name = 'Imported Mart'").first()) as { id: string };
    expect((await userRow(stranger.user.id)).photo_bytes_used).toBe(PNG.length);
    expect((await stranger.fetch(`/api/stores/${imported.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await userRow(stranger.user.id)).photo_bytes_used).toBe(0);
  });

  // Last of the catalogue: it leaves objects in the bucket that the tests above count their way to.
  it('takes an AVIF and SVG line art as uploads, and serves each back as itself; an SVG that is not line art is refused', async () => {
    const upload = (bytes: Uint8Array, type: string) =>
      owner.fetch(`/api/uploads?store=${storeId}`, { method: 'POST', headers: { 'content-type': type }, body: bytes as unknown as BodyInit });

    const avif = await upload(AVIF, 'image/avif');
    expect(avif.status).toBe(201);
    const avifUrl = (JSON.parse(await avif.text())).url as string;
    expect(avifUrl).toMatch(/^\/uploads\/[0-9a-f-]+\.avif$/);
    const avifServed = await server.fetch(avifUrl);
    expect(avifServed.status).toBe(200);
    expect(avifServed.headers.get('content-type')).toBe('image/avif');
    expect(avifServed.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(new Uint8Array(await avifServed.arrayBuffer())).toEqual(AVIF);

    const art = await upload(LINE_ART_BYTES, 'image/svg+xml');
    expect(art.status).toBe(201);
    const artUrl = (JSON.parse(await art.text())).url as string;
    expect(artUrl).toMatch(/^\/uploads\/[0-9a-f-]+\.svg$/);
    const artServed = await server.fetch(artUrl);
    expect(artServed.status).toBe(200);
    expect(artServed.headers.get('content-type')).toBe('image/svg+xml');
    // served inert, on top of the gate: an SVG may run nowhere, not even as a document of its own
    expect(artServed.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(artServed.headers.get('x-content-type-options')).toBe('nosniff');

    const evil = await upload(NOT_LINE_ART_BYTES, 'image/svg+xml');
    expect(evil.status).toBe(400);
    expect(JSON.parse(await evil.text())).toEqual({ error: REFUSED.svg });
    // a JPEG is an image, but not the AVIF it was declared to be
    expect((await upload(JPEG, 'image/avif')).status).toBe(400);
  });
});

/* ---- the Photo plan, over HTTP, with Stripe standing in for itself ---- */

const PRICE = { id: 'price_photo', object: 'price', active: true, unit_amount: 200, currency: 'usd', recurring: { interval: 'month' } };
const MONTH = 30 * 86400;

/** Just enough of Stripe's API for the plan: the Price, Checkout, the subscription. */
function stripeStub() {
  const state = { cancelAtPeriodEnd: false, subscriptionCalls: [] as string[], checkoutUser: '' };
  const server = http.createServer((req: any, res: any) => {
    const url = new URL(req.url || '/', 'http://stripe.test');
    const reply = (body: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname === '/v1/prices/price_photo') return reply(PRICE);
    if (url.pathname === '/v1/checkout/sessions' && req.method === 'POST') {
      return reply({ id: 'cs_test_abcdefghijklmnop', url: 'https://checkout.stripe.com/pay/cs_test_abcdefghijklmnop', mode: 'subscription', payment_status: 'paid', customer: 'cus_test_1', subscription: 'sub_test_abcdefghijklmnop', metadata: {} });
    }
    if (url.pathname === '/v1/checkout/sessions/cs_test_abcdefghijklmnop') {
      return reply({ id: 'cs_test_abcdefghijklmnop', mode: 'subscription', payment_status: 'paid', customer: 'cus_test_1', subscription: 'sub_test_abcdefghijklmnop', metadata: { user_id: state.checkoutUser }, client_reference_id: state.checkoutUser });
    }
    if (url.pathname === '/v1/subscriptions/sub_test_abcdefghijklmnop') {
      const periodEnd = Math.floor(Date.now() / 1000) + MONTH;
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c: any) => { body += c; });
        req.on('end', () => {
          const params = new URLSearchParams(body);
          state.subscriptionCalls.push(params.toString());
          state.cancelAtPeriodEnd = params.get('cancel_at_period_end') === 'true';
          reply({ id: 'sub_test_abcdefghijklmnop', status: 'active', current_period_end: periodEnd, cancel_at: state.cancelAtPeriodEnd ? periodEnd : null });
        });
        return;
      }
      return reply({ id: 'sub_test_abcdefghijklmnop', status: 'active', current_period_end: periodEnd, cancel_at: state.cancelAtPeriodEnd ? periodEnd : null });
    }
    res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: `no stub for ${req.method} ${url.pathname}` } }));
  });
  return {
    state,
    listen: () => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port))),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('the Photo plan', () => {
  let billing: TestServer;
  let alice: SignedIn;
  let bob: SignedIn;
  const stub = stripeStub();
  const WHSEC = 'whsec_integration';

  beforeAll(async () => {
    const port = await stub.listen();
    billing = await startServer({
      STRIPE_SECRET_KEY: 'sk_test_integration', STRIPE_PHOTO_PRICE_ID: 'price_photo', STRIPE_WEBHOOK_SECRET: WHSEC,
      STRIPE_API_BASE: `http://127.0.0.1:${port}/v1`,
    });
    alice = await billing.signIn('alice@example.com');
    bob = await billing.signIn('bob@example.com');
  }, 120_000);
  afterAll(async () => { await billing?.close(); await stub.close(); });

  const plan = async (who: SignedIn) => (await who.json('/api/auth/me')).user.photo_plan;

  it('is advertised once Stripe and the Price are configured', async () => {
    const me = await billing.json('/api/auth/me');
    expect(me.providers.photoPlan).toEqual({ available: true, priceCents: 200, gb: 10 });
    expect(await plan(alice)).toEqual({ active: false, renews_at: '', cancel_at: '', gb: 10, price_cents: 200 });
  });

  it('subscribe → confirm: the account gets 10 GB, paid through the month', async () => {
    stub.state.checkoutUser = alice.user.id;
    const checkout = await alice.json('/api/auth/plan/checkout', { method: 'POST', headers: JSONH, body: JSON.stringify({}) });
    expect(checkout.url).toContain('checkout.stripe.com');

    // another account cannot confirm Alice's checkout
    const stolen = await bob.fetch('/api/auth/plan/confirm', { method: 'POST', headers: JSONH, body: JSON.stringify({ sessionId: 'cs_test_abcdefghijklmnop' }) });
    expect(stolen.status).toBe(400);

    const confirmed = await alice.fetch('/api/auth/plan/confirm', { method: 'POST', headers: JSONH, body: JSON.stringify({ sessionId: 'cs_test_abcdefghijklmnop' }) });
    expect(confirmed.status).toBe(200);
    const after = await userRowOn(billing, alice.user.id);
    expect(after).toMatchObject({ photo_plan_active: 1, photo_bytes_quota: PLAN_PHOTO_BYTES, stripe_customer_id: 'cus_test_1', photo_bytes_used: 0 });
    expect((await plan(alice)).active).toBe(true);

    // already on the plan: no second subscription
    expect((await alice.fetch('/api/auth/plan/checkout', { method: 'POST', headers: JSONH, body: '{}' })).status).toBe(409);
  });

  it('cancel runs to the end of the month paid for; resume takes it back', async () => {
    const cancelled = await alice.fetch('/api/auth/plan/cancel', { method: 'POST' });
    expect(cancelled.status).toBe(200);
    expect((JSON.parse(await cancelled.text())).photo_plan).toMatchObject({ active: true, cancel_at: expect.stringMatching(/^\d{4}-/) });
    expect((await userRowOn(billing, alice.user.id)).photo_bytes_quota).toBe(PLAN_PHOTO_BYTES);

    const resumed = await alice.fetch('/api/auth/plan/resume', { method: 'POST' });
    expect((JSON.parse(await resumed.text())).photo_plan).toMatchObject({ active: true, cancel_at: '' });
    expect(stub.state.subscriptionCalls).toEqual(['cancel_at_period_end=true', 'cancel_at_period_end=false']);
    // Bob has no subscription to change
    expect((await bob.fetch('/api/auth/plan/cancel', { method: 'POST' })).status).toBe(409);
  });

  it('webhooks keep it in step: a signed event renews it, an unsigned one is refused, the end takes the space back', async () => {
    const send = async (event: unknown, secret = WHSEC) => {
      const body = JSON.stringify(event);
      const ts = Math.floor(Date.now() / 1000);
      const sig = createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
      return billing.fetch('/api/webhooks/stripe', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${sig}` }, body });
    };
    const later = Math.floor(Date.now() / 1000) + 2 * MONTH;
    const renewed = await send({ id: 'evt_1', type: 'invoice.paid', data: { object: { customer: 'cus_test_1', subscription: 'sub_test_abcdefghijklmnop', period_end: later, parent: { subscription_details: { parent: 'sub_test_abcdefghijklmnop' } } } } });
    expect(renewed.status).toBe(200);
    expect((JSON.parse(await renewed.text())).result).toMatchObject({ handled: true, userId: alice.user.id });
    expect((await plan(alice)).renews_at).toBe(new Date(later * 1000).toISOString());

    expect((await send({ id: 'evt_2', type: 'invoice.paid', data: { object: {} } }, 'whsec_wrong')).status).toBe(401);

    await billing.env.DB.prepare('UPDATE users SET photo_bytes_used = ? WHERE id = ?').bind(300 * 1048576, alice.user.id).run();
    const ended = await send({ id: 'evt_3', type: 'customer.subscription.deleted', data: { object: { id: 'sub_test_abcdefghijklmnop', customer: 'cus_test_1' } } });
    expect(ended.status).toBe(200);
    const after = await userRowOn(billing, alice.user.id);
    expect(after).toMatchObject({ photo_plan_active: 0, photo_bytes_quota: FREE_PHOTO_BYTES, photo_bytes_used: 300 * 1048576 }); // nothing stored is deleted
    expect(await plan(alice)).toMatchObject({ active: false, renews_at: '', cancel_at: '' });
  });

  it('refuses to sell a plan whose Price is not the advertised one', async () => {
    // a second Worker whose Price is wrong: $20 instead of $2
    const wrong = http.createServer((_req: any, res: any) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ...PRICE, unit_amount: 2000 })); });
    await new Promise<void>((resolve) => wrong.listen(0, '127.0.0.1', () => resolve()));
    const misconfigured = await startServer({
      STRIPE_SECRET_KEY: 'sk_test_integration', STRIPE_PHOTO_PRICE_ID: 'price_photo', STRIPE_API_BASE: `http://127.0.0.1:${(wrong.address() as { port: number }).port}/v1`,
    });
    try {
      const carol = await misconfigured.signIn('carol@example.com');
      const res = await carol.fetch('/api/auth/plan/checkout', { method: 'POST', headers: JSONH, body: '{}' });
      expect(res.status).toBe(502);
      expect((await userRowOn(misconfigured, carol.user.id)).photo_plan_active).toBe(0);
    } finally {
      await misconfigured.close();
      await new Promise<void>((resolve) => wrong.close(() => resolve()));
    }
  });
});

/* ---- Shopify webhooks: signed over the raw body, and each event once ---- */

describe('Shopify webhooks', () => {
  it('processes an event once, however many times Shopify delivers it: the insert itself turns the repeat away', async () => {
    const { store } = await makeStore(owner, 'Hook Mart');
    const { product } = await owner.json(`/api/stores/${store.id}/products`, { method: 'POST', headers: JSONH, body: JSON.stringify({ name: 'Beans', sku: 'HOOK-BEANS-1' }) });
    await saveIntegration(server.env, store.id, { shop: 'hook-mart.myshopify.com', token: 'token', secret: 'whsec_local' });
    const stock = async () =>
      ((await server.env.DB.prepare('SELECT quantity FROM stock_levels WHERE product_id = ?').bind(product.id).first()) as { quantity: number } | null)?.quantity ?? null;

    const body = JSON.stringify({ name: '#1001', line_items: [{ sku: 'HOOK-BEANS-1', quantity: 3 }] });
    /** One delivery of an event, signed as Shopify signs: HMAC over the raw body
     *  `signed` — which is what is sent, unless a test is forging. */
    const deliver = (eventId: string, sent = body, signed = sent) =>
      server.fetch('/api/webhooks/shopify', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-shopify-topic': 'orders/create',
          'x-shopify-shop-domain': 'hook-mart.myshopify.com',
          'x-shopify-hmac-sha256': createHmac('sha256', 'whsec_local').update(signed).digest('base64'),
          'x-shopify-webhook-id': eventId,
        },
        body: sent,
      });
    const result = async (res: Response) => ((await res.json()) as { result: Record<string, unknown> }).result;

    // Shopify retries a slow delivery while the first is still being handled: one event, twice at once
    const overlapping = await Promise.all([deliver('evt-1'), deliver('evt-1')]);
    expect(overlapping.map((res) => res.status)).toEqual([200, 200]);
    const outcomes = await Promise.all(overlapping.map(result));
    expect(outcomes.filter((r) => 'duplicate' in r)).toEqual([{ duplicate: true }]);
    expect(outcomes.filter((r) => 'adjusted' in r)).toEqual([{ adjusted: 1 }]);
    expect(await stock()).toBe(-3); // the order took its three units once, not once per delivery
    expect(await server.env.DB.prepare("SELECT COUNT(*) AS n FROM webhook_events WHERE id = 'evt-1'").first()).toEqual({ n: 1 });

    // another event is another order
    expect(await result(await deliver('evt-2'))).toEqual({ adjusted: 1 });
    expect(await stock()).toBe(-6);

    // a signature that was made over other bytes is refused, and nothing moves
    expect((await deliver('evt-3', body.replace('#1001', '#9999'), body)).status).toBe(401);
    expect(await stock()).toBe(-6);
    expect(await server.env.DB.prepare("SELECT COUNT(*) AS n FROM webhook_events WHERE id = 'evt-3'").first()).toEqual({ n: 0 });

    // no later hourly sync should find a shop it cannot reach
    await removeIntegration(server.env, store.id);
  });
});
