/**
 * Stripe Checkout for pay-as-you-go photo storage (port of backend/src/lib/stripe.js).
 * No SDK — plain fetch + WebCrypto HMAC-SHA256.
 */
import type { Config, Env } from './config';
import { first } from './db';
import { fromUtf8, timingSafeEqual, toHex, utf8 } from './util';

export const STORAGE_PACK_MB = 200;
export const STRIPE_MIN_CENTS = 50;
export const MB_BYTES = 1048576;
const STRIPE_API = 'https://api.stripe.com/v1';
const SIG_TOLERANCE_SEC = 300;
const SESSION_ID_RE = /^cs_[A-Za-z0-9_]{8,200}$/;

export function storagePriceCents(mb: number, centsPer200Mb = STRIPE_MIN_CENTS): number {
  const rate = Math.max(1, Math.round(Number(centsPer200Mb) || STRIPE_MIN_CENTS));
  const scaled = Math.round((mb / STORAGE_PACK_MB) * rate);
  return Math.max(STRIPE_MIN_CENTS, scaled);
}

export function safeReturnPath(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s || !s.startsWith('/') || s.startsWith('//') || /[\r\n]/.test(s)) return '/dashboard';
  return s.split(/[?#]/)[0] || '/dashboard';
}

export async function verifyStripeSignature(
  rawBody: ArrayBuffer | Uint8Array | string,
  header: string | undefined,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!header || !secret) return false;
  let timestamp: string | null = null;
  const v1s: string[] = [];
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

  const payload = typeof rawBody === 'string' ? rawBody : fromUtf8(rawBody);
  const key = await crypto.subtle.importKey('raw', utf8(secret) as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8(`${timestamp}.${payload}`) as BufferSource));
  const expected = utf8(toHex(sig));
  return v1s.some((s) => timingSafeEqual(utf8(s), expected));
}

export async function createStorageCheckout(
  env: Env,
  cfg: Config,
  {
    user,
    mb,
    returnPath,
    fetchImpl = fetch,
  }: { user: { id: string; email?: string }; mb: number; returnPath?: unknown; fetchImpl?: typeof fetch },
): Promise<{ id: string; url: string; amount_cents: number }> {
  const secretKey = env.STRIPE_SECRET_KEY || '';
  if (!secretKey) throw new Error('Stripe is not configured');

  const cents = storagePriceCents(mb, cfg.stripe.centsPer200Mb);
  const base = cfg.publicBaseUrl + safeReturnPath(returnPath);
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
  const data = (await res.json().catch(() => ({}))) as { id?: string; url?: string; error?: { message?: string } };
  if (!res.ok || !data?.url || !data?.id) {
    throw new Error(data?.error?.message || `Stripe Checkout failed (${res.status})`);
  }
  return { id: data.id, url: data.url, amount_cents: cents };
}

export async function fetchCheckoutSession(
  env: Env,
  sessionId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Record<string, any>> {
  const secretKey = env.STRIPE_SECRET_KEY || '';
  if (!secretKey) throw new Error('Stripe is not configured');
  if (!SESSION_ID_RE.test(String(sessionId || ''))) throw new Error('Invalid Checkout session id');

  const res = await fetchImpl(`${STRIPE_API}/checkout/sessions/${encodeURIComponent(sessionId)}`, {
    headers: { Authorization: `Bearer ${secretKey}` },
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok || !data?.id) {
    throw new Error(data?.error?.message || `Could not verify Stripe session (${res.status})`);
  }
  return data;
}

export interface CreditResult {
  credited: boolean;
  alreadyCredited?: boolean;
  reason?: string;
  userId?: string;
  mb?: number;
  added?: number;
  photo_bytes_used?: number;
  photo_bytes_quota?: number;
}

/** Idempotently credit a paid Checkout Session to the user's photo quota. */
export async function creditStorageSession(env: Env, session: Record<string, any> | null | undefined): Promise<CreditResult> {
  if (!session || typeof session.id !== 'string' || !session.id) {
    return { credited: false, reason: 'missing_session' };
  }
  if (session.payment_status !== 'paid') {
    return { credited: false, reason: 'unpaid' };
  }
  const meta = (session.metadata || {}) as Record<string, unknown>;
  if (meta.kind !== 'photo_storage') {
    return { credited: false, reason: 'other_product' };
  }
  const userId = String(meta.user_id || session.client_reference_id || '');
  const mb = Math.round(Number(meta.mb ?? 0));
  if (!userId || !Number.isFinite(mb) || mb < 10 || mb > 10240) {
    return { credited: false, reason: 'invalid_metadata' };
  }
  const user = (await first(env, 'SELECT id, photo_bytes_used, photo_bytes_quota FROM users WHERE id = ?', userId)) as {
    id: string;
    photo_bytes_used?: number;
    photo_bytes_quota?: number;
  } | null;
  if (!user) return { credited: false, reason: 'unknown_user' };

  const key = `stripe:session:${session.id}`.slice(0, 200);
  const claim = await env.DB.prepare('INSERT OR IGNORE INTO webhook_events (id) VALUES (?)').bind(key).run();
  const changes = claim?.meta?.changes ?? 0;
  if (changes === 0) {
    return {
      credited: false,
      alreadyCredited: true,
      userId,
      mb,
      added: 0,
      photo_bytes_used: user.photo_bytes_used ?? 0,
      photo_bytes_quota: user.photo_bytes_quota ?? 0,
    };
  }
  const added = mb * MB_BYTES;
  await env.DB.prepare('UPDATE users SET photo_bytes_quota = photo_bytes_quota + ? WHERE id = ?').bind(added, userId).run();
  const updated = (await first(env, 'SELECT photo_bytes_used, photo_bytes_quota FROM users WHERE id = ?', userId)) as {
    photo_bytes_used?: number;
    photo_bytes_quota?: number;
  } | null;
  return {
    credited: true,
    alreadyCredited: false,
    userId,
    mb,
    added,
    photo_bytes_used: updated?.photo_bytes_used ?? 0,
    photo_bytes_quota: updated?.photo_bytes_quota ?? 0,
  };
}

export async function handleStripeWebhookEvent(env: Env, event: Record<string, any>): Promise<Record<string, unknown>> {
  const type = String(event?.type || '');
  if (type === 'checkout.session.completed' || type === 'checkout.session.async_payment_succeeded') {
    const res = await creditStorageSession(env, event?.data?.object);
    return { handled: true, type, ...res };
  }
  return { handled: false, ignored: type || 'unknown' };
}
