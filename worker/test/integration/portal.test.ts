/**
 * The Stripe Customer Portal, over the real Worker with a stand-in for Stripe's
 * API on a local port (the Worker is told where by STRIPE_API_BASE): a
 * subscriber is sent to Stripe's hosted pages to change card or see an invoice,
 * and an account that never subscribed has nothing there to manage.
 */
// @ts-expect-error — Node's http types are not in the worker's tsconfig; tests run under Node
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type SignedIn, type TestServer } from '../harness';

const JSONH = { 'content-type': 'application/json' };
const PRICE = { id: 'price_photo', object: 'price', active: true, unit_amount: 200, currency: 'usd', recurring: { interval: 'month' } };
const MONTH = 30 * 86400;
const SESSION = 'cs_test_abcdefghijklmnop';
const SUBSCRIPTION = 'sub_test_abcdefghijklmnop';

/** Just enough of a request and of a response for the stand-in (Node's http types are not this package's). */
interface Incoming { url?: string; method?: string; on(event: 'data', fn: (chunk: string) => void): void; on(event: 'end', fn: () => void): void }
interface Outgoing { writeHead(status: number, headers: { 'content-type': string }): void; end(body: string): void }

/** Just enough of Stripe's API to get an account onto the plan, plus the portal:
 *  every portal session asked for is recorded, and `portalRefusal` makes Stripe turn it down. */
function stripeStub() {
  const state = { checkoutUser: '', portal: [] as { customer: string; returnUrl: string }[], portalRefusal: '' };
  const server = http.createServer((req: Incoming, res: Outgoing) => {
    const url = new URL(req.url || '/', 'http://stripe.test');
    const reply = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const form = (then: (params: URLSearchParams) => void) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => then(new URLSearchParams(body)));
    };
    if (url.pathname === '/v1/prices/price_photo') return reply(200, PRICE);
    if (url.pathname === '/v1/checkout/sessions' && req.method === 'POST') {
      return reply(200, { id: SESSION, url: 'https://checkout.stripe.com/pay/cs_test_abcdefghijklmnop', mode: 'subscription', payment_status: 'paid', customer: 'cus_test_1', subscription: SUBSCRIPTION, metadata: {} });
    }
    if (url.pathname === `/v1/checkout/sessions/${SESSION}`) {
      return reply(200, { id: SESSION, mode: 'subscription', payment_status: 'paid', customer: 'cus_test_1', subscription: SUBSCRIPTION, metadata: { user_id: state.checkoutUser }, client_reference_id: state.checkoutUser });
    }
    if (url.pathname === `/v1/subscriptions/${SUBSCRIPTION}`) {
      const periodEnd = Math.floor(Date.now() / 1000) + MONTH;
      return reply(200, { id: SUBSCRIPTION, status: 'active', current_period_end: periodEnd, cancel_at: null });
    }
    if (url.pathname === '/v1/billing_portal/sessions' && req.method === 'POST') {
      return form((params) => {
        if (state.portalRefusal) return reply(400, { error: { message: state.portalRefusal } });
        state.portal.push({ customer: params.get('customer') || '', returnUrl: params.get('return_url') || '' });
        reply(200, { id: 'bps_test_abc123def456', object: 'billing_portal.session', customer: params.get('customer'), url: 'https://billing.stripe.com/p/session/ptest_abc123def456', return_url: params.get('return_url') });
      });
    }
    reply(500, { error: { message: `no stub for ${req.method} ${url.pathname}` } });
  });
  return {
    state,
    listen: () => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port))),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('the Stripe Customer Portal', () => {
  let billing: TestServer;
  let alice: SignedIn;
  let bob: SignedIn;
  const stub = stripeStub();

  beforeAll(async () => {
    const port = await stub.listen();
    billing = await startServer({
      STRIPE_SECRET_KEY: 'sk_test_integration', STRIPE_PHOTO_PRICE_ID: 'price_photo', STRIPE_WEBHOOK_SECRET: 'whsec_integration',
      STRIPE_API_BASE: `http://127.0.0.1:${port}/v1`,
    });
    alice = await billing.signIn('alice@example.com');
    bob = await billing.signIn('bob@example.com');
  }, 120_000);
  afterAll(async () => { await billing?.close(); await stub.close(); });

  const portal = (who: SignedIn | TestServer, returnPath?: string) =>
    who.fetch('/api/auth/plan/portal', { method: 'POST', headers: JSONH, body: JSON.stringify(returnPath ? { returnPath } : {}) });

  it('sends a subscriber to Stripe’s portal, and brings them back to the page they left', async () => {
    // onto the plan the way a person gets there: Checkout, then back
    stub.state.checkoutUser = alice.user.id;
    expect((await alice.json('/api/auth/plan/checkout', { method: 'POST', headers: JSONH, body: '{}' })).url).toContain('checkout.stripe.com');
    expect((await alice.fetch('/api/auth/plan/confirm', { method: 'POST', headers: JSONH, body: JSON.stringify({ sessionId: SESSION }) })).status).toBe(200);

    const res = await portal(alice, '/dashboard/stores/abc?tab=products');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string };
    expect(body.url).toMatch(/^https:\/\/billing\.stripe\.com\//);
    // one call, naming the customer Checkout gave this account; Stripe returns to this site only
    expect(stub.state.portal).toEqual([{ customer: 'cus_test_1', returnUrl: `${billing.origin}/dashboard/stores/abc` }]);
  });

  it('has nothing to manage for an account that never subscribed', async () => {
    const res = await portal(bob);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('This account has no billing history');
    expect(stub.state.portal).toHaveLength(1);
  });

  it('is for a signed-in account only', async () => {
    expect((await portal(billing)).status).toBe(401);
    expect(stub.state.portal).toHaveLength(1);
  });

  it('answers 502 with a plain sentence when Stripe refuses the link', async () => {
    // what Stripe says until the Customer Portal is activated and configured in its dashboard
    stub.state.portalRefusal = 'You must configure the customer portal in your Stripe Dashboard before using this API.';
    const res = await portal(alice);
    stub.state.portalRefusal = '';
    expect(res.status).toBe(502);
    // Stripe's wording is for the operator's log — the person gets a sentence they can act on
    expect(await res.json()).toEqual({ error: 'Could not open the payment pages just now. Please try again in a moment.' });
    // …and the plan itself is untouched
    expect((await alice.json('/api/auth/me')).user.photo_plan.active).toBe(true);
  });
});
