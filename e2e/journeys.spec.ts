/**
 * End-to-end journeys over the real Worker: the built SPA, a local D1 and a
 * local R2 behind the same wrangler.jsonc that is deployed. Covers the flows
 * this project checks by hand — shopper search → route → 2D/3D, the
 * multi-stop trip, editor draw → autosave → history, the
 * sign-in surface, and the membership — its trial, paying, cancelling — with
 * Stripe standing in for itself.
 */
import { test, expect } from '@playwright/test';
import http from 'node:http';
import { startServer, type SignedIn, type TestServer } from '../worker/test/harness.ts';
import { stripeFake } from '../worker/test/helpers/stripe.ts';
import { resendFake } from '../worker/test/helpers/resend.ts';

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
  // and the server has no such route either — nor the email sign-in's, which is not there until the instance names it
  for (const route of ['dev-login', 'demo-login', 'email/signup', 'email/signin', 'email/link']) {
    const res = await page.request.post(at(`/api/auth/${route}`), { data: { email: 'anyone@example.com', password: 'a password of mine' } });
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

/* ---- the email sign-in: the instance that named it, with Resend standing in for itself ---- */

const WALKER = 'walker@storemap.test';
const FIRST_PASSWORD = 'a first password';

test.describe('the email sign-in', () => {
  let own: TestServer;
  let resend: ReturnType<typeof resendFake>;

  test.beforeAll(async () => {
    resend = resendFake();
    const standIn = await resend.listen();
    // SIGNIN_PROVIDER names it alone: Hanko is neither offered nor there
    own = await startServer({
      SIGNIN_PROVIDER: 'email', RESEND_API_KEY: 're_test_e2e', RESEND_API_BASE: standIn.origin, PASSWORD_ITERATIONS: '1000',
    });
  });
  test.afterAll(async () => {
    await own?.close();
    await resend?.close();
  });

  /** The link in the last mail sent to `who`, as the mailbox would hand it on. */
  const lastLink = (who: string) => resend.link(resend.to(who).at(-1)!);
  const signOut = async (page: import('@playwright/test').Page) => {
    // exact: signed out, this instance's sign-in window opens over the dashboard — and its form has a "Create an account" of its own
    await page.getByRole('button', { name: 'Account', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Account', exact: true })).toHaveAttribute('title', 'Account', { timeout: 10_000 });
  };

  test('an account is made by a mailed link, opened by its password, and found again by a link when the password is lost', async ({ page }) => {
    await page.goto(own.origin + '/login');
    const dialog = page.getByRole('dialog', { name: 'Sign in' });
    await expect(dialog).toBeVisible();
    // the form is the way in — and no other is offered
    await expect(dialog.getByLabel('Email')).toBeVisible();
    await expect(page.locator('hanko-auth')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: /Continue with a passkey/ })).toHaveCount(0);

    // sign up: a link goes to the address, and nothing is signed in until it is opened
    await dialog.getByRole('button', { name: 'Create an account' }).click();
    await dialog.getByLabel('Email').fill(WALKER);
    await dialog.getByLabel('Password').fill(FIRST_PASSWORD);
    await dialog.getByRole('button', { name: 'Create account' }).click();
    await expect(dialog.getByText(/We’ve sent a link to/)).toContainText(WALKER);
    expect(resend.to(WALKER).map((m) => m.subject)).toEqual([expect.stringContaining('Confirm your email')]);
    await page.goto(lastLink(WALKER));
    await expect(page).toHaveURL(own.origin + '/dashboard');
    await expect(page.getByRole('heading', { name: 'My stores' })).toBeVisible({ timeout: 10_000 });
    await signOut(page);

    // the password opens the account
    await page.goto(own.origin + '/login');
    await dialog.getByLabel('Email').fill(WALKER);
    await dialog.getByLabel('Password').fill(FIRST_PASSWORD);
    await dialog.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'My stores' })).toBeVisible({ timeout: 10_000 });
    await signOut(page);

    // a wrong password: refused, in the words an address with no account is
    await page.goto(own.origin + '/login');
    await dialog.getByLabel('Email').fill(WALKER);
    await dialog.getByLabel('Password').fill('not-it-not-it');
    await dialog.getByRole('button', { name: 'Sign in' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('Email or password is not right.');

    // forgotten: a link sets a new password — and the old one is gone with it
    await dialog.getByRole('button', { name: 'Forgot password?' }).click();
    await expect(dialog.getByLabel('Password')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Send me a link' }).click();
    await expect(dialog.getByText(/has an account, a link is on its way/)).toContainText(WALKER);
    expect(resend.to(WALKER).at(-1)!.subject).toContain('Set your password');
    await page.goto(lastLink(WALKER));
    await page.getByLabel('New password').fill('a second password');
    await page.getByLabel('Again').fill('a second password');
    await page.getByRole('button', { name: 'Set password' }).click();
    await expect(page).toHaveURL(own.origin + '/dashboard');
    await expect(page.getByRole('heading', { name: 'My stores' })).toBeVisible({ timeout: 10_000 });
    await signOut(page);

    await page.goto(own.origin + '/login');
    await dialog.getByLabel('Email').fill(WALKER);
    await dialog.getByLabel('Password').fill(FIRST_PASSWORD);
    await dialog.getByRole('button', { name: 'Sign in' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('Email or password is not right.');
    await dialog.getByLabel('Password').fill('a second password');
    await dialog.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'My stores' })).toBeVisible({ timeout: 10_000 });
  });

  test('a link works once: opened again, it says so and points back to the sign-in window', async ({ page }) => {
    const who = 'again@storemap.test';
    await page.goto(own.origin + '/login');
    const dialog = page.getByRole('dialog', { name: 'Sign in' });
    await dialog.getByRole('button', { name: 'Create an account' }).click();
    await dialog.getByLabel('Email').fill(who);
    await dialog.getByLabel('Password').fill('a password of mine');
    await dialog.getByRole('button', { name: 'Create account' }).click();
    await expect(dialog.getByText(/We’ve sent a link to/)).toContainText(who);
    const link = resend.link(resend.to(who).at(-1)!);
    await page.goto(link);
    await expect(page).toHaveURL(own.origin + '/dashboard');
    await expect(page.getByRole('heading', { name: 'My stores' })).toBeVisible({ timeout: 10_000 });
    // the same link, opened a second time
    await page.goto(link);
    await expect(page.getByRole('alert')).toHaveText('That link has expired or has been used. Ask for another one.');
    await expect(page.getByRole('link', { name: 'Back to sign in' })).toHaveAttribute('href', '/login');
    await expect(page.getByRole('status')).toHaveCount(0);
  });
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

/* ---- the membership, over the browser, with Stripe standing in for itself ---- */

/** Stripe's API on a local port, as the membership uses it (see
 *  worker/test/helpers/stripe.ts) — with a "Checkout" page of its own: one
 *  that is paid for at once and sends the browser straight back. */
async function stripeStandIn() {
  const stripe = stripeFake();
  const server = http.createServer((req, res) => {
    void stripe.serve(req, res).then((answered) => {
      if (answered) return;
      const url = new URL(req.url || '/', 'http://stripe.test');
      const session = stripe.sessions.get(url.pathname.split('/').pop() || '');
      if (url.pathname.startsWith('/pay/') && session) {
        stripe.pay(session.id);
        res.writeHead(302, { location: session.success_url });
        return res.end();
      }
      res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  // a Checkout Session's link leads to the stand-in's own page, not Stripe's
  stripe.links.checkout = (id) => `${origin}/pay/${id}`;
  return { stripe, origin, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

test.describe('the membership', () => {
  let billing: TestServer;
  let triallist: SignedIn;
  let payer: SignedIn;
  let trier: SignedIn;
  let stripe: ReturnType<typeof stripeFake>;
  let standIn: Awaited<ReturnType<typeof stripeStandIn>> | null = null;
  /** The subscription the last checkout made. */
  const lastSubscription = () => [...stripe.subscriptions.values()].at(-1)!;

  test.beforeAll(async () => {
    standIn = await stripeStandIn();
    stripe = standIn.stripe;
    // no Price named: the Worker makes the membership's product in Stripe itself
    billing = await startServer({ STRIPE_SECRET_KEY: 'sk_test_e2e', STRIPE_API_BASE: `${standIn.origin}/v1` });
    triallist = await billing.signIn('trial@storemap.test', 'Triallist');
    payer = await billing.signIn('payer@storemap.test', 'Payer');
    trier = await billing.signIn('trier@storemap.test', 'Trier');
  });
  test.afterAll(async () => {
    await billing?.close();
    await standIn?.close();
  });

  /** The plans dialog, opened from the account menu; `planItem` is the menu's line about the plan. */
  async function openPlans(page: import('@playwright/test').Page, who: SignedIn) {
    await page.context().addCookies([{ name: 'st_session', value: who.token, url: billing.origin }]);
    await page.goto(billing.origin + '/dashboard');
    await page.getByRole('button', { name: 'Account' }).click();
    const planItem = page.getByRole('menuitem', { name: /^Plan · / });
    await expect(planItem).toBeVisible();
    return { planItem, open: async () => { await planItem.click(); return page.getByRole('dialog', { name: 'Plans' }); } };
  }

  test('the plans are explained first — the free plan, and the two things the membership adds — and a first checkout starts 30 free days, no card asked for', async ({ page }) => {
    const { planItem, open } = await openPlans(page, triallist);
    await expect(planItem).toContainText('Plan · Free · ');
    const dialog = await open();
    await expect(dialog.getByText('$20 a year', { exact: true })).toBeVisible();
    // every store and every product are free; the membership is photos, and the analytics insights
    await expect(dialog.getByText('Every store and every product you like')).toBeVisible();
    await expect(dialog.getByText('10 GB of photos — about 50,000')).toBeVisible();
    await expect(dialog.getByText(/Store analytics insights: what shoppers searched for/)).toBeVisible();
    // the trial is the one way in: no price to pick, and no paying past it
    await expect(dialog.getByRole('button', { name: 'Start 30 days free — no card' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /Join ·|Skip/ })).toHaveCount(0);
    await expect(dialog.getByText(/Then \$20 a year/)).toHaveCount(0);
    await expect(dialog.getByText('Tax, where it applies, is worked out by Stripe at checkout.')).toBeVisible(); // Stripe is the merchant of record
    // off to "Stripe", which asks for nothing and sends the browser straight back to where it was
    // the return lands on /dashboard?plan=success… for a moment only — the page strips the query once it has
    // confirmed the trial — so the wait for it is set up before the click that starts the checkout, not after
    const returned = page.waitForURL(/\/dashboard\?plan=success&session_id=cs_test_/, { timeout: 15_000 });
    await dialog.getByRole('button', { name: 'Start 30 days free — no card' }).click();
    await returned;
    // the membership's product was made in Stripe for it, with a tax code, and the checkout is a Managed Payments one
    expect(stripe.on('/products')[0].body.get('tax_code')).toBe('txcd_10103001');
    const asked = stripe.on('/checkout/sessions')[0];
    expect(asked.apiVersion).toBe('2026-02-25.preview');
    expect(asked.body.get('managed_payments[enabled]')).toBe('true');
    expect(asked.idempotencyKey).toBe(asked.body.get('client_reference_id')); // the record made before the call
    // nothing is collected until the trial ends
    expect(lastSubscription().status).toBe('trialing');
    // the return confirms the trial; the query is stripped and the plans dialog says where things stand
    await expect(page.getByRole('dialog', { name: 'Plans' })).toContainText('Your free trial has started — everything is yours until', { timeout: 10_000 });
    await expect(page.getByRole('dialog', { name: 'Plans' })).toContainText('No card is needed until then.');
    await expect(page).toHaveURL(/\/dashboard$/, { timeout: 10_000 });
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    // the menu counts the days, and nothing is withheld: no free-plan banner
    await page.getByRole('button', { name: 'Account' }).click();
    await expect(planItem).toContainText(/Plan · Free trial, (29|30) days left/); // 30 whole days, from now
    await planItem.click();
    await expect(dialog.getByText('Free trial')).toBeVisible();
    await expect(dialog.getByText(/Ends on /)).toBeVisible();
    await expect(dialog.getByText(/Add a card before the trial ends/)).toBeVisible();
    await expect(dialog.getByRole('button', { name: /Start 30 days|Join ·/ })).toHaveCount(0); // one trial to an account
    // the trial can be let go: nothing is ever charged
    await dialog.getByRole('button', { name: 'Cancel the trial' }).click();
    await expect(dialog.getByText(/^The trial will end on /)).toContainText('nothing is charged');
    expect(lastSubscription().cancel_at_period_end).toBe(true);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByText(/^Free plan/)).toHaveCount(0);
  });

  test('an account that has had its trial pays at once — a year, the one price — then cancels, and resumes', async ({ page }) => {
    // the mark a trial leaves on an account, for good: set here as the end of one would leave it
    await billing.env.DB.prepare("UPDATE users SET membership_trial_used_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").bind(payer.user.id).run();
    const { open } = await openPlans(page, payer);
    const dialog = await open();
    await expect(dialog.getByRole('button', { name: 'Join · $20 a year' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /Start 30 days|Skip/ })).toHaveCount(0);
    // the return lands on /dashboard?plan=success… for a moment only — the page strips the query once it has
    // confirmed the trial — so the wait for it is set up before the click that starts the checkout, not after
    const returned = page.waitForURL(/\/dashboard\?plan=success&session_id=cs_test_/, { timeout: 15_000 });
    await dialog.getByRole('button', { name: 'Join · $20 a year' }).click();
    await returned;
    const paid = lastSubscription();
    expect(paid.status).toBe('active');
    expect(paid.items.data[0].price.recurring.interval).toBe('year');
    expect(paid.items.data[0].price.unit_amount).toBe(2000);
    await expect(page.getByRole('dialog', { name: 'Plans' })).toContainText("You're a member —", { timeout: 10_000 });
    await expect(page).toHaveURL(/\/dashboard$/, { timeout: 10_000 });
    await expect(dialog.getByText('Active')).toBeVisible();
    await expect(dialog.getByText(/Renews on /)).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel membership' }).click();
    await expect(dialog.getByText(/^The membership will end on /)).toBeVisible();
    await expect(dialog.getByText(/Ends on /)).toBeVisible();
    expect(paid.cancel_at_period_end).toBe(true);
    await dialog.getByRole('button', { name: 'Resume the membership' }).click();
    await expect(dialog.getByText(/^The membership will renew on /)).toBeVisible();
    expect(paid.cancel_at_period_end).toBe(false);
  });

  test('an answer lost on the way is asked for again under the same name — and is the same checkout, not a second one', async ({ page }) => {
    const names: string[] = [];
    let dropped = false;
    await page.route('**/api/auth/plan/checkout', async (route) => {
      names.push(String(route.request().postDataJSON().requestKey));
      const answer = await route.fetch(); // the Worker records the checkout, asks Stripe, saves the session…
      if (!dropped) {
        dropped = true;
        return route.abort('failed'); // …and its answer never reaches the browser
      }
      return route.fulfill({ response: answer });
    });
    const sessionsBefore = stripe.sessions.size;
    const askedBefore = stripe.on('/checkout/sessions').length;
    const { open } = await openPlans(page, trier);
    const dialog = await open();
    // the return lands on /dashboard?plan=success… for a moment only — the page strips the query once it has
    // confirmed the trial — so the wait for it is set up before the click that starts the checkout, not after
    const returned = page.waitForURL(/\/dashboard\?plan=success&session_id=cs_test_/, { timeout: 15_000 });
    await dialog.getByRole('button', { name: 'Start 30 days free — no card' }).click();
    await returned;
    expect(names).toHaveLength(2); // the page asked again…
    expect(names[1]).toBe(names[0]); // …under the same name
    // the first request had completed: the second is answered from the record, and Stripe is asked for nothing again
    expect(stripe.on('/checkout/sessions')).toHaveLength(askedBefore + 1);
    expect(stripe.sessions.size).toBe(sessionsBefore + 1);
    expect(await billing.env.DB.prepare('SELECT COUNT(*) AS n FROM membership_checkouts WHERE user_id = ?').bind(trier.user.id).first()).toEqual({ n: 1 });
    await expect(page.getByRole('dialog', { name: 'Plans' })).toContainText('Your free trial has started', { timeout: 10_000 });
  });

  test('without Stripe the plans are explained, but nothing is sold', async ({ page }) => {
    await page.context().addCookies([{ name: 'st_session', value: owner.token, url: server.origin }]);
    await page.goto(at('/dashboard'));
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('menuitem', { name: /^Plan · / }).click();
    const dialog = page.getByRole('dialog', { name: 'Plans' });
    await expect(dialog.getByText('Yours for good')).toBeVisible();
    await expect(dialog.getByText(/aren't on sale on this instance/)).toBeVisible();
    await expect(dialog.getByRole('button', { name: /Start 30 days|Join ·/ })).toHaveCount(0);
  });

  test('the homepage makes no case for a map — no "Why map a store?" section and no link to one — and the hero’s button goes to the examples', async ({ page }) => {
    await page.goto(at('/'));
    // A24 and A25: the first screen says its tagline and its two actions — no title, no line under one
    await expect(page.locator('.hero-pitch > *')).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Customer facing maps and planograms.');
    await expect(page.locator('.hero')).not.toContainText('Draw it yourself in an afternoon');
    await expect(page.locator('.hero')).not.toContainText('Put your store on a map');
    // no case anywhere on the page, and no link to a Why page, the top bar included
    await expect(page.locator('.home-why')).toHaveCount(0);
    await expect(page.getByText('Why map a store?')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText('is the question a shop answers all day');
    await expect(page.getByRole('link', { name: 'Why map a Store?' })).toHaveCount(0);
    // the hero's one way out of its demo: the examples — a card for each of the two (A24: the Convenience
    // Store left them on 2026-12-29, and nothing on the page offers it)
    await page.locator('.hero-visual').getByRole('link', { name: 'See the examples' }).click();
    await expect(page).toHaveURL(/\/examples$/);
    await expect(page.getByRole('heading', { level: 1, name: 'See it on a real map' })).toBeVisible();
    const cards = page.locator('.example-card');
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0)).toHaveAttribute('href', '/s/walmart-example');
    await expect(cards.nth(1)).toHaveAttribute('href', '/s/home-depot-example');
    // named as the site names them outside its own maps — without "Example"
    await expect(cards.nth(0).getByRole('heading', { level: 2 })).toHaveText('Walmart');
    await expect(page.locator('.examples')).not.toContainText('Convenience');
    // an old link to the page the case used to have lands at the top of the homepage
    await page.goto(at('/why'));
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Customer facing maps and planograms.');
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
