/**
 * Stripe pay-as-you-go storage tests: pricing math, Checkout creation, return
 * confirmation, webhook signature verification, and idempotency between the
 * webhook and return-URL confirm.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHmac } from 'node:crypto';

process.env.NODE_ENV = 'test';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'storemap-stripe-'));
process.env.SESSION_SECRET = 'test-secret';
process.env.ENABLE_DEV_LOGIN = 'true';
process.env.PORT = '0';
process.env.PUBLIC_BASE_URL = 'https://item.place';
process.env.STRIPE_SECRET_KEY = 'sk_test_stub_123';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_stub_456';
process.env.STRIPE_STORAGE_CENTS_PER_200MB = '50';

const { createApp } = await import('../src/app.js');
const app = createApp();
const server = app.listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => new Promise((r) => server.close(r)));

const stripe = await import('../src/lib/stripe.js');

async function call(p, { method = 'GET', body, cookie, headers = {}, raw } = {}) {
  const res = await fetch(base + p, {
    method,
    headers: {
      ...(body !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* empty */ }
  return { status: res.status, body: json, text, res };
}

async function loginAs(email) {
  const r = await call('/api/auth/dev-login', { method: 'POST', body: { email } });
  const cookie = r.res.headers.getSetCookie().find((s) => s.startsWith('st_session=')).split(';')[0];
  return { cookie, user: r.body.user };
}

function signStripe(rawBody, secret = process.env.STRIPE_WEBHOOK_SECRET, ts = Math.floor(Date.now() / 1000)) {
  const sig = createHmac('sha256', secret).update(`${ts}.${rawBody}`, 'utf8').digest('hex');
  return `t=${ts},v1=${sig}`;
}

test('storagePriceCents charges 50¢ per 200 MB by default, scales linearly, and floors at Stripe 50¢ minimum', () => {
  assert.equal(stripe.storagePriceCents(200, 50), 50);
  assert.equal(stripe.storagePriceCents(400, 50), 100);
  assert.equal(stripe.storagePriceCents(1000, 50), 250);
  assert.equal(stripe.storagePriceCents(50, 50), 50); // Stripe $0.50 floor
  assert.equal(stripe.storagePriceCents(200, 5), 50); // low per-200MB rate still floors at $0.50
  assert.equal(stripe.storagePriceCents(4000, 5), 100);
});

test('safeReturnPath blocks open redirects and strips query strings', () => {
  assert.equal(stripe.safeReturnPath('/dashboard?foo=1'), '/dashboard');
  assert.equal(stripe.safeReturnPath('//evil.com'), '/dashboard');
  assert.equal(stripe.safeReturnPath('https://evil.com'), '/dashboard');
  assert.equal(stripe.safeReturnPath(''), '/dashboard');
});

test('verifyStripeSignature accepts valid and rotated v1, rejects tampered/stale/wrong secret', () => {
  const body = '{"id":"evt_1","type":"checkout.session.completed"}';
  const now = 1_700_000_000;
  const good = signStripe(body, 'whsec_secret', now);
  assert.equal(stripe.verifyStripeSignature(body, good, 'whsec_secret', now), true);
  // rotated secret: multiple v1 values, second matches
  const rotated = `t=${now},v1=${'0'.repeat(64)},${good.split(',')[1]}`;
  assert.equal(stripe.verifyStripeSignature(body, rotated, 'whsec_secret', now), true);
  // tampered body
  assert.equal(stripe.verifyStripeSignature(body + ' ', good, 'whsec_secret', now), false);
  // wrong secret
  assert.equal(stripe.verifyStripeSignature(body, good, 'whsec_other', now), false);
  // expired (> 5 min)
  assert.equal(stripe.verifyStripeSignature(body, good, 'whsec_secret', now + 301), false);
  // missing header
  assert.equal(stripe.verifyStripeSignature(body, '', 'whsec_secret', now), false);
});

test('/api/auth/me advertises stripe=true and stripeCentsPer200Mb=50 when configured', async () => {
  const me = await call('/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.providers.stripe, true);
  assert.equal(me.body.providers.stripeCentsPer200Mb, 50);
});

test('POST /api/auth/storage opens a 200 MB Checkout Session at $0.50 and confirm credits once (idempotent with webhook)', async () => {
  const { cookie, user } = await loginAs('payer@shop.com');
  const before = (await call('/api/auth/me', { cookie })).body.user.photo_bytes_quota;

  const sent = [];
  stripe.setStripeFetch(async (url, init) => {
    sent.push({ url, method: init?.method || 'GET', body: init?.body, auth: init?.headers?.Authorization });
    if (url.endsWith('/checkout/sessions') && init?.method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'cs_test_200mb_001', url: 'https://checkout.stripe.com/c/pay/cs_test_200mb_001' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.endsWith('/checkout/sessions/cs_test_200mb_001')) {
      return new Response(
        JSON.stringify({
          id: 'cs_test_200mb_001',
          payment_status: 'paid',
          client_reference_id: user.id,
          metadata: { kind: 'photo_storage', user_id: user.id, mb: '200' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('not found', { status: 404 });
  });

  // 1. Initiate checkout
  const start = await call('/api/auth/storage', {
    method: 'POST',
    cookie,
    body: { mb: 200, returnPath: '/dashboard' },
  });
  assert.equal(start.status, 200);
  assert.equal(start.body.checkout, true);
  assert.equal(start.body.url, 'https://checkout.stripe.com/c/pay/cs_test_200mb_001');
  assert.equal(start.body.amount_cents, 50);
  assert.equal(start.body.mb, 200);
  const form = new URLSearchParams(sent[0].body);
  assert.equal(form.get('mode'), 'payment');
  assert.equal(form.get('line_items[0][price_data][unit_amount]'), '50');
  assert.equal(form.get('metadata[mb]'), '200');
  assert.equal(form.get('metadata[user_id]'), user.id);
  assert.equal(form.get('success_url'), 'https://item.place/dashboard?storage=success&session_id={CHECKOUT_SESSION_ID}');

  // 2. Webhook arrives and credits 200 MB
  const eventPayload = JSON.stringify({
    id: 'evt_test_1',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_200mb_001',
        payment_status: 'paid',
        client_reference_id: user.id,
        metadata: { kind: 'photo_storage', user_id: user.id, mb: '200' },
      },
    },
  });
  // bad signature rejected with 401
  const badSig = await call('/api/webhooks/stripe', {
    method: 'POST',
    raw: eventPayload,
    headers: { 'stripe-signature': signStripe(eventPayload, 'whsec_wrong') },
  });
  assert.equal(badSig.status, 401);

  // valid signature credits 200 MB
  const wh1 = await call('/api/webhooks/stripe', {
    method: 'POST',
    raw: eventPayload,
    headers: { 'stripe-signature': signStripe(eventPayload) },
  });
  assert.equal(wh1.status, 200);
  assert.equal(wh1.body.result.credited, true);
  assert.equal(wh1.body.result.added, 200 * 1048576);

  // duplicate webhook does NOT double-credit
  const wh2 = await call('/api/webhooks/stripe', {
    method: 'POST',
    raw: eventPayload,
    headers: { 'stripe-signature': signStripe(eventPayload) },
  });
  assert.equal(wh2.status, 200);
  assert.equal(wh2.body.result.alreadyCredited, true);
  assert.equal(wh2.body.result.added, 0);

  // 3. Browser returns and calls /storage/confirm — also idempotent (no double-credit)
  const conf = await call('/api/auth/storage/confirm', {
    method: 'POST',
    cookie,
    body: { sessionId: 'cs_test_200mb_001' },
  });
  assert.equal(conf.status, 200);
  assert.equal(conf.body.alreadyCredited, true);
  assert.equal(conf.body.photo_bytes_quota, before + 200 * 1048576);

  // 4. Another user cannot claim this session
  const other = await loginAs('other@shop.com');
  const hijack = await call('/api/auth/storage/confirm', {
    method: 'POST',
    cookie: other.cookie,
    body: { sessionId: 'cs_test_200mb_001' },
  });
  assert.equal(hijack.status, 403);

  stripe.setStripeFetch(null);
});

test('confirm credits immediately when the user returns before the webhook arrives', async () => {
  const { cookie, user } = await loginAs('fast-return@shop.com');
  const before = (await call('/api/auth/me', { cookie })).body.user.photo_bytes_quota;
  stripe.setStripeFetch(async () =>
    new Response(
      JSON.stringify({
        id: 'cs_test_fast_002',
        payment_status: 'paid',
        client_reference_id: user.id,
        metadata: { kind: 'photo_storage', user_id: user.id, mb: '400' },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )
  );
  const conf = await call('/api/auth/storage/confirm', {
    method: 'POST',
    cookie,
    body: { sessionId: 'cs_test_fast_002' },
  });
  assert.equal(conf.status, 200);
  assert.equal(conf.body.alreadyCredited, false);
  assert.equal(conf.body.added, 400 * 1048576);
  assert.equal(conf.body.photo_bytes_quota, before + 400 * 1048576);
  stripe.setStripeFetch(null);
});
