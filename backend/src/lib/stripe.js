/**
 * Stripe Checkout for pay-as-you-go photo storage (no SDK — plain fetch +
 * Node's built-in HMAC).
 *
 * Pricing: Cloudflare R2 storage is $0.015/GB-month (~$0.003/mo for 200 MB),
 * while Stripe's minimum card charge is $0.50 USD (50 cents). The default rate
 * is therefore 50 cents per 200 MB pack (overridable via
 * STRIPE_STORAGE_CENTS_PER_200MB), and every Checkout charge is floored at
 * 50 cents so Stripe never rejects it with `amount_too_small`.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';
import { db } from '../db.js';

export const STORAGE_PACK_MB = 200;
export const STRIPE_MIN_CENTS = 50;
export const MB_BYTES = 1048576;
const STRIPE_API = 'https://api.stripe.com/v1';
const SIG_TOLERANCE_SEC = 300;
const SESSION_ID_RE = /^cs_[A-Za-z0-9_]{8,200}$/;

let stripeFetch = (...args) => globalThis.fetch(...args);
/** Test seam — swap the Stripe HTTP transport in tests. */
export function setStripeFetch(fn) {
  stripeFetch = fn || ((...args) => globalThis.fetch(...args));
}

/** Price in USD cents for `mb` megabytes at `centsPer200Mb` (floored at Stripe's $0.50 minimum). */
export function storagePriceCents(mb, centsPer200Mb = config.stripe.centsPer200Mb) {
  const rate = Math.max(1, Math.round(Number(centsPer200Mb) || STRIPE_MIN_CENTS));
  const scaled = Math.round((mb / STORAGE_PACK_MB) * rate);
  return Math.max(STRIPE_MIN_CENTS, scaled);
}

/** True when Stripe secret key is configured (pay-as-you-go charges via Checkout). */
export function stripeEnabled() {
  return Boolean(config.stripe.secretKey);
}

/** Safe same-origin return path for Checkout success/cancel URLs (blocks open redirects). */
export function safeReturnPath(raw) {
  const s = String(raw || '').trim();
  if (!s || !s.startsWith('/') || s.startsWith('//') || /[\r\n]/.test(s)) return '/dashboard';
  // strip existing query/hash so our ?storage=... params attach cleanly
  return s.split(/[?#]/)[0] || '/dashboard';
}

/**
 * Verify a `Stripe-Signature` header (`t=<unix>,v1=<hex>,...`) against the
 * exact raw request bytes. Accepts any matching `v1` (secret rotation) and
 * rejects timestamps older/newer than 5 minutes.
 */
export function verifyStripeSignature(rawBody, header, secret, nowSec = Math.floor(Date.now() / 1000)) {
  if (!header || !secret) return false;
  let timestamp = null;
  const v1s = [];
  for (const part of String(header).split(',')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k === 't') timestamp = v;
    else if (k === 'v1' && v) v1s.push(v);
  }
  const ts = Number(timestamp);
  if (!timestamp || !Number.isInteger(ts) || v1s.length === 0) return false;
  if (Math.abs(nowSec - ts) > SIG_TOLERANCE_SEC) return false;

  const payload = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
  const expected = createHmac('sha256', secret).update(`${timestamp}.${payload}`, 'utf8').digest('hex');
  const expBuf = Buffer.from(expected, 'utf8');
  return v1s.some((sig) => {
    const sigBuf = Buffer.from(sig, 'utf8');
    return sigBuf.length === expBuf.length && timingSafeEqual(sigBuf, expBuf);
  });
}

/** Create a one-time Stripe Checkout Session for adding `mb` MB of photo storage. */
export async function createStorageCheckout({ user, mb, returnPath, fetchImpl = stripeFetch }) {
  const secretKey = config.stripe.secretKey;
  if (!secretKey) throw new Error('Stripe is not configured');

  const cents = storagePriceCents(mb);
  const base = config.publicBaseUrl + safeReturnPath(returnPath);
  const params = new URLSearchParams();
  params.set('mode', 'payment');
  params.set('line_items[0][price_data][currency]', 'usd');
  params.set('line_items[0][price_data][unit_amount]', String(cents));
  params.set('line_items[0][price_data][product_data][name]', `Photo storage (+${mb} MB)`);
  params.set(
    'line_items[0][price_data][product_data][description]',
    `Adds ${mb} MB of photo storage (~${Math.round(mb * 5).toLocaleString()} photos) to your StoreMap account.`
  );
  params.set('line_items[0][quantity]', '1');
  params.set('client_reference_id', String(user.id));
  if (user.email && user.email.includes('@')) params.set('customer_email', user.email);
  params.set('metadata[kind]', 'photo_storage');
  params.set('metadata[user_id]', String(user.id));
  params.set('metadata[mb]', String(mb));
  params.set('success_url', `${base}?storage=success&session_id={CHECKOUT_SESSION_ID}`);
  params.set('cancel_url', `${base}?storage=cancel`);

  const res = await fetchImpl(`${STRIPE_API}/checkout/sessions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params.toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.url || !data?.id) {
    throw new Error(data?.error?.message || `Stripe Checkout failed (${res.status})`);
  }
  return { id: data.id, url: data.url, amount_cents: cents };
}

/** Retrieve a Checkout Session from Stripe (used on return to confirm payment). */
export async function fetchCheckoutSession(sessionId, fetchImpl = stripeFetch) {
  const secretKey = config.stripe.secretKey;
  if (!secretKey) throw new Error('Stripe is not configured');
  if (!SESSION_ID_RE.test(String(sessionId || ''))) throw new Error('Invalid Checkout session id');

  const res = await fetchImpl(`${STRIPE_API}/checkout/sessions/${encodeURIComponent(sessionId)}`, {
    headers: { Authorization: `Bearer ${secretKey}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.id) {
    throw new Error(data?.error?.message || `Could not verify Stripe session (${res.status})`);
  }
  return data;
}

/**
 * Idempotently credit a paid Checkout Session to the user's photo quota.
 * Uses `webhook_events` keyed by `stripe:session:<id>` so both the webhook and
 * the browser's return-URL confirm can race safely without ever double-crediting.
 */
export function creditStorageSession(session) {
  if (!session || typeof session.id !== 'string' || !session.id) {
    return { credited: false, reason: 'missing_session' };
  }
  if (session.payment_status !== 'paid') {
    return { credited: false, reason: 'unpaid' };
  }
  const meta = session.metadata || {};
  if (meta.kind !== 'photo_storage') {
    return { credited: false, reason: 'other_product' };
  }
  const userId = String(meta.user_id || session.client_reference_id || '');
  const mb = Math.round(Number(meta.mb ?? 0));
  if (!userId || !Number.isFinite(mb) || mb < 10 || mb > 10240) {
    return { credited: false, reason: 'invalid_metadata' };
  }
  const user = db.prepare('SELECT id, photo_bytes_used, photo_bytes_quota FROM users WHERE id = ?').get(userId);
  if (!user) return { credited: false, reason: 'unknown_user' };

  const key = `stripe:session:${session.id}`.slice(0, 200);
  const claim = db.prepare('INSERT OR IGNORE INTO webhook_events (id) VALUES (?)').run(key);
  if (claim.changes === 0) {
    return {
      credited: false,
      alreadyCredited: true,
      userId,
      mb,
      added: 0,
      photo_bytes_used: user.photo_bytes_used,
      photo_bytes_quota: user.photo_bytes_quota,
    };
  }
  const added = mb * MB_BYTES;
  db.prepare('UPDATE users SET photo_bytes_quota = photo_bytes_quota + ? WHERE id = ?').run(added, userId);
  const updated = db.prepare('SELECT photo_bytes_used, photo_bytes_quota FROM users WHERE id = ?').get(userId);
  return {
    credited: true,
    alreadyCredited: false,
    userId,
    mb,
    added,
    photo_bytes_used: updated.photo_bytes_used,
    photo_bytes_quota: updated.photo_bytes_quota,
  };
}

/** Handle a verified Stripe webhook event payload. */
export function handleStripeWebhookEvent(event) {
  const type = String(event?.type || '');
  if (type === 'checkout.session.completed' || type === 'checkout.session.async_payment_succeeded') {
    return { handled: true, type, ...creditStorageSession(event?.data?.object) };
  }
  return { handled: false, ignored: type || 'unknown' };
}
