/**
 * A D1 double backed by a real in-memory SQLite (node:sqlite). The Worker's
 * SQL runs exactly as written — CASE, MAX(), GROUP BY, foreign keys — which a
 * hand-written fake cannot imitate. `migrate(env)` builds the real schema on
 * it, so unit tests exercise the same statements production does.
 */
// @ts-expect-error — Node's sqlite types are not in the worker's tsconfig; tests run under Node
import { DatabaseSync } from 'node:sqlite';
import type { Env } from '../../src/config';

type Params = unknown[];

// SQLite binds numbers, strings and blobs; D1 also takes booleans
const bindable = (v: unknown) => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v);

export function sqliteEnv(vars: Record<string, string | undefined> = {}): { env: Env; db: InstanceType<typeof DatabaseSync>; close(): void } {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');

  const DB = {
    prepare(sql: string) {
      let params: Params = [];
      const statement = {
        bind(...p: unknown[]) {
          params = p.map(bindable);
          return statement;
        },
        async first() {
          return db.prepare(sql).get(...params) ?? null;
        },
        async all() {
          return { success: true, results: db.prepare(sql).all(...params), meta: {} };
        },
        async run() {
          const r = db.prepare(sql).run(...params);
          return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
        },
      };
      return statement;
    },
    async batch(statements: { run: () => Promise<unknown> }[]) {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of statements) out.push(await s.run());
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  };

  const env = { DB, MEDIA: {}, ...vars } as unknown as Env;
  return { env, db, close: () => db.close() };
}

/** A test account. */
export function insertUser(env: Env, id: string, email = `${id}@example.com`) {
  return env.DB.prepare(
    "INSERT INTO users (id, email, name, avatar_url, provider, provider_sub) VALUES (?, ?, ?, '', 'dev', ?)"
  ).bind(id, email, id, email).run();
}
