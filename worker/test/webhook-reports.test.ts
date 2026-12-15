/**
 * A webhook that fails to be processed is the most valuable failure to hear
 * about. The sender still gets the answer it always got (Shopify a 200 — it
 * would only retry —, Stripe a 500), the log keeps its line, and the tracker
 * is told which webhook, which topic, which store — and nothing of what the
 * webhook carried.
 */
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startApi, makeStore, type Api } from './helpers/api';
import { stripeFake } from './helpers/stripe';
import { capture } from './helpers/tracker';
import { saveIntegration } from '../src/shopify';
import { __resetReportBudgetForTests } from '../src/errors';
import type { Env } from '../src/config';

const JSONH = { 'content-type': 'application/json' };

/** From here on every write to the database fails, as it would during an outage: a webhook has to be processed on one. */
const writesFail = (env: Env) => env.DB.prepare('PRAGMA query_only = ON').first();

/** One delivery of a Shopify order, signed as Shopify signs: HMAC over the raw body. */
function shopifyOrder(body: string, eventId: string) {
  return {
    method: 'POST',
    headers: {
      ...JSONH,
      'x-shopify-topic': 'orders/create',
      'x-shopify-shop-domain': 'hook-mart.myshopify.com',
      'x-shopify-hmac-sha256': createHmac('sha256', 'whsec_local').update(body).digest('base64'),
      'x-shopify-webhook-id': eventId,
    },
    body,
  };
}

/**
 * Stripe, on a local port — an event's object is read back from there before
 * anything is applied of it, so a webhook can only be processed against it.
 */
async function stripeStandingIn() {
  const stripe = stripeFake();
  const subscription = { id: 'sub_test_report0001', object: 'subscription' as const, customer: 'cus_1', status: 'active', items: { data: [] }, current_period_end: 1_800_000_000, trial_end: null, cancel_at: null, cancel_at_period_end: false, metadata: { user_id: 'sub' } };
  stripe.subscriptions.set(subscription.id, subscription);
  const standIn = await stripe.listen();
  return { origin: standIn.origin, close: stripe.close, fake: stripe };
}

/** One Stripe event, signed as Stripe signs: `t=…,v1=HMAC(t.body)`. */
function stripeEvent(event: Record<string, unknown>, secret = 'whsec_worker') {
  const body = JSON.stringify(event);
  const t = Math.floor(Date.now() / 1000);
  return { body, init: { method: 'POST', headers: { ...JSONH, 'stripe-signature': `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}` }, body } };
}

describe('a webhook that cannot be processed is reported', () => {
  let sink: ReturnType<typeof capture>;
  let stripe: Awaited<ReturnType<typeof stripeStandingIn>>;
  let api: Api;

  beforeEach(async () => {
    __resetReportBudgetForTests();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sink = capture();
    stripe = await stripeStandingIn();
    api = await startApi({
      SENTRY_DSN: `http://public@127.0.0.1:${await sink.listen()}/42`, STRIPE_WEBHOOK_SECRET: 'whsec_worker',
      STRIPE_SECRET_KEY: 'sk_test_worker', STRIPE_API_BASE: `${stripe.origin}/v1`,
    });
    // the bootstrap writes; let it finish before the database turns read-only
    expect((await api.anon.fetch('/api/health')).status).toBe(200);
  });
  afterEach(async () => {
    api.close();
    await stripe.close();
    await sink.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('Shopify: still a 200 and the same line in the log; reported with its topic and store, carrying nothing of the order', async () => {
    const owner = await api.signIn('owner');
    const { store } = await makeStore(owner, 'Hook Mart');
    await saveIntegration(api.env, store.id, { shop: 'hook-mart.myshopify.com', token: 'shpatu_TOP-SHOPIFY-TOKEN', secret: 'whsec_local' });
    await writesFail(api.env);

    const order = shopifyOrder(JSON.stringify({ name: '#1001', email: 'shopper@example.com', line_items: [{ sku: 'HOOK-BEANS-1', quantity: 3 }] }), 'evt-report-1');
    const res = await api.anon.fetch('/api/webhooks/shopify', order);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false, error: 'Webhook could not be processed' });
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith('Shopify webhook failed:', expect.stringMatching(/readonly/));

    await vi.waitFor(() => expect(sink.envelopes).toHaveLength(1));
    const event = sink.envelopes[0].event;
    expect(event.tags).toEqual({ webhook: 'shopify', topic: 'orders/create', store: store.id });
    expect(event.transaction).toBe('/api/webhooks/shopify');
    expect(event.request).toEqual({ url: '/api/webhooks/shopify', method: 'POST', headers: { 'content-type': 'application/json' } });
    expect(event.exception.values[0]).toMatchObject({ type: 'Error' });
    expect(event.exception.values[0].value).toMatch(/readonly/);
    // no account is signed in on a webhook, and the order itself is the sender's business
    expect(event.user).toBeUndefined();
    for (const secret of ['shopper@example.com', '#1001', 'HOOK-BEANS-1', order.headers['x-shopify-hmac-sha256'], 'whsec_local', 'TOP-SHOPIFY-TOKEN']) {
      expect(sink.raw(), secret).not.toContain(secret);
    }
  });

  it('Stripe: still a 500 and the same line in the log; reported with its event type, carrying nothing of the event', async () => {
    await api.signIn('sub');
    const { body, init } = stripeEvent({
      id: 'evt_1',
      type: 'invoice.paid',
      data: { object: { customer: 'cus_1', email: 'billing@example.com', parent: { subscription_details: { parent: 'sub_test_report0001', metadata: { user_id: 'sub' } } }, period_end: Math.floor(Date.now() / 1000) + 30 * 86400 } },
    });
    await writesFail(api.env);

    const res = await api.anon.fetch('/api/webhooks/stripe', { ...init, body });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: 'Webhook could not be processed' });
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith('Stripe webhook failed:', expect.stringMatching(/readonly/));

    await vi.waitFor(() => expect(sink.envelopes).toHaveLength(1));
    const event = sink.envelopes[0].event;
    expect(event.tags).toEqual({ webhook: 'stripe', event_type: 'invoice.paid', event: 'evt_1' });
    expect(event.transaction).toBe('/api/webhooks/stripe');
    expect(event.request).toEqual({ url: '/api/webhooks/stripe', method: 'POST', headers: { 'content-type': 'application/json' } });
    expect(event.exception.values[0].value).toMatch(/readonly/);
    // the event's id is the one thing worth quoting: it is how the dashboard finds it
    expect(event.tags?.event).toBe('evt_1');
    expect(event.user).toBeUndefined();
    for (const secret of ['billing@example.com', 'cus_1', 'sub_test_report0001', 'customer', 'subscription', 'sk_test_worker']) {
      expect(sink.raw(), secret).not.toContain(secret);
    }
    // the signature: a hash over the very body that must not leave
    expect(sink.raw()).not.toContain((init.headers as Record<string, string>)['stripe-signature'].split(',')[1]);
  });

  it('an event Stripe sent that is merely ignored is not a failure: nothing is reported', async () => {
    const { body, init } = stripeEvent({ id: 'evt_2', type: 'customer.created', data: { object: { id: 'cus_9' } } });
    const res = await api.anon.fetch('/api/webhooks/stripe', { ...init, body });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, result: { handled: false, ignored: 'customer.created' } });
    // nor is an event that was handled
    await api.signIn('sub');
    const { body: applied, init: sent } = stripeEvent({ id: 'evt_2b', type: 'customer.subscription.updated', data: { object: { id: 'sub_test_report0001' } } });
    expect(await (await api.anon.fetch('/api/webhooks/stripe', { ...sent, body: applied })).json()).toMatchObject({ ok: true, result: { handled: true, userId: 'sub' } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sink.envelopes).toHaveLength(0);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('Stripe: an event whose object is not the one on record is refused — a 200, so it is not sent again — and that is reported too', async () => {
    await api.signIn('sub');
    // a checkout on record for the membership's year, whose subscription at Stripe costs something else
    const sessionId = 'cs_test_report00001';
    await api.env.DB.prepare(
      "INSERT INTO membership_checkouts (id, user_id, interval, trial, price_id, amount_cents, currency, state, session_id, subscription_id, request) VALUES ('checkout:sub:report-key-0001', 'sub', 'year', 0, 'price_test_report00001', 2000, 'usd', 'open', ?, 'sub_test_report0001', '')",
    ).bind(sessionId).run();
    stripe.fake.sessions.set(sessionId, {
      id: sessionId, object: 'checkout.session', mode: 'subscription', status: 'complete', payment_status: 'paid', customer: 'cus_1', subscription: 'sub_test_report0001',
      client_reference_id: 'checkout:sub:report-key-0001', metadata: { user_id: 'sub' }, success_url: '', cancel_url: '', priceId: 'price_test_report00001', trialDays: 0, subscriptionMetadata: {},
    });
    const price = { id: 'price_test_report00001', object: 'price' as const, product: 'prod_1', active: true, unit_amount: 9900, currency: 'usd', recurring: { interval: 'year' } };
    stripe.fake.subscriptions.get('sub_test_report0001')!.items = { data: [{ price }] };

    const { body, init } = stripeEvent({ id: 'evt_4', type: 'checkout.session.completed', data: { object: { id: sessionId } } });
    const res = await api.anon.fetch('/api/webhooks/stripe', { ...init, body });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, result: { handled: false, rejected: expect.stringContaining("is not on the checkout's terms") } });
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/Stripe webhook rejected \(checkout\.session\.completed\)/));
    await vi.waitFor(() => expect(sink.envelopes).toHaveLength(1));
    expect(sink.envelopes[0].event.tags).toEqual({ webhook: 'stripe', event_type: 'checkout.session.completed', event: 'evt_4' });
    for (const secret of ['cus_1', 'sub_test_report0001', 'cs_test_report00001', 'sk_test_worker']) expect(sink.raw(), secret).not.toContain(secret);
    // nothing was applied of it
    expect(((await api.env.DB.prepare("SELECT photo_plan_active FROM users WHERE id = 'sub'").first()) as { photo_plan_active: number }).photo_plan_active).toBe(0);
  });

  it('with no DSN configured, a failed webhook is logged exactly as before and nothing is sent', async () => {
    // no DSN in this env: the only way out that matters is the tracker's, and nothing goes to it
    const collected = sink.envelopes.length;
    api = await startApi({ STRIPE_WEBHOOK_SECRET: 'whsec_worker', STRIPE_SECRET_KEY: 'sk_test_worker', STRIPE_API_BASE: `${stripe.origin}/v1` });
    await api.signIn('sub');
    const { body, init } = stripeEvent({ id: 'evt_3', type: 'invoice.paid', data: { object: { subscription: 'sub_test_report0001', parent: { subscription_details: { metadata: { user_id: 'sub' } } } } } });
    await writesFail(api.env);

    const res = await api.anon.fetch('/api/webhooks/stripe', { ...init, body });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: 'Webhook could not be processed' });
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith('Stripe webhook failed:', expect.stringMatching(/readonly/));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sink.envelopes).toHaveLength(collected);
  });

  it('Stripe: with no secret key there is no reading an event back from Stripe — refused before any network or database, and reported', async () => {
    api = await startApi({ STRIPE_WEBHOOK_SECRET: 'whsec_worker' });
    const { body, init } = stripeEvent({ id: 'evt_5', type: 'invoice.paid', data: { object: { subscription: 'sub_test_report0001' } } });
    const res = await api.anon.fetch('/api/webhooks/stripe', { ...init, body });
    expect(res.status).toBe(500);
    expect(console.error).toHaveBeenCalledWith('Stripe webhook failed:', expect.stringMatching(/Stripe is not configured/));
  });
});
