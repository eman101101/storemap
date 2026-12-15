/**
 * The Stripe Customer Portal, over the real Worker with a stand-in for Stripe's
 * API on a local port (the Worker is told where by STRIPE_API_BASE): a
 * member is sent to Stripe's hosted pages to change card or see an invoice,
 * and an account that never subscribed has nothing there to manage.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type SignedIn, type TestServer } from '../harness';
import { stripeFake } from '../helpers/stripe';

const JSONH = { 'content-type': 'application/json' };

describe('the Stripe Customer Portal', () => {
  let billing: TestServer;
  let alice: SignedIn;
  let bob: SignedIn;
  const stripe = stripeFake();

  beforeAll(async () => {
    const standIn = await stripe.listen();
    billing = await startServer({
      STRIPE_SECRET_KEY: 'sk_test_integration', STRIPE_WEBHOOK_SECRET: 'whsec_integration',
      STRIPE_API_BASE: `${standIn.origin}/v1`,
    });
    alice = await billing.signIn('alice@example.com');
    bob = await billing.signIn('bob@example.com');
  }, 120_000);
  afterAll(async () => { await billing?.close(); await stripe.close(); });

  const portal = (who: SignedIn | TestServer, returnPath?: string) =>
    who.fetch('/api/auth/plan/portal', { method: 'POST', headers: JSONH, body: JSON.stringify(returnPath ? { returnPath } : {}) });

  it('sends a subscriber to Stripe’s portal, and brings them back to the page they left', async () => {
    // onto the plan the way a person gets there: Checkout, paid for on Stripe's page, then back
    const started = (await alice.json('/api/auth/plan/checkout', { method: 'POST', headers: JSONH, body: JSON.stringify({ requestKey: '6d2a0c51-2f6b-4b7e-9a30-000000000001' }) })) as { sessionId: string };
    stripe.pay(started.sessionId);
    expect((await alice.fetch('/api/auth/plan/confirm', { method: 'POST', headers: JSONH, body: JSON.stringify({ sessionId: started.sessionId }) })).status).toBe(200);

    const res = await portal(alice, '/dashboard/stores/abc?tab=products');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string };
    expect(body.url).toMatch(/^https:\/\/billing\.stripe\.com\//);
    // one call, naming the customer Checkout gave this account; Stripe returns to this site only
    const made = stripe.on('/billing_portal/sessions');
    expect(made).toHaveLength(1);
    expect(made[0].body.get('customer')).toBe(stripe.sessions.get(started.sessionId)!.customer);
    expect(made[0].body.get('return_url')).toBe(`${billing.origin}/dashboard/stores/abc`);
  });

  it('has nothing to manage for an account that never subscribed', async () => {
    const res = await portal(bob);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('This account has no billing history');
    expect(stripe.on('/billing_portal/sessions')).toHaveLength(1);
  });

  it('is for a signed-in account only', async () => {
    expect((await portal(billing)).status).toBe(401);
    expect(stripe.on('/billing_portal/sessions')).toHaveLength(1);
  });

  it('answers 502 with a plain sentence when Stripe refuses the link', async () => {
    // what Stripe says until the Customer Portal is activated and configured in its dashboard
    stripe.refuseNext(400, 'You must configure the customer portal in your Stripe Dashboard before using this API.');
    const res = await portal(alice);
    expect(res.status).toBe(502);
    // Stripe's wording is for the operator's log — the person gets a sentence they can act on
    expect(await res.json()).toEqual({ error: 'Could not open the payment pages just now. Please try again in a moment.' });
    // …and the plan itself is untouched
    expect((await alice.json('/api/auth/me')).user.membership.active).toBe(true);
  });
});
