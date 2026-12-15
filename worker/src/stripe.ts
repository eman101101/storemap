/**
 * Stripe and the membership: a subscription, sold through Managed Payments —
 * Stripe is the merchant of record and sees to the sales tax, VAT and GST of
 * it. See MEMBERSHIP in config.ts for the terms the site advertises. No SDK:
 * plain fetch + WebCrypto HMAC-SHA256, every call naming the API version
 * Managed Payments was released in.
 *
 * The flow: the first checkout makes the membership's products in Stripe —
 * a year's and a month's, each with a tax code, as Managed Payments needs —
 * and remembers their Prices. Then Checkout (subscription mode) sends the
 * browser to Stripe and back to /api/auth/plan/confirm, which reads the
 * session back from Stripe and turns the membership on at once (webhooks can
 * lag a few seconds). From then on webhooks keep the account in step with
 * Stripe. Cancelling sets cancel_at_period_end, so a cancelled membership
 * runs to the date paid for.
 *
 * The first checkout of an account starts a free trial and asks for no card
 * (`payment_method_collection=if_required`). A trial with no card behind it
 * cancels itself the day it ends — nothing is ever charged unasked — and the
 * account is back on the free plan. An account has one trial: every checkout
 * after it takes payment straight away.
 *
 * Nothing here trusts a request or an event to arrive once, in order, or
 * after the write that came before it:
 *   — every call that changes something at Stripe is recorded first, under
 *     an id of our own, and sent with that id as its idempotency key. A
 *     request sent again is answered from the record if it completed, and
 *     otherwise sent again — the same parameters, the same key — so Stripe
 *     answers with what the first attempt made;
 *   — that id is also the checkout's client_reference_id and sits in its
 *     subscription's metadata, so an event finds its record by our own
 *     reference and never by searching Stripe;
 *   — an event is trusted only to say WHICH object changed. The object is
 *     read back from Stripe before anything is stored of it;
 *   — the account takes a subscription's state under a compare-and-set on
 *     when it was last read, so an older event cannot overwrite a newer one;
 *   — an event is marked processed in the same transaction that applies it.
 *     What could not be applied is an error, so Stripe sends it again.
 */
import type { Env, MembershipInterval } from './config';
import { MEMBERSHIP, STRIPE_API_VERSION } from './config';
import { all, first, run } from './db';
import { fromUtf8, timingSafeEqual, toHex, utf8 } from './util';
import { FREE_PHOTO_BYTES, PLAN_PHOTO_BYTES } from './photos';
import type { UserRow } from './session';

const SIG_TOLERANCE_SEC = 300;
const SESSION_ID_RE = /^cs_[A-Za-z0-9_]{8,200}$/;
const SUB_ID_RE = /^sub_[A-Za-z0-9_]{8,200}$/;
/** A request key as the browser sends one. It becomes part of an idempotency key, so it is short and plain. */
const REQUEST_KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;
/** How long one call to Stripe may take before it is given up — as not known. */
const STRIPE_TIMEOUT_MS = 20_000;
/** The statuses a subscription is a membership under — Stripe's own words. */
const LIVE = ['trialing', 'active', 'past_due'];
/** The statuses Stripe never moves a subscription out of. */
const FINAL = ['canceled', 'incomplete_expired'];
const isLive = (status: string) => LIVE.includes(status);
const isFinal = (status: string) => FINAL.includes(status);

type Fetch = typeof fetch;
const nowIso = () => new Date().toISOString();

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

/* ---- Stripe's API ---- */

/** Stripe's API — overridable so tests can stand a stub in its place. */
const api = (env: Env) => (env.STRIPE_API_BASE || 'https://api.stripe.com/v1').replace(/\/+$/, '');
const auth = (env: Env) => ({ Authorization: `Bearer ${env.STRIPE_SECRET_KEY || ''}` });

/** A refusal from Stripe: what it said, the status it said it by, and its code. */
export class StripeError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
    this.name = 'StripeError';
  }
}

/**
 * One Stripe API call. Every call names its API version and carries the
 * secret from the server's configuration, where it stays — it is in no
 * answer, no log line and nothing sent to the browser. A call that changes
 * something goes with its idempotency key. A call that has not answered in
 * time is thrown as unknown, not failed: it may have happened, and whoever
 * retries asks again under the same key.
 */
async function stripeCall<T extends Record<string, any>>(
  env: Env,
  path: string,
  init: { method?: string; body?: string; idempotencyKey?: string } = {},
  fetchImpl: Fetch = fetch,
): Promise<T> {
  const res = await fetchImpl(`${api(env)}${path}`, {
    method: init.method || 'GET',
    headers: {
      ...auth(env),
      'Stripe-Version': String(env.STRIPE_API_VERSION || '').trim() || STRIPE_API_VERSION,
      ...(init.body != null ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      ...(init.idempotencyKey ? { 'Idempotency-Key': init.idempotencyKey } : {}),
    },
    body: init.body,
    signal: AbortSignal.timeout(STRIPE_TIMEOUT_MS),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; code?: string; type?: string } };
  if (!res.ok) throw new StripeError(data?.error?.message || `Stripe request failed (${res.status})`, res.status, String(data?.error?.code || data?.error?.type || ''));
  return data;
}

/** A request key from the browser, or one made here: the identity of one press of a button. */
const requestKeyOf = (raw: unknown): string => (REQUEST_KEY_RE.test(String(raw || '')) ? String(raw) : crypto.randomUUID());

interface StripeOperation<T> {
  /** The operation's identity: the row's id, and the idempotency key. */
  id: string;
  kind: string;
  userId?: string;
  /** The parameters, exactly as they are sent — and sent again. */
  request: string;
  /** The stored answer, if it is one that can stand for the operation's result. */
  answer: (stored: unknown) => T | null;
  /** The call, made under the key. */
  send: (idempotencyKey: string) => Promise<T>;
}

/**
 * A call that changes something at Stripe, recorded before it is made. The
 * row is the operation. A request that arrives again under the same id gets
 * the stored answer if the first one completed — nothing new is made — and
 * is otherwise sent again, exactly as recorded, so Stripe answers with what
 * the first attempt made whether or not its answer ever arrived here. An id
 * asked for a different request is refused, as Stripe itself refuses it.
 */
async function runStripeOperation<T>(env: Env, op: StripeOperation<T>): Promise<T> {
  await env.DB.prepare("INSERT INTO billing_operations (id, kind, user_id, state, request) VALUES (?, ?, ?, 'started', ?) ON CONFLICT(id) DO NOTHING")
    .bind(op.id, op.kind, op.userId || '', op.request)
    .run();
  const row = (await first(env, 'SELECT request, state, result FROM billing_operations WHERE id = ?', op.id))!;
  if (row.request !== op.request) throw new PlanError('This request was already used for something else. Start again.', 409);
  if (row.state === 'done') {
    const stored = op.answer(JSON.parse(String(row.result || 'null')));
    if (stored !== null) return stored;
  }
  const result = await op.send(op.id);
  await env.DB.prepare("UPDATE billing_operations SET state = 'done', result = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(result), nowIso(), op.id).run();
  return result;
}

/* ---- the products and Prices the membership is sold by ---- */

/** A Price named in the environment sells its interval instead of one the app makes. */
const PRICE_ENV: Record<MembershipInterval, 'STRIPE_YEAR_PRICE_ID' | 'STRIPE_MONTH_PRICE_ID'> = {
  year: 'STRIPE_YEAR_PRICE_ID',
  month: 'STRIPE_MONTH_PRICE_ID',
};
const priced = (env: Env, interval: MembershipInterval): string => String(env[PRICE_ENV[interval]] || '').trim();
const billed = (interval: 'year' | 'month'): string => (interval === 'year' ? 'yearly' : 'monthly');

const priceChecks = new Map<string, { at: number; check: Promise<void> }>();
/** How long a Price's good terms stand: the next checkout after this reads the Price again. */
const PRICE_CHECK_MS = 10 * 60_000;
/** A check is remembered per Price, on the Stripe account it was read from. */
const priceCheckKey = (env: Env, priceId: string) => `${api(env)}|${env.STRIPE_SECRET_KEY || ''}|${priceId}`;

/**
 * The Price an interval is sold by must be the terms the site advertises — a
 * mismatch would charge the wrong amount or for the wrong term, so checkout
 * refuses until it is fixed. Read from Stripe, and remembered for a few
 * minutes so that a checkout does not wait on it twice — and checked even
 * for a Price the app made itself: its terms can be changed in Stripe's
 * dashboard.
 */
export function verifyPrice(env: Env, priceId: string, interval: MembershipInterval, fetchImpl: Fetch = fetch): Promise<void> {
  const key = priceCheckKey(env, priceId);
  const remembered = priceChecks.get(key);
  let check = remembered && Date.now() - remembered.at < PRICE_CHECK_MS ? remembered.check : undefined;
  if (!check) {
    check = (async () => {
      const terms = MEMBERSHIP.prices[interval];
      const price = await stripeCall(env, `/prices/${encodeURIComponent(priceId)}`, {}, fetchImpl);
      const matches =
        price?.id === priceId &&
        price?.active === true &&
        price?.unit_amount === terms.priceCents &&
        price?.currency === MEMBERSHIP.currency &&
        price?.recurring?.interval === terms.interval;
      if (!matches) {
        throw new Error(
          `${priceId} is not the membership's price: it must be an active $${(terms.priceCents / 100).toFixed(2)} ${MEMBERSHIP.currency.toUpperCase()} price billed ${billed(terms.interval)}`,
        );
      }
    })().catch((err) => {
      priceChecks.delete(key); // a fix to the Price takes effect without a redeploy
      throw err;
    });
    priceChecks.set(key, { at: Date.now(), check });
  }
  return check;
}

interface MadePrice {
  product: string;
  price: string;
}
const madePrice = (stored: unknown): MadePrice | null => {
  const s = stored as Partial<MadePrice> | null;
  return typeof s?.price === 'string' && s.price ? { product: String(s.product || ''), price: s.price } : null;
};

/**
 * Make the membership's product for an interval in Stripe, with its Price:
 * the tax code is what lets Stripe, as merchant of record, tax the sale.
 * Made once for the Stripe account. The terms are the operation's identity,
 * so a retry — or two isolates asking at once — is answered with the one
 * product, and a change of terms makes a new one rather than moving a Price
 * that members are already on.
 */
async function makeMembershipProduct(env: Env, interval: MembershipInterval, fetchImpl: Fetch): Promise<MadePrice> {
  const terms = MEMBERSHIP.prices[interval];
  const params = new URLSearchParams();
  params.set('name', `${MEMBERSHIP.productName} — ${billed(interval)}`);
  params.set('description', MEMBERSHIP.productDescription);
  params.set('tax_code', MEMBERSHIP.taxCode);
  params.set('default_price_data[unit_amount]', String(terms.priceCents));
  params.set('default_price_data[currency]', MEMBERSHIP.currency);
  params.set('default_price_data[recurring][interval]', terms.interval);
  return runStripeOperation(
    env,
    {
      id: `product:membership:${interval}:${terms.priceCents}${MEMBERSHIP.currency}`,
      kind: 'product',
      request: params.toString(),
      answer: madePrice,
      send: async (key) => {
        const product = await stripeCall<Record<string, any>>(env, '/products', { method: 'POST', body: params.toString(), idempotencyKey: key }, fetchImpl);
        const price = String(product?.default_price || '');
        if (!product?.id || !price) throw new Error('Stripe returned no Price for the membership product');
        return { product: String(product.id), price };
      },
    },
  );
}

/**
 * The Price an interval is sold by: one named in the environment, else one
 * the app has made — making it now if it never has. Either way it is
 * checked to be the advertised terms before anything is sold by it.
 */
async function membershipPrice(env: Env, interval: MembershipInterval, fetchImpl: Fetch): Promise<string> {
  const named = priced(env, interval);
  if (named) {
    await verifyPrice(env, named, interval, fetchImpl);
    return named;
  }
  const { price } = await makeMembershipProduct(env, interval, fetchImpl);
  await verifyPrice(env, price, interval, fetchImpl);
  return price;
}

/* ---- membership state on the account ---- */

export interface MembershipStatus {
  /** free: the free plan · trial: the free days before paying · member: paid, or given by hand */
  state: 'free' | 'trial' | 'member';
  /** a trial or a member: everything is unlocked */
  active: boolean;
  /** the trial's last day ('' when none is running) */
  trial_ends_at: string;
  /** ISO date the current period is paid through — or, in a trial, its last day ('' when neither) */
  renews_at: string;
  /** set once the member has cancelled: it ends then */
  cancel_at: string;
  interval: MembershipInterval | '';
  price_cents: number;
  gb: number;
  /** this account has had its trial */
  trial_used: boolean;
  /** a membership given by hand runs through this date ('' when none) */
  gifted_until: string;
  /**
   * Stripe's own word for the subscription's state, as last read from it:
   * trialing, active, past_due (a payment Stripe is still retrying — the
   * member's to put right), unpaid, incomplete, paused. '' with no
   * subscription behind the account.
   */
  status: string;
}

const intervalOf = (v: unknown): MembershipInterval | '' => (v === 'year' || v === 'month' ? v : '');
const priceOf = (interval: MembershipStatus['interval']): number => MEMBERSHIP.prices[interval || 'year'].priceCents;

export function membershipStatus(user: UserRow): MembershipStatus {
  const gifted = user.member_until || '';
  const today = new Date().toISOString().slice(0, 10);
  const active = Boolean(user.photo_plan_active) || gifted.slice(0, 10) >= today;
  const trialling = active && Boolean(user.photo_plan_active) && Boolean(user.membership_trial_ends_at);
  const interval = intervalOf(user.membership_interval);
  return {
    state: !active ? 'free' : trialling ? 'trial' : 'member',
    active,
    trial_ends_at: trialling ? String(user.membership_trial_ends_at) : '',
    renews_at: active ? user.photo_plan_renews_at || '' : '',
    cancel_at: active ? user.photo_plan_cancel_at || '' : '',
    interval,
    price_cents: priceOf(interval),
    gb: MEMBERSHIP.gb,
    trial_used: Boolean(user.membership_trial_used_at),
    gifted_until: gifted,
    status: String(user.membership_status || ''),
  };
}

/** Unix seconds from Stripe → ISO date ('' when there is none). */
const iso = (unixSeconds: unknown) =>
  Number.isFinite(Number(unixSeconds)) && Number(unixSeconds) > 0 ? new Date(Number(unixSeconds) * 1000).toISOString() : '';
const customerOf = (customer: unknown) =>
  typeof customer === 'string' ? customer : String((customer as { id?: string } | null)?.id || '');

/**
 * One subscription as Stripe has it now. `readAt` is the moment this was
 * read: the account takes a state only if nothing read later has landed
 * already (applySubscription).
 */
interface SubscriptionState {
  id: string;
  customerId: string;
  status: string;
  interval: MembershipInterval | '';
  currentPeriodEnd: string;
  trialEnd: string;
  cancelAt: string;
  /** the account's id, attached at checkout */
  reference: string;
  priceId: string;
  unitAmount: number;
  currency: string;
  readAt: string;
}

/**
 * Read a subscription back from Stripe — the object that owns the
 * membership's state. An event passes only its id. One exception: a
 * subscription whose first payment never completed is deleted at Stripe and
 * cannot be read; the event's word for that is final, and is taken. Any
 * other subscription Stripe says it has not got is gone for good, which is
 * not a matter of waiting for it.
 */
async function readSubscription(env: Env, subscriptionId: string, fetchImpl: Fetch, eventStatus = ''): Promise<SubscriptionState> {
  let s: Record<string, any>;
  try {
    s = await stripeCall<Record<string, any>>(env, `/subscriptions/${encodeURIComponent(subscriptionId)}`, {}, fetchImpl);
  } catch (err) {
    if (err instanceof StripeError && err.status === 404) {
      if (eventStatus === 'incomplete_expired') s = { id: subscriptionId, status: 'incomplete_expired' };
      else throw new StripeMissing();
    } else throw err;
  }
  const price = s?.items?.data?.[0]?.price ?? {};
  return {
    id: subscriptionId,
    customerId: customerOf(s?.customer),
    status: String(s?.status || ''),
    interval: intervalOf(price?.recurring?.interval) || intervalOf(s?.metadata?.interval),
    currentPeriodEnd: iso(s?.current_period_end),
    trialEnd: iso(s?.trial_end),
    cancelAt: iso(s?.cancel_at),
    reference: String(s?.metadata?.user_id || ''),
    priceId: String(price?.id || ''),
    unitAmount: Number(price?.unit_amount),
    currency: String(price?.currency || ''),
    readAt: nowIso(),
  };
}

/**
 * Put the account on a subscription as Stripe last said it is. The write
 * lands only if nothing read later has landed first — a compare-and-set on
 * the moment of the last read — so an event handled slowly cannot undo what
 * a newer one wrote. Whatever must happen with it goes in the same
 * transaction, and so never happens without it: the event marked processed,
 * a checkout marked complete.
 *
 * What came of it: `applied`; `superseded` when a later read had already
 * landed (the account is the fresher for it); `another` when the event told
 * of a subscription this account is not on, and so is not the state of
 * anything here.
 */
async function applySubscription(
  env: Env,
  user: UserRow,
  s: SubscriptionState,
  withStatements: D1PreparedStatement[] = [],
): Promise<{ applied: boolean; superseded?: boolean; another?: boolean }> {
  const held = String(user.stripe_subscription_id || '');
  const live = isLive(s.status);
  // the state of a subscription this account does not hold is not this account's state:
  // an earlier one ending after a new one began must not end the new one, and two live
  // subscriptions at once is for the operator to untangle (settleCheckout ends a second
  // paid one) — not something to write over a member's account
  if (held && held !== s.id) return { applied: false, another: true };

  const now = s.readAt;
  const trialEndsAt = s.status === 'trialing' ? s.trialEnd || s.currentPeriodEnd : '';
  const ended = !live && isFinal(s.status);
  // a subscription that has not finished paying (incomplete, unpaid) is kept attached — it may yet
  const statement = live
    ? env.DB.prepare(
        `UPDATE users SET
           photo_plan_active = 1,
           stripe_customer_id = CASE WHEN ? <> '' THEN ? ELSE stripe_customer_id END,
           stripe_subscription_id = ?,
           membership_interval = CASE WHEN ? <> '' THEN ? ELSE membership_interval END,
           photo_plan_renews_at = ?,
           photo_plan_cancel_at = ?,
           membership_trial_ends_at = ?,
           membership_trial_used_at = CASE WHEN ? <> '' AND membership_trial_used_at = '' THEN ? ELSE membership_trial_used_at END,
           photo_bytes_quota = MAX(photo_bytes_quota, ?),
           membership_status = ?,
           membership_synced_at = ?
         WHERE id = ? AND (membership_synced_at = '' OR membership_synced_at <= ?)`,
      ).bind(
        s.customerId, s.customerId,
        s.id,
        s.interval, s.interval,
        s.currentPeriodEnd,
        s.cancelAt,
        trialEndsAt,
        trialEndsAt, now,
        PLAN_PHOTO_BYTES,
        s.status, now,
        user.id, now,
      )
    : env.DB.prepare(
        `UPDATE users SET
           photo_plan_active = 0,
           stripe_subscription_id = ?,
           photo_plan_renews_at = '',
           photo_plan_cancel_at = '',
           membership_trial_ends_at = '',
           membership_interval = CASE WHEN ? = 1 THEN '' ELSE membership_interval END,
           photo_bytes_quota = ?,
           membership_status = ?,
           membership_synced_at = ?
         WHERE id = ? AND (membership_synced_at = '' OR membership_synced_at <= ?)`,
      ).bind(ended ? '' : s.id, ended ? 1 : 0, FREE_PHOTO_BYTES, ended ? '' : s.status, now, user.id, now);
  const [written] = await env.DB.batch([statement, ...withStatements]);
  const applied = Number(written?.meta?.changes ?? 0) > 0;
  return applied ? { applied: true } : { applied: false, superseded: true };
}

/** The account a subscription belongs to: by our reference on it first — the account id attached at checkout — then by the subscription and the customer stored with an account. */
async function accountForSubscription(env: Env, s: { id: string; customerId: string; reference: string }): Promise<UserRow | null> {
  if (s.reference) {
    const byReference = await first(env, 'SELECT * FROM users WHERE id = ?', s.reference);
    if (byReference) return byReference as UserRow;
  }
  const bySubscription = s.id ? await first(env, 'SELECT * FROM users WHERE stripe_subscription_id = ?', s.id) : null;
  if (bySubscription) return bySubscription as UserRow;
  const byCustomer = s.customerId ? await first(env, 'SELECT * FROM users WHERE stripe_customer_id = ?', s.customerId) : null;
  return (byCustomer as UserRow | null) ?? null;
}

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

/** Stripe's object is not the one this record was made as. Nothing is applied of it; the operator is told. */
class StripeMismatch extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StripeMismatch';
  }
}

/** An event told of a subscription Stripe no longer has. Not a matter of waiting: there is nothing to read. */
class StripeMissing extends Error {
  constructor() {
    super('Stripe has no such subscription');
    this.name = 'StripeMissing';
  }
}

const stripeNotConfigured = (): PlanError => new PlanError('Stripe is not configured', 503);
const STILL_PROCESSING = 'Payment is still being processed — the membership starts as soon as it clears';

/* ---- checkouts: the record of each one, made before Stripe is asked ---- */

interface CheckoutRecord {
  id: string;
  user_id: string;
  interval: MembershipInterval;
  trial: number;
  price_id: string;
  amount_cents: number;
  currency: string;
  /** started · open (Stripe has made the session) · complete · expired · duplicate */
  state: string;
  session_id: string;
  customer_id: string;
  subscription_id: string;
  request: string;
  result: string;
}

interface CheckoutAnswer {
  id: string;
  url: string;
}

const checkoutById = async (env: Env, id: string): Promise<CheckoutRecord | null> =>
  (await first(env, 'SELECT * FROM membership_checkouts WHERE id = ?', id)) as CheckoutRecord | null;
const checkoutBySession = async (env: Env, sessionId: string): Promise<CheckoutRecord | null> =>
  sessionId ? ((await first(env, 'SELECT * FROM membership_checkouts WHERE session_id = ?', sessionId)) as CheckoutRecord | null) : null;
/** The link Stripe made for a checkout, as it was saved — whatever has come of the checkout since. */
const answerOf = (record: CheckoutRecord): CheckoutAnswer | null => {
  try {
    const a = JSON.parse(record.result) as Partial<CheckoutAnswer>;
    return typeof a?.id === 'string' && typeof a.url === 'string' && a.url ? { id: a.id, url: a.url } : null;
  } catch {
    return null;
  }
};

/**
 * One checkout open at a time, an account: a link left open in another tab
 * is expired at Stripe before a new one is made, so that two cannot both be
 * paid for. It is done as it can be — Stripe refusing to expire one is
 * logged, and is no reason to refuse the new checkout, which a completed
 * payment still answers for (settleCheckout).
 */
async function expireEarlierCheckouts(env: Env, userId: string, keepId: string, fetchImpl: Fetch): Promise<void> {
  const open = (await all(env, "SELECT id, session_id FROM membership_checkouts WHERE user_id = ? AND state = 'open' AND id <> ?", userId, keepId)) as { id: string; session_id: string }[];
  for (const row of open) {
    if (!SESSION_ID_RE.test(row.session_id)) continue;
    try {
      const session = await stripeCall<Record<string, any>>(env, `/checkout/sessions/${encodeURIComponent(row.session_id)}/expire`, { method: 'POST', body: '', idempotencyKey: `expire:${row.id}` }, fetchImpl);
      const state = String(session?.status || '') === 'complete' ? 'complete' : 'expired';
      await run(env, 'UPDATE membership_checkouts SET state = ?, updated_at = ? WHERE id = ?', state, nowIso(), row.id);
    } catch (err) {
      console.error(`Membership: an earlier checkout of an account could not be expired (${(err as Error).message})`);
    }
  }
}

/** The Checkout Session exactly as it is asked for — and asked for again, unchanged, on a retry. */
function checkoutParams(
  env: Env,
  p: { user: { id: string; email?: string; stripe_customer_id?: string }; checkoutId: string; interval: MembershipInterval; priceId: string; trial: boolean; base: string },
): URLSearchParams {
  const params = new URLSearchParams();
  params.set('mode', 'subscription');
  params.set('line_items[0][price]', p.priceId);
  params.set('line_items[0][quantity]', '1');
  // Stripe as merchant of record: the tax of the sale is worked out and taken by it
  if (String(env.STRIPE_MANAGED_PAYMENTS || '').trim().toLowerCase() !== 'off') params.set('managed_payments[enabled]', 'true');
  // our own reference: how an event finds this checkout's record
  params.set('client_reference_id', p.checkoutId);
  // a returning customer reuses their Stripe customer: one subscription history
  if (p.user.stripe_customer_id) params.set('customer', p.user.stripe_customer_id);
  else if (p.user.email && p.user.email.includes('@')) params.set('customer_email', p.user.email);
  if (p.trial) {
    params.set('payment_method_collection', 'if_required');
    params.set('subscription_data[trial_period_days]', String(MEMBERSHIP.trialDays));
    // a trial nobody has put a card behind ends as a trial: nothing is charged
    params.set('subscription_data[trial_settings][end_behavior][missing_payment_method]', 'cancel');
  }
  params.set('subscription_data[metadata][user_id]', p.user.id);
  params.set('subscription_data[metadata][checkout_id]', p.checkoutId);
  params.set('subscription_data[metadata][interval]', p.interval);
  params.set('metadata[kind]', 'membership');
  params.set('metadata[user_id]', p.user.id);
  params.set('metadata[interval]', p.interval);
  params.set('success_url', `${p.base}?plan=success&session_id={CHECKOUT_SESSION_ID}`);
  params.set('cancel_url', `${p.base}?plan=cancel`);
  return params;
}

/**
 * Start a subscription: the Stripe Checkout URL to send the browser to.
 * `trial` asks Stripe for the free days and for no card until they are over.
 * `requestKey` is the browser's name for this one attempt — the same key on
 * a retry is the same checkout, answered with the link already made.
 *
 * The checkout is recorded before Stripe is asked for it: the record's id is
 * the idempotency key of the call and the session's client_reference_id.
 */
export async function createMembershipCheckout(
  env: Env,
  publicBaseUrl: string,
  {
    user,
    interval = 'year',
    trial = false,
    returnPath,
    requestKey,
    fetchImpl = fetch,
  }: {
    user: { id: string; email?: string; stripe_customer_id?: string };
    interval?: MembershipInterval;
    trial?: boolean;
    returnPath?: unknown;
    requestKey?: unknown;
    fetchImpl?: Fetch;
  },
): Promise<CheckoutAnswer> {
  if (!env.STRIPE_SECRET_KEY) throw stripeNotConfigured();
  const id = `checkout:${user.id}:${requestKeyOf(requestKey)}`;
  const prior = await checkoutById(env, id);
  if (prior && (prior.interval !== interval || Boolean(prior.trial) !== trial)) {
    throw new PlanError('This checkout request was already used for another plan. Start again.', 409);
  }
  const priceId = await membershipPrice(env, interval, fetchImpl);

  const request = checkoutParams(env, {
    user, checkoutId: id, interval, priceId, trial,
    base: publicBaseUrl + safeReturnPath(returnPath),
  }).toString();

  const inserted = await env.DB.prepare(
    "INSERT INTO membership_checkouts (id, user_id, interval, trial, price_id, amount_cents, currency, state, request) VALUES (?, ?, ?, ?, ?, ?, ?, 'started', ?) ON CONFLICT(id) DO NOTHING",
  ).bind(id, user.id, interval, trial ? 1 : 0, priceId, MEMBERSHIP.prices[interval].priceCents, MEMBERSHIP.currency, request).run();
  // the key is the identity of the request: used before for another plan, it is refused before anything more is made
  const record = (await checkoutById(env, id))!;
  if (record.request !== request) throw new PlanError('This checkout request was already used for another plan. Start again.', 409);
  const made = answerOf(record);
  if (made) return made; // Stripe has made the session: the same link, and nothing made twice
  // complete already — an event got here first — and the link never saved: asking again is
  // how it is got back, as Stripe answers a key with what it first made. Anything else is over.
  if (record.state !== 'started' && record.state !== 'complete') throw new PlanError('This checkout has already been used', 409);

  if (Number(inserted.meta?.changes ?? 0) > 0) await expireEarlierCheckouts(env, user.id, id, fetchImpl);

  // sent as recorded, under the record's id: if the first attempt's answer never arrived,
  // Stripe answers with the session it made then
  const session = await stripeCall<Record<string, any>>(env, '/checkout/sessions', { method: 'POST', body: record.request, idempotencyKey: record.id }, fetchImpl);
  if (!session?.url || !SESSION_ID_RE.test(String(session?.id || ''))) throw new Error('Stripe returned no Checkout URL');
  const answer: CheckoutAnswer = { id: String(session.id), url: String(session.url) };
  await env.DB.prepare(
    "UPDATE membership_checkouts SET state = CASE WHEN state = 'started' THEN 'open' ELSE state END, session_id = ?, customer_id = ?, result = ?, updated_at = ? WHERE id = ?",
  ).bind(answer.id, customerOf(session.customer), JSON.stringify(answer), nowIso(), record.id).run();
  return answer;
}

/** A Checkout Session read back from Stripe — the one account of its state. */
const readCheckoutSession = async (env: Env, sessionId: string, fetchImpl: Fetch): Promise<Record<string, any>> => {
  const session = await stripeCall<Record<string, any>>(env, `/checkout/sessions/${encodeURIComponent(sessionId)}`, {}, fetchImpl);
  if (String(session?.id || '') !== sessionId) throw new StripeMismatch('Stripe returned another Checkout Session than the one asked for');
  return session;
};

/**
 * A session's record, by our own reference on it: the session id once it is
 * saved, else the client_reference_id Stripe carries back — which finds the
 * row even when the event outran the save.
 */
async function checkoutForSession(env: Env, session: Record<string, any>): Promise<CheckoutRecord | null> {
  const sessionId = String(session?.id || '');
  return (await checkoutBySession(env, sessionId)) ?? checkoutById(env, String(session?.client_reference_id || ''));
}

/** Note the session on its record, if the record has not been saved with it yet. */
async function attachSession(env: Env, record: CheckoutRecord, session: Record<string, any>): Promise<void> {
  if (record.session_id === session.id) return;
  await env.DB.prepare("UPDATE membership_checkouts SET session_id = ?, customer_id = ? WHERE id = ? AND session_id = ''").bind(String(session.id), customerOf(session.customer), record.id).run();
}

/**
 * End a subscription at Stripe at once: a second one paid for by an account
 * that is a member already. Recorded as every change is, so a retry ends it
 * once and never something else.
 */
async function endSubscription(env: Env, subscriptionId: string, fetchImpl: Fetch): Promise<void> {
  await runStripeOperation(
    env,
    {
      id: `end:${subscriptionId}`,
      kind: 'end',
      request: 'status=canceled',
      answer: (stored) => ((stored as { id?: string } | null)?.id ? (stored as { id: string }) : null),
      send: async (key) => {
        const s = await stripeCall<Record<string, any>>(env, `/subscriptions/${encodeURIComponent(subscriptionId)}`, { method: 'POST', body: 'status=canceled', idempotencyKey: key }, fetchImpl);
        return { id: String(s?.id || subscriptionId) };
      },
    },
  );
}

/**
 * A Checkout Session that is complete: read its subscription back, see that
 * it is the one this record was made for and costs what the record says,
 * and put the account on it. `withStatements` are written with it, in one
 * transaction. What came of it: applied · superseded · pending (Stripe has
 * not finished it) · duplicate (a second subscription for an account
 * already a member — ended at once) · gone (the account is no more).
 */
async function settleCheckout(
  env: Env,
  record: CheckoutRecord,
  session: Record<string, any>,
  withStatements: D1PreparedStatement[],
  fetchImpl: Fetch,
): Promise<'applied' | 'superseded' | 'pending' | 'duplicate' | 'gone'> {
  const subscriptionId = String(session?.subscription || '');
  if (String(session?.status || '') !== 'complete' || String(session?.payment_status || '') === 'unpaid') return 'pending';
  // complete, with no subscription to show for it yet: Stripe is still writing it. Not a refusal —
  // an error, so the event is sent again
  if (!SUB_ID_RE.test(subscriptionId)) throw new Error('The checkout is complete but has no subscription yet');

  const subscription = await readSubscription(env, subscriptionId, fetchImpl);
  const reference = String(session?.client_reference_id || '');
  if (record.session_id && record.session_id !== String(session.id)) throw new StripeMismatch('The Checkout Session carrying this record\'s reference is not the session on record');
  if (reference !== record.id || String(session?.metadata?.user_id || '') !== record.user_id) {
    throw new StripeMismatch('The Checkout Session does not carry this checkout record\'s reference');
  }
  if (record.subscription_id && record.subscription_id !== subscriptionId) throw new StripeMismatch('The Checkout Session made another subscription than the one on record');
  if (subscription.reference && subscription.reference !== record.user_id) throw new StripeMismatch('The subscription belongs to another account than the checkout');
  // the amount: the subscription is on the Price the checkout was made on, at the terms the record holds
  if (subscription.priceId !== record.price_id || subscription.unitAmount !== record.amount_cents || subscription.currency !== record.currency) {
    throw new StripeMismatch(
      `The subscription is not on the checkout's terms: ${subscription.unitAmount} ${subscription.currency} on ${subscription.priceId}, not ${record.amount_cents} ${record.currency} on ${record.price_id}`,
    );
  }

  const user = (await first(env, 'SELECT * FROM users WHERE id = ?', record.user_id)) as UserRow | null;
  if (!user) return 'gone';
  const completed = env.DB.prepare(
    "UPDATE membership_checkouts SET state = 'complete', session_id = ?, customer_id = ?, subscription_id = ?, updated_at = ? WHERE id = ?",
  ).bind(String(session.id), customerOf(session.customer), subscriptionId, nowIso(), record.id);

  // two checkouts paid for before either was noticed: the newer subscription is
  // ended at once, so that it never renews; what was paid for it is the
  // operator's to refund, and this line is how they hear of it
  const held = String(user.stripe_subscription_id || '');
  if (held && held !== subscriptionId && isLive(subscription.status) && user.photo_plan_active) {
    console.error(`Membership: account ${user.id} paid for a second subscription (${subscriptionId}) while on ${held}; the second is ended and is owed a refund`);
    await endSubscription(env, subscriptionId, fetchImpl);
    await run(env, "UPDATE membership_checkouts SET state = 'duplicate', subscription_id = ?, updated_at = ? WHERE id = ?", subscriptionId, nowIso(), record.id);
    return 'duplicate';
  }

  const outcome = await applySubscription(env, user, subscription, [completed, ...withStatements]);
  return outcome.applied ? 'applied' : 'superseded';
}

/** The browser is back from Checkout: read the session back from Stripe and turn the membership on. Safe to call more than once. */
export async function confirmMembershipCheckout(env: Env, userId: string, sessionId: string, fetchImpl: Fetch = fetch): Promise<MembershipStatus> {
  if (!env.STRIPE_SECRET_KEY) throw stripeNotConfigured();
  sessionId = String(sessionId || '').trim();
  if (!SESSION_ID_RE.test(sessionId)) throw new PlanError('Invalid Checkout session id', 400);
  const session = await readCheckoutSession(env, sessionId, fetchImpl);
  // the id in the URL says which checkout this is; whose it is, is known only here
  const record = await checkoutForSession(env, session);
  if (!record || record.user_id !== userId || String(session?.client_reference_id || '') !== record.id) {
    throw new PlanError('This checkout belongs to another account', 403);
  }
  const status = String(session?.status || '');
  if (status === 'expired') throw new PlanError('This checkout has expired. Start again to join.', 409);
  if (status !== 'complete') throw new PlanError('Payment has not completed yet', 409);
  if (String(session?.payment_status || '') === 'unpaid') throw new PlanError(STILL_PROCESSING, 409);
  await attachSession(env, record, session);

  const settled = await settleCheckout(env, record, session, [], fetchImpl);
  if (settled === 'duplicate') throw new PlanError('This account is already a member', 409);
  if (settled !== 'applied' && settled !== 'superseded') throw new PlanError('The payment did not complete', 409);
  const after = (await first(env, 'SELECT * FROM users WHERE id = ?', userId)) as UserRow;
  // said to be a member only when Stripe's subscription says so
  if (!membershipStatus(after).active) throw new PlanError('The payment did not complete', 409);
  return membershipStatus(after);
}

/**
 * Cancel (the membership runs to the date paid for) or un-cancel — in Stripe
 * and here. `requestKey` is the browser's name for one press of the button:
 * a retry of it is the same operation, answered as it was, and Stripe is
 * asked for nothing again.
 */
export async function setMembershipCancellation(
  env: Env,
  user: UserRow,
  cancel: boolean,
  { requestKey, fetchImpl = fetch }: { requestKey?: unknown; fetchImpl?: Fetch } = {},
): Promise<MembershipStatus> {
  if (!env.STRIPE_SECRET_KEY) throw stripeNotConfigured();
  const subscriptionId = String(user.stripe_subscription_id || '');
  if (!SUB_ID_RE.test(subscriptionId)) throw new PlanError('This account has no subscription to change', 409);
  const path = `/subscriptions/${encodeURIComponent(subscriptionId)}`;
  const body = new URLSearchParams({ cancel_at_period_end: cancel ? 'true' : 'false' }).toString();
  const snapshot = (stored: unknown): Record<string, any> | null =>
    typeof (stored as { id?: string } | null)?.id === 'string' ? (stored as Record<string, any>) : null;
  await runStripeOperation(
    env,
    {
      id: `${cancel ? 'cancel' : 'resume'}:${subscriptionId}:${requestKeyOf(requestKey)}`,
      kind: cancel ? 'cancel' : 'resume',
      userId: user.id,
      request: body,
      answer: snapshot,
      send: async (key) => {
        await stripeCall(env, path, { method: 'POST', body, idempotencyKey: key }, fetchImpl);
        // the subscription as it is once the change is made: what the account is put on
        const subscription = await readSubscription(env, subscriptionId, fetchImpl);
        await applySubscription(env, (await first(env, 'SELECT * FROM users WHERE id = ?', user.id)) as UserRow, subscription, []);
        return { ...subscription };
      },
    },
  );
  return membershipStatus((await first(env, 'SELECT * FROM users WHERE id = ?', user.id)) as UserRow);
}

/** A link to Stripe's Customer Portal — the card, the invoices. It opens for a
 *  Stripe customer, so only an account that has been through Checkout has one. */
export async function createPortalSession(
  env: Env,
  publicBaseUrl: string,
  {
    user,
    returnPath,
    requestKey,
    fetchImpl = fetch,
  }: { user: { id: string; stripe_customer_id?: string }; returnPath?: unknown; requestKey?: unknown; fetchImpl?: Fetch },
): Promise<{ url: string }> {
  if (!env.STRIPE_SECRET_KEY) throw stripeNotConfigured();
  if (!user.stripe_customer_id) throw new Error('This account has no billing history');
  const params = new URLSearchParams();
  params.set('customer', user.stripe_customer_id);
  // where Stripe sends the browser back from its portal, as from Checkout
  params.set('return_url', publicBaseUrl + safeReturnPath(returnPath));

  // the browser is sent to this as it is: it has to be a link to Stripe's pages, over https
  const usable = (stored: unknown): { url: string } | null => {
    try {
      const url = String((stored as { url?: unknown } | null)?.url || '');
      return new URL(url).protocol === 'https:' ? { url } : null;
    } catch {
      return null; // not a URL at all
    }
  };
  const session = await runStripeOperation(
    env,
    {
      id: `portal:${user.id}:${requestKeyOf(requestKey)}`,
      kind: 'portal',
      userId: user.id,
      request: params.toString(),
      answer: usable,
      send: async (key) => {
        const made = await stripeCall<Record<string, unknown>>(env, '/billing_portal/sessions', { method: 'POST', body: params.toString(), idempotencyKey: key }, fetchImpl);
        return { url: String(made?.url || '') };
      },
    },
  );
  const link = usable(session);
  if (!link) throw new Error('Stripe returned no portal URL');
  return link;
}

/* ---- webhooks ---- */

const eventMark = (env: Env, eventId: string): D1PreparedStatement[] =>
  eventId ? [env.DB.prepare('INSERT INTO webhook_events (id) VALUES (?)').bind(eventId)] : [];

/**
 * Put the account on a subscription as Stripe has it now — for an event
 * that says it changed, whichever way. The event says which; Stripe says
 * what. Marked processed in the same transaction as the change.
 */
async function syncSubscription(
  env: Env,
  subscriptionId: string,
  { type, eventId, eventStatus, fetchImpl }: { type: string; eventId: string; eventStatus: string; fetchImpl: Fetch },
): Promise<Record<string, unknown>> {
  if (!SUB_ID_RE.test(subscriptionId)) return { handled: false, type, reason: 'no subscription' };
  const subscription = await readSubscription(env, subscriptionId, fetchImpl, eventStatus);
  const user = await accountForSubscription(env, subscription);
  if (!user) return { handled: false, type, reason: 'unknown_subscription' };
  const outcome = await applySubscription(env, user, subscription, eventMark(env, eventId));
  if (outcome.another) {
    if (isLive(subscription.status) && user.photo_plan_active) {
      console.error(`Membership: account ${user.id} has a second live subscription (${subscription.id}) beside ${user.stripe_subscription_id}; the account stays on the one it holds`);
    }
    if (eventId) await env.DB.batch(eventMark(env, eventId));
  }
  return { handled: true, type, userId: user.id, status: subscription.status, ...outcome };
}

async function applyStripeEvent(env: Env, type: string, obj: Record<string, any>, eventId: string, fetchImpl: Fetch): Promise<Record<string, unknown>> {
  // The checkout is paid for (or its delayed payment has cleared): the subscription it made is the membership.
  if (type === 'checkout.session.completed' || type === 'checkout.session.async_payment_succeeded') {
    const sessionId = String(obj?.id || '');
    if (!SESSION_ID_RE.test(sessionId)) return { handled: false, type, reason: 'not a checkout session' };
    const session = await readCheckoutSession(env, sessionId, fetchImpl);
    const record = await checkoutForSession(env, session);
    // made in Stripe's dashboard, or by another system on this account: sending it again will not make it ours
    if (!record) return { handled: false, type, reason: 'unknown_checkout' };
    await attachSession(env, record, session);
    const outcome = await settleCheckout(env, record, session, eventMark(env, eventId), fetchImpl);
    if (outcome === 'duplicate') console.error(`Membership: a second subscription was ended for account ${record.user_id} (checkout ${record.id})`);
    return { handled: true, type, userId: record.user_id, outcome };
  }

  // A delayed payment failed: the subscription it made is read as it is — incomplete, most likely — and the account follows.
  if (type === 'checkout.session.async_payment_failed') {
    const sessionId = String(obj?.id || '');
    if (!SESSION_ID_RE.test(sessionId)) return { handled: false, type, reason: 'not a checkout session' };
    const session = await readCheckoutSession(env, sessionId, fetchImpl);
    const record = await checkoutForSession(env, session);
    if (!record) return { handled: false, type, reason: 'unknown_checkout' };
    await attachSession(env, record, session);
    const subscriptionId = String(session?.subscription || '');
    if (!SUB_ID_RE.test(subscriptionId)) return { handled: true, type, userId: record.user_id, outcome: 'no subscription' };
    const subscription = await readSubscription(env, subscriptionId, fetchImpl);
    const failed = env.DB.prepare("UPDATE membership_checkouts SET state = 'payment_failed', subscription_id = ?, updated_at = ? WHERE id = ? AND state <> 'complete'")
      .bind(subscriptionId, nowIso(), record.id);
    const outcome = await applySubscription(env, (await first(env, 'SELECT * FROM users WHERE id = ?', record.user_id)) as UserRow, subscription, [...eventMark(env, eventId), failed]);
    return { handled: true, type, userId: record.user_id, status: subscription.status, ...outcome };
  }

  // The subscription moved — began, was paid for again, a payment failed, was cancelled, ended —
  // or an invoice says it did: each is the same thing here, the subscription read back as it is now.
  if (type === 'customer.subscription.created' || type === 'customer.subscription.updated' || type === 'customer.subscription.deleted' || type === 'invoice.paid' || type === 'invoice.payment_failed') {
    const subscriptionId = type.startsWith('customer.subscription.')
      ? String(obj?.id || '')
      : String(obj?.parent?.subscription_details?.parent || obj?.subscription || '');
    return syncSubscription(env, subscriptionId, { type, eventId, eventStatus: String(obj?.status || ''), fetchImpl });
  }

  // Stripe's own reminder goes out from its dashboard; the account already shows the day
  if (type === 'customer.subscription.trial_will_end') {
    const user = await accountForSubscription(env, { id: String(obj?.id || ''), customerId: customerOf(obj?.customer), reference: String(obj?.metadata?.user_id || '') });
    return { handled: true, type, userId: user?.id ?? null };
  }

  return { handled: false, ignored: type || 'unknown' };
}

const alreadyMarked = (err: unknown) => /UNIQUE constraint failed: webhook_events/.test(String((err as Error)?.message));

/**
 * One event from Stripe. An event is trusted for which object it tells of,
 * nothing more: the object is read back from Stripe. A state is written, and
 * the event marked processed, in one transaction — or not at all.
 *
 * What is thrown is what Stripe must send again: a record not ready yet (a
 * checkout complete before its subscription exists), Stripe not answering,
 * a write that failed. What is refused — Stripe's object not being the one
 * on record — is returned as `rejected`, never applied, and is for the
 * operator to look into: sending it again would only refuse it again.
 */
export async function handleStripeWebhookEvent(env: Env, event: Record<string, any>, fetchImpl: Fetch = fetch): Promise<Record<string, unknown>> {
  if (!env.STRIPE_SECRET_KEY) throw new Error('Stripe is not configured: an event\'s object cannot be read back from Stripe');
  const type = String(event?.type || '');
  const eventId = String(event?.id || '').slice(0, 200);
  try {
    // an event applied already is done with — however many times Stripe sends it
    if (eventId && (await first(env, 'SELECT id FROM webhook_events WHERE id = ?', eventId))) return { handled: true, type, duplicate: true };
    return await applyStripeEvent(env, type, event?.data?.object || {}, eventId, fetchImpl);
  } catch (err) {
    // two deliveries that overlapped: the one that marked the event first applied it, whole
    if (alreadyMarked(err)) return { handled: true, type, duplicate: true };
    if (err instanceof StripeMismatch) return { handled: false, type, rejected: err.message };
    if (err instanceof StripeMissing) return { handled: false, type, reason: 'no_such_subscription' };
    // an object Stripe says it has not got — a session id that was never one — is not coming back either
    if (err instanceof StripeError && err.status === 404) return { handled: false, type, reason: 'no_such_object' };
    throw err;
  }
}
