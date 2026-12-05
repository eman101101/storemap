/**
 * Error reporting from the browser, in the Sentry event format — Sentry itself
 * or a self-hosted GlitchTip, whichever the DSN names. Written by hand (this
 * codebase has no SDKs) and opt-in: with no VITE_SENTRY_DSN nothing is sent.
 * The Worker sends the same envelope (worker/src/errors.ts); the two packages
 * share no code, so the two stay aligned by hand.
 */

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

/* ---- flood control: a render loop must not turn into a bill ---- */

const LIMIT = 20;
const MINUTE = 60_000;
const MAX_MESSAGE = 8192;
const MAX_FRAMES = 100;
// when the last reports were sent — per page load
let sent: number[] = [];
let noticedAt = Number.NEGATIVE_INFINITY;

/** Tests only: a fresh budget, as a newly loaded page would have. */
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
    console.error(`reportClientError: dropping this report — more than ${LIMIT} errors a minute from this page`);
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
// the one page whose address is a secret: whoever holds an invitation's token can accept it (Team.tsx)
const INVITE_TOKEN = /^(\/invite\/)[^/]+/;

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

/** The page, by its path alone: the query and the fragment can carry a sign-in's return address or token. */
function pagePath(): string {
  return location.pathname.replace(INVITE_TOKEN, '$1[token]');
}

/* ---- the event ---- */

interface Frame {
  filename: string;
  lineno: number;
  colno: number;
  function?: string;
}

// "at fn (https://…/file.js:1:2)", "at async fn [as alias] (…)", "at https://…/file.js:1:2" — V8: Chrome, Edge, Safari 16+
const V8 = /^\s*at\s+(?:(?:async\s+)?(?:new\s+)?(.+?)\s*\()?(.+?):(\d+):(\d+)\)?\s*$/;
// "fn@https://…/file.js:1:2" — Firefox, older Safari
const GECKO = /^(.*?)@(.+?):(\d+):(\d+)$/;

function parseFrame(line: string): Frame | null {
  const match = V8.exec(line) || GECKO.exec(line);
  if (!match) return null; // a line that names no location: dropped, not guessed at
  const fn = match[1]?.replace(/\s+\[as .*\]$/, '').trim();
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

interface Dsn {
  origin: string;
  projectId: string;
  publicKey: string;
  /** As the envelope header repeats it: a secret half (an old-style DSN) is left out. */
  url: string;
}

/** A DSN — `<scheme>://<public key>@<host>/<project id>` — or null when it is not one. */
function parseDsn(raw: string | undefined | null): Dsn | null {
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

function eventOf(err: unknown, info: ClientReport): Record<string, unknown> {
  const error = asError(err);
  const tags = Object.fromEntries(
    Object.entries({ ...info.tags, ...(info.component ? { component: info.component } : {}) }).flatMap(([key, value]) =>
      typeof value === 'string' ? [[key, value.slice(0, 200)]] : []
    )
  );
  // a long message is cut at a word boundary: half an email address would not be recognised as one
  const message = error.message.length > MAX_MESSAGE ? error.message.slice(0, MAX_MESSAGE).replace(/\S+$/, '') : error.message;
  const event: Record<string, unknown> = redacted({
    timestamp: Date.now() / 1000,
    platform: 'javascript',
    level: 'error',
    logger: 'storemap.spa',
    release: RELEASE,
    environment: import.meta.env.PROD ? 'production' : 'development',
    transaction: pagePath(),
    exception: { values: [{ type: error.name || 'Error', value: message, stacktrace: { frames: error.frames } }] },
    ...(Object.keys(tags).length ? { tags } : {}),
    ...(info.componentStack ? { contexts: { react: { component_stack: info.componentStack.slice(0, MAX_MESSAGE) } } } : {}),
  });
  // where in the site, and in which browser — the tracker reads the browser off this header
  event.request = { url: pagePath(), method: 'GET', headers: { 'User-Agent': navigator.userAgent.slice(0, 500) } };
  return event;
}

async function send(dsn: Dsn, event: Record<string, unknown>): Promise<void> {
  const eventId = toHex(crypto.getRandomValues(new Uint8Array(16)));
  const payload = JSON.stringify({ ...event, event_id: eventId });
  // an envelope: a header line, an item header line, the item — newline-separated
  const header = JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString(), dsn: dsn.url });
  const item = JSON.stringify({ type: 'event', content_type: 'application/json', length: new TextEncoder().encode(payload).length });
  const res = await fetch(`${dsn.origin}/api/${dsn.projectId}/envelope/?sentry_key=${encodeURIComponent(dsn.publicKey)}&sentry_version=7`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-sentry-envelope',
      'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=storemap-spa/1.0, sentry_key=${dsn.publicKey}`,
    },
    body: `${header}\n${item}\n${payload}`,
    // the page may close any moment (the error may be why): an ordinary fetch would be dropped
    keepalive: true,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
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
      if (!dsn || !withinBudget(Date.now())) return;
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
