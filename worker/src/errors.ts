/**
 * Error reporting in the Sentry event format — Sentry itself or a
 * self-hosted GlitchTip, whichever the DSN points at. Written by hand (this
 * codebase has no SDKs) and opt-in: with no SENTRY_DSN nothing is sent.
 */
import type { Context } from 'hono';
import { makeConfig, type Env } from './config';
import { toHex, utf8 } from './util';

/** The commit this build came from, baked in by scripts/deploy.mjs (`wrangler deploy --define`). */
declare const __RELEASE__: string | undefined;

// Not every run has one — `wrangler dev`, the tests — and a name that does not
// exist would throw right here, inside the error reporter.
const RELEASE: string = typeof __RELEASE__ === 'undefined' ? 'dev' : __RELEASE__;

export interface ReportContext {
  /** The request the error is about. Its path, method, content type and route are all that is read. */
  request?: Context;
  /** Short labels to filter by. */
  tags?: Record<string, string | undefined>;
  /** What was running when it broke, where there is no request (the hourly cron). */
  transaction?: string;
}

/* ---- flood control: a bug in a hot path must not turn into a bill ---- */

const LIMIT = 20;
const MINUTE = 60_000;
const MAX_MESSAGE = 8192;
const MAX_FRAMES = 100;
// when the last reports were sent — per isolate, as a Worker instance lives and dies
let sent: number[] = [];
let noticedAt = Number.NEGATIVE_INFINITY;

/** Tests only: a fresh budget, as a new isolate would have. */
export function __resetReportBudgetForTests(): void {
  sent = [];
  noticedAt = Number.NEGATIVE_INFINITY;
}

function withinBudget(now: number): boolean {
  sent = sent.filter((at) => now - at < MINUTE);
  if (sent.length < LIMIT) {
    sent.push(now);
    return true;
  }
  // one line a minute about it, not one per dropped report
  if (now - noticedAt >= MINUTE) {
    noticedAt = now;
    console.error(`reportError: dropping this report — more than ${LIMIT} errors a minute from this Worker`);
  }
  return false;
}

/* ---- privacy: what must never reach the tracker, wherever it hides in a string ---- */

// The local part is capped at 64 characters and the domain at 253 (their real
// limits) so that a long message cannot make this search quadratic.
const EMAIL = /[^\s<>@,;:"'()[\]{}\\/]{1,64}@[^\s<>@,;:"'()[\]{}\\/]{1,253}\.[^\s<>@,;:"'()[\]{}\\/]+/g;
const IPV4 = /(^|[^\w.])((?:\d{1,3}\.){3}\d{1,3})(?![\w.])/g;
// hex groups and colons, optionally ending in an embedded IPv4 address
const IPV6_CANDIDATE = /(^|[^\w:])([0-9a-f]{0,4}(?::[0-9a-f]{0,4}){1,7}(?:(?:\.\d{1,3}){3})?)(?![\w:])/gi;
// "?key=value" up to the next space, quote or fragment
const QUERY = /\?[^\s"'<>#/?=]+=[^\s"'<>#]*/g;
// The one secret that travels in a path rather than a query string: an
// invitation is looked up, and accepted, by its token (members.ts).
const INVITATION_TOKEN = /^(\/api\/invitations\/)[^/]+/;

/** Whether a run of hex groups and colons is an address rather than a time of day ("12:30:45"). */
function isIpv6(candidate: string): boolean {
  return /[a-f]/i.test(candidate) || candidate.includes('::') || candidate.split(':').filter(Boolean).length >= 6;
}

function strip(value: string): string {
  return value
    .replace(EMAIL, '[email]')
    .replace(IPV6_CANDIDATE, (_match, before: string, candidate: string) => (isIpv6(candidate) ? `${before}[ip]` : `${before}${candidate}`))
    .replace(IPV4, '$1[ip]')
    .replace(QUERY, '');
}

/** The same value with every string in it stripped: the rules hold for a tag or a frame as much as for the message. */
function redacted<T>(value: T): T {
  if (typeof value === 'string') return strip(value) as T;
  if (Array.isArray(value)) return value.map((item) => redacted(item)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redacted(item)])) as T;
  }
  return value;
}

/* ---- the event ---- */

interface Frame {
  filename: string;
  lineno: number;
  colno: number;
  function?: string;
}

// "at fn (file:10:5)", "at async fn [as alias] (file:10:5)", "at file:10:5" — V8: Workers, Node, Chrome
const V8 = /^\s*at\s+(?:(?:async\s+)?(?:new\s+)?(.+?)\s*\()?(.+?):(\d+):(\d+)\)?\s*$/;
// "fn@file:10:5" — Firefox and Safari
const GECKO = /^(.*?)@(.+?):(\d+):(\d+)$/;

function parseFrame(line: string): Frame | null {
  const match = V8.exec(line) || GECKO.exec(line);
  if (!match) return null; // a line that names no location: dropped, not guessed at
  const fn = match[1]?.replace(/\s+\[as .*\]$/, '').trim();
  // the path as the runtime printed it — a bare name (a bundled Worker) stays bare
  const filename = match[2].replace(/[?#].*$/, '');
  if (!filename || /\s/.test(filename)) return null;
  return { filename, lineno: Number(match[3]), colno: Number(match[4]), ...(fn ? { function: fn } : {}) };
}

/** The stack's frames, oldest first — stacks are printed newest first, Sentry wants the other way round. */
function framesOf(stack: unknown): Frame[] {
  if (typeof stack !== 'string') return [];
  return stack
    .split('\n')
    .map(parseFrame)
    .filter((frame): frame is Frame => frame !== null)
    // the frames nearest the error are the ones worth keeping
    .slice(0, MAX_FRAMES)
    .reverse();
}

/** A read that must not take the report down with it. */
function read<T>(get: () => T): T | undefined {
  try {
    return get();
  } catch {
    return undefined;
  }
}

/** What keeps a report alive past its response (waitUntil) — undefined where there is none: Hono's getter throws, as the unit tests have no context. */
export function executionCtxOf(c: Context): { waitUntil(promise: Promise<unknown>): void } | undefined {
  return read(() => c.executionCtx);
}

interface Dsn {
  origin: string;
  projectId: string;
  publicKey: string;
  /** As the envelope header repeats it: a secret half (an old-style DSN) is left out. */
  url: string;
}

/** A DSN — `<scheme>://<public key>@<host>/<project id>` — or null when it is not one. */
function parseDsn(raw: string | undefined): Dsn | null {
  try {
    const url = new URL(String(raw ?? '').trim());
    const projectId = url.pathname.replace(/^\/|\/$/g, '');
    if (!/^https?:$/.test(url.protocol) || !url.username || !/^[\w-]+$/.test(projectId)) return null;
    const publicKey = decodeURIComponent(url.username);
    return { origin: url.origin, projectId, publicKey, url: `${url.protocol}//${url.username}@${url.host}/${projectId}` };
  } catch {
    return null; // unset, or not a DSN
  }
}

function eventOf(err: unknown, context: ReportContext, env: Env): Record<string, unknown> {
  const error = err instanceof Error ? err : new Error(String(err));
  const c = context.request;
  const contentType = c ? read(() => c.req.header('content-type')) : undefined;
  const userId = c ? read(() => c.get('user')?.id) : undefined;
  const tags = Object.fromEntries(
    Object.entries(context.tags ?? {}).flatMap(([key, value]) => (typeof value === 'string' ? [[key, value.slice(0, 200)]] : []))
  );
  const raw = String(error.message);
  // a message too long to send whole is cut at a word boundary: half an email address would not be recognised as one
  const message = raw.length > MAX_MESSAGE ? raw.slice(0, MAX_MESSAGE).replace(/\S+$/, '') : raw;
  return redacted({
    timestamp: Date.now() / 1000,
    platform: 'javascript',
    level: 'error',
    logger: 'storemap.worker',
    release: RELEASE,
    environment: makeConfig(env, '').isProd ? 'production' : 'development',
    ...(c
      ? {
          // the path alone — a share link's token travels in the query string,
          // an invitation's in the path
          request: read(() => ({
            url: c.req.path.replace(INVITATION_TOKEN, '$1[token]'),
            method: c.req.method,
            ...(contentType ? { headers: { 'content-type': contentType } } : {}),
          })),
          transaction: read(() => c.req.routePath) ?? read(() => c.req.path),
        }
      : { transaction: context.transaction }),
    exception: {
      values: [{ type: error.name || 'Error', value: message, stacktrace: { frames: err instanceof Error ? framesOf(error.stack) : [] } }],
    },
    ...(Object.keys(tags).length ? { tags } : {}),
    // the opaque account id, and nothing else about the account
    ...(typeof userId === 'string' ? { user: { id: userId } } : {}),
  });
}

async function send(dsn: Dsn, event: Record<string, unknown>): Promise<void> {
  const eventId = toHex(crypto.getRandomValues(new Uint8Array(16)));
  const payload = JSON.stringify({ ...event, event_id: eventId });
  // an envelope: a header line, an item header line, the item — newline-separated
  const header = JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString(), dsn: dsn.url });
  const item = JSON.stringify({ type: 'event', content_type: 'application/json', length: utf8(payload).length });
  const res = await fetch(`${dsn.origin}/api/${dsn.projectId}/envelope/?sentry_key=${encodeURIComponent(dsn.publicKey)}&sentry_version=7`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-sentry-envelope',
      'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=storemap-worker/1.0, sentry_key=${dsn.publicKey}`,
    },
    body: `${header}\n${item}\n${payload}`,
    // a tracker that hangs must not hold the report alive for long
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

/**
 * Report an error to the tracker the DSN names. Never throws, and never holds
 * a request up: the report is handed to `ctx.waitUntil` and forgotten. Without
 * a DSN, or past the flood limit, nothing is sent — logging it is the caller's
 * job, as it always was.
 */
export function reportError(
  err: unknown,
  context: ReportContext,
  env: Env,
  ctx?: { waitUntil(promise: Promise<unknown>): void }
): Promise<void> {
  const pending = (async () => {
    try {
      const dsn = parseDsn(env?.SENTRY_DSN);
      if (!dsn || !withinBudget(Date.now())) return;
      await send(dsn, eventOf(err, context, env));
    } catch (failure) {
      // the reporter must never be the second thing that goes wrong
      console.error('reportError: the report was not sent —', failure instanceof Error ? failure.message : String(failure));
    }
  })();
  try {
    ctx?.waitUntil(pending);
  } catch {
    /* no execution context to keep it alive */
  }
  return pending;
}
