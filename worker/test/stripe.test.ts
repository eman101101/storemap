import { createHmac } from 'node:crypto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { Hono } from 'hono';
import {
  safeReturnPath, verifyStripeSignature, createPlanCheckout,
  confirmPlanCheckout, setPlanCancellation, createPortalSession, handleStripeWebhookEvent,
} from '../src/stripe';
import { migrate } from '../src/migrate';
import { makeConfig, PHOTO_PLAN, type AppEnv, type Env } from '../src/config';
import { FREE_PHOTO_BYTES, PLAN_PHOTO_BYTES } from '../src/photos';
import { utf8 } from '../src/util';
import { sqliteEnv, insertUser } from './helpers/d1';
import type { UserRow } from '../src/session';
import authRoutes from '../src/routes/auth';

const sign = (body: string, secret: string, ts = 1_700_000_000) =>
  `t=${ts},v1=${createHmac('sha256', secret).update(`${ts}.${body}`, 'utf8').digest('hex')}`;

const STRIPE = { STRIPE_SECRET_KEY: 'sk_test_worker', STRIPE_PHOTO_PRICE_ID: 'price_photo', STRIPE_WEBHOOK_SECRET: 'whsec_worker', STRIPE_API_BASE: 'http://stripe.test/v1' };
const PRICE = { id: 'price_photo', object: 'price', active: true, unit_amount: 200, currency: 'usd', recurring: { interval: 'month' } };
const MONTH = 30 * 86400;
const T0 = 1_760_000_000; // a fixed "now" for period dates

/** Stripe's API, stubbed: every call is recorded, each path answers from `routes`. */
function stripeStub(routes: Record<string, unknown>) {
  const calls: { path: string; method: string; body: URLSearchParams | null }[] = [];
  const fetchImpl = (async (input: unknown, init?: { method?: string; body?: string }) => {
    const path = new URL(String(input)).pathname.replace('/v1', '');
    const method = init?.method || 'GET';
    calls.push({ path, method, body: init?.body ? new URLSearchParams(init.body) : null });
    if (!(path in routes)) return new Response(JSON.stringify({ error: { message: `no stub for ${method} ${path}` } }), { status: 500 });
    return new Response(JSON.stringify(routes[path]), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

async function fresh(vars: Record<string, string> = {}) {
  const { env, close } = sqliteEnv({ ...STRIPE, ...vars });
  await migrate(env);
  await insertUser(env, 'u1', 'owner@example.com');
  await insertUser(env, 'u2', 'other@example.com');
  const user = async (id = 'u1') => (await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first()) as Record<string, any>;
  return { env, close, user };
}

describe('the Photo plan — the Price it is sold by', () => {
  it('must be the plan the site advertises, and is read from Stripe once', async () => {
    vi.resetModules();
    const stripe = await import('../src/stripe');
    const { env } = sqliteEnv(STRIPE);
    const good = stripeStub({ '/prices/price_photo': PRICE });
    await stripe.verifyPlanPrice(env, good.fetchImpl);
    await stripe.verifyPlanPrice(env, good.fetchImpl);
    expect(good.calls).toHaveLength(1);

    // a wrong Price refuses checkout — and the next attempt reads the Price again
    vi.resetModules();
    const again = await import('../src/stripe');
    const bad = stripeStub({ '/prices/price_photo': { ...PRICE, unit_amount: 2000 } });
    await expect(again.verifyPlanPrice(env, bad.fetchImpl)).rejects.toThrow(/not the plan's price/);
    const fixed = stripeStub({ '/prices/price_photo': PRICE });
    await again.verifyPlanPrice(env, fixed.fetchImpl);
    expect(bad.calls).toHaveLength(1);
    expect(fixed.calls).toHaveLength(1);
  });
});

describe('the Photo plan — checkout', () => {
  it('is a subscription on the plan\'s Price, for the account that asked', async () => {
    const { env, close } = await fresh();
    const stub = stripeStub({ '/prices/price_photo': PRICE, '/checkout/sessions': { id: 'cs_test_abc123def456', url: 'https://checkout.stripe.com/pay/cs_test_abc123def456' } });
    const res = await createPlanCheckout(env, 'https://item.place', {
      user: { id: 'u1', email: 'owner@example.com' }, returnPath: '//evil.example', fetchImpl: stub.fetchImpl,
    });
    expect(res.url).toBe('https://checkout.stripe.com/pay/cs_test_abc123def456');
    const body = stub.calls[1].body!;
    expect(stub.calls[1].method).toBe('POST');
    expect(body.get('mode')).toBe('subscription');
    expect(body.get('line_items[0][price]')).toBe('price_photo');
    expect(body.get('line_items[0][quantity]')).toBe('1');
    expect(body.get('client_reference_id')).toBe('u1');
    expect(body.get('customer_email')).toBe('owner@example.com');
    expect(body.get('customer')).toBeNull();
    expect(body.get('subscription_data[metadata][user_id]')).toBe('u1');
    // an outside return path lands on the dashboard, never on another site
    expect(body.get('success_url')).toBe('https://item.place/dashboard?plan=success&session_id={CHECKOUT_SESSION_ID}');
    expect(body.get('cancel_url')).toBe('https://item.place/dashboard?plan=cancel');
    close();
  });

  it('never starts when the Price is wrong, and reuses a returning customer', async () => {
    const { env, close } = await fresh();
    vi.resetModules();
    const stripe = await import('../src/stripe');
    const wrong = stripeStub({ '/prices/price_photo': { ...PRICE, recurring: { interval: 'year' } }, '/checkout/sessions': {} });
    await expect(stripe.createPlanCheckout(env, 'https://item.place', { user: { id: 'u1' }, fetchImpl: wrong.fetchImpl })).rejects.toThrow(/billed every month/);
    expect(wrong.calls.map((c) => c.path)).toEqual(['/prices/price_photo']); // no checkout was attempted

    // the Price is read again after a failure, so a fix takes effect at once
    const returning = stripeStub({
      '/prices/price_photo': PRICE,
      '/checkout/sessions': { id: 'cs_test_abc123def456', url: 'https://checkout.stripe.com/pay/cs_test_abc123def456' },
    });
    await stripe.createPlanCheckout(env, 'https://item.place', {
      user: { id: 'u1', email: 'owner@example.com', stripe_customer_id: 'cus_1' }, fetchImpl: returning.fetchImpl,
    });
    expect(returning.calls.map((c) => c.path)).toEqual(['/prices/price_photo', '/checkout/sessions']);
    expect(returning.calls[1].body!.get('customer')).toBe('cus_1');
    expect(returning.calls[1].body!.get('customer_email')).toBeNull();
    close();
  });
});

describe('the Photo plan — confirm, cancel, resume', () => {
  const session = { id: 'cs_test_abc123def456', mode: 'subscription', payment_status: 'paid', customer: 'cus_1', subscription: 'sub_test_xyz789abc01', metadata: { user_id: 'u1' } };
  const subscription = { id: 'sub_test_xyz789abc01', status: 'active', current_period_end: T0 + MONTH, cancel_at: null };
  const routes = { '/checkout/sessions/cs_test_abc123def456': session, '/subscriptions/sub_test_xyz789abc01': subscription };

  it('confirm turns the plan on: 10 GB of storage, paid through the period', async () => {
    const { env, close, user } = await fresh();
    const before = await user();
    expect(before.photo_bytes_quota).toBe(FREE_PHOTO_BYTES);
    const stub = stripeStub(routes);
    const plan = await confirmPlanCheckout(env, 'u1', 'cs_test_abc123def456', stub.fetchImpl);
    const after = await user();
    expect(plan).toMatchObject({ active: true, gb: PHOTO_PLAN.gb, price_cents: 200 });
    expect(after.photo_plan_active).toBe(1);
    expect(after.photo_bytes_quota).toBe(PLAN_PHOTO_BYTES);
    expect(after.photo_bytes_used).toBe(0); // the plan adds room; it does not use any
    expect(after.stripe_customer_id).toBe('cus_1');
    expect(after.stripe_subscription_id).toBe('sub_test_xyz789abc01');
    expect(after.photo_plan_renews_at).toBe(new Date((T0 + MONTH) * 1000).toISOString());
    // calling it again (a refreshed return page) changes nothing
    await confirmPlanCheckout(env, 'u1', 'cs_test_abc123def456', stub.fetchImpl);
    expect(await user()).toEqual(after);
    close();
  });

  it("refuses another account's session, and an unpaid one", async () => {
    const { env, close, user } = await fresh();
    const stub = stripeStub(routes);
    await expect(confirmPlanCheckout(env, 'u2', 'cs_test_abc123def456', stub.fetchImpl)).rejects.toThrow(/another account/);
    await expect(confirmPlanCheckout(env, 'u1', 'cs_nope_abc123def45', stub.fetchImpl)).rejects.toThrow();
    const unpaid = stripeStub({ '/checkout/sessions/cs_test_abc123def456': { ...session, payment_status: 'unpaid' } });
    await expect(confirmPlanCheckout(env, 'u1', 'cs_test_abc123def456', unpaid.fetchImpl)).rejects.toThrow(/not completed/);
    expect((await user()).photo_plan_active).toBe(0);
    close();
  });

  it('says of each refusal whether it is the request\'s doing, the account\'s, or the server\'s — so the route can answer by it', async () => {
    const { env, close, user } = await fresh();
    const stub = stripeStub({ '/checkout/sessions/cs_test_abc123def456': session });
    const statusOf = async (call: Promise<unknown>) => {
      const err = await call.then(() => null, (e: unknown) => e as { name: string; status?: number; message: string });
      return err && { name: err.name, status: err.status ?? null, message: err.message };
    };
    expect(await statusOf(confirmPlanCheckout(env, 'u1', 'not a session id', stub.fetchImpl))).toEqual({ name: 'PlanError', status: 400, message: 'Invalid Checkout session id' });
    expect(await statusOf(confirmPlanCheckout(env, 'u2', 'cs_test_abc123def456', stub.fetchImpl))).toEqual({ name: 'PlanError', status: 403, message: 'This checkout belongs to another account' });
    const unpaid = stripeStub({ '/checkout/sessions/cs_test_abc123def456': { ...session, payment_status: 'unpaid' } });
    expect(await statusOf(confirmPlanCheckout(env, 'u1', 'cs_test_abc123def456', unpaid.fetchImpl))).toEqual({ name: 'PlanError', status: 409, message: 'Payment has not completed yet' });
    // an instance with no Stripe key at all (fresh() would put the test's key back)
    const bare = sqliteEnv({ STRIPE_API_BASE: STRIPE.STRIPE_API_BASE });
    expect(await statusOf(confirmPlanCheckout(bare.env, 'u1', 'cs_test_abc123def456', stub.fetchImpl))).toEqual({ name: 'PlanError', status: 503, message: 'Stripe is not configured' });
    // an answer from Stripe that makes no sense is not a refusal of anyone here: a plain error, for the log
    const odd = stripeStub({ '/checkout/sessions/cs_test_abc123def456': { ...session, subscription: '' } });
    expect(await statusOf(confirmPlanCheckout(env, 'u1', 'cs_test_abc123def456', odd.fetchImpl))).toEqual({ name: 'Error', status: null, message: 'Stripe returned no subscription' });
    expect(await statusOf(setPlanCancellation(env, { ...(await user('u1')), stripe_subscription_id: null } as unknown as UserRow, true, stub.fetchImpl))).toEqual({
      name: 'PlanError', status: 409, message: 'This account has no subscription to change',
    });
    bare.close();
    close();
  });

  it('cancel runs to the date paid for and can be taken back', async () => {
    const { env, close, user } = await fresh();
    await confirmPlanCheckout(env, 'u1', 'cs_test_abc123def456', stripeStub(routes).fetchImpl);
    const stub = stripeStub({ '/subscriptions/sub_test_xyz789abc01': { ...subscription, cancel_at: T0 + MONTH } });
    const cancelled = await setPlanCancellation(env, (await user()) as never, true, stub.fetchImpl);
    expect(stub.calls[0].method).toBe('POST');
    expect(stub.calls[0].body!.get('cancel_at_period_end')).toBe('true');
    expect(cancelled).toMatchObject({ active: true, cancel_at: new Date((T0 + MONTH) * 1000).toISOString() });
    const resumed = await setPlanCancellation(env, (await user()) as never, false, stripeStub({ '/subscriptions/sub_test_xyz789abc01': subscription }).fetchImpl);
    expect(resumed).toMatchObject({ active: true, cancel_at: '' });
    // still on the plan either way
    expect((await user()).photo_bytes_quota).toBe(PLAN_PHOTO_BYTES);
    close();
  });
});

describe('the Photo plan — the billing portal', () => {
  const PORTAL = { id: 'bps_test_abc123def456', url: 'https://billing.stripe.com/p/session/ptest_abc123def456', customer: 'cus_1' };
  /** Stripe answering a refusal, as `stripeStub` never does. */
  const refusing = (status: number, message: string) =>
    (async () => new Response(JSON.stringify({ error: { message } }), { status })) as unknown as typeof fetch;

  it('is one call, for the account’s Stripe customer, coming back to where they were', async () => {
    const { env, close } = sqliteEnv(STRIPE);
    const stub = stripeStub({ '/billing_portal/sessions': PORTAL });
    const res = await createPortalSession(env, 'https://item.place', {
      user: { id: 'u1', stripe_customer_id: 'cus_1' }, returnPath: '//evil.example', fetchImpl: stub.fetchImpl,
    });
    expect(res).toEqual({ url: PORTAL.url });
    // nothing is sold, so there is no Price to check first
    expect(stub.calls.map((c) => c.path)).toEqual(['/billing_portal/sessions']);
    expect(stub.calls[0].method).toBe('POST');
    expect(stub.calls[0].body!.get('customer')).toBe('cus_1');
    // an outside return path lands on the dashboard, as Checkout's does
    expect(stub.calls[0].body!.get('return_url')).toBe('https://item.place/dashboard');
    close();
  });

  it('refuses an account with no billing history before it calls Stripe', async () => {
    const { env, close } = sqliteEnv(STRIPE);
    const stub = stripeStub({ '/billing_portal/sessions': PORTAL });
    await expect(
      createPortalSession(env, 'https://item.place', { user: { id: 'u1' }, fetchImpl: stub.fetchImpl }),
    ).rejects.toThrow(/no billing history/);
    expect(stub.calls).toEqual([]);
    close();
  });

  it("surfaces Stripe's own refusal, and will not hand the browser an empty link", async () => {
    const { env, close } = sqliteEnv(STRIPE);
    const subscriber = { id: 'u1', stripe_customer_id: 'cus_1' };
    await expect(
      createPortalSession(env, 'https://item.place', {
        user: subscriber, fetchImpl: refusing(400, 'You must configure the customer portal in your Stripe Dashboard before using this API.'),
      }),
    ).rejects.toThrow(/configure the customer portal/);
    const empty = stripeStub({ '/billing_portal/sessions': { id: 'bps_test_abc123def456' } });
    await expect(createPortalSession(env, 'https://item.place', { user: subscriber, fetchImpl: empty.fetchImpl })).rejects.toThrow(/no portal URL/);
    // the browser is sent to the link as it is: anything but Stripe's https pages is refused
    const script = stripeStub({ '/billing_portal/sessions': { url: 'javascript:alert(1)' } });
    await expect(createPortalSession(env, 'https://item.place', { user: subscriber, fetchImpl: script.fetchImpl })).rejects.toThrow(/no portal URL/);
    close();
  });
});

describe('the Photo plan — the portal route', () => {
  /** POST /api/auth/plan/portal on the auth router alone, with the account and
   *  the bindings a test hands it. */
  function planApp(user: Record<string, unknown> | null, vars: Record<string, string> = STRIPE) {
    const app = new Hono<AppEnv>();
    app.use('*', async (c, next) => {
      c.set('config', makeConfig(c.env, 'https://item.place'));
      c.set('user', user as UserRow | null);
      await next();
    });
    app.route('/api/auth', authRoutes);
    return (body: Record<string, unknown> = {}) =>
      app.request(
        'https://item.place/api/auth/plan/portal',
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
        vars as unknown as Env,
        {} as ExecutionContext,
      );
  }
  const subscriber = { id: 'u1', email: 'owner@example.com', stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_test_xyz789abc01' };

  afterEach(() => vi.unstubAllGlobals());

  it('answers 400 where billing is off, and 409 for an account with no billing history — Stripe is not asked', async () => {
    const asked = vi.fn();
    vi.stubGlobal('fetch', asked);
    const off = await planApp(subscriber, {})();
    expect(off.status).toBe(400);
    expect(((await off.json()) as { error: string }).error).toBe('The Photo plan is not for sale on this instance');
    const never = await planApp({ id: 'u2', email: 'other@example.com' })();
    expect(never.status).toBe(409);
    expect(((await never.json()) as { error: string }).error).toBe('This account has no billing history');
    expect(asked).not.toHaveBeenCalled();
  });

  it('hands the browser the portal link, built on this instance’s own address', async () => {
    vi.stubGlobal(
      'fetch',
      (async () => new Response(JSON.stringify({ url: 'https://billing.stripe.com/p/session/ptest_abc123def456' }), { status: 200 })) as unknown as typeof fetch,
    );
    const res = await planApp(subscriber)({ returnPath: '/dashboard' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: 'https://billing.stripe.com/p/session/ptest_abc123def456' });
  });

  it('when Stripe fails, the person gets one plain sentence and the log says what the operator must do', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      (async () =>
        new Response(
          JSON.stringify({ error: { message: 'You must configure the customer portal in your Stripe Dashboard before using this API.' } }),
          { status: 400 },
        )) as unknown as typeof fetch,
    );
    const res = await planApp(subscriber)();
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('Could not open the payment pages just now. Please try again in a moment.');
    // the person is not shown Stripe's wording; the operator is told where the setting is
    expect(body.error).not.toMatch(/Dashboard/i);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0].join(' '))).toMatch(/customer portal/i);
    expect(String(logged.mock.calls[0].join(' '))).toMatch(/dashboard\.stripe\.com\/settings\/billing\/portal/);

    // an unrelated failure is logged without that hint
    logged.mockClear();
    vi.stubGlobal(
      'fetch',
      (async () => new Response(JSON.stringify({ error: { message: 'Rate limit exceeded' } }), { status: 429 })) as unknown as typeof fetch,
    );
    expect((await planApp(subscriber)()).status).toBe(502);
    expect(String(logged.mock.calls[0].join(' '))).not.toMatch(/settings\/billing\/portal/);
    vi.restoreAllMocks();
  });
});

describe('the Photo plan — the confirm route answers by what went wrong', () => {
  /** POST /api/auth/plan/confirm on the auth router alone, as the browser comes back from Stripe. */
  function confirmApp(vars: Record<string, string> = STRIPE) {
    const app = new Hono<AppEnv>();
    app.use('*', async (c, next) => {
      c.set('config', makeConfig(c.env, 'https://item.place'));
      c.set('user', { id: 'u1', email: 'owner@example.com' } as UserRow);
      await next();
    });
    app.route('/api/auth', authRoutes);
    return (body: Record<string, unknown>) =>
      app.request(
        'https://item.place/api/auth/plan/confirm',
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
        vars as unknown as Env,
        {} as ExecutionContext,
      );
  }
  /** Stripe's API: each path answers from `routes`; a path not there fails, as a call to Stripe can. */
  const stripe = (routes: Record<string, unknown>) =>
    vi.stubGlobal(
      'fetch',
      (async (input: unknown) => {
        const path = new URL(String(input)).pathname.replace('/v1', '');
        return path in routes
          ? new Response(JSON.stringify(routes[path]), { status: 200 })
          : new Response(JSON.stringify({ error: { message: `Stripe is down (${path})` } }), { status: 500 });
      }) as unknown as typeof fetch,
    );
  const SESSION = 'cs_test_abc123def456';
  /** A paid subscription checkout, belonging to the account that asks. */
  const session = (over: Record<string, unknown> = {}) => ({
    id: SESSION, mode: 'subscription', payment_status: 'paid', client_reference_id: 'u1', subscription: 'sub_test_xyz789abc01', ...over,
  });

  afterEach(() => vi.unstubAllGlobals());

  it('where the plan is not for sale, or the session id cannot be one, the request is wrong — Stripe is not asked', async () => {
    const asked = vi.fn();
    vi.stubGlobal('fetch', asked);
    const off = await confirmApp({})({ sessionId: SESSION });
    expect(off.status).toBe(400);
    expect(((await off.json()) as { error: string }).error).toBe('The Photo plan is not for sale on this instance');
    const odd = await confirmApp()({ sessionId: 'not a session' });
    expect(odd.status).toBe(400);
    expect(((await odd.json()) as { error: string }).error).toBe('Invalid Checkout session id');
    expect(asked).not.toHaveBeenCalled();
  });

  it("refuses another account's checkout as not this account's (403), and an unpaid one as not ready yet (409)", async () => {
    stripe({ [`/checkout/sessions/${SESSION}`]: session({ client_reference_id: 'u2' }) });
    const stolen = await confirmApp()({ sessionId: SESSION });
    expect(stolen.status).toBe(403);
    expect(((await stolen.json()) as { error: string }).error).toBe('This checkout belongs to another account');

    stripe({ [`/checkout/sessions/${SESSION}`]: session({ payment_status: 'unpaid' }) });
    const unpaid = await confirmApp()({ sessionId: SESSION });
    expect(unpaid.status).toBe(409);
    expect(((await unpaid.json()) as { error: string }).error).toBe('Payment has not completed yet');
  });

  it('a call that failed is 502 and one plain sentence: Stripe\'s wording goes to the log, not to the person', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    stripe({}); // Stripe answers nothing
    const res = await confirmApp()({ sessionId: SESSION });
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('Could not confirm the subscription just now. Please try again in a moment.');
    expect(body.error).not.toMatch(/Stripe is down/);
    expect(String(logged.mock.calls[0].join(' '))).toMatch(/Stripe is down/);
    vi.restoreAllMocks();
  });
});

describe('the Photo plan — webhooks keep the account in step with Stripe', () => {
  it('invoice.paid starts the plan and moves its end date on every renewal; a replay changes nothing', async () => {
    const { env, close, user } = await fresh();
    const invoice = (periodEnd: number) => ({
      type: 'invoice.paid',
      data: { object: { customer: 'cus_9', subscription: 'sub_9', period_end: periodEnd, parent: { subscription_details: { parent: 'sub_9', metadata: { user_id: 'u1' } } } } },
    });
    expect(await handleStripeWebhookEvent(env, invoice(T0 + MONTH))).toMatchObject({ handled: true, userId: 'u1' });
    const first = await user();
    expect(first).toMatchObject({ photo_plan_active: 1, stripe_customer_id: 'cus_9', stripe_subscription_id: 'sub_9', photo_bytes_quota: PLAN_PHOTO_BYTES });
    expect(first.photo_plan_renews_at).toBe(new Date((T0 + MONTH) * 1000).toISOString());

    await handleStripeWebhookEvent(env, invoice(T0 + 2 * MONTH)); // the renewal
    expect((await user()).photo_plan_renews_at).toBe(new Date((T0 + 2 * MONTH) * 1000).toISOString());
    const renewed = await user();
    await handleStripeWebhookEvent(env, invoice(T0 + MONTH)); // an old event delivered again
    expect(await user()).toEqual(renewed);
    close();
  });

  it('a subscription that ends takes the extra storage back but touches nothing stored', async () => {
    const { env, close, user } = await fresh();
    await handleStripeWebhookEvent(env, {
      type: 'customer.subscription.created',
      data: { object: { id: 'sub_9', customer: 'cus_9', status: 'active', current_period_end: T0 + MONTH, metadata: { user_id: 'u1' } } },
    });
    await env.DB.prepare('UPDATE users SET photo_bytes_used = 500 * 1048576 WHERE id = ?').bind('u1').run();
    // past_due keeps the plan on: Stripe is still retrying the payment
    await handleStripeWebhookEvent(env, {
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_9', customer: 'cus_9', status: 'past_due', current_period_end: T0 + MONTH } },
    });
    expect((await user()).photo_plan_active).toBe(1);

    await handleStripeWebhookEvent(env, { type: 'customer.subscription.deleted', data: { object: { id: 'sub_9', customer: 'cus_9' } } });
    expect(await user()).toMatchObject({ photo_plan_active: 0, photo_bytes_quota: FREE_PHOTO_BYTES, stripe_subscription_id: '', photo_plan_renews_at: '' });
    expect((await user()).photo_bytes_used).toBe(500 * 1048576); // what was uploaded is still there
    expect((await user()).stripe_customer_id).toBe('cus_9'); // kept, so a return reuses it
    close();
  });

  it('ignores what it does not know, and says so for a subscription of nobody', async () => {
    const { env, close } = await fresh();
    expect(await handleStripeWebhookEvent(env, { type: 'charge.succeeded', data: { object: {} } })).toEqual({ handled: false, ignored: 'charge.succeeded' });
    const orphan = await handleStripeWebhookEvent(env, {
      type: 'invoice.paid',
      data: { object: { customer: 'cus_nobody', subscription: 'sub_nobody', period_end: T0 } },
    });
    expect(orphan).toMatchObject({ handled: false, reason: 'unknown_subscription' });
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
