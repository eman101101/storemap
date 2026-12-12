/**
 * Stripe and the Photo plan: a subscription — see PHOTO_PLAN in config.ts for
 * the terms the site advertises. No SDK — plain fetch + WebCrypto HMAC-SHA256.
 *
 * The flow: Checkout (subscription mode) sends the browser to Stripe and back
 * to /api/auth/plan/confirm, which checks the session with Stripe and turns
 * the plan on at once (webhooks can lag a few seconds). From then on webhooks
 * keep the account in step with Stripe: `invoice.paid` on every renewal,
 * `customer.subscription.deleted` when it ends. Cancelling sets
 * cancel_at_period_end, so a cancelled plan runs to the date paid for.
 *
 * Every write here is idempotent — it sets the same end state however many
 * times it runs — so a replayed or concurrent webhook needs no dedupe.
 */
import type { Env } from './config';
import { PHOTO_PLAN } from './config';
import { first, run } from './db';
import { fromUtf8, timingSafeEqual, toHex, utf8 } from './util';
import { setPlanQuota } from './photos';
import type { UserRow } from './session';

const SIG_TOLERANCE_SEC = 300;
const SESSION_ID_RE = /^cs_[A-Za-z0-9_]{8,200}$/;
const SUB_ID_RE = /^sub_[A-Za-z0-9_]{8,200}$/;

type Fetch = typeof fetch;

/** Stripe's API — overridable so tests can stand a stub in its place. */
const api = (env: Env) => (env.STRIPE_API_BASE || 'https://api.stripe.com/v1').replace(/\/+$/, '');
const auth = (env: Env) => ({ Authorization: `Bearer ${env.STRIPE_SECRET_KEY || ''}` });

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

/** One Stripe API call, with Stripe's error message surfaced as an Error. */
async function stripeCall<T extends Record<string, any>>(
  env: Env,
  path: string,
  init: { method?: string; body?: string } = {},
  fetchImpl: Fetch = fetch,
): Promise<T> {
  const res = await fetchImpl(`${api(env)}${path}`, {
    method: init.method || 'GET',
    headers: { ...auth(env), ...(init.body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
    body: init.body,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new Error(data?.error?.message || `Stripe request failed (${res.status})`);
  return data;
}

/* ---- the Price the plan is sold by ---- */

let priceCheck: Promise<void> | null = null;

/**
 * The configured Price must be the plan the site advertises — a mismatch
 * would charge the wrong amount or for the wrong term, so checkout refuses
 * until it is fixed. Read from Stripe once per isolate.
 */
export function verifyPlanPrice(env: Env, fetchImpl: Fetch = fetch): Promise<void> {
  if (!priceCheck) {
    priceCheck = (async () => {
      const price = await stripeCall(env, `/prices/${encodeURIComponent(env.STRIPE_PHOTO_PRICE_ID || '')}`, {}, fetchImpl);
      const matches =
        price?.active === true &&
        price?.unit_amount === PHOTO_PLAN.priceCents &&
        price?.currency === PHOTO_PLAN.currency &&
        price?.recurring?.interval === PHOTO_PLAN.interval;
      if (!matches) {
        throw new Error(
          `STRIPE_PHOTO_PRICE_ID is not the plan's price: it must be an active $${(PHOTO_PLAN.priceCents / 100).toFixed(2)} ${PHOTO_PLAN.currency.toUpperCase()} price billed every ${PHOTO_PLAN.interval}`,
        );
      }
    })().catch((err) => {
      priceCheck = null; // a fix to the Price takes effect without a redeploy
      throw err;
    });
  }
  return priceCheck;
}

/* ---- plan state on the account ---- */

export interface PlanStatus {
  active: boolean;
  renews_at: string; // ISO date the current period is paid through ('' when none)
  cancel_at: string; // set once the user has cancelled: the plan ends then
  gb: number;
  price_cents: number;
}

export function planStatus(user: UserRow): PlanStatus {
  return {
    active: Boolean(user.photo_plan_active),
    renews_at: user.photo_plan_renews_at || '',
    cancel_at: user.photo_plan_cancel_at || '',
    gb: PHOTO_PLAN.gb,
    price_cents: PHOTO_PLAN.priceCents,
  };
}

/** Unix seconds from Stripe → ISO date ('' when there is none). */
const iso = (unixSeconds: unknown) =>
  Number.isFinite(Number(unixSeconds)) && Number(unixSeconds) > 0 ? new Date(Number(unixSeconds) * 1000).toISOString() : '';
const customerOf = (customer: unknown) =>
  typeof customer === 'string' ? customer : String((customer as { id?: string } | null)?.id || '');

export async function activatePlan(env: Env, p: {
  userId: string;
  customerId?: string;
  subscriptionId?: string;
  renewsAt?: string;
  /** null: leave the cancellation date alone. A string (even '') sets it. */
  cancelAt?: string | null;
}): Promise<void> {
  await run(
    env,
    `UPDATE users SET photo_plan_active = 1,
        stripe_customer_id     = CASE WHEN ? <> '' THEN ? ELSE stripe_customer_id END,
        stripe_subscription_id = CASE WHEN ? <> '' THEN ? ELSE stripe_subscription_id END,
        photo_plan_renews_at   = CASE WHEN ? <> '' AND (photo_plan_active = 0 OR ? > photo_plan_renews_at) THEN ? ELSE photo_plan_renews_at END,
        photo_plan_cancel_at   = CASE WHEN ? = 1 THEN ? ELSE photo_plan_cancel_at END
      WHERE id = ?`,
    p.customerId || '', p.customerId || '',
    p.subscriptionId || '', p.subscriptionId || '',
    p.renewsAt || '', p.renewsAt || '', p.renewsAt || '',
    p.cancelAt === null || p.cancelAt === undefined ? 0 : 1, p.cancelAt || '',
    p.userId,
  );
  await setPlanQuota(env, p.userId, true);
}

export async function deactivatePlan(env: Env, userId: string): Promise<void> {
  await run(
    env,
    "UPDATE users SET photo_plan_active = 0, stripe_subscription_id = '', photo_plan_renews_at = '', photo_plan_cancel_at = '' WHERE id = ?",
    userId,
  );
  await setPlanQuota(env, userId, false);
}

/** The account a subscription belongs to: by subscription, then customer, then
 *  the user id attached at checkout. */
async function userForSubscription(
  env: Env,
  s: { id?: string; customer?: unknown; metadata?: Record<string, unknown> },
): Promise<UserRow | null> {
  if (s.id) {
    const bySub = await first(env, 'SELECT * FROM users WHERE stripe_subscription_id = ?', s.id);
    if (bySub) return bySub as UserRow;
  }
  const customer = customerOf(s.customer);
  if (customer) {
    const byCustomer = await first(env, 'SELECT * FROM users WHERE stripe_customer_id = ?', customer);
    if (byCustomer) return byCustomer as UserRow;
  }
  const byMeta = String(s.metadata?.user_id || '');
  if (byMeta) return ((await first(env, 'SELECT * FROM users WHERE id = ?', byMeta)) as UserRow | null) ?? null;
  return null;
}

/* ---- called by the routes ---- */

/**
 * A plan call refused, and the status the browser is answered with: 400 a
 * session id that cannot be one, 403 another account's checkout, 409 a state
 * not ready yet (the payment has not completed; there is no subscription to
 * change), 503 Stripe not configured on this server. Anything else a plan call
 * throws is a call that failed — Stripe down, an answer that makes no sense —
 * and the route says to try again, keeping the detail for the log.
 */
export class PlanError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 409 | 503) {
    super(message);
    this.name = 'PlanError';
  }
}

const stripeNotConfigured = (): PlanError => new PlanError('Stripe is not configured', 503);

export async function createPlanCheckout(
  env: Env,
  publicBaseUrl: string,
  {
    user,
    returnPath,
    fetchImpl = fetch,
  }: { user: { id: string; email?: string; stripe_customer_id?: string }; returnPath?: unknown; fetchImpl?: Fetch },
): Promise<{ id: string; url: string }> {
  if (!env.STRIPE_SECRET_KEY) throw new Error('Stripe is not configured');
  await verifyPlanPrice(env, fetchImpl);

  const base = publicBaseUrl + safeReturnPath(returnPath);
  const params = new URLSearchParams();
  params.set('mode', 'subscription');
  params.set('line_items[0][price]', String(env.STRIPE_PHOTO_PRICE_ID || ''));
  params.set('line_items[0][quantity]', '1');
  params.set('client_reference_id', String(user.id));
  // a returning customer reuses their Stripe customer: one subscription history
  if (user.stripe_customer_id) params.set('customer', user.stripe_customer_id);
  else if (user.email && user.email.includes('@')) params.set('customer_email', user.email);
  params.set('subscription_data[metadata][user_id]', String(user.id));
  params.set('metadata[kind]', 'photo_plan');
  params.set('metadata[user_id]', String(user.id));
  params.set('success_url', `${base}?plan=success&session_id={CHECKOUT_SESSION_ID}`);
  params.set('cancel_url', `${base}?plan=cancel`);

  const session = await stripeCall<Record<string, any>>(
    env,
    '/checkout/sessions',
    { method: 'POST', body: params.toString() },
    fetchImpl,
  );
  if (!session?.url || !session?.id) throw new Error('Stripe returned no Checkout URL');
  return { id: session.id, url: session.url };
}

/** The browser is back from Checkout: check the session with Stripe and turn
 *  the plan on. Safe to call more than once. */
export async function confirmPlanCheckout(env: Env, userId: string, sessionId: string, fetchImpl: Fetch = fetch): Promise<PlanStatus> {
  if (!env.STRIPE_SECRET_KEY) throw stripeNotConfigured();
  if (!SESSION_ID_RE.test(String(sessionId || ''))) throw new PlanError('Invalid Checkout session id', 400);
  const session = await stripeCall<Record<string, any>>(env, `/checkout/sessions/${encodeURIComponent(sessionId)}`, {}, fetchImpl);
  const owner = String(session?.metadata?.user_id || session?.client_reference_id || '');
  if (owner !== userId) throw new PlanError('This checkout belongs to another account', 403);
  if (session?.mode !== 'subscription') throw new PlanError('This checkout is not a subscription', 400);
  if (session?.payment_status !== 'paid' && session?.payment_status !== 'no_payment_required') throw new PlanError('Payment has not completed yet', 409);
  const subscriptionId = String(session.subscription || '');
  if (!SUB_ID_RE.test(subscriptionId)) throw new Error('Stripe returned no subscription');
  // the subscription carries the dates the session does not
  const subscription = await stripeCall<Record<string, any>>(env, `/subscriptions/${encodeURIComponent(subscriptionId)}`, {}, fetchImpl);
  await activatePlan(env, {
    userId,
    customerId: customerOf(session.customer),
    subscriptionId,
    renewsAt: iso(subscription?.current_period_end),
    cancelAt: iso(subscription?.cancel_at),
  });
  return planStatus((await first(env, 'SELECT * FROM users WHERE id = ?', userId)) as UserRow);
}

/** Cancel (the plan runs to the date paid for) or un-cancel — in Stripe and here. */
export async function setPlanCancellation(env: Env, user: UserRow, cancel: boolean, fetchImpl: Fetch = fetch): Promise<PlanStatus> {
  if (!env.STRIPE_SECRET_KEY) throw stripeNotConfigured();
  if (!user.stripe_subscription_id || !SUB_ID_RE.test(user.stripe_subscription_id)) throw new PlanError('This account has no subscription to change', 409);
  const subscription = await stripeCall<Record<string, any>>(
    env,
    `/subscriptions/${encodeURIComponent(user.stripe_subscription_id)}`,
    { method: 'POST', body: new URLSearchParams({ cancel_at_period_end: cancel ? 'true' : 'false' }).toString() },
    fetchImpl,
  );
  await run(env, 'UPDATE users SET photo_plan_cancel_at = ? WHERE id = ?', iso(subscription?.cancel_at), user.id);
  return planStatus((await first(env, 'SELECT * FROM users WHERE id = ?', user.id)) as UserRow);
}

/** A link to Stripe's Customer Portal — the card, the invoices. It opens for a
 *  Stripe customer, so only an account that has been through Checkout has one. */
export async function createPortalSession(
  env: Env,
  publicBaseUrl: string,
  {
    user,
    returnPath,
    fetchImpl = fetch,
  }: { user: { id: string; stripe_customer_id?: string }; returnPath?: unknown; fetchImpl?: Fetch },
): Promise<{ url: string }> {
  if (!env.STRIPE_SECRET_KEY) throw new Error('Stripe is not configured');
  if (!user.stripe_customer_id) throw new Error('This account has no billing history');
  const params = new URLSearchParams();
  params.set('customer', user.stripe_customer_id);
  // where Stripe sends the browser back from its portal, as from Checkout
  params.set('return_url', publicBaseUrl + safeReturnPath(returnPath));

  const session = await stripeCall<Record<string, unknown>>(
    env,
    '/billing_portal/sessions',
    { method: 'POST', body: params.toString() },
    fetchImpl,
  );
  // the browser is sent to this as it is: it has to be a link to Stripe's pages, over https
  let usable = false;
  try {
    usable = new URL(String(session?.url || '')).protocol === 'https:';
  } catch {
    /* not a URL at all */
  }
  if (!usable) throw new Error('Stripe returned no portal URL');
  return { url: String(session.url) };
}

/* ---- webhooks ---- */

export async function handleStripeWebhookEvent(env: Env, event: Record<string, any>): Promise<Record<string, unknown>> {
  const type = String(event?.type || '');
  const obj = event?.data?.object || {};

  // The first invoice (moments after Checkout) and every renewal after it.
  if (type === 'invoice.paid') {
    const details = obj.parent?.subscription_details || {};
    const subscriptionId = String(details.parent || obj.subscription || '');
    const user = await userForSubscription(env, { id: subscriptionId, customer: obj.customer, metadata: details.metadata });
    if (!user) return { handled: false, type, reason: 'unknown_subscription' };
    await activatePlan(env, {
      userId: user.id,
      customerId: customerOf(obj.customer),
      subscriptionId,
      renewsAt: iso(obj.period_end),
    });
    return { handled: true, type, userId: user.id };
  }

  if (type === 'customer.subscription.created' || type === 'customer.subscription.updated') {
    const user = await userForSubscription(env, obj);
    if (!user) return { handled: false, type, reason: 'unknown_subscription' };
    // past_due keeps the plan on: Stripe is still retrying the payment, and
    // the subscription is deleted when it gives up
    const live = ['active', 'trialing', 'past_due'].includes(String(obj.status));
    if (live) {
      await activatePlan(env, {
        userId: user.id,
        customerId: customerOf(obj.customer),
        subscriptionId: String(obj.id || ''),
        renewsAt: iso(obj.current_period_end),
        // exact: a cancellation made (or undone) in Stripe's dashboard shows up here too
        cancelAt: iso(obj.cancel_at),
      });
    } else if (obj.status === 'canceled') {
      await deactivatePlan(env, user.id);
    }
    return { handled: true, type, userId: user.id, status: obj.status };
  }

  if (type === 'customer.subscription.deleted') {
    const user = await userForSubscription(env, obj);
    if (user) await deactivatePlan(env, user.id);
    return { handled: true, type, userId: user?.id ?? null };
  }

  return { handled: false, ignored: type || 'unknown' };
}
