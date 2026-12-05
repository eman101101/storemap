/**
 * The backup (src/backup.ts) over the D1 double and an R2 bucket in memory: the
 * dump's format, the plan that bounds it, what a restore gets back, what lands
 * in the bucket, and when the hourly cron writes one. The Worker's SQL runs on
 * a real SQLite here, so a dump is proved by applying it and comparing. Ends
 * with the statement splitter its restore shares with the migrations, and the
 * operator's drill script with its commands recorded.
 */
// @ts-expect-error — Node's fs types are not in the worker's tsconfig; tests run under Node
import fs from 'node:fs';
// @ts-expect-error — Node's os types are not in the worker's tsconfig; tests run under Node
import os from 'node:os';
// @ts-expect-error — Node's path types are not in the worker's tsconfig; tests run under Node
import path from 'node:path';
// @ts-expect-error — Node's zlib types are not in the worker's tsconfig; tests run under Node
import { gzipSync } from 'node:zlib';
import { describe, it, expect, afterEach, vi } from 'vitest';
import type { Env } from '../src/config';
import { migrate, splitStatements } from '../src/migrate';
import { sqliteEnv, insertUser } from './helpers/d1';
import {
  applyDump, dumpChunks, exportDatabase, planBackup, verifyRestore,
  gzip, writeBackup, newestBackup, backupStatus, pruneBackups, KEEP_BACKUPS,
  type BackupManifest, type DumpLimits,
} from '../src/backup';
import worker from '../src/index';
import { restoreDrill } from '../scripts/restore-drill.mjs';

type Double = ReturnType<typeof sqliteEnv>;

const opened: Double[] = [];
/** Temporary directories tests made in the system's temp folder: gone after each. */
const made: string[] = [];
afterEach(() => {
  for (const d of opened.splice(0)) d.close();
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

/* ---- helpers ---- */

/** A migrated database. */
async function database(): Promise<Double> {
  const d = sqliteEnv();
  opened.push(d);
  await migrate(d.env);
  return d;
}

const run = (env: Env, sql: string, ...params: unknown[]) => env.DB.prepare(sql).bind(...params).run();
const rows = async (env: Env, sql: string, ...params: unknown[]) =>
  (await env.DB.prepare(sql).bind(...params).all<Record<string, unknown>>()).results;
const n = (env: Env, table: string) =>
  env.DB.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).first<{ n: number }>().then((r) => r?.n ?? 0);

/** A second database with `sql` applied: empty, or migrated the way a redeployed Worker's is. */
async function restore(sql: string, migrated = true): Promise<Double> {
  const target = sqliteEnv();
  opened.push(target);
  if (migrated) await migrate(target.env);
  await applyDump(target.env, sql);
  return target;
}

/** The dump's statements, header comments aside. */
const statements = (sql: string) =>
  splitStatements(sql).map((s) => s.replace(/^(?:--[^\n]*\n)+/, '')).filter((s) => !s.startsWith('--'));
const byteLength = (s: string) => Buffer.byteLength(s, 'utf8');

/** Text of at least `bytes` UTF-8 bytes with quotes, apostrophes, semicolons and multibyte characters in it. */
function bigText(bytes: number): string {
  const filler = `Ben's "Crème" brûlée; BEGIN at the END — 日本語 😀 ; `;
  return filler.repeat(Math.ceil(bytes / byteLength(filler)));
}

const AWKWARD = `Ben's "Crème" brûlée; BEGIN at the END — 日本語`;

/** A store with a bit of everything a dump has to carry. `BIG` lands in a floor snapshot. */
async function seedStore(env: Env): Promise<{ big: string }> {
  await insertUser(env, 'u1', 'owner@example.com');
  await run(env, "INSERT INTO stores (id, owner_id, name, slug, is_public, description) VALUES ('s1', 'u1', 'Drill Mart', 'drill-mart', 1, ?)",
    "Aisle 3; -- it's fine /* not a comment */");
  await run(env, "INSERT INTO floors (id, store_id, name, level) VALUES ('f1', 's1', 'Ground', 1)");
  // five shelves drawn at one z_index; the second was drawn, deleted and drawn
  // again — so the rowids are 1,3,4,5,6, not 1..5
  const shelf = (id: string, x: number, label: string) =>
    run(env, "INSERT INTO map_elements (id, floor_id, type, shape, geometry, label) VALUES (?, 'f1', 'shelf', 'rect', ?, ?)",
      id, JSON.stringify({ x, y: 0, w: 4, h: 1, rot: 0 }), label);
  await shelf('e1', 0, 'A');
  await shelf('e2', 5, 'B');
  await shelf('e3', 10, 'C');
  await shelf('e4', 15, 'D');
  await shelf('e5', 20, 'E');
  await run(env, "DELETE FROM map_elements WHERE id = 'e2'");
  await shelf('e2', 5, 'B');
  await run(env, "INSERT INTO categories (id, store_id, name) VALUES ('c1', 's1', 'Dairy')");
  await run(env, "INSERT INTO products (id, store_id, category_id, name, brand, sku, price) VALUES ('p1', 's1', 'c1', ?, ?, 'SKU-1', 2.5)",
    AWKWARD, "O'Brien – Sélection");
  await run(env, "INSERT INTO products (id, store_id, name, sku) VALUES ('p2', 's1', 'Oat Milk', 'SKU-2')");
  await run(env, "INSERT INTO product_locations (id, product_id, floor_id, x, y) VALUES ('l1', 'p1', 'f1', 6, 6)");
  await run(env, "INSERT INTO product_locations (id, product_id, floor_id, x, y) VALUES ('l2', 'p2', 'f1', 7, 8.5)");
  await run(env, "INSERT INTO store_members (id, store_id, user_id, role) VALUES ('m1', 's1', 'u1', 'owner')");
  await run(env, "INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES ('sess1', 'u1', 1, 9999999999)");
  await run(env, "INSERT INTO app_settings (key, value) VALUES ('session_secret', 's3cret'), ('credentials_key', 'a2VkZXk=')");
  await run(env, "INSERT INTO media (id, mime, size, etag, data) VALUES ('a.png', 'image/png', 3, 'e1', X'010203')");
  const big = bigText(250_000);
  await run(env, "INSERT INTO floor_snapshots (id, floor_id, elements, element_count, created_at_ms) VALUES ('snap-1', 'f1', ?, 1, 1700000000000)", big);
  return { big };
}

/** `count` more products, each with a pin: narrow rows, as a loaded catalogue has them. */
function bulk(source: Double, count: number): void {
  // straight through node:sqlite, in one transaction: the point is the rows, not the round trips
  const product = source.db.prepare("INSERT INTO products (id, store_id, name, sku, price) VALUES (?, 's1', ?, ?, 1.5)");
  const pin = source.db.prepare("INSERT INTO product_locations (id, product_id, floor_id, x, y, meta) VALUES (?, ?, 'f1', ?, ?, ?)");
  source.db.exec('BEGIN');
  try {
    for (let i = 0; i < count; i++) {
      product.run(`b${i}`, `Item ${i}`, `BULK-${i}`);
      pin.run(`bl${i}`, `b${i}`, i % 40, i % 20, JSON.stringify({ shelfId: 'e1', shelf_level: 1, u: i / count }));
    }
    source.db.exec('COMMIT');
  } catch (err) {
    source.db.exec('ROLLBACK');
    throw err;
  }
}

/** Every foreign key of the database, as [child, parent]. */
async function foreignKeys(env: Env): Promise<[string, string][]> {
  const tables = (await rows(env, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")).map((r) => String(r.name));
  const out: [string, string][] = [];
  for (const t of tables) {
    for (const r of await rows(env, 'SELECT DISTINCT "table" AS parent FROM pragma_foreign_key_list(?)', t)) out.push([t, String(r.parent)]);
  }
  return out;
}

/** Counts every query the dump sends to D1 (a batch is one, whatever it carries), and what each page read brought back. */
function spyOn(env: Env): { queries: string[]; pageBytes: number[]; batches: number[] } {
  const real = env.DB;
  const queries: string[] = [];
  const pageBytes: number[] = [];
  const batches: number[] = []; // statements per batch
  const underlying = new WeakMap<object, D1PreparedStatement>();
  const isPage = (sql: string) => sql.startsWith('SELECT rowid AS "r"');
  const weigh = (page: Record<string, unknown>[]) => {
    let bytes = 0;
    for (const row of page) {
      for (const [k, v] of Object.entries(row)) {
        if (!/^v\d+$/.test(k)) continue;
        bytes += typeof v === 'string' ? byteLength(v) : v instanceof Uint8Array ? v.byteLength : 8;
      }
    }
    return bytes;
  };
  const DB = {
    prepare(sql: string) {
      const prepared = real.prepare(sql);
      const wrapped = {
        sql,
        bind: (...params: unknown[]) => {
          prepared.bind(...params);
          return wrapped;
        },
        first: () => {
          queries.push(sql);
          return prepared.first();
        },
        run: () => {
          queries.push(sql);
          return prepared.run();
        },
        all: async () => {
          queries.push(sql);
          const res = await prepared.all<Record<string, unknown>>();
          if (isPage(sql)) pageBytes.push(weigh(res.results ?? []));
          return res;
        },
      };
      underlying.set(wrapped, prepared);
      return wrapped;
    },
    batch: async (statements: D1PreparedStatement[]) => {
      queries.push('batch');
      batches.push(statements.length);
      const sqls = statements.map((s) => (s as { sql?: string }).sql ?? '');
      // the double runs each statement through its own all(): not the counting one, or a page is counted twice
      const answers = await real.batch<Record<string, unknown>>(statements.map((s) => underlying.get(s) ?? s));
      answers.forEach((answer, i) => {
        if (isPage(sqls[i]!)) pageBytes.push(weigh(answer?.results ?? []));
      });
      return answers;
    },
  };
  (env as { DB: unknown }).DB = DB;
  return { queries, pageBytes, batches };
}

/** Runs `effect` just before the batch that reads the first page of `table`. */
function beforePage(env: Env, table: string, effect: () => Promise<unknown>): void {
  const real = env.DB;
  let fired = false;
  const underlying = new WeakMap<object, D1PreparedStatement>();
  const DB = {
    prepare(sql: string) {
      const prepared = real.prepare(sql);
      const wrapped = {
        sql,
        bind: (...params: unknown[]) => {
          prepared.bind(...params);
          return wrapped;
        },
        all: <T = Record<string, unknown>>() => prepared.all<T>(),
        first: <T = Record<string, unknown>>() => prepared.first<T>(),
        run: (): Promise<D1Result> => prepared.run(),
      };
      underlying.set(wrapped, prepared);
      return wrapped;
    },
    batch: async (statements: D1PreparedStatement[]) => {
      const readsIt = (s: D1PreparedStatement) => ((s as { sql?: string }).sql ?? '').includes(`FROM "${table}" WHERE rowid >=`);
      if (!fired && statements.some(readsIt)) {
        fired = true;
        await effect();
      }
      return real.batch(statements.map((s) => underlying.get(s) ?? s));
    },
  };
  (env as { DB: unknown }).DB = DB;
}

/** A manifest against which verifyRestore() finds every table in place. */
const manifestOf = (counts: Record<string, number>): BackupManifest => ({ takenAt: '', counts, skipped: {} });

/** An R2 bucket in memory: what it holds, what it was asked to do, and how big each part was. */
function fakeBucket({ failPart = false } = {}) {
  interface Stored { body: Uint8Array; uploaded: Date; customMetadata: Record<string, string>; contentType?: string }
  interface Options { customMetadata?: Record<string, string>; httpMetadata?: { contentType?: string } }
  const objects = new Map<string, Stored>();
  const log: string[] = [];
  const partSizes: number[] = [];
  const bytes = async (value: ArrayBuffer | Uint8Array) => (value instanceof ArrayBuffer ? new Uint8Array(value) : value);
  const MIB = 1024 * 1024;
  const bucket = {
    async put(key: string, value: ArrayBuffer | Uint8Array | string, options?: Options) {
      objects.set(key, { body: typeof value === 'string' ? new TextEncoder().encode(value) : await bytes(value), uploaded: new Date(), customMetadata: options?.customMetadata ?? {}, contentType: options?.httpMetadata?.contentType });
    },
    async createMultipartUpload(key: string, options?: Options) {
      const held = new Map<number, Uint8Array>();
      log.push(`create ${key}`);
      return {
        key,
        uploadId: `upload-${log.length}`,
        async uploadPart(partNumber: number, value: ArrayBuffer | Uint8Array) {
          if (failPart) throw new Error('R2 is away');
          const body = await bytes(value);
          held.set(partNumber, body);
          partSizes.push(body.byteLength);
          log.push(`part ${partNumber}`);
          return { partNumber, etag: `etag-${partNumber}` };
        },
        async complete(parts: { partNumber: number; etag: string }[]) {
          // R2's own rules: every part but the last is at least 5 MiB — and the same size
          const sizes = parts.map((p) => held.get(p.partNumber)?.byteLength ?? 0);
          if (sizes.slice(0, -1).some((size) => size < 5 * MIB)) throw new Error('EntityTooSmall: every part but the last must be at least 5 MiB');
          if (sizes.slice(0, -1).some((size) => size !== sizes[0]) || sizes.at(-1)! > sizes[0]!) throw new Error('BadUpload: parts must be the same size, except the last');
          const body = new Uint8Array(sizes.reduce((sum, size) => sum + size, 0));
          let at = 0;
          for (const part of parts) {
            body.set(held.get(part.partNumber)!, at);
            at += held.get(part.partNumber)!.byteLength;
          }
          objects.set(key, { body, uploaded: new Date(), customMetadata: options?.customMetadata ?? {}, contentType: options?.httpMetadata?.contentType });
          log.push(`complete ${key}`);
          return { key, size: body.byteLength };
        },
        async abort() {
          held.clear();
          log.push('abort');
        },
      };
    },
    async list({ prefix, cursor }: { prefix?: string; cursor?: string } = {}) {
      const keys = [...objects.keys()].filter((key) => !prefix || key.startsWith(prefix)).sort();
      const from = cursor ? keys.indexOf(cursor) + 1 : 0;
      const page = keys.slice(from, from + 1000);
      return {
        objects: page.map((key) => ({ key, uploaded: objects.get(key)!.uploaded, size: objects.get(key)!.body.byteLength })),
        truncated: from + 1000 < keys.length,
        cursor: page.at(-1),
      };
    },
    async delete(keys: string | string[]) {
      for (const key of typeof keys === 'string' ? [keys] : keys) {
        log.push(`delete ${key}`);
        objects.delete(key);
      }
    },
    async get(key: string) {
      const stored = objects.get(key);
      if (!stored) return null;
      const view = (stored: Stored) => ({ key, size: stored.body.byteLength, customMetadata: stored.customMetadata, httpMetadata: { contentType: stored.contentType }, uploaded: stored.uploaded });
      return { ...view(stored), arrayBuffer: async () => stored.body.slice().buffer, text: async () => new TextDecoder().decode(stored.body) };
    },
    async head(key: string) {
      const stored = objects.get(key);
      return stored ? { key, size: stored.body.byteLength, customMetadata: stored.customMetadata, httpMetadata: { contentType: stored.contentType }, uploaded: stored.uploaded } : null;
    },
  };
  return { bucket: bucket as unknown as R2Bucket, objects, log, partSizes };
}

const gunzip = async (zipped: Uint8Array): Promise<string> =>
  new Response(new Response(zipped).body!.pipeThrough(new DecompressionStream('gzip'))).text();

/** The dump of a seeded store, a clock that stands still, and a bucket to write it to. */
async function withBucket(options: { failPart?: boolean } = {}) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-05T08:00:00.000Z'));
  const source = await database();
  await seedStore(source.env);
  const r2 = fakeBucket(options);
  source.env.MEDIA = r2.bucket;
  return { source, r2 };
}

/** Backups already in the bucket, `count` of them, a day apart. */
async function plant(bucket: R2Bucket, count: number): Promise<string[]> {
  const keys = Array.from({ length: count }, (_, i) => `backups/storemap-${new Date(Date.UTC(2026, 9, 1 + i, 8)).toISOString()}.sql.gz`);
  for (const key of keys) await bucket.put(key, 'older');
  return keys;
}

/** The cron, as the platform fires it. (The database is migrated already: the Worker's bootstrap is once per isolate.) */
const fireCron = (env: Env) =>
  worker.scheduled(
    { cron: '0 * * * *', scheduledTime: new Date(), noRetry: false } as unknown as ScheduledController,
    env,
    { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext
  );

const MIB = 1024 * 1024;
const DEFER_FK = 'PRAGMA defer_foreign_keys = true';

/* ---- in the bucket ---- */

describe('writeBackup', () => {
  it('stores one gzip object under backups/, with the manifest in its metadata, holding exactly the dump', async () => {
    const { source, r2 } = await withBucket();
    const written = await writeBackup(source.env);
    expect(written.key).toMatch(/^backups\/storemap-2026-12-05T08:00:00\.000Z\.sql\.gz$/);
    expect([r2.objects.size]).toEqual([1]);
    const stored = (await r2.bucket.get(written.key))!;
    expect(stored.httpMetadata?.contentType).toBe('application/gzip');
    expect(stored.customMetadata).toEqual({
      takenAt: '2026-12-05T08:00:00.000Z',
      counts: JSON.stringify(written.manifest.counts),
      skipped: JSON.stringify(written.manifest.skipped),
    });
    expect(stored.size).toBe(written.bytes);
    expect(written).toMatchObject({ parts: 1, pruned: [] });
    // streamed through gzip, it is still the dump, byte for byte
    expect(await gunzip(new Uint8Array(await stored.arrayBuffer()))).toBe((await exportDatabase(source.env)).sql);
  });

  it('gzips past 5 MiB into parts of at least 5 MiB — and it is still one object', async () => {
    const { source, r2 } = await withBucket();
    // 5.5 MB that will not compress: random bytes, which a dump writes as hex
    await run(source.env, 'CREATE TABLE payloads (id INTEGER PRIMARY KEY, payload BLOB)');
    for (let i = 0; i < 55; i++) {
      const blob = new Uint8Array(100_000);
      for (let at = 0; at < blob.length; at += 60_000) crypto.getRandomValues(blob.subarray(at, at + 60_000)); // getRandomValues takes 64 KB at a time
      await run(source.env, 'INSERT INTO payloads (payload) VALUES (?)', blob);
    }
    const written = await writeBackup(source.env);
    expect(written.bytes).toBeGreaterThan(5 * MIB);
    expect(written.parts).toBe(2);
    expect(r2.partSizes[0]).toBe(5 * MIB); // cut to exactly 5 MiB: every part but the last is the same size
    expect(r2.partSizes[1]).toBeLessThan(5 * MIB); // the last part is the short one
    expect(r2.partSizes.reduce((sum, size) => sum + size, 0)).toBe(written.bytes);
    expect([...r2.objects.keys()]).toEqual([written.key]);
    expect((await r2.bucket.head(written.key))?.size).toBe(written.bytes);
    const sql = await gunzip(new Uint8Array(await (await r2.bucket.get(written.key))!.arrayBuffer()));
    expect(sql.startsWith('-- StoreMap database backup, taken 2026-12-05T08:00:00.000Z.\n')).toBe(true);
    expect(sql.trimEnd().split('\n').at(-1)).toMatch(/^-- storemap-backup .*"payloads":55/);
  }, 30_000);

  it('never deletes anything when the dump was not stored: the upload is aborted and the listing is as it was', async () => {
    const { source, r2 } = await withBucket({ failPart: true });
    await plant(r2.bucket, 16);
    await expect(writeBackup(source.env)).rejects.toThrow('R2 is away');
    expect(r2.log).toContain('abort');
    expect(r2.log.filter((line) => line.startsWith('delete'))).toEqual([]);
    expect(r2.objects.size).toBe(16);
  });

  it('refuses to store a dump the database shifted under, and leaves no object behind', async () => {
    const { source, r2 } = await withBucket();
    beforePage(source.env, 'product_locations', () => run(source.env, "DELETE FROM product_locations WHERE id = 'l2'"));
    await expect(writeBackup(source.env)).rejects.toThrow(/changed while it was being read/);
    expect(r2.log).toContain('abort');
    expect(r2.objects.size).toBe(0);
  });

  it('gzip() is the same compression the stream uses', async () => {
    expect(await gunzip(await gzip('ä b\n' + 'x'.repeat(100_000)))).toBe('ä b\n' + 'x'.repeat(100_000));
    const { source, r2 } = await withBucket();
    const written = await writeBackup(source.env);
    expect(new Uint8Array(await (await r2.bucket.get(written.key))!.arrayBuffer()).byteLength).toBe((await gzip((await exportDatabase(source.env)).sql)).byteLength);
  });
});

describe('retention', () => {
  it(`keeps the newest ${KEEP_BACKUPS}: of 16 objects the 14 newest stay, and nothing else is touched`, async () => {
    const { source, r2 } = await withBucket();
    const planted = await plant(r2.bucket, 16);
    await r2.bucket.put('uploads/a.png', 'a photo');
    await r2.bucket.put('backups/notes.txt', 'not a backup');
    expect(KEEP_BACKUPS).toBe(14);
    const removed = await pruneBackups(source.env);
    expect(removed).toEqual(planted.slice(0, 2)); // the two oldest
    expect([...r2.objects.keys()].filter((key) => key.startsWith('backups/storemap-'))).toEqual(planted.slice(2));
    expect(r2.objects.has('uploads/a.png')).toBe(true);
    expect(r2.objects.has('backups/notes.txt')).toBe(true);
    // a write prunes as it goes: 16 and a new one make 14
    const fresh = await withBucket();
    const sixteen = await plant(fresh.r2.bucket, 16);
    const written = await writeBackup(fresh.source.env);
    expect(written.pruned).toEqual(sixteen.slice(0, 3));
    expect(fresh.r2.objects.size).toBe(14);
  });
});

describe('newestBackup', () => {
  it('is null with none, and otherwise the one whose key names the latest moment', async () => {
    const { source, r2 } = await withBucket();
    expect(await newestBackup(source.env)).toBeNull();
    await r2.bucket.put('uploads/storemap-2099-01-01T00:00:00.000Z.sql.gz', 'not under backups/');
    await r2.bucket.put('backups/notes.txt', 'not a backup');
    await r2.bucket.put('backups/storemap-2026-12-03T08:00:00.000Z.sql.gz', 'newest, written first');
    await r2.bucket.put('backups/storemap-2026-12-01T08:00:00.000Z.sql.gz', 'written last, but older');
    const newest = (await newestBackup(source.env))!;
    expect(newest.key).toBe('backups/storemap-2026-12-03T08:00:00.000Z.sql.gz');
    expect(newest.takenAt.toISOString()).toBe('2026-12-03T08:00:00.000Z');
    expect(newest.uploaded).toEqual(new Date('2026-12-05T08:00:00.000Z'));
  });
});

describe('backupStatus', () => {
  it('names the newest backup, its age and how many are kept — and is null with none', async () => {
    const { source, r2 } = await withBucket();
    expect(await backupStatus(source.env)).toBeNull();
    await r2.bucket.put('backups/notes.txt', 'not a backup');
    await r2.bucket.put(`backups/storemap-${new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString()}.sql.gz`, 'five hours old');
    await r2.bucket.put(`backups/storemap-${new Date(Date.now() - 29 * 60 * 60 * 1000).toISOString()}.sql.gz`, 'older');
    const status = (await backupStatus(source.env))!;
    expect(status.newest).toMatch(/^backups\/storemap-.*\.sql\.gz$/);
    expect(status.kept).toBe(2);
    expect(status.age_hours).toBeGreaterThan(4.9);
    expect(status.age_hours).toBeLessThan(5.1);
  });
});

/* ---- applying a dump ---- */

describe('applyDump', () => {
  it('sends the dump in batches, and each opens with the pragma — a transaction is as far as it reaches', async () => {
    const source = await database();
    await seedStore(source.env);
    bulk(source, 12_000); // several batches' worth of statements (rows share them, see below)
    const { sql } = await exportDatabase(source.env);
    const target = sqliteEnv();
    opened.push(target);
    // what batch() is handed, statement by statement
    const batches: string[][] = [];
    const real = target.env.DB;
    const tagging = {
      prepare(statement: string) {
        const prepared = real.prepare(statement);
        const wrapped = { sql: statement, bind: () => wrapped, run: () => prepared.run(), all: <T>() => prepared.all<T>(), first: <T>() => prepared.first<T>() };
        return wrapped;
      },
      batch: (statements: { sql: string }[]) => {
        batches.push(statements.map((s) => s.sql));
        return real.batch(statements as unknown as D1PreparedStatement[]);
      },
    };
    (target.env as { DB: unknown }).DB = tagging;
    await applyDump(target.env, sql);
    expect(batches.length).toBeGreaterThan(3);
    for (const [i, batch] of batches.entries()) {
      // the dump's own first statement is the pragma, under its header comments
      expect(batch[0]!.replace(/^(?:--[^\n]*\n)+/, ''), `batch ${i}`).toBe(DEFER_FK);
      expect(batch.length).toBeLessThanOrEqual(101); // 100 statements, and the pragma in front
    }
    // every statement of the dump, once, in order, with nothing else beside them
    const sent = batches.flatMap((batch, i) => (i === 0 ? batch : batch.slice(1))).map((statement) => statement.replace(/^(?:--[^\n]*\n)+/, '').trim());
    expect(sent).toEqual(statements(sql));
    expect(await verifyRestore(target.env, manifestOf({ products: 12_002 }))).toEqual([]);
  });

  it('verifyRestore names the tables whose count is not the manifest’s', async () => {
    const source = await database();
    await seedStore(source.env);
    const { sql, counts } = await exportDatabase(source.env);
    const target = await restore(sql, true);
    expect(await verifyRestore(target.env, manifestOf(counts))).toEqual([]);
    await run(target.env, "DELETE FROM products WHERE id = 'p2'");
    expect(await verifyRestore(target.env, manifestOf(counts))).toContainEqual({ table: 'products', expected: 2, actual: 1 });
    expect(await verifyRestore(target.env, manifestOf({ ...counts, stores: 5 }))).toContainEqual({ table: 'stores', expected: 5, actual: 1 });
  });
});

/* ---- the cron ---- */

describe('the hourly cron', () => {
  it('writes a backup when there is none, and not again within 20 hours', async () => {
    const { source, r2 } = await withBucket();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await fireCron(source.env);
    expect([...r2.objects.keys()]).toEqual(['backups/storemap-2026-12-05T08:00:00.000Z.sql.gz']);
    vi.setSystemTime(new Date('2026-12-05T09:00:00Z')); // an hour later
    await fireCron(source.env);
    vi.setSystemTime(new Date('2026-12-06T03:59:59Z')); // 19 h 59 m 59 s after it was taken
    await fireCron(source.env);
    expect(r2.objects.size).toBe(1);
    vi.setSystemTime(new Date('2026-12-06T04:00:01Z')); // past 20 hours: the next hour's run catches up
    await fireCron(source.env);
    expect([...r2.objects.keys()]).toEqual(['backups/storemap-2026-12-05T08:00:00.000Z.sql.gz', 'backups/storemap-2026-12-06T04:00:01.000Z.sql.gz']);
    expect(error).not.toHaveBeenCalled();
  });

  it('a backup that fails is logged, and the hour’s other work is done all the same', async () => {
    const { source, r2 } = await withBucket({ failPart: true });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await run(source.env, "INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES ('expired', 'u1', 1, 1)");
    await expect(fireCron(source.env)).resolves.toBeUndefined(); // the cron itself does not fail
    expect(await rows(source.env, 'SELECT id FROM sessions')).toEqual([{ id: 'sess1' }]); // the prune ran
    expect(r2.objects.size).toBe(0);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]?.[0])).toMatch(/^\[backup\].*R2 is away/);
    error.mockRestore();
  });
});

/* ---- The splitter a restore relies on. A dump carries user text, so a ';',
 * a quote or the word BEGIN inside a value must not read as syntax. ---- */

describe('the dump', () => {
  it('recreates the schema and the data on an empty database — and on one a redeployed Worker has already migrated', async () => {
    const source = await database();
    const { big } = await seedStore(source.env);
    const { sql, manifest } = await exportDatabase(source.env);

    for (const migrated of [false, true]) {
      const target = await restore(sql, migrated);
      expect(await verifyRestore(target.env, manifest), migrated ? 'migrated target' : 'empty target').toEqual([]);
      expect(await rows(target.env, 'SELECT * FROM products ORDER BY rowid')).toEqual(await rows(source.env, 'SELECT * FROM products ORDER BY rowid'));
      expect(await rows(target.env, 'SELECT * FROM stores')).toEqual(await rows(source.env, 'SELECT * FROM stores'));
      expect(await rows(target.env, "SELECT elements FROM floor_snapshots WHERE id = 'snap-1'")).toEqual([{ elements: big }]);
      // what D1 holds, secrets included — a restore needs them both
      expect(await rows(target.env, "SELECT key, value FROM app_settings WHERE key IN ('session_secret', 'credentials_key') ORDER BY key")).toEqual([
        { key: 'credentials_key', value: 'a2VkZXk=' },
        { key: 'session_secret', value: 's3cret' },
      ]);
      // and nothing points at a row that is not there
      expect(await rows(target.env, 'PRAGMA foreign_key_check')).toEqual([]);
    }
  });

  it('replaces what is there: applied a second time, it leaves the same rows', async () => {
    const source = await database();
    await seedStore(source.env);
    const { sql } = await exportDatabase(source.env);
    const target = await restore(sql, true);
    const before = await rows(target.env, 'SELECT quote(id), name FROM products ORDER BY rowid');
    await run(target.env, "INSERT INTO products (id, store_id, name) VALUES ('gone', 's1', 'Written after the restore')");
    await applyDump(target.env, sql);
    expect(await rows(target.env, 'SELECT quote(id), name FROM products ORDER BY rowid')).toEqual(before);
    expect(await n(target.env, 'products')).toBe(2);
  });

  it('describes itself on its last line, and that is the manifest it returns', async () => {
    const source = await database();
    await seedStore(source.env);
    const { sql, manifest } = await exportDatabase(source.env);
    const last = sql.trimEnd().split('\n').at(-1)!;
    expect(last).toMatch(/^-- storemap-backup \{"takenAt":"\d{4}-\d{2}-\d{2}T[\d:.]+Z","counts":\{/);
    expect(JSON.parse(last.slice('-- storemap-backup '.length))).toEqual(manifest);
    expect(manifest.takenAt).toBe(new Date(manifest.takenAt).toISOString());
  });

  it('is the same SQL read in one string or chunk by chunk', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T08:00:00.000Z'));
    const source = await database();
    await seedStore(source.env);
    bulk(source, 1_200); // well past a page
    const joined = (await exportDatabase(source.env)).sql;
    const chunks: string[] = [];
    for await (const chunk of dumpChunks(source.env)) chunks.push(chunk);
    expect(chunks.length).toBeGreaterThan(10);
    expect(chunks.join('')).toBe(joined);
  }, 30_000);

  it('creates a table only after the tables it points at, and drops them in the opposite order', async () => {
    const source = await database();
    await seedStore(source.env);
    const { sql } = await exportDatabase(source.env);
    const creates = [...sql.matchAll(/^CREATE (?:VIRTUAL )?TABLE "?(\w+)"?/gm)].map((m) => m[1]!);
    const drops = [...sql.matchAll(/^DROP TABLE IF EXISTS "?(\w+)"?;$/gm)].map((m) => m[1]!);
    expect(drops).toEqual([...creates].reverse());
    const at = (table: string) => creates.indexOf(table);
    for (const [child, parent] of await foreignKeys(source.env)) {
      expect(at(child), `${child} after ${parent}`).toBeGreaterThan(at(parent));
    }
  });

  it('counts every table it recreates, and names the one it leaves out', async () => {
    const source = await database();
    await seedStore(source.env);
    const { sql, counts, skipped } = await exportDatabase(source.env);
    const shadow = new Set((await rows(source.env, 'PRAGMA table_list')).filter((r) => r.type === 'shadow').map((r) => String(r.name)));
    // every table that is neither a shadow copy nor SQLite's or D1's own — the virtual one included
    const expected = (await rows(source.env, "SELECT name FROM sqlite_master WHERE type = 'table'"))
      .map((r) => String(r.name))
      .filter((name) => !/^(sqlite_|_cf_)/.test(name) && !shadow.has(name) && name !== 'media')
      .sort();
    expect(expected.length).toBeGreaterThan(15);
    expect(Object.keys(counts).sort()).toEqual(expected);
    // the photo set is not the dump's to carry: the reason says what loads it again
    expect(skipped).toEqual({ media: { rows: 1, reason: expect.stringContaining('load-demo-photos.mjs') } });
    expect(sql).toContain('CREATE TABLE media ('); // the table is recreated — empty, ready for the loader
    expect(sql).not.toMatch(/^INSERT INTO "media" /m);
    // the search index is rebuilt from products: one index row per product
    expect(counts.products_fts).toBe(counts.products);
  });

  it("leaves SQLite's and D1's own tables alone", async () => {
    const source = await database();
    await seedStore(source.env);
    // D1 keeps a bookkeeping table of its own beside the app's, and will not
    // let a query read it: a dump that tried would fail — or worse, write to it
    await run(source.env, 'CREATE TABLE _cf_METADATA (key INTEGER PRIMARY KEY, value BLOB)');
    await run(source.env, "INSERT INTO _cf_METADATA VALUES (1, X'00')");
    const { sql, counts } = await exportDatabase(source.env);
    expect(sql).not.toMatch(/_cf_METADATA|sqlite_sequence|sqlite_autoindex/);
    expect(counts).not.toHaveProperty('_cf_METADATA');
    // nor does what applies it: the table a D1 database really has is still there afterwards
    const target = sqliteEnv();
    opened.push(target);
    await migrate(target.env);
    await run(target.env, 'CREATE TABLE _cf_METADATA (key INTEGER PRIMARY KEY, value BLOB)');
    await run(target.env, "INSERT INTO _cf_METADATA VALUES (1, X'00')");
    await applyDump(target.env, sql);
    expect(await n(target.env, '_cf_METADATA')).toBe(1);
  });

  it('refuses a virtual table it cannot rebuild', async () => {
    const source = await database();
    await run(source.env, 'CREATE VIRTUAL TABLE notes_fts USING fts5(body)');
    await expect(exportDatabase(source.env)).rejects.toThrow(/notes_fts/);
  });
});

/* ---- rowids: draw order is broken by them, and the search index joins on them ---- */

describe('rowids', () => {
  it('writes the rowid of a table whose primary key is not an INTEGER alias', async () => {
    const source = await database();
    await seedStore(source.env);
    const { sql } = await exportDatabase(source.env);
    expect(sql).toMatch(/^INSERT INTO "map_elements" \(rowid, "id", "floor_id", "type", "shape", "geometry", "label", "color", "meta", "z_index"\) VALUES \(1, 'e1',/m);
    // …but an INTEGER PRIMARY KEY is the rowid: it travels as the column
    expect(sql).toMatch(/^INSERT INTO "migrations" \("id", "name", "applied_at"\) VALUES \(1, '001_initial_schema',/m);
    expect(sql).not.toMatch(/^INSERT INTO "migrations" \(rowid,/m);
  });

  it('keeps draw order: elements at one z_index come back in the same rowid order', async () => {
    const source = await database();
    await seedStore(source.env);
    const { sql } = await exportDatabase(source.env);
    const order = (env: Env) => rows(env, "SELECT id FROM map_elements WHERE floor_id = 'f1' ORDER BY z_index ASC, rowid ASC");
    expect(await rows(source.env, "SELECT rowid FROM map_elements ORDER BY rowid")).toEqual([{ rowid: 1 }, { rowid: 3 }, { rowid: 4 }, { rowid: 5 }, { rowid: 6 }]);
    const target = await restore(sql, true);
    expect(await order(target.env)).toEqual(await order(source.env));
    // the shelf drawn again comes last, as it did before: rowid 6, not 2
    expect((await order(target.env)).map((r) => r.id)).toEqual(['e1', 'e3', 'e4', 'e5', 'e2']);
  });

  it('carries a WITHOUT ROWID table by its columns, and a table with no primary key by its rowid', async () => {
    const source = await database();
    await run(source.env, 'CREATE TABLE keyed (a TEXT, b INTEGER, v TEXT, PRIMARY KEY (a, b)) WITHOUT ROWID');
    await run(source.env, "INSERT INTO keyed VALUES ('k2', 1, 'second'), ('k1', 9, 'first'), ('k1', 1, ?)", bigText(100_000));
    await run(source.env, 'CREATE TABLE loose (label TEXT)');
    await run(source.env, "INSERT INTO loose VALUES ('one'), ('two')");
    await run(source.env, "DELETE FROM loose WHERE rowid = 1");
    await run(source.env, "INSERT INTO loose VALUES ('three')");
    const { sql } = await exportDatabase(source.env);
    expect(sql).toMatch(/^INSERT INTO "keyed" \("a", "b", "v"\) VALUES \('k1', 1, 'Ben''s "Cr/m); // the first piece rides in the INSERT
    expect(sql).not.toMatch(/^INSERT INTO "keyed" \(rowid,/m);
    expect(sql).toMatch(/^INSERT INTO "loose" \(rowid, "label"\) VALUES \(2, 'two'\), \(3, 'three'\);/m);
    const target = await restore(sql, true);
    expect(await rows(target.env, 'SELECT quote(a), quote(b), v FROM keyed ORDER BY a, b')).toEqual(await rows(source.env, 'SELECT quote(a), quote(b), v FROM keyed ORDER BY a, b'));
    expect(await rows(target.env, 'SELECT rowid, label FROM loose ORDER BY rowid')).toEqual([{ rowid: 2, label: 'two' }, { rowid: 3, label: 'three' }]);
  });
});

/* ---- rows share INSERT statements. One statement per row would have a restore of a
 * large store take minutes: D1 charges by the statement. ---- */

describe('packed rows', () => {
  it('share INSERT statements as full as D1 takes a statement — none past 100,000 bytes — and every row comes back', async () => {
    const source = await database();
    await seedStore(source.env);
    bulk(source, 3_000);
    const { sql, counts } = await exportDatabase(source.env);
    const sts = statements(sql);
    const inserts = sts.filter((s) => s.startsWith('INSERT INTO "products" ('));
    // 3,002 rows of about 200 bytes: a handful of statements, not three thousand
    expect(inserts.length).toBeGreaterThan(1);
    expect(inserts.length).toBeLessThan(12);
    expect(inserts[0]).toMatch(/^INSERT INTO "products" \(rowid, "id", "store_id", "category_id", "name", "brand", "sku", "barcode", "description", "price",/);
    expect(inserts[0]).toMatch(/\), \(\d+, 'p2', 's1', NULL, 'Oat Milk'/); // the second row rides in the first statement
    for (const statement of sts) expect(byteLength(statement), statement.slice(0, 60)).toBeLessThanOrEqual(100_000);
    // one statement is closed by the read it was packed in, not carried over a table's end
    expect(sts.filter((s) => s.startsWith('INSERT INTO "map_elements" (')).length).toBeGreaterThan(0);
    expect(sts.filter((s) => /^INSERT INTO "map_elements" .*\), \(3, 'e3'/.test(s))).toHaveLength(1);
    const target = await restore(sql, true);
    expect(counts.products).toBe(3_002);
    expect(await rows(target.env, 'SELECT * FROM products ORDER BY rowid')).toEqual(await rows(source.env, 'SELECT * FROM products ORDER BY rowid'));
  });

  it('a row whose value is appended is followed by its appends, wherever in a statement it sits', async () => {
    const source = await database();
    await seedStore(source.env); // snap-1: 250 KB, appended in pieces
    const small = JSON.stringify([{ id: 'x', floor_id: 'f1', type: 'shelf', shape: 'rect', geometry: { x: 0, y: 0, w: 1, h: 1, rot: 0 }, z_index: 0 }]);
    const snapshot = (id: string, value: string, at: number) =>
      run(source.env, "INSERT INTO floor_snapshots (id, floor_id, elements, element_count, created_at_ms) VALUES (?, 'f1', ?, 1, ?)", id, value, at);
    await snapshot('snap-2', small, 2);
    await snapshot('snap-3', bigText(250_000), 3);
    await snapshot('snap-4', small, 4);
    const sts = statements((await exportDatabase(source.env)).sql);
    const statementWith = (id: string) => sts.findIndex((s) => s.startsWith('INSERT INTO "floor_snapshots"') && s.includes(`'${id}'`));
    const appendsOf = (rowid: number) => sts.flatMap((s, i) => (s.startsWith('UPDATE "floor_snapshots" SET "elements" = "elements" || ') && s.endsWith(`WHERE rowid = ${rowid}`) ? [i] : []));
    // small rows are packed around the wide ones, and each wide row's pieces come right after its statement
    expect(statementWith('snap-1')).toBeLessThan(statementWith('snap-3'));
    expect(sts[statementWith('snap-1')]).toContain("'snap-2'");
    expect(sts[statementWith('snap-3')]).toContain("'snap-4'");
    for (const [id, rowid] of [['snap-1', 1], ['snap-3', 3]] as const) {
      const at = statementWith(id);
      expect(appendsOf(rowid).length).toBeGreaterThan(3);
      for (const append of appendsOf(rowid)) {
        expect(append).toBeGreaterThan(at);
        expect(append).toBeLessThan(statementWith('snap-3') === at ? sts.length : statementWith('snap-3'));
      }
    }
    expect(await rows((await restore((await exportDatabase(source.env)).sql, true)).env, 'SELECT id, length(elements) AS bytes FROM floor_snapshots ORDER BY rowid')).toEqual(
      await rows(source.env, 'SELECT id, length(elements) AS bytes FROM floor_snapshots ORDER BY rowid')
    );
  });
});

/* ---- full-text search ---- */

describe('the full-text index', () => {
  it('creates the virtual table, leaves its shadow tables out, and rebuilds the index once the data is in', async () => {
    const source = await database();
    await seedStore(source.env);
    const { sql } = await exportDatabase(source.env);
    expect(sql).toContain('CREATE VIRTUAL TABLE products_fts USING fts5(');
    for (const shadow of ['products_fts_data', 'products_fts_idx', 'products_fts_docsize', 'products_fts_config', 'products_fts_content']) {
      expect(sql, shadow).not.toContain(shadow);
    }
    const sts = statements(sql);
    const lastProduct = Math.max(...sts.flatMap((s, i) => (s.startsWith('INSERT INTO "products" ') ? [i] : [])));
    const trigger = sts.findIndex((s) => s.startsWith('CREATE TRIGGER products_fts_ins'));
    const fill = sts.findIndex((s) => s.startsWith('INSERT INTO products_fts (rowid, name, brand, sku, barcode, category_name)'));
    // data first (no trigger fires while it loads, and no index is maintained row by row), then triggers, then the fill
    expect(lastProduct).toBeGreaterThan(0);
    expect(trigger).toBeGreaterThan(lastProduct);
    expect(fill).toBeGreaterThan(trigger);
    expect(sts[fill]).toContain("FROM products p LEFT JOIN categories c ON c.id = p.category_id");
    // the join the public search route makes resolves, on the rowids the products kept
    const target = await restore(sql, true);
    expect(await rows(target.env, "SELECT p.id FROM products p JOIN products_fts fts ON fts.rowid = p.rowid WHERE products_fts MATCH 'brulee*'")).toEqual([{ id: 'p1' }]);
    expect(await rows(target.env, "SELECT p.id FROM products p JOIN products_fts fts ON fts.rowid = p.rowid WHERE products_fts MATCH 'oat'")).toEqual([{ id: 'p2' }]);
    // and the restored triggers keep it current
    await run(target.env, "INSERT INTO products (id, store_id, name) VALUES ('p3', 's1', 'Rye Bread')");
    expect(await rows(target.env, "SELECT p.id FROM products p JOIN products_fts fts ON fts.rowid = p.rowid WHERE products_fts MATCH 'rye'")).toEqual([{ id: 'p3' }]);
  });
});

/* ---- values ---- */

describe('values', () => {
  it('writes every kind of value back the way it was: NULL, integers, reals, text, blobs, text with a NUL, integers past 2^53', async () => {
    const source = await database();
    await run(source.env, 'CREATE TABLE vals (a, b, c, d, e, f, g)');
    const insert = (sql: string, ...params: unknown[]) => run(source.env, sql, ...params);
    await insert("INSERT INTO vals VALUES (NULL, 7, 2.5, 'plain', X'00ff10', NULL, NULL)");
    await insert("INSERT INTO vals VALUES (1, -3, 40.0, 'it''s', X'', 1, ?)", 'a\0b');
    await insert("INSERT INTO vals VALUES (0, 0, 0.5, ?, NULL, 9223372036854775807, ?)", 'line\nbreak\ttab', 'x');
    await insert("INSERT INTO vals VALUES (9007199254740993, 2.0, 1e300, '日本語', X'deadbeef', -9223372036854775807, 'z')");
    await insert('INSERT INTO vals VALUES (?, 0.1, 1e-7, ?, ?, 5, ?)', 9007199254740992, '', new Uint8Array([0, 255, 1]), 'w');
    const { sql } = await exportDatabase(source.env);
    const quoted = (env: Env) => rows(env, 'SELECT quote(a) a, quote(b) b, quote(c) c, quote(d) d, quote(e) e, quote(f) f, quote(g) g FROM vals ORDER BY rowid');
    const before = await quoted(source.env);
    expect(before[1]).toMatchObject({ c: '40.0', e: "X''" }); // a real stays a real, an empty blob stays a blob
    expect(before[3]).toMatchObject({ a: '9007199254740993', f: '-9223372036854775807' });
    const target = await restore(sql, true);
    expect(await quoted(target.env)).toEqual(before);
    expect(await quoted(target.env)).toEqual(before); // twice, so the comparison itself is not vacuous
  });

  it('counts a BLOB four times its bytes in the plan, so a table of them is read a few rows at a time', async () => {
    const source = await database();
    await run(source.env, 'CREATE TABLE payloads (id INTEGER PRIMARY KEY, payload BLOB)');
    const blob = new Uint8Array(100_000);
    for (let at = 0; at < blob.length; at += 60_000) crypto.getRandomValues(blob.subarray(at, at + 60_000));
    await run(source.env, 'INSERT INTO payloads (payload) VALUES (?)', blob);
    // 31 more of it: 3.2 MB, which a page of text would hold in one read
    source.db.exec('BEGIN');
    for (let i = 0; i < 31; i++) source.db.prepare('INSERT INTO payloads (payload) VALUES (?)').run(blob);
    source.db.exec('COMMIT');
    const plan = await planBackup(source.env);
    expect(plan.pages.payloads).toBe(2); // 12.8 MB as the plan counts it, at 8 MB a batch: two pages of 20 and 12 rows
    // …never in one read: the pages sit in two different batches
    const batchesWith = plan.reads.map((batch, i) => (batch.some(({ table }) => table.name === 'payloads') ? i : -1)).filter((i) => i >= 0);
    expect(new Set(batchesWith).size).toBe(2);
    const { sql } = await exportDatabase(source.env);
    const target = await restore(sql, true);
    expect(await rows(target.env, 'SELECT id, hex(payload) AS hex FROM payloads ORDER BY rowid')).toEqual(await rows(source.env, 'SELECT id, hex(payload) AS hex FROM payloads ORDER BY rowid'));
  });

  it("carries a semicolon, quotes, the word BEGIN and what looks like a comment inside a value", async () => {
    const source = await database();
    await seedStore(source.env);
    const { sql } = await exportDatabase(source.env);
    const target = await restore(sql, true);
    expect(await rows(target.env, "SELECT name, brand FROM products WHERE id = 'p1'")).toEqual([{ name: AWKWARD, brand: "O'Brien – Sélection" }]);
    expect(await rows(target.env, 'SELECT description FROM stores')).toEqual([{ description: "Aisle 3; -- it's fine /* not a comment */" }]);
  });
});

/* ---- values too big for one statement: D1 refuses a statement past 100,000 bytes ---- */

describe('oversized values', () => {
  it('inserts one in pieces, every statement under 100,000 bytes, and gets it back byte for byte', async () => {
    const source = await database();
    const { big } = await seedStore(source.env);
    const { sql } = await exportDatabase(source.env);
    const sts = statements(sql);
    const insertHead = 'INSERT INTO "floor_snapshots" (rowid, "id", "floor_id", "elements", "element_count", "created_at_ms")';
    const insert = sts.find((s) => s.startsWith(insertHead))!;
    const pieces = sts.filter((s) => s.startsWith('UPDATE "floor_snapshots" SET "elements" = "elements" || '));
    expect(pieces.length).toBeGreaterThan(3);
    const sizes = [insert, ...pieces].map(byteLength);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(100_000);
    expect(Math.max(...sizes)).toBeGreaterThan(45_000); // the pieces are as large as they may be
    // the first piece rides in the INSERT, the rest are appended in order
    expect(insert).toMatch(/^INSERT INTO "floor_snapshots" \(rowid, "id", "floor_id", "elements", "element_count", "created_at_ms"\) VALUES \(1, 'snap-1', 'f1', 'Ben''s "Cr/);
    const rejoined = [insert.match(/VALUES \(1, 'snap-1', 'f1', '(.*)', 1, 1700000000000\)$/)?.[1], ...pieces.map((p) => p.match(/ \|\| '(.*)' WHERE rowid = 1$/)?.[1])]
      .join('')
      .replace(/''/g, "'");
    expect(rejoined).toBe(big);
    const target = await restore(sql, true);
    expect(await rows(target.env, "SELECT elements, typeof(elements) AS type FROM floor_snapshots")).toEqual([{ elements: big, type: 'text' }]);
  });

  it('finds the row it appends to by rowid — or, in a WITHOUT ROWID table, by primary key', async () => {
    const source = await database();
    await seedStore(source.env);
    await run(source.env, 'CREATE TABLE keyed (a TEXT, b INTEGER, v TEXT, PRIMARY KEY (a, b)) WITHOUT ROWID');
    await run(source.env, "INSERT INTO keyed VALUES ('k1', 1, ?), ('k1', 7, 'other'), ('k2', 1, ?)", bigText(100_000), bigText(100_000));
    await run(source.env, 'CREATE TABLE loose (label TEXT, v TEXT)');
    await run(source.env, "INSERT INTO loose VALUES ('first', ?), ('second', 'tiny')", bigText(100_000));
    const sts = statements((await exportDatabase(source.env)).sql);
    const appends = (table: string) => sts.filter((s) => s.startsWith(`UPDATE "${table}" SET`)).map((s) => s.replace(/^.* WHERE /, 'WHERE '));
    expect(new Set(appends('floor_snapshots'))).toEqual(new Set(['WHERE rowid = 1']));
    expect(new Set(appends('keyed'))).toEqual(new Set(["WHERE \"a\" = 'k1' AND \"b\" = 1", "WHERE \"a\" = 'k2' AND \"b\" = 1"]));
    // no primary key to go by: the rowid is all a table has
    expect(new Set(appends('loose'))).toEqual(new Set(['WHERE rowid = 1']));
  });

  it('keeps a row with several oversized columns, and a big blob, under the limit and true to type', async () => {
    const source = await database();
    await run(source.env, 'CREATE TABLE wide (id TEXT PRIMARY KEY, one TEXT, two TEXT, payload BLOB)');
    // incompressible on purpose: 100 KB that cannot be mistaken for text
    const blob = new Uint8Array(100_000);
    for (let at = 0; at < blob.length; at += 60_000) crypto.getRandomValues(blob.subarray(at, at + 60_000)); // getRandomValues takes 64 KB at a time
    await run(source.env, "INSERT INTO wide VALUES ('w1', ?, ?, ?)", bigText(100_000), bigText(100_000), blob);
    const { sql } = await exportDatabase(source.env);
    const sts = statements(sql);
    const mine = sts.filter((s) => /"wide"/.test(s));
    expect(Math.max(...mine.map(byteLength))).toBeLessThanOrEqual(100_000);
    // the INSERT cannot carry a first piece of every oversized column: what does not fit starts empty
    expect(byteLength(mine[0]!)).toBeLessThanOrEqual(60_000);
    const target = await restore(sql, true);
    expect(await rows(target.env, 'SELECT one, two FROM wide')).toEqual(await rows(source.env, 'SELECT one, two FROM wide'));
    expect(await rows(target.env, 'SELECT typeof(payload) AS type, hex(payload) AS hex FROM wide')).toEqual(await rows(source.env, 'SELECT typeof(payload) AS type, hex(payload) AS hex FROM wide'));
  });

  it('cuts a long value between characters, never inside one', async () => {
    const source = await database();
    await seedStore(source.env);
    const emoji = '😀'.repeat(20_000); // 80,000 bytes: two pieces
    await run(source.env, "INSERT INTO floor_snapshots (id, floor_id, elements, element_count, created_at_ms) VALUES ('snap-2', 'f1', ?, 1, 1700000000001)", emoji);
    const target = await restore((await exportDatabase(source.env)).sql, true);
    expect(await rows(target.env, "SELECT elements FROM floor_snapshots WHERE id = 'snap-2'")).toEqual([{ elements: emoji }]);
  });
});

/* ---- the read side: one cron invocation, 50 queries on the Free plan, a batch being one of them ---- */

describe('reading within the query budget', () => {
  it('reads in batches — one query each — so the whole dump stays inside the budget with every row accounted for', async () => {
    const source = await database();
    await seedStore(source.env);
    bulk(source, 25_000); // two pages of products and two of their pins
    const spy = spyOn(source.env);
    const plan = await planBackup(source.env);
    const chunks: string[] = [];
    for await (const chunk of dumpChunks(source.env, plan)) chunks.push(chunk);
    const sql = chunks.join('');
    const pages = Object.values(plan.pages).reduce((sum, n) => sum + n, 0);
    expect(pages).toBeGreaterThan(10);
    // three for the schema and the plan (every table's columns and keys in one
    // batch), then one query per read batch: far inside the 50 the Free plan allows
    expect(plan.reads.length).toBeLessThanOrEqual(8);
    expect(spy.queries[0]).toMatch(/FROM sqlite_master m/);
    expect(spy.queries.slice(1)).toEqual([...Array(plan.reads.length + 2).fill('batch')]);
    expect(spy.queries.length).toBeLessThanOrEqual(44);
    // the pages of a dozen narrow tables are one query; a wide one's are its own
    expect(plan.reads.length).toBeLessThan(pages);
    expect(Math.max(...spy.batches)).toBeGreaterThan(10);
    for (const batch of plan.reads) {
      expect(batch.length, 'statements').toBeLessThanOrEqual(30);
      expect(batch.reduce((sum, { page }) => sum + page.rows, 0), 'rows').toBeLessThanOrEqual(20_000);
      expect(batch.reduce((sum, { page }) => sum + page.bytes, 0), 'bytes').toBeLessThanOrEqual(8 * 1024 * 1024 + 200); // plus one narrow row
    }
    // and what was read is what was planned, and what a restore gets back
    const counts = plan.manifest.counts;
    expect(counts.products).toBe(25_002);
    expect(spy.pageBytes).toHaveLength(pages);
    const target = await restore(sql, true);
    expect(await n(target.env, 'product_locations')).toBe(25_002);
    expect(await verifyRestore(target.env, manifestOf(counts))).toEqual([]);
  }, 60_000);

  it('cuts a page of wide rows by bytes, not by rows', async () => {
    const BATCH_BYTES = 8 * 1024 * 1024; // src/backup.ts: a read batch holds at most this, plus the one row that crossed a boundary
    const source = await database();
    await seedStore(source.env);
    const fat = bigText(300_000);
    for (let i = 0; i < 60; i++) { // 18 MB of snapshots
      await run(source.env, "INSERT INTO floor_snapshots (id, floor_id, elements, element_count, created_at_ms) VALUES (?, 'f1', ?, 1, ?)", `fat-${i}`, `${i} ${fat}`, 1700000001000 + i);
    }
    const plan = await planBackup(source.env);
    // 61 rows would be one page by row count; 18 MB is not one page by bytes
    expect(plan.pages.floor_snapshots).toBeGreaterThanOrEqual(3);
    const spy = spyOn(source.env);
    const { sql } = await exportDatabase(source.env);
    const snapshotPages = spy.pageBytes.filter((bytes) => bytes > 100_000);
    expect(snapshotPages).toHaveLength(plan.pages.floor_snapshots);
    for (const bytes of snapshotPages) expect(bytes).toBeLessThanOrEqual(BATCH_BYTES + byteLength(fat));
    // no batch carries more than one of them
    const wide = plan.reads.filter((batch) => batch.some(({ table }) => table.name === 'floor_snapshots'));
    expect(wide).toHaveLength(plan.pages.floor_snapshots);
    const target = await restore(sql, true);
    expect(await n(target.env, 'floor_snapshots')).toBe(61);
  }, 30_000);

  it('when a table cannot fit the budget, dumps what fits of it and records the shortfall in the manifest', async () => {
    const source = await database();
    await seedStore(source.env);
    const fat = bigText(500_000);
    for (let i = 0; i < 20; i++) { // 10 MB of snapshots: a page — a batch — each at 200 KB a batch
      await run(source.env, "INSERT INTO floor_snapshots (id, floor_id, elements, element_count, created_at_ms) VALUES (?, 'f1', ?, 1, ?)", `fat-${i}`, `${i} ${fat}`, 1700000001000 + i);
    }
    // every other table's page shares one batch; each snapshot page is a batch
    // alone: twelve batches leave room for ten of the twenty-one
    const limits: DumpLimits = { readBudget: 12, batchBytes: 200_000 };
    const { sql, counts, skipped, manifest } = await exportDatabase(source.env, limits);
    const whole = await exportDatabase(source.env);
    expect(whole.counts.floor_snapshots).toBe(21);
    expect(counts.floor_snapshots).toBeGreaterThan(0); // its first pages are in
    expect(counts.floor_snapshots).toBeLessThan(21);
    // …and nothing else gave anything up: every other table is whole
    expect(counts).toEqual({ ...whole.counts, floor_snapshots: counts.floor_snapshots });
    expect(skipped).toEqual({
      media: { rows: 1, reason: expect.stringContaining('load-demo-photos.mjs') },
      floor_snapshots: { rows: 21 - counts.floor_snapshots!, reason: expect.stringMatching(/read budget.*12/) },
    });
    expect(skipped.floor_snapshots?.reason).toMatch(/after its first \d+ pages/);
    const plan = await planBackup(source.env, limits);
    expect(plan.reads).toHaveLength(12); // the budget, spent to the last query
    const target = await restore(sql, true);
    expect(await verifyRestore(target.env, manifest)).toEqual([]);
    expect(await rows(target.env, 'PRAGMA foreign_key_check')).toEqual([]);
    expect(await n(target.env, 'products')).toBe(2);
  });

  it('never cuts short a table that others point at: it is left out with everything that depends on it', async () => {
    const source = await database();
    await seedStore(source.env);
    // two products too wide for a batch: at 300 KB a batch, products takes three
    for (const id of ['wide-1', 'wide-2']) {
      await run(source.env, "INSERT INTO products (id, store_id, name, description) VALUES (?, 's1', ?, ?)", id, id, bigText(400_000));
    }
    await run(source.env, "INSERT INTO stock_levels (product_id, quantity) VALUES ('p1', 3)");
    const whole = await planBackup(source.env, { readBudget: 40, batchBytes: 300_000 });
    expect(whole.pages.products).toBe(3);
    // a budget of one batch: every narrow table's page fits in it, and nothing is left for the rest of products
    const limits: DumpLimits = { readBudget: 1, batchBytes: 300_000 };
    const { sql, counts, skipped } = await exportDatabase(source.env, limits);
    expect(skipped.products).toEqual({ rows: 4, reason: expect.stringMatching(/read budget.*other tables point at it/) });
    // rows pointing at nothing are never written: the pins and the stock go with their products
    for (const dependent of ['product_locations', 'stock_levels']) {
      expect(skipped[dependent], dependent).toMatchObject({ reason: expect.stringContaining('products') });
    }
    expect(skipped.product_locations?.rows).toBe(2);
    expect(skipped.stock_levels?.rows).toBe(1);
    // …and every other table is whole
    expect(counts).toEqual({ ...whole.manifest.counts, products: 0, product_locations: 0, stock_levels: 0, products_fts: 0 });
    const target = await restore(sql, true);
    expect(await rows(target.env, 'PRAGMA foreign_key_check')).toEqual([]);
    expect(await verifyRestore(target.env, manifestOf(counts))).toEqual([]);
  }, 30_000);

  it('leaves out a row written after the dump began, and still holds the counts it promised', async () => {
    const source = await database();
    await seedStore(source.env);
    beforePage(source.env, 'products', () => run(source.env, "INSERT INTO products (id, store_id, name) VALUES ('late', 's1', 'Written while the dump ran')"));
    const { sql, counts } = await exportDatabase(source.env);
    expect(counts.products).toBe(2);
    expect(sql).not.toContain("'late'");
  });

  it('refuses a dump that a deleted row has shifted under it', async () => {
    const source = await database();
    await seedStore(source.env);
    bulk(source, 50);
    beforePage(source.env, 'product_locations', () => run(source.env, "DELETE FROM product_locations WHERE id = 'l2'"));
    await expect(exportDatabase(source.env)).rejects.toThrow(/product_locations changed while it was being read/);
  });
});

/* ---- The splitter a restore relies on. A dump carries user text, so a ';',
 * a quote or the word BEGIN inside a value must not read as syntax. ---- */

describe('splitStatements', () => {
  it("keeps a ';' inside a string value in its statement", () => {
    const sql = "INSERT INTO products (name) VALUES ('Ben;s; cookies');\nINSERT INTO products (name) VALUES ('x');\n";
    expect(splitStatements(sql)).toEqual([
      "INSERT INTO products (name) VALUES ('Ben;s; cookies')",
      "INSERT INTO products (name) VALUES ('x')",
    ]);
  });

  it("an escaped quote does not end the string — and what follows the ';' still belongs to it", () => {
    const sql = "INSERT INTO products (name) VALUES ('it''s; fine');\nUPDATE products SET brand = 'O''Brien; Bros' WHERE 1;";
    expect(splitStatements(sql)).toEqual([
      "INSERT INTO products (name) VALUES ('it''s; fine')",
      "UPDATE products SET brand = 'O''Brien; Bros' WHERE 1",
    ]);
  });

  it('the word BEGIN inside a value does not open a trigger body', () => {
    const sql = "INSERT INTO floors (name) VALUES ('BEGIN here');\nINSERT INTO floors (name) VALUES ('elsewhere');\nSELECT 1;";
    expect(splitStatements(sql)).toHaveLength(3);
  });

  it('an END inside a trigger body’s string value does not close the body', () => {
    const trigger = "CREATE TRIGGER t_ins AFTER INSERT ON products BEGIN\n  INSERT INTO log (note) VALUES ('THE END; really');\nEND";
    expect(splitStatements(`${trigger};\nSELECT 1;`)).toEqual([trigger, 'SELECT 1']);
  });

  it('a BEGIN inside a trigger body’s string value does not leave the body open', () => {
    const trigger = "CREATE TRIGGER t_upd AFTER UPDATE ON products BEGIN\n  UPDATE log SET note = 'BEGIN; again' WHERE 1;\nEND";
    expect(splitStatements(`${trigger};\nSELECT 2;`)).toEqual([trigger, 'SELECT 2']);
  });

  it('reads comments as comments: a semicolon or a keyword in one is not syntax, and one alone is not a statement', () => {
    const sql = [
      '-- taken 2026-12-05; BEGIN',
      'PRAGMA defer_foreign_keys = true;',
      'SELECT 1; -- trailing; END',
      '/* block; BEGIN */',
      '-- storemap-backup {"takenAt":"2026-12-05T08:00:00.000Z"}',
      '',
    ].join('\n');
    // the header comment rides along with the first statement, as in a migration;
    // everything after `SELECT 1;` is comments — and so is not a statement
    expect(splitStatements(sql)).toEqual([
      '-- taken 2026-12-05; BEGIN\nPRAGMA defer_foreign_keys = true',
      'SELECT 1',
    ]);
  });

  it("a quoted identifier is a name, not syntax", () => {
    const sql = 'INSERT INTO "a;b" ("x""y") VALUES (1);\nSELECT 2;';
    expect(splitStatements(sql)).toEqual(['INSERT INTO "a;b" ("x""y") VALUES (1)', 'SELECT 2']);
  });
});

/* ---- The operator's drill (scripts/restore-drill.mjs) with its commands
 * recorded: what it runs, and what it makes of the answers. The real thing,
 * through wrangler itself, is in test/integration/backup.test.ts. ---- */

describe('the restore drill script', () => {
  /** A drill on the seeded store's dump: every command recorded, each answered as `answers` says. */
  async function drill(argv: string[], answers: { counts?: Record<string, number | undefined>; dangling?: Record<string, unknown>[]; fails?: 'fetch' | 'restore' } = {}) {
    const source = await database();
    await seedStore(source.env);
    const { sql, manifest } = await exportDatabase(source.env);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'storemap-drill-test-'));
    made.push(tmp);
    const file = path.join(tmp, 'backup.sql.gz'); // the dump in hand: --file names it, whatever the test says
    fs.writeFileSync(file, gzipSync(sql));
    const at = argv.indexOf('--file');
    if (argv[at + 1] && !argv[at + 1].startsWith('--')) argv = [...argv.slice(0, at + 1), file, ...argv.slice(at + 2)];
    const calls: { command: string; args: string[]; cwd?: string; capture?: boolean | 'binary' }[] = [];
    const lines: string[] = [];
    const warnings: string[] = [];
    const written: { config: unknown; dump: string }[] = [];
    const live = { ...manifest.counts, ...answers.counts };
    const code = await restoreDrill({
      argv,
      tmp,
      log: (line) => lines.push(line),
      warn: (line) => warnings.push(line),
      run: async (command, args, options) => {
        calls.push({ command, args, cwd: options?.cwd, capture: options?.capture });
        if (answers.fails === 'fetch' && args.includes('r2')) return { status: 1, stdout: Buffer.alloc(0) };
        if (answers.fails === 'restore' && args.includes('--file')) return { status: 1, stdout: 'Error: a statement failed' };
        if (args.includes('r2')) return { status: 0, stdout: gzipSync(sql) };
        if (args.includes('--file')) {
          written.push({ config: JSON.parse(fs.readFileSync(args[args.indexOf('--config') + 1]!, 'utf8')), dump: fs.readFileSync(args[args.indexOf('--file') + 1]!, 'utf8') });
          return { status: 0, stdout: 'wrangler 4.151.2\n89 commands executed successfully.\n' };
        }
        return {
          status: 0,
          stdout: JSON.stringify([
            { results: [Object.fromEntries(Object.keys(manifest.counts).map((table, i) => [`n${i}`, live[table]]))] },
            { results: answers.dangling ?? [] },
          ]),
        };
      },
    });
    return { code, calls, lines, warnings, manifest, sql, tmp, written };
  }

  it('restores a dump in hand into a throwaway local D1, by the operator’s own command, and sets every live count beside the manifest’s', async () => {
    const { code, calls, lines, warnings, manifest, sql, tmp, written } = await drill(['--file', 'anywhere.sql.gz']);
    expect(code).toBe(0);
    // two commands, both against the throwaway database: the dump, then one statement counting every table
    expect(calls.map(({ args }) => args.slice(0, 5))).toEqual([
      [expect.stringMatching(/wrangler\/bin\/wrangler\.js$/), 'd1', 'execute', 'storemap-restore-drill', '--local'],
      [expect.stringMatching(/wrangler\/bin\/wrangler\.js$/), 'd1', 'execute', 'storemap-restore-drill', '--local'],
    ]);
    for (const call of calls) {
      expect(call.command).toBe(process.execPath);
      expect(call.args).not.toContain('--remote');
      expect(call.cwd).toMatch(new RegExp(`^${tmp}`));
      expect(call.args[call.args.indexOf('--persist-to') + 1]).toMatch(new RegExp(`^${tmp}`));
    }
    expect(calls[0]!.args.slice(-2)[0]).toBe('--file');
    expect(calls[0]!.args.at(-1)).toMatch(new RegExp(`^${tmp}/storemap-restore-drill-[^/]+/dump\\.sql$`));
    expect(calls[1]!.args.slice(-1)).toEqual(['--json']);
    expect(calls[1]!.args.at(-3)).toBe('--command');
    expect(calls[1]!.args.at(-2)).toMatch(/^SELECT \(SELECT COUNT\(\*\) FROM "app_settings"\) AS "n0", .+; PRAGMA foreign_key_check;$/);
    // a config made for the occasion — one binding, an id of its own — and the dump, as it was
    expect(written).toHaveLength(1);
    expect(written[0]!.config).toEqual({ name: 'storemap-restore-drill', d1_databases: [{ binding: 'DB', database_name: 'storemap-restore-drill', database_id: expect.stringMatching(/^[0-9a-f-]{36}$/) }] });
    expect(written[0]!.dump).toBe(sql);
    // the report: a line a table, the skipped named, and the verdict
    expect(lines[0]).toBe('89 commands executed successfully.');
    for (const table of Object.keys(manifest.counts)) expect(lines.find((line) => line.startsWith(`${table} `)), table).toMatch(/^\S+\s+\d+\s+\d+\s+ok$/);
    expect(lines.find((line) => line.startsWith('media '))).toBeUndefined();
    expect(lines.some((line) => line.startsWith('not in the dump: 1 rows of media'))).toBe(true);
    expect(lines.at(-1)).toBe('every table is at its manifest count, and every foreign key resolves');
    expect(warnings).toEqual([]);
    // and the throwaway database is gone: this test's own dump is all that is left here
    expect(fs.readdirSync(tmp)).toEqual(['backup.sql.gz']);
  });

  it('fails the drill on a table that is not at its manifest count — and says which', async () => {
    const { code, lines } = await drill(['--file', 'x.sql.gz'], { counts: { products: 1, stores: undefined } });
    expect(code).toBe(1);
    expect(lines.find((line) => line.startsWith('products '))).toMatch(/^products\s+2\s+1\s+MISMATCH$/);
    expect(lines.find((line) => line.startsWith('stores '))).toMatch(/^stores\s+1\s+MISSING\s+MISMATCH$/);
    expect(lines.at(-1)).toMatch(/^2 checks? do not match the manifest/);
  });

  it('fails it on a foreign key that points at nothing', async () => {
    const { code, lines } = await drill(['--file', 'x.sql.gz'], { dangling: [{ table: 'products', rowid: 1, parent: 'stores', fkid: 0 }] });
    expect(code).toBe(1);
    expect(lines).toContain('foreign keys: 1 pointing at a row that is not there   MISMATCH');
    expect(lines.at(-1)).toMatch(/^1 check does not match the manifest/);
  });

  it('reads the bucket only with --remote and a key — one read, and no other command carries the flag', async () => {
    const key = 'backups/storemap-2026-12-05T08-00-00-000Z.sql.gz';
    const { code, calls, lines } = await drill(['--remote', '--key', key]);
    expect(code).toBe(0);
    expect(calls[0]).toMatchObject({ command: process.execPath, capture: 'binary', args: [expect.stringMatching(/wrangler\.js$/), 'r2', 'object', 'get', `storemap-media/${key}`, '--remote', '--pipe'] });
    expect(calls.slice(1).map(({ args }) => args.slice(1, 5))).toEqual([
      ['d1', 'execute', 'storemap-restore-drill', '--local'],
      ['d1', 'execute', 'storemap-restore-drill', '--local'],
    ]);
    expect(calls.filter(({ args }) => args.includes('--remote'))).toHaveLength(1);
    expect(lines[0]).toBe(`fetching storemap-media/${key} from the bucket (a read)…`);
    expect(lines.at(-1)).toBe('every table is at its manifest count, and every foreign key resolves');
    // another bucket is the operator's to name
    const other = await drill(['--remote', '--key', key, '--bucket', 'media-eu']);
    expect(other.calls[0]!.args[4]).toBe(`media-eu/${key}`);
  });

  it('refuses what it must not: a key without --remote, --remote without a key, both sources, an unknown flag, a bogus key', async () => {
    const refuse = async (argv: string[]) => {
      const run = await drill(argv);
      expect(run.code, argv.join(' ')).toBe(2);
      expect(run.calls, argv.join(' ')).toEqual([]);
      expect(run.warnings.at(-1), argv.join(' ')).toContain('Usage, from worker/:');
      return run.warnings[0]!;
    };
    expect(await refuse([])).toMatch(/nothing to restore/);
    expect(await refuse(['--remote'])).toMatch(/--remote needs --key/);
    expect(await refuse(['--key', 'backups/x.sql.gz'])).toMatch(/--key .* needs --remote/);
    expect(await refuse(['--file', 'x.sql.gz', '--remote', '--key', 'backups/x.sql.gz'])).toMatch(/one of the two/);
    expect(await refuse(['--file', 'x.sql.gz', '--yes'])).toMatch(/unknown argument --yes/);
    expect(await refuse(['--file'])).toMatch(/--file needs a value/);
    expect(await refuse(['--remote', '--key', '../secrets'])).toMatch(/not an object name/);
  });

  it('a command that fails is a failed drill, and says so', async () => {
    const restore = await drill(['--file', 'x.sql.gz'], { fails: 'restore' });
    expect(restore.code).toBe(1);
    expect(restore.warnings).toEqual(['restore-drill: the restore did not complete (exit 1):\nError: a statement failed']);
    const fetch = await drill(['--remote', '--key', 'backups/x.sql.gz'], { fails: 'fetch' });
    expect(fetch.code).toBe(1);
    expect(fetch.warnings).toEqual(['restore-drill: could not fetch storemap-media/backups/x.sql.gz (exit 1)']);
  });

  it('does not trust a file that is not a StoreMap backup', async () => {
    const source = await database();
    await seedStore(source.env);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'storemap-drill-test-'));
    made.push(dir);
    const lines: string[] = [];
    const warnings: string[] = [];
    const calls: unknown[] = [];
    const run = async () => {
      calls.push(1);
      return { status: 0, stdout: '' };
    };
    for (const [name, bytes] of [
      ['not-gzip', Buffer.from('PRAGMA defer_foreign_keys = true;')],
      ['no-manifest', gzipSync('CREATE TABLE t (a);')],
      ['bad-manifest', gzipSync('SELECT 1;\n-- storemap-backup {"takenAt": 1}')],
    ] as const) {
      const file = path.join(dir, `${name}.sql.gz`);
      fs.writeFileSync(file, bytes);
      const code = await restoreDrill({ argv: ['--file', file], tmp: dir, run, log: (line) => lines.push(line), warn: (line) => warnings.push(line) });
      expect(code, name).toBe(1);
    }
    expect(calls).toEqual([]);
    expect(warnings[0]).toMatch(new RegExp(`^restore-drill: ${dir}/not-gzip\\.sql\\.gz is not a gzipped dump: `));
    expect(warnings.slice(1)).toEqual([
      `restore-drill: ${dir}/no-manifest.sql.gz does not end with a StoreMap backup manifest — not restoring it`,
      `restore-drill: ${dir}/bad-manifest.sql.gz does not end with a StoreMap backup manifest — not restoring it`,
    ]);
    expect(fs.readdirSync(dir).sort()).toEqual(['bad-manifest.sql.gz', 'no-manifest.sql.gz', 'not-gzip.sql.gz']); // nothing was made for a restore
  });
});
