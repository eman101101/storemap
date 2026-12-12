/**
 * Error reporting from the browser, in the Sentry event format — Sentry itself
 * or a self-hosted GlitchTip, whichever the DSN names. Written by hand (this
 * codebase has no SDKs) and opt-in: with no VITE_SENTRY_DSN nothing is sent.
 * What may be sent, how much of it, and the envelope it travels in are shared
 * with the Worker (shared/report.ts, which the Worker's errors.ts compiles
 * too); where in the page an error happened is told here.
 */
import {
  MAX_MESSAGE, clipMessage, envelope, framesOf, parseDsn, redacted, resetReportBudget, withinReportBudget,
  type Dsn, type Frame,
} from '../../../shared/report';

export interface ClientReport {
  /** The React component the error came down from, when an error boundary caught it. */
  component?: string;
  /** React's own account of the tree that was rendering — component names and script locations. */
  componentStack?: string;
  /** Short labels to filter by. */
  tags?: Record<string, string | undefined>;
}

/** The commit this build came from, set by vite.config.ts (`define`) from VITE_RELEASE — see build.d.ts. */
declare const __RELEASE__: string | undefined;

// A test run never defines it (only a build does), and a name that does not
// exist would throw right here, inside the error reporter.
const RELEASE: string = typeof __RELEASE__ === 'undefined' ? 'dev' : __RELEASE__;

/** Tests only: a fresh budget, as a newly loaded page would have. */
export const __resetReportBudgetForTests = resetReportBudget;

// the one page whose address is a secret: whoever holds an invitation's token can accept it (Team.tsx)
const INVITE_TOKEN = /^(\/invite\/)[^/]+/;

/** The page, by its path alone: the query and the fragment can carry a sign-in's return address or token. */
function pagePath(): string {
  return location.pathname.replace(INVITE_TOKEN, '$1[token]');
}

/** An Error is taken as it is; anything else is described — a promise can reject with anything. */
function asError(err: unknown): { name: string; message: string; stack?: string; frames: Frame[] } {
  if (err instanceof Error) return { name: err.name, message: err.message, frames: framesOf(err.stack) };
  let message: string;
  if (typeof err === 'string') message = err;
  else if (typeof (err as { message?: unknown } | null)?.message === 'string') message = (err as { message: string }).message;
  else {
    try {
      message = JSON.stringify(err) ?? String(err);
    } catch {
      message = String(err);
    }
  }
  // there is no stack to show for it, and none is invented
  return { name: 'Error', message, frames: [] };
}

function eventOf(err: unknown, info: ClientReport): Record<string, unknown> {
  const error = asError(err);
  const tags = Object.fromEntries(
    Object.entries({ ...info.tags, ...(info.component ? { component: info.component } : {}) }).flatMap(([key, value]) =>
      typeof value === 'string' ? [[key, value.slice(0, 200)]] : []
    )
  );
  const event: Record<string, unknown> = redacted({
    timestamp: Date.now() / 1000,
    platform: 'javascript',
    level: 'error',
    logger: 'storemap.spa',
    release: RELEASE,
    environment: import.meta.env.PROD ? 'production' : 'development',
    transaction: pagePath(),
    exception: { values: [{ type: error.name || 'Error', value: clipMessage(error.message), stacktrace: { frames: error.frames } }] },
    ...(Object.keys(tags).length ? { tags } : {}),
    ...(info.componentStack ? { contexts: { react: { component_stack: info.componentStack.slice(0, MAX_MESSAGE) } } } : {}),
  });
  // where in the site, and in which browser — the tracker reads the browser off this header
  event.request = { url: pagePath(), method: 'GET', headers: { 'User-Agent': navigator.userAgent.slice(0, 500) } };
  return event;
}

async function send(dsn: Dsn, event: Record<string, unknown>): Promise<void> {
  const { url, headers, body } = envelope(dsn, event, 'storemap-spa/1.0');
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body,
    // the page may close any moment (the error may be why): an ordinary fetch would be dropped
    keepalive: true,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

/**
 * Report an error to the tracker the DSN names. Never throws: a failure to
 * report is one line in the console, and nothing more goes wrong. Without a
 * DSN, or past the flood limit, nothing is sent.
 */
export function reportClientError(err: unknown, info: ClientReport = {}): Promise<void> {
  return (async () => {
    try {
      const dsn = parseDsn(import.meta.env.VITE_SENTRY_DSN);
      if (!dsn || !withinReportBudget(Date.now(), 'reportClientError', 'this page')) return;
      await send(dsn, eventOf(err, info));
    } catch (failure) {
      // the reporter must never be the second thing that goes wrong
      console.error('reportClientError: the report was not sent —', failure instanceof Error ? failure.message : String(failure));
    }
  })();
}

/**
 * Report what nobody caught: an error that reaches the window, and a promise
 * that rejects with nobody awaiting it. An error an ErrorBoundary catches is
 * reported there instead, so nothing is reported twice. Returns what removes
 * the listeners.
 */
export function installGlobalReporter(): () => void {
  const onError = (event: ErrorEvent) => {
    // a script from another origin arrives as a message and no error object
    const err: unknown = event.error ?? (event.message ? Object.assign(new Error(event.message), { stack: '' }) : null);
    // a failed image or stylesheet is an error event with nothing in it to report
    if (err) void reportClientError(err, { tags: { source: 'window.error' } });
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    void reportClientError(event.reason, { tags: { source: 'unhandledrejection' } });
  };
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  };
}
