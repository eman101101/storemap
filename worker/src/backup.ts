/**
 * Backup: the Worker dumps its own database to R2, on the hourly cron.
 *
 * D1 is the only copy of user data. Its Time Travel (30 days) answers "I broke
 * the data an hour ago"; this is the independent copy for the day the database
 * itself is gone. It needs no secret and no infrastructure beyond what the
 * Worker already has: the cron reads the tables and writes one gzipped SQLite
 * script under backups/ in the media bucket, one object per dump, 14 kept.
 *
 * The dump has to fit one invocation of that cron — on the Free plan's limits,
 * the owner's plan being unknown: 50 queries to D1, 128 MB of memory. So it is
 * planned before a row is read (three queries say what every table holds), then
 * read as at most 40 batches, none heavier than 8 MiB or holding more than
 * 20,000 rows. D1 counts a batch as one query, so the pages of a dozen narrow
 * tables are one query, and a 240,000-row store takes about fifteen. What does
 * not fit is left out and named in the manifest; nothing is guessed at.
 *
 * A dump holds what D1 holds — app_settings, with the session secret and the
 * Shopify credential key, among it. Treat a dump exactly like the database.
 */
import type { Env } from './config';
import { splitStatements } from './migrate';

export interface BackupManifest {
  /** When the dump began — the instant its row counts describe. */
  takenAt: string;
  /** table → the rows the dump recreates. */
  counts: Record<string, number>;
  /** table → the rows of it the dump does not hold, and why. */
  skipped: Record<string, { rows: number; reason: string }>;
}

/** What one dump may spend. */
export interface DumpLimits {
  /** Read batches. The schema and the plan take three queries; these are the
   *  rest of the 50 D1 answers an invocation on the Free plan gets — and a
   *  batch is one of them, whatever it carries. */
  readBudget: number;
  /** A read batch never weighs more than this, plus the one row that crossed
   *  a boundary: well under D1's 50 MB result cap, and a small share of the
   *  Worker's memory. */
  batchBytes: number;
}
export const DUMP_LIMITS: DumpLimits = { readBudget: 40, batchBytes: 8 * 1024 * 1024 };

/** Nor holds a batch more rows than this, however little they weigh: each comes back an object. */
const BATCH_ROWS_MAX = 20_000;
/** …nor more statements: a narrow table is one page, and a score of them fit. */
const BATCH_STATEMENTS_MAX = 30;
/** Statements of the schema and the plan, sent side by side: one per table, a handful more. */
const LOOKUPS_PER_BATCH = 50;
/** A WITHOUT ROWID table is read by primary key, this many rows at a time (the schema has none). */
const KEYED_PAGE_ROWS = 500;
/** D1 refuses a statement past 100,000 bytes: a longer value goes in, in pieces… */
const CHUNK_BYTES = 48_000;
/** …and no more rows are packed into one INSERT than leave the statement under that. */
const INSERT_BYTES = 96_000;
/** One piece of the dump's text: statements totalling about a megabyte. */
const TEXT_BYTES = 1024 * 1024;
/** Less room than this beside what a row already carries, and an oversized value starts empty. */
const MIN_PIECE_BYTES = 2_000;
/** R2 takes a multipart part from 5 MiB; the last part may be smaller. */
const PART_BYTES = 5 * 1024 * 1024;
/** A backup every 20 hours — a day, checked hourly — and the last 14 kept: two weeks. */
export const BACKUP_EVERY_MS = 20 * 60 * 60 * 1000;
export const KEEP_BACKUPS = 14;
const PREFIX = 'backups/';
const KEY_STAMP = /^storemap-(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)\.sql\.gz$/;

/**
 * Tables whose rows are not the dump's to carry. The example stores' product
 * photos (`media`, served by src/media.ts) are a static set: loaded into the
 * database once, and never written through the app. The photo files are not in
 * this repository — their one offline copy is a local folder named `grocerymapsdemo` on the owner's machine,
 * with the loader that writes them (load-demo-photos.mjs) — so every dump
 * leaves the table out, and restoring them means running that loader against
 * the restored database.
 */
const NOT_DUMPED: Record<string, string> = {
  media: "the example stores' product photos, a static set that is not in the dump; their one offline copy is a local folder named grocerymapsdemo, with the loader that writes them (load-demo-photos.mjs)",
};

/**
 * Virtual tables the dump can rebuild from ordinary ones: created with their
 * CREATE VIRTUAL TABLE, their shadow tables left out, their rows derived again
 * once the data is in (the fill of migration 008). Any other virtual table
 * stops the dump — its rows cannot be read as rows, and a dump that quietly
 * lacked a table would only be found out at a restore.
 */
const REBUILT: Record<string, { from: string; fill: string }> = {
  products_fts: {
    from: 'products',
    fill: `DELETE FROM products_fts;
INSERT INTO products_fts (rowid, name, brand, sku, barcode, category_name)
  SELECT p.rowid, p.name, p.brand, p.sku, p.barcode, COALESCE(c.name, '')
  FROM products p LEFT JOIN categories c ON c.id = p.category_id;`,
  },
};

const DEFER_FK = 'PRAGMA defer_foreign_keys = true';
/** An integer D1 hands back as a JS number loses its low digits past this: it is read as text instead. */
const EXACT_INT = 9007199254740991;

/* ---- identifiers, strings, bytes ---- */

const qid = (name: string) => `"${name.replace(/"/g, '""')}"`;
const str = (text: string) => `'${text.replace(/'/g, "''")}'`;
const encoder = new TextEncoder();
/** UTF-8 bytes of `text`: its length while it is plain printable ASCII, which row values mostly are. */
const width = (text: string) => (/[^ -~]/.test(text) ? encoder.encode(text).byteLength : text.length);
const byName = <T>(record: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/**
 * Several small SELECTs in as few queries as D1 allows: side by side in one
 * batch, which D1 counts as one query. (Not as one compound SELECT: D1 allows
 * those five terms. And a pragma function such as pragma_table_info() only
 * takes a literal table name there — joined against sqlite_master it is
 * refused — so it is asked once per table, here.)
 */
async function askAll(env: Env, statements: string[]): Promise<D1Result<Record<string, unknown>>[]> {
  const out: D1Result<Record<string, unknown>>[] = [];
  for (let at = 0; at < statements.length; at += LOOKUPS_PER_BATCH) {
    out.push(...(await env.DB.batch<Record<string, unknown>>(statements.slice(at, at + LOOKUPS_PER_BATCH).map((sql) => env.DB.prepare(sql)))));
  }
  return out;
}

/* ---- values as SQL ---- */

/** `text` in pieces whose quoted form stays within `budget` bytes, cut between characters. */
function textPieces(text: string, budget: number): string[] {
  const pieces: string[] = [];
  let start = 0;
  let bytes = 0;
  for (let i = 0; i < text.length; ) {
    const point = text.codePointAt(i)!;
    const size = point === 0x27 ? 2 : point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    if (bytes + size > budget) {
      pieces.push(text.slice(start, i));
      start = i;
      bytes = 0;
    }
    bytes += size;
    i += point > 0xffff ? 2 : 1;
  }
  if (start < text.length || !pieces.length) pieces.push(text.slice(start));
  return pieces;
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
/** `bytes` as X'…' pieces that each stay within `budget` characters. */
function blobPieces(bytes: Uint8Array, budget: number): string[] {
  const pieces: string[] = [];
  const step = Math.max(1, Math.floor(budget / 2));
  for (let at = 0; at < bytes.length || !pieces.length; at += step) {
    let hex = '';
    for (const byte of bytes.subarray(at, at + step)) hex += HEX[byte];
    pieces.push(`X'${hex}'`);
  }
  return pieces;
}

/** The bytes of a BLOB however D1 handed them back: an ArrayBuffer, a view, or a list of bytes. */
function bytesOf(value: unknown): Uint8Array {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value)) return Uint8Array.from(value as number[]);
  throw new Error(`backup: cannot read a ${typeof value} as a BLOB`);
}

interface Literal {
  /** A BLOB is appended as a BLOB: `||` would make text of it. */
  blob: boolean;
  /** The value as one SQL piece, or as several to concatenate. */
  pieces: string[];
}

/**
 * One value as SQL, in pieces that each stay within `budget` bytes. The type
 * is the one SQLite stored it as (typeof), so a REAL stays a REAL — D1 hands
 * 40.0 back as 40 — and a text with a NUL in it goes in as its bytes, which a
 * literal cannot carry.
 */
function literal(type: string, value: unknown, budget: number): Literal {
  switch (type) {
    case 'null':
      return { blob: false, pieces: ['NULL'] };
    case 'integer':
      if (typeof value === 'number' && Number.isSafeInteger(value)) return { blob: false, pieces: [String(value)] };
      // read as text (see stored()): cast back, since -9223372036854775808 itself does not parse
      if (typeof value === 'string' && /^-?\d+$/.test(value)) return { blob: false, pieces: [`CAST(${str(value)} AS INTEGER)`] };
      break;
    case 'real':
      if (typeof value === 'number' && Number.isFinite(value)) {
        const text = String(value);
        return { blob: false, pieces: [/[.eE]/.test(text) ? text : `${text}.0`] };
      }
      break;
    case 'text':
      if (typeof value === 'string') {
        if (value.includes('\0')) return { blob: false, pieces: blobPieces(encoder.encode(value), budget).map((piece) => `CAST(${piece} AS TEXT)`) };
        return { blob: false, pieces: textPieces(value, budget).map((piece) => str(piece)) };
      }
      break;
    case 'blob':
      return { blob: true, pieces: blobPieces(bytesOf(value), budget) };
  }
  throw new Error(`backup: cannot write a ${typeof value} back as ${type}`);
}

/* ---- the schema ---- */

interface Column { name: string; type: string; pk: number }
interface Table {
  name: string;
  /** Its CREATE statement as sqlite_master holds it. */
  sql: string;
  virtual: boolean;
  withoutRowid: boolean;
  columns: Column[];
  /** Its primary key, in key order (a WITHOUT ROWID table is read and addressed by it). */
  key: Column[];
  /** An INTEGER PRIMARY KEY is the rowid: it travels as the column, not beside it. */
  rowidAlias: boolean;
  /** The tables it references. They are dumped — and so restored — before it. */
  parents: string[];
}
interface Schema {
  tables: Map<string, Table>;
  /** Every table of `tables`, each after the tables it references. */
  order: string[];
  /** …and the tables something references: these are never dumped in part. */
  referenced: Set<string>;
  indexes: string[];
  triggers: string[];
  views: { name: string; sql: string }[];
}

async function readSchema(env: Env): Promise<Schema> {
  // table_list says what sqlite_master does not: which table is virtual, which
  // is a virtual table's shadow copy, which is WITHOUT ROWID
  const master = (await env.DB
    .prepare(
      `SELECT m.name AS name, m.type AS type, m.sql AS sql, p.type AS kind, p.wr AS wr
       FROM sqlite_master m LEFT JOIN pragma_table_list p ON p.name = m.name AND p.schema = 'main'
       ORDER BY m.rowid`
    )
    .all<{ name: string; type: string; sql: string | null; kind: string | null; wr: number | null }>()).results ?? [];
  // sqlite_* is SQLite's own bookkeeping; _cf_* is D1's, which D1 will not even let a query read
  const own = (name: string) => /^(sqlite_|_cf_)/.test(name);
  const names = master.filter((m) => m.type === 'table' && !own(m.name) && m.kind !== 'shadow').map((m) => m.name);
  // every table's columns and foreign keys in one query: two statements per table, side by side
  const looked = await askAll(env, [
    ...names.map((name) => `SELECT ${str(name)} AS t, name AS name, type AS type, pk AS pk FROM pragma_table_info(${str(name)})`),
    ...names.map((name) => `SELECT ${str(name)} AS t, "table" AS parent FROM pragma_foreign_key_list(${str(name)})`),
  ]);
  const columns = looked.slice(0, names.length).flatMap((res) => res.results ?? []);
  const foreign = looked.slice(names.length).flatMap((res) => res.results ?? []);

  const tables = new Map<string, Table>();
  for (const row of master) {
    if (row.type !== 'table' || own(row.name) || row.kind === 'shadow' || !row.sql) continue;
    const name = row.name;
    const virtual = row.kind === 'virtual';
    if (virtual && !(name in REBUILT)) {
      throw new Error(`backup: cannot dump the virtual table ${name} — its rows are not rows; teach src/backup.ts how to rebuild it`);
    }
    const cols = columns.filter((c) => c.t === name).map((c) => ({ name: String(c.name), type: String(c.type), pk: Number(c.pk) }));
    const key = cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk);
    const withoutRowid = !virtual && row.wr === 1;
    tables.set(name, {
      name,
      sql: row.sql,
      virtual,
      withoutRowid,
      columns: cols,
      key,
      rowidAlias: !virtual && !withoutRowid && key.length === 1 && key[0]!.type.toUpperCase() === 'INTEGER',
      parents: [...new Set(foreign.filter((f) => f.t === name).map((f) => String(f.parent)))].filter((p) => p !== name).sort(),
    });
  }
  return {
    tables,
    order: parentsFirst(tables),
    referenced: new Set([...tables.values()].flatMap((t) => t.parents)),
    indexes: master.filter((m) => m.type === 'index' && m.sql && !own(m.name)).map((m) => m.sql!),
    triggers: master.filter((m) => m.type === 'trigger' && m.sql).map((m) => m.sql!),
    views: master.filter((m) => m.type === 'view' && m.sql).map((m) => ({ name: m.name, sql: m.sql! })),
  };
}

/** Every table, each after the tables it references — in name order otherwise, so two dumps read alike. */
function parentsFirst(tables: Map<string, Table>): string[] {
  const pending = new Map([...tables.values()].map((t) => [t.name, t.parents]));
  const order: string[] = [];
  while (pending.size) {
    let ready = [...pending.keys()].filter((name) => pending.get(name)!.every((p) => !pending.has(p))).sort();
    if (!ready.length) ready = [...pending.keys()].sort(); // tables that point at each other: no order satisfies them
    for (const name of ready) {
      order.push(name);
      pending.delete(name);
    }
  }
  return order;
}

/* ---- the plan: what the dump will hold, decided before a row is read ---- */

interface Page {
  /** The read itself — empty for a WITHOUT ROWID page, whose query needs the page before it. */
  sql: string;
  params: unknown[];
  /** The rows it was planned to bring back. */
  rows: number;
  /** …and their bytes, as far as the plan can tell (a whole batch's worth for a WITHOUT ROWID page, which it cannot). */
  bytes: number;
}
interface Part {
  table: Table;
  /** The pages this dump reads of the table, in row order. */
  pages: Page[];
  /** The rows they were planned to bring back — what the dump is checked against as it goes. */
  rows: number;
}
/** One statement of a read batch. */
interface Read {
  table: Table;
  page: Page;
}
interface Plan {
  takenAt: string;
  manifest: BackupManifest;
  /** table → the page reads it was given. */
  pages: Record<string, number>;
  schema: Schema;
  parts: Map<string, Part>;
  /** The page reads, in order, as they are sent: each inner array is one query. */
  reads: Read[][];
}
export type BackupPlan = Plan;

/** A value as it was stored — as text when it is an integer too large for a JS number to hold exactly. */
const stored = (column: string) =>
  `CASE WHEN typeof(${qid(column)}) = 'integer' AND ABS(${qid(column)}) > ${EXACT_INT} THEN CAST(${qid(column)} AS TEXT) ELSE ${qid(column)} END`;
/** …with, beside each, the type SQLite stored it as. */
const withTypes = (table: Table) =>
  table.columns.flatMap((c, i) => [`${stored(c.name)} AS "v${i}"`, `typeof(${qid(c.name)}) AS "t${i}"`]).join(', ');

/** A rowid table's page: a slice of a bucket of rows, by rowid. */
const pageQuery = (table: Table) =>
  `SELECT rowid AS "r", ${withTypes(table)} FROM ${qid(table.name)} WHERE rowid >= ? AND rowid < ? ORDER BY rowid LIMIT ? OFFSET ?`;

/** A WITHOUT ROWID table's page: the rows after the last one read, by primary key. */
function keyedQuery(table: Table, after?: Record<string, unknown>): string {
  const key = table.key.map((c) => qid(c.name)).join(', ');
  const where = after
    ? ` WHERE (${key}) > (${table.key.map((c) => literal(String(after[`t${table.columns.indexOf(c)}`]), after[`v${table.columns.indexOf(c)}`], CHUNK_BYTES).pieces[0]).join(', ')})`
    : '';
  return `SELECT ${withTypes(table)} FROM ${qid(table.name)}${where} ORDER BY ${key} LIMIT ?`;
}

interface Bucket {
  /** The first rowid of the cut; null for a table only counted. */
  first: number | null;
  rows: number;
  bytes: number;
  cutoff: number | null;
}
const rowsOf = (layout: Map<string, Bucket[]>, name: string) => (layout.get(name) ?? []).reduce((sum, b) => sum + b.rows, 0);

/** How many rows a table holds and, for a rowid table, where each run of about `bytes` starts: one row per run. */
function sizeOf(table: Table, bytes: number): string {
  const name = qid(table.name);
  if (table.name in NOT_DUMPED || table.withoutRowid) return `SELECT NULL AS first, COUNT(*) AS cnt, 0 AS bytes, NULL AS cutoff FROM ${name}`;
  // bytes, not characters: length(CAST(x AS BLOB)) reads a record's header, not
  // its text. A BLOB counts four times: D1 hands it back as a list of numbers,
  // each a few bytes of the Worker's memory where the byte was one
  const widths = table.columns
    .map((c) => `COALESCE(CASE typeof(${qid(c.name)}) WHEN 'blob' THEN 4 * length(${qid(c.name)}) ELSE length(CAST(${qid(c.name)} AS BLOB)) END, 0)`)
    .join(' + ');
  return `SELECT MIN(rid) AS first, COUNT(*) AS cnt, SUM(sz) AS bytes, (SELECT MAX(rowid) FROM ${name}) AS cutoff FROM (
            SELECT rid, sz, (SUM(sz) OVER (ORDER BY rid ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) - 1) / ${bytes} AS b
            FROM (SELECT rowid AS rid, ${widths} AS sz FROM ${name} WHERE rowid <= (SELECT MAX(rowid) FROM ${name}))
          ) GROUP BY b`;
}

/** The reads in the order the dump makes them, grouped as it sends them: one query per group, none over the limits. */
function groupReads(reads: Read[], limits: DumpLimits): Read[][] {
  const batches: Read[][] = [];
  let held: Read[] = [];
  let bytes = 0;
  let rows = 0;
  for (const read of reads) {
    if (held.length && (held.length >= BATCH_STATEMENTS_MAX || bytes + read.page.bytes > limits.batchBytes || rows + read.page.rows > BATCH_ROWS_MAX)) {
      batches.push(held);
      held = [];
      bytes = 0;
      rows = 0;
    }
    held.push(read);
    bytes += read.page.bytes;
    rows += read.page.rows;
  }
  if (held.length) batches.push(held);
  return batches;
}

/** The pages the tables have been granted, in the order they are read. */
const pagesGranted = (schema: Schema, every: Map<string, Page[]>, granted: Map<string, number>): Read[] =>
  schema.order.flatMap((name) => (every.get(name) ?? []).slice(0, granted.get(name) ?? 0).map((page) => ({ table: schema.tables.get(name)!, page })));

export async function planBackup(env: Env, limits: DumpLimits = DUMP_LIMITS): Promise<BackupPlan> {
  const takenAt = new Date().toISOString();
  const schema = await readSchema(env);

  // One batch, one instant: how many rows every table holds and, for a rowid
  // table, where each run of about batchBytes starts — so that a page is a
  // stretch of rows inside one run, and never heavier than that. No row that
  // arrives after this instant is read: its rowid is past the cutoff.
  const counted = [...schema.tables.values()].filter((table) => !table.virtual);
  const answers = await askAll(env, counted.map((table) => sizeOf(table, limits.batchBytes)));
  const layout = new Map<string, Bucket[]>();
  counted.forEach((table, i) => {
    layout.set(
      table.name,
      (answers[i]?.results ?? []).map((row) => ({
        first: (row.first as number | null) ?? null,
        rows: Number(row.cnt),
        bytes: Number(row.bytes ?? 0),
        cutoff: (row.cutoff as number | null) ?? null,
      }))
    );
  });

  // Every table's pages, in row order.
  const every = new Map<string, Page[]>();
  for (const name of schema.order) {
    const table = schema.tables.get(name)!;
    if (table.virtual || table.name in NOT_DUMPED) continue;
    const pages: Page[] = [];
    const list = layout.get(name) ?? [];
    if (table.withoutRowid) {
      // read by key, a page at a time: its weight is not known in advance, so it is given a whole batch's
      const total = rowsOf(layout, name);
      for (let read = 0; read < total; read += KEYED_PAGE_ROWS) {
        pages.push({ sql: '', params: [], rows: Math.min(KEYED_PAGE_ROWS, total - read), bytes: limits.batchBytes });
      }
    } else {
      const sql = pageQuery(table);
      for (const [b, bucket] of list.entries()) {
        const end = list[b + 1]?.first ?? Number(bucket.cutoff) + 1;
        for (let offset = 0; offset < bucket.rows; offset += BATCH_ROWS_MAX) {
          const rows = Math.min(BATCH_ROWS_MAX, bucket.rows - offset);
          pages.push({ sql, params: [bucket.first, end, BATCH_ROWS_MAX, offset], rows, bytes: Math.ceil((bucket.bytes * rows) / bucket.rows) });
        }
      }
    }
    every.set(name, pages);
  }

  // Hand the reads out, cheapest first. The first page of every table — a
  // narrow table is one page, and a score of them share a batch, so a later one
  // does not go without because an earlier one is wide — then what is left of
  // the budget to the wide ones. A table that others point at gets all of its
  // pages or none: half of it would leave rows pointing at nothing, and
  // whatever depends on it is left out with it.
  const granted = new Map<string, number>();
  const skipped: BackupManifest['skipped'] = {};
  for (const [name, reason] of Object.entries(NOT_DUMPED)) {
    if (schema.tables.has(name)) skipped[name] = { rows: rowsOf(layout, name), reason };
  }
  const missing = (table: Table) => table.parents.find((p) => p in skipped);
  const leaveOut = (name: string, reason: string) => {
    skipped[name] = { rows: rowsOf(layout, name), reason };
  };
  const queries = () => groupReads(pagesGranted(schema, every, granted), limits).length;
  for (const name of schema.order) {
    const parent = missing(schema.tables.get(name)!);
    if (parent) leaveOut(name, `it points at ${parent}, which is not in this dump either`);
    else if (every.get(name)?.length) {
      granted.set(name, 1);
      if (queries() > limits.readBudget) {
        granted.delete(name);
        leaveOut(name, `the read budget of ${limits.readBudget} queries was spent before it was read`);
      }
    }
  }
  for (const name of schema.order) {
    if (!granted.has(name)) continue;
    const table = schema.tables.get(name)!;
    const parent = missing(table);
    const pages = every.get(name)!;
    const more = pages.length - 1;
    if (parent) {
      granted.delete(name);
      leaveOut(name, `it points at ${parent}, which is not in this dump either`);
    } else if (!more) {
      continue;
    } else if (schema.referenced.has(name)) {
      granted.set(name, pages.length);
      if (queries() > limits.readBudget) {
        granted.delete(name);
        leaveOut(name, `the read budget of ${limits.readBudget} queries would have read only part of it, and other tables point at it`);
      }
    } else {
      // as many of the rest as the budget still takes
      let low = 0;
      let high = more;
      while (low < high) {
        const mid = (low + high + 1) >> 1;
        granted.set(name, 1 + mid);
        if (queries() > limits.readBudget) high = mid - 1;
        else low = mid;
      }
      granted.set(name, 1 + low);
      if (low < more) leaveOut(name, `the read budget of ${limits.readBudget} queries was spent after its first ${low + 1} pages`);
    }
  }
  // A table left out since takes its dependents with it, whichever order they come in.
  for (let again = true; again; ) {
    again = false;
    for (const name of granted.keys()) {
      const parent = missing(schema.tables.get(name)!);
      if (parent) {
        granted.delete(name);
        leaveOut(name, `it points at ${parent}, which is not in this dump either`);
        again = true;
      }
    }
  }

  // The manifest, and what the dump will read.
  const parts = new Map<string, Part>();
  const counts: Record<string, number> = {};
  const pagesGiven: Record<string, number> = {};
  for (const name of schema.order) {
    if (name in NOT_DUMPED) continue;
    const table = schema.tables.get(name)!;
    if (table.virtual) continue; // counted below, from the table it is rebuilt out of
    const given = (every.get(name) ?? []).slice(0, granted.get(name) ?? 0);
    counts[name] = given.reduce((sum, p) => sum + p.rows, 0);
    if (given.length) {
      parts.set(name, { table, pages: given, rows: counts[name]! });
      pagesGiven[name] = given.length;
    }
    // a table dumped in part: the manifest says how much of it is missing
    if (name in skipped && given.length) skipped[name] = { rows: rowsOf(layout, name) - counts[name]!, reason: skipped[name]!.reason };
  }
  for (const name of schema.order) {
    if (schema.tables.get(name)!.virtual) counts[name] = counts[REBUILT[name]!.from] ?? 0; // rebuilt: one index row per row of its source
  }
  const manifest: BackupManifest = { takenAt, counts: byName(counts), skipped: byName(skipped) };
  return { takenAt, manifest, pages: pagesGiven, schema, parts, reads: groupReads(pagesGranted(schema, every, granted), limits) };
}

/* ---- the dump itself, chunk by chunk ---- */

/**
 * One row as it is written: its tuple for the table's INSERT, and the
 * statements that append whatever was too big to ride in it. The rowid is in
 * the tuple beside the columns unless an INTEGER PRIMARY KEY is the rowid (then
 * that column carries it) or there is none (WITHOUT ROWID) — draw order is
 * broken by rowid, and the search index joins on it. A piece is appended to its
 * row by that same identity.
 */
function rowTuple(table: Table, row: Record<string, unknown>): { tuple: string; appends: string[] } {
  const asIs = (column: Column) => literal(String(row[`t${table.columns.indexOf(column)}`]), row[`v${table.columns.indexOf(column)}`], CHUNK_BYTES).pieces[0];
  const where = table.withoutRowid ? table.key.map((c) => `${qid(c.name)} = ${asIs(c)}`).join(' AND ') : `rowid = ${String(row.r)}`;
  const values: string[] = table.rowidAlias || table.withoutRowid ? [] : [String(row.r)];
  const appends: string[] = [];
  let carried = 0;
  for (const [i, column] of table.columns.entries()) {
    const room = CHUNK_BYTES - carried;
    const { blob, pieces } = literal(String(row[`t${i}`]), row[`v${i}`], room >= MIN_PIECE_BYTES ? room : CHUNK_BYTES);
    const set = qid(column.name);
    const append = (piece: string) =>
      `UPDATE ${qid(table.name)} SET ${set} = ${blob ? `CAST(${set} || ${piece} AS BLOB)` : `${set} || ${piece}`} WHERE ${where};`;
    if (pieces.length > 1 && room < MIN_PIECE_BYTES) {
      // nothing of it fits beside what the row already carries: it starts empty and is appended whole
      values.push(blob ? "X''" : "''");
      for (const piece of pieces) appends.push(append(piece));
      continue;
    }
    values.push(pieces[0]!);
    carried += width(pieces[0]!);
    for (const piece of pieces.slice(1)) appends.push(append(piece));
  }
  return { tuple: `(${values.join(', ')})`, appends };
}

/** A table's INSERT, up to its first row: the rowid beside the columns unless an INTEGER PRIMARY KEY is it. */
const insertHead = (table: Table) => {
  const columns = (table.rowidAlias || table.withoutRowid ? [] : ['rowid']).concat(table.columns.map((c) => qid(c.name)));
  return `INSERT INTO ${qid(table.name)} (${columns.join(', ')}) VALUES `;
};

export async function* dumpChunks(env: Env, plan?: BackupPlan): AsyncGenerator<string, BackupManifest> {
  plan ??= await planBackup(env);
  const { schema, manifest } = plan;
  const rows = (n: number) => `${n} ${n === 1 ? 'row' : 'rows'}`;

  yield [
    `-- StoreMap database backup, taken ${plan.takenAt}.`,
    '-- One SQLite script. It REPLACES every table it names — a table after the',
    '-- tables it points at — then their indexes and triggers, then the search',
    '-- index. Apply it only to a database you mean to overwrite:',
    '--   npx wrangler d1 execute storemap --remote --file=<this file, gunzipped>',
    '-- It holds what D1 holds, the session secret and the Shopify credential',
    '-- key included. Treat it exactly like the database.',
    ...Object.entries(manifest.skipped).map(([name, { rows: left, reason }]) => `-- Not in it: ${rows(left)} of ${name} — ${reason}.`),
    '',
  ].join('\n');

  // The pragma opens the dump for whoever applies it in one transaction. It
  // reaches no further than that (see applyDump): the order below is what a
  // restore across several of them relies on.
  yield `${DEFER_FK};\n${[...schema.order].reverse().map((name) => `DROP TABLE IF EXISTS ${qid(name)};\n`).join('')}`;
  for (const view of [...schema.views].reverse()) yield `DROP VIEW IF EXISTS ${qid(view.name)};\n`;
  for (const name of schema.order) yield `${schema.tables.get(name)!.sql};\n`;

  // Rows go into INSERTs packed as full as D1 takes a statement — one
  // statement per row would have a restore of a large store take minutes, D1
  // charging by the statement. Whatever a row could not carry in its tuple is
  // appended right after the statement the row is in. One query per batch: its
  // pages are read at one instant, and no more rows are in memory at once than
  // one batch's.
  const emitted = new Map<string, number>();
  const read = new Map<string, number>();
  const after = new Map<string, Record<string, unknown>>();
  let out: string[] = [];
  let outBytes = 0;
  const keep = (...statements: string[]) => {
    for (const statement of statements) {
      out.push(statement);
      outBytes += width(statement);
    }
  };
  let head = '';
  let headBytes = 0;
  let tuples: string[] = [];
  let tail: string[] = []; // the appends of the rows packed into the open statement
  const close = () => {
    if (head) keep(`${head}${tuples.join(', ')};`, ...tail);
    head = '';
    tuples = [];
    tail = [];
  };
  for (const batch of plan.reads) {
    const statements = batch.map(({ table, page }) =>
      env.DB.prepare(table.withoutRowid ? keyedQuery(table, after.get(table.name)) : page.sql).bind(...(table.withoutRowid ? [KEYED_PAGE_ROWS] : page.params))
    );
    const answers = await env.DB.batch<Record<string, unknown>>(statements);
    for (const [i, { table }] of batch.entries()) {
      for (const row of answers[i]?.results ?? []) {
        const { tuple, appends } = rowTuple(table, row);
        const bytes = width(tuple) + 2;
        if (head && headBytes + bytes > INSERT_BYTES) close(); // full: the rows in it go out before this one
        if (!head) {
          head = insertHead(table);
          headBytes = width(head);
        }
        tuples.push(tuple);
        headBytes += bytes;
        tail.push(...appends);
        emitted.set(table.name, (emitted.get(table.name) ?? 0) + 1);
        if (table.withoutRowid) after.set(table.name, row);
        if (outBytes >= TEXT_BYTES) {
          yield `${out.join('\n')}\n`;
          out = [];
          outBytes = 0;
        }
      }
      // the read is over, and so is the statement: what follows may be another table's rows
      close();
      if (outBytes >= TEXT_BYTES) {
        yield `${out.join('\n')}\n`;
        out = [];
        outBytes = 0;
      }
      // The plan said how many rows the table's pages hold. Anything else means
      // a row was written or deleted under the read — and a deleted parent
      // would leave this dump unrestorable. Not this one; the next hour's will
      // be whole.
      const part = plan.parts.get(table.name)!;
      read.set(table.name, (read.get(table.name) ?? 0) + 1);
      if (read.get(table.name) === part.pages.length && emitted.get(table.name) !== part.rows) {
        throw new Error(`backup: ${table.name} changed while it was being read (${part.rows} rows planned, ${emitted.get(table.name)} read) — this dump was not written`);
      }
    }
  }
  if (out.length) yield `${out.join('\n')}\n`;

  // Indexes and triggers after the data: nothing is maintained row by row while
  // it loads, no trigger fires, and a unique index is checked once at the end.
  for (const sql of schema.indexes) yield `${sql};\n`;
  for (const sql of schema.triggers) yield `${sql};\n`;
  for (const view of schema.views) yield `${view.sql};\n`;
  for (const name of schema.order) {
    if (name in REBUILT) yield `${REBUILT[name]!.fill};\n`;
  }

  yield `-- storemap-backup ${JSON.stringify(manifest)}\n`;
  return manifest;
}

/** The whole dump as one string — for a small database, a test, a file to restore by hand. */
export async function exportDatabase(env: Env, limits: DumpLimits = DUMP_LIMITS): Promise<{
  sql: string;
  /** Its size in bytes. */
  bytes: number;
  counts: Record<string, number>;
  takenAt: string;
  skipped: BackupManifest['skipped'];
  manifest: BackupManifest;
}> {
  const plan = await planBackup(env, limits);
  let sql = '';
  for await (const chunk of dumpChunks(env, plan)) sql += chunk;
  const { counts, takenAt, skipped } = plan.manifest;
  return { sql, bytes: width(sql), counts, takenAt, skipped, manifest: plan.manifest };
}

/* ---- applying a dump ---- */

/** What a restore sends D1 at once: one transaction's worth, of a size D1 takes in one request. */
const RESTORE_BATCH_STATEMENTS = 100;
const RESTORE_BATCH_BYTES = 1_000_000;

/**
 * Apply a dump to a database: it replaces what the dump names. Split into
 * statements (triggers hold semicolons; so do values — splitStatements tells
 * them apart) and sent in batches, each one D1 transaction.
 *
 * A batch is one transaction and defer_foreign_keys lasts exactly one, so
 * every batch opens with it again. It is only the safety net: the dump itself
 * lists a table after every table it points at, and that — not the pragma — is
 * what makes a restore correct across batches, where no pragma reaches.
 *
 * This runs wherever its caller does — a test, the drill script — and not in
 * the Worker's cron: nothing bounds its queries the way the dump's reads are.
 */
export async function applyDump(env: Env, sql: string): Promise<void> {
  let batch: D1PreparedStatement[] = [];
  let bytes = 0;
  const send = async () => {
    if (!batch.length) return;
    const statements = batch;
    batch = [];
    bytes = 0;
    await env.DB.batch(statements);
  };
  for (const statement of splitStatements(sql)) {
    if (batch.length && (batch.length >= RESTORE_BATCH_STATEMENTS || bytes + statement.length > RESTORE_BATCH_BYTES)) await send();
    // the dump's own first statement is the pragma (under its header comments)
    if (!batch.length && statement.replace(/^(?:--[^\n]*\n)+/, '') !== DEFER_FK) {
      batch.push(env.DB.prepare(DEFER_FK));
      bytes += DEFER_FK.length;
    }
    batch.push(env.DB.prepare(statement));
    bytes += statement.length;
  }
  await send();
}

export interface RestoreMismatch { table: string; expected: number; actual: number }

/** The tables of a restored database whose row count is not what the manifest says. Empty is exact. */
export async function verifyRestore(env: Env, manifest: BackupManifest): Promise<RestoreMismatch[]> {
  const out: RestoreMismatch[] = [];
  for (const [table, expected] of Object.entries(manifest.counts)) {
    const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${qid(table)}`).first<{ n: number }>();
    if (row?.n !== expected) out.push({ table, expected, actual: row?.n ?? 0 });
  }
  return out;
}

/* ---- in the bucket ---- */

/** A ReadableStream of the dump's text: one chunk is asked for at a time, so no more is in memory than one page's worth. */
function textStream(chunks: AsyncIterator<string>): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const next = await chunks.next();
        if (next.done) controller.close();
        else controller.enqueue(encoder.encode(next.value));
      },
    },
    { highWaterMark: 0 }
  );
}

/** `sql` gzipped. */
export async function gzip(sql: string): Promise<Uint8Array> {
  const zipped = new CompressionStream('gzip');
  await new Response(sql).body!.pipeTo(zipped.writable);
  return new Uint8Array(await new Response(zipped.readable).arrayBuffer());
}

export interface WrittenBackup {
  key: string;
  manifest: BackupManifest;
  /** What was stored, compressed. */
  bytes: number;
  parts: number;
  ms: number;
  /** The older backups the prune removed. */
  pruned: string[];
}

/**
 * Take a backup: dump, gzip and store it as ONE object under backups/, then
 * keep the newest 14. The dump is streamed — a batch of rows at a time through
 * CompressionStream into R2's multipart upload, a part sent for each 5 MiB
 * that gzips — so the database can be far larger than the Worker's memory. A
 * small dump is simply an upload of one part.
 *
 * The bucket's circuit breaker (storage.ts) is not consulted: it is there for
 * a flood of image traffic, and four operations a day for the backup is not that.
 *
 * Nothing older is deleted unless this dump was stored whole: any failure
 * aborts the upload, so no half-written object ever reaches the listing.
 */
export async function writeBackup(env: Env): Promise<WrittenBackup> {
  const started = Date.now();
  // planned first: the manifest is the object's metadata, fixed when the upload starts
  const plan = await planBackup(env);
  const key = `${PREFIX}storemap-${plan.takenAt}.sql.gz`;
  const upload = await env.MEDIA.createMultipartUpload(key, {
    customMetadata: {
      takenAt: plan.takenAt,
      counts: JSON.stringify(plan.manifest.counts),
      skipped: JSON.stringify(plan.manifest.skipped),
    },
    httpMetadata: { contentType: 'application/gzip' },
  });
  try {
    // Parts are cut to exactly PART_BYTES, the last one shorter: a part is 5 MiB
    // at the least, and S3's rule — which the local R2 keeps — wants every part
    // but the last the same size. The compressor's chunks are not all alike.
    const parts: R2UploadedPart[] = [];
    let buffer = new Uint8Array(PART_BYTES);
    let filled = 0;
    const send = async () => {
      if (!filled) return;
      parts.push(await upload.uploadPart(parts.length + 1, buffer.subarray(0, filled)));
      buffer = new Uint8Array(PART_BYTES);
      filled = 0;
    };
    await textStream(dumpChunks(env, plan))
      .pipeThrough(new CompressionStream('gzip'))
      .pipeTo(
        new WritableStream<Uint8Array>({
          async write(chunk) {
            for (let at = 0; at < chunk.byteLength; ) {
              const take = Math.min(chunk.byteLength - at, PART_BYTES - filled);
              buffer.set(chunk.subarray(at, at + take), filled);
              filled += take;
              at += take;
              if (filled === PART_BYTES) await send();
            }
          },
        })
      );
    await send(); // what is left — the only part, for a small dump — may be under 5 MiB
    const stored = await upload.complete(parts);
    const pruned = await pruneBackups(env);
    return { key, manifest: plan.manifest, bytes: stored.size, parts: parts.length, ms: Date.now() - started, pruned };
  } catch (err) {
    // An upload that was never completed is not in the listing — but its parts
    // are storage until it is aborted, so it never is left to find out.
    await upload.abort().catch(() => {});
    throw err;
  }
}

interface Stored { key: string; takenAt: Date; uploaded: Date }

/** Every backup in the bucket, oldest first. Only what writeBackup() names is a backup: anything else under backups/ is not touched. */
async function listBackups(env: Env): Promise<Stored[]> {
  const out: Stored[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await env.MEDIA.list({ prefix: PREFIX, cursor });
    for (const object of page.objects) {
      const stamp = KEY_STAMP.exec(object.key.slice(PREFIX.length))?.[1];
      if (stamp) out.push({ key: object.key, takenAt: new Date(stamp), uploaded: object.uploaded });
    }
    if (!page.truncated) return out;
    cursor = page.cursor;
  }
}

/**
 * The newest backup, or null. `takenAt` is read off the key — the moment the
 * dump began, which is what "a backup from the last 20 hours" asks about, and
 * the same however the object was since copied. `uploaded` is R2's own date
 * for the object (the binding has no lastModified; it calls it `uploaded`).
 */
export async function newestBackup(env: Env): Promise<Stored | null> {
  const all = await listBackups(env);
  return all.at(-1) ?? null;
}

/**
 * What /api/health says of the backups — the newest one, how old it is and
 * how many are kept — so an operator can see from outside that they run.
 * Null when the bucket holds none.
 */
export async function backupStatus(env: Env): Promise<{ newest: string; taken_at: string; age_hours: number; kept: number } | null> {
  const all = await listBackups(env);
  const newest = all.at(-1);
  if (!newest) return null;
  const ageHours = (Date.now() - newest.takenAt.getTime()) / 3_600_000;
  return {
    newest: newest.key,
    taken_at: newest.takenAt.toISOString(),
    age_hours: Math.round(ageHours * 10) / 10,
    kept: all.length,
  };
}

/** Keep the newest `keep` backups; delete the rest. Returns what was deleted. */
export async function pruneBackups(env: Env, keep = KEEP_BACKUPS): Promise<string[]> {
  const excess = (await listBackups(env)).slice(0, -keep).map((b) => b.key);
  if (excess.length) await env.MEDIA.delete(excess);
  return excess;
}
