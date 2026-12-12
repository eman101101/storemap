/**
 * The edge cache for public payloads (src/cache.ts), over a Cache API of the
 * test's own — Node has none. It keeps what is put into it and notes every
 * address it is asked for, so a test can say what was cached, under which
 * origin, and what was dropped.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono, type Context } from 'hono';
import { makeConfig, type AppEnv, type Env } from '../src/config';
import { migrate } from '../src/migrate';
import { cachedJson, purgeStoreCache, purgeStoreSlug } from '../src/cache';
import { sqliteEnv, insertUser } from './helpers/d1';

/** The in-process app is asked on this origin. */
const OWN = 'http://map.example';
/** The origin an instance names in PUBLIC_BASE_URL — another one until a custom domain is set. */
const SITE = 'https://item.place';
const MAP = `${OWN}/api/public/stores/alices`;

/** A Cache API that keeps what is put into it, by the address it is asked for. */
function edge() {
  const kept = new Map<string, Response>();
  const asks: { op: 'match' | 'put' | 'delete'; at: string }[] = [];
  vi.stubGlobal('caches', {
    default: {
      match: async (req: Request) => {
        asks.push({ op: 'match', at: req.url });
        return kept.get(req.url)?.clone();
      },
      put: async (req: Request, res: Response) => {
        asks.push({ op: 'put', at: req.url });
        kept.set(req.url, res);
      },
      delete: async (req: Request) => {
        asks.push({ op: 'delete', at: req.url });
        return kept.delete(req.url);
      },
    },
  });
  return {
    kept,
    asks,
    deleted: () => asks.filter((a) => a.op === 'delete').map((a) => a.at),
    /** What the edge keeps under `at`: its status, headers and body, read once. */
    copy: async (at: string) => {
      const res = kept.get(at);
      return res ? { status: res.status, headers: [...res.headers], body: await res.text() } : null;
    },
  };
}

/** A migrated database with one store, `s1`, of slug `alices`. */
async function fresh(vars: Record<string, string | undefined> = {}) {
  const { env, close } = sqliteEnv(vars);
  await migrate(env);
  await insertUser(env, 'u1');
  await env.DB.prepare("INSERT INTO stores (id, owner_id, name, slug) VALUES ('s1', 'u1', 'Alice’s', 'alices')").run();
  return { env, close };
}

/** The module's functions behind a few routes of a tiny app, as the public and store routers use them. */
function appFor(env: Env) {
  /** What the runtime does with what a request leaves pending (ctx.waitUntil): it is kept, and awaited by the test. */
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException() {} } as unknown as ExecutionContext;
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('config', makeConfig(c.env, new URL(c.req.url).origin));
    c.set('user', null);
    await next();
  });
  /** How many times a payload has been built: a hit builds nothing. */
  let built = 0;
  const build = (c: Context) => {
    built += 1;
    const status = Number(c.req.query('status') ?? 200);
    const cache = c.req.query('cache');
    return Promise.resolve(new Response(`built #${built} of ${c.req.query('v') ?? ''}`, { status, headers: { 'content-type': 'text/plain', ...(cache ? { 'cache-control': cache } : {}) } }));
  };
  app.get('/map/:slug', (c) => cachedJson(c, `/api/public/stores/${c.req.param('slug')}`, () => build(c)));
  app.get('/page', (c) => cachedJson(c, '/api/public/stores/alices/products?cursor=abc', () => build(c), 60));
  app.post('/touch/:id', async (c) => {
    await purgeStoreCache(c, c.env, c.req.param('id'));
    return c.body(null, 204);
  });
  /** One request, its body read and the edge's put awaited: the answer as a shopper gets it. */
  const call = async (path: string, { method = 'GET', origin = OWN }: { method?: string; origin?: string } = {}) => {
    const res = await app.request(`${origin}${path}`, { method }, env, ctx);
    const body = await res.text();
    await Promise.all(pending.splice(0)); // the put finishes after the response, as it does at the edge
    return { status: res.status, body, headers: res.headers };
  };
  return { call, built: () => built };
}

/** The context of a request to the app, after it has been answered — for a function called outside a route. */
async function contextFor(env: Env): Promise<Context<AppEnv>> {
  let seen: Context<AppEnv> | undefined;
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('config', makeConfig(c.env, OWN));
    c.set('user', null);
    await next();
  });
  app.all('*', (c) => {
    seen = c;
    return c.body(null);
  });
  await app.request(`${OWN}/api/stores/s1`, {}, env, { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext);
  return seen!;
}

afterEach(() => vi.unstubAllGlobals());

describe('cachedJson', () => {
  it('on a miss, builds the payload, says so, and hands the edge a copy under the address asked for', async () => {
    const cache = edge();
    const { env, close } = await fresh();
    const app = appFor(env);
    const first = await app.call('/map/alices?v=one');
    expect(first).toMatchObject({ status: 200, body: 'built #1 of one' });
    expect(first.headers.get('x-cache')).toBe('MISS');
    expect(first.headers.get('cache-control')).toBe('public, max-age=0, s-maxage=300');
    expect(first.headers.get('content-type')).toBe('text/plain'); // the builder's own headers stay
    expect(cache.asks).toEqual([{ op: 'match', at: MAP }, { op: 'put', at: MAP }]);
    // the copy the edge keeps is the same answer, headers and all
    const copy = (await cache.copy(MAP))!;
    expect(copy).toMatchObject({ status: 200, body: 'built #1 of one' });
    expect(Object.fromEntries(copy.headers)).toMatchObject({ 'x-cache': 'MISS', 'cache-control': 'public, max-age=0, s-maxage=300', 'content-type': 'text/plain' });
    close();
  });

  it('on a hit, answers from the edge — X-Cache: HIT — and builds nothing', async () => {
    edge();
    const { env, close } = await fresh();
    const app = appFor(env);
    await app.call('/map/alices?v=one');
    const again = await app.call('/map/alices?v=two'); // whatever this request would have built
    expect(again).toMatchObject({ status: 200, body: 'built #1 of one' });
    expect(again.headers.get('x-cache')).toBe('HIT');
    expect(again.headers.get('cache-control')).toBe('public, max-age=0, s-maxage=300');
    expect(app.built()).toBe(1); // D1 sees cache misses only
    close();
  });

  it('keeps each payload under its own path, on the origin the request came to', async () => {
    const cache = edge();
    const { env, close } = await fresh();
    const app = appFor(env);
    await app.call('/map/alices');
    await app.call('/map/bobs');
    expect([...cache.kept.keys()].sort()).toEqual([`${OWN}/api/public/stores/alices`, `${OWN}/api/public/stores/bobs`]);
    await app.call('/map/alices', { origin: SITE });
    expect(cache.asks.at(-1)).toEqual({ op: 'put', at: `${SITE}/api/public/stores/alices` }); // another origin: another copy, not this one
    close();
  });

  it('keeps a payload for as long as it is told: a page that cannot be purged is kept a minute, the map five', async () => {
    edge();
    const { env, close } = await fresh();
    const app = appFor(env);
    expect((await app.call('/page')).headers.get('cache-control')).toBe('public, max-age=0, s-maxage=60');
    expect((await app.call('/map/alices')).headers.get('cache-control')).toBe('public, max-age=0, s-maxage=300');
    close();
  });

  it('says the edge may keep a 200, whatever the builder said about caching', async () => {
    edge();
    const { env, close } = await fresh();
    const app = appFor(env);
    expect((await app.call('/map/alices?cache=no-store')).headers.get('cache-control')).toBe('public, max-age=0, s-maxage=300');
    close();
  });

  it('answers what is not a 200 as it was built — nothing of the cache on it, and nothing kept', async () => {
    const cache = edge();
    const { env, close } = await fresh();
    const app = appFor(env);
    // 404: no such store. 409: a cursor from before an edit, which asks not to be stored. 500: a fault.
    for (const status of [404, 409, 500]) {
      const res = await app.call(`/map/alices?status=${status}&cache=no-store`);
      expect(res.status, String(status)).toBe(status);
      expect(res.body, String(status)).toMatch(/^built #\d+ of $/);
      expect(res.headers.get('x-cache'), String(status)).toBeNull();
      expect(res.headers.get('cache-control'), String(status)).toBe('no-store'); // its own, untouched
    }
    expect(cache.asks.filter((a) => a.op === 'put')).toEqual([]);
    expect(cache.kept.size).toBe(0);
    // nothing was kept, so nothing is a hit: the next request builds again
    const last = await app.call('/map/alices');
    expect(last.headers.get('x-cache')).toBe('MISS');
    expect(last.body).toBe('built #4 of ');
    close();
  });
});

describe('purgeStoreCache', () => {
  it('drops the store’s cached payload, by its slug — the next request is a miss again', async () => {
    const cache = edge();
    const { env, close } = await fresh();
    const app = appFor(env);
    await app.call('/map/alices');
    expect((await app.call('/map/alices')).headers.get('x-cache')).toBe('HIT');
    expect((await app.call('/touch/s1', { method: 'POST' })).status).toBe(204);
    expect(cache.deleted()).toEqual([MAP]);
    const after = await app.call('/map/alices');
    expect(after.headers.get('x-cache')).toBe('MISS');
    expect(app.built()).toBe(2); // built afresh: the edit is what shoppers see now
    close();
  });

  it('purges under the configured public origin as well as the request’s own', async () => {
    const cache = edge();
    const { env, close } = await fresh({ PUBLIC_BASE_URL: `${SITE}/` }); // a trailing slash is not a different origin
    const app = appFor(env);
    await app.call('/map/alices');
    await app.call('/map/alices', { origin: SITE });
    expect(cache.kept.size).toBe(2);
    await app.call('/touch/s1', { method: 'POST' });
    expect([...cache.deleted()].sort()).toEqual([MAP, `${SITE}/api/public/stores/alices`]); // sorted: http before https
    close();
  });

  it('when the two origins are one, asks for that one address once', async () => {
    const cache = edge();
    const { env, close } = await fresh({ PUBLIC_BASE_URL: OWN });
    await (await appFor(env)).call('/touch/s1', { method: 'POST' });
    expect(cache.deleted()).toEqual([MAP]);
    close();
  });

  it('is nothing to do for a store that is not there — and for an id that is nothing at all', async () => {
    const cache = edge();
    const { env, close } = await fresh();
    const app = appFor(env);
    const c = await contextFor(env);
    for (const id of ['no-such-store', 'undefined', 'null', '42']) {
      expect((await app.call(`/touch/${id}`, { method: 'POST' })).status, id).toBe(204);
    }
    // …or handed over without a route to read it from
    for (const id of [undefined, null, 0, {}, '']) await expect(purgeStoreCache(c, env, id), String(id)).resolves.toBeUndefined();
    expect(cache.asks).toEqual([]);
    close();
  });

  it('never fails the edit that set it off: a database that cannot be asked is shrugged off', async () => {
    const cache = edge();
    const { env, close } = await fresh();
    const c = await contextFor(env);
    const broken = {
      ...env,
      DB: {
        prepare() {
          throw new Error('D1 is down');
        },
      },
    } as unknown as Env;
    await expect(purgeStoreCache(c, broken, 's1')).resolves.toBeUndefined();
    expect(cache.asks).toEqual([]);
    close();
  });
});

describe('purgeStoreSlug', () => {
  it('drops the cached map of that slug — and needs no database to, so it works once the store row is gone', async () => {
    const cache = edge();
    const { env, close } = await fresh();
    const app = appFor(env);
    await app.call('/map/alices');
    // a request whose database cannot be asked at all — the row lookup inside purgeStoreCache would find nothing there
    const gone = {
      ...env,
      DB: {
        prepare() {
          throw new Error('D1 is down');
        },
      },
    } as unknown as Env;
    await purgeStoreSlug(await contextFor(gone), 'alices');
    expect(cache.deleted()).toEqual([MAP]);
    expect((await app.call('/map/alices')).headers.get('x-cache')).toBe('MISS');
    close();
  });

  it('drops the copies under both origins, the configured public origin included', async () => {
    const cache = edge();
    const { env, close } = await fresh({ PUBLIC_BASE_URL: SITE });
    await purgeStoreSlug(await contextFor(env), 'alices');
    expect([...cache.deleted()].sort()).toEqual([MAP, `${SITE}/api/public/stores/alices`]); // sorted: http before https
    close();
  });

  it('drops the slug exactly as given: the cache matches whole addresses', async () => {
    const cache = edge();
    const { env, close } = await fresh();
    const app = appFor(env);
    await app.call('/map/alices');
    await app.call('/map/alices-2'); // a store whose slug begins with the first one's
    await purgeStoreSlug(await contextFor(env), 'alices');
    expect(cache.deleted()).toEqual([MAP]);
    expect((await app.call('/map/alices-2')).headers.get('x-cache')).toBe('HIT'); // its copy was never asked for
    close();
  });

  it('is best-effort: an edge that cannot be asked fails nothing', async () => {
    const { env, close } = await fresh();
    const c = await contextFor(env);
    vi.stubGlobal('caches', {
      default: {
        delete: async () => {
          throw new Error('cache is down');
        },
      },
    });
    await expect(purgeStoreSlug(c, 'alices')).resolves.toBeUndefined();
    vi.stubGlobal('caches', undefined); // no Cache API at all
    await expect(purgeStoreSlug(c, 'alices')).resolves.toBeUndefined();
    close();
  });
});
