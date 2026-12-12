/**
 * Media storage on the R2 binding.
 * Workers deployments are R2-only — the legacy local-disk branch doesn't apply.
 *
 * Circuit breaker: every R2 op passes r2BudgetOk(), a daily counter in D1
 * (R2 free tier is monthly, overages bill — this turns it into a hard daily
 * stop). While tripped, images serve a labeled placeholder and uploads are
 * refused; the rest of the site keeps working.
 */
import type { Context } from 'hono';
import type { Env } from './config';
import { fail } from './http';

/* ---- What the bytes are: the one gate every stored image passes ---- */

const IMAGE_SIGNATURES = [
  { type: 'image/png', ext: '.png', magic: (b: Uint8Array) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { type: 'image/jpeg', ext: '.jpg', magic: (b: Uint8Array) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    type: 'image/webp',
    ext: '.webp',
    magic: (b: Uint8Array) =>
      b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50,
  },
  { type: 'image/avif', ext: '.avif', magic: isAvif },
  { type: 'image/svg+xml', ext: '.svg', magic: isSvgLineArt },
];

/**
 * The image a buffer really is — or null when it is no image this app
 * stores. PNG, JPEG and WebP are known by their first bytes, an AVIF by its
 * `ftyp` box; an SVG only by scanning the whole of it, since nothing else
 * would tell line art from a page of script. This is the one gate every
 * stored image passes, so it lives here and not in a route: product uploads
 * and bundle imports both go through it, and neither trusts a file's claimed type.
 */
export function detectImage(buf: Uint8Array): { type: string; ext: string } | null {
  for (const sig of IMAGE_SIGNATURES) if (buf.length > 12 && sig.magic(buf)) return { type: sig.type, ext: sig.ext };
  return null;
}

/** The four bytes at `at` as text: an ISO-BMFF box's type, or one of its brands. */
const fourcc = (b: Uint8Array, at: number): string => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
const AVIF_BRANDS = ['avif', 'avis'];

/**
 * An AVIF: an ISO-BMFF file whose `ftyp` box names the `avif` (or `avis`)
 * brand — as its major brand, or once among its compatible ones. A HEIC looks
 * much the same (`heic`, or `mif1`/`miaf` with no avif brand) and is not one;
 * nor is a file cut off inside its box, or one too short to hold a brand.
 */
export function isAvif(b: Uint8Array): boolean {
  if (b.length < 32) return false;
  const box = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
  if (box < 16 || box > b.length || fourcc(b, 4) !== 'ftyp') return false;
  if (AVIF_BRANDS.includes(fourcc(b, 8))) return true;
  for (let at = 16; at + 4 <= box; at += 4) if (AVIF_BRANDS.includes(fourcc(b, at))) return true;
  return false;
}

/** The most an SVG line-art file may hold. Traced artwork is a few KB; the cap also bounds the scan below. */
export const MAX_SVG_BYTES = 2 * 1024 * 1024;
/** The widest — or tallest — image the root may claim, in px. */
const MAX_SVG_SIDE = 16384;

const isSpace = (c: number): boolean => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
const isDigit = (c: number): boolean => c >= 0x30 && c <= 0x39;
const isLetter = (c: number): boolean => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
/** A character of an attribute's name: a letter, a digit, or one of `-_.:`. */
const isNameChar = (c: number): boolean => isLetter(c) || isDigit(c) || c === 0x2d || c === 0x5f || c === 0x2e || c === 0x3a;

/** The first non-space at or after `i`. */
function spaceEnd(s: string, i: number): number {
  while (isSpace(s.charCodeAt(i))) i++;
  return i;
}

/**
 * The index just past the comment that starts at `i` — or -1 unless it
 * closes, and holds no `<`, no `>` and no `--` on the way: nothing in it can
 * close the comment early, or open anything inside it.
 */
function commentEnd(s: string, i: number): number {
  const close = s.indexOf('-->', i + 4);
  if (close < 0) return -1;
  for (let j = i + 4; j < close; j++) {
    const c = s.charCodeAt(j);
    if (c === 0x3c || c === 0x3e || (c === 0x2d && s.charCodeAt(j + 1) === 0x2d)) return -1;
  }
  return close + 3;
}

/** What one attribute takes as its whole value. */
type Takes = (value: string) => boolean;

/** The attributes of one tag, as read: each value by name (none is named twice), and `end`, where they stop. */
type Attributes = { values: Map<string, string>; end: number };

/**
 * The attributes that follow a tag's name, from `i`: each `name="value"` —
 * double quotes and all — and each one of `allowed`, named once, holding a
 * value that attribute takes. `end` is where they stop, which is where the
 * tag's own end must start (`>`, `/>` — or `?>`, for the XML declaration).
 * Anything else is null: an attribute the element does not take, a value in
 * single quotes or in none, a value that runs straight into what follows
 * (`d="M0"onload="…"`).
 */
function readAttributes(s: string, i: number, allowed: Map<string, Takes>): Attributes | null {
  const values = new Map<string, string>();
  for (;;) {
    i = spaceEnd(s, i);
    let end = i;
    while (isNameChar(s.charCodeAt(end))) end++;
    if (end === i) return { values, end: i }; // no attribute starts here: the tag ends
    const name = s.slice(i, end);
    const takes = allowed.get(name);
    if (!takes || values.has(name)) return null;
    i = spaceEnd(s, end);
    if (s.charCodeAt(i) !== 0x3d) return null; // =
    i = spaceEnd(s, i + 1);
    if (s.charCodeAt(i) !== 0x22) return null; // " — single quotes and bare values are not values here
    const close = s.indexOf('"', i + 1);
    if (close < 0) return null;
    const value = s.slice(i + 1, close);
    if (!takes(value)) return null;
    values.set(name, value);
    i = close + 1;
    const after = s.charCodeAt(i);
    if (!isSpace(after) && after !== 0x2f && after !== 0x3e && after !== 0x3f) return null; // / > ?
  }
}

/** A number as the root's attributes take it: digits, a decimal part at most — no exponent, no units. */
const NUMBER = /^-?\d+(?:\.\d+)?$/;
/** A solid colour, and nothing a browser would resolve: `#rgb`, `#rrggbb` or `#rrggbbaa`. */
const FILL = /^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i;

/**
 * Every character a path's `d` may hold: its command letters, what a number
 * is written with (`0-9`, a sign, a point, an exponent, a comma) and whitespace.
 */
const PATH_CHARS = new Uint8Array(128);
for (let c = 0x30; c <= 0x39; c++) PATH_CHARS[c] = 1;
for (const c of 'MmLlHhVvCcSsQqTtAaZzeE+-,. \t\r\n') PATH_CHARS[c.charCodeAt(0)] = 1;

/**
 * A path's `d` as a tracer writes it: it starts with a letter, and holds
 * nothing but commands and numbers — so no `url(`, no quote, no `<` can ride
 * in one. Looked up character by character: `d` is the one value that runs
 * to megabytes.
 */
function isPathData(d: string): boolean {
  if (!isLetter(d.charCodeAt(0))) return false; // the empty string has no first character, and is no path
  for (let i = 0; i < d.length; i++) {
    const c = d.charCodeAt(i);
    if (c > 127 || !PATH_CHARS[c]) return false;
  }
  return true;
}

/** `width` and `height`: a number above 0, no wider than MAX_SVG_SIDE. */
const isDimension = (v: string): boolean => NUMBER.test(v) && Number(v) > 0 && Number(v) <= MAX_SVG_SIDE;

/** `viewBox`: four numbers — `min-x min-y width height`, the last two above 0 — with spaces or commas between. */
function isViewBox(v: string): boolean {
  const n = v.split(/[ \t\r\n,]+/);
  return n.length === 4 && n.every((part) => NUMBER.test(part)) && Number(n[2]) > 0 && Number(n[3]) > 0;
}

/** What the root's attributes each take. `viewBox` is the only one that may be absent. */
const SVG_ATTRIBUTES = new Map<string, Takes>([
  ['version', (v) => /^[0-9.]{1,8}$/.test(v)],
  ['xmlns', (v) => v === 'http://www.w3.org/2000/svg'],
  ['width', isDimension],
  ['height', isDimension],
  ['viewBox', isViewBox],
]);
/** The root's attributes that must be there: all but the viewBox. */
const ROOT_REQUIRES = ['version', 'xmlns', 'width', 'height'];

/** A path carries an outline and a colour, and nothing else. */
const PATH_ATTRIBUTES = new Map<string, Takes>([
  ['d', isPathData],
  ['fill', (v) => FILL.test(v)],
]);

/**
 * The XML declaration, when there is one: which XML this is, and — if it says
 * — that it is UTF-8, which the decode has already made certain or refused
 * the file over. It takes no `standalone`, and no third attribute.
 */
const DECLARATION = new Map<string, Takes>([
  ['version', (v) => v === '1.0' || v === '1.1'],
  ['encoding', (v) => v.toLowerCase() === 'utf-8'],
]);

/**
 * Whether `buf` is SVG line art and nothing else — the shape a tracer emits:
 * an optional XML declaration, optional comments, and one `<svg>` whose
 * children are `<path>` elements with an outline (`d`) and a colour (`fill`).
 * No other element, attribute, processing instruction, entity or text node
 * is let in, so there is nothing in the file for a browser to run, link,
 * load or style.
 *
 * A scanner over the decoded text: it walks forward once, and every `<` must
 * open one of the few things allowed — anything else ends the scan there.
 * Each character is looked at a fixed number of times, so the cost stays
 * linear on hostile input (no backtracking, however the file is built).
 */
export function isSvgLineArt(buf: Uint8Array): boolean {
  if (buf.length > MAX_SVG_BYTES) return false;
  let s: string;
  try {
    s = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(buf); // a malformed byte is refused; a leading BOM is dropped
  } catch {
    return false; // not UTF-8
  }
  // no entity, and no NUL, has a place in line art: refused here, wherever they are
  if (s.includes('&') || s.includes('\0')) return false;

  let i = 0;
  // the XML declaration, if there is one, is the very first thing in the file
  if (s.startsWith('<?xml', i) && isSpace(s.charCodeAt(5))) {
    const decl = readAttributes(s, 6, DECLARATION);
    if (!decl || !decl.values.has('version') || !s.startsWith('?>', decl.end)) return false;
    i = decl.end + 2;
  }

  // before the root: spaces and comments, then the root
  for (;;) {
    i = spaceEnd(s, i);
    if (!s.startsWith('<!--', i)) break;
    i = commentEnd(s, i);
    if (i < 0) return false;
  }
  // `<svg` is always followed by a space: its attributes are not optional
  if (!s.startsWith('<svg', i) || !isSpace(s.charCodeAt(i + 4))) return false;
  const root = readAttributes(s, i + 4, SVG_ATTRIBUTES);
  if (!root || s.charCodeAt(root.end) !== 0x3e) return false; // > — self-closing would leave no `</svg>`
  if (!ROOT_REQUIRES.every((name) => root.values.has(name))) return false;
  i = root.end + 1;

  // the root's children: paths, with spaces and comments between them
  for (;;) {
    i = spaceEnd(s, i);
    if (s.startsWith('</svg>', i)) {
      i += 6;
      break;
    }
    if (s.startsWith('<!--', i)) {
      i = commentEnd(s, i);
      if (i < 0) return false;
      continue;
    }
    // `<path` too is always followed by a space: it must carry `d` and `fill`
    if (!s.startsWith('<path', i) || !isSpace(s.charCodeAt(i + 5))) return false;
    const path = readAttributes(s, i + 5, PATH_ATTRIBUTES);
    if (!path || path.values.size < 2) return false;
    i = path.end;
    if (s.startsWith('/>', i)) i += 2;
    else if (s.charCodeAt(i) === 0x3e) {
      // > — a path that is not self-closing holds nothing at all: no text, no child
      i = spaceEnd(s, i + 1);
      if (!s.startsWith('</path>', i)) return false;
      i += 7;
    } else return false;
  }

  // Nothing follows the root but whitespace — which is what a tracer's
  // trailing newline is. Any other character there is a second root, a
  // comment, a script: refused.
  return spaceEnd(s, i) === s.length;
}

const CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
};

export function defaultR2Budget(): number {
  // ≈ 5× what a busy store uses in a day — a brake on a runaway client, not
  // a tight budget
  return 25_000;
}

export function budgetExceeded(used: number, budget: number): boolean {
  return used > budget;
}

let trippedDay: string | null = null; // per-isolate: stop re-checking once tripped

/**
 * Count one R2 op against today's budget and say whether it may proceed.
 * One atomic D1 write per op while under budget; once tripped, the day is
 * remembered in-isolate so a flood stops burning D1 writes.
 */
export async function r2BudgetOk(env: Env): Promise<boolean> {
  const budget = Number(env.R2_DAILY_BUDGET || defaultR2Budget());
  if (!Number.isFinite(budget) || budget <= 0) return true; // 0/negative = breaker off
  const day = new Date().toISOString().slice(0, 10);
  if (trippedDay === day) return false;

  const row = await env.DB.prepare(
    `INSERT INTO r2_budget (day, used) VALUES (?, 1)
     ON CONFLICT(day) DO UPDATE SET used = used + 1
     RETURNING used`
  )
    .bind(day)
    .first<{ used: number }>();
  const used = Number(row?.used ?? 0);

  // new day started? best-effort prune of old counter rows
  if (used === 1) {
    env.DB.prepare('DELETE FROM r2_budget WHERE day < ?')
      .bind(day)
      .run()
      .catch(() => {});
  }

  if (budgetExceeded(used, budget)) {
    trippedDay = day;
    return false;
  }
  return true;
}

/** Placeholder shown in place of images while the breaker is tripped. */
export function mediaPlaceholder(): Response {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200" viewBox="0 0 300 200">
  <rect width="100%" height="100%" fill="#eef0ec"/>
  <rect x="1" y="1" width="298" height="198" fill="none" stroke="#c9cfc4"/>
  <text x="150" y="92" text-anchor="middle" font-family="sans-serif" font-size="15" font-weight="700" fill="#5b6b5f">Image paused</text>
  <text x="150" y="114" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#8a988c">daily media budget reached — back tomorrow</text>
</svg>`;
  return new Response(svg, {
    status: 200,
    headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=300' },
  });
}

/** The day's media budget is spent: saveImage throws it, and a route that saves answers with mediaBudgetSpent. */
export class MediaBudgetSpent extends Error {
  constructor() {
    super('R2_DAILY_BUDGET_REACHED');
  }
}

/** The answer to an upload while the day's media budget is spent: uploads pause until tomorrow, and the browser is told to try then. */
export const mediaBudgetSpent = (c: Context): Response =>
  fail(c, 503, 'Daily media budget reached — uploads pause until tomorrow.', { retry: true });

/** Persist an image buffer. Returns the public URL path (`/uploads/<name>`). */
export async function saveImage(env: Env, buf: Uint8Array, ext: string): Promise<{ name: string; url: string }> {
  if (!(await r2BudgetOk(env))) throw new MediaBudgetSpent();
  const name = `${crypto.randomUUID()}${ext}`;
  await env.MEDIA.put(`uploads/${name}`, buf as unknown as ArrayBuffer);
  return { name, url: `/uploads/${name}` };
}

/**
 * Best-effort delete of a stored image when it is replaced or its row goes
 * away (orphaned R2 objects otherwise live forever). Only touches URLs this
 * app itself stored (`/uploads/<name>`); external image URLs are left alone.
 * Never throws — cleanup must not fail the request that triggered it.
 */
export async function deleteImage(env: Env, url: unknown): Promise<void> {
  try {
    if (typeof url !== 'string' || !url.startsWith('/uploads/')) return;
    const name = url.split('/').pop() || '';
    if (!/^[A-Za-z0-9._-]+$/.test(name)) return; // no path tricks
    if (!(await r2BudgetOk(env))) return; // breaker tripped — skip, try again another day
    await env.MEDIA.delete(`uploads/${name}`);
  } catch {
    /* best-effort */
  }
}

/**
 * Serve an uploaded image, or null (caller sends 404). Immutable long cache.
 * An SVG is served inert on top of that — nothing it holds may run, as a
 * document of its own or anywhere else. The gate lets in line art only; this
 * is the second lock, in case anything else were ever stored under `.svg`.
 */
export async function serveImage(env: Env, name: string): Promise<Response | null> {
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return null; // no path tricks
  if (!(await r2BudgetOk(env))) return mediaPlaceholder();
  const obj = await env.MEDIA.get(`uploads/${name}`);
  if (!obj) return null;
  const headers = new Headers({
    'Cache-Control': 'public, max-age=31536000, immutable',
  });
  const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
  const type = CONTENT_TYPES[ext];
  if (type) headers.set('Content-Type', type);
  else if (obj.httpMetadata?.contentType) headers.set('Content-Type', obj.httpMetadata.contentType);
  if (ext === '.svg') {
    headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
    headers.set('X-Content-Type-Options', 'nosniff');
  }
  return new Response(obj.body, { headers });
}
