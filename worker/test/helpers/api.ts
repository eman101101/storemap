/**
 * The real Worker entry (src/index.ts) over a real in-memory SQLite, driven
 * in process: the same mounting, middlewares and error handler the runtime
 * runs, with rows to inspect afterwards — for route-level tests that do not
 * need the runtime itself (test/integration/ has those). Only /api paths are
 * reachable: everything else is the SPA, served by the ASSETS binding.
 */
import { vi } from 'vitest';
import type { Env } from '../../src/config';
import worker from '../../src/index';
import { migrate } from '../../src/migrate';
import { issueSessionToken } from '../../src/session';
import { sqliteEnv, insertUser } from './d1';

/** The session secret a fresh database takes here, so tests can sign in. */
export const SESSION_SECRET = 'in-process-session-secret';

const JSONH = { 'content-type': 'application/json' };

/** A caller of the API, with or without a session cookie. */
export interface Caller {
  /** A request to the app. `init.headers` add to the caller's own. */
  fetch(path: string, init?: RequestInit): Promise<Response>;
  /** The same, parsed as JSON. */
  json<T = Record<string, any>>(path: string, init?: RequestInit): Promise<T>;
  /** POST/PATCH a JSON body. */
  post<T = Record<string, any>>(path: string, body: unknown): Promise<T>;
  patch<T = Record<string, any>>(path: string, body: unknown): Promise<T>;
}

export interface Api {
  env: Env;
  /** Every round trip to D1 the app has made: each `first`/`all`/`run`, and
   *  one entry per `batch` (a batch is one round trip, whatever it carries). */
  sql: string[];
  /** A request with no cookie. */
  anon: Caller;
  /** A caller from an address (`cf-connecting-ip`: its own rate-limit counters), carrying `headers` on every request. */
  from(headers: Record<string, string>): Caller;
  /** A signed-in account — `${id}@example.com` unless told otherwise. */
  signIn(id: string, email?: string): Promise<Caller>;
  close(): void;
}

const executionCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

/** A caller whose every request carries `headers` (a cookie, an IP…). */
function callerFor(env: Env, headers: Record<string, string>): Caller {
  const fetch = (path: string, init: RequestInit = {}) =>
    worker.fetch(
      new Request(`http://map.example${path}`, { ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) } }),
      env,
      executionCtx
    );
  const withBody = (method: 'POST' | 'PATCH') => <T>(path: string, body: unknown): Promise<T> =>
    fetch(path, { method, headers: JSONH, body: JSON.stringify(body) }).then((res) => res.json() as Promise<T>);
  return {
    fetch,
    json: async <T>(path: string, init: RequestInit = {}) => (await fetch(path, init)).json() as Promise<T>,
    post: withBody('POST'),
    patch: withBody('PATCH'),
  };
}

/** A migrated, empty database with the app in front of it. */
export async function startApi(vars: Record<string, string | undefined> = {}): Promise<Api> {
  const { env, close } = sqliteEnv({ SESSION_SECRET, ...vars });
  await migrate(env);
  // The public store payload is served through the edge cache; Node has no Cache API.
  vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => {} } });

  // Count round trips, so a test can tell one query per row from one per table.
  // (Preparing a statement is free: statements travel to D1 when they run.)
  const sql: string[] = [];
  const real = env.DB;
  const underlying = new WeakMap<object, D1PreparedStatement>();
  const counting = {
    prepare(statement: string) {
      const prepared = real.prepare(statement);
      const wrapped = {
        bind: (...params: unknown[]) => {
          prepared.bind(...params);
          return wrapped;
        },
        first: () => {
          sql.push(statement);
          return prepared.first();
        },
        all: () => {
          sql.push(statement);
          return prepared.all();
        },
        run: () => {
          sql.push(statement);
          return prepared.run();
        },
      };
      underlying.set(wrapped, prepared);
      return wrapped;
    },
    batch(statements: object[]) {
      sql.push(`batch of ${statements.length}`);
      return real.batch(statements.map((s) => underlying.get(s) ?? (s as D1PreparedStatement)));
    },
  };
  (env as { DB: unknown }).DB = counting;

  return {
    env,
    sql,
    anon: callerFor(env, {}),
    from: (headers: Record<string, string>) => callerFor(env, headers),
    signIn: async (id: string, email?: string) => {
      await insertUser(env, id, email ?? `${id}@example.com`);
      const token = await issueSessionToken(env, SESSION_SECRET, id);
      return callerFor(env, { cookie: `st_session=${token}` });
    },
    close,
  };
}

/** A store owned by `owner`, as the editor would create it: one floor by default. */
export async function makeStore(owner: Caller, name = 'Test Mart', extra: Record<string, unknown> = {}) {
  const { store } = await owner.post('/api/stores', { name, ...extra });
  const full = await owner.json(`/api/stores/${store.id}/full`);
  return { store, floorId: full.floors[0].id as string, full };
}

/** A member row for `user` on a store. */
export function addMember(env: Env, storeId: string, userId: string, role: string): Promise<unknown> {
  return env.DB.prepare('INSERT INTO store_members (id, store_id, user_id, role) VALUES (?, ?, ?, ?)')
    .bind(`m-${storeId}-${userId}`, storeId, userId, role)
    .run();
}

export { JSONH };

/** No test reaches the internet: a geocode or a webhook probe gets this instead of a network. */
export function noNetwork(): void {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('offline: a test does not reach the network', { status: 503 })));
}

/** An R2 bucket that records what is written to and deleted from it, and serves back what it holds. */
export function fakeBucket() {
  const deleted: string[] = [];
  const put: string[] = [];
  const objects = new Map<string, Uint8Array>();
  const bucket = {
    delete: async (key: string) => {
      deleted.push(key);
      objects.delete(key);
    },
    put: async (key: string, value: ArrayBuffer) => {
      put.push(key);
      objects.set(key, new Uint8Array(value));
    },
    get: async (key: string) => {
      const body = objects.get(key);
      return body ? { key, size: body.byteLength, body, httpMetadata: {} } : null;
    },
  } as unknown as R2Bucket;
  return { bucket, deleted, put };
}

/** The rows of a statement, for a test that wants to look at what was written. */
export async function rows(env: Env, sql: string, ...params: unknown[]): Promise<Record<string, any>[]> {
  return (await env.DB.prepare(sql).bind(...params).all()).results as Record<string, any>[];
}
