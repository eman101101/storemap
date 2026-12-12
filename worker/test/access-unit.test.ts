/**
 * Cloudflare Access as the "built-in auth" (src/access.ts): the signed
 * assertion the edge injects on every request that passed the login wall,
 * mapped to an account — on a real database, with the team's certs endpoint
 * standing in for the edge. Every test is its own team: the JWKS cache one
 * test fills is never the next one's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono, type Context } from 'hono';
import { makeConfig, type AppEnv, type Env } from '../src/config';
import { migrate } from '../src/migrate';
import { verifyAccessToken, userFromAccess } from '../src/access';
import { toB64Url, utf8 } from '../src/util';
import { FREE_PHOTO_BYTES } from '../src/photos';
import { startApi, noNetwork, type Api } from './helpers/api';
import { sqliteEnv, insertUser } from './helpers/d1';

const AUD = 'my-aud-tag.access';
/** A team of the test's own, by name. */
const team = (name: string) => `${name}.cloudflareaccess.com`;
const CERTS = (of: string) => `https://${of}/cdn-cgi/access/certs`;

/** What an Access application says of a visitor who passed its login wall. */
const claimsOf = (of: string, over: Record<string, unknown> = {}) => ({
  iss: `https://${of}`,
  aud: AUD,
  email: 'Owner@Example.com',
  name: 'Evan',
  sub: 'sub-1',
  exp: 4_000_000_000, // years off: when the test runs does not matter
  ...over,
});

/** A signing key of a team's: its public half, as the certs publish it, and a signer of Access-style assertions. */
async function signer(kid = 'key-2026') {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  /** The assertion over `claims`, under a header naming `headerKid`. */
  const token = async (claims: Record<string, unknown>, headerKid: string | null = kid) => {
    const header = toB64Url(utf8(JSON.stringify({ alg: 'ES256', typ: 'JWT', ...(headerKid === null ? {} : { kid: headerKid }) })));
    const input = `${header}.${toB64Url(utf8(JSON.stringify(claims)))}`;
    const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, utf8(input)));
    return `${input}.${toB64Url(signature)}`;
  };
  return { jwk: { ...jwk, kid, alg: 'ES256', use: 'sig' }, token };
}

/** The team's certs endpoint, publishing `keys`. It notes every request made of it. */
function certs(keys: JsonWebKey[]) {
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      asked.push(String(input));
      return new Response(JSON.stringify({ keys }), { status: 200 });
    }),
  );
  return asked;
}

/** A migrated database with one account already: `u1`, owner@example.com. */
async function fresh(vars: Record<string, string | undefined> = {}) {
  const { env, close } = sqliteEnv(vars);
  await migrate(env);
  await insertUser(env, 'u1', 'owner@example.com');
  const users = async () => (await env.DB.prepare('SELECT id, email, name, avatar_url, provider, provider_sub FROM users ORDER BY rowid').all()).results;
  return { env, close, users };
}

/** The two functions behind routes of a tiny app — as attachUser and a handler see them — answered as `{ status, body }`. */
function appFor(env: Env) {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('config', makeConfig(c.env, 'https://item.place'));
    c.set('user', null);
    await next();
  });
  // a refusal is answered with what was thrown, rather than the status a route would give it
  const answer = async (c: Context<AppEnv>, read: () => Promise<unknown>) => {
    try {
      return c.json({ resolved: await read() });
    } catch (err) {
      return c.json({ refused: (err as Error).message });
    }
  };
  app.get('/claims', (c) => answer(c, () => verifyAccessToken(c, c.env)));
  app.get('/user', (c) => answer(c, () => userFromAccess(c, c.env)));
  /** The request's outcome: `{ resolved }` — the claims, or the user — or `{ refused }`, with what was thrown. */
  const call = async (path: '/claims' | '/user', assertion?: string) => {
    const res = await app.request(`https://item.place${path}`, { headers: assertion === undefined ? {} : { 'cf-access-jwt-assertion': assertion } }, env, {} as ExecutionContext);
    return (await res.json()) as { resolved?: unknown; refused?: string };
  };
  return call;
}

const REFUSED = { refused: expect.any(String) };

afterEach(() => vi.unstubAllGlobals());

describe('verifyAccessToken', () => {
  it('is null — and the certs are never asked — without an assertion, or without a team configured', async () => {
    const asked = certs([]);
    const configured = appFor((await fresh({ ACCESS_TEAM_DOMAIN: team('quiet'), ACCESS_AUD: AUD })).env);
    expect(await configured('/claims')).toEqual({ resolved: null });
    const unconfigured = appFor((await fresh()).env);
    expect(await unconfigured('/claims', 'anything.at.all')).toEqual({ resolved: null });
    expect(asked).toEqual([]);
  });

  it('verifies the assertion against the team’s certs, and hands back its claims', async () => {
    const of = team('acme');
    const key = await signer();
    const asked = certs([key.jwk]);
    const { env } = await fresh({ ACCESS_TEAM_DOMAIN: of, ACCESS_AUD: AUD });
    expect(await appFor(env)('/claims', await key.token(claimsOf(of)))).toEqual({ resolved: claimsOf(of) });
    expect(asked).toEqual([CERTS(of)]);
  });

  it('takes the team domain as configured — with its scheme, with a trailing slash', async () => {
    const of = team('schemed');
    const key = await signer();
    const asked = certs([key.jwk]);
    const { env } = await fresh({ ACCESS_TEAM_DOMAIN: `https://${of}/`, ACCESS_AUD: AUD });
    expect(await appFor(env)('/claims', await key.token(claimsOf(of)))).toEqual({ resolved: claimsOf(of) });
    expect(asked).toEqual([CERTS(of)]);
  });

  it('checks the audience only when one is configured', async () => {
    const elsewhere = team('elsewhere');
    const key = await signer();
    const forAnotherApp = claimsOf(elsewhere, { aud: 'someone-elses.access' });
    certs([key.jwk]);
    const strict = await fresh({ ACCESS_TEAM_DOMAIN: elsewhere, ACCESS_AUD: AUD });
    expect(await appFor(strict.env)('/claims', await key.token(forAnotherApp))).toEqual(REFUSED);
    const lenient = await fresh({ ACCESS_TEAM_DOMAIN: elsewhere });
    expect(await appFor(lenient.env)('/claims', await key.token(forAnotherApp))).toEqual({ resolved: forAnotherApp });
  });

  it('refuses an assertion that does not hold up — and claims nothing, whoever it names', async () => {
    const of = team('wary');
    const key = await signer();
    const cases: [string, string, JsonWebKey[]][] = [
      ['issued by another team', await (await signer()).token(claimsOf(team('impostor'))), [key.jwk]],
      ['expired', await key.token(claimsOf(of, { exp: 1 })), [key.jwk]],
      ['ten minutes past its expiry, beyond the clock’s leeway', await key.token(claimsOf(of, { exp: Math.floor(Date.now() / 1000) - 600 })), [key.jwk]],
      ['signed by a key the team does not publish', await (await signer('key-retired')).token(claimsOf(of)), [key.jwk]],
      ['not a JWT at all', 'not.a.token', [key.jwk]],
    ];
    for (const [what, token, keys] of cases) {
      certs(keys);
      const { env } = await fresh({ ACCESS_TEAM_DOMAIN: of, ACCESS_AUD: AUD });
      expect(await appFor(env)('/claims', token), what).toEqual(REFUSED);
    }
    // the signature itself, with a byte turned
    const tampered = team('tampered');
    certs([key.jwk]);
    const [h, p, s] = (await key.token(claimsOf(tampered))).split('.');
    const flipped = `${h}.${p}.${s.slice(0, -2)}${s.endsWith('AA') ? 'BB' : 'AA'}`;
    expect(await appFor((await fresh({ ACCESS_TEAM_DOMAIN: tampered, ACCESS_AUD: AUD })).env)('/claims', flipped)).toEqual(REFUSED);
  });
});

describe('userFromAccess', () => {
  const config = (of: string) => ({ ACCESS_TEAM_DOMAIN: of, ACCESS_AUD: AUD });

  it('is null when the request carries no Access token — and makes nobody', async () => {
    certs([]);
    const { env, close, users } = await fresh(config(team('nobody')));
    const call = appFor(env);
    expect(await call('/user')).toEqual({ resolved: null });
    expect(await call('/user', 'some-assertion')).toEqual(REFUSED); // a header alone is no account: it has to verify
    expect(await users()).toHaveLength(1); // …and nobody was made
    close();
  });

  it('is null for a policy that carried no email claim — and makes no account', async () => {
    const of = team('nameless');
    const key = await signer();
    certs([key.jwk]);
    const { env, close, users } = await fresh(config(of));
    expect(await appFor(env)('/user', await key.token(claimsOf(of, { email: '' })))).toEqual({ resolved: null });
    expect(await users()).toHaveLength(1);
    close();
  });

  it('is the account with that email, however the token spells it', async () => {
    const of = team('known');
    const key = await signer();
    certs([key.jwk]);
    const { env, close, users } = await fresh(config(of));
    expect(await appFor(env)('/user', await key.token(claimsOf(of)))).toEqual({
      resolved: { id: 'u1', email: 'owner@example.com', name: 'u1', avatar_url: '', provider: 'dev', photo_bytes_used: 0, photo_bytes_quota: FREE_PHOTO_BYTES },
    });
    expect(await users()).toHaveLength(1); // found, not made again
    close();
  });

  it('makes an account the first time somebody arrives — a passwordless one, named as the token says', async () => {
    const of = team('newcomer');
    const key = await signer();
    certs([key.jwk]);
    const { env, close, users } = await fresh(config(of));
    const { resolved } = await appFor(env)('/user', await key.token(claimsOf(of, { email: 'Ada@Example.com', name: 'Ada Lovelace', sub: 'access-sub-7' })));
    const made = resolved as { id: string };
    expect(made).toMatchObject({ id: expect.any(String), email: 'ada@example.com', name: 'Ada Lovelace', avatar_url: '', provider: 'dev', photo_bytes_used: 0, photo_bytes_quota: FREE_PHOTO_BYTES });
    expect(await users()).toEqual([
      { id: 'u1', email: 'owner@example.com', name: 'u1', avatar_url: '', provider: 'dev', provider_sub: 'owner@example.com' },
      { id: made.id, email: 'ada@example.com', name: 'Ada Lovelace', avatar_url: '', provider: 'dev', provider_sub: 'access:access-sub-7' }, // reuses the schema's passwordless identity class
    ]);
    close();
  });

  it('finds that account again on the next arrival — by its email, whatever else the token says', async () => {
    const of = team('returning');
    const key = await signer();
    certs([key.jwk]);
    const { env, close, users } = await fresh(config(of));
    const call = appFor(env);
    const arriving = { email: 'returning@example.com' };
    const first = ((await call('/user', await key.token(claimsOf(of, arriving)))).resolved as { id: string }).id;
    const again = (await call('/user', await key.token(claimsOf(of, { ...arriving, sub: 'another-sub', name: 'Somebody Else' })))).resolved as { id: string };
    expect(again.id).toBe(first);
    expect(await users()).toHaveLength(2); // one arrival made the account; the next only found it
    close();
  });

  it('names an account by the local part of its email, when the token gives no name', async () => {
    const of = team('plain');
    const key = await signer();
    certs([key.jwk]);
    const { env, close } = await fresh(config(of));
    const { name: _leftOut, ...nameless } = claimsOf(of, { email: 'newbie@example.com' });
    expect(nameless).not.toHaveProperty('name');
    const user = (await appFor(env)('/user', await key.token(nameless))).resolved as { name: string };
    expect(user.name).toBe('newbie');
    close();
  });
});

describe('Cloudflare Access behind the app', () => {
  let api: Api;
  afterEach(() => api?.close());

  /** The app configured for a team, whose certs publish `key`'s public half. */
  async function behindAccess(key: { jwk: JsonWebKey }, of: string) {
    api = await startApi({ ACCESS_TEAM_DOMAIN: of, ACCESS_AUD: AUD });
    certs([key.jwk]);
    return api;
  }

  it('signs a request in by its assertion alone — no session, and no sign-in route', async () => {
    const of = team('app-wide');
    const key = await signer();
    const { anon } = await behindAccess(key, of);
    const sent = { 'cf-access-jwt-assertion': await key.token(claimsOf(of, { email: 'staff@example.com', name: 'Staff' })) };
    const me = (await anon.json<{ user: Record<string, unknown> | null }>('/api/auth/me', { headers: sent })).user;
    expect(me).toMatchObject({ email: 'staff@example.com', name: 'Staff', photo_bytes_used: 0, photo_bytes_quota: FREE_PHOTO_BYTES });
    // and every signed-in route opens to it
    const made = await anon.fetch('/api/stores', { method: 'POST', headers: { 'content-type': 'application/json', ...sent }, body: JSON.stringify({ name: 'Staff Mart' }) });
    expect(made.status).toBe(201);
    const mine = await anon.json<{ stores: { name: string }[] }>('/api/stores/mine', { headers: sent });
    expect(mine.stores.map((s) => s.name)).toEqual(['Staff Mart']);
    // …while the same request without the assertion is nobody's
    expect((await anon.json<{ user: unknown }>('/api/auth/me')).user).toBeNull();
    expect((await anon.fetch('/api/stores/mine')).status).toBe(401);
  });

  it('is off unless a team is configured, however the request is headed', async () => {
    const asked = certs([]);
    noNetwork();
    api = await startApi();
    const res = await api.anon.fetch('/api/auth/me', { headers: { 'cf-access-jwt-assertion': 'some-assertion' } });
    expect(await res.json()).toMatchObject({ user: null });
    expect(asked).toEqual([]);
  });
});
