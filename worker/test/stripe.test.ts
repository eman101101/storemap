import { createHmac } from 'node:crypto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { Hono } from 'hono';
import {
  safeReturnPath, verifyStripeSignature, createMembershipCheckout,
  confirmMembershipCheckout, setMembershipCancellation, createPortalSession, handleStripeWebhookEvent, membershipStatus,
} from '../src/stripe';
import { migrate } from '../src/migrate';
import { MEMBERSHIP, STRIPE_API_VERSION, makeConfig, type AppEnv, type Env } from '../src/config';
import { FREE_PHOTO_BYTES, PLAN_PHOTO_BYTES } from '../src/photos';
import { utf8 } from '../src/util';
import { sqliteEnv, insertUser } from './helpers/d1';
import { stripeFake, type StripeFake } from './helpers/stripe';
import type { UserRow } from '../src/session';
import authRoutes from '../src/routes/auth';
import { webhooks } from '../src/routes/webhooks';

const sign = (body: string, secret: string, ts = 1_700_000_000) =>
  `t=${ts},v1=${createHmac('sha256', secret).update(`${ts}.${body}`, 'utf8').digest('hex')}`;

/** An instance that sells the membership and has named no Prices: the app makes its own. */
const STRIPE = { STRIPE_SECRET_KEY: 'sk_test_worker', STRIPE_WEBHOOK_SECRET: 'whsec_worker', STRIPE_API_BASE: 'http://stripe.test/v1' };
const DAY = 86400;
const T0 = 1_760_000_000; // Stripe's "now" in a test, for period dates
const TRIAL_END = T0 + MEMBERSHIP.trialDays * DAY;
/** One press of a button, as the browser names it. */
const KEY = '7f3c2a10-9f4e-4a51-9c2a-1f0d5b8e6c11';
const OTHER_KEY = 'c1d2e3f4-5678-4901-8abc-def012345678';
const OWNER = { id: 'u1', email: 'owner@example.com' };
const OTHER = { id: 'u2', email: 'other@example.com' };

type Start = { trial?: boolean; requestKey?: string; returnPath?: string; user?: { id: string; email?: string; stripe_customer_id?: string } };

/** A migrated database with two accounts, Stripe's clock stopped at T0. */
async function fresh(fake: StripeFake, vars: Record<string, string> = {}) {
  fake.clock.now = () => T0;
  const { env, close } = sqliteEnv({ ...STRIPE, ...vars });
  await migrate(env);
  await insertUser(env, 'u1', OWNER.email);
  await insertUser(env, 'u2', OTHER.email);
  const user = async (id = 'u1') => (await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first()) as Record<string, any>;
  const checkouts = async () => ((await env.DB.prepare('SELECT * FROM membership_checkouts ORDER BY rowid').all()).results) as Record<string, any>[];
  const operations = async (kind?: string) =>
    ((await env.DB.prepare('SELECT * FROM billing_operations ORDER BY rowid').all()).results as Record<string, any>[]).filter((o) => !kind || o.kind === kind);
  const marked = async (id: string) => Number((await env.DB.prepare('SELECT COUNT(*) AS n FROM webhook_events WHERE id = ?').bind(id).first())!.n);
  return { env, close, user, checkouts, operations, marked };
}

/** Ask for a checkout, as the route does for an account. */
const start = (fake: StripeFake, env: Env, p: Start = {}) =>
  createMembershipCheckout(env, 'https://item.place', {
    user: p.user ?? OWNER, trial: p.trial ?? false, requestKey: p.requestKey ?? KEY, returnPath: p.returnPath, fetchImpl: fake.fetchImpl,
  });

/** A checkout paid for on Stripe's page: the id of its session. `pending`: by a slow method, not cleared yet. */
const paid = async (fake: StripeFake, env: Env, p: Start = {}, { pending = false } = {}) => {
  const { id } = await start(fake, env, p);
  fake.pay(id, { pending });
  return id;
};
/** The subscription a paid checkout made. */
const subscriptionOf = (fake: StripeFake, sessionId: string) => fake.subscriptions.get(fake.sessions.get(sessionId)!.subscription!)!;

/** An event from Stripe, handled as the webhook route handles it. The event says which object; its copy of the object is whatever a test puts there. */
const delivered = (fake: StripeFake, env: Env, type: string, object: Record<string, unknown>, id = `evt_${type}`) =>
  handleStripeWebhookEvent(env, { id, type, data: { object } }, fake.fetchImpl);

const without = <T extends Record<string, any>>(row: T, ...fields: string[]) => Object.fromEntries(Object.entries(row).filter(([k]) => !fields.includes(k)));

describe('the membership — the product it is sold by', () => {
  it('is made in Stripe by the first checkout — with a tax code, as Managed Payments needs — and remembered, so that nothing is made twice', async () => {
    const fake = stripeFake();
    const { env, close, operations } = await fresh(fake);
    await start(fake, env);
    const made = fake.on('/products')[0];
    // the call Stripe's blueprint asks for, and nothing more
    expect(Object.fromEntries(made.body)).toEqual({
      name: 'StoreMap membership',
      description: MEMBERSHIP.productDescription,
      tax_code: 'txcd_10103001',
      'default_price_data[unit_amount]': '2000',
      'default_price_data[currency]': 'usd',
      'default_price_data[recurring][interval]': 'year',
    });
    // under the release Managed Payments came in, and under a key that is a fingerprint of the whole request
    expect(made.apiVersion).toBe(STRIPE_API_VERSION);
    expect(made.idempotencyKey).toMatch(/^product:membership:2000usd:[0-9a-f]{10}$/);
    expect(await operations('product')).toMatchObject([{ id: made.idempotencyKey, state: 'done', request: made.body.toString() }]);
    const price = JSON.parse((await operations('product'))[0].result) as { product: string; price: string };
    expect(price).toEqual({ product: expect.stringMatching(/^prod_test_/), price: expect.stringMatching(/^price_test_/) });

    // the checkout is on that Price; a later one asks Stripe to put by the link still open, and for a session — nothing more
    expect(fake.on('/checkout/sessions')[0].body.get('line_items[0][price]')).toBe(price.price);
    const before = fake.calls.length;
    await start(fake, env, { requestKey: OTHER_KEY });
    const open = [...fake.sessions.keys()][0];
    expect(fake.calls.slice(before).map((c) => c.path)).toEqual([`/checkout/sessions/${open}/expire`, '/checkout/sessions']);
    expect(fake.on('/products')).toHaveLength(1);
    close();
  });

  it('has for its identity the whole request — the terms and the words: a row left under earlier words is left aside, never refused against', async () => {
    const fake = stripeFake();
    const { env, close, operations } = await fresh(fake);
    // what an earlier wording left in the database: the product made then, under the terms' own id
    await env.DB.prepare(
      "INSERT INTO billing_operations (id, kind, state, request, result) VALUES ('product:membership:year:2000usd', 'product', 'done', 'name=StoreMap+membership+%E2%80%94+yearly&description=Every+store.', ?)",
    ).bind(JSON.stringify({ product: 'prod_test_before', price: 'price_test_before' })).run();
    await start(fake, env);
    const products = await operations('product');
    expect(products.map((o) => o.id)).toEqual(['product:membership:year:2000usd', expect.stringMatching(/^product:membership:2000usd:[0-9a-f]{10}$/)]);
    // the new row's key is the digest of its own request
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(products[1].request))));
    expect(products[1].id).toBe(`product:membership:2000usd:${[...digest.slice(0, 5)].map((b) => b.toString(16).padStart(2, '0')).join('')}`);
    // and what is sold is the new product's Price — the old row's is neither read nor refused
    expect(fake.on('/checkout/sessions')[0].body.get('line_items[0][price]')).toBe(JSON.parse(products[1].result).price);
    close();
  });

  it('asked for again — the answer to the first call lost on the way — are the one product: the same request, under the same key', async () => {
    const fake = stripeFake();
    const { env, close, operations } = await fresh(fake);
    fake.loseNextAnswer('/products');
    await expect(start(fake, env)).rejects.toThrow(/lost on the way/);
    expect(await operations('product')).toMatchObject([{ state: 'started', result: '' }]); // recorded, not confirmed…
    expect(fake.prices.size).toBe(1); // …though Stripe made it

    await start(fake, env);
    const [first, again] = fake.on('/products');
    expect(again.body.toString()).toBe(first.body.toString());
    expect(again.idempotencyKey).toBe(first.idempotencyKey);
    expect(fake.prices.size).toBe(1); // the one product, not a second
    expect(await operations('product')).toMatchObject([{ state: 'done' }]);
    close();
  });

  it('a Price named in the environment is sold by instead of one made — and only if it is the terms the site advertises', async () => {
    const fake = stripeFake();
    const hand = (id: string, unit_amount: number, interval: string) =>
      ({ id, object: 'price' as const, product: 'prod_made_by_hand', active: true, unit_amount, currency: 'usd', recurring: { interval } });
    fake.prices.set('price_year', hand('price_year', 2000, 'year'));
    const named = { STRIPE_YEAR_PRICE_ID: 'price_year' };
    const { env, close } = await fresh(fake, named);
    await start(fake, env);
    await start(fake, env, { requestKey: OTHER_KEY });
    expect(fake.on('/products')).toEqual([]); // nothing is made: the Price is the operator's
    expect(fake.on('/checkout/sessions').map((c) => c.body.get('line_items[0][price]'))).toEqual(['price_year', 'price_year']);

    // a Price that is not the advertised terms refuses the checkout — and no checkout is attempted
    const wrong = stripeFake();
    wrong.prices.set('price_year', hand('price_year', 20000, 'year'));
    // another Stripe account: what was read of the first's Price stands for nothing here
    const second = await fresh(wrong, { ...named, STRIPE_API_BASE: 'http://another-stripe.test/v1' });
    await expect(start(wrong, second.env)).rejects.toThrow(/price_year is not the membership's price: it must be an active \$20\.00 USD price billed yearly/);
    expect(wrong.on('/checkout/sessions')).toEqual([]);
    expect(await second.checkouts()).toEqual([]);
    // …and is read again next time, so a fix takes effect at once
    wrong.prices.set('price_year', hand('price_year', 2000, 'year'));
    await start(wrong, second.env);
    expect(wrong.on('/checkout/sessions')).toHaveLength(1);
    close();
    second.close();
  });

  it('a Price the app made is checked all the same — its terms can be changed in Stripe’s dashboard', async () => {
    const fake = stripeFake();
    const { env, close } = await fresh(fake);
    fake.onCall = (call) => {
      if (call.path.startsWith('/prices/')) fake.prices.get(call.path.slice('/prices/'.length))!.unit_amount = 9999;
    };
    await expect(start(fake, env)).rejects.toThrow(/is not the membership's price/);
    expect(fake.on('/checkout/sessions')).toEqual([]);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM membership_checkouts').first())!.n).toBe(0);
    close();
  });
});

describe('the membership — checkout', () => {
  it('is a subscription on the Price, for Managed Payments, for the account that asked — and its first one is a trial with no card', async () => {
    const fake = stripeFake();
    const { env, close, checkouts } = await fresh(fake);
    // what the database holds at the moment Stripe is asked
    let atTheCall: Record<string, any>[] = [];
    fake.onCall = async (call) => {
      if (call.path === '/checkout/sessions' && call.method === 'POST') atTheCall = await checkouts();
    };
    const answer = await start(fake, env, { trial: true, returnPath: '//evil.example' });
    expect(answer.url).toBe(fake.links.checkout(answer.id));
    const sent = fake.on('/checkout/sessions')[0];
    const priceId = sent.body.get('line_items[0][price]')!;
    expect(Object.fromEntries(sent.body)).toEqual({
      mode: 'subscription',
      'line_items[0][price]': priceId,
      'line_items[0][quantity]': '1',
      'managed_payments[enabled]': 'true',
      client_reference_id: `checkout:u1:${KEY}`,
      customer_email: 'owner@example.com',
      // the trial: its days, no card until it is over, and an end that charges nobody
      payment_method_collection: 'if_required',
      'subscription_data[trial_period_days]': '30',
      'subscription_data[trial_settings][end_behavior][missing_payment_method]': 'cancel',
      'subscription_data[metadata][user_id]': 'u1',
      'subscription_data[metadata][checkout_id]': `checkout:u1:${KEY}`,
      'metadata[kind]': 'membership',
      'metadata[user_id]': 'u1',
      // an outside return path lands on the dashboard, never on another site
      success_url: 'https://item.place/dashboard?plan=success&session_id={CHECKOUT_SESSION_ID}',
      cancel_url: 'https://item.place/dashboard?plan=cancel',
    });
    expect(priceId).toMatch(/^price_test_/);
    // the call names the API version, carries the key, and is made under the record's id
    expect(sent.apiVersion).toBe(STRIPE_API_VERSION);
    expect(sent.authorization).toBe('Bearer sk_test_worker');
    expect(sent.idempotencyKey).toBe(`checkout:u1:${KEY}`);

    // recorded before Stripe was asked: the row was there, started, holding exactly the request sent
    expect(atTheCall).toMatchObject([{ id: `checkout:u1:${KEY}`, user_id: 'u1', state: 'started', session_id: '', trial: 1, price_id: priceId, amount_cents: 2000, currency: 'usd' }]);
    expect(atTheCall[0].request).toBe(sent.body.toString());
    // and after it: the session and the customer are on the record
    expect(await checkouts()).toMatchObject([{ state: 'open', session_id: answer.id, customer_id: fake.sessions.get(answer.id)!.customer }]);
    close();
  });

  it('a request retried — its answer lost after Stripe made the session — sends the same parameters under the same key, and is given that session, not another', async () => {
    const fake = stripeFake();
    const { env, close, checkouts } = await fresh(fake);
    fake.loseNextAnswer('/checkout/sessions');
    await expect(start(fake, env)).rejects.toThrow(/lost on the way/);
    expect([...fake.sessions.values()]).toHaveLength(1); // Stripe made the session…
    expect(await checkouts()).toMatchObject([{ state: 'started', session_id: '' }]); // …and nothing here knows it

    const retried = await start(fake, env);
    const [first, again] = fake.on('/checkout/sessions');
    expect(again.body.toString()).toBe(first.body.toString()); // exactly the same parameters
    expect(again.idempotencyKey).toBe(first.idempotencyKey);
    expect([...fake.sessions.values()]).toHaveLength(1); // one session, not two
    expect(retried.id).toBe([...fake.sessions.keys()][0]);
    expect(await checkouts()).toMatchObject([{ state: 'open', session_id: retried.id }]);
    close();
  });

  it('a request made again after it completed is answered from the record — Stripe is asked for nothing', async () => {
    const fake = stripeFake();
    const { env, close } = await fresh(fake);
    const once = await start(fake, env);
    const calls = fake.calls.length;
    expect(await start(fake, env)).toEqual(once);
    expect(fake.calls).toHaveLength(calls);
    expect([...fake.sessions.values()]).toHaveLength(1);
    close();
  });

  it('a request key is the identity of one attempt: used for another checkout — a trial, where the first was not — it is refused, before anything more is made; a new key is a new checkout', async () => {
    const fake = stripeFake();
    const { env, close } = await fresh(fake);
    const once = await start(fake, env);
    const calls = fake.calls.length;
    await expect(start(fake, env, { trial: true, requestKey: KEY })).rejects.toThrow(/already used for another plan/);
    expect(fake.calls).toHaveLength(calls);
    const freshKey = await start(fake, env, { trial: true, requestKey: OTHER_KEY });
    expect(freshKey.id).not.toBe(once.id);
    close();
  });

  it('one checkout open at a time, an account: a link left open in another tab is expired at Stripe when a new one is asked for', async () => {
    const fake = stripeFake();
    const { env, close, checkouts } = await fresh(fake);
    const first = await start(fake, env);
    const second = await start(fake, env, { requestKey: OTHER_KEY });
    const expire = fake.on(`/checkout/sessions/${first.id}/expire`)[0];
    expect(expire.idempotencyKey).toBe(`expire:checkout:u1:${KEY}`);
    expect(fake.sessions.get(first.id)!.status).toBe('expired');
    expect(fake.sessions.get(second.id)!.status).toBe('open');
    expect(await checkouts()).toMatchObject([{ state: 'expired' }, { state: 'open', session_id: second.id }]);
    // another account's open link is not this account's: left alone
    await start(fake, env, { requestKey: OTHER_KEY, user: OTHER });
    expect(fake.on(`/checkout/sessions/${second.id}/expire`)).toHaveLength(0);
    close();
  });

  it('a checkout that is not a trial takes payment at once; a returning customer reuses their Stripe customer', async () => {
    const fake = stripeFake();
    const { env, close } = await fresh(fake);
    const straight = await start(fake, env, { requestKey: OTHER_KEY });
    const body = fake.on('/checkout/sessions')[0].body;
    expect(fake.prices.get(body.get('line_items[0][price]')!)!.recurring.interval).toBe('year');
    expect(body.get('subscription_data[trial_period_days]')).toBeNull();
    expect(body.get('payment_method_collection')).toBeNull();
    expect(body.get('subscription_data[trial_settings][end_behavior][missing_payment_method]')).toBeNull();
    expect(straight.url).toContain(straight.id);

    const returning = await start(fake, env, { user: { id: 'u1', email: OWNER.email, stripe_customer_id: 'cus_1' } });
    const again = fake.on('/checkout/sessions')[1].body;
    expect(again.get('customer')).toBe('cus_1');
    expect(again.get('customer_email')).toBeNull();
    expect(fake.sessions.get(returning.id)!.customer).toBe('cus_1');
    close();
  });

  it('sells without Managed Payments only where the instance says so', async () => {
    const fake = stripeFake();
    const { env, close } = await fresh(fake, { STRIPE_MANAGED_PAYMENTS: 'off' });
    await start(fake, env);
    expect(fake.on('/checkout/sessions')[0].body.has('managed_payments[enabled]')).toBe(false);
    close();
  });
});

describe('the membership — confirm', () => {
  it('turns the membership on from the subscription as Stripe has it: 10 GB of storage, paid through the period, on the terms bought', async () => {
    const fake = stripeFake();
    const { env, close, user, checkouts } = await fresh(fake);
    expect((await user()).photo_bytes_quota).toBe(FREE_PHOTO_BYTES);
    const id = await paid(fake, env);
    const session = fake.sessions.get(id)!;
    const membership = await confirmMembershipCheckout(env, 'u1', id, fake.fetchImpl);
    const after = await user();
    expect(membership).toMatchObject({ state: 'member', active: true, gb: MEMBERSHIP.gb, price_cents: 2000, trial_ends_at: '', trial_used: false, status: 'active' });
    expect(membership.renews_at).toBe(new Date((T0 + 365 * DAY) * 1000).toISOString());
    expect(after).toMatchObject({
      photo_plan_active: 1, photo_bytes_quota: PLAN_PHOTO_BYTES, photo_bytes_used: 0, // the membership adds room; it does not use any
      stripe_customer_id: session.customer, stripe_subscription_id: session.subscription, membership_interval: 'year', membership_status: 'active',
    });
    expect(after.membership_trial_used_at).toBe('');
    // the checkout's record is closed with it: the session, the customer, the subscription
    expect(await checkouts()).toMatchObject([{ state: 'complete', session_id: id, customer_id: session.customer, subscription_id: session.subscription }]);
    // calling it again (a refreshed return page) changes nothing
    await confirmMembershipCheckout(env, 'u1', id, fake.fetchImpl);
    expect(without(await user(), 'membership_synced_at')).toEqual(without(after, 'membership_synced_at'));
    close();
  });

  it('a trial is the membership too: on at once, with the day it ends and the one-trial mark', async () => {
    const fake = stripeFake();
    const { env, close, user } = await fresh(fake);
    const id = await paid(fake, env, { trial: true });
    const membership = await confirmMembershipCheckout(env, 'u1', id, fake.fetchImpl);
    expect(membership).toMatchObject({ state: 'trial', active: true, trial_used: true, status: 'trialing' });
    expect(membership.trial_ends_at).toBe(new Date(TRIAL_END * 1000).toISOString());
    expect(membership.renews_at).toBe(membership.trial_ends_at); // the day the trial runs to
    const after = await user();
    expect(after).toMatchObject({ photo_bytes_quota: PLAN_PHOTO_BYTES, membership_trial_ends_at: new Date(TRIAL_END * 1000).toISOString(), membership_status: 'trialing' });
    expect(after.membership_trial_used_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // the mark does not move when the same news arrives again
    await confirmMembershipCheckout(env, 'u1', id, fake.fetchImpl);
    expect((await user()).membership_trial_used_at).toBe(after.membership_trial_used_at);
    close();
  });

  it("refuses another account's checkout, one that is nobody's here, and one that has not been paid", async () => {
    const fake = stripeFake();
    const { env, close, user } = await fresh(fake);
    // still open on Stripe's page: nothing to confirm yet
    const open = (await start(fake, env)).id;
    await expect(confirmMembershipCheckout(env, 'u1', open, fake.fetchImpl)).rejects.toThrow(/has not completed/);
    await expect(confirmMembershipCheckout(env, 'u1', 'not a session id', fake.fetchImpl)).rejects.toThrow(/Invalid Checkout session id/);
    await expect(confirmMembershipCheckout(env, 'u1', 'cs_test_nevermadeone', fake.fetchImpl)).rejects.toThrow(/No such checkout session/);

    // paid — and another account sends its id: refused as not theirs
    const paidId = await paid(fake, env, { requestKey: OTHER_KEY });
    await expect(confirmMembershipCheckout(env, 'u2', paidId, fake.fetchImpl)).rejects.toThrow(/This checkout belongs to another account/);
    // a session that carries no record's reference is nobody's
    fake.sessions.get(paidId)!.client_reference_id = 'checkout:nobody:none';
    await expect(confirmMembershipCheckout(env, 'u1', paidId, fake.fetchImpl)).rejects.toThrow(/This checkout belongs to another account/);
    expect((await user()).photo_plan_active).toBe(0);
    expect((await user('u2')).photo_plan_active).toBe(0);
    close();
  });

  it('says of each refusal whether it is the request\'s doing, the account\'s, or the server\'s — so the route can answer by it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const fake = stripeFake();
      const { env, close, user } = await fresh(fake);
      const statusOf = async (call: Promise<unknown>) => {
        const err = await call.then(() => null, (e: unknown) => e as { name: string; status?: number; message: string });
        return err && { name: err.name, status: err.status ?? null, message: err.message };
      };
      expect(await statusOf(confirmMembershipCheckout(env, 'u1', 'not a session id', fake.fetchImpl))).toEqual({ name: 'PlanError', status: 400, message: 'Invalid Checkout session id' });
      expect(await statusOf(confirmMembershipCheckout(env, 'u1', 'cs_test_nevermadeone', fake.fetchImpl))).toEqual({ name: 'StripeError', status: 404, message: "No such checkout session: 'cs_test_nevermadeone'" });
      const id = await paid(fake, env);
      expect(await statusOf(confirmMembershipCheckout(env, 'u2', id, fake.fetchImpl))).toEqual({ name: 'PlanError', status: 403, message: 'This checkout belongs to another account' });
      const pendingId = await paid(fake, env, { requestKey: OTHER_KEY });
      const session = fake.sessions.get(pendingId)!;
      session.status = 'open';
      expect(await statusOf(confirmMembershipCheckout(env, 'u1', pendingId, fake.fetchImpl))).toEqual({ name: 'PlanError', status: 409, message: 'Payment has not completed yet' });
      // paid by a slow method: taken, not cleared yet — in progress, not failed
      session.status = 'complete';
      session.payment_status = 'unpaid';
      expect(await statusOf(confirmMembershipCheckout(env, 'u1', pendingId, fake.fetchImpl))).toEqual({
        name: 'PlanError', status: 409, message: 'Payment is still being processed — the membership starts as soon as it clears',
      });
      session.status = 'expired';
      expect(await statusOf(confirmMembershipCheckout(env, 'u1', pendingId, fake.fetchImpl))).toEqual({ name: 'PlanError', status: 409, message: 'This checkout has expired. Start again to join.' });
      // an instance with no Stripe key at all (fresh() would put the test's key back)
      const bare = sqliteEnv({ STRIPE_API_BASE: STRIPE.STRIPE_API_BASE });
      expect(await statusOf(confirmMembershipCheckout(bare.env, 'u1', id, fake.fetchImpl))).toEqual({ name: 'PlanError', status: 503, message: 'Stripe is not configured' });
      expect(await statusOf(setMembershipCancellation(env, { ...(await user('u1')), stripe_subscription_id: null } as unknown as UserRow, true, { fetchImpl: fake.fetchImpl }))).toEqual({
        name: 'PlanError', status: 409, message: 'This account has no subscription to change',
      });
      bare.close();
      close();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('the subscription must be the one the checkout was made for, at its price: anything else is not confirmed', async () => {
    const fake = stripeFake();
    const { env, close, user, checkouts } = await fresh(fake);
    const id = await paid(fake, env);
    const subscription = subscriptionOf(fake, id);
    subscription.items.data[0] = { price: { ...subscription.items.data[0].price, unit_amount: 999 } };
    await expect(confirmMembershipCheckout(env, 'u1', id, fake.fetchImpl)).rejects.toThrow(/is not on the checkout's terms: 999 usd/);
    expect((await user()).photo_plan_active).toBe(0);
    expect(await checkouts()).toMatchObject([{ state: 'open' }]);
    close();
  });

  it('cancel runs to the date paid for and can be taken back — each a recorded call under its own key', async () => {
    const fake = stripeFake();
    const { env, close, user, operations } = await fresh(fake);
    const id = await paid(fake, env);
    await confirmMembershipCheckout(env, 'u1', id, fake.fetchImpl);
    const member = (await user()) as unknown as UserRow;
    const subscriptionId = member.stripe_subscription_id as string;

    const cancelled = await setMembershipCancellation(env, member, true, { requestKey: KEY, fetchImpl: fake.fetchImpl });
    const sent = fake.on(`/subscriptions/${subscriptionId}`)[0];
    expect(sent.body.toString()).toBe('cancel_at_period_end=true');
    expect(sent.idempotencyKey).toBe(`cancel:${subscriptionId}:${KEY}`);
    expect(sent.apiVersion).toBe(STRIPE_API_VERSION);
    expect(cancelled).toMatchObject({ active: true, cancel_at: new Date((T0 + 365 * DAY) * 1000).toISOString(), status: 'active' });
    expect(await operations('cancel')).toMatchObject([{ id: `cancel:${subscriptionId}:${KEY}`, user_id: 'u1', state: 'done', request: 'cancel_at_period_end=true' }]);
    // the same press again — its answer lost the first time — is the same operation: Stripe is asked for nothing
    const calls = fake.calls.length;
    expect(await setMembershipCancellation(env, member, true, { requestKey: KEY, fetchImpl: fake.fetchImpl })).toEqual(cancelled);
    expect(fake.calls).toHaveLength(calls);

    const resumed = await setMembershipCancellation(env, member, false, { requestKey: OTHER_KEY, fetchImpl: fake.fetchImpl });
    expect(fake.on(`/subscriptions/${subscriptionId}`)[1].body.toString()).toBe('cancel_at_period_end=false');
    expect(resumed).toMatchObject({ active: true, cancel_at: '' });
    // still a member either way
    expect((await user()).photo_bytes_quota).toBe(PLAN_PHOTO_BYTES);
    close();
  });
});

describe('the membership — what the account is on', () => {
  const base = { id: 'u1', email: 'owner@example.com', name: '', avatar_url: '', provider: 'dev' };
  const day = (fromNow: number) => new Date(Date.now() + fromNow * DAY * 1000).toISOString().slice(0, 10);

  it('is free until Stripe says otherwise — or until a day it was given, by hand, runs out', () => {
    expect(membershipStatus({ ...base })).toMatchObject({ state: 'free', active: false, trial_ends_at: '', renews_at: '', price_cents: 2000, status: '' });
    expect(membershipStatus({ ...base, member_until: day(10) })).toMatchObject({ state: 'member', active: true, gifted_until: day(10) });
    expect(membershipStatus({ ...base, member_until: day(0) }).active).toBe(true); // through its last day
    expect(membershipStatus({ ...base, member_until: day(-1) }).state).toBe('free');
    expect(membershipStatus({ ...base, photo_plan_active: 1, membership_status: 'active' })).toMatchObject({ state: 'member', price_cents: 2000, status: 'active' });
    expect(membershipStatus({ ...base, photo_plan_active: 1, membership_trial_ends_at: '2026-12-14T00:00:00.000Z', membership_status: 'trialing' })).toMatchObject({ state: 'trial', trial_ends_at: '2026-12-14T00:00:00.000Z', status: 'trialing' });
  });
});

describe('the membership — the billing portal', () => {
  const subscriber = { id: 'u1', stripe_customer_id: 'cus_1' };

  it('is one recorded call, for the account’s Stripe customer, coming back to where they were — and again, the same link', async () => {
    const fake = stripeFake();
    const { env, close, operations } = await fresh(fake);
    const ask = () => createPortalSession(env, 'https://item.place', { user: subscriber, returnPath: '//evil.example', requestKey: KEY, fetchImpl: fake.fetchImpl });
    const res = await ask();
    expect(res).toEqual({ url: fake.links.portal() });
    const sent = fake.on('/billing_portal/sessions')[0];
    expect(sent.idempotencyKey).toBe(`portal:u1:${KEY}`);
    expect(sent.body.get('customer')).toBe('cus_1');
    // an outside return path lands on the dashboard, as Checkout's does
    expect(sent.body.get('return_url')).toBe('https://item.place/dashboard');
    expect(await operations('portal')).toMatchObject([{ state: 'done' }]);
    // asked for again under the same key: the same link, and Stripe is asked for nothing
    const calls = fake.calls.length;
    expect(await ask()).toEqual(res);
    expect(fake.calls).toHaveLength(calls);
    close();
  });

  it('refuses an account with no billing history before it records anything or calls Stripe', async () => {
    const fake = stripeFake();
    const { env, close, operations } = await fresh(fake);
    await expect(createPortalSession(env, 'https://item.place', { user: { id: 'u1' }, fetchImpl: fake.fetchImpl })).rejects.toThrow(/no billing history/);
    expect(fake.calls).toEqual([]);
    expect(await operations('portal')).toEqual([]);
    close();
  });

  it("surfaces Stripe's own refusal, and will not hand the browser an empty link", async () => {
    const fake = stripeFake();
    const { env, close } = await fresh(fake);
    const ask = (requestKey: string) => createPortalSession(env, 'https://item.place', { user: subscriber, requestKey, fetchImpl: fake.fetchImpl });
    fake.refuseNext(400, 'You must configure the customer portal in your Stripe Dashboard before using this API.');
    await expect(ask(KEY)).rejects.toThrow(/configure the customer portal/);
    // the browser is sent to the link as it is: anything but Stripe's https pages is refused
    for (const [n, url] of ['javascript:alert(1)', 'http://billing.stripe.example/p/x', ''].entries()) {
      fake.links.portal = () => url;
      await expect(ask(`link-test-${n}-aaaaaaaaaaaa`)).rejects.toThrow(/no portal URL/);
    }
    close();
  });
});

/** The auth router alone, with the account and the bindings a test hands it. Stripe is the stand-in. */
function planApp(env: Env, user: Record<string, unknown> | null, path = '/api/auth/plan/portal') {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('config', makeConfig(c.env, 'https://item.place'));
    c.set('user', user as UserRow | null);
    await next();
  });
  app.route('/api/auth', authRoutes);
  return (body: Record<string, unknown> = {}) =>
    app.request(
      `https://item.place${path}`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
      env,
      {} as ExecutionContext,
    );
}

/** The webhook router alone: an event signed as Stripe signs them. */
function webhookApp(env: Env) {
  const app = new Hono<AppEnv>();
  app.route('/api/webhooks', webhooks);
  return (event: Record<string, unknown>, secret = 'whsec_worker') => {
    const body = JSON.stringify(event);
    const now = Math.floor(Date.now() / 1000);
    return app.request(
      'https://item.place/api/webhooks/stripe',
      { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': sign(body, secret, now) }, body },
      env,
      {} as ExecutionContext,
    );
  };
}

describe('the membership — the routes over the stand-in', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('the portal route answers 400 where billing is off, and 409 for an account with no billing history — Stripe is not asked', async () => {
    const fake = stripeFake();
    const { env, close } = await fresh(fake, { STRIPE_SECRET_KEY: '' });
    vi.stubGlobal('fetch', fake.fetchImpl);
    const subscriber = { id: 'u1', email: OWNER.email, stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_test_sub000000000001' };
    const off = await planApp(env, subscriber)();
    expect(off.status).toBe(400);
    expect(((await off.json()) as { error: string }).error).toBe('The membership is not for sale on this instance');
    const selling = await fresh(stripeFake());
    const never = await planApp(selling.env, OTHER)();
    expect(never.status).toBe(409);
    expect(((await never.json()) as { error: string }).error).toBe('This account has no billing history');
    expect(fake.calls).toEqual([]);
    close();
    selling.close();
  });

  it('the checkout route hands the browser the link, deciding whose trial it is', async () => {
    const fake = stripeFake();
    const { env, close } = await fresh(fake);
    vi.stubGlobal('fetch', fake.fetchImpl);
    const CHECKOUT = '/api/auth/plan/checkout';
    const newAccount = { id: 'u1', email: OWNER.email };
    const tried = { ...newAccount, membership_trial_used_at: '2026-11-01T00:00:00Z' };
    const last = () => fake.on('/checkout/sessions').at(-1)!;

    // an account's first checkout is its trial…
    const first = await planApp(env, newAccount, CHECKOUT)({ requestKey: KEY });
    expect(first.status).toBe(200);
    const answer = (await first.json()) as { url: string; sessionId: string };
    expect(answer.url).toContain(answer.sessionId);
    expect(last().body.get('subscription_data[trial_period_days]')).toBe('30');
    expect(last().body.get('managed_payments[enabled]')).toBe('true');
    // …and the same request again is the same checkout
    expect(((await (await planApp(env, newAccount, CHECKOUT)({ requestKey: KEY })).json()) as { sessionId: string }).sessionId).toBe(answer.sessionId);
    expect(fake.on('/checkout/sessions')).toHaveLength(1);
    // …its next ones are not: payment at once, however the request is worded
    expect((await planApp(env, tried, CHECKOUT)({ requestKey: OTHER_KEY })).status).toBe(200);
    expect(last().body.get('subscription_data[trial_period_days]')).toBeNull();
    expect(last().body.get('payment_method_collection')).toBeNull();
    expect((await planApp(env, tried, CHECKOUT)({ requestKey: '9b1e6c40-3d2a-4a55-9f10-000000000009', skipTrial: false })).status).toBe(200);
    expect(last().body.get('subscription_data[trial_period_days]')).toBeNull();
    // …and an account that has had no trial gets it, whatever its request says: there is no asking past it
    expect((await planApp(env, newAccount, CHECKOUT)({ skipTrial: true })).status).toBe(200);
    expect(last().body.get('subscription_data[trial_period_days]')).toBe('30');
    expect(last().body.get('payment_method_collection')).toBe('if_required');

    // an account that is already a member is not sold a second subscription
    const made = fake.on('/checkout/sessions').length;
    expect((await planApp(env, { ...newAccount, photo_plan_active: 1 }, CHECKOUT)({})).status).toBe(409);
    expect(fake.on('/checkout/sessions')).toHaveLength(made);
    // a request with no key of its own is still one checkout — the key is made here
    expect((await planApp(env, newAccount, CHECKOUT)({})).status).toBe(200);
    expect(fake.on('/checkout/sessions')).toHaveLength(made + 1);
    close();
  });

  it('the confirm route answers by what went wrong, with Stripe’s wording kept for the log', async () => {
    const fake = stripeFake();
    const { env, close } = await fresh(fake);
    vi.stubGlobal('fetch', fake.fetchImpl);
    const CHECKOUT = '/api/auth/plan/checkout';
    const CONFIRM = '/api/auth/plan/confirm';
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    // where the membership is not for sale, or the session id cannot be one: the request is wrong, Stripe is not asked
    const noSale = await fresh(stripeFake(), { STRIPE_SECRET_KEY: '' });
    const off = await planApp(noSale.env, { id: 'u1' }, CONFIRM)({ sessionId: 'cs_test_abc123def456' });
    expect(off.status).toBe(400);
    expect(((await off.json()) as { error: string }).error).toBe('The membership is not for sale on this instance');
    const odd = await planApp(env, { id: 'u1' }, CONFIRM)({ sessionId: 'not a session' });
    expect(odd.status).toBe(400);
    expect(fake.calls).toEqual([]);
    noSale.close();

    const started = (await (await planApp(env, { id: 'u1' }, CHECKOUT)({ requestKey: KEY })).json()) as { sessionId: string };
    expect(logged).not.toHaveBeenCalled();
    // another account's checkout is refused as not theirs; an unpaid one as not ready yet
    const stolen = await planApp(env, OTHER, CONFIRM)({ sessionId: started.sessionId });
    expect(stolen.status).toBe(403);
    const unpaid = await planApp(env, { id: 'u1' }, CONFIRM)({ sessionId: started.sessionId });
    expect(unpaid.status).toBe(409);
    expect(((await unpaid.json()) as { error: string }).error).toBe('Payment has not completed yet');

    // a call that failed is 502 and one plain sentence: Stripe's wording goes to the log, not to the person
    fake.setDown(true);
    const res = await planApp(env, { id: 'u1' }, CONFIRM)({ sessionId: started.sessionId });
    fake.setDown(false);
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('Could not confirm the subscription just now. Please try again in a moment.');
    expect(body.error).not.toMatch(/unreachable/);
    expect(String(logged.mock.calls.at(-1)!.join(' '))).toMatch(/unreachable/);
    // and the key is in no log line, nor in anything the browser was given
    expect(String(logged.mock.calls.map((c) => c.join(' ')).join(' '))).not.toContain('sk_test_worker');
    expect(JSON.stringify(body)).not.toContain('sk_test_worker');
    close();
  });

  it('the portal route hands the browser the link, and says one plain sentence when Stripe refuses it', async () => {
    const fake = stripeFake();
    const { env, close } = await fresh(fake);
    vi.stubGlobal('fetch', fake.fetchImpl);
    const subscriber = { id: 'u1', email: OWNER.email, stripe_customer_id: 'cus_1' };
    const given = await planApp(env, subscriber)({ returnPath: '/dashboard' });
    expect(given.status).toBe(200);
    expect(await given.json()).toEqual({ url: fake.links.portal() });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    fake.refuseNext(400, 'You must configure the customer portal in your Stripe Dashboard before using this API.');
    const refused = await planApp(env, subscriber)();
    expect(refused.status).toBe(502);
    const body = (await refused.json()) as { error: string };
    expect(body.error).toBe('Could not open the payment pages just now. Please try again in a moment.');
    // the person is not shown Stripe's wording; the operator is told where the setting is
    expect(body.error).not.toMatch(/Dashboard/i);
    expect(String(logged.mock.calls[0].join(' '))).toMatch(/dashboard\.stripe\.com\/settings\/billing\/portal/);
    close();
  });

  it('the webhook route answers an event whose record is not ready with an error, so Stripe sends it again — and applies it when it is', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fake = stripeFake();
    const { env, close, user, marked } = await fresh(fake);
    vi.stubGlobal('fetch', fake.fetchImpl);
    const send = webhookApp(env);
    const id = await paid(fake, env);
    const session = fake.sessions.get(id)!;
    const subscriptionId = session.subscription!;
    const event = { id: 'evt_route_not_ready', type: 'checkout.session.completed', data: { object: { id } } };

    session.subscription = null; // paid, and Stripe has not written its subscription yet
    const notReady = await send(event);
    expect(notReady.status).toBe(500);
    expect(await notReady.json()).toEqual({ ok: false, error: 'Webhook could not be processed' });
    expect((await user()).photo_plan_active).toBe(0);
    expect(await marked('evt_route_not_ready')).toBe(0);

    session.subscription = subscriptionId;
    const ok = await send(event);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, result: { handled: true, type: 'checkout.session.completed', userId: 'u1', outcome: 'applied' } });
    expect(await user()).toMatchObject({ photo_plan_active: 1, stripe_subscription_id: subscriptionId });
    expect(await marked('evt_route_not_ready')).toBe(1);

    // a signature that is not Stripe's is refused before anything is read: 401, as ever
    expect((await send({ ...event, id: 'evt_route_bad_signature' }, 'whsec_wrong')).status).toBe(401);
    close();
  });

  it('a webhook whose object is not the one on record is refused, told to the operator, and acknowledged', async () => {
    const fake = stripeFake();
    const { env, close, user } = await fresh(fake);
    vi.stubGlobal('fetch', fake.fetchImpl);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const id = await paid(fake, env);
    const subscription = subscriptionOf(fake, id);
    subscription.items.data[0] = { price: { ...subscription.items.data[0].price, unit_amount: 1 } };
    const res = await webhookApp(env)({ id: 'evt_route_mismatch', type: 'checkout.session.completed', data: { object: { id } } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, result: { handled: false, type: 'checkout.session.completed', rejected: expect.stringContaining("is not on the checkout's terms") } });
    expect((await user()).photo_plan_active).toBe(0);
    expect(logged).toHaveBeenCalledWith(expect.stringMatching(/Stripe webhook rejected \(checkout\.session\.completed\)/));
    close();
  });
});

describe('the membership — webhooks keep the account in step with Stripe', () => {
  it('checkout.session.completed turns the membership on from the subscription as it is at Stripe — not from the event’s copy of it — and closes the checkout with it', async () => {
    const fake = stripeFake();
    const { env, close, user, checkouts, marked } = await fresh(fake);
    const id = await paid(fake, env);
    const session = fake.sessions.get(id)!;
    const result = await delivered(fake, env, 'checkout.session.completed', {
      // the copy says what it likes: only the id is taken from it
      id, status: 'complete', payment_status: 'no_payment_required', subscription: 'sub_test_nottheone', metadata: { user_id: 'nobody' },
    }, 'evt_completed');
    expect(result).toMatchObject({ handled: true, outcome: 'applied', userId: 'u1' });
    expect(await user()).toMatchObject({ photo_plan_active: 1, stripe_subscription_id: session.subscription, membership_status: 'active' });
    expect(await checkouts()).toMatchObject([{ state: 'complete', session_id: id, subscription_id: session.subscription }]);
    // marked processed — once, with the change
    expect(await marked('evt_completed')).toBe(1);
    // the subscription was read at Stripe for it; the event's copy was never stored from
    expect(fake.on(`/subscriptions/${session.subscription}`, 'GET')).toHaveLength(1);
    expect(fake.on('/sub_test_nottheone')).toEqual([]);
    close();
  });

  it('an event sent twice is applied once — and two deliveries that overlapped leave one application, whole', async () => {
    const fake = stripeFake();
    const { env, close, user, marked } = await fresh(fake);
    const id = await paid(fake, env);
    const event = { id: 'evt_twice', type: 'checkout.session.completed', data: { object: { id } } };
    expect(await handleStripeWebhookEvent(env, event, fake.fetchImpl)).toMatchObject({ handled: true, outcome: 'applied' });
    const after = await user();
    const calls = fake.calls.length;
    expect(await handleStripeWebhookEvent(env, event, fake.fetchImpl)).toEqual({ handled: true, type: 'checkout.session.completed', duplicate: true });
    expect(fake.calls).toHaveLength(calls); // Stripe is not even asked
    expect(without(await user(), 'membership_synced_at')).toEqual(without(after, 'membership_synced_at'));
    expect(await marked('evt_twice')).toBe(1);

    // a delivery that looked before another marked the event, and writes after it: its write rolls back with its mark
    const second = await paid(fake, env, { requestKey: OTHER_KEY, user: OTHER });
    fake.onCall = async () => {
      if (!(await marked('evt_overlapped'))) await env.DB.prepare("INSERT INTO webhook_events (id) VALUES ('evt_overlapped')").run();
    };
    expect(await delivered(fake, env, 'checkout.session.completed', { id: second }, 'evt_overlapped')).toEqual({ handled: true, type: 'checkout.session.completed', duplicate: true });
    expect((await user('u2')).photo_plan_active).toBe(0); // nothing of the rolled-back write remains
    expect(await marked('evt_overlapped')).toBe(1);
    close();
  });

  it('an older event handled slowly cannot overwrite what a newer one wrote', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-14T09:00:00.000Z'));
      const fake = stripeFake();
      const { env, close, user, marked } = await fresh(fake);
      const id = await paid(fake, env);
      await confirmMembershipCheckout(env, 'u1', id, fake.fetchImpl);
      const subscriptionId = subscriptionOf(fake, id).id;

      // the older event's write is held back, as a slow Worker would hold it
      let release!: () => void;
      let parked!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const atTheGate = new Promise<void>((resolve) => { parked = resolve; });
      const realBatch = env.DB.batch.bind(env.DB);
      let held: Promise<void> | null = gate;
      env.DB.batch = (async (statements: never[]) => {
        const wait = held;
        held = null;
        if (wait) {
          parked();
          await wait;
        }
        return realBatch(statements);
      }) as typeof env.DB.batch;

      vi.setSystemTime(new Date('2026-12-14T10:00:00.000Z'));
      const older = delivered(fake, env, 'customer.subscription.updated', { id: subscriptionId, status: 'active' }, 'evt_older');
      await atTheGate; // it has read the subscription — alive, paid — and is about to write
      // …the subscription ends at Stripe, and the newer event lands first
      vi.setSystemTime(new Date('2026-12-14T10:00:05.000Z'));
      fake.subscriptions.get(subscriptionId)!.status = 'canceled';
      expect(await delivered(fake, env, 'customer.subscription.deleted', { id: subscriptionId }, 'evt_newer')).toMatchObject({ handled: true, applied: true, status: 'canceled' });
      expect(await user()).toMatchObject({ photo_plan_active: 0, photo_bytes_quota: FREE_PHOTO_BYTES });

      release();
      expect(await older).toMatchObject({ handled: true, superseded: true });
      // the account stays as the newer event left it
      expect(await user()).toMatchObject({
        photo_plan_active: 0, photo_bytes_quota: FREE_PHOTO_BYTES, stripe_subscription_id: '', membership_synced_at: '2026-12-14T10:00:05.000Z',
      });
      // both are marked processed: the older one was handled, it simply had nothing newer to say
      expect([await marked('evt_older'), await marked('evt_newer')]).toEqual([1, 1]);
      close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('an older event sent after a newer one finds the state as it is now — not the state it was told of', async () => {
    const fake = stripeFake();
    const { env, close, user } = await fresh(fake);
    const id = await paid(fake, env);
    await confirmMembershipCheckout(env, 'u1', id, fake.fetchImpl);
    const subscriptionId = subscriptionOf(fake, id).id;
    fake.subscriptions.get(subscriptionId)!.status = 'canceled';
    await delivered(fake, env, 'customer.subscription.deleted', { id: subscriptionId }, 'evt_newer');
    // the renewal from a week ago, delivered now, saying the subscription is alive and paid years ahead
    const stale = await delivered(fake, env, 'invoice.paid', {
      subscription: subscriptionId, period_end: T0 + 5 * 365 * DAY, status: 'active',
      parent: { subscription_details: { parent: subscriptionId, metadata: { user_id: 'u1', interval: 'year' } } },
    }, 'evt_old_renewal');
    expect(stale).toMatchObject({ handled: true, userId: 'u1', status: 'canceled' });
    expect(await user()).toMatchObject({ photo_plan_active: 0, photo_plan_renews_at: '', membership_status: '' });
    close();
  });

  it('a webhook that arrives before the checkout is saved: the record made before the call is what it finds, and the session is attached to it', async () => {
    const fake = stripeFake();
    const { env, close, user, checkouts } = await fresh(fake);
    // Stripe answered; the Worker was interrupted before it could save the answer
    const realPrepare = env.DB.prepare.bind(env.DB);
    env.DB.prepare = ((sql: string) => {
      if (sql.includes("UPDATE membership_checkouts SET state = CASE WHEN state = 'started'")) throw new Error('the Worker was interrupted');
      return realPrepare(sql);
    }) as typeof env.DB.prepare;
    await expect(start(fake, env)).rejects.toThrow(/interrupted/);
    expect(await checkouts()).toMatchObject([{ state: 'started', session_id: '' }]);
    const id = [...fake.sessions.keys()][0];
    env.DB.prepare = realPrepare;

    // the customer pays, and Stripe's event outruns everything here
    fake.pay(id);
    expect(await delivered(fake, env, 'checkout.session.completed', { id, subscription: 'sub_test_nottheone' }, 'evt_outran')).toMatchObject({ handled: true, outcome: 'applied' });
    const subscriptionId = subscriptionOf(fake, id).id;
    expect(await user()).toMatchObject({ photo_plan_active: 1, stripe_subscription_id: subscriptionId });
    expect(await checkouts()).toMatchObject([{ state: 'complete', session_id: id, subscription_id: subscriptionId }]);

    // the request that never got its answer is retried: the same session, and the record stays as the event left it
    expect((await start(fake, env)).id).toBe(id);
    expect([...fake.sessions.values()]).toHaveLength(1);
    expect(await checkouts()).toMatchObject([{ state: 'complete' }]);
    close();
  });

  it('an event whose record is not ready is an error — so Stripe sends it again — and applies when it is', async () => {
    const fake = stripeFake();
    const { env, close, user, marked } = await fresh(fake);
    const id = await paid(fake, env);
    const subscriptionId = subscriptionOf(fake, id).id;
    const event = { id: 'evt_not_ready', type: 'checkout.session.completed', data: { object: { id } } };
    // paid, and Stripe has not written its subscription yet
    fake.sessions.get(id)!.subscription = null;
    await expect(handleStripeWebhookEvent(env, event, fake.fetchImpl)).rejects.toThrow(/no subscription yet/);
    expect((await user()).photo_plan_active).toBe(0);
    expect(await marked('evt_not_ready')).toBe(0);
    // Stripe does not answer at all: the same — an error, nothing applied, nothing marked
    fake.sessions.get(id)!.subscription = subscriptionId;
    fake.setDown(true);
    await expect(handleStripeWebhookEvent(env, event, fake.fetchImpl)).rejects.toThrow(/unreachable/);
    fake.setDown(false);
    expect(await marked('evt_not_ready')).toBe(0);

    expect(await handleStripeWebhookEvent(env, event, fake.fetchImpl)).toMatchObject({ handled: true, outcome: 'applied' });
    expect(await user()).toMatchObject({ photo_plan_active: 1, stripe_subscription_id: subscriptionId });
    expect(await marked('evt_not_ready')).toBe(1);
    close();
  });

  it('a subscription that is not on the checkout’s terms is refused — nothing is applied of it, and the event is not marked', async () => {
    const fake = stripeFake();
    const { env, close, user, marked, checkouts } = await fresh(fake);
    const id = await paid(fake, env);
    const subscription = subscriptionOf(fake, id);
    subscription.items.data[0] = { price: { ...subscription.items.data[0].price, unit_amount: 1 } };
    expect(await delivered(fake, env, 'checkout.session.completed', { id }, 'evt_mismatch')).toEqual({
      handled: false, type: 'checkout.session.completed', rejected: expect.stringContaining("is not on the checkout's terms: 1 usd"),
    });
    expect((await user()).photo_plan_active).toBe(0);
    expect(await marked('evt_mismatch')).toBe(0);
    expect(await checkouts()).toMatchObject([{ state: 'open' }]);
    close();
  });

  it('a second checkout paid for by an account already a member: the new subscription is ended at Stripe at once, and the member stays on the first', async () => {
    const fake = stripeFake();
    const { env, close, user, checkouts } = await fresh(fake);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const first = await paid(fake, env);
    await confirmMembershipCheckout(env, 'u1', first, fake.fetchImpl);
    const held = (await user()).stripe_subscription_id;
    // two tabs, two checkouts, both paid for: this one heard of through the event, before the browser is back
    const second = await paid(fake, env, { requestKey: OTHER_KEY });
    const secondSubscription = subscriptionOf(fake, second).id;
    expect(await delivered(fake, env, 'checkout.session.completed', { id: second }, 'evt_second')).toMatchObject({ handled: true, outcome: 'duplicate' });
    expect(fake.subscriptions.get(secondSubscription)!.status).toBe('canceled');
    expect(fake.on(`/subscriptions/${secondSubscription}`)[0]).toMatchObject({ idempotencyKey: `end:${secondSubscription}` });
    expect(await user()).toMatchObject({ photo_plan_active: 1, stripe_subscription_id: held });
    expect(await checkouts()).toMatchObject([{ state: 'complete' }, { state: 'duplicate', subscription_id: secondSubscription }]);
    expect(logged).toHaveBeenCalledWith(expect.stringMatching(/second subscription/));
    close();
  });

  it('invoice.paid renews the membership from the subscription as it is at Stripe', async () => {
    const fake = stripeFake();
    const { env, close, user } = await fresh(fake);
    const id = await paid(fake, env);
    await confirmMembershipCheckout(env, 'u1', id, fake.fetchImpl);
    const subscriptionId = subscriptionOf(fake, id).id;
    const renewed = T0 + 365 * DAY;
    fake.clock.now = () => renewed;
    fake.subscriptions.get(subscriptionId)!.current_period_end = renewed + 365 * DAY;
    expect(await delivered(fake, env, 'invoice.paid', {
      customer: 'cus_whatever', subscription: subscriptionId, period_end: 12345, parent: { subscription_details: { parent: subscriptionId, metadata: { user_id: 'u1', interval: 'year' } } },
    }, 'evt_renewal')).toMatchObject({ handled: true, userId: 'u1', applied: true, status: 'active' });
    expect((await user()).photo_plan_renews_at).toBe(new Date((renewed + 365 * DAY) * 1000).toISOString());
    close();
  });

  it('a subscription that is trialling makes the account a trial; past_due keeps it a member and says the payment is to be put right; a payment given up is a failure that can still be mended; ended, free again', async () => {
    const fake = stripeFake();
    const { env, close, user } = await fresh(fake);
    const id = await paid(fake, env, { trial: true });
    await delivered(fake, env, 'checkout.session.completed', { id }, 'evt_trial');
    const subscription = subscriptionOf(fake, id);
    let row = await user();
    expect(row).toMatchObject({ photo_plan_active: 1, membership_interval: 'year', membership_trial_ends_at: new Date(TRIAL_END * 1000).toISOString(), membership_status: 'trialing' });
    expect(row.membership_trial_used_at).not.toBe('');

    // a payment failed, and Stripe is still trying: still a member — and the account carries the state, to ask for a card
    subscription.status = 'past_due';
    subscription.trial_end = null;
    expect(await delivered(fake, env, 'customer.subscription.updated', { id: subscription.id }, 'evt_past_due')).toMatchObject({ handled: true, applied: true, status: 'past_due' });
    row = await user();
    expect(row).toMatchObject({ photo_plan_active: 1, membership_status: 'past_due', membership_trial_ends_at: '', photo_bytes_quota: PLAN_PHOTO_BYTES });
    expect(membershipStatus(row as unknown as UserRow)).toMatchObject({ state: 'member', active: true, status: 'past_due' });

    // given up: not a member until it is put right — with the subscription still attached, so that it can be
    subscription.status = 'unpaid';
    await delivered(fake, env, 'customer.subscription.updated', { id: subscription.id }, 'evt_unpaid');
    row = await user();
    expect(row).toMatchObject({ photo_plan_active: 0, membership_status: 'unpaid', stripe_subscription_id: subscription.id, photo_bytes_quota: FREE_PHOTO_BYTES });
    expect(membershipStatus(row as unknown as UserRow)).toMatchObject({ state: 'free', active: false, status: 'unpaid' });

    // paid at last: a member again — the outcome Stripe confirms now, after the earlier failure
    subscription.status = 'active';
    expect(await delivered(fake, env, 'invoice.paid', { subscription: subscription.id }, 'evt_paid_at_last')).toMatchObject({ applied: true, status: 'active' });
    expect(await user()).toMatchObject({ photo_plan_active: 1, membership_status: 'active', photo_bytes_quota: PLAN_PHOTO_BYTES });

    subscription.status = 'canceled'; // as Stripe has it once it is deleted
    await delivered(fake, env, 'customer.subscription.deleted', { id: subscription.id }, 'evt_ended');
    row = await user();
    expect(row).toMatchObject({
      photo_plan_active: 0, photo_bytes_quota: FREE_PHOTO_BYTES, stripe_subscription_id: '', photo_plan_renews_at: '', membership_interval: '', membership_status: '',
    });
    expect(row.membership_trial_used_at).not.toBe(''); // the trial has been had
    expect(row.stripe_customer_id).not.toBe(''); // kept, so a return reuses it
    close();
  });

  it('a trial with no card behind it ends by itself the day it runs out — and the event’s copy of the subscription is not what is believed', async () => {
    const fake = stripeFake();
    const { env, close, user } = await fresh(fake);
    const id = await paid(fake, env, { trial: true });
    await delivered(fake, env, 'checkout.session.completed', { id }, 'evt_trial');
    const subscription = subscriptionOf(fake, id);
    expect(await user()).toMatchObject({ photo_plan_active: 1 });
    // Stripe’s own way of ending a trial nobody paid for: the subscription is canceled. The event's copy, sent on time, still says trialling.
    subscription.status = 'canceled';
    expect(await delivered(fake, env, 'customer.subscription.updated', { id: subscription.id, status: 'trialing' }, 'evt_trial_ended')).toMatchObject({ handled: true, applied: true, status: 'canceled' });
    expect(await user()).toMatchObject({ photo_plan_active: 0, photo_bytes_quota: FREE_PHOTO_BYTES, membership_trial_ends_at: '' });
    close();
  });

  it('the end of a subscription an account has let go of already does not end the one it holds now', async () => {
    const fake = stripeFake();
    const { env, close, user } = await fresh(fake);
    const first = await paid(fake, env);
    await delivered(fake, env, 'checkout.session.completed', { id: first }, 'evt_first');
    const firstSubscription = subscriptionOf(fake, first).id;
    fake.subscriptions.get(firstSubscription)!.status = 'canceled';
    await delivered(fake, env, 'customer.subscription.deleted', { id: firstSubscription }, 'evt_first_ended');
    expect((await user()).photo_plan_active).toBe(0);
    // back for more: the trial had, this one is paid for at once
    const second = await paid(fake, env, { requestKey: OTHER_KEY });
    await delivered(fake, env, 'checkout.session.completed', { id: second }, 'evt_second');
    const secondSubscription = subscriptionOf(fake, second).id;
    expect(await user()).toMatchObject({ photo_plan_active: 1, stripe_subscription_id: secondSubscription });
    // an old "deleted" for the first, delivered late: not this account's subscription any more
    expect(await delivered(fake, env, 'customer.subscription.deleted', { id: firstSubscription }, 'evt_first_ended_late')).toMatchObject({ handled: true, applied: false, another: true });
    expect(await user()).toMatchObject({ photo_plan_active: 1, stripe_subscription_id: secondSubscription, photo_bytes_quota: PLAN_PHOTO_BYTES });
    close();
  });

  it('a subscription whose first payment never completed is gone from Stripe: the event’s word for it is final, and ends what it began', async () => {
    const fake = stripeFake();
    const { env, close, user } = await fresh(fake);
    const id = await paid(fake, env);
    const subscription = subscriptionOf(fake, id);
    subscription.status = 'incomplete';
    await delivered(fake, env, 'customer.subscription.updated', { id: subscription.id }, 'evt_incomplete');
    // not a member — with the subscription still attached, as it may yet be paid for
    expect(await user()).toMatchObject({ photo_plan_active: 0, membership_status: 'incomplete', stripe_subscription_id: subscription.id });
    fake.subscriptions.delete(subscription.id); // Stripe deletes it, and can no longer say anything of it
    expect(await delivered(fake, env, 'customer.subscription.deleted', { id: subscription.id, status: 'incomplete_expired' }, 'evt_expired')).toMatchObject({ handled: true, applied: true });
    expect(await user()).toMatchObject({ photo_plan_active: 0, stripe_subscription_id: '', membership_status: '' });
    close();
  });

  it('a delayed payment: failed, the account follows; cleared, it is a member', async () => {
    const fake = stripeFake();
    const { env, close, user, checkouts } = await fresh(fake);
    const id = await paid(fake, env, {}, { pending: true });
    // the session is complete and unpaid: nothing to apply yet
    expect(await delivered(fake, env, 'checkout.session.completed', { id }, 'evt_pending')).toMatchObject({ handled: true, outcome: 'pending' });
    expect((await user()).photo_plan_active).toBe(0);
    await delivered(fake, env, 'checkout.session.async_payment_failed', { id }, 'evt_async_failed');
    expect(await user()).toMatchObject({ photo_plan_active: 0, membership_status: 'incomplete' });
    expect(await checkouts()).toMatchObject([{ state: 'payment_failed' }]);
    fake.settle(id, 'succeeded');
    expect(await delivered(fake, env, 'checkout.session.async_payment_succeeded', { id }, 'evt_async_paid')).toMatchObject({ handled: true, outcome: 'applied' });
    expect(await user()).toMatchObject({ photo_plan_active: 1, membership_status: 'active' });
    close();
  });

  it('ignores what it does not know, and says so for a subscription of nobody here, a checkout nobody here made, and objects Stripe no longer has', async () => {
    const fake = stripeFake();
    const { env, close } = await fresh(fake);
    expect(await delivered(fake, env, 'charge.succeeded', {})).toEqual({ handled: false, ignored: 'charge.succeeded' });
    // a subscription Stripe has, that no account here is attached to
    fake.subscriptions.set('sub_test_foreign12345', {
      id: 'sub_test_foreign12345', object: 'subscription', customer: 'cus_test_foreign', status: 'active', items: { data: [] },
      current_period_end: T0, trial_end: null, cancel_at: null, cancel_at_period_end: false, metadata: {},
    });
    expect(await delivered(fake, env, 'invoice.paid', { subscription: 'sub_test_foreign12345' }, 'evt_foreign')).toMatchObject({ handled: false, reason: 'unknown_subscription' });
    // a checkout made in Stripe's dashboard, carrying none of our references
    fake.sessions.set('cs_test_madeindashboard', {
      id: 'cs_test_madeindashboard', object: 'checkout.session', mode: 'subscription', status: 'complete', payment_status: 'paid', customer: 'cus_test_dashboard',
      subscription: null, client_reference_id: '', metadata: {}, success_url: '', cancel_url: '', priceId: '', trialDays: 0, subscriptionMetadata: {},
    });
    expect(await delivered(fake, env, 'checkout.session.completed', { id: 'cs_test_madeindashboard' }, 'evt_dashboard')).toMatchObject({ handled: false, reason: 'unknown_checkout' });
    // objects Stripe no longer has
    expect(await delivered(fake, env, 'invoice.paid', { subscription: 'sub_test_gonefromstripe' }, 'evt_gone')).toMatchObject({ handled: false, reason: 'no_such_subscription' });
    expect(await delivered(fake, env, 'checkout.session.completed', { id: 'cs_test_neverwasone' }, 'evt_never')).toMatchObject({ handled: false, reason: 'no_such_object' });
    // the day before a trial ends, as Stripe's own reminder goes out: nothing to do but know whose it is
    const id = await paid(fake, env, { trial: true });
    await delivered(fake, env, 'checkout.session.completed', { id }, 'evt_trial');
    expect(await delivered(fake, env, 'customer.subscription.trial_will_end', { id: subscriptionOf(fake, id).id }, 'evt_will_end')).toMatchObject({ handled: true, userId: 'u1' });
    close();
  });
});

describe('Stripe webhook signatures', () => {
  it('verifies Stripe-Signature HMAC-SHA256 with replay window and secret rotation', async () => {
    const body = '{"id":"evt_1","type":"invoice.paid"}';
    const now = 1_700_000_000;
    const header = sign(body, 'whsec_worker', now);
    expect(await verifyStripeSignature(utf8(body), header, 'whsec_worker', now)).toBe(true);
    expect(await verifyStripeSignature(utf8(body), `t=${now},v1=${'a'.repeat(64)},${header.split(',')[1]}`, 'whsec_worker', now)).toBe(true);
    expect(await verifyStripeSignature(utf8(body + ' '), header, 'whsec_worker', now)).toBe(false);
    expect(await verifyStripeSignature(utf8(body), header, 'whsec_wrong', now)).toBe(false);
    expect(await verifyStripeSignature(utf8(body), header, 'whsec_worker', now + 400)).toBe(false);
  });

  it('sanitizes return paths against open redirects', () => {
    expect(safeReturnPath('/dashboard?a=1')).toBe('/dashboard');
    expect(safeReturnPath('//evil.com')).toBe('/dashboard');
    expect(safeReturnPath('https://evil.com')).toBe('/dashboard');
  });
});
