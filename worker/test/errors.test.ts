/**
 * Error reporting (src/errors.ts) against a stand-in for the tracker's ingest
 * endpoint on a local port, which the Worker is pointed at by a DSN: what must
 * arrive there, as a Sentry envelope — and the other half of the contract,
 * what must never be in it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { reportError, __resetReportBudgetForTests } from '../src/errors';
import { handleError } from '../src/http';
import { capture } from './helpers/tracker';
import type { Env } from '../src/config';

const text = new TextDecoder();

/** The Hono context of a request as a handler sees it, after it has been answered. */
async function contextFor(route: string, path: string, init: RequestInit = {}, env: Env = {} as unknown as Env, user: unknown = undefined): Promise<Context> {
  let seen: Context | undefined;
  const app = new Hono<{ Variables: { user: unknown } }>();
  app.all(route, (c) => {
    c.set('user', user);
    seen = c;
    return c.body(null);
  });
  await app.request(path, init, env);
  return seen as Context;
}

/** A stack as V8 prints it — the newest frame first, in the shapes V8, Firefox and Safari use. */
const NEWEST_FIRST = [
  'TypeError: nope',
  '    at newest (/app/dist/routes/stores.js:10:15)',
  '    at Object.middleware [as handler] (/app/dist/http.js:5:9)',
  '    at /app/dist/index.js:1:2',
  '    at async older (/app/dist/db.js:42:7)',
  'firefoxStyle@/app/dist/legacy.js:3:4', // Firefox prints no "at"
  '    at a line that names no location at all',
];
const withStack = (stack: string) => {
  const err = new TypeError('nope');
  err.stack = stack;
  return err;
};

describe('reportError — the envelope that arrives', () => {
  let sink: ReturnType<typeof capture>;
  let dsn: string;
  let env: Env;
  let port: number;

  beforeEach(async () => {
    __resetReportBudgetForTests();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sink = capture();
    port = await sink.listen();
    dsn = `http://public@127.0.0.1:${port}/42`;
    env = { SENTRY_DSN: dsn } as unknown as Env;
  });
  afterEach(async () => {
    await sink.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('is posted to the envelope endpoint of the DSN, with the envelope content type and the Sentry auth header', async () => {
    await reportError(new Error('boom'), {}, env);
    expect(sink.envelopes).toHaveLength(1);
    const got = sink.envelopes[0];
    expect(got.method).toBe('POST');
    expect(got.url).toBe(`/api/42/envelope/?sentry_key=public&sentry_version=7`);
    expect(got.headers['content-type']).toBe('application/x-sentry-envelope');
    expect(got.headers['x-sentry-auth']).toBe('Sentry sentry_version=7, sentry_client=storemap-worker/1.0, sentry_key=public');
  });

  it('has three parts: a header, an item header whose length is the real byte count of the event, and the event', async () => {
    // a message with characters that take more than one byte: a character count would be wrong
    await reportError(new Error('Größe überträgt — 失敗'), {}, env);
    const got = sink.envelopes[0];
    expect(got.lines).toHaveLength(2);
    const header = JSON.parse(got.lines[0]) as { event_id: string; sent_at: string; dsn: string };
    expect(header.event_id).toMatch(/^[0-9a-f]{32}$/);
    expect(Number.isNaN(Date.parse(header.sent_at))).toBe(false);
    expect(header.dsn).toBe(dsn);
    expect(JSON.parse(got.lines[1])).toEqual({ type: 'event', content_type: 'application/json', length: got.payload.length });
    expect(got.payload.length).toBeGreaterThan(text.decode(got.payload).length);
    expect(got.event.event_id).toBe(header.event_id);
  });

  it('says what it is, where it ran and which build it ran on', async () => {
    await reportError(new Error('boom'), {}, env);
    const event = sink.envelopes[0].event;
    expect(event.platform).toBe('javascript');
    expect(event.level).toBe('error');
    expect(event.logger).toBe('storemap.worker');
    expect(event.release).toBe('dev'); // nothing baked the commit in here: wrangler deploy --define does, in production
    expect(event.environment).toBe('production'); // makeConfig's isProd, as the rest of the app decides it
    expect(event.timestamp).toBeLessThan(10_000_000_000); // seconds, not milliseconds
    expect(Math.abs(event.timestamp - Date.now() / 1000)).toBeLessThan(5);
    expect(event.exception.values).toHaveLength(1);
    expect(event.exception.values[0]).toMatchObject({ type: 'Error', value: 'boom' });
  });

  it('describes the request by its path, its method and its content type, and names the route it took', async () => {
    const c = await contextFor('/api/stores/:id', '/api/stores/abc-123', { method: 'PATCH', headers: { 'content-type': 'application/json' } }, env);
    await reportError(new Error('boom'), { request: c }, env);
    const event = sink.envelopes[0].event;
    expect(event.request).toEqual({ url: '/api/stores/abc-123', method: 'PATCH', headers: { 'content-type': 'application/json' } });
    expect(event.transaction).toBe('/api/stores/:id');
    expect(event.user).toBeUndefined();
  });

  it('carries the opaque id of the signed-in account and nothing else about them', async () => {
    const c = await contextFor('*', '/api/stores', {}, env, { id: 'b4f0c2a1-0f7e-4a3b-9d0c-1e2f3a4b5c6d', email: 'person@example.com', name: 'Person', avatar_url: 'https://cdn.example/p.png' });
    await reportError(new Error('boom'), { request: c }, env);
    expect(sink.envelopes[0].event.user).toEqual({ id: 'b4f0c2a1-0f7e-4a3b-9d0c-1e2f3a4b5c6d' });
  });

  it('lists the frames oldest first, each one parsed, and drops the lines that name no location', async () => {
    await reportError(withStack(NEWEST_FIRST.join('\n')), {}, env);
    expect(sink.envelopes[0].event.exception.values[0].stacktrace.frames).toEqual([
      { filename: '/app/dist/legacy.js', lineno: 3, colno: 4, function: 'firefoxStyle' },
      { filename: '/app/dist/db.js', lineno: 42, colno: 7, function: 'older' },
      { filename: '/app/dist/index.js', lineno: 1, colno: 2 },
      { filename: '/app/dist/http.js', lineno: 5, colno: 9, function: 'Object.middleware' },
      { filename: '/app/dist/routes/stores.js', lineno: 10, colno: 15, function: 'newest' },
    ]);
  });

  it('leaves a frame that names a bare script exactly as the runtime printed it, and takes the query off one that is a URL', async () => {
    const stack = [
      'Error: bundled',
      '    at handleWebhook (worker-bundle-7f3a.js:1:24519)',
      '    at fetch (https://item.place/assets/index-9c1d.js?v=3#x:1:8841)',
    ].join('\n');
    await reportError(withStack(stack), {}, env);
    expect(sink.envelopes[0].event.exception.values[0].stacktrace.frames).toEqual([
      { filename: 'https://item.place/assets/index-9c1d.js', lineno: 1, colno: 8841, function: 'fetch' },
      { filename: 'worker-bundle-7f3a.js', lineno: 1, colno: 24519, function: 'handleWebhook' },
    ]);
  });

  it('reports something that was thrown without an Error to carry it, with no frames to invent', async () => {
    await reportError('just a string', { tags: { webhook: 'shopify', topic: 'orders/create' } }, env);
    const event = sink.envelopes[0].event;
    expect(event.exception.values[0]).toEqual({ type: 'Error', value: 'just a string', stacktrace: { frames: [] } });
    expect(event.tags).toEqual({ webhook: 'shopify', topic: 'orders/create' });
    expect(event.request).toBeUndefined();
  });
});

describe('reportError — what must never leave the Worker', () => {
  let sink: ReturnType<typeof capture>;
  let env: Env;
  let dsn: string;
  let raw: ReturnType<typeof capture>['raw'];

  beforeEach(async () => {
    __resetReportBudgetForTests();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sink = capture();
    dsn = `http://public@127.0.0.1:${await sink.listen()}/42`;
    env = { SENTRY_DSN: dsn } as unknown as Env;
    raw = sink.raw;
  });
  afterEach(async () => {
    await sink.close();
    vi.restoreAllMocks();
  });

  it('never sends the query string', async () => {
    const c = await contextFor('*', '/s/grocery-mart?share=TOP-SECRET-TOKEN&email=who@example.com', {}, env);
    await reportError(new Error('boom'), { request: c }, env);
    expect(sink.envelopes[0].event.request?.url).toBe('/s/grocery-mart');
    expect(raw()).not.toContain('TOP-SECRET-TOKEN');
    expect(raw()).not.toContain('?share');
  });

  it('never sends the invitation token the invitations API takes in its path', async () => {
    // the one secret that travels in a path rather than a query string:
    // whoever holds an invitation's token can read it, and accept it
    const c = await contextFor('/api/invitations/:token/accept', '/api/invitations/TOP-INVITE-TOKEN/accept?x=1', { method: 'POST', headers: { 'content-type': 'application/json' } }, env, { id: 'u-1' });
    await reportError(new Error('boom'), { request: c }, env);
    const event = sink.envelopes[0].event;
    expect(event.request?.url).toBe('/api/invitations/[token]/accept');
    expect(event.transaction).toBe('/api/invitations/:token/accept'); // the route, which names no token
    expect(raw()).not.toContain('TOP-INVITE-TOKEN');
  });

  it('never sends the body, the cookie, the session token, or any header but the content type', async () => {
    const c = await contextFor(
      '*',
      '/api/stores',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: 'st_session=TOP-SESSION-TOKEN; other=1',
          authorization: 'Bearer TOP-BEARER',
          'cf-connecting-ip': '203.0.113.7',
          'x-forwarded-for': '203.0.113.7',
          'x-shopify-hmac-sha256': 'TOP-HMAC',
          'user-agent': 'TOP-AGENT',
        },
        body: JSON.stringify({ password: 'TOP-PASSWORD' }),
      },
      env,
      { id: 'u-1', token: 'TOP-USER-TOKEN' },
    );
    await reportError(new Error('boom'), { request: c }, env);
    expect(sink.envelopes[0].event.request?.headers).toEqual({ 'content-type': 'application/json' });
    expect(sink.envelopes[0].event.user).toEqual({ id: 'u-1' });
    for (const secret of ['TOP-PASSWORD', 'st_session', 'TOP-SESSION-TOKEN', 'Bearer', 'TOP-BEARER', '203.0.113.7', 'cf-connecting', 'x-forwarded', 'TOP-HMAC', 'TOP-AGENT', 'TOP-USER-TOKEN']) {
      expect(raw(), secret).not.toContain(secret);
    }
  });

  it('replaces an email address, wherever it is, with [email]', async () => {
    const c = await contextFor('*', '/invite/someone@example.com', {}, env, { id: 'dev:someone@example.com' });
    await reportError(new Error('No account for First.Last+tag@sub.example.co.uk here'), { request: c, tags: { owner: 'ops@example.org', note: 'no address in this one' } }, env);
    const event = sink.envelopes[0].event;
    expect(event.exception.values[0].value).toBe('No account for [email] here');
    expect(event.request?.url).toBe('/invite/[email]');
    expect(event.user).toEqual({ id: 'dev:[email]' });
    expect(event.tags).toEqual({ owner: '[email]', note: 'no address in this one' });
    // no address survives anywhere in the event, stack frames included (a path
    // such as node_modules/@scope/pkg is not one). The DSN line, outside the
    // event, carries the key's @ by design — and only that one.
    expect(text.decode(sink.envelopes[0].payload)).not.toMatch(/[^\s"\\/]+@[\w.-]+\.[a-z]{2,}/i);
    expect(sink.envelopes[0].lines[0]).toContain(`"dsn":"${dsn}"`);
  });

  it('does not send an IP address that ended up in a message, v4 or v6', async () => {
    await reportError(new Error('connect 203.0.113.7 and 2001:db8::1 and ::ffff:192.0.2.128 failed'), {}, env);
    expect(sink.envelopes[0].event.exception.values[0].value).toBe('connect [ip] and [ip] and [ip] failed');
  });

  it('leaves the rest of a message alone', async () => {
    const message = 'D1_ERROR: no such table: users at 12:30 (expected 2, got 3): see https://example.com/docs/errors';
    await reportError(new Error(message), {}, env);
    expect(sink.envelopes[0].event.exception.values[0].value).toBe(message);
  });

  it('takes the query off a URL inside a message', async () => {
    await reportError(new Error('fetch to https://api.example.com/v1/items?key=TOP-KEY&sku=1 failed'), {}, env);
    expect(sink.envelopes[0].event.exception.values[0].value).toBe('fetch to https://api.example.com/v1/items failed');
    expect(raw()).not.toContain('TOP-KEY');
  });

  it('never sends the secret half of an old-style DSN', async () => {
    env = { SENTRY_DSN: dsn.replace('public@', 'public:TOP-SECRET-KEY@') } as unknown as Env;
    await reportError(new Error('boom'), {}, env);
    expect(sink.envelopes).toHaveLength(1);
    expect(raw()).not.toContain('TOP-SECRET-KEY');
    expect(sink.envelopes[0].lines[0]).toContain('"dsn":"http://public@');
  });
});

describe('reportError — nothing configured, nothing sent', () => {
  const fetchStub = vi.fn();

  beforeEach(() => {
    __resetReportBudgetForTests();
    vi.stubGlobal('fetch', fetchStub);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('sends nothing without a DSN, and does not throw', async () => {
    await reportError(new Error('boom'), {}, { SESSION_SECRET: 'x' } as unknown as Env);
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('sends nothing for a DSN that does not parse as one', async () => {
    const broken = ['', '   ', 'not a url', 'https://item.place/42', 'ftp://public@127.0.0.1/42', 'https://public@sentry.io', '/api/42/envelope/'];
    for (const SENTRY_DSN of broken) {      const env = { SENTRY_DSN } as unknown as Env;
      await expect(reportError(new Error('boom'), {}, env)).resolves.toBeUndefined();
    }
    expect(fetchStub).not.toHaveBeenCalled();
  });
});

describe('reportError — it must never be the second thing that goes wrong', () => {
  let sink: ReturnType<typeof capture>;
  let env: Env;

  beforeEach(async () => {
    __resetReportBudgetForTests();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sink = capture();
    env = { SENTRY_DSN: `http://public@127.0.0.1:${await sink.listen()}/42` } as unknown as Env;
  });
  afterEach(async () => {
    await sink.close();
    vi.restoreAllMocks();
  });

  it('resolves, rather than rejecting, when the tracker cannot be reached, and says so once', async () => {
    // a port nothing listens on: the connection is refused
    const dead = { SENTRY_DSN: 'http://public@127.0.0.1:9/42' } as unknown as Env;
    await expect(reportError(new Error('boom'), {}, dead)).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(console.error).mock.calls[0][0])).toMatch(/reportError.*not sent/);
  });

  it('survives a context that cannot be read', async () => {
    const broken = {
      get req(): never { throw new Error('no request here'); },
    } as unknown as Context;
    await expect(reportError(new Error('boom'), { request: broken }, env)).resolves.toBeUndefined();
    expect(sink.envelopes[0].event.exception.values[0].value).toBe('boom');
    expect(sink.envelopes[0].event.request).toBeUndefined();
  });

  it('hands its work to waitUntil, with a promise that cannot reject', async () => {
    const kept: Promise<unknown>[] = [];
    const pending = reportError(new Error('boom'), {}, env, { waitUntil: (p: Promise<unknown>) => { kept.push(p); } });
    expect(kept).toEqual([pending]);
    await expect(pending).resolves.toBeUndefined();
    expect(sink.envelopes).toHaveLength(1);
  });
});

describe('reportError — a bug in a hot path must not turn into a bill', () => {
  let sink: ReturnType<typeof capture>;
  let env: Env;
  let error: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    __resetReportBudgetForTests();
    error = vi.spyOn(console, 'error').mockImplementation(() => {});
    sink = capture();
    env = { SENTRY_DSN: `http://public@127.0.0.1:${await sink.listen()}/42` } as unknown as Env;
  });
  afterEach(async () => {
    await sink.close();
    vi.restoreAllMocks();
  });

  it('sends at most 20 reports a minute: the 21st on are dropped, with one line saying so', async () => {
    for (let i = 0; i < 60; i += 1) await reportError(new Error(`bug ${i}`), {}, env);
    expect(sink.envelopes).toHaveLength(20);
    expect(sink.envelopes[19].event.exception.values[0].value).toBe('bug 19');
    // the errors themselves are still logged by the caller, as before: the reporter adds ONE line
    expect(error.mock.calls).toHaveLength(1);
    expect(String(error.mock.calls[0][0])).toMatch(/dropping.*20 .* a minute/);
  });

  it('has its budget back a minute later', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = new Date('2026-12-05T08:00:00Z').getTime();
    vi.setSystemTime(start);
    for (let i = 0; i < 25; i += 1) await reportError(new Error('bug'), {}, env);
    expect(sink.envelopes).toHaveLength(20);
    // 30 seconds on the first report of the minute is still inside it
    vi.setSystemTime(start + 30_000);
    await reportError(new Error('bug'), {}, env);
    expect(sink.envelopes).toHaveLength(20);
    vi.setSystemTime(start + 61_000);
    await reportError(new Error('bug'), {}, env);
    expect(sink.envelopes).toHaveLength(21);
  });
});

describe('handleError — the app\'s onError', () => {
  let sink: ReturnType<typeof capture>;
  let env: Env;
  /** The fault the test route throws — the same instance, so the log line can be checked against it. */
  const fault = new TypeError("Cannot read properties of undefined (reading 'id')");

  /** An app with a route that faults and a route that refuses, driven as the runtime drives it. */
  function drive(ctx?: { waitUntil(promise: Promise<unknown>): void }) {
    const app = new Hono().onError(handleError);
    app.get('/api/fault', () => { throw fault; });
    app.get('/api/refused', () => { throw new HTTPException(403, { message: 'Not yours' }); });
    return (path: string, init: RequestInit = {}) => app.request(path, init, env, ctx as ExecutionContext);
  }

  beforeEach(async () => {
    __resetReportBudgetForTests();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sink = capture();
    env = { SENTRY_DSN: `http://public@127.0.0.1:${await sink.listen()}/42` } as unknown as Env;
  });
  afterEach(async () => {
    await sink.close();
    vi.restoreAllMocks();
  });

  it('reports a fault — and still answers 500, with the same line in the log as before', async () => {
    const kept: Promise<unknown>[] = [];
    const call = drive({ waitUntil: (p: Promise<unknown>) => { kept.push(p); } });
    const res = await call('/api/fault?share=TOP-SECRET&x=1', { headers: { cookie: 'st_session=TOP-SESSION-TOKEN' } });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Internal Server Error' });
    await Promise.all(kept);
    expect(sink.envelopes).toHaveLength(1);
    expect(sink.envelopes[0].event).toMatchObject({
      transaction: '/api/fault',
      request: { url: '/api/fault', method: 'GET' },
      exception: { values: [{ type: 'TypeError', value: "Cannot read properties of undefined (reading 'id')" }] },
    });
    expect(sink.envelopes[0].event.exception.values[0].stacktrace.frames.length).toBeGreaterThan(0);
    expect(JSON.stringify(sink.envelopes)).not.toContain('TOP-SECRET');
    expect(JSON.stringify(sink.envelopes)).not.toContain('TOP-SESSION-TOKEN');
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith('Unhandled error (GET /api/fault):', fault);
  });

  it('does not report an HTTPException: a refusal is deliberate', async () => {
    const call = drive({ waitUntil: () => {} });
    const res = await call('/api/refused');
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Not yours' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sink.envelopes).toHaveLength(0);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('reports without an execution context, as the unit tests drive the app', async () => {
    const call = drive(); // no ctx at all: c.executionCtx throws
    expect((await call('/api/fault')).status).toBe(500);
    await vi.waitFor(() => expect(sink.envelopes).toHaveLength(1));
    expect(sink.envelopes[0].event.transaction).toBe('/api/fault');
    expect(console.error).toHaveBeenCalledTimes(1);
  });

  it('reports nothing when no DSN is configured — an unconfigured Worker behaves as before', async () => {
    env = {} as Env;
    const call = drive({ waitUntil: () => {} });
    const res = await call('/api/fault');
    expect(res.status).toBe(500);
    expect(await res.text()).toBe(JSON.stringify({ error: 'Internal Server Error' }));
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith('Unhandled error (GET /api/fault):', fault);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sink.envelopes).toHaveLength(0);
  });
});
