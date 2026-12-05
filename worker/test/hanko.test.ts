import { describe, it, expect, vi, afterEach } from 'vitest';
import { toB64Url, utf8 } from '../src/util';

/**
 * Hanko session tokens: RS256, `aud` is an ARRAY (the App URL), and the email
 * arrives nested as { address, is_primary, is_verified } — the shape the
 * /api/auth/hanko route consumes.
 */
const TENANT = 'https://12345678-abcd.hanko.io';
const APP_URL = 'https://storemap.example.com';
const APP_HOST = new URL(APP_URL).hostname;

async function makeHankoFixture(kid = '2288bfa9-3214-4f19-9757-92631190420b') {
  const pair = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  const jwks = [{ ...jwk, kid, alg: 'RS256', use: 'sig' }];
  /** A session token as this tenant's key signs it; `headerKid` null mints one whose header names no key. */
  const mint = async (claims: Record<string, unknown>, key: CryptoKey = pair.privateKey, headerKid: string | null = kid) => {
    const header = toB64Url(utf8(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...(headerKid === null ? {} : { kid: headerKid }) })));
    const body = toB64Url(utf8(JSON.stringify(claims)));
    const signingInput = `${header}.${body}`;
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, utf8(signingInput));
    return `${signingInput}.${toB64Url(new Uint8Array(sig))}`;
  };
  return { jwks, mint, pair };
}

// the shape real Hanko Cloud tokens have: aud is the bare WebAuthn RP ID and
// there is no iss (unless the tenant configures a session issuer)
const baseClaims = {
  amr: ['passkey'],
  aud: [APP_HOST],
  email: { address: 'Owner@Example.com', is_primary: true, is_verified: true },
  exp: Math.floor(Date.now() / 1000) + 3600,
  iat: Math.floor(Date.now() / 1000),
  session_id: '140f3967-ab87-4caa-80bd-603ac59c545f',
  sub: '9930ac89-1584-488c-bd63-1607f03ab1e8',
  username: 'johndoe',
};

/** The JWKS fetch is network — serve the fixture's keys from a stubbed fetch. */
function serveJwks(jwks: Record<string, unknown>[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ keys: jwks }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
  );
}

// The JWKS cache lives in the crypto module's closure. Each test generates its
// own key pair, so a cached key set from an earlier test would fail every later
// signature check — pull a fresh module instance per test instead.
async function freshCrypto() {
  vi.resetModules();
  return import('../src/crypto');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// the options the /api/auth/hanko route passes: audience accepts the App URL
// or its bare host (Hanko's default aud is the WebAuthn RP ID) and iss is
// optional — Hanko Cloud omits it unless the tenant configures one
const opts = {
  jwksUrl: `${TENANT}/.well-known/jwks.json`,
  issuer: [TENANT, new URL(TENANT).hostname],
  audience: [APP_URL, APP_HOST],
  issuerOptional: true,
};

describe('Hanko session token verification (RS256, array aud, nested email)', () => {
  it('verifies a well-formed Hanko token and returns its claims', async () => {
    const { jwks, mint } = await makeHankoFixture();
    serveJwks(jwks);
    const { verifyOidcToken } = await freshCrypto();
    const claims = await verifyOidcToken(await mint(baseClaims), opts);
    expect(claims.sub).toBe(baseClaims.sub);
    expect(claims.email.address).toBe('Owner@Example.com');
    expect(claims.email.is_verified).toBe(true);
    expect(claims.aud).toEqual([APP_HOST]);
  });

  it('rejects a token signed by a key the JWKS never published', async () => {
    // publish the honest tenant's keys, but sign with a stranger's private key
    const honest = await makeHankoFixture();
    const stranger = await makeHankoFixture();
    serveJwks(honest.jwks);
    const { verifyOidcToken } = await freshCrypto();
    await expect(verifyOidcToken(await honest.mint(baseClaims, stranger.pair.privateKey), opts)).rejects.toThrow('bad token signature');
  });

  it('rejects the wrong issuer and the wrong audience; accepts a string audience', async () => {
    const { jwks, mint } = await makeHankoFixture();
    serveJwks(jwks);
    const { verifyOidcToken } = await freshCrypto();
    await expect(verifyOidcToken(await mint({ ...baseClaims, iss: 'https://evil.example.com' }), opts)).rejects.toThrow('bad issuer');
    await expect(verifyOidcToken(await mint({ ...baseClaims, aud: ['https://evil.example.com'] }), opts)).rejects.toThrow('bad audience');
    // OIDC allows aud as a string or an array — a matching string is accepted too
    const asString = await verifyOidcToken(await mint({ ...baseClaims, aud: APP_URL }), opts);
    expect(asString.sub).toBe(baseClaims.sub);
    // a tenant with a session issuer configured gets iss in the token — accepted
    const withIss = await verifyOidcToken(await mint({ ...baseClaims, iss: TENANT }), opts);
    expect(withIss.sub).toBe(baseClaims.sub);
  });

  it('rejects an expired token and an unexpected alg', async () => {
    const { jwks, mint } = await makeHankoFixture();
    serveJwks(jwks);
    const { verifyOidcToken } = await freshCrypto();
    await expect(verifyOidcToken(await mint({ ...baseClaims, exp: Math.floor(Date.now() / 1000) - 600 }), opts)).rejects.toThrow('expired');
    // alg=none with an empty signature — the classic confusion attempt
    const header = toB64Url(utf8(JSON.stringify({ alg: 'none', typ: 'JWT' })));
    const body = toB64Url(utf8(JSON.stringify(baseClaims)));
    await expect(verifyOidcToken(`${header}.${body}.`, opts)).rejects.toThrow('unexpected alg none');
  });

  it('still verifies ES256 tokens (Google-shaped) with a string audience', async () => {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
    serveJwks([{ ...jwk, kid: 'es-kid', alg: 'ES256', use: 'sig' }]);
    const { verifyOidcToken } = await freshCrypto();
    const header = toB64Url(utf8(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: 'es-kid' })));
    const body = toB64Url(utf8(JSON.stringify({ iss: TENANT, aud: APP_URL, sub: 'g-1', exp: Math.floor(Date.now() / 1000) + 300 })));
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, utf8(`${header}.${body}`));
    const claims = await verifyOidcToken(`${header}.${body}.${toB64Url(new Uint8Array(sig))}`, opts);
    expect(claims.sub).toBe('g-1');
  });

  it('fetchJwks surfaces a non-200 from the tenant as an error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
    const { fetchJwks } = await freshCrypto();
    await expect(fetchJwks(`${TENANT}/.well-known/jwks.json`)).rejects.toThrow('JWKS fetch failed: 500');
  });
});

/* ---- key rotation. Hanko signs session tokens with the tenant's current
 * key; the JWKS cache holds the set for an hour, so a token signed with a key
 * newer than that must still get in. ---- */

describe('after a key rotation', () => {
  /** Hanko's JWKS endpoint, publishing whatever `published` holds; counts its fetches. */
  function jwksEndpoint(published: { keys: JsonWebKey[] }) {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ keys: published.keys }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('a token signed with the new key is verified: the JWKS is fetched again, past the cache', async () => {
    const previous = await makeHankoFixture('key-previous');
    const current = await makeHankoFixture('key-current');
    const published = { keys: previous.jwks };
    const fetchMock = jwksEndpoint(published);
    const { verifyOidcToken } = await freshCrypto();
    expect((await verifyOidcToken(await previous.mint(baseClaims), opts)).sub).toBe(baseClaims.sub);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    published.keys = [current.jwks[0], ...previous.jwks]; // the tenant rotated
    expect((await verifyOidcToken(await current.mint(baseClaims), opts)).sub).toBe(baseClaims.sub);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // the fresh set is what the cache holds now: the next sign-in asks nothing
    expect((await verifyOidcToken(await current.mint(baseClaims), opts)).sub).toBe(baseClaims.sub);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("a kid even the fresh set does not know is refused — not checked against the set's first key — for one extra fetch", async () => {
    const tenant = await makeHankoFixture('key-previous');
    const fetchMock = jwksEndpoint({ keys: tenant.jwks });
    const { verifyOidcToken } = await freshCrypto();
    // signed by the tenant's key, but with a header naming a key that was
    // retired. This used to pass: the unknown kid fell back to keys[0] — the
    // very key that signed it.
    const retired = await tenant.mint(baseClaims, undefined, 'key-retired');
    await expect(verifyOidcToken(retired, opts)).rejects.toThrow('no matching JWKS key');
    expect(fetchMock).toHaveBeenCalledTimes(2); // the cache, then once more past it
    // …and a kid nobody has does not get the endpoint asked on every request
    await expect(verifyOidcToken(retired, opts)).rejects.toThrow('no matching JWKS key');
    await expect(verifyOidcToken(retired, opts)).rejects.toThrow('no matching JWKS key');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // the same signature under a header that names its key is fine, and asks nothing
    expect((await verifyOidcToken(await tenant.mint(baseClaims), opts)).sub).toBe(baseClaims.sub);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a header that carries no kid at all still uses the first key', async () => {
    const tenant = await makeHankoFixture();
    jwksEndpoint({ keys: tenant.jwks });
    const { verifyOidcToken } = await freshCrypto();
    expect((await verifyOidcToken(await tenant.mint(baseClaims, undefined, null), opts)).sub).toBe(baseClaims.sub);
  });
});
