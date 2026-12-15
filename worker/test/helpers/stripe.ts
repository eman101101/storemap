/**
 * Stripe, standing in for itself — enough of its API for the membership:
 * products and their Prices, Checkout Sessions, subscriptions, the billing
 * portal. It behaves as the integration leans on Stripe behaving: a request
 * sent again under an idempotency key is answered with what the first one
 * made; a Checkout Session is open until it is paid for; the subscription it
 * makes carries the terms its checkout asked for.
 *
 * Every call is recorded, with the headers that matter — the API version and
 * the idempotency key it went with. What can go wrong with a call can be
 * made to: `setDown`, `refuseNext`, `loseNextAnswer` (the call happens at
 * Stripe, and its answer never arrives).
 *
 * In process (`fetchImpl`) for the unit tests; on a local port (`listen`)
 * for the real Worker.
 */
import http from 'node:http';

export interface StripeCall {
  path: string;
  method: string;
  body: URLSearchParams;
  /** the idempotency key the call went with ('' when none) */
  idempotencyKey: string;
  apiVersion: string;
  authorization: string;
}

export interface FakePrice {
  id: string;
  object: 'price';
  product: string;
  active: boolean;
  unit_amount: number;
  currency: string;
  recurring: { interval: string };
}

export interface FakeSession {
  id: string;
  object: 'checkout.session';
  mode: string;
  status: 'open' | 'complete' | 'expired';
  payment_status: 'unpaid' | 'paid' | 'no_payment_required';
  customer: string;
  subscription: string | null;
  client_reference_id: string;
  metadata: Record<string, string>;
  success_url: string;
  cancel_url: string;
  /** what the checkout asked of the subscription it would make */
  priceId: string;
  trialDays: number;
  subscriptionMetadata: Record<string, string>;
}

export interface FakeSubscription {
  id: string;
  object: 'subscription';
  customer: string;
  status: string;
  items: { data: { price: FakePrice }[] };
  current_period_end: number;
  trial_end: number | null;
  cancel_at: number | null;
  cancel_at_period_end: boolean;
  metadata: Record<string, string>;
}

const DAY = 86400;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refusal = (status: number, message: string, code = 'resource_missing') => json(status, { error: { message, type: 'invalid_request_error', code } });

export function stripeFake() {
  const calls: StripeCall[] = [];
  const prices = new Map<string, FakePrice>();
  const sessions = new Map<string, FakeSession>();
  const subscriptions = new Map<string, FakeSubscription>();
  const customers = new Map<string, string>(); // email → customer id
  const answers = new Map<string, Response>(); // idempotency key → what the first request was answered
  /** `now`, in Unix seconds, as the subscription's dates are made from it. */
  const clock = { now: () => Math.floor(Date.now() / 1000) };
  /** Where a Checkout Session's link leads. Stripe's page; a test may put its own there. */
  const links = { checkout: (id: string) => `https://checkout.stripe.com/c/pay/${id}`, portal: () => `https://billing.stripe.com/p/session/bps_test_portal` };
  /** Called as each call arrives, before Stripe does anything with it. */
  let onCall: ((call: StripeCall) => Promise<void> | void) | null = null;
  let down = false;
  /** the next call to this path is made at Stripe — and its answer never arrives */
  let loseAnswerTo: string | null = null;
  let listening: http.Server | null = null;
  let refusalWaiting: { status: number; message: string } | null = null;
  let n = 0;
  // ids that are this stand-in's own: two stand-ins are two Stripe accounts, and nothing of one's is remembered as the other's
  const account = Math.random().toString(36).slice(2, 8);
  const next = (prefix: string) => `${prefix}_test_${account}${String(++n).padStart(6, '0')}`;

  const priceOf = (params: URLSearchParams, id: string, product: string): FakePrice => ({
    id, object: 'price', product, active: true,
    unit_amount: Number(params.get('default_price_data[unit_amount]')),
    currency: params.get('default_price_data[currency]') || '',
    recurring: { interval: params.get('default_price_data[recurring][interval]') || '' },
  });

  /** The customer a checkout is for: one named, else the one this email has had. */
  const customerFor = (params: URLSearchParams): string => {
    const named = params.get('customer');
    if (named) return named;
    const email = params.get('customer_email') || '';
    if (!customers.has(email)) customers.set(email, next('cus'));
    return customers.get(email)!;
  };

  /** The subscription a Checkout Session makes when it is paid for, with the terms the checkout asked for. */
  const subscriptionFrom = (session: FakeSession, paid: boolean): FakeSubscription => {
    const price = prices.get(session.priceId)!;
    const now = clock.now();
    const trial = session.trialDays > 0;
    const end = trial ? now + session.trialDays * DAY : now + (price.recurring.interval === 'year' ? 365 * DAY : 30 * DAY);
    const subscription: FakeSubscription = {
      id: next('sub'), object: 'subscription', customer: session.customer,
      status: !paid ? 'incomplete' : trial ? 'trialing' : 'active',
      items: { data: [{ price }] },
      current_period_end: end, trial_end: trial ? end : null, cancel_at: null, cancel_at_period_end: false,
      metadata: { ...session.subscriptionMetadata },
    };
    subscriptions.set(subscription.id, subscription);
    return subscription;
  };

  async function route(call: StripeCall): Promise<Response | null> {
    const { path, method, body } = call;
    if (down) throw new TypeError('Stripe is unreachable');
    if (refusalWaiting) {
      const { status, message } = refusalWaiting;
      refusalWaiting = null;
      return refusal(status, message, 'invalid_request_error');
    }

    // ---- products and Prices ----
    if (path === '/products' && method === 'POST') {
      const product = next('prod');
      const price = priceOf(body, next('price'), product);
      prices.set(price.id, price);
      return json(200, { id: product, object: 'product', name: body.get('name'), description: body.get('description'), tax_code: body.get('tax_code'), default_price: price.id });
    }
    if (path.startsWith('/prices/') && method === 'GET') {
      const price = prices.get(path.slice('/prices/'.length));
      return price ? json(200, price) : refusal(404, `No such price: '${path.slice('/prices/'.length)}'`);
    }

    // ---- Checkout ----
    if (path === '/checkout/sessions' && method === 'POST') {
      const priceId = body.get('line_items[0][price]') || '';
      const price = prices.get(priceId);
      if (!price) return refusal(400, `No such price: '${priceId}'`);
      const id = next('cs');
      const metadata = Object.fromEntries([...body.entries()].filter(([k]) => k.startsWith('metadata[')).map(([k, v]) => [k.slice(9, -1), v]));
      const subscriptionMetadata = Object.fromEntries([...body.entries()].filter(([k]) => k.startsWith('subscription_data[metadata][')).map(([k, v]) => [k.slice(28, -1), v]));
      const session: FakeSession = {
        id, object: 'checkout.session', mode: body.get('mode') || '', status: 'open', payment_status: 'unpaid',
        customer: customerFor(body), subscription: null, client_reference_id: body.get('client_reference_id') || '', metadata,
        // Stripe fills the session's id into its success page's address
        success_url: (body.get('success_url') || '').replace('{CHECKOUT_SESSION_ID}', id), cancel_url: body.get('cancel_url') || '',
        priceId, trialDays: Number(body.get('subscription_data[trial_period_days]') || 0), subscriptionMetadata,
      };
      sessions.set(id, session);
      return json(200, { ...session, url: links.checkout(id) });
    }
    const sessionMatch = /^\/checkout\/sessions\/([^/]+)(\/expire)?$/.exec(path);
    if (sessionMatch) {
      const session = sessions.get(sessionMatch[1]);
      if (!session) return refusal(404, `No such checkout session: '${sessionMatch[1]}'`);
      if (sessionMatch[2] && method === 'POST') {
        if (session.status === 'complete') return refusal(400, 'The Checkout Session cannot be expired because it is already in the complete state');
        session.status = 'expired';
      }
      return json(200, session);
    }

    // ---- subscriptions ----
    const subscriptionMatch = /^\/subscriptions\/([^/]+)$/.exec(path);
    if (subscriptionMatch) {
      const subscription = subscriptions.get(subscriptionMatch[1]);
      if (!subscription) return refusal(404, `No such subscription: '${subscriptionMatch[1]}'`);
      if (method === 'POST' || method === 'DELETE') {
        if (body.get('status') === 'canceled' || method === 'DELETE') {
          subscription.status = 'canceled';
          subscription.cancel_at = clock.now();
        }
        if (body.has('cancel_at_period_end')) subscription.cancel_at_period_end = body.get('cancel_at_period_end') === 'true';
        subscription.cancel_at = subscription.cancel_at_period_end ? subscription.current_period_end : null;
      }
      return json(200, subscription);
    }

    // ---- the billing portal ----
    if (path === '/billing_portal/sessions' && method === 'POST') {
      return json(200, { id: next('bps'), object: 'billing.portal.session', customer: body.get('customer'), return_url: body.get('return_url'), url: links.portal() });
    }
    return null;
  }

  /** One call, as the Worker makes it. */
  async function handle(url: URL, init: { method: string; headers: Record<string, string | string[] | undefined>; body?: string }): Promise<Response> {
    // as a server sees them: in lower case, whoever wrote them
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(init.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v[0] : String(v ?? '');
    const call: StripeCall = {
      path: url.pathname.replace(/^\/v1/, ''),
      method: init.method,
      body: new URLSearchParams(init.body ?? ''),
      idempotencyKey: headers['idempotency-key'] || '',
      apiVersion: headers['stripe-version'] || '',
      authorization: headers.authorization || '',
    };
    calls.push(call);
    if (onCall) await onCall(call);
    // Stripe's idempotency: a key is answered with what the first request under it was answered
    const keyed = call.method !== 'GET' && call.idempotencyKey;
    if (keyed && answers.has(call.idempotencyKey)) return answers.get(call.idempotencyKey)!.clone();
    const answer = (await route(call)) ?? json(500, { error: { message: `no stand-in for ${call.method} ${call.path}` } });
    if (keyed && answer.status < 500) answers.set(call.idempotencyKey, answer.clone());
    if (loseAnswerTo === call.path) {
      loseAnswerTo = null;
      throw new TypeError('The answer from Stripe was lost on the way');
    }
    return answer;
  }

  const fetchImpl = (async (input: unknown, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as { url: string }).url;
    return handle(new URL(href), { method: init?.method || 'GET', headers: init?.headers || {}, body: init?.body });
  }) as unknown as typeof fetch;

  /** The stand-in behind Node's http, for a Worker that talks to a port. Answers false for a path that is not Stripe's. */
  async function serve(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
    const url = new URL(req.url || '/', 'http://stripe.test');
    if (!url.pathname.startsWith('/v1/')) return false;
    let body = '';
    for await (const chunk of req) body += chunk;
    const answer = await handle(url, { method: req.method || 'GET', headers: req.headers, body });
    res.writeHead(answer.status, { 'content-type': 'application/json' });
    res.end(await answer.text());
    return true;
  }

  return {
    calls, prices, sessions, subscriptions, clock, links,
    set onCall(hook: ((call: StripeCall) => Promise<void> | void) | null) { onCall = hook; },
    /** Nothing reaches Stripe. */
    setDown: (value: boolean) => { down = value; },
    /** The next call is answered with this refusal. */
    refuseNext: (status: number, message: string) => { refusalWaiting = { status, message }; },
    /** The next call to this path is made at Stripe — and its answer never arrives. */
    loseNextAnswer: (path: string) => { loseAnswerTo = path; },
    /** The customer pays on Stripe's page: the session completes and its subscription is made. `pending`: paid by a slow method, not cleared yet. */
    pay: (sessionId: string, { pending = false } = {}) => {
      const session = sessions.get(sessionId);
      if (!session) throw new Error(`no such session: ${sessionId}`);
      session.status = 'complete';
      session.payment_status = pending ? 'unpaid' : session.trialDays > 0 ? 'no_payment_required' : 'paid';
      session.subscription = subscriptionFrom(session, !pending).id;
    },
    /** The slow payment cleared — or failed for good. */
    settle: (sessionId: string, outcome: 'succeeded' | 'failed') => {
      const session = sessions.get(sessionId)!;
      const subscription = subscriptions.get(session.subscription!)!;
      session.payment_status = outcome === 'succeeded' ? 'paid' : 'unpaid';
      subscription.status = outcome === 'succeeded' ? 'active' : 'incomplete_expired';
    },
    /** The calls made on a path. */
    on: (path: string, method = 'POST') => calls.filter((c) => c.path === path && c.method === method),
    fetchImpl,
    serve,
    /** On a local port, for a Worker that talks to one. Close it with `close`. */
    listen: () => {
      const server = http.createServer((req, res) => { void serve(req, res).then((answered) => { if (!answered) { res.writeHead(500); res.end(); } }); });
      return new Promise<{ origin: string; port: number }>((resolve) => server.listen(0, '127.0.0.1', () => {
        const { port } = server.address() as { port: number };
        listening = server;
        resolve({ origin: `http://127.0.0.1:${port}`, port });
      }));
    },
    close: () => new Promise<void>((done) => { if (listening) listening.close(() => done()); else done(); }),
  };
}

export type StripeFake = ReturnType<typeof stripeFake>;
