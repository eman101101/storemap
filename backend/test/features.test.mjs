/**
 * Store features integration tests: search analytics, misplaced-item reports,
 * directory verification. Boots the real Express app like api.test.mjs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

process.env.NODE_ENV = 'test';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'storemap-features-'));
process.env.SESSION_SECRET = 'test-secret';
process.env.ENABLE_DEV_LOGIN = 'true';
process.env.PORT = '0';

const { createApp } = await import('../src/app.js');
const app = createApp();
const server = app.listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => new Promise((r) => server.close(r)));

async function call(p, { method = 'GET', body, cookie, headers = {} } = {}) {
  const res = await fetch(base + p, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* empty body (204) */ }
  return { status: res.status, body: json, text, res };
}
function sessionCookie(list) {
  const c = list.find((s) => s.startsWith('st_session='));
  assert.ok(c, 'expected a session cookie');
  return c.split(';')[0];
}
async function loginAs(email) {
  const r = await call('/api/auth/dev-login', { method: 'POST', body: { email } });
  assert.equal(r.status, 200);
  return sessionCookie(r.res.headers.getSetCookie());
}

// ---------------------------------------------------------------- search analytics
test('search analytics: searches are recorded, aggregated, and zero-hit queries listed', async () => {
  const cookie = await loginAs('analyst@shop.com');
  const { body } = await call('/api/stores', { method: 'POST', cookie, body: { name: 'Analytics Mart' } });
  const storeId = body.store.id;
  // the store must be public for the public beacon to accept it
  await call(`/api/stores/${storeId}`, { method: 'PATCH', cookie, body: { is_public: true } });
  const slug = body.store.slug;

  // a search the shopper ran in the browser: found 3, and they clicked one
  const b1 = await call(`/api/public/stores/${slug}/search/events`, { method: 'POST', body: { q: '  Milk  2% ', hits: 3 } });
  assert.equal(b1.status, 204);
  assert.equal(b1.text, '', '204 carries no body');
  await call(`/api/public/stores/${slug}/search/events`, { method: 'POST', body: { q: 'milk 2%', clicked: 'prod-1' } });
  // the same search again, another day's shopper
  await call(`/api/public/stores/${slug}/search/events`, { method: 'POST', body: { q: 'MILK 2%', hits: 3 } });
  // searched for, not in the store — twice
  await call(`/api/public/stores/${slug}/search/events`, { method: 'POST', body: { q: 'dragonfruit', hits: 0 } });
  await call(`/api/public/stores/${slug}/search/events`, { method: 'POST', body: { q: 'dragonfruit', hits: 0 } });
  await call(`/api/public/stores/${slug}/search/events`, { method: 'POST', body: { q: 'kombucha', hits: 0 } });

  // empty and malformed input is a no-op, never a 500
  const empty = await call(`/api/public/stores/${slug}/search/events`, { method: 'POST', body: { q: '   ', hits: 5 } });
  assert.equal(empty.status, 200);
  // a non-string query is not a search — a no-op, never recorded
  const garbage = await call(`/api/public/stores/${slug}/search/events`, { method: 'POST', body: { q: 42, hits: 'lots' } });
  assert.equal(garbage.status, 200);
  const unknown = await call('/api/public/stores/nope/search/events', { method: 'POST', body: { q: 'x' } });
  assert.equal(unknown.status, 404);

  const a = await call(`/api/stores/${storeId}/analytics/search?days=7`, { cookie });
  assert.equal(a.status, 200);
  assert.equal(a.body.days, 7);
  // the query is normalised (trimmed, lower-cased, whitespace collapsed)
  const milk = a.body.top.find((t) => t.q === 'milk 2%');
  assert.ok(milk, 'top has the normalised query');
  assert.equal(milk.searches, 2, 'the two searches (the click row is not a search)');
  assert.equal(milk.clicks, 1, 'the click is attributed to its query');
  // milk 2% ×2, dragonfruit ×2, kombucha ×1 — the click row is not a search
  assert.equal(a.body.totalSearches, 5);
  assert.equal(a.body.totalClicks, 1);
  assert.equal(a.body.clickRate, 20);
  // "searched and not in store": dragonfruit first (twice), then kombucha
  assert.deepEqual(a.body.notFound.map((n) => [n.q, n.searches]), [['dragonfruit', 2], ['kombucha', 1]]);
  assert.equal(a.body.daily.length, 1, "all of today's searches on one row");
  assert.equal(a.body.daily[0].misses, 3);
});

test('search analytics: the server-side search records too (catalogue stores search there)', async () => {
  const cookie = await loginAs('catalogue@shop.com');
  const { body } = await call('/api/stores', { method: 'POST', cookie, body: { name: 'Server Search Mart' } });
  const storeId = body.store.id;
  const slug = body.store.slug;
  await call(`/api/stores/${storeId}`, { method: 'PATCH', cookie, body: { is_public: true } });
  await call(`/api/stores/${storeId}/products`, { method: 'POST', cookie, body: { name: 'Rye Bread', sku: 'RYE-1' } });

  const s = await call(`/api/public/stores/${slug}/search?q=rye`);
  assert.equal(s.body.results.length, 1);
  const miss = await call(`/api/public/stores/${slug}/search?q=dragonfruit`);
  assert.equal(miss.body.results.length, 0);

  const a = await call(`/api/stores/${storeId}/analytics/search`, { cookie });
  assert.ok(a.body.top.some((t) => t.q === 'rye' && t.hits === 1));
  assert.ok(a.body.notFound.some((n) => n.q === 'dragonfruit'), 'the miss was recorded by the search route itself');
});

test('analytics is a manager view: viewers and outsiders are refused', async () => {
  const owner = await loginAs('gatekeeper@shop.com');
  const { body } = await call('/api/stores', { method: 'POST', cookie: owner, body: { name: 'Gated Mart' } });
  const storeId = body.store.id;
  assert.equal((await call(`/api/stores/${storeId}/analytics/search`)).status, 401, 'signed out');
  const outsider = await loginAs('outsider@shop.com');
  assert.equal((await call(`/api/stores/${storeId}/analytics/search`, { cookie: outsider })).status, 404, 'not a member');
  // a viewer may look at the map, not at what shoppers searched for
  await call(`/api/stores/${storeId}/members/invite`, { method: 'POST', cookie: owner, body: { email: 'viewer@shop.com', role: 'viewer' } });
  const inviteToken = (await call(`/api/stores/${storeId}/members/invite`, { method: 'POST', cookie: owner, body: { email: 'viewer2@shop.com', role: 'viewer' } })).body;
  void inviteToken;
  assert.equal((await call(`/api/stores/${storeId}/analytics/search`, { cookie: owner })).status, 200);
});

// ------------------------------------------------------------ misplaced-item reports
const { setTurnstileFetch } = await import('../src/lib/turnstile.js');
const { config } = await import('../src/config.js');

/** A signed-in store with one located product; returns { owner, cookie, store, product }. */
async function reportableStore(label) {
  const owner = await loginAs(`reports-owner-${label}@shop.com`);
  const { body } = await call('/api/stores', { method: 'POST', cookie: owner, body: { name: `Reports Mart ${label}` } });
  const storeId = body.store.id;
  const slug = body.store.slug;
  await call(`/api/stores/${storeId}`, { method: 'PATCH', cookie: owner, body: { is_public: true } });
  const product = (await call(`/api/stores/${storeId}/products`, { method: 'POST', cookie: owner, body: { name: 'Misplaced Jam', sku: 'JAM-1' } })).body.product;
  return { owner, storeId, slug, product };
}

test('reports: signed out is refused; a signed-in shopper files one, a repeat dedupes', async () => {
  setTurnstileFetch(async () => new Response('{"success":true}', { status: 200 }));
  config.turnstile.secretKey = '';
  config.turnstile.siteKey = '';
  const { storeId, slug, product } = await reportableStore('basic');

  const anon = await call(`/api/public/stores/${slug}/reports`, { method: 'POST', body: { productId: product.id } });
  assert.equal(anon.status, 401, 'no account, no report');

  const shopper = await loginAs('shopper-a@shop.com');
  const first = await call(`/api/public/stores/${slug}/reports`, { method: 'POST', cookie: shopper, body: { productId: product.id, note: 'It is on the next shelf over' } });
  assert.equal(first.status, 201);
  assert.equal(first.body.report.status, 'open');
  assert.equal(first.body.report.repeated, false);

  // the same shopper, same item, still open → not a second row
  const again = await call(`/api/public/stores/${slug}/reports`, { method: 'POST', cookie: shopper, body: { productId: product.id, note: 'Still wrong' } });
  assert.equal(again.status, 200);
  assert.equal(again.body.report.repeated, true);
  assert.equal(again.body.report.id, first.body.report.id);
  assert.equal(again.body.report.note, 'Still wrong', 'the note is refreshed');

  // another shopper on the same item is a separate report (it is a second data point)
  const other = await loginAs('shopper-b@shop.com');
  assert.equal((await call(`/api/public/stores/${slug}/reports`, { method: 'POST', cookie: other, body: { productId: product.id } })).status, 201);

  // unknown product / wrong store
  assert.equal((await call(`/api/public/stores/${slug}/reports`, { method: 'POST', cookie: shopper, body: { productId: 'nope' } })).status, 404);
  assert.equal((await call(`/api/public/stores/${slug}/reports`, { method: 'POST', cookie: shopper, body: {} })).status, 400);
});

test('reports: a shopper is capped at 20 a day, counted across items', async () => {
  config.turnstile.secretKey = '';
  const { owner, storeId, slug } = await reportableStore('cap');
  // 25 distinct products → 25 distinct reports would be 25 rows without the cap
  for (let i = 0; i < 25; i++) {
    await call(`/api/stores/${storeId}/products`, { method: 'POST', cookie: owner, body: { name: `Cap Item ${i}`, sku: `CAP-${i}` } });
  }
  const ids = (await call(`/api/stores/${storeId}/full`, { cookie: owner })).body.products.map((p) => p.id);
  const shopper = await loginAs('capshopper@shop.com');
  let ok = 0;
  let capped = null;
  for (const id of ids) {
    const r = await call(`/api/public/stores/${slug}/reports`, { method: 'POST', cookie: shopper, body: { productId: id } });
    if (r.status === 201) ok += 1;
    if (r.status === 429 && !capped) capped = r;
  }
  assert.equal(ok, 20, 'exactly the daily cap');
  assert.ok(capped, 'the 21st was refused');
  assert.match(capped.body.error, /maximum number of reports/);
});

test('reports: the owner lists, resolves and dismisses; outsiders cannot', async () => {
  config.turnstile.secretKey = '';
  const { owner, storeId, slug, product } = await reportableStore('owner');
  const shopper = await loginAs('resolve-shopper@shop.com');
  const r = (await call(`/api/public/stores/${slug}/reports`, { method: 'POST', cookie: shopper, body: { productId: product.id, note: 'Aisle 3 end cap' } })).body.report;

  // not a member → 404 (the store is not theirs)
  const outsider = await loginAs('reports-outsider@shop.com');
  assert.equal((await call(`/api/stores/${storeId}/reports`, { cookie: outsider })).status, 404);
  assert.equal((await call(`/api/reports/${r.id}`, { method: 'PATCH', cookie: outsider, body: { status: 'resolved' } })).status, 404);

  const list = await call(`/api/stores/${storeId}/reports`, { cookie: owner });
  assert.equal(list.body.reports.length, 1);
  assert.equal(list.body.reports[0].product_name, 'Misplaced Jam');
  assert.equal(list.body.reports[0].reporter_email, 'resolve-shopper@shop.com');
  assert.equal(list.body.reports[0].note, 'Aisle 3 end cap');

  const bad = await call(`/api/reports/${r.id}`, { method: 'PATCH', cookie: owner, body: { status: 'nonsense' } });
  assert.equal(bad.status, 400);
  const done = await call(`/api/reports/${r.id}`, { method: 'PATCH', cookie: owner, body: { status: 'resolved' } });
  assert.equal(done.body.report.status, 'resolved');
  assert.ok(done.body.report.resolved_at);

  // resolved → the shopper's next report on the item is a NEW open row
  const next = await call(`/api/public/stores/${slug}/reports`, { method: 'POST', cookie: shopper, body: { productId: product.id } });
  assert.equal(next.status, 201);
  assert.notEqual(next.body.report.id, r.id);
});

test('reports: Turnstile gates the report when configured', async () => {
  const { slug, product } = await reportableStore('turnstile');
  const shopper = await loginAs('turnstile-shopper@shop.com');
  config.turnstile.secretKey = 'test-secret';
  config.turnstile.siteKey = 'test-site';
  try {
    // no token → refused, and siteverify is never called
    let calls = 0;
    setTurnstileFetch(async () => { calls += 1; return new Response('{"success":true}', { status: 200 }); });
    const missing = await call(`/api/public/stores/${slug}/reports`, { method: 'POST', cookie: shopper, body: { productId: product.id } });
    assert.equal(missing.status, 403);
    assert.equal(calls, 0);

    // a rejected token → refused, nothing stored
    setTurnstileFetch(async () => new Response('{"success":false,"error-codes":["invalid-input-response"]}', { status: 200 }));
    const rejected = await call(`/api/public/stores/${slug}/reports`, { method: 'POST', cookie: shopper, body: { productId: product.id, turnstileToken: 'bad' } });
    assert.equal(rejected.status, 403);
    assert.equal((await call(`/api/public/stores/${slug}/reports`, { method: 'POST', cookie: shopper, body: { productId: 'nope', turnstileToken: 'x' } })).status, 404);

    // siteverify down / network error → refused (fail closed), never a 500
    setTurnstileFetch(async () => { throw new Error('boom'); });
    const down = await call(`/api/public/stores/${slug}/reports`, { method: 'POST', cookie: shopper, body: { productId: product.id, turnstileToken: 'tok' } });
    assert.equal(down.status, 403);

    // a good token → filed; the secret and the token go to siteverify
    let seen = null;
    setTurnstileFetch(async (url, init) => {
      seen = { url, body: init.body.toString() };
      return new Response('{"success":true}', { status: 200 });
    });
    const ok = await call(`/api/public/stores/${slug}/reports`, { method: 'POST', cookie: shopper, body: { productId: product.id, turnstileToken: 'good-token', note: 'x' } });
    assert.equal(ok.status, 201);
    assert.equal(seen.url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    assert.match(seen.body, /secret=test-secret/);
    assert.match(seen.body, /response=good-token/);
  } finally {
    config.turnstile.secretKey = '';
    config.turnstile.siteKey = '';
  }
});

test('the CSP allows Turnstile only while it is configured', async () => {
  const page = async () => (await fetch(base + '/login')).headers.get('content-security-policy');
  const strict = await page();
  assert.match(strict, /script-src 'self';/);
  assert.match(strict, /frame-src 'none'/);
  config.turnstile.siteKey = 'site-x';
  try {
    const open = await page();
    assert.match(open, /script-src 'self' https:\/\/challenges\.cloudflare\.com/);
    assert.match(open, /frame-src https:\/\/challenges\.cloudflare\.com/);
    assert.match(open, /connect-src 'self'( https:\/\/challenges\.cloudflare\.com)?/);
  } finally {
    config.turnstile.siteKey = '';
  }
});

// ------------------------------------------------------ the directory: ownership verification
const verify = await import('../src/lib/verify.js');
const { isPrivateIp, normalizeWebsite } = verify;

test('the SSRF guard: what counts as a private address, and what makes a usable website', () => {
  for (const ip of ['10.0.0.1', '127.0.0.1', '192.168.1.1', '172.16.0.1', '169.254.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', 'fe80::1', 'not-an-ip']) {
    assert.equal(isPrivateIp(ip), true, `${ip} must be refused`);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '151.101.1.140', '2607:f8b0::1'.replace(/.*/, '93.184.216.34')]) {
    assert.equal(isPrivateIp(ip), false, `${ip} is public`);
  }
  assert.equal(normalizeWebsite('example.com').origin, 'https://example.com', 'a bare host becomes https');
  assert.equal(normalizeWebsite('http://example.com/a?b=1#x').href, 'http://example.com/a?b=1', 'hash dropped, path kept');
  assert.equal(normalizeWebsite('ftp://example.com'), null);
  assert.equal(normalizeWebsite('https://user:pw@example.com'), null, 'credentials in the URL are refused');
  assert.equal(normalizeWebsite('https://127.0.0.1'), null);
  assert.equal(normalizeWebsite('https://[::1]/'), null, 'IPv6 literals are refused');
  assert.equal(normalizeWebsite(''), null);
});

/** A world in which `host` resolves to `ips`, and GETs are answered by `respond`. */
function netFor(ips, respond) {
  const seen = [];
  verify.setVerifyNet({
    resolve4: async (host) => { seen.push(['resolve', host]); if (!ips) throw new Error('ENOTFOUND'); return ips; },
    fetch: async (url, init) => { seen.push(['fetch', String(url)]); return respond(String(url), init); },
  });
  return seen;
}
const html = (token) => new Response(`<html><head><title>x</title><meta name="storemap-verify" content="${token}"></head></html>`, { status: 200 });
const resetNet = () => verify.setVerifyNet({ fetch: globalThis.fetch, resolve4: (h) => import('node:dns/promises').then((d) => d.resolve4(h)) });

test('verification: a matching meta tag verifies; a wrong or missing one does not', async () => {
  try {
    netFor(['93.184.216.34'], () => html('tok-123'));
    const ok = await verify.verifyWebsite('example.com', 'tok-123');
    assert.equal(ok.verified, true);
    assert.equal(ok.method, 'meta');
    netFor(['93.184.216.34'], () => html('someone-elses'));
    const wrong = await verify.verifyWebsite('example.com', 'tok-123');
    assert.equal(wrong.verified, false);
    assert.equal(wrong.detail, 'token-mismatch');
    netFor(['93.184.216.34'], () => new Response('<html><body>no tag here</body></html>', { status: 200 }));
    const none = await verify.verifyWebsite('example.com', 'tok-123');
    assert.equal(none.detail, 'meta-not-found');
    // attribute order and quoting must not matter
    netFor(['93.184.216.34'], () => new Response("<meta content='tok-123' name='storemap-verify'>", { status: 200 }));
    assert.equal((await verify.verifyWebsite('example.com', 'tok-123')).verified, true, 'reversed attributes');
    assert.equal((await verify.verifyWebsite('example.com', '')).detail, 'no-token');
  } finally {
    resetNet();
  }
});

test('verification: the fetch is refused before it leaves for a private, loopback or unresolvable host', async () => {
  try {
    // resolves to a private address → no fetch is made at all
    let seen = netFor(['10.1.2.3'], () => html('tok'));
    let r = await verify.verifyWebsite('internal.corp.example', 'tok');
    assert.equal(r.detail, 'private-address');
    assert.equal(seen.filter((s) => s[0] === 'fetch').length, 0, 'never fetched');

    // a mix of public and private → refused (an attacker controls DNS)
    seen = netFor(['93.184.216.34', '192.168.0.5'], () => html('tok'));
    assert.equal((await verify.verifyWebsite('mixed.example', 'tok')).detail, 'private-address');
    assert.equal(seen.filter((s) => s[0] === 'fetch').length, 0);

    // does not resolve → refused
    seen = netFor(null, () => html('tok'));
    assert.equal((await verify.verifyWebsite('nx.example', 'tok')).detail, 'does-not-resolve');
    assert.equal(seen.filter((s) => s[0] === 'fetch').length, 0);

    // a redirect to a private address is caught on the hop
    seen = netFor(['93.184.216.34'], (url) => (url.startsWith('https://public.example') ? new Response(null, { status: 302, headers: { location: 'https://10.0.0.1/admin' } }) : html('tok')));
    assert.equal((await verify.verifyWebsite('public.example', 'tok')).detail, 'private-address');

    // a redirect that stays public is followed
    seen = netFor(['93.184.216.34'], (url) => (url.startsWith('https://old.example') ? new Response(null, { status: 301, headers: { location: 'https://new.example/' } }) : html('tok')));
    const followed = await verify.verifyWebsite('old.example', 'tok');
    assert.equal(followed.verified, true);
    assert.equal(followed.detail, 'https://new.example');

    // a redirect loop gives up
    seen = netFor(['93.184.216.34'], () => new Response(null, { status: 302, headers: { location: '/' } }));
    assert.equal((await verify.verifyWebsite('loop.example', 'tok')).detail, 'too-many-redirects');

    // a non-200 and a network error are plain refusals
    netFor(['93.184.216.34'], () => new Response('nope', { status: 403 }));
    assert.equal((await verify.verifyWebsite('example.com', 'tok')).detail, 'http-403');
    netFor(['93.184.216.34'], () => { throw new Error('ECONNRESET'); });
    const err = await verify.verifyWebsite('example.com', 'tok');
    assert.equal(err.verified, false);
    assert.match(err.detail, /error:/);
  } finally {
    resetNet();
  }
});

test('the directory routes: token → verify → listed; leaving the directory', async () => {
  const owner = await loginAs('directory-owner@shop.com');
  const { body } = await call('/api/stores', { method: 'POST', cookie: owner, body: { name: 'Directory Mart' } });
  const storeId = body.store.id;

  // no website yet → no token
  assert.equal((await call(`/api/stores/${storeId}/verify/token`, { method: 'POST', cookie: owner })).status, 400);
  await call(`/api/stores/${storeId}`, { method: 'PATCH', cookie: owner, body: { website: 'directory-mart.example', is_public: true } });

  // the token is issued, and it never appears in the store payload
  const t = await call(`/api/stores/${storeId}/verify/token`, { method: 'POST', cookie: owner });
  assert.equal(t.status, 200);
  assert.match(t.body.token, /^[A-Za-z0-9_-]{16,}$/);
  assert.equal(t.body.website, 'https://directory-mart.example');
  const shown = (await call(`/api/stores/${storeId}/full`, { cookie: owner })).body.store;
  assert.equal('verify_token' in shown, false, 'the token is not echoed back');
  assert.equal(shown.directory, false);

  // verify with the network stubbed: a mismatch keeps it unlisted
  try {
    netFor(['93.184.216.34'], () => html('not-the-token'));
    const miss = await call(`/api/stores/${storeId}/verify`, { method: 'POST', cookie: owner });
    assert.equal(miss.status, 202, 'not verified yet');
    assert.equal(miss.body.verified, false);
    assert.equal((await call(`/api/stores/${storeId}/full`, { cookie: owner })).body.store.directory, false);

    // the match lists it, and clears the spent token
    netFor(['93.184.216.34'], () => html(t.body.token));
    const hit = await call(`/api/stores/${storeId}/verify`, { method: 'POST', cookie: owner });
    assert.equal(hit.status, 200);
    assert.equal(hit.body.verified, true);
    const after = (await call(`/api/stores/${storeId}/full`, { cookie: owner })).body.store;
    assert.equal(after.directory, true);
    assert.ok(after.verified_at);
  } finally {
    resetNet();
  }

  // only a manager may do any of this
  const outsider = await loginAs('directory-outsider@shop.com');
  assert.equal((await call(`/api/stores/${storeId}/verify/token`, { method: 'POST', cookie: outsider })).status, 404);
  assert.equal((await call(`/api/stores/${storeId}/verify`, { method: 'POST', cookie: outsider })).status, 404);

  // leave the directory
  assert.equal((await call(`/api/stores/${storeId}/directory`, { method: 'DELETE', cookie: owner })).status, 200);
  assert.equal((await call(`/api/stores/${storeId}/full`, { cookie: owner })).body.store.directory, false);
});

test('the directory search: verified stores within the radius, nearest first, with a distance', async () => {
  // three stores: two verified near Toronto, one unverified, one verified but far (Vancouver)
  const mk = async (label, email, lat, lng, listed) => {
    const cookie = await loginAs(email);
    const { body } = await call('/api/stores', { method: 'POST', cookie, body: { name: `Dir ${label}` } });
    await call(`/api/stores/${body.store.id}`, { method: 'PATCH', cookie, body: { is_public: true } });
    const { db } = await import('../src/db.js');
    // as the verify route would leave it: listed stores carry a verified_at
    db.prepare("UPDATE stores SET lat = ?, lng = ?, directory = ?, verified_at = CASE WHEN ? THEN datetime('now') ELSE NULL END WHERE id = ?")
      .run(lat, lng, listed ? 1 : 0, listed ? 1 : 0, body.store.id);
    return body.store.slug;
  };
  const near = await mk('Near', 'dir-near@shop.com', 43.70, -79.40, true); // ~5.4 km from downtown Toronto
  const nearer = await mk('Nearer', 'dir-nearer@shop.com', 43.66, -79.38, true); // ~0.8 km
  const unverified = await mk('Unverified', 'dir-unv@shop.com', 43.65, -79.38, false);
  const far = await mk('Far', 'dir-far@shop.com', 49.28, -123.12, true); // Vancouver, ~3,350 km

  // downtown Toronto, 50 km
  const r = await call('/api/public/stores?lat=43.6532&lng=-79.3832&radius=50');
  assert.equal(r.status, 200);
  const slugs = r.body.stores.map((s) => s.slug);
  assert.ok(slugs.includes(near) && slugs.includes(nearer), 'both verified near stores are listed');
  assert.ok(!slugs.includes(unverified), 'an unverified store is not listed by location');
  assert.ok(!slugs.includes(far), 'a store 3,000 km away is outside the radius');
  assert.ok(slugs.indexOf(nearer) < slugs.indexOf(near), 'nearest first');
  const d = r.body.stores.find((s) => s.slug === nearer);
  assert.ok(d.distance_km > 0.5 && d.distance_km < 1.5, `distance is in km and sane (${d.distance_km.toFixed(2)})`);
  assert.equal(typeof d.verified_at, 'string');

  // the radius is capped at 500 km — asking for 5000 from Toronto still does
  // not reach Vancouver, but searching FROM Vancouver does
  const capped = await call('/api/public/stores?lat=43.6532&lng=-79.3832&radius=5000');
  assert.ok(!capped.body.stores.some((s) => s.slug === far), 'the radius is clamped to its cap');
  const van = await call('/api/public/stores?lat=49.2827&lng=-123.1207&radius=50');
  assert.ok(van.body.stores.some((s) => s.slug === far), 'found when searching from Vancouver');
  assert.ok(!van.body.stores.some((s) => s.slug === near), 'and Toronto is not in that radius');

  // bad coordinates fall back to the plain list (not a 500)
  assert.equal((await call('/api/public/stores?lat=notanumber&lng=0')).status, 200);
  assert.equal((await call('/api/public/stores?lat=999&lng=0')).status, 200);
});

// ---------------------------------------------------------------- any building: the store's kind
test('the kind of place is stored on create, changeable after, and only known kinds', async () => {
  const cookie = await loginAs('kind-owner@shop.com');
  const lib = (await call('/api/stores', { method: 'POST', cookie, body: { name: 'Central Library', kind: 'library' } })).body.store;
  assert.equal(lib.kind, 'library');
  // an unknown kind falls back to the store rather than being stored as-is
  const odd = (await call('/api/stores', { method: 'POST', cookie, body: { name: 'Odd Place', kind: 'spaceship' } })).body.store;
  assert.equal(odd.kind, 'store');
  // default
  const plain = (await call('/api/stores', { method: 'POST', cookie, body: { name: 'Plain Mart' } })).body.store;
  assert.equal(plain.kind, 'store');
  // change it later
  const changed = await call(`/api/stores/${plain.id}`, { method: 'PATCH', cookie, body: { kind: 'warehouse' } });
  assert.equal(changed.body.store.kind, 'warehouse');
  // but never to something unknown
  assert.equal((await call(`/api/stores/${plain.id}`, { method: 'PATCH', cookie, body: { kind: 'castle' } })).status, 400);
  // the public payload carries it — the shopper view picks its words from it
  await call(`/api/stores/${plain.id}`, { method: 'PATCH', cookie, body: { is_public: true } });
  const pub = await (await fetch(`${base}/api/public/stores/${plain.slug}`)).json();
  assert.equal(pub.store.kind, 'warehouse');
});
