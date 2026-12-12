/**
 * The core of error reporting in the Sentry event format — Sentry itself or a
 * self-hosted GlitchTip, whichever the DSN points at. Written by hand (this
 * codebase has no SDKs).
 *
 * It is compiled into both packages: the page (frontend/src/lib/reporter.ts)
 * and the Worker (worker/src/errors.ts). Each keeps its own account of where an
 * error happened and of how the envelope is posted; what must never be sent,
 * how much of it may be, and the envelope itself are the same on both sides, so
 * they are written once, here. Nothing in this file may need the page or the
 * Worker: no DOM, no Hono, no import.meta.
 */

/* ---- flood control: a bug in a hot path must not turn into a bill ---- */

const LIMIT = 20;
const MINUTE = 60_000;
export const MAX_MESSAGE = 8192;
const MAX_FRAMES = 100;
// when the last reports were sent — per page load, per Worker instance (as one
// lives and dies)
let sent: number[] = [];
let noticedAt = Number.NEGATIVE_INFINITY;

/** Tests only: a fresh budget, as a newly loaded page or a new Worker instance would have. */
export function resetReportBudget(): void {
  sent = [];
  noticedAt = Number.NEGATIVE_INFINITY;
}

/** Whether one more report may go out this minute. `who` and `where` name the caller in the one line a minute that says reports are being dropped. */
export function withinReportBudget(now: number, who: string, where: string): boolean {
  sent = sent.filter((at) => now - at < MINUTE);
  if (sent.length < LIMIT) {
    sent.push(now);
    return true;
  }
  // one line a minute about it, not one per dropped report
  if (now - noticedAt >= MINUTE) {
    noticedAt = now;
    console.error(`${who}: dropping this report — more than ${LIMIT} errors a minute from ${where}`);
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
export function redacted<T>(value: T): T {
  if (typeof value === 'string') return strip(value) as T;
  if (Array.isArray(value)) return value.map((item) => redacted(item)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redacted(item)])) as T;
  }
  return value;
}

/** A message as it may be sent: one too long to send whole is cut at a word boundary — half an email address would not be recognised as one. */
export function clipMessage(message: string): string {
  return message.length > MAX_MESSAGE ? message.slice(0, MAX_MESSAGE).replace(/\S+$/, '') : message;
}

/* ---- the event ---- */

export interface Frame {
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
export function framesOf(stack: unknown): Frame[] {
  if (typeof stack !== 'string') return [];
  return stack
    .split('\n')
    .map(parseFrame)
    .filter((frame): frame is Frame => frame !== null)
    // the frames nearest the error are the ones worth keeping
    .slice(0, MAX_FRAMES)
    .reverse();
}

export interface Dsn {
  origin: string;
  projectId: string;
  publicKey: string;
  /** As the envelope header repeats it: a secret half (an old-style DSN) is left out. */
  url: string;
}

/** A DSN — `<scheme>://<public key>@<host>/<project id>` — or null when it is not one. */
export function parseDsn(raw: string | undefined | null): Dsn | null {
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

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** An envelope to post — a header line, an item header line, the item, newline-separated — and where. `client` names the sender in the auth header. */
export function envelope(
  dsn: Dsn,
  event: Record<string, unknown>,
  client: string,
): { url: string; headers: Record<string, string>; body: string } {
  const eventId = toHex(crypto.getRandomValues(new Uint8Array(16)));
  const payload = JSON.stringify({ ...event, event_id: eventId });
  const header = JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString(), dsn: dsn.url });
  const item = JSON.stringify({ type: 'event', content_type: 'application/json', length: new TextEncoder().encode(payload).length });
  return {
    url: `${dsn.origin}/api/${dsn.projectId}/envelope/?sentry_key=${encodeURIComponent(dsn.publicKey)}&sentry_version=7`,
    headers: {
      'Content-Type': 'application/x-sentry-envelope',
      'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=${client}, sentry_key=${dsn.publicKey}`,
    },
    body: `${header}\n${item}\n${payload}`,
  };
}
