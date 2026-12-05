/**
 * Rate limiting on the runtime the Worker deploys to. The counters are the
 * platform's — the Rate Limiting bindings of wrangler.jsonc — not the Worker's
 * memory, which is what lets a limit hold across the isolates serving it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type TestServer } from '../harness';

let server: TestServer;

/** A search of a store that does not exist: the limiter, then a 404 — nothing else runs. */
const search = (ip: string) =>
  server.fetch('/api/public/stores/no-such-store/search?q=x', { headers: { 'cf-connecting-ip': ip } });

/** The binding's window, as the local runtime keeps it: the wall-clock minute. */
const windowOf = (at = Date.now()) => Math.floor(at / 60_000);

/** Waits when the minute is about to turn: a burst that straddles the turn is counted in two windows. */
async function clearOfTheTurn(): Promise<void> {
  const left = 60_000 - (Date.now() % 60_000);
  if (left < 20_000) await new Promise((resolve) => setTimeout(resolve, left + 500));
}

beforeAll(async () => {
  server = await startServer();
}, 120_000);
afterAll(async () => { await server?.close(); });

describe('rate limiting', () => {
  it('runs on the bindings wrangler.jsonc declares', () => {
    for (const name of ['RL_API', 'RL_SIGNIN', 'RL_SEARCH', 'RL_IMAGE', 'RL_STRICT'] as const) {
      expect(server.env[name], name).toBeDefined();
      expect(typeof server.env[name]?.limit, `${name}.limit`).toBe('function');
    }
  });

  it('cuts an address off at its limit, and leaves another address alone', async () => {
    // the counters outlive the test: an address of this test's own
    const ip = '203.0.113.21';
    await clearOfTheTurn();
    const started = windowOf();
    const responses: Response[] = [];
    // 120 is the limit: one request more than that
    for (let i = 0; i < 121; i += 1) responses.push(await search(ip));
    expect(windowOf(), 'the minute turned under the burst').toBe(started);
    expect(responses.map((r) => r.status)).toEqual([...Array.from({ length: 120 }, () => 404), 429]);

    const slowed = responses[120]!;
    // the binding says nothing of when its window ends: the whole window is asked for
    expect(slowed.headers.get('retry-after')).toBe('60');
    expect(await slowed.json()).toEqual({ error: 'Too many requests' });
    // …and the address stays cut off: it is a window, not one refusal
    expect((await search(ip)).status).toBe(429);
    // somebody else is not affected
    expect((await search('203.0.113.22')).status).toBe(404);
    // those requests were counted by the binding, where the binding can show them
    expect(await server.env.RL_SEARCH!.limit({ key: ip })).toEqual({ success: false });
    expect(await server.env.RL_SEARCH!.limit({ key: '203.0.113.22' })).toEqual({ success: true });
  }, 90_000);

  it("counts where the Worker's memory is not: an address used up from outside the Worker is refused at once", async () => {
    const ip = '203.0.113.23';
    await clearOfTheTurn();
    const started = windowOf();
    // the binding called from outside the request path, as another isolate calling it would be
    const limit = server.env.RL_SEARCH!.limit.bind(server.env.RL_SEARCH);
    for (let i = 0; i < 120; i += 1) expect(await limit({ key: ip })).toEqual({ success: true });
    expect(await limit({ key: ip })).toEqual({ success: false });
    expect(windowOf(), 'the minute turned under the burst').toBe(started);
    // the Worker has never been asked for this address, and refuses it on the first request
    const res = await search(ip);
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('60');
  }, 90_000);
});
