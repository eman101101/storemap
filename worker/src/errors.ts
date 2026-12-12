/**
 * Error reporting in the Sentry event format — Sentry itself or a
 * self-hosted GlitchTip, whichever the DSN points at. Written by hand (this
 * codebase has no SDKs) and opt-in: with no SENTRY_DSN nothing is sent.
 * What may be sent, how much of it, and the envelope it travels in are shared
 * with the page (shared/report.ts, which the page's reporter.ts compiles too);
 * where in the Worker an error happened is told here.
 */
import type { Context } from 'hono';
import { makeConfig, type Env } from './config';
import {
  clipMessage, envelope, framesOf, parseDsn, redacted, resetReportBudget, withinReportBudget,
  type Dsn,
} from '../../shared/report';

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

/** Tests only: a fresh budget, as a new isolate would have. */
export const __resetReportBudgetForTests = resetReportBudget;

// The one secret that travels in a path rather than a query string: an
// invitation is looked up, and accepted, by its token (members.ts).
const INVITATION_TOKEN = /^(\/api\/invitations\/)[^/]+/;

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

function eventOf(err: unknown, context: ReportContext, env: Env): Record<string, unknown> {
  const error = err instanceof Error ? err : new Error(String(err));
  const c = context.request;
  const contentType = c ? read(() => c.req.header('content-type')) : undefined;
  const userId = c ? read(() => c.get('user')?.id) : undefined;
  const tags = Object.fromEntries(
    Object.entries(context.tags ?? {}).flatMap(([key, value]) => (typeof value === 'string' ? [[key, value.slice(0, 200)]] : []))
  );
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
      values: [{ type: error.name || 'Error', value: clipMessage(error.message), stacktrace: { frames: err instanceof Error ? framesOf(error.stack) : [] } }],
    },
    ...(Object.keys(tags).length ? { tags } : {}),
    // the opaque account id, and nothing else about the account
    ...(typeof userId === 'string' ? { user: { id: userId } } : {}),
  });
}

async function send(dsn: Dsn, event: Record<string, unknown>): Promise<void> {
  const { url, headers, body } = envelope(dsn, event, 'storemap-worker/1.0');
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body,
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
      if (!dsn || !withinReportBudget(Date.now(), 'reportError', 'this Worker')) return;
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
