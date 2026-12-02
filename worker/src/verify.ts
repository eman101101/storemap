/** Store ownership verification on the Worker (port of backend/src/lib/verify.js).
 *
 *  The Worker has no `dns` module, so both the address check and the TXT
 *  lookup go through DNS-over-HTTPS (Cloudflare's own resolver, which the
 *  runtime reaches without a fetch-to-itself problem). The fetch itself is
 *  the dangerous part and gets the same guard as the Node version: http(s)
 *  only, the hostname resolved first and refused if it is private, loopback
 *  or link-local, and redirects followed by hand with the check on every hop.
 */
import type { Env } from './config';
import { randomToken } from './util';

const META_RE = /<meta[^>]+name=["']storemap-verify["'][^>]*content=["']([^"']+)["']/i;
const META_RE_REV = /<meta[^>]+content=["']([^"']+)["'][^>]*name=["']storemap-verify["']/i;
const TXT_PREFIX = 'storemap-verify=';
const MAX_HOPS = 3;
const MAX_BYTES = 512 * 1024;
const DOH = 'https://cloudflare-dns.com/dns-query';

let fetchImpl: typeof fetch = fetch;
export function setVerifyFetch(fn: typeof fetch) {
  fetchImpl = fn;
}

/** True when an IPv4 address is private, loopback, link-local or reserved
 *  (IPv6 is refused outright — no verification fetch goes over it). */
export function isPrivateIp(ip: string): boolean {
  if (ip.includes(':')) return true;
  const m = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return true;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/** Normalise an owner-typed website to an origin, or null if unusable. */
export function normalizeWebsite(raw: unknown): URL | null {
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
    // a literal IP in the URL is checked right here — there is no name to resolve
    if (/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) && isPrivateIp(u.hostname)) return null;
    u.hash = '';
    return u;
  } catch {
    return null;
  }
}

async function doh(name: string, type: 'A' | 'TXT'): Promise<{ Answer?: { data?: string }[] } | null> {
  try {
    const res = await fetchImpl(`${DOH}?name=${encodeURIComponent(name)}&type=${type}`, {
      headers: { accept: 'application/dns-json' },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;
    return (await res.json()) as { Answer?: { data?: string }[] };
  } catch {
    return null;
  }
}

async function resolvedHosts(host: string): Promise<string[] | null> {
  // a literal IP needs no lookup
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return [host];
  const r = await doh(host, 'A');
  if (!r || !r.Answer) return null;
  const ips = r.Answer.map((a) => a.data ?? '').filter((d) => /^\d+\.\d+\.\d+\.\d+$/.test(d));
  return ips.length ? ips : null;
}

async function readBounded(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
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
  return new TextDecoder().decode(all);
}

async function safeGet(url: URL): Promise<Response | { error: string }> {
  const hosts = await resolvedHosts(url.hostname);
  if (hosts === null) return { error: 'does-not-resolve' };
  if (hosts.some(isPrivateIp)) return { error: 'private-address' };
  return fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(8_000), headers: { 'User-Agent': 'StoreMap-Verify/1.0' } });
}

/** Verify the token against the site's meta tag. Never throws. */
export async function verifyWebsite(website: unknown, token: string): Promise<{ verified: boolean; method?: string; detail: string }> {
  const url = normalizeWebsite(website);
  if (!url) return { verified: false, detail: 'invalid-website' };
  if (!token) return { verified: false, detail: 'no-token' };
  try {
    let current = url;
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      const got = await safeGet(current);
      if ('error' in got) return { verified: false, detail: got.error };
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
    return { verified: false, detail: `error: ${(err as Error).message}` };
  }
}

/** Verify via a DNS TXT record "storemap-verify=TOKEN" on the site's host. */
export async function verifyDns(website: unknown, token: string): Promise<{ verified: boolean; method?: string; detail: string }> {
  const url = normalizeWebsite(website);
  if (!url) return { verified: false, detail: 'invalid-website' };
  if (!token) return { verified: false, detail: 'no-token' };
  const r = await doh(url.hostname, 'TXT');
  if (!r) return { verified: false, detail: 'dns: lookup failed' };
  const txts = (r.Answer ?? []).map((a) => (a.data ?? '').replace(/^"|"$/g, '').replace(/"\s"/g, ''));
  if (txts.some((t) => t.trim() === `${TXT_PREFIX}${token}`)) return { verified: true, method: 'dns', detail: url.hostname };
  return { verified: false, detail: txts.some((t) => t.startsWith(TXT_PREFIX)) ? 'token-mismatch' : 'record-not-found' };
}

/** A fresh verification token (the store publishes it once). */
export function newVerifyToken(): string {
  return randomToken(16);
}
