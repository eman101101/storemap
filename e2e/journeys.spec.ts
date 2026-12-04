/**
 * End-to-end journeys over the real server (built SPA + throwaway SQLite).
 * Covers the flows this project has manually verified all session: shopper
 * search → route → flight, editor draw → autosave → history, trip building.
 */
import { test, expect, type Page } from '@playwright/test';
import { createHmac } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { startServer, BASE, SESSION_SECRET, DATA_DIR } from './playwright.config.js';

let server: Awaited<ReturnType<typeof startServer>> | null = null;
let storeId = '';
let slug = '';

const E2E_EMAIL = 'e2e@storemap.test';

/**
 * Sign in without a login route. Hanko is the only way into the product —
 * there is no built-in local login — so the suite creates its own account in
 * the server's database and mints the session cookie the server itself sets
 * at sign-in: the same claims, signed with the secret the server under test
 * was started with.
 */
function sessionCookie(): string {
  const db = new DatabaseSync(path.join(DATA_DIR, 'storemap.db'));
  try {
    let user = db.prepare('SELECT id FROM users WHERE email = ?').get(E2E_EMAIL) as { id: string } | undefined;
    if (!user) {
      const id = crypto.randomUUID();
      db
        .prepare("INSERT INTO users (id, email, name, avatar_url, provider, provider_sub) VALUES (?, ?, ?, '', 'dev', ?)")
        .run(id, E2E_EMAIL, 'E2E', E2E_EMAIL);
      user = { id };
    }
    const b64 = (s: string) => Buffer.from(s).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const input = `${b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64(JSON.stringify({ sub: user.id, iat: now, exp: now + 86400 }))}`;
    const sig = createHmac('sha256', SESSION_SECRET).update(input).digest('base64url');
    return `st_session=${input}.${sig}`;
  } finally {
    db.close();
  }
}

test.beforeAll(async () => {
  server = await startServer();
  // create the suite's store, with an entrance and two shelves, via the API
  const cookie = sessionCookie();
  const H = { 'content-type': 'application/json', cookie };
  const store = await (await fetch(`${server!.base}/api/stores`, { method: 'POST', headers: H, body: JSON.stringify({ name: 'E2E Mart' }) })).json();
  storeId = store.store.id;
  slug = store.store.slug;
  const full = await (await fetch(`${server!.base}/api/stores/${storeId}/full`, { headers: H })).json();
  const floorId = full.floors[0].id;
  const el = (type: string, geom: unknown, label = '') =>
    ({ id: crypto.randomUUID(), type, shape: geom && !Array.isArray(geom) && 'w' in (geom as object) ? 'rect' : Array.isArray(geom) ? 'polyline' : 'point', geometry: geom, label });
  const putRes = await fetch(`${server!.base}/api/floors/${floorId}/elements`, {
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
  if (putRes.status !== 200) throw new Error(`seed PUT failed: ${putRes.status} ${await putRes.text()}`);
  const cat = await (await fetch(`${server!.base}/api/stores/${storeId}/categories`, { method: 'POST', headers: H, body: JSON.stringify({ name: 'Snacks', color: '#d4a017' }) })).json();
  for (const [name, x, y] of [['Choc Bar', 8, 6], ['Popcorn', 16, 14]] as const) {
    const p = await (await fetch(`${server!.base}/api/stores/${storeId}/products`, {
      method: 'POST', headers: H, body: JSON.stringify({ name, category_id: cat.category.id, price: 2.5 }),
    })).json();
    await fetch(`${server!.base}/api/products/${p.product.id}/locations`, {
      method: 'POST', headers: H, body: JSON.stringify({ floor_id: floorId, x, y }),
    });
  }
  await fetch(`${server!.base}/api/stores/${storeId}`, { method: 'PATCH', headers: H, body: JSON.stringify({ is_public: true }) });
});

test.afterAll(() => server?.proc.kill());

test('shopper: search → route badge → 2D → 3D', async ({ page }) => {
  await page.goto(`/s/${slug}`);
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
  // switch to 2D and back — the map renders both engines
  await page.getByRole('button', { name: '2D', exact: true }).click();
  await expect(page.locator('.viewer-map > svg')).toBeVisible();
  await page.getByRole('button', { name: '3D', exact: true }).click();
  await expect(page.locator('.viewer-map canvas')).toBeVisible();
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
  await page.goto(`/s/${slug}`);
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
  const res = await page.request.get(`/s/${slug}`);
  const html = await res.text();
  expect(html).toContain('<meta property="og:title" content="E2E Mart — find it on the map">');
});

test('sign-in: Hanko only — no local login, and no removed providers', async ({ page }) => {
  // No Hanko tenant in this environment: the widget must not mount, and
  // nothing may stand in for it — no local login, and the retired providers
  // (Google / Facebook / email codes) are gone for good.
  await page.goto('/login');
  const dialog = page.getByRole('dialog', { name: 'Sign in' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/isn't configured on this instance yet/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Sign in without a code/i })).toHaveCount(0);
  await expect(dialog.getByLabel('Email')).toHaveCount(0);
  await expect(page.locator('hanko-auth')).toHaveCount(0);
  await expect(dialog.getByText(/Google|Facebook|email code|Email me a code/i)).toHaveCount(0);
  // and the server has no such route either
  for (const route of ['dev-login', 'demo-login']) {
    const res = await page.request.post(`/api/auth/${route}`, { data: { email: 'anyone@example.com' } });
    expect(res.status(), `/api/auth/${route} must not exist`).toBe(404);
  }
});

test('editor: opens, outline lists elements, history snapshots', async ({ page }) => {
  // the suite's account, signed in by its session cookie (there is no local
  // login form to type into — see sessionCookie)
  const token = sessionCookie().slice('st_session='.length);
  await page.context().addCookies([{ name: 'st_session', value: token, url: BASE }]);
  await page.goto(`/dashboard/stores/${storeId}`);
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
  // the shelf tool auto-selects its row (Map tab shows the element panel) —
  // click empty canvas to deselect and bring the outline back (Escape only
  // cancels product placement). Aim between the shelves, right of everything.
  await page.mouse.click(box.x + box.width * 0.8, box.y + box.height * 0.33);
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
  // mid-map empty space: clear of the shelves, the left tool rail and the
  // open side-panel drawer that overlays the right edge
  await page.mouse.click(box.x + box.width * 0.45, box.y + box.height * 0.28);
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
