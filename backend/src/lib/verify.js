/**
 * Store ownership verification for the public directory ("maps in your area").
 *
 * A store proves it controls the website it claims by publishing a token we
 * issue — either a <meta name="storemap-verify" content="TOKEN"> tag on its
 * home page, or a DNS TXT record "storemap-verify=TOKEN" on its domain. We
 * then fetch the page (or look the record up) and compare.
 *
 * The fetch is the dangerous part: the URL comes from a store owner, so it is
 * treated as hostile. Only http(s) is allowed, the hostname is resolved first
 * and refused if it points at a private, loopback or link-local address, and
 * redirects are followed by hand with the same check on every hop.
 */
import dns from 'node:dns/promises';
import net from 'node:net';
import { randomToken } from '../lib/jwt.js';

const META_RE = /<meta[^>]+name=["']storemap-verify["'][^>]*content=["']([^"']+)["']/i;
const META_RE_REV = /<meta[^>]+content=["']([^"']+)["'][^>]*name=["']storemap-verify["']/i;
const TXT_PREFIX = 'storemap-verify=';
const MAX_HOPS = 3;
const MAX_BYTES = 512 * 1024;

/** fetch seam: tests inject a stub so no network is touched. */
let fetchImpl = globalThis.fetch;
let resolveImpl = (host) => dns.resolve4(host);
export function setVerifyNet({ fetch: f, resolve4: r }) {
  if (f) fetchImpl = f;
  if (r) resolveImpl = r;
}

/** True when an IPv4 address is private, loopback, link-local or reserved. */
export function isPrivateIp(ip) {
  if (net.isIPv6(ip)) return true; // no IPv6 for verification fetches — refuse all
  if (!net.isIPv4(ip)) return true;
  const [a, b] = net.isIPv4(ip) ? ip.split('.').map(Number) : [0, 0];
  return (
    a === 0 || a === 10 || a === 127 || // this-network, private, loopback
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 168) || // private
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    a >= 224 // multicast + reserved
  );
}

/** Normalise an owner-typed website to an origin, or null if unusable. */
export function normalizeWebsite(raw) {
  let s = String(raw || '').trim();
  if (!s) return null;
  // a bare host gets https://; anything with ANOTHER scheme (ftp:, javascript:,
  // data:) is refused outright — prefixing it would only disguise it
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^https?:\/\//i.test(s)) return null;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password) return null;
    // a LITERAL IP address is judged here (there is no name to resolve);
    // a hostname is judged after resolution, in safeGet
    if (hostIsIp(u.hostname) && isPrivateIp(unbracket(u.hostname))) return null;
    u.hash = '';
    return u;
  } catch {
    return null;
  }
}

/** The hostname with any IPv6 brackets removed. */
function unbracket(host) {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}
function hostIsIp(host) {
  return net.isIP(unbracket(host)) !== 0;
}

/** The registrable-looking host a TXT lookup uses (the site's own host). */
export function hostOf(url) {
  return url.hostname.toLowerCase();
}

async function resolvedHosts(host) {
  try {
    const addrs = await resolveImpl(host);
    return Array.isArray(addrs) ? addrs : [];
  } catch {
    return null; // does not resolve
  }
}

/** Read at most MAX_BYTES of a response body. */
async function readBounded(res) {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    got += value.byteLength;
    if (got > MAX_BYTES) break;
    chunks.push(value);
  }
  try { await reader.cancel(); } catch { /* already done */ }
  const all = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let off = 0;
  for (const c of chunks) { all.set(c, off); off += c.byteLength; }
  return new TextDecoder('utf-8', { fatal: false }).decode(all);
}

async function safeGet(url) {
  // a literal IP in the URL needs no lookup — judge it here, on every hop
  if (hostIsIp(url.hostname)) {
    if (isPrivateIp(unbracket(url.hostname))) return { error: 'private-address' };
    return fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(8_000), headers: { 'User-Agent': 'StoreMap-Verify/1.0' } });
  }
  // the hostname must exist and resolve to public addresses only
  const hosts = await resolvedHosts(url.hostname);
  if (hosts === null || hosts.length === 0) return { error: 'does-not-resolve' };
  if (hosts.some(isPrivateIp)) return { error: 'private-address' };
  return fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(8_000), headers: { 'User-Agent': 'StoreMap-Verify/1.0' } });
}

/**
 * Verify the token for a store's website. Returns { verified, method, detail }.
 * Never throws: every failure is a plain "not verified" with a reason.
 */
export async function verifyWebsite(website, token) {
  const url = normalizeWebsite(website);
  if (!url) return { verified: false, detail: 'invalid-website' };
  if (!token) return { verified: false, detail: 'no-token' };
  try {
    let current = url;
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      const got = await safeGet(current);
      if (got.error) return { verified: false, detail: got.error };
      if (got.status >= 300 && got.status < 400) {
        const loc = got.headers.get('location');
        if (!loc) return { verified: false, detail: 'redirect-without-location' };
        current = new URL(loc, current);
        if (current.protocol !== 'https:' && current.protocol !== 'http:') return { verified: false, detail: 'bad-redirect' };
        continue;
      }
      if (got.status !== 200) return { verified: false, detail: `http-${got.status}` };
      const html = await readBounded(got);
      const m = html.match(META_RE) || html.match(META_RE_REV);
      if (m && m[1] === token) return { verified: true, method: 'meta', detail: current.origin };
      return { verified: false, detail: m ? 'token-mismatch' : 'meta-not-found' };
    }
    return { verified: false, detail: 'too-many-redirects' };
  } catch (err) {
    return { verified: false, detail: `error: ${err.message}` };
  }
}

/**
 * Verify via DNS: a TXT record "storemap-verify=TOKEN" on the site's host.
 * No HTTP fetch at all — the least the store has to do.
 */
export async function verifyDns(website, token) {
  const url = normalizeWebsite(website);
  if (!url) return { verified: false, detail: 'invalid-website' };
  if (!token) return { verified: false, detail: 'no-token' };
  try {
    const txts = await dns.resolveTxt(url.hostname);
    const flat = txts.map((t) => t.join(''));
    if (flat.some((t) => t.trim() === `${TXT_PREFIX}${token}`)) return { verified: true, method: 'dns', detail: url.hostname };
    return { verified: false, detail: flat.some((t) => t.startsWith(TXT_PREFIX)) ? 'token-mismatch' : 'record-not-found' };
  } catch (err) {
    return { verified: false, detail: `dns: ${err.code || err.message}` };
  }
}

/** A fresh verification token (the store publishes it once). */
export function newVerifyToken() {
  return randomToken(16);
}
