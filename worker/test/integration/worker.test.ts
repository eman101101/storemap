/**
 * The Worker end to end, on the runtime it deploys to: real D1, real R2,
 * real HTTP through wrangler's test harness. The routes are exercised the way
 * the SPA exercises them, and the account rows are inspected where a bug would
 * hide (the session table, the photo meter).
 */
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type SignedIn, type TestServer } from '../harness';
import { FREE_PHOTO_BYTES, PLAN_PHOTO_BYTES } from '../../src/photos';
import { FREE_PLAN } from '../../src/config';
import { saveIntegration, removeIntegration } from '../../src/shopify';
import { AVIF, JPEG, LINE_ART_BYTES, NOT_LINE_ART_BYTES, REFUSED } from '../helpers/images';
import { stripeFake } from '../helpers/stripe';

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

  it("lets the store view at the shopper's camera — the barcode scanner needs it — and nothing else", async () => {
    const res = await fetch(server.origin + '/s/nowhere-yet');
    // served through the Worker, so its headers apply: a policy of camera=() there would refuse the scanner outright
    expect(res.headers.get('permissions-policy')).toBe('camera=(self), microphone=(), geolocation=(self)');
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
    expect(me.providers).toEqual({
      hanko: false, hankoApiUrl: '',
      membership: { available: false, trialDays: 30, gb: 10, prices: { year: { priceCents: 2000 }, month: { priceCents: null } }, free: { stores: 1, products: 500, limited: false } },
    });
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

/* ---- the membership, over HTTP, with Stripe standing in for itself ---- */

const DAY = 86400;
const YEAR = 365 * DAY;

describe('the membership', () => {
  let billing: TestServer;
  let alice: SignedIn;
  let bob: SignedIn;
  const stripe = stripeFake();
  const WHSEC = 'whsec_integration';
  const checkout = (who: SignedIn, body: Record<string, unknown> = {}) =>
    who.fetch('/api/auth/plan/checkout', { method: 'POST', headers: JSONH, body: JSON.stringify(body) });
  const confirm = (who: SignedIn, sessionId: string) =>
    who.fetch('/api/auth/plan/confirm', { method: 'POST', headers: JSONH, body: JSON.stringify({ sessionId }) });

  beforeAll(async () => {
    const { origin } = await stripe.listen();
    billing = await startServer({
      STRIPE_SECRET_KEY: 'sk_test_integration', STRIPE_WEBHOOK_SECRET: WHSEC,
      STRIPE_API_BASE: `${origin}/v1`,
    });
    alice = await billing.signIn('alice@example.com');
    bob = await billing.signIn('bob@example.com');
  }, 120_000);
  afterAll(async () => { await billing?.close(); await stripe.close(); });

  const plan = async (who: SignedIn) => (await who.json('/api/auth/me')).user.membership;
  /** A webhook from Stripe, signed as Stripe signs them. */
  const send = async (event: unknown, secret = WHSEC) => {
    const body = JSON.stringify(event);
    const ts = Math.floor(Date.now() / 1000);
    const sig = createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
    return billing.fetch('/api/webhooks/stripe', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${sig}` }, body });
  };

  it('is advertised once Stripe is configured, with what the free plan holds', async () => {
    const me = await billing.json('/api/auth/me');
    expect(me.providers.membership).toEqual({
      available: true, trialDays: 30, gb: 10, prices: { year: { priceCents: 2000 }, month: { priceCents: 200 } },
      free: { stores: 1, products: 500, limited: true },
    });
    // for sale once the key is set, though no Price was named: the app makes its own in Stripe
    expect(stripe.on('/products')).toEqual([]);
    expect(await plan(alice)).toMatchObject({ state: 'free', active: false, renews_at: '', cancel_at: '', gb: 10, price_cents: 2000, trial_used: false, status: '' });
  });

  it("an account's first checkout is its free trial: 30 days, and no card asked for", async () => {
    const started = (await checkout(alice, { requestKey: '9b1e6c40-3d2a-4a55-9f10-000000000001' }).then((r) => r.json())) as { url: string; sessionId: string };
    expect(started.url).toContain('checkout.stripe.com');
    // the membership's product was made in Stripe for it, as Managed Payments needs it
    const product = stripe.on('/products')[0];
    expect(product.apiVersion).toBe('2026-02-25.preview');
    expect(Object.fromEntries(product.body)).toMatchObject({ tax_code: 'txcd_10103001', 'default_price_data[unit_amount]': '2000', 'default_price_data[recurring][interval]': 'year' });
    // and the checkout is a Managed Payments subscription on its Price, recorded before it was asked for
    const asked = stripe.on('/checkout/sessions')[0];
    expect(asked.apiVersion).toBe('2026-02-25.preview');
    expect(asked.body.get('client_reference_id')).toBe(`checkout:${alice.user.id}:9b1e6c40-3d2a-4a55-9f10-000000000001`);
    expect(asked.idempotencyKey).toBe(asked.body.get('client_reference_id'));
    expect(asked.body.get('managed_payments[enabled]')).toBe('true');
    expect(asked.body.get('line_items[0][price]')).toBe(stripe.prices.get(stripe.sessions.get(started.sessionId)!.priceId)!.id);
    expect(asked.body.get('line_items[0][quantity]')).toBe('1');
    expect(asked.body.get('subscription_data[trial_period_days]')).toBe('30');
    expect(asked.body.get('payment_method_collection')).toBe('if_required');
    // with no card behind it the trial simply ends: nothing is ever charged unasked
    expect(asked.body.get('subscription_data[trial_settings][end_behavior][missing_payment_method]')).toBe('cancel');
    expect(asked.body.get('subscription_data[metadata][interval]')).toBe('year');

    // the customer pays on Stripe's page; another account cannot confirm Alice's checkout — refused as not theirs (403), not as a failed call
    stripe.pay(started.sessionId);
    expect((await confirm(bob, started.sessionId)).status).toBe(403);

    const confirmed = await confirm(alice, started.sessionId);
    expect(confirmed.status).toBe(200);
    expect((JSON.parse(await confirmed.text())).membership).toMatchObject({ state: 'trial', active: true, interval: 'year', trial_used: true, status: 'trialing' });
    const after = await userRowOn(billing, alice.user.id);
    expect(after).toMatchObject({
      photo_plan_active: 1, photo_bytes_quota: PLAN_PHOTO_BYTES, stripe_customer_id: stripe.sessions.get(started.sessionId)!.customer, photo_bytes_used: 0,
      stripe_subscription_id: stripe.sessions.get(started.sessionId)!.subscription,
    });
    expect(after.membership_trial_ends_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(after.membership_trial_used_at).not.toBe('');

    // already a member (on trial): no second subscription
    expect((await checkout(alice)).status).toBe(409);
  });

  it('the trial becomes the membership when Stripe is paid for it, and the trial day is forgotten', async () => {
    const subscription = stripe.subscriptions.get((await userRowOn(billing, alice.user.id)).stripe_subscription_id)!;
    const paid = Math.floor(Date.now() / 1000) + YEAR;
    Object.assign(subscription, { status: 'active', trial_end: null, current_period_end: paid, cancel_at: null });
    const converted = await send({ type: 'customer.subscription.updated', data: { object: { id: subscription.id, customer: subscription.customer, status: 'active' } } });
    expect((JSON.parse(await converted.text())).result).toMatchObject({ handled: true, userId: alice.user.id });
    expect(await plan(alice)).toMatchObject({ state: 'member', active: true, trial_ends_at: '', renews_at: new Date(paid * 1000).toISOString(), interval: 'year', status: 'active' });
    // the account has had its trial, for good
    expect((await userRowOn(billing, alice.user.id)).membership_trial_used_at).not.toBe('');

    const later = Math.floor(Date.now() / 1000) + 2 * YEAR;
    subscription.current_period_end = later;
    const renewed = await send({ id: 'evt_1', type: 'invoice.paid', data: { object: { customer: subscription.customer, subscription: subscription.id, period_end: later, parent: { subscription_details: { parent: subscription.id } } } } });
    expect(renewed.status).toBe(200);
    expect((await plan(alice)).renews_at).toBe(new Date(later * 1000).toISOString());
    // the same event, sent again: done already, and nothing moves
    expect(JSON.parse(await (await send({ id: 'evt_1', type: 'invoice.paid', data: { object: { customer: subscription.customer, subscription: subscription.id } } })).text()).result).toEqual({ handled: true, type: 'invoice.paid', duplicate: true });
    // the day before Stripe would say so itself: nothing to do but know whose it is
    expect(JSON.parse(await (await send({ type: 'customer.subscription.trial_will_end', data: { object: { id: subscription.id, customer: subscription.customer } } })).text()).result)
      .toMatchObject({ handled: true, userId: alice.user.id });
    expect((await send({ id: 'evt_2', type: 'invoice.paid', data: { object: {} } }, 'whsec_wrong')).status).toBe(401);
  });

  it('cancel runs to the end of the time paid for; resume takes it back', async () => {
    const subscriptionId = (await userRowOn(billing, alice.user.id)).stripe_subscription_id;
    const cancelled = await alice.fetch('/api/auth/plan/cancel', { method: 'POST' });
    expect(cancelled.status).toBe(200);
    expect((JSON.parse(await cancelled.text())).membership).toMatchObject({ active: true, cancel_at: expect.stringMatching(/^\d{4}-/), status: 'active' });
    expect((await userRowOn(billing, alice.user.id)).photo_bytes_quota).toBe(PLAN_PHOTO_BYTES);

    const resumed = await alice.fetch('/api/auth/plan/resume', { method: 'POST' });
    expect((JSON.parse(await resumed.text())).membership).toMatchObject({ active: true, cancel_at: '' });
    expect(stripe.on(`/subscriptions/${subscriptionId}`).filter((c) => c.method === 'POST').map((c) => c.body.toString())).toEqual(['cancel_at_period_end=true', 'cancel_at_period_end=false']);
    // each under a key of its own
    expect(stripe.on(`/subscriptions/${subscriptionId}`).filter((c) => c.method === 'POST').map((c) => c.idempotencyKey)).toMatchObject([/^cancel:/, /^resume:/]);
    // Bob has no subscription to change
    expect((await bob.fetch('/api/auth/plan/cancel', { method: 'POST' })).status).toBe(409);
  });

  it('the end takes the extra storage back and touches nothing stored — and the trial is not given twice', async () => {
    await billing.env.DB.prepare('UPDATE users SET photo_bytes_used = ? WHERE id = ?').bind(300 * 1048576, alice.user.id).run();
    const endedId = (await userRowOn(billing, alice.user.id)).stripe_subscription_id;
    Object.assign(stripe.subscriptions.get(endedId)!, { status: 'canceled', trial_end: null });
    const ended = await send({ id: 'evt_3', type: 'customer.subscription.deleted', data: { object: { id: endedId, customer: 'cus_test_1' } } });
    expect(ended.status).toBe(200);
    const after = await userRowOn(billing, alice.user.id);
    expect(after).toMatchObject({ photo_plan_active: 0, photo_bytes_quota: FREE_PHOTO_BYTES, photo_bytes_used: 300 * 1048576 }); // nothing stored is deleted
    expect(await plan(alice)).toMatchObject({ state: 'free', active: false, renews_at: '', cancel_at: '', trial_ends_at: '' });
    expect(after.membership_trial_used_at).not.toBe('');

    // back for more: the trial has been had, so a checkout now takes payment at once — a year, or a month
    const year = (await checkout(alice, { requestKey: '9b1e6c40-3d2a-4a55-9f10-000000000002' }).then((r) => r.json())) as { sessionId: string };
    const askedYear = stripe.on('/checkout/sessions').at(-1)!.body;
    expect(askedYear.get('line_items[0][price]')).toBe(stripe.prices.get(stripe.sessions.get(year.sessionId)!.priceId)!.id);
    expect(askedYear.get('subscription_data[trial_period_days]')).toBeNull();
    expect(askedYear.get('payment_method_collection')).toBeNull();
    const month = (await checkout(alice, { interval: 'month' }).then((r) => r.json())) as { sessionId: string };
    const askedMonth = stripe.on('/checkout/sessions').at(-1)!.body;
    expect(stripe.prices.get(stripe.sessions.get(month.sessionId)!.priceId)!.recurring.interval).toBe('month');
    expect(askedMonth.get('subscription_data[metadata][interval]')).toBe('month');
    // and the year's link, still open, is put by at Stripe: one checkout open at a time
    expect(stripe.sessions.get(year.sessionId)!.status).toBe('expired');

    // Bob has had no trial: his first checkout is one, on the month's Price — unless he skips it
    const bobs = (await checkout(bob, { interval: 'month' }).then((r) => r.json())) as { sessionId: string };
    expect(stripe.on('/checkout/sessions').at(-1)!.body.get('subscription_data[trial_period_days]')).toBe('30');
    expect(stripe.on('/checkout/sessions').at(-1)!.body.get('subscription_data[metadata][interval]')).toBe('month');
    const skipped = (await checkout(bob, { interval: 'month', skipTrial: true }).then((r) => r.json())) as { sessionId: string };
    expect(stripe.on('/checkout/sessions').at(-1)!.body.get('subscription_data[trial_period_days]')).toBeNull();
    expect(stripe.on('/checkout/sessions').at(-1)!.body.get('subscription_data[metadata][interval]')).toBe('month');
    expect(skipped.sessionId).not.toBe(bobs.sessionId);
  });

  it('refuses to sell a membership whose Price is not the advertised one', async () => {
    // a Stripe account whose year's Price is wrong: $200 instead of $20, named in the environment to be sold by
    const other = stripeFake();
    other.prices.set('price_year', { id: 'price_year', object: 'price', product: 'prod_by_hand', active: true, unit_amount: 20000, currency: 'usd', recurring: { interval: 'year' } });
    const standIn = await other.listen();
    const misconfigured = await startServer({
      STRIPE_SECRET_KEY: 'sk_test_integration', STRIPE_YEAR_PRICE_ID: 'price_year', STRIPE_API_BASE: `${standIn.origin}/v1`,
    });
    try {
      const carol = await misconfigured.signIn('carol@example.com');
      const res = await carol.fetch('/api/auth/plan/checkout', { method: 'POST', headers: JSONH, body: '{}' });
      expect(res.status).toBe(502);
      expect((await userRowOn(misconfigured, carol.user.id)).photo_plan_active).toBe(0);
      expect(other.on('/checkout/sessions')).toEqual([]); // no checkout was attempted
    } finally {
      await misconfigured.close();
      await other.close();
    }
  });
});

/* ---- the free plan's limits, where memberships are on sale ---- */

describe("the free plan's limits", () => {
  let shop: TestServer;
  let dave: SignedIn;

  beforeAll(async () => {
    // Stripe configured and the Prices named, so the limits are in force — and
    // Stripe is never asked: nobody here tries to pay
    shop = await startServer({ STRIPE_SECRET_KEY: 'sk_test_integration', STRIPE_YEAR_PRICE_ID: 'price_year', STRIPE_API_BASE: 'http://127.0.0.1:9/v1' });
    dave = await shop.signIn('dave@example.com');
  }, 120_000);
  afterAll(async () => { await shop?.close(); });

  it('hold the account to one store — and to the products it may add, never to what it already has', async () => {
    const first = await dave.json('/api/stores', { method: 'POST', headers: JSONH, body: JSON.stringify({ name: 'The one shop' }) });
    expect(first.store.name).toBe('The one shop');
    const second = await dave.fetch('/api/stores', { method: 'POST', headers: JSONH, body: JSON.stringify({ name: 'A second shop' }) });
    expect(second.status).toBe(402);
    expect(await second.json()).toMatchObject({ error: 'The free plan holds 1 store. Join to add more.', upgrade: true, limit: 'stores' });

    // the account is one product short of the free plan's 500
    const storeId = first.store.id as string;
    const rows = Array.from({ length: FREE_PLAN.products - 1 }, (_, i) => shop.env.DB.prepare('INSERT INTO products (id, store_id, name, sku) VALUES (?, ?, ?, ?)').bind(`p${i}`, storeId, `Product ${i}`, `SKU-${i}`));
    for (let i = 0; i < rows.length; i += 50) await shop.env.DB.batch(rows.slice(i, i + 50));
    const made = await dave.json(`/api/stores/${storeId}/products`, { method: 'POST', headers: JSONH, body: JSON.stringify({ name: 'The last one in' }) });
    expect(made.product.name).toBe('The last one in');
    const over = await dave.fetch(`/api/stores/${storeId}/products`, { method: 'POST', headers: JSONH, body: JSON.stringify({ name: 'One too many' }) });
    expect(over.status).toBe(402);
    expect(await over.json()).toMatchObject({ limit: 'products', upgrade: true });
    // what is there can still be changed, and removed — and the map says how full the plan is
    expect((await dave.fetch(`/api/products/${made.product.id}`, { method: 'PATCH', headers: JSONH, body: JSON.stringify({ price: 2.5 }) })).status).toBe(200);
    const me = (await dave.json('/api/auth/me')).user.membership;
    expect(me).toMatchObject({ state: 'free', limited: true, stores: { used: 1, max: 1 }, products: { used: 500, max: 500 } });

    // an import goes on updating what the store has; only its new products are held back
    const csv = 'name,sku,price\r\nThe last one in,,9\r\nA newcomer,NEW-1,3\r\nAnother,NEW-2,3\r\n';
    const imported = await dave.json(`/api/stores/${storeId}/integrations/csv`, { method: 'POST', headers: JSONH, body: JSON.stringify({ csv }) });
    expect(imported).toMatchObject({ imported: 1, total: 3 });
    expect(imported.errors.map((e: { row: number; error: string }) => [e.row, e.error])).toEqual([
      [3, 'Not added: the free plan holds 500 products. Join to add the rest.'],
      [4, 'Not added: the free plan holds 500 products. Join to add the rest.'],
    ]);
    // the copy of a store is a second store
    expect((await dave.fetch(`/api/stores/${storeId}/duplicate`, { method: 'POST', headers: JSONH, body: '{}' })).status).toBe(402);
  }, 30_000); // it fills a store to the plan's limit, row by row through D1: not a test of how fast

  it("keep the team, Shopify, the API keys and the search analytics to members — until one is given by hand", async () => {
    const storeId = (await dave.json('/api/stores/mine')).stores[0].id as string;
    const post = (path: string, body: unknown) => dave.fetch(path, { method: 'POST', headers: JSONH, body: JSON.stringify(body) });
    /** The 402 a limit answers with, naming the limit — or the test fails on what came back. */
    const refused = async (path: string, body: unknown, limit: string) => {
      const res = await post(path, body);
      expect(res.status, `${path}: ${limit}`).toBe(402);
      expect(await res.json()).toMatchObject({ limit, upgrade: true });
    };
    await refused(`/api/stores/${storeId}/members/invite`, { email: 'mate@example.com', role: 'viewer' }, 'team');
    await refused(`/api/stores/${storeId}/keys`, { name: 'Till' }, 'api_keys');
    // refused before Shopify is asked anything about the token
    await refused(`/api/stores/${storeId}/integrations/shopify`, { shop: 'acme.myshopify.com', token: 'shpat_x' }, 'shopify');
    const searches = await dave.fetch(`/api/stores/${storeId}/analytics/search`);
    expect(searches.status).toBe(402);
    expect(((await searches.json()) as { limit: string }).limit).toBe('analytics');

    // a membership given by hand — member_until, a date in the database — opens all of it
    await shop.env.DB.prepare("UPDATE users SET member_until = '2999-12-31' WHERE id = ?").bind(dave.user.id).run();
    expect(((await dave.json('/api/auth/me')).user.membership)).toMatchObject({ state: 'member', active: true, gifted_until: '2999-12-31' });
    expect((await post(`/api/stores/${storeId}/members/invite`, { email: 'mate@example.com', role: 'viewer' })).status).toBe(201);
    expect((await post('/api/stores', { name: 'A second shop' })).status).toBe(201);
    expect((await post(`/api/stores/${storeId}/products`, { name: 'One more' })).status).toBe(201);
    // the day it runs out, the limits are back — and nothing went anywhere
    await shop.env.DB.prepare("UPDATE users SET member_until = '2000-01-01' WHERE id = ?").bind(dave.user.id).run();
    expect((await post('/api/stores', { name: 'A third shop' })).status).toBe(402);
    expect((await dave.json('/api/stores/mine')).stores).toHaveLength(2);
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
