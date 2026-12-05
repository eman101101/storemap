/** HTTP helpers (Hono-flavoured). */
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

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
  return json(c, 400, { error: message });
}

export function notFound(c: Context, message = 'Not found'): Response {
  return json(c, 404, { error: message });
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
 * caller must not be shown what broke.
 */
export function handleError(err: Error, c: Context): Response {
  if (err instanceof HTTPException) return json(c, err.status, { error: err.message || REASON[err.status] || `HTTP ${err.status}` });
  console.error(`Unhandled error (${c.req.method} ${c.req.path}):`, err);
  return json(c, 500, { error: 'Internal Server Error' });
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

/**
 * Best-effort fixed-window rate limiter, per isolate (Workers keep one isolate
 * warm per POP, so this throttles bursts; it is not a global quota).
 */
export function rateLimit({ windowMs = 60_000, max = 100 }: { windowMs?: number; max?: number } = {}) {
  const hits = new Map<string, { count: number; reset: number }>();
  return async (c: Context, next: () => Promise<void>) => {
    const ip =
      c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
    const now = Date.now();
    let win = hits.get(ip);
    if (!win || win.reset < now) {
      win = { count: 0, reset: now + windowMs };
      hits.set(ip, win);
    }
    win.count += 1;
    if (win.count > max) {
      c.header('Retry-After', String(Math.ceil((win.reset - now) / 1000)));
      return json(c, 429, { error: 'Too many requests' });
    }
    await next();
  };
}
