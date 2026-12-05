/**
 * A webhook that fails to be processed is the most valuable failure to hear
 * about. The sender still gets the answer it always got (Shopify a 200 — it
 * would only retry —, Stripe a 500), the log keeps its line, and the tracker
 * is told which webhook, which topic, which store — and nothing of what the
 * webhook carried.
 */
// @ts-expect-error — Node's crypto types are not in the worker's tsconfig; the test runs under Node
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startApi, makeStore, type Api } from './helpers/api';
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

/** One Stripe event, signed as Stripe signs: `t=…,v1=HMAC(t.body)`. */
function stripeEvent(event: Record<string, unknown>, secret = 'whsec_worker') {
  const body = JSON.stringify(event);
  const t = Math.floor(Date.now() / 1000);
  return { body, init: { method: 'POST', headers: { ...JSONH, 'stripe-signature': `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}` }, body } };
}

describe('a webhook that cannot be processed is reported', () => {
  let sink: ReturnType<typeof capture>;
  let api: Api;

  beforeEach(async () => {
    __resetReportBudgetForTests();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sink = capture();
    api = await startApi({ SENTRY_DSN: `http://public@127.0.0.1:${await sink.listen()}/42`, STRIPE_WEBHOOK_SECRET: 'whsec_worker' });
    // the bootstrap writes; let it finish before the database turns read-only
    expect((await api.anon.fetch('/api/health')).status).toBe(200);
  });
  afterEach(async () => {
    api.close();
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
      data: { object: { customer: 'cus_1', email: 'billing@example.com', parent: { subscription_details: { parent: 'sub_1', metadata: { user_id: 'sub' } } }, period_end: Math.floor(Date.now() / 1000) + 30 * 86400 } },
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
    for (const secret of ['billing@example.com', 'cus_1', 'sub_1', 'customer', 'subscription']) {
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
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sink.envelopes).toHaveLength(0);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('with no DSN configured, a failed webhook is logged exactly as before and nothing is sent', async () => {
    // no DSN in this env, and no way out: every fetch is recorded and answered with a refusal
    const network = vi.fn();
    vi.stubGlobal('fetch', network);
    api = await startApi({ STRIPE_WEBHOOK_SECRET: 'whsec_worker' });
    await api.signIn('sub');
    const { body, init } = stripeEvent({ id: 'evt_3', type: 'invoice.paid', data: { object: { parent: { subscription_details: { metadata: { user_id: 'sub' } } } } } });
    await writesFail(api.env);

    const res = await api.anon.fetch('/api/webhooks/stripe', { ...init, body });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: 'Webhook could not be processed' });
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith('Stripe webhook failed:', expect.stringMatching(/readonly/));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(network).not.toHaveBeenCalled();
  });
});
