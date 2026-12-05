/**
 * Rate limiting: the limiters of the routes against the bindings they run on
 * (wrangler.jsonc `ratelimits`), and what a limiter does with its binding.
 * Without one it counts in memory, by the same max/windowMs — so the two must
 * agree, and the first block is where they are checked against each other.
 */
// @ts-expect-error — Node's module types are not in the worker's tsconfig; tests run under Node
import { createRequire } from 'node:module';
// @ts-expect-error — Node's fs types are not in the worker's tsconfig; tests run under Node
import fs from 'node:fs';
// @ts-expect-error — Node's path types are not in the worker's tsconfig; tests run under Node
import path from 'node:path';
// @ts-expect-error — Node's url types are not in the worker's tsconfig; tests run under Node
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { noNetwork, startApi, type Api } from './helpers/api';

const WORKER = fileURLToPath(new URL('../', (import.meta as { url: string }).url)); // worker/ — this file is in worker/test/
// wrangler is the Worker package's own dev dependency; resolve it from there
const wrangler = createRequire(path.join(WORKER, 'package.json'))('wrangler') as {
  unstable_readConfig(options: { config: string }, extra: { hideWarnings: boolean }): { ratelimits: Binding[] };
};

interface Binding {
  name: string;
  namespace_id: string;
  simple: { limit: number; period: number };
}

/** The rate limit bindings wrangler.jsonc declares, by binding name. */
function bindings(): Map<string, Binding> {
  const config = wrangler.unstable_readConfig({ config: path.join(WORKER, '..', 'wrangler.jsonc') }, { hideWarnings: true });
  return new Map(config.ratelimits.map((b) => [b.name, b]));
}

/** One `rateLimit({ … })` of a route source, as it is written. */
interface Limiter {
  where: string; // the file it is in
  binding?: string;
  max?: number;
  windowMs: number;
}

const number = (written?: string) => (written === undefined ? undefined : Number(written.replace(/_/g, '')));

/** Every limiter of the routes, read from the source as text: the numbers as they are written. */
function limiters(): Limiter[] {
  const dir = path.join(WORKER, 'src', 'routes');
  return (fs.readdirSync(dir) as string[])
    .filter((file) => file.endsWith('.ts'))
    .flatMap((file) => {
      const source = fs.readFileSync(path.join(dir, file), 'utf8');
      const calls = [...source.matchAll(/rateLimit\(\{([^}]*)\}\)/g)];
      // a call this cannot read must fail here, not slip by unseen
      expect(calls.length, file).toBe(source.split('rateLimit(').length - 1);
      return calls.map(([, args]) => ({
        where: file,
        binding: args.match(/\bbinding:\s*'([^']+)'/)?.[1],
        max: number(args.match(/\bmax:\s*([\d_]+)/)?.[1]),
        windowMs: number(args.match(/\bwindowMs:\s*([\d_]+)/)?.[1]) ?? 60_000, // rateLimit's default
      }));
    });
}

describe('the limiters and their bindings', () => {
  it("agree: a limiter's max and windowMs are the limit and period of the binding it names", () => {
    const defined = limiters();
    const byName = bindings();
    expect(defined.length).toBeGreaterThan(0);
    for (const { where, binding, max, windowMs } of defined) {
      const binding_ = byName.get(String(binding));
      expect(binding_, `${where}: rateLimit({ binding: '${binding}' }) names no binding of wrangler.jsonc`).toBeDefined();
      expect(max, `${where}: max, against ${binding}`).toBe(binding_!.simple.limit);
      expect(windowMs, `${where}: windowMs, against ${binding}`).toBe(binding_!.simple.period * 1000);
    }
  });

  it('leave no binding of wrangler.jsonc without a limiter', () => {
    const named = new Set(limiters().map((l) => l.binding));
    expect([...named].sort()).toEqual([...bindings().keys()].sort());
  });

  it('give every binding a namespace of its own: a namespace shares its counters', () => {
    const ids = [...bindings().values()].map((b) => b.namespace_id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('a limiter with its binding', () => {
  let api: Api;
  let limit: Mock<RateLimit['limit']>;
  /** A search of a store that does not exist: the limiter, then a 404 and nothing else. */
  const search = (headers: Record<string, string> = {}) =>
    api.anon.fetch('/api/public/stores/no-such-store/search?q=x', { headers });

  beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    noNetwork();
    api = await startApi();
    limit = vi.fn<RateLimit['limit']>();
    limit.mockResolvedValue({ success: true });
    api.env.RL_SEARCH = { limit };
  });
  afterEach(() => {
    api.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is asked first, with the address the request came from as the key', async () => {
    expect((await search({ 'cf-connecting-ip': '203.0.113.1' })).status).toBe(404);
    expect((await search({ 'x-forwarded-for': '198.51.100.2, 10.0.0.1' })).status).toBe(404);
    expect((await search()).status).toBe(404);
    expect(limit.mock.calls).toEqual([[{ key: '203.0.113.1' }], [{ key: '198.51.100.2' }], [{ key: 'unknown' }]]);
  });

  it('is the one that decides: nothing is counted beside it', async () => {
    // 130 from one address — past the 120 the limiter is written with — and all allowed
    for (let i = 0; i < 130; i += 1) expect((await search({ 'cf-connecting-ip': '203.0.113.3' })).status).toBe(404);
    expect(limit).toHaveBeenCalledTimes(130);
  });

  it('answers 429 when the binding refuses, before the route runs', async () => {
    // a request allowed first: what follows is the refused one's own round trips
    expect((await search({ 'cf-connecting-ip': '203.0.113.4' })).status).toBe(404);
    const sqlBefore = api.sql.length;
    limit.mockResolvedValueOnce({ success: false });
    const res = await search({ 'cf-connecting-ip': '203.0.113.4' });
    expect(res.status).toBe(429);
    // the binding says nothing of when the window ends: the whole window is asked for
    expect(res.headers.get('retry-after')).toBe('60');
    expect(await res.json()).toEqual({ error: 'Too many requests' });
    expect(api.sql).toHaveLength(sqlBefore); // the route never ran
  });

  it('counts in memory when the config gives it no binding, as before', async () => {
    // another binding is no use to it: it is looked up by its own name
    api.env.RL_SEARCH = undefined;
    api.env.RL_SIGNIN = { limit };
    const ip = { 'cf-connecting-ip': '203.0.113.5' };
    for (let i = 0; i < 120; i += 1) expect((await search(ip)).status).toBe(404);
    const slowed = await search(ip);
    expect(slowed.status).toBe(429);
    expect(slowed.headers.get('retry-after')).toMatch(/^[1-9]\d?$/); // what is left of the window: a second to a minute
    expect(limit).not.toHaveBeenCalled();
  });

  it('is a fault, not a free pass, when the binding itself fails', async () => {
    expect((await search({ 'cf-connecting-ip': '203.0.113.6' })).status).toBe(404);
    const sqlBefore = api.sql.length;
    limit.mockRejectedValueOnce(new Error('the binding is down'));
    expect((await search({ 'cf-connecting-ip': '203.0.113.6' })).status).toBe(500);
    expect(api.sql).toHaveLength(sqlBefore); // the route never ran
  });
});
