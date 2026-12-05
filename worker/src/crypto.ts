/**
 * JWT + OIDC primitives on WebCrypto: HS256 for the session cookie, and
 * id_token verification against a provider's JWKS — ES256 (Cloudflare Access,
 * Google) and RS256 (Hanko).
 */
import { fromB64Url, toB64Url, fromUtf8, timingSafeEqual, utf8 } from './util';

export interface JwtParts {
  header: Record<string, unknown>;
  payload: Record<string, any>;
  signingInput: string;
  signature: Uint8Array;
}

export function decodeJwt(token: string): JwtParts {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('malformed JWT');
  return {
    header: JSON.parse(fromUtf8(fromB64Url(parts[0]))),
    payload: JSON.parse(fromUtf8(fromB64Url(parts[1]))),
    signingInput: `${parts[0]}.${parts[1]}`,
    signature: fromB64Url(parts[2]),
  };
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', utf8(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

/** HMAC-SHA256 signed JWT (sessions). */
export async function signHs256(payload: Record<string, unknown>, secret: string): Promise<string> {
  const header = toB64Url(utf8(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = toB64Url(utf8(JSON.stringify(payload)));
  const input = `${header}.${body}`;
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), utf8(input));
  return `${input}.${toB64Url(new Uint8Array(sig))}`;
}

export async function verifyHs256(token: string, secret: string): Promise<Record<string, any>> {
  const { payload, signingInput, signature } = decodeJwt(token);
  const expected = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), utf8(signingInput)));
  if (!timingSafeEqual(signature, expected)) throw new Error('bad signature');
  return payload;
}

/* ---- JWKS ---- */

/** One of a provider's published keys: a JWK, plus the `kid` a JWT header names it by. */
export type Jwk = JsonWebKey & { kid?: string };

interface JwkCacheEntry {
  keys: Jwk[];
  fetchedAt: number;
}
/** Per isolate. Providers rotate their keys: a set is re-read after an hour… */
const jwkCache = new Map<string, JwkCacheEntry>();
/** …and at once when a token names a key the set does not have — but no more
 *  often than this per endpoint, so a made-up `kid` cannot drive fetches. */
const lastForcedFetch = new Map<string, number>();
const JWKS_MAX_AGE_MS = 60 * 60 * 1000;
const JWKS_REFETCH_MIN_INTERVAL_MS = 30_000;

async function fetchJwksNow(jwksUrl: string): Promise<Jwk[]> {
  const res = await fetch(jwksUrl, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`JWKS fetch failed: ${res.status}`);
  const body = (await res.json()) as { keys?: Jwk[] };
  const keys = body.keys ?? [];
  jwkCache.set(jwksUrl, { keys, fetchedAt: Date.now() });
  return keys;
}

export async function fetchJwks(jwksUrl: string): Promise<Jwk[]> {
  const cached = jwkCache.get(jwksUrl);
  if (cached && Date.now() - cached.fetchedAt < JWKS_MAX_AGE_MS) return cached.keys;
  return fetchJwksNow(jwksUrl);
}

/** The `kid` a JWT header names: absent for a header that carries none. */
function kidOf(header: Record<string, unknown>): string | undefined {
  return typeof header.kid === 'string' && header.kid ? header.kid : undefined;
}

/**
 * The key a token was signed with. Only a header with no `kid` at all falls
 * back to the set's first key: a NAMED key that the set does not have is a
 * rotation, not a match — falling back there would verify against a key the
 * provider never said signed this token.
 */
function keyFor(keys: Jwk[], header: Record<string, unknown>): JsonWebKey | undefined {
  const kid = kidOf(header);
  return kid === undefined ? keys[0] : keys.find((k) => k.kid === kid);
}

/**
 * The keys to check a token against: the cached set — unless the token names
 * a `kid` that set has not seen, in which case the provider is asked again
 * once, past the cache. Without this, a rotation at the provider fails every
 * sign-in until the hour-long cache expires.
 */
async function keysFor(jwksUrl: string, header: Record<string, unknown>): Promise<Jwk[]> {
  const cached = await fetchJwks(jwksUrl);
  if (kidOf(header) === undefined || keyFor(cached, header)) return cached;
  const last = lastForcedFetch.get(jwksUrl);
  if (last !== undefined && Date.now() - last < JWKS_REFETCH_MIN_INTERVAL_MS) return cached;
  lastForcedFetch.set(jwksUrl, Date.now());
  return fetchJwksNow(jwksUrl);
}

/**
 * Verify an ES256 JWT against a concrete set of JWKs:
 * signature, issuer, audience, expiry and (optionally) nonce.
 */
export async function verifyEs256WithKeys(
  token: string,
  keys: Jwk[],
  { issuer, audience, nonce }: { issuer?: string | string[]; audience?: string; nonce?: string } = {}
): Promise<Record<string, any>> {
  const { header, payload, signingInput, signature } = decodeJwt(token);
  if (header.alg !== 'ES256') throw new Error(`unexpected alg ${header.alg}`);
  const jwk = keyFor(keys, header);
  if (!jwk) throw new Error('no matching JWKS key');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature as BufferSource, utf8(signingInput));
  if (!ok) throw new Error('bad id_token signature');
  if (issuer !== undefined) {
    const issuers = Array.isArray(issuer) ? issuer : [issuer];
    if (!issuers.includes(payload.iss)) throw new Error(`bad issuer ${payload.iss}`);
  }
  if (audience !== undefined && payload.aud !== audience) throw new Error('bad audience');
  if (!payload.exp || payload.exp * 1000 < Date.now() - 60_000) throw new Error('expired id_token');
  if (nonce && payload.nonce !== nonce) throw new Error('nonce mismatch');
  return payload;
}

/**
 * The same check against a JWKS endpoint (Cloudflare Access): the keys come
 * from the cache, or fresh from the provider when the token's key is newer.
 */
export async function verifyEs256(
  token: string,
  { jwksUrl, ...options }: { jwksUrl: string } & { issuer?: string | string[]; audience?: string; nonce?: string }
): Promise<Record<string, any>> {
  const { header } = decodeJwt(token);
  return verifyEs256WithKeys(token, await keysFor(jwksUrl, header), options);
}

/**
 * Verify a signed JWT against a JWKS endpoint: signature, issuer, audience,
 * expiry and (optionally) nonce. ES256 (Google) and RS256 (Hanko) are both
 * accepted — the token's own alg picks the check, and the key must match its
 * type. `issuer` and `audience` accept a value or a list of them; with
 * `issuerOptional` a token that carries no iss at all passes (Hanko Cloud
 * omits it unless the tenant configures a session issuer).
 */
export async function verifyOidcToken(
  token: string,
  { jwksUrl, issuer, audience, nonce, issuerOptional }: { jwksUrl: string; issuer: string | string[]; audience: string | string[]; nonce?: string; issuerOptional?: boolean }
): Promise<Record<string, any>> {
  const { header, payload, signingInput, signature } = decodeJwt(token);
  const alg = header.alg;
  if (alg !== 'ES256' && alg !== 'RS256') throw new Error(`unexpected alg ${alg}`);
  const jwk = keyFor(await keysFor(jwksUrl, header), header);
  if (!jwk) throw new Error('no matching JWKS key');
  const ok = alg === 'RS256'
    ? await verifyRs256(jwk, signingInput, signature)
    : await verifyEs256Sig(jwk, signingInput, signature);
  if (!ok) throw new Error('bad token signature');
  if (payload.iss !== undefined || !issuerOptional) {
    const issuers = Array.isArray(issuer) ? issuer : [issuer];
    if (!issuers.includes(payload.iss)) throw new Error(`bad issuer ${payload.iss}`);
  }
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  const audiences = Array.isArray(audience) ? audience : [audience];
  if (!audiences.some((a) => auds.includes(a))) throw new Error('bad audience');
  if (!payload.exp || payload.exp * 1000 < Date.now() - 60_000) throw new Error('expired token');
  if (nonce && payload.nonce !== nonce) throw new Error('nonce mismatch');
  return payload;
}

/** ECDSA P-256 / SHA-256 with the raw (ieee-p1363) signature JWTs use. */
async function verifyEs256Sig(jwk: Jwk, signingInput: string, signature: Uint8Array): Promise<boolean> {
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature as BufferSource, utf8(signingInput));
}

/** RSASSA-PKCS1-v1_5 with SHA-256 — Hanko's session tokens. */
async function verifyRs256(jwk: Jwk, signingInput: string, signature: Uint8Array): Promise<boolean> {
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature as BufferSource, utf8(signingInput));
}
