/**
 * End-to-end journeys over the real Worker: the built SPA, a local D1 and a
 * local R2 behind the same wrangler.jsonc that is deployed. Covers the flows
 * this project checks by hand — shopper search → route → 2D/3D, the
 * multi-stop trip, editor draw → autosave → history, the
 * sign-in surface, and buying the Photo plan with Stripe standing in for itself.
 */
import { test, expect } from '@playwright/test';
import http from 'node:http';
import { startServer, type SignedIn, type TestServer } from '../worker/test/harness.ts';

const E2E_EMAIL = 'e2e@storemap.test';

let server: TestServer;
let owner: SignedIn;
let storeId = '';
let slug = '';
/** The Worker listens on a port of its own choosing. */
const at = (pathname: string) => server.origin + pathname;

test.beforeAll(async () => {
  server = await startServer();
  // Hanko is the only way into the product — there is no built-in local
  // login — so the suite's account is created in the Worker's own database
  // and signed in the way a real sign-in is: a sessions row and its token.
  owner = await server.signIn(E2E_EMAIL, 'E2E');
  // create the suite's store, with an entrance and two shelves, via the API
  const H = { 'content-type': 'application/json' };
  const store = await owner.json('/api/stores', { method: 'POST', headers: H, body: JSON.stringify({ name: 'E2E Mart' }) });
  storeId = store.store.id;
  slug = store.store.slug;
  const full = await owner.json(`/api/stores/${storeId}/full`);
  const floorId = full.floors[0].id;
  const el = (type: string, geom: unknown, label = '') =>
    ({ id: crypto.randomUUID(), type, shape: geom && !Array.isArray(geom) && 'w' in (geom as object) ? 'rect' : Array.isArray(geom) ? 'polyline' : 'point', geometry: geom, label });
  const put = await owner.fetch(`/api/floors/${floorId}/elements`, {
    method: 'PUT',
    headers: H,
    body: JSON.stringify({
      elements: [
        el('wall', { x: 0, y: 0, w: 40, h: 0.4, rot: 0 }),
        el('shelf', { x: 5, y: 6, w: 20, h: 1, rot: 0 }, 'Aisle 1'),
        el('shelf', { x: 5, y: 14, w: 20, h: 1, rot: 0 }, 'Aisle 2'),
        el('entrance', { x: 20, y: 19 }),
      ],
    }),
  });
  if (put.status !== 200) throw new Error(`seed PUT failed: ${put.status} ${await put.text()}`);
  const cat = await owner.json(`/api/stores/${storeId}/categories`, { method: 'POST', headers: H, body: JSON.stringify({ name: 'Snacks', color: '#d4a017' }) });
  for (const [name, x, y] of [['Choc Bar', 8, 6], ['Popcorn', 16, 14]] as const) {
    const p = await owner.json(`/api/stores/${storeId}/products`, {
      method: 'POST', headers: H, body: JSON.stringify({ name, category_id: cat.category.id, price: 2.5 }),
    });
    await owner.fetch(`/api/products/${p.product.id}/locations`, {
      method: 'POST', headers: H, body: JSON.stringify({ floor_id: floorId, x, y }),
    });
  }
  await owner.fetch(`/api/stores/${storeId}`, { method: 'PATCH', headers: H, body: JSON.stringify({ is_public: true }) });
});

test.afterAll(async () => {
  await server?.close();
});

test('shopper: search → route badge → 2D → 3D', async ({ page }) => {
  await page.goto(at(`/s/${slug}`));
  await expect(page.locator('.store-pill')).toContainText('E2E Mart', { timeout: 10_000 });
  // search and pick the item (keyboard path)
  const search = page.getByLabel('Search an item');
  await search.click();
  await search.fill('choc');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.locator('.route-badge')).toBeVisible();
  // the visible badge no longer carries the distance — the route summary is
  // announced in the aria-live region (screen-reader text, line 330 of ViewerPage)
  await expect(page.locator('div[aria-live="polite"]')).toContainText('Route to Choc Bar');
  // switch to 2D and back — the plan, then the 3D map's own canvas (the one
  // the pointer lands on; the WebGL raster under it is aria-hidden)
  await page.getByRole('button', { name: '2D', exact: true }).click();
  await expect(page.locator('.viewer-map > svg')).toBeVisible();
  await page.getByRole('button', { name: '3D', exact: true }).click();
  await expect(page.locator('.viewer-map canvas[aria-label="3D store map"]')).toBeVisible();
  // camera controls start hidden behind the struck-through camera toggle
  await expect(page.locator('.viewer-map .cam-toggle')).toBeVisible();
  await expect(page.locator('.viewer-map .pan-pad')).toHaveCount(0);
  await page.locator('.viewer-map .cam-toggle').click();
  await expect(page.locator('.viewer-map .pan-pad')).toBeVisible();
  // the pad's centre camera glyph hides it again
  await page.locator('.viewer-map .pan-pad button[aria-label="Hide camera controls"]').click();
  await expect(page.locator('.viewer-map .pan-pad')).toHaveCount(0);
});

test('shopper: multi-stop trip', async ({ page }) => {
  await page.goto(at(`/s/${slug}`));
  const search = page.getByLabel('Search an item');
  await search.click();
  await search.fill('choc');
  await page.keyboard.press('Enter');
  await page.locator('.product-sheet button', { hasText: 'Add to list' }).click();
  await search.click();
  await search.fill('popcorn');
  await page.keyboard.press('Enter');
  await page.locator('.product-sheet button', { hasText: 'Add to list' }).click();
  await expect(page.locator('.trip-panel')).toContainText('2 stops');
  await expect(page.locator('.trip-steps li')).toHaveCount(2);
});

test('shopper: OG meta injected', async ({ page }) => {
  const res = await page.request.get(at(`/s/${slug}`));
  const html = await res.text();
  expect(html).toContain('<meta property="og:title" content="E2E Mart — find it on the map">');
});

test('sign-in: Hanko only — no local login, and no removed providers', async ({ page }) => {
  // No Hanko tenant in this environment: the widget must not mount, and
  // nothing may stand in for it — no local login, and the retired providers
  // (Google / Facebook / email codes) are gone for good.
  await page.goto(at('/login'));
  const dialog = page.getByRole('dialog', { name: 'Sign in' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/isn't configured on this instance yet/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Sign in without a code/i })).toHaveCount(0);
  await expect(dialog.getByLabel('Email')).toHaveCount(0);
  await expect(page.locator('hanko-auth')).toHaveCount(0);
  await expect(dialog.getByText(/Google|Facebook|email code|Email me a code/i)).toHaveCount(0);
  // and the server has no such route either
  for (const route of ['dev-login', 'demo-login']) {
    const res = await page.request.post(at(`/api/auth/${route}`), { data: { email: 'anyone@example.com' } });
    expect(res.status(), `/api/auth/${route} must not exist`).toBe(404);
  }
});

test("sign-in: signing out ends the session on the server, not just in this browser", async ({ page }) => {
  // a second session for the same account: what happens to it is the point
  const other = await server.signIn(E2E_EMAIL, 'E2E');
  await page.context().addCookies([{ name: 'st_session', value: other.token, url: server.origin }]);
  await page.goto(at('/dashboard'));
  await expect(page.getByRole('heading', { name: 'My stores' })).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Account' })).toHaveAttribute('title', 'Account', { timeout: 10_000 });
  // the token itself is dead now — replaying it from anywhere gets nothing
  const replay = await page.request.get(at('/api/auth/me'), { headers: { cookie: other.cookie } });
  expect((await replay.json()).user).toBeNull();
});

test('3D map: WebGL draws it, a search still routes on it, and a device without WebGL gets the 2D plan', async ({ page }) => {
  // this Chromium has WebGL2 through SwiftShader; a device without it is
  // shown the 2D map instead, and told why (see Map3D and ViewerPage)
  const can = await page.evaluate(() => Boolean(document.createElement('canvas').getContext('webgl2')));
  await page.goto(at(`/s/${slug}`));
  const map = page.locator('.viewer-map canvas[aria-label="3D store map"]');
  if (!can) {
    await expect(page.getByRole('status').filter({ hasText: "can't draw the 3D map" })).toBeVisible({ timeout: 10_000 });
    await expect(map).toHaveCount(0);
    return;
  }
  await expect(map).toBeVisible({ timeout: 10_000 });
  // the raster has a canvas of its own under the interactive one
  await expect(page.locator('.viewer-map canvas.map3d-gl')).toHaveCount(1);
  await expect(map).toHaveAttribute('data-engine', 'webgl', { timeout: 10_000 });
  // a search routes on it: hit positions come from the overlay above the raster
  const search = page.getByLabel('Search an item');
  await search.click();
  await search.fill('choc');
  await page.keyboard.press('Enter');
  await expect(page.locator('.route-badge')).toBeVisible();
  await expect(map).toHaveAttribute('data-engine', 'webgl');
});

/* ---- the Photo plan, over the browser, with Stripe standing in for itself ---- */

/** The calls the plan makes on Stripe's API, plus a "Checkout" page that sends the browser straight back. */
function stripeStub() {
  const price = { id: 'price_photo', object: 'price', active: true, unit_amount: 200, currency: 'usd', recurring: { interval: 'month' } };
  const MONTH = 30 * 24 * 3600;
  const state = { cancelled: false, successUrl: '' };
  const sessions = new Map<string, { user: string }>();
  const app = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://stripe.test');
    const reply = (body: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname === '/v1/prices/price_photo') return reply(price);
    if (url.pathname === '/v1/checkout/sessions' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      return req.on('end', () => {
        const params = new URLSearchParams(body);
        const id = `cs_test_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
        state.successUrl = (params.get('success_url') || '').replace('{CHECKOUT_SESSION_ID}', id);
        sessions.set(id, { user: params.get('client_reference_id') || '' });
        reply({ id, url: `${origin}/pay/${id}` });
      });
    }
    const session = sessions.get(url.pathname.split('/').pop() || '');
    if (session && url.pathname.startsWith('/v1/checkout/sessions/')) {
      return reply({
        id: url.pathname.split('/').pop(), mode: 'subscription', payment_status: 'paid',
        customer: 'cus_test_e2e', subscription: 'sub_test_e2e_12345678',
        metadata: { user_id: session.user }, client_reference_id: session.user,
      });
    }
    if (url.pathname === '/v1/subscriptions/sub_test_e2e_12345678') {
      const periodEnd = Math.floor(Date.now() / 1000) + MONTH;
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c) => { body += c; });
        return req.on('end', () => {
          state.cancelled = new URLSearchParams(body).get('cancel_at_period_end') === 'true';
          reply({ id: 'sub_test_e2e_12345678', status: 'active', current_period_end: periodEnd, cancel_at: state.cancelled ? periodEnd : null });
        });
      }
      return reply({ id: 'sub_test_e2e_12345678', status: 'active', current_period_end: periodEnd, cancel_at: state.cancelled ? periodEnd : null });
    }
    // Stripe Checkout itself, as far as this suite is it: a page that completes at once
    if (url.pathname.startsWith('/pay/')) {
      res.writeHead(302, { location: state.successUrl });
      return res.end();
    }
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `no stub for ${req.method} ${url.pathname}` } }));
  });
  let origin = '';
  return {
    state,
    listen: () => new Promise<string>((resolve) => app.listen(0, '127.0.0.1', () => {
      origin = `http://127.0.0.1:${(app.address() as { port: number }).port}`;
      resolve(origin);
    })),
    close: () => new Promise<void>((resolve) => app.close(() => resolve())),
  };
}

test.describe('the Photo plan', () => {
  let billing: TestServer;
  let buyer: SignedIn;
  const stub = stripeStub();

  test.beforeAll(async () => {
    const origin = await stub.listen();
    billing = await startServer({
      STRIPE_SECRET_KEY: 'sk_test_e2e',
      STRIPE_PHOTO_PRICE_ID: 'price_photo',
      STRIPE_API_BASE: `${origin}/v1`,
    });
    buyer = await billing.signIn('buyer@storemap.test', 'Buyer');
  });
  test.afterAll(async () => {
    await billing?.close();
    await stub.close();
  });

  test('buy it: Subscribe → Stripe → back home with 10 GB; then cancel and resume', async ({ page }) => {
    const at2 = (pathname: string) => billing.origin + pathname;
    await page.context().addCookies([{ name: 'st_session', value: buyer.token, url: billing.origin }]);
    await page.goto(at2('/dashboard'));
    await page.getByRole('button', { name: 'Account' }).click();
    const planItem = page.getByRole('menuitem', { name: /^Photo plan/ });
    await expect(planItem).toContainText('200 MB free');
    await planItem.click();
    const dialog = page.getByRole('dialog', { name: 'Plans & photo storage' });
    await expect(dialog.getByText('$2.00 / month', { exact: true })).toBeVisible();
    await expect(dialog.getByText('10 GB of photo storage — 51× the free allowance')).toBeVisible();
    // off to "Stripe", which sends the browser straight back to where it was
    await dialog.getByRole('button', { name: 'Subscribe · $2.00 / month' }).click();
    await expect(page).toHaveURL(/\/dashboard\?plan=success&session_id=cs_test_/, { timeout: 15_000 });
    // the return confirms the subscription; the query is stripped and the plan modal explains
    await expect(page.getByRole('dialog', { name: 'Plans & photo storage' })).toContainText("You're on the Photo plan — 10 GB of photo storage", { timeout: 10_000 });
    await expect(page).toHaveURL(/\/dashboard$/, { timeout: 10_000 });
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    // the quota followed: the menu counts what is left of 10 GB
    await page.getByRole('button', { name: 'Account' }).click();
    await expect(planItem).toContainText('10 GB left');
    await planItem.click();
    await expect(dialog.getByText('Active')).toBeVisible();
    await expect(dialog.getByText(/Renews on /)).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel plan' }).click();
    await expect(dialog.getByText(/^The Photo plan will end on /)).toBeVisible();
    await expect(dialog.getByText(/Ends on /)).toBeVisible();
    await dialog.getByRole('button', { name: 'Resume the plan' }).click();
    await expect(dialog.getByText(/^The Photo plan will renew on /)).toBeVisible();
    expect(stub.state.cancelled).toBe(false);
  });

  test('without Stripe the plan is explained, but not sold', async ({ page }) => {
    await page.context().addCookies([{ name: 'st_session', value: owner.token, url: server.origin }]);
    await page.goto(at('/dashboard'));
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('menuitem', { name: /^Photo plan/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Plans & photo storage' });
    await expect(dialog.getByText('Free w/ 1000 Photos')).toBeVisible();
    await expect(dialog.getByText(/isn't on sale on this instance/)).toBeVisible();
    await expect(dialog.getByRole('button', { name: /Subscribe/ })).toHaveCount(0);
  });
});

test('editor: opens, outline lists elements, history snapshots', async ({ page }) => {
  // the suite's account, signed in by its session cookie (there is no local
  // login form to type into — see beforeAll)
  await page.context().addCookies([{ name: 'st_session', value: owner.token, url: server.origin }]);
  await page.goto(at(`/dashboard/stores/${storeId}`));
  // a first visit auto-opens the editor tour a moment after the page loads —
  // wait for it and get it out of the way (an instant check loses the race,
  // and the tour then covers the map while the shelf is being drawn)
  const skipTour = page.getByRole('button', { name: 'Skip tour' });
  await expect(skipTour).toBeVisible({ timeout: 10_000 });
  await skipTour.click();
  await expect(page.getByRole('dialog', { name: 'Editor tour' })).toHaveCount(0);
  // the side panel is a pull-out drawer (closed on a fresh device) and the
  // outline groups collapse by default — rows render only under open groups.
  // Re-expand after every remount: selecting an element swaps the outline
  // for the element panel, and deselecting remounts it collapsed again.
  const expandOutline = async () => {
    const groupHeads = page.locator('.outline-group-head');
    await expect(groupHeads.first()).toBeVisible({ timeout: 10_000 });
    // heads toggle — the outline keeps its open state across selection
    // changes, so only click groups that are actually collapsed
    for (let i = 0; i < await groupHeads.count(); i++) {
      const head = groupHeads.nth(i);
      if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
    }
  };
  await page.getByRole('button', { name: 'Show the side panel' }).click();
  await expandOutline();
  await expect(page.locator('.outline-row')).toHaveCount(4, { timeout: 10_000 });
  // draw one shelf with the Shelf tool → 1 new element → autosave → snapshot
  await page.getByRole('button', { name: /Shelf/ }).click();
  const svg = page.locator('.map-wrap > svg');
  const box = await svg.boundingBox();
  // drag across the aisle between the two shelves, read off the map itself:
  // hard-coded pixels landed on a shelf when a new store's default floor grew
  const shelfAt = async (name: string) => (await page.locator('.map-wrap > svg text', { hasText: name }).boundingBox())!;
  const a1 = await shelfAt('Aisle 1');
  const a2 = await shelfAt('Aisle 2');
  const midY = (a1.y + a1.height / 2 + a2.y + a2.height / 2) / 2;
  const x0 = a1.x - 40;
  if (box) {
    await page.mouse.move(x0, midY - 10);
    await page.mouse.down();
    await page.mouse.move(x0 + 130, midY + 10, { steps: 4 });
    await page.mouse.up();
  }
  // empty floor, read off the two shelf labels rather than as a fraction of
  // the canvas: the canvas letterboxes the floor differently from one
  // machine's fonts to the next (CI's among them), so a fraction that is open
  // floor on one is a shelf on another. The aisle between the shelves is 7 m
  // deep, so its middle is clear of both; `below` is one aisle-gap under the
  // lower shelf, clear of the entrance too.
  const emptyFloor = async () => {
    const one = await shelfAt('Aisle 1');
    const two = await shelfAt('Aisle 2');
    const y1 = one.y + one.height / 2;
    const y2 = two.y + two.height / 2;
    const x = two.x + two.width / 2;
    return { mid: { x, y: (y1 + y2) / 2 }, below: { x, y: y2 + (y2 - y1) / 2 } };
  };
  // back to the Select tool, then click empty floor to deselect and bring
  // the outline back (Escape only cancels product placement). Drawing leaves
  // the shelf tool active, and a click on the canvas with it draws a
  // default-size shelf — so the order matters. `below`: clear of the shelf
  // just drawn (which sits across the middle of the aisle) and of the entrance
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  const below = (await emptyFloor()).below;
  await page.mouse.click(below.x, below.y);
  await expandOutline();
  await expect(page.locator('.outline-row')).toHaveCount(5, { timeout: 10_000 });
  await expect(page.locator('.save-state')).toContainText('Saved', { timeout: 10_000 });
  await page.getByRole('button', { name: 'History' }).click();
  await expect(page.locator('.snapshot-item').first()).toBeVisible({ timeout: 10_000 });
  // restore round-trip through the confirm modal (regression: restored rows
  // used to lose floor_id — the map went blank and the autosave wiped the
  // floor server-side). The snapshot predates the drawn shelf → 4 rows back.
  await page.getByRole('button', { name: '↩ Restore' }).first().click();
  await expect(page.getByRole('dialog', { name: 'Restore this snapshot?' })).toBeVisible();
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await expandOutline();
  await expect(page.locator('.outline-row')).toHaveCount(4, { timeout: 10_000 });

  // Add-item from the map: the product tool now opens in Group mode by
  // default — switch to 📍 Single, then clicking empty space opens the
  // product form anchored at that spot (a free pin, no auto-created area)
  // the tool rail keeps "Add item group" across all store kinds
  await page.getByRole('button', { name: /Add item group/ }).click();
  await page.getByRole('button', { name: '📍 Single' }).click();
  // empty floor in the middle of the aisle between the shelves (see
  // emptyFloor; read again, as the view may have moved since the shelf was
  // drawn). A fixed fraction of the canvas once landed ON a shelf here, on
  // CI's fonts — and the new item joined that shelf's group as a planogram-
  // only facing instead of standing on the floor as a free pin.
  const mid = (await emptyFloor()).mid;
  await page.mouse.click(mid.x, mid.y);
  const form = page.getByRole('dialog', { name: 'Add product' });
  await expect(form).toBeVisible();
  await form.getByLabel('Name').fill('Map Made Cola');
  await form.getByRole('button', { name: 'Save product' }).click();
  // the pin panel opens on the new item (a free pin — the outline keeps its
  // four elements, single placement never auto-creates an area)
  await expect(page.locator('.panel-section', { hasText: '📍 Map Made Cola' })).toBeVisible({ timeout: 10_000 });
  // close the pin card to bring the outline back
  await page.getByRole('button', { name: 'Close pin panel' }).click();
  await expandOutline();
  await expect(page.locator('.outline-row')).toHaveCount(4, { timeout: 10_000 });
});

test('uploads: a flat logo goes out as a traced SVG and a photo as AVIF — and both are served back', async ({ page }) => {
  // the suite's account, signed in by its session cookie (see beforeAll); a
  // store of its own, with one item to hold a photo
  await page.context().addCookies([{ name: 'st_session', value: owner.token, url: server.origin }]);
  const H = { 'content-type': 'application/json' };
  const { store } = await owner.json('/api/stores', { method: 'POST', headers: H, body: JSON.stringify({ name: 'Upload Mart' }) });
  const created = await owner.json(`/api/stores/${store.id}/products`, { method: 'POST', headers: H, body: JSON.stringify({ name: 'Photo item', price: 1 }) });
  await page.goto(at(`/dashboard/stores/${store.id}`));
  // both files are drawn in the page — no image fixtures in the repo: a flat
  // logo (three solid shapes on white) and a photo-like image (noise over a
  // gradient — seeded, so it is the same picture every run)
  const drawn = await page.evaluate(async () => {
    const png = (draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void, w: number, h: number) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      draw(c.getContext('2d')!, w, h);
      return c.toDataURL('image/png').split(',')[1];
    };
    const logo = png((ctx) => {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 2048, 2048);
      ctx.fillStyle = '#1f6f43';
      ctx.beginPath();
      ctx.arc(1024, 1024, 900, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f4c430';
      ctx.beginPath();
      ctx.moveTo(450, 1270);
      ctx.lineTo(820, 615);
      ctx.lineTo(1065, 1065);
      ctx.lineTo(1270, 737);
      ctx.lineTo(1640, 1270);
      ctx.closePath();
      ctx.fill();
    }, 2048, 2048);
    const photo = png((ctx, w, h) => {
      const img = ctx.createImageData(w, h);
      let seed = 7;
      const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          img.data[i] = (x / w) * 200 + rnd() * 55;
          img.data[i + 1] = (y / h) * 200 + rnd() * 55;
          img.data[i + 2] = 120 + rnd() * 60;
          img.data[i + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
    }, 1024, 1024);
    return { logo, photo };
  });
  const file = (name: string, b64: string) => ({ name, mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') });
  // the first-run tour covers the editor until it is skipped, and the side
  // panel starts closed (as in the editor journey above)
  const skipTour = page.getByRole('button', { name: 'Skip tour' });
  await expect(skipTour).toBeVisible({ timeout: 10_000 });
  await skipTour.click();
  await expect(page.getByRole('dialog', { name: 'Editor tour' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Show the side panel' }).click();
  // the Store tab's logo control: the browser traces the flat logo (vtracer,
  // in its wasm) and uploads the SVG
  await page.locator('.side-tab', { hasText: 'Store' }).click();
  const logoUploaded = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/uploads' && r.request().method() === 'POST');
  await page.locator('label:has-text("Upload logo") input[type=file]').setInputFiles(file('logo.png', drawn.logo));
  const logoRes = await logoUploaded;
  expect(logoRes.status()).toBe(201);
  const logoUrl = (await logoRes.json()).url as string;
  expect(logoUrl).toMatch(/^\/uploads\/.+\.svg$/);
  // the Items tab's photo control: the photo is encoded as AVIF (in its wasm)
  // and stored with the item
  await page.locator('.side-tab', { hasText: 'Items' }).click();
  await page.locator('button[title="Edit product"]').first().click();
  const photoUploaded = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/products/${created.product.id}/image` && r.request().method() === 'POST');
  await page.locator("label:has-text('Upload') input[type=file]").setInputFiles(file('photo.png', drawn.photo));
  const photoRes = await photoUploaded;
  expect(photoRes.status()).toBe(200);
  const photoUrl = (await photoRes.json()).url as string;
  expect(photoUrl).toMatch(/^\/uploads\/.+\.avif$/);
  // served back with their types — an SVG inert, nothing in it allowed to run
  const logoGet = await page.request.get(at(logoUrl));
  expect(logoGet.status()).toBe(200);
  expect(logoGet.headers()['content-type']).toBe('image/svg+xml');
  expect(logoGet.headers()['content-security-policy']).toBe("default-src 'none'; sandbox");
  const photoGet = await page.request.get(at(photoUrl));
  expect(photoGet.status()).toBe(200);
  expect(photoGet.headers()['content-type']).toBe('image/avif');
  // and both decode in the browser that uploaded them
  for (const url of [logoUrl, photoUrl]) {
    const width = await page.evaluate(async (u: string) => {
      const img = new Image();
      img.src = u;
      await img.decode();
      return img.naturalWidth;
    }, url);
    expect(width).toBeGreaterThan(0);
  }
});

test("floor plan photo: a plan photographed on a desk goes under an empty floor, straightened — and the floor takes its shape", async ({ page }) => {
  // the suite's account, signed in by its session cookie (see beforeAll); a
  // store of its own, with nothing drawn on it yet
  await page.context().addCookies([{ name: 'st_session', value: owner.token, url: server.origin }]);
  const H = { 'content-type': 'application/json' };
  const { store } = await owner.json('/api/stores', { method: 'POST', headers: H, body: JSON.stringify({ name: 'Photo Mart' }) });
  const before = await owner.json(`/api/stores/${store.id}/full`);
  const floorId: string = before.floors[0].id;
  await page.goto(at(`/dashboard/stores/${store.id}`));
  // the first-run tour covers the editor until it is skipped (as in the
  // editor journey above); what it leaves is an empty floor saying how to begin
  const skipTour = page.getByRole('button', { name: 'Skip tour' });
  await expect(skipTour).toBeVisible({ timeout: 10_000 });
  await skipTour.click();
  const offer = page.getByRole('group', { name: 'Begin your map' });
  await expect(offer).toBeVisible();
  await offer.getByRole('button', { name: 'Trace a photo' }).click();
  const dialog = page.getByRole('dialog', { name: 'Trace a photo' });
  await expect(dialog).toBeVisible();

  // the photo is drawn in the page — no image fixtures in the repo: a floor
  // plan on a sheet, on a desk, seen from above one corner, so the sheet is a
  // trapezium in it. QUAD is the sheet's corners in the photo's 1600 × 1200 px
  const QUAD = [[330, 150], [1370, 210], [1290, 1010], [250, 930]];
  const png = await page.evaluate((quad: number[][]) => {
    const plan = document.createElement('canvas');
    plan.width = 900;
    plan.height = 600;
    const p = plan.getContext('2d')!;
    p.fillStyle = '#fffdf7';
    p.fillRect(0, 0, 900, 600);
    p.strokeStyle = '#222';
    p.lineWidth = 6;
    p.strokeRect(8, 8, 884, 584);
    p.fillStyle = '#c9d8c3';
    p.strokeStyle = '#34502f';
    for (const [x, y, w, h] of [[50, 70, 220, 40], [380, 300, 200, 44], [650, 70, 190, 44], [650, 410, 190, 44]]) {
      p.fillRect(x, y, w, h);
      p.strokeRect(x, y, w, h);
    }
    const photo = document.createElement('canvas');
    photo.width = 1600;
    photo.height = 1200;
    const c = photo.getContext('2d')!;
    c.fillStyle = '#8a6a48'; // the desk
    c.fillRect(0, 0, 1600, 1200);
    const [p0, p1, p2, p3] = quad;
    // each half of the sheet as its own affine triangle of the plan
    c.save();
    c.beginPath(); c.moveTo(p0[0], p0[1]); c.lineTo(p1[0], p1[1]); c.lineTo(p3[0], p3[1]); c.closePath(); c.clip();
    c.setTransform((p1[0] - p0[0]) / 900, (p1[1] - p0[1]) / 900, (p3[0] - p0[0]) / 600, (p3[1] - p0[1]) / 600, p0[0], p0[1]);
    c.drawImage(plan, 0, 0);
    c.restore();
    c.save();
    c.beginPath(); c.moveTo(p1[0], p1[1]); c.lineTo(p2[0], p2[1]); c.lineTo(p3[0], p3[1]); c.closePath(); c.clip();
    c.setTransform(-(p3[0] - p1[0]) / 900, -(p3[1] - p1[1]) / 900, (p2[0] - p1[0]) / 600, (p2[1] - p1[1]) / 600, p3[0], p3[1]);
    c.drawImage(plan, 0, 0);
    c.restore();
    return photo.toDataURL('image/png').split(',')[1];
  }, QUAD);
  await dialog.locator('input[type=file]').setInputFiles({ name: 'plan.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  const shown = (await page.locator('.plan-stage img').boundingBox())!;
  // each corner handle dragged onto a corner of the sheet
  for (let i = 0; i < 4; i++) {
    const handle = (await page.locator(`.plan-corner[data-corner="${i}"]`).boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(shown.x + (QUAD[i][0] / 1600) * shown.width, shown.y + (QUAD[i][1] / 1200) * shown.height, { steps: 8 });
    await page.mouse.up();
  }
  // the plan looked at straight on: each of its sides the average of the two
  // that run the same way — as wide as the floor, and as deep as that says
  const side = (a: number[], b: number[]) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const plan = { w: (side(QUAD[0], QUAD[1]) + side(QUAD[3], QUAD[2])) / 2, h: (side(QUAD[0], QUAD[3]) + side(QUAD[1], QUAD[2])) / 2 };
  const width: number = before.floors[0].width_m;
  const height = Math.round((width * plan.h / plan.w) * 10) / 10;
  await expect(dialog.getByText(/The floor takes the photo's shape/)).toContainText(`${width} m × ${height} m`);

  // traced: the plan alone is uploaded, and goes under the floor with the floor's new size
  const uploaded = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/uploads' && r.request().method() === 'POST');
  const patched = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/floors/${floorId}` && r.request().method() === 'PATCH');
  await dialog.getByRole('button', { name: 'Trace over it' }).click();
  const uploadRes = await uploaded;
  expect(uploadRes.status()).toBe(201);
  const url = (await uploadRes.json()).url as string;
  expect(url).toMatch(/^\/uploads\/.+\.(avif|svg|webp)$/);
  expect((await patched).status()).toBe(200);
  await expect(dialog).toHaveCount(0);
  const bar = page.getByRole('group', { name: 'Floor plan photo' });
  await expect(bar).toBeVisible();

  // the floor is the plan's shape, and the photo is stretched to exactly it
  const after = await owner.json(`/api/stores/${store.id}/full`);
  expect(after.floors[0]).toMatchObject({ width_m: width, height_m: height, background_url: url });
  const photo = page.locator('.map-wrap > svg image');
  await expect(photo).toHaveAttribute('href', url);
  await expect(photo).toHaveAttribute('width', String(width));
  await expect(photo).toHaveAttribute('height', String(height));

  // what was uploaded is the plan alone, straightened to its corners — in
  // whichever format the upload kept it. Read off what the browser decodes:
  // the sheet is as wide and deep as the plan; a shelf drawn at one place in
  // the plan is still its colour at that place; the desk is nowhere on it
  const read = await page.evaluate(async (u: string) => {
    const img = new Image();
    img.src = u;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const at = (fx: number, fy: number) => Array.from(ctx.getImageData(Math.floor(c.width * fx), Math.floor(c.height * fy), 1, 1).data);
    // the middle of the plan's first shelf (50, 70, 220 × 40 of its 900 × 600), and four places that are bare paper
    return { w: c.width, h: c.height, shelf: at(160 / 900, 90 / 600), paper: [at(0.04, 0.5), at(0.5, 0.04), at(0.5, 0.9), at(0.96, 0.5)] };
  }, url);
  expect(read.w / read.h).toBeCloseTo(plan.w / plan.h, 1);
  const near = (px: number[], want: number[], by: number) => px.slice(0, 3).every((v, i) => Math.abs(v - want[i]) < by);
  expect(near(read.shelf, [201, 216, 195], 40)).toBe(true);
  for (const px of read.paper) {
    // paper: light, or left out by the trace (transparent) — never the desk
    expect(px[3] < 100 || px.slice(0, 3).every((v) => v > 200)).toBe(true);
  }
  // hidden, it is not drawn at all; shown again, it is back as it was
  await bar.getByRole('button', { name: 'Hide' }).click();
  await expect(photo).toHaveCount(0);
  await bar.getByRole('button', { name: 'Show' }).click();
  await expect(photo).toHaveAttribute('href', url);

  // taken off for good: asked first, and the upload goes with it
  page.once('dialog', (d) => void d.accept());
  const removed = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/floors/${floorId}` && r.request().method() === 'PATCH');
  await bar.getByRole('button', { name: 'Remove' }).click();
  expect((await removed).status()).toBe(200);
  await expect(bar).toHaveCount(0);
  await expect(photo).toHaveCount(0);
  expect((await owner.json(`/api/stores/${store.id}/full`)).floors[0].background_url).toBe('');
  expect((await page.request.get(at(url))).status()).not.toBe(200);
  // the floor is empty again, and says how to begin
  await expect(offer).toBeVisible();
});

test('offline: a returning shopper gets the map as it is now — and, with no signal, the one that was saved', async ({ page, context }) => {
  // Only a production build registers the service worker, and the suite runs
  // the built SPA; every journey has a browser profile of its own.
  const DATA_CACHE = 'storemap-data-v2';
  /** What the service worker has kept of this store's map: the store's name in it, or null if nothing is kept. */
  const savedName = () =>
    page.evaluate(async ([cacheName, slugAt]) => {
      const cache = await caches.open(cacheName);
      const hit = (await cache.keys()).find((r) => r.url.includes(`/api/public/stores/${slugAt}`));
      const body = hit ? await (await cache.match(hit))?.json() : null;
      return (body?.store?.name as string | undefined) ?? null;
    }, [DATA_CACHE, slug] as const);
  const rename = (name: string) => owner.fetch(`/api/stores/${storeId}`, { method: 'PATCH', headers: H, body: JSON.stringify({ name }) });
  const H = { 'content-type': 'application/json' };

  await page.goto(at(`/s/${slug}`));
  await expect(page.locator('.store-pill')).toContainText('E2E Mart', { timeout: 10_000 });
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  // the page is the worker's now, and the map it was shown has been kept — for a time with no signal
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? '')).toContain('/sw.js');
  await expect.poll(savedName).toBe('E2E Mart');

  try {
    // The owner renames the store. The copy that was saved still says the old
    // name; the page a shopper comes back to must not.
    const renamed = await rename('E2E Mart Riverside');
    if (renamed.status !== 200) throw new Error(`rename failed: ${renamed.status} ${await renamed.text()}`);
    expect(await savedName()).toBe('E2E Mart');
    await page.reload();
    await expect(page.locator('.store-pill')).toContainText('E2E Mart Riverside', { timeout: 10_000 });
    // …and that visit kept the map as it is now
    await expect.poll(savedName).toBe('E2E Mart Riverside');

    // with no signal at all, what was saved is what opens: the page and its map
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('.store-pill')).toContainText('E2E Mart Riverside', { timeout: 10_000 });
    await expect(page.locator('.viewer-map')).toBeVisible();
  } finally {
    await context.setOffline(false);
    await rename('E2E Mart'); // the suite's other journeys know the store by this name
  }
});
