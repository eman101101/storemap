/** HTTP helpers (Hono-flavoured). */
import type { Context, Next } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppEnv } from './config';
import { executionCtxOf, reportError } from './errors';

export function json(c: Context, status: number, body: unknown): Response {
  return c.newResponse(JSON.stringify(body), status as ContentfulStatusCode, { 'Content-Type': 'application/json' });
}

/**
 * The JSON body of a request as a plain object — {} when it sent none, sent
 * something that is not JSON, or sent JSON that is not an object (a number,
 * a string, a list). Reading a field of such a body is simply undefined.
 */
export async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  const body: unknown = await c.req.json().catch(() => null);
  return body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

export function badRequest(c: Context, message: string): Response {
  return fail(c, 400, message);
}

export function notFound(c: Context, message = 'Not found'): Response {
  return fail(c, 404, message);
}

/** The statuses an error answer goes out with. */
export type ErrorStatus =
  400 | 401 | 402 | 403 | 404 | 405 | 409 | 410 | 413 | 415 | 422 | 429 | 500 | 501 | 502 | 503 | 504;

/**
 * An error answer: `{ error: what happened }`, and whatever else the caller is
 * told (`upgrade`, `stale`, `retry`…). Every one is made here — a handler
 * returns badRequest, notFound or this; a guard throws an HTTPException, which
 * handleError renders through the same function.
 *
 * One status to a meaning, so a caller can go on the code and not the words:
 *  - 400  the request itself is wrong — a field missing or malformed;
 *  - 401  not signed in, or no valid key;
 *  - 402  payment needed (the photo storage is full);
 *  - 403  signed in, and not allowed;
 *  - 404  the thing named is not there for this caller — a stranger's is as
 *         good as missing, so its existence is not given away;
 *  - 409  refused by a state it is in (already on the plan; not paid yet);
 *  - 429  too many;
 *  - 5xx  this side, or a service it depends on, failed. The caller is told to
 *         try again, never how it broke: that goes to the log.
 */
export function fail(c: Context, status: ErrorStatus, message: string, extra: Record<string, unknown> = {}): Response {
  return json(c, status, { error: message, ...extra });
}

/** The standard reason phrase, for an HTTPException that carries no message of its own. */
const REASON: Partial<Record<ContentfulStatusCode, string>> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
};

/**
 * The app's onError: an error that escapes a handler answers in JSON, as the
 * deliberate errors do. An HTTPException (the guards throw these) carries its
 * own status; anything else is a fault — 500, and a line in the log, since the
 * caller must not be shown what broke. A fault is reported to the tracker too
 * (errors.ts, when a DSN is configured); a refusal is not news.
 */
export function handleError(err: Error, c: Context): Response {
  if (err instanceof HTTPException) return fail(c, err.status as ErrorStatus, err.message || REASON[err.status] || `HTTP ${err.status}`);
  console.error(`Unhandled error (${c.req.method} ${c.req.path}):`, err);
  void reportError(err, { request: c }, c.env, executionCtxOf(c));
  return fail(c, 500, 'Internal Server Error');
}

export function slugify(text: unknown): string {
  const base = String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'store';
}

/** The origin of a URL — null when it is not one. A browser sends
 *  `Origin: null` when it will not say where a request is from. */
function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * CSRF guard for the mutating /api routes — the ones a session cookie can
 * open. Such a request must prove it comes from the site itself, and the proof
 * is in two headers a browser sets and page script cannot forge:
 * `Sec-Fetch-Site` and `Origin`. Each rule is said where it is applied.
 * /api/webhooks/* is server-to-server, verified by signature, and /api/v1/*
 * opens with an API key, not a cookie: the gate is not for them.
 */
export async function csrfGuard(c: Context<AppEnv>, next: Next): Promise<Response | void> {
  const method = c.req.method;
  if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH' && method !== 'DELETE') return next();
  const path = c.req.path;
  if (path.startsWith('/api/webhooks/') || path.startsWith('/api/v1/')) return next();

  // what the browser says of the request, and where it says the request is
  // from. Carrying neither header is not a browser (curl, a script) and
  // passes: the residual risk, in one sentence — a browser sets `Origin` on
  // every such request and `Sec-Fetch-Site` on every secure one, and the
  // SameSite=Lax cookie is not sent cross-site anyway.
  const fetchSite = c.req.header('sec-fetch-site');
  const origin = c.req.header('origin');
  // said to be cross-site: refused whatever else the request says
  if (fetchSite === 'cross-site') return fail(c, 403, 'Cross-site request refused');
  if (origin !== undefined) {
    // An `Origin` must be the request's own origin or the configured
    // PUBLIC_BASE_URL. This is what stops a sibling subdomain: its page is
    // same-site, so the Lax cookie does go with the request.
    const from = originOf(origin);
    const own = new URL(c.req.url).origin;
    const site = originOf(c.get('config').publicBaseUrl);
    const allowed = from !== null && (from === own || from === site);
    // A mismatching `Origin` still passes when the browser says `same-origin`:
    // a reverse proxy or dev server in front can make the request URL's origin
    // differ from the browser's, and the browser's own assertion is the
    // stronger evidence (Vite's dev proxy forwards it untouched).
    if (!allowed && fetchSite !== 'same-origin') return fail(c, 403, 'Cross-site request refused');
  }
  await next();
}

/**
 * Rate limiter for a route, by the caller's address. With its binding — a
 * Rate Limiting binding of wrangler.jsonc, taken from the env by name — the
 * count is Cloudflare's, kept per location, so the limit holds across the
 * isolates serving that location (and is approximate: each location counts
 * for itself). Without one (the unit tests, an older config) it counts in a
 * fixed window in memory, per isolate: that throttles a burst, and is no
 * global quota.
 * `max` and `windowMs` are what that fallback counts by, so they must be the
 * binding's own limit and period (test/rate-limit.test.ts checks they agree).
 */
export function rateLimit({ binding, max, windowMs = 60_000 }: { binding: string; max: number; windowMs?: number }) {
  const hits = new Map<string, { count: number; reset: number }>();
  const tooMany = (c: Context, retryAfter: number) => {
    c.header('Retry-After', String(retryAfter));
    return fail(c, 429, 'Too many requests');
  };
  return async (c: Context, next: () => Promise<void>) => {
    const key =
      c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
    const limiter = (c.env as Record<string, unknown>)[binding] as RateLimit | undefined;
    if (limiter) {
      const { success } = await limiter.limit({ key });
      // the binding says nothing of when its window ends: ask for the whole of it
      if (!success) return tooMany(c, Math.ceil(windowMs / 1000));
      await next();
      return;
    }
    const now = Date.now();
    let win = hits.get(key);
    if (!win || win.reset < now) {
      win = { count: 0, reset: now + windowMs };
      hits.set(key, win);
    }
    win.count += 1;
    if (win.count > max) return tooMany(c, Math.ceil((win.reset - now) / 1000));
    await next();
  };
}
