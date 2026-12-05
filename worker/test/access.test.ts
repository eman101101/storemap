import { describe, it, expect, vi, afterEach } from 'vitest';
import { decodeJwt, verifyEs256WithKeys, signHs256, verifyHs256 } from '../src/crypto';
import { toB64Url, utf8 } from '../src/util';

/**
 * Craft a minimal ES256 JWKS + signed token, the way Cloudflare Access does.
 * The token's header names `kid` unless `headerKid` is null.
 */
async function makeAccessFixture(claims: Record<string, unknown>, kid = 'test-key', headerKid: string | null = kid) {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  const jwks = [{ ...jwk, kid, alg: 'ES256', use: 'sig' }];
  const header = toB64Url(utf8(JSON.stringify({ alg: 'ES256', typ: 'JWT', ...(headerKid === null ? {} : { kid: headerKid }) })));
  const body = toB64Url(utf8(JSON.stringify(claims)));
  const signingInput = `${header}.${body}`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, utf8(signingInput));
  return { jwks, token: `${signingInput}.${toB64Url(new Uint8Array(sig))}` };
}

const baseClaims = {
  iss: 'https://myteam.cloudflareaccess.com',
  aud: 'my-aud-tag.access',
  email: 'Owner@Example.com',
  name: 'Evan',
  exp: Math.floor(Date.now() / 1000) + 300,
};

describe('Cloudflare Access token verification', () => {
  it('verifies a well-formed Access JWT and returns claims', async () => {
    const { jwks, token } = await makeAccessFixture(baseClaims);
    const claims = await verifyEs256WithKeys(token, jwks, {
      issuer: 'https://myteam.cloudflareaccess.com',
      audience: 'my-aud-tag.access',
    });
    expect(claims.email.toLowerCase()).toBe('owner@example.com');
  });

  it('rejects a token signed by another key', async () => {
    const a = await makeAccessFixture(baseClaims);
    const b = await makeAccessFixture(baseClaims); // different keypair
    await expect(
      verifyEs256WithKeys(a.token, b.jwks, { issuer: 'https://myteam.cloudflareaccess.com' })
    ).rejects.toThrow('bad id_token signature');
  });

  it('rejects a wrong issuer', async () => {
    const { jwks, token } = await makeAccessFixture(baseClaims);
    await expect(
      verifyEs256WithKeys(token, jwks, { issuer: 'https://other.cloudflareaccess.com' })
    ).rejects.toThrow('bad issuer');
  });

  it('rejects a wrong audience when one is configured', async () => {
    const { jwks, token } = await makeAccessFixture(baseClaims);
    await expect(
      verifyEs256WithKeys(token, jwks, { audience: 'someone-elses-aud' })
    ).rejects.toThrow('bad audience');
  });

  it('rejects expired tokens (beyond the 60s clock leeway)', async () => {
    const { jwks, token } = await makeAccessFixture({ ...baseClaims, exp: Math.floor(Date.now() / 1000) - 120 });
    await expect(verifyEs256WithKeys(token, jwks, {})).rejects.toThrow('expired');
  });

  it('decodes the Access header/payload shape', async () => {
    const { token } = await makeAccessFixture(baseClaims);
    const { header } = decodeJwt(token);
    expect(header.alg).toBe('ES256');
    expect(header.kid).toBe('test-key');
  });
});

describe('HS256 sessions', () => {
  it('still signs and verifies', async () => {
    const token = await signHs256({ sub: 'u1' }, 's');
    expect((await verifyHs256(token, 's')).sub).toBe('u1');
  });
});

/* ---- key rotation. The JWKS cache lives an hour; a token signed with a key
 * newer than the cache must still get in. `fetch` is the network: a stub
 * stands in for the team's certs endpoint. ---- */

const CERTS = 'https://myteam.cloudflareaccess.com/cdn-cgi/access/certs';
const access = { jwksUrl: CERTS, issuer: 'https://myteam.cloudflareaccess.com', audience: 'my-aud-tag.access' };

/** The team's certs endpoint, publishing whatever `published` holds; counts its fetches. */
function certsEndpoint(published: { keys: JsonWebKey[] }) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ keys: published.keys }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

// The JWKS cache lives in the crypto module's closure: a fresh module per test is a fresh isolate.
async function freshCrypto() {
  vi.resetModules();
  return import('../src/crypto');
}

describe('Cloudflare Access after a key rotation', () => {
  it('verifies a token signed with a key the cache has not seen: the certs are fetched again, past the cache', async () => {
    const old = await makeAccessFixture(baseClaims, 'key-2025');
    const current = await makeAccessFixture(baseClaims, 'key-2026');
    const published = { keys: old.jwks };
    const fetchMock = certsEndpoint(published);
    const { verifyEs256 } = await freshCrypto();
    expect((await verifyEs256(old.token, access)).email).toBe('Owner@Example.com');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    published.keys = [current.jwks[0], ...old.jwks]; // the team rotated
    expect((await verifyEs256(current.token, access)).email).toBe('Owner@Example.com');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // the fresh set is what the cache holds now: the next sign-in asks nothing
    await verifyEs256(current.token, access);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refuses a kid even the fresh set does not know — against the set's first key too", async () => {
    // signed by the published key, but the header names one that was retired
    const published = await makeAccessFixture(baseClaims, 'key-2025');
    const { token: namesRetiredKey } = await makeAccessFixture(baseClaims, 'key-2025', 'key-retired');
    const fetchMock = certsEndpoint({ keys: published.jwks });
    const { verifyEs256 } = await freshCrypto();
    // this used to pass: the unknown kid fell back to keys[0] — the very key that signed it
    await expect(verifyEs256(namesRetiredKey, access)).rejects.toThrow('no matching JWKS key');
    expect(fetchMock).toHaveBeenCalledTimes(2); // asked once more, past the cache
    // …and a kid nobody has does not get the endpoint asked on every request
    await expect(verifyEs256(namesRetiredKey, access)).rejects.toThrow('no matching JWKS key');
    await expect(verifyEs256(namesRetiredKey, access)).rejects.toThrow('no matching JWKS key');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps the first-key fallback for a header that carries no kid at all', async () => {
    const { jwks, token } = await makeAccessFixture(baseClaims, 'test-key', null);
    certsEndpoint({ keys: jwks });
    const { verifyEs256 } = await freshCrypto();
    expect(decodeJwt(token).header).toEqual({ alg: 'ES256', typ: 'JWT' });
    expect((await verifyEs256(token, access)).email).toBe('Owner@Example.com');
  });

  it('the verifier given a key list makes the same distinction', async () => {
    const named = await makeAccessFixture(baseClaims, 'test-key', 'gone'); // signed by a key it does not name
    await expect(verifyEs256WithKeys(named.token, named.jwks, {})).rejects.toThrow('no matching JWKS key');
    // the very same signature, under a header that names its key, verifies
    const honest = await makeAccessFixture(baseClaims, 'test-key');
    expect((await verifyEs256WithKeys(honest.token, honest.jwks, {})).email).toBe('Owner@Example.com');
    const unnamed = await makeAccessFixture(baseClaims, 'test-key', null);
    expect((await verifyEs256WithKeys(unnamed.token, unnamed.jwks, {})).email).toBe('Owner@Example.com');
  });
});
