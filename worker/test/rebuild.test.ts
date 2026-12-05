/**
 * An example store being laid out again (a new layout has just shipped) must
 * never be read half-done. The rows read between the old ones going and the new
 * ones landing are an empty store — and after a deploy the edge cache served
 * exactly that for five minutes ("0 items", no map). These pin what prevents
 * it: a flag that goes up before anything is deleted and comes down only once
 * the store is whole, one build at a time, and an API that waits on the flag
 * instead of reading.
 *
 * And the seeder must only ever touch its own stores: a slug it retires, or
 * one it seeds, may by now be held by a customer's store, which must come
 * through a boot exactly as its owner left it — not deleted, not rebuilt
 * over, not filled in.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { Hono } from 'hono';
import { seedDemoMaps, storeIsBuilding, waitForBuild } from '../src/seed';
import { walmartSpec } from '../scripts/demo-specs.mjs';
import publicRoutes from '../src/routes/public';
import type { Env } from '../src/config';
// @ts-expect-error — Node's sqlite types are not in the worker's tsconfig; the test runs under Node
import { DatabaseSync } from 'node:sqlite';

const WM = 'walmart-example';
const BUILDING = `seed:building:${WM}`;
const LAYOUT = `seed:layout:${WM}`;
const MINUTE = 60_000;

interface Call {
  sql: string;
  params: unknown[];
  /** the batch the statement ran in (a lone statement gets a number of its own) */
  batch: number;
}
type Result = { success: boolean; meta: { changes: number }; results: unknown[] };

/** The Walmart store as the seeder finds it: laid out under `version`, with a build on record started `since`. */
const laidOut = (version: string, since?: number) => ({
  settings: { [LAYOUT]: version, ...(since != null ? { [BUILDING]: String(since) } : {}) },
  shelves: 112,
  owned: walmartSpec().locations.length,
});

/** The retirement lookup is real SQL, so it answers from real SQLite: an
 *  in-memory database holding just the two tables it joins. */
const real = new DatabaseSync(':memory:');
real.exec(`
  CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL, provider TEXT NOT NULL);
  CREATE TABLE stores (id TEXT PRIMARY KEY, slug TEXT NOT NULL, owner_id TEXT NOT NULL);
`);

/**
 * A D1 that keeps `app_settings`, stores and floors as real tables, answers the
 * seeder's counts from `state`, and records every statement with the batch it
 * ran in. The Walmart store is already there when `state` says it has shelves
 * (as the live one is) or names its owner; the other two examples are seeded
 * for the first time during the run.
 */
function fakeD1(state: {
  settings: Record<string, string>;
  shelves: number;
  owned: number;
  /** the Walmart store's listing, as its row has it (none: a store not seeded yet) */
  listing?: Record<string, { name: string; address: string; description: string; hours: string }>;
  /** who owns the store (the demo's own account unless said) */
  ownerId?: string;
  /** the floor's size as the store has it (the spec's own unless said) */
  size?: [number, number];
  /** a store an earlier seed left under a slug this seeder no longer carries, and who owns it now */
  old?: { slug: string; owner: { id: string; email: string; provider: string } };
}) {
  const settings = { ...state.settings };
  const listing = { ...(state.listing ?? {}) };
  // the Walmart store is already there while it has shelves (as the live one
  // has), or whenever its owner is named — a claimed store may stand empty
  const present = state.shelves > 0 || state.ownerId !== undefined;
  const slugOfStore: Record<string, string> = present ? { 'store-w': WM } : {};
  const slugOfFloor: Record<string, string> = present ? { 'floor-w': WM } : {};
  const shelves: Record<string, number> = { [WM]: state.shelves };
  const calls: Call[] = [];
  /** the store rows removed, as the DELETEs name them */
  const deleted: string[] = [];
  let batch = 0;

  // the retirement lookup reads real tables: just the two it joins, holding
  // the one store `state` says was left over
  real.exec('DELETE FROM users; DELETE FROM stores;');
  if (state.old) {
    real.prepare('INSERT INTO users VALUES (?, ?, ?)').run(state.old.owner.id, state.old.owner.email, state.old.owner.provider);
    real.prepare('INSERT INTO stores VALUES (?, ?, ?)').run('store-old', state.old.slug, state.old.owner.id);
  }

  const exec = async ({ sql, params }: Call): Promise<Result> => {
    const ok = (results: unknown[] = [], changes = 1): Result => ({ success: true, meta: { changes }, results });
    const floor = slugOfFloor[String(params[0])];
    if (sql.startsWith('SELECT id FROM users WHERE email')) return ok([{ id: 'owner' }], 0);
    if (sql.startsWith('SELECT id FROM stores WHERE slug')) {
      const hit = Object.entries(slugOfStore).find(([, slug]) => slug === params[0]);
      // a store left over from an earlier seed is as findable by slug as any other
      if (!hit && state.old?.slug === params[0]) return ok([{ id: 'store-old' }], 0);
      return ok(hit ? [{ id: hit[0] }] : [], 0);
    }
    // the retirement lookup is real SQL, so it answers from real SQLite
    if (sql.startsWith('SELECT s.id AS id FROM stores s JOIN users')) {
      return ok(real.prepare(sql).all(...(params as string[])) as unknown[], 0);
    }
    // the rows, floor and owner a store already has (none for a store not seeded yet)
    if (sql.startsWith('SELECT s.id AS store_id')) {
      const known = Object.values(slugOfFloor).includes(String(params[0]));
      const [w, h] = state.size ?? [96, 62];
      return ok(known ? [{ store_id: 'store-w', floor_id: 'floor-w', owner_id: state.ownerId ?? 'owner', w, h }] : [], 0);
    }
    if (sql.startsWith('SELECT id FROM floors WHERE store_id')) {
      const slug = slugOfStore[String(params[0])];
      const hit = Object.entries(slugOfFloor).find(([, s]) => s === slug);
      return ok(hit ? [{ id: hit[0] }] : [], 0);
    }
    if (sql.startsWith('SELECT COUNT(*) AS n FROM map_elements')) return ok([{ n: shelves[floor] ?? 0 }], 0);
    if (sql.startsWith('SELECT COUNT(*) AS n FROM product_locations')) return ok([{ n: floor === WM ? state.owned : 0 }], 0);
    if (sql.startsWith('SELECT value FROM app_settings WHERE key')) {
      const value = settings[String(params[0])];
      return ok(value === undefined ? [] : [{ value }], 0);
    }
    if (sql.includes('ON CONFLICT(key) DO NOTHING')) {
      const key = String(params[0]);
      if (key in settings) return ok([], 0); // someone holds it
      settings[key] = String(params[1]);
      return ok();
    }
    if (sql.startsWith('UPDATE app_settings SET value = ? WHERE key = ? AND value = ?')) {
      const key = String(params[1]);
      if (settings[key] !== String(params[2])) return ok([], 0); // taken over under us
      settings[key] = String(params[0]);
      return ok();
    }
    if (sql.startsWith('INSERT INTO app_settings')) {
      settings[String(params[0])] = String(params[1]);
      return ok();
    }
    if (sql.startsWith('DELETE FROM app_settings WHERE key')) {
      delete settings[String(params[0])];
      return ok();
    }
    if (sql.startsWith('SELECT name, address, description, hours FROM stores WHERE id')) {
      const row = listing[String(params[0])];
      return ok(row ? [row] : [], 0);
    }
    if (sql.startsWith('UPDATE stores SET name = ?, address = ?, description = ?, hours = ? WHERE id = ?')) {
      listing[String(params[4])] = { name: String(params[0]), address: String(params[1]), description: String(params[2]), hours: String(params[3]) };
      return ok();
    }
    if (sql.startsWith('INSERT INTO stores')) {
      slugOfStore[String(params[0])] = String(params[3]);
      return ok();
    }
    if (sql.startsWith('INSERT INTO floors')) {
      slugOfFloor[String(params[0])] = slugOfStore[String(params[1])];
      return ok();
    }
    if (sql.startsWith('DELETE FROM map_elements WHERE floor_id')) {
      shelves[floor] = 0;
      return ok();
    }
    if (sql.startsWith('DELETE FROM stores WHERE id')) {
      deleted.push(String(params[0]));
      return ok();
    }
    if (sql.startsWith('INSERT INTO map_elements')) {
      if (params[2] === 'shelf') shelves[floor] = (shelves[floor] ?? 0) + 1;
      return ok();
    }
    // the public payload's reads
    if (sql.startsWith('SELECT * FROM stores WHERE slug')) return ok([{ id: 'store-w', slug: params[0], name: 'Walmart Example', is_public: 1 }], 0);
    if (sql.startsWith('SELECT id, name, level, width_m, height_m, background_url FROM floors')) {
      return ok(floor ? [{ id: 'floor-w', name: 'Main', level: 0, width_m: 96, height_m: 62, background_url: '' }] : [], 0);
    }
    if (sql.startsWith('SELECT')) return ok([], 0);
    return ok();
  };

  const prepare = (sql: string, params: unknown[] = []) => {
    const call: Call = { sql, params, batch: 0 };
    const run = async () => {
      call.batch = ++batch;
      calls.push(call);
      return exec(call);
    };
    return {
      call,
      bind: (...bound: unknown[]) => prepare(sql, bound),
      first: async () => ((await run()).results[0] as Record<string, unknown>) ?? null,
      run,
      all: async () => run(),
    };
  };
  const DB = {
    prepare,
    batch: async (prepared: ReturnType<typeof prepare>[]) => {
      const n = ++batch;
      const out: Result[] = [];
      for (const p of prepared) {
        p.call.batch = n;
        calls.push(p.call);
        out.push(await exec(p.call));
      }
      return out;
    },
  };
  return { env: { DB } as unknown as Env, calls, settings, listing, deleted };
}

const firstIndex = (calls: Call[], pred: (c: Call) => boolean) => calls.findIndex(pred);
/** A statement bound to the Walmart store's own floor or store row. */
const walmart = (c: Call) => c.params.includes('floor-w') || c.params.includes('store-w');

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('rebuilding an example store', () => {
  it('raises its flag before the old rows go, and lowers it only once the new ones are all in', async () => {
    const { env, calls, settings } = fakeD1(laidOut('2')); // laid out by the previous version
    await seedDemoMaps(env);
    const flagUp = firstIndex(calls, (c) => c.sql.includes('ON CONFLICT(key) DO NOTHING') && c.params[0] === BUILDING);
    const firstDelete = firstIndex(calls, (c) => c.sql.startsWith('DELETE') && walmart(c));
    const lastWrite = calls.length - 1 - [...calls].reverse().findIndex((c) => c.sql.startsWith('INSERT') && walmart(c));
    const flagDown = firstIndex(calls, (c) => c.sql.startsWith('DELETE FROM app_settings WHERE key') && c.params[0] === BUILDING);
    const recorded = firstIndex(calls, (c) => c.sql.startsWith('INSERT INTO app_settings') && c.params[0] === LAYOUT && c.params[1] === '3');
    expect(flagUp).toBeGreaterThanOrEqual(0);
    expect(firstDelete).toBeGreaterThan(flagUp);
    expect(lastWrite).toBeGreaterThan(firstDelete);
    expect(flagDown).toBeGreaterThan(lastWrite);
    expect(calls[recorded]!.batch).toBe(calls[flagDown]!.batch); // "laid out" and "free to read" land together
    expect(settings[BUILDING]).toBeUndefined();
    expect(settings[LAYOUT]).toBe('3');
  });

  it('is left to the request that started it — two rebuilds must not interleave', async () => {
    const { env, calls, settings } = fakeD1(laidOut('2', Date.now()));
    const before = settings[BUILDING];
    await seedDemoMaps(env);
    expect(calls.some((c) => c.sql.startsWith('DELETE') && walmart(c))).toBe(false);
    expect(calls.some((c) => c.sql.startsWith('INSERT INTO map_elements') && walmart(c))).toBe(false);
    expect(settings[BUILDING]).toBe(before);
  });

  it('is taken over when the request that started it died', async () => {
    const { env, calls, settings } = fakeD1(laidOut('2', Date.now() - 6 * MINUTE));
    await seedDemoMaps(env);
    expect(calls.some((c) => c.sql.startsWith('DELETE') && walmart(c))).toBe(true);
    expect(settings[BUILDING]).toBeUndefined();
  });

  it('holds shoppers off a store being seeded for the first time too', async () => {
    const { env, calls, settings } = fakeD1({ settings: {}, shelves: 0, owned: 0 });
    await seedDemoMaps(env);
    const flagUp = firstIndex(calls, (c) => c.sql.includes('ON CONFLICT(key) DO NOTHING') && c.params[0] === BUILDING);
    const firstWrite = firstIndex(calls, (c) => c.sql.startsWith('INSERT INTO stores') && c.params[3] === WM);
    expect(flagUp).toBeGreaterThanOrEqual(0);
    expect(firstWrite).toBeGreaterThan(flagUp); // the store row itself appears only under the flag
    expect(settings[BUILDING]).toBeUndefined();
    expect(settings[LAYOUT]).toBe('3');
  });
});

describe("a store's listing following its spec", () => {
  const spec = walmartSpec();
  const OLD = { name: 'An Earlier Name', address: '1 Old Road', description: 'As first described', hours: '9–5' };
  const ofSpec = () => ({ name: spec.name, address: spec.address, description: spec.description, hours: spec.hours });

  it("reaches a store that is present and whole — a renamed example takes its spec's name, address and all", async () => {
    const { env, listing } = fakeD1({ ...laidOut('3'), listing: { 'store-w': OLD } });
    await seedDemoMaps(env);
    expect(listing['store-w']).toEqual(ofSpec());
  });

  it("reaches a store being rebuilt too", async () => {
    const { env, listing } = fakeD1({ ...laidOut('2'), listing: { 'store-w': OLD } });
    await seedDemoMaps(env);
    expect(listing['store-w']).toEqual(ofSpec());
  });

  it('writes nothing while the listing already agrees', async () => {
    const { env, calls } = fakeD1({ ...laidOut('3'), listing: { 'store-w': ofSpec() } });
    await seedDemoMaps(env);
    expect(calls.some((c) => c.sql.startsWith('UPDATE stores SET name'))).toBe(false);
  });

  it("leaves a claimed store's listing to its owner", async () => {
    const { env, listing } = fakeD1({ ...laidOut('3'), listing: { 'store-w': OLD }, ownerId: 'someone-else' });
    await seedDemoMaps(env);
    expect(listing['store-w']).toEqual(OLD);
  });
});

describe('a slug this seeder no longer carries', () => {
  const demo = { id: 'u-demo', email: 'annex@storemap.demo', provider: 'dev' };

  it('is retired while a demo account still owns the store', async () => {
    const { env, deleted } = fakeD1({ ...laidOut('3'), old: { slug: 'harbor-warehouse', owner: demo } });
    await seedDemoMaps(env);
    expect(deleted).toContain('store-old');
  });

  it("is left to whoever has since taken it for a store of their own", async () => {
    const customers = [
      { id: 'u-1', email: 'evan@example.com', provider: 'hanko' },
      { id: 'u-2', email: 'evan@example.com', provider: 'dev' }, // a row made by the seeder's own tooling, not a demo address
      { id: 'u-3', email: 'annex@storemap.demo', provider: 'hanko' }, // that address, but not a demo account
    ];
    for (const owner of customers) {
      const { env, deleted } = fakeD1({ ...laidOut('3'), old: { slug: 'maple-corner', owner } });
      await seedDemoMaps(env);
      expect(deleted, `${owner.provider} / ${owner.email}`).not.toContain('store-old');
    }
  });
});

describe('a slug that belongs to an example, held by another account', () => {
  /** every write the seeder made to the Walmart store's own rows */
  const writes = (calls: Call[]) => calls.filter((c) => walmart(c) && /^(DELETE|INSERT|UPDATE)/.test(c.sql)).map((c) => c.sql);

  it('is not rebuilt over when its floor is another size', async () => {
    const { env, calls } = fakeD1({ ...laidOut('3'), ownerId: 'someone-else', size: [40, 30] });
    await seedDemoMaps(env);
    expect(writes(calls)).toEqual([]);
  });

  it('is not filled in with the demo layout while it stands empty', async () => {
    const { env, calls } = fakeD1({ settings: {}, shelves: 0, owned: 0, ownerId: 'someone-else' });
    await seedDemoMaps(env);
    expect(writes(calls)).toEqual([]);
  });

  it('is rebuilt on a size change while the demo still owns it', async () => {
    const { env, calls } = fakeD1({ ...laidOut('3'), size: [40, 30] });
    await seedDemoMaps(env);
    expect(writes(calls).some((sql) => sql.startsWith('DELETE FROM map_elements'))).toBe(true);
    expect(writes(calls).some((sql) => sql.startsWith('INSERT INTO map_elements'))).toBe(true);
  });
});

describe('the API waiting on a build', () => {
  it('reads a store that is whole at once, and one whose build died long ago', async () => {
    const whole = fakeD1(laidOut('3'));
    expect(await storeIsBuilding(whole.env, WM)).toBe(false);
    expect(await waitForBuild(whole.env, WM)).toBe(true);
    const abandoned = fakeD1(laidOut('3', Date.now() - 6 * MINUTE));
    expect(await storeIsBuilding(abandoned.env, WM)).toBe(false);
  });

  it('waits on a build in progress, and reads the moment it finishes', async () => {
    vi.useFakeTimers();
    const { env, settings } = fakeD1(laidOut('3', Date.now()));
    let outcome: boolean | null = null;
    const waiting = waitForBuild(env, WM, 1000).then((v) => (outcome = v));
    await vi.advanceTimersByTimeAsync(600);
    expect(outcome).toBeNull(); // the request is held
    delete settings[BUILDING]; // …the build finishes
    await vi.advanceTimersByTimeAsync(300);
    await waiting;
    expect(outcome).toBe(true);
  });

  it('gives up only after the wait, and says so', async () => {
    vi.useFakeTimers();
    const { env } = fakeD1(laidOut('3', Date.now()));
    let settled = false;
    const waiting = waitForBuild(env, WM, 1000).then((v) => (settled = true, v));
    await vi.advanceTimersByTimeAsync(900);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(400);
    expect(await waiting).toBe(false);
  });

  it("answers 'try again' with a status nothing caches, and serves the store whole once it is", async () => {
    vi.useFakeTimers();
    vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => {} } });
    const { env, settings } = fakeD1(laidOut('3', Date.now()));
    const app = new Hono();
    app.route('/api/public', publicRoutes);
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const request = () => app.request(`/api/public/stores/${WM}`, {}, env, ctx);

    const pending = request();
    await vi.advanceTimersByTimeAsync(10_000);
    const busy = await pending;
    expect(busy.status).toBe(503);
    expect(busy.headers.get('cache-control')).toBe('no-store');
    expect(busy.headers.get('retry-after')).toBe('5');
    expect(((await busy.json()) as { retry?: boolean }).retry).toBe(true);

    delete settings[BUILDING];
    const served = await request();
    expect(served.status).toBe(200);
    expect(served.headers.get('x-cache')).toBe('MISS');
    expect(((await served.json()) as { store: { slug: string } }).store.slug).toBe(WM);
  });
});
