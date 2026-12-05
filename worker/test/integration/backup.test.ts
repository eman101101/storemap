/**
 * A backup and a restore, end to end on the runtime it deploys to: real D1,
 * real R2, the real cron. A store with a bit of everything a dump has to carry
 * is seeded through the API, the cron is fired, and the object it wrote is
 * restored into a second Worker with a database of its own — the drill an
 * operator would run on the day the first one is gone. Then the same at the
 * size the backup has to fit in one run of the cron: 120,000 products.
 */
// @ts-expect-error — Node's child_process types are not in the worker's tsconfig; tests run under Node
import { spawnSync } from 'node:child_process';
// @ts-expect-error — Node's fs types are not in the worker's tsconfig; tests run under Node
import fs from 'node:fs';
// @ts-expect-error — Node's os types are not in the worker's tsconfig; tests run under Node
import os from 'node:os';
// @ts-expect-error — Node's path types are not in the worker's tsconfig; tests run under Node
import path from 'node:path';
// @ts-expect-error — Node's url types are not in the worker's tsconfig; tests run under Node
import { fileURLToPath } from 'node:url';
// @ts-expect-error — Node's zlib types are not in the worker's tsconfig; tests run under Node
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type SignedIn, type TestServer } from '../harness';
import { applyDump, exportDatabase, planBackup, verifyRestore, newestBackup, type BackupManifest } from '../../src/backup';

const JSONH = { 'content-type': 'application/json' };
const AWKWARD = `Ben's "Crème" brûlée; BEGIN at the END — 日本語`;
const DAY = 24 * 60 * 60 * 1000;

let live: TestServer; // the database that gets backed up
let scratch: TestServer | undefined; // a second Worker: where the dump is restored
let owner: SignedIn;
let manager: SignedIn;

const rows = <T = Record<string, unknown>>(server: TestServer, sql: string, ...params: unknown[]) =>
  server.env.DB.prepare(sql).bind(...params).all<T>().then((res) => res.results ?? []);

const gunzip = async (zipped: Uint8Array): Promise<string> =>
  new Response(new Response(zipped).body!.pipeThrough(new DecompressionStream('gzip'))).text();

/** Text of at least `bytes` UTF-8 bytes, with quotes, apostrophes, semicolons and multibyte characters in it. */
function bigText(bytes: number): string {
  const filler = `Ben's "Crème" brûlée; BEGIN at the END — 日本語 😀 ; `;
  return filler.repeat(Math.ceil(bytes / Buffer.byteLength(filler)));
}

/** What the seeded store is: its ids, and the one value too big for a single statement. */
const seeded = { storeId: '', slug: '', floorId: '', productId: '', oatId: '', shelfIds: [] as string[], big: '' };

const shelf = (id: string, x: number, label: string) => ({ id, type: 'shelf', shape: 'rect', geometry: { x, y: 0, w: 4, h: 1, rot: 0 }, label });

async function seed(): Promise<void> {
  const post = (path: string, body: unknown) => owner.json(path, { method: 'POST', headers: JSONH, body: JSON.stringify(body) });
  const { store } = await post('/api/stores', { name: 'Drill Mart' });
  seeded.storeId = store.id as string;
  seeded.slug = store.slug as string;
  const full = await owner.json(`/api/stores/${seeded.storeId}/full`);
  seeded.floorId = full.floors[0].id as string;

  // Five shelves at one z_index. The floor is saved twice, as the editor's
  // autosave does, and another store's shelf is drawn in between: a save
  // deletes the floor's elements and draws them again, so the shelves end at
  // rowids 7..11, after the other store's one — rowids a restore has to carry
  // as they are, since the order they come back in is the rowids'
  seeded.shelfIds = ['A', 'B', 'C', 'D', 'E'].map(() => crypto.randomUUID());
  const shelves = seeded.shelfIds.map((id, i) => shelf(id, i * 5, `Shelf ${i + 1}`));
  const save = async (floorId: string, elements: unknown[]) => {
    const saved = await owner.fetch(`/api/floors/${floorId}/elements`, { method: 'PUT', headers: JSONH, body: JSON.stringify({ elements }) });
    expect(saved.status).toBe(200);
  };
  await save(seeded.floorId, shelves);
  const { store: other } = await post('/api/stores', { name: 'Other Mart' });
  const otherFloor = ((await owner.json(`/api/stores/${other.id}/full`)).floors as { id: string }[])[0]!.id;
  await save(otherFloor, [shelf(crypto.randomUUID(), 0, 'Somewhere else')]);
  await save(seeded.floorId, shelves);

  const { category } = await post(`/api/stores/${seeded.storeId}/categories`, { name: 'Dairy' });
  const { product } = await post(`/api/stores/${seeded.storeId}/products`, { name: AWKWARD, brand: "O'Brien – Sélection", sku: 'SKU-1', price: 2.5, category_id: category.id });
  seeded.productId = product.id as string;
  const { product: oat } = await post(`/api/stores/${seeded.storeId}/products`, { name: 'Oat Milk', sku: 'SKU-2', price: 1.25 });
  seeded.oatId = oat.id as string;
  for (const [productId, x, y] of [[seeded.productId, 6, 6], [seeded.oatId, 7, 8.5]] as const) {
    const pinned = await owner.fetch(`/api/products/${productId}/locations`, { method: 'POST', headers: JSONH, body: JSON.stringify({ floor_id: seeded.floorId, x, y }) });
    expect(pinned.status).toBe(201);
  }

  // a member, a floor snapshot too big for one statement, and the store published
  await live.env.DB.prepare("INSERT INTO store_members (id, store_id, user_id, role) VALUES ('member-1', ?, ?, 'manager')")
    .bind(seeded.storeId, manager.user.id)
    .run();
  seeded.big = JSON.stringify([{ id: 'snap-1', floor_id: seeded.floorId, type: 'shelf', shape: 'rect', geometry: { x: 0, y: 0, w: 1, h: 1, rot: 0 }, color: '', meta: {}, z_index: 0 }])
    .replace('"color":""', `"label":${JSON.stringify(bigText(250_000))},"color":""`);
  await live.env.DB.prepare("INSERT INTO floor_snapshots (id, floor_id, elements, element_count, created_at_ms) VALUES ('snap-1', ?, ?, 1, 1700000000000)")
    .bind(seeded.floorId, seeded.big)
    .run();
  const published = await owner.fetch(`/api/stores/${seeded.storeId}`, { method: 'PATCH', headers: JSONH, body: JSON.stringify({ is_public: true }) });
  expect(published.status).toBe(200);
}

beforeAll(async () => {
  live = await startServer();
  owner = await live.signIn('owner@example.com', 'Owner');
  manager = await live.signIn('manager@example.com', 'Manager');
  await seed();
}, 120_000);
afterAll(async () => {
  await scratch?.close();
  await live?.close();
});

describe('a backup, end to end', () => {
  let key = '';
  let manifest: BackupManifest;
  let sql = '';

  it('the cron writes one object under backups/ with the manifest in its metadata, keeps 14, and writes nothing more within 20 hours', async () => {
    // sixteen older backups, as sixteen days of them look
    const older = Array.from({ length: 16 }, (_, i) => `backups/storemap-${new Date(Date.now() - (20 - i) * DAY).toISOString()}.sql.gz`);
    for (const old of older) await live.env.MEDIA.put(old, 'older');
    await live.env.MEDIA.put('uploads/a-photo.png', 'not a backup');

    const started = Date.now();
    await live.worker.scheduled({ cron: '0 * * * *', scheduledTime: new Date() });
    const took = Date.now() - started;

    const objects = (await live.env.MEDIA.list()).objects.map((o) => o.key);
    key = objects.find((o) => /^backups\/storemap-\d{4}-\d{2}-\d{2}T[\d:.]+Z\.sql\.gz$/.test(o) && !older.includes(o))!;
    expect(key).toMatch(/^backups\/storemap-/);
    // the new one and the 13 newest of the old ones: nothing else under backups/, and the photo untouched
    expect(objects.filter((o) => o.startsWith('backups/')).sort()).toEqual([...older.slice(3), key].sort());
    expect(objects).toContain('uploads/a-photo.png');

    const object = (await live.env.MEDIA.get(key))!;
    expect(object.httpMetadata?.contentType).toBe('application/gzip');
    const metadata = object.customMetadata ?? {};
    expect(metadata.takenAt).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);
    manifest = {
      takenAt: metadata.takenAt!,
      counts: JSON.parse(metadata.counts!),
      skipped: JSON.parse(metadata.skipped!),
    };
    sql = await gunzip(new Uint8Array(await object.arrayBuffer()));
    console.log(`[drill] seeded store: ${object.size} bytes compressed, ${Buffer.byteLength(sql)} bytes of SQL; dump and upload took ${took} ms`);

    // an hour later there is a backup from the last 20 hours: nothing more is written
    await live.worker.scheduled({ cron: '0 * * * *', scheduledTime: new Date(Date.now() + 60 * 60 * 1000) });
    expect((await live.env.MEDIA.list({ prefix: 'backups/' })).objects).toHaveLength(14);
    const newest = (await newestBackup(live.env))!;
    expect(newest.key).toBe(key);
    expect(newest.takenAt.toISOString()).toBe(manifest.takenAt);
  }, 60_000);

  it('is on /api/health: the newest one, how old it is, and how many are kept', async () => {
    const { backup } = await live.json('/api/health');
    expect(backup).toMatchObject({ newest: key, kept: 14 });
    expect(backup.age_hours).toBeLessThan(1);
  });

  it('is a SQLite script of the whole database, no statement past D1’s 100,000 bytes', async () => {
    expect(sql.startsWith('-- StoreMap database backup, taken ')).toBe(true);
    expect(sql.trimEnd().split('\n').at(-1)).toBe(`-- storemap-backup ${JSON.stringify(manifest)}`);
    // a table only after the tables it points at
    const creates = [...sql.matchAll(/^CREATE (?:VIRTUAL )?TABLE "?(\w+)"?/gm)].map((m) => m[1]!);
    expect(creates.indexOf('users')).toBeLessThan(creates.indexOf('stores'));
    expect(creates.indexOf('stores')).toBeLessThan(creates.indexOf('products'));
    expect(creates.indexOf('products')).toBeLessThan(creates.indexOf('product_locations'));
    // the full-text table is created, its shadow copies are not written
    expect(sql).toContain('CREATE VIRTUAL TABLE products_fts USING fts5(');
    expect(sql).not.toMatch(/products_fts_(data|idx|docsize|config|content)/);
    // what D1 holds, the session secret included
    const secret = (await rows(live, "SELECT value FROM app_settings WHERE key = 'session_secret'"))[0]!.value as string;
    expect(sql).toContain(`'session_secret', '${secret}'`);
    expect(manifest.counts).toMatchObject({ products: 2, product_locations: 2, map_elements: 6, store_members: 1, floor_snapshots: 3, products_fts: 2 });
    expect(manifest.skipped).toEqual({ media: { rows: 0, reason: expect.stringContaining('load-demo-photos.mjs') } });
    // …and every count is what the database holds: a restore is checked against these
    for (const [table, expected] of Object.entries(manifest.counts)) {
      expect((await rows(live, `SELECT COUNT(*) AS n FROM "${table}"`))[0]!.n, table).toBe(expected);
    }
    // the oversized value went in in pieces, and none of them is too big for a statement
    const pieces = sql.split('\n').filter((line) => /^(INSERT|UPDATE) /.test(line));
    const largest = Math.max(...pieces.map((line) => Buffer.byteLength(line)));
    expect(largest).toBeGreaterThan(45_000); // the pieces are as large as they may be
    expect(largest).toBeLessThanOrEqual(100_000);
  });

  it('restores into a second Worker’s fresh database: every table to its count, rows in their order, the big value byte for byte', async () => {
    scratch = await startServer(); // migrated by its own first request, as a redeployed Worker's database would be
    const started = Date.now();
    await applyDump(scratch.env, sql);
    console.log(`[drill] restore of the seeded store: ${Date.now() - started} ms`);

    expect(await verifyRestore(scratch.env, manifest)).toEqual([]);
    expect(await rows(scratch, 'PRAGMA foreign_key_check')).toEqual([]);
    // draw order is the rowids': they came over as they were, 7..11
    const order = 'SELECT rowid, id FROM map_elements WHERE floor_id = ? ORDER BY z_index ASC, rowid ASC';
    const drawn = await rows(live, order, seeded.floorId);
    expect(drawn.map((r) => r.rowid)).toEqual([7, 8, 9, 10, 11]);
    expect(await rows(scratch, order, seeded.floorId)).toEqual(drawn);
    expect(drawn.map((r) => r.id)).toEqual(seeded.shelfIds);
    // the 250 KB snapshot, quotes and multibyte characters and all
    const snapshot = "SELECT elements, length(CAST(elements AS BLOB)) AS bytes, typeof(elements) AS type FROM floor_snapshots WHERE id = 'snap-1'";
    const inLive = await rows(live, snapshot);
    expect(inLive).toEqual([{ elements: seeded.big, bytes: Buffer.byteLength(seeded.big), type: 'text' }]);
    expect(await rows(scratch, snapshot)).toEqual(inLive);
    // and the rest, column for column
    expect(await rows(scratch, 'SELECT * FROM products ORDER BY rowid')).toEqual(await rows(live, 'SELECT * FROM products ORDER BY rowid'));
    expect(await rows(scratch, 'SELECT * FROM product_locations ORDER BY rowid')).toEqual(await rows(live, 'SELECT * FROM product_locations ORDER BY rowid'));
    expect(await rows(scratch, 'SELECT * FROM store_members')).toEqual(await rows(live, 'SELECT * FROM store_members'));
  }, 60_000);

  it('and the restored Worker serves it: the public map in draw order, the search through the rebuilt index', async () => {
    const payload = await scratch!.json(`/api/public/stores/${seeded.slug}`);
    expect(payload.elements.map((e: { id: string }) => e.id)).toEqual(seeded.shelfIds);
    expect(payload.products.map((p: { name: string }) => p.name).sort()).toEqual([AWKWARD, 'Oat Milk'].sort());
    expect(payload.locations).toHaveLength(2);
    // the public search route's join: products_fts on the products' rowids
    const search = async (q: string) =>
      (await scratch!.json(`/api/public/stores/${seeded.slug}/search?q=${encodeURIComponent(q)}`)).results.map((r: { id: string }) => r.id);
    expect(await search('brulee')).toEqual([seeded.productId]); // diacritics folded, as the index's tokenizer does
    expect(await search('oat')).toEqual([seeded.oatId]);
    // the triggers came back with the data: the index stays current
    const restoredOwner = await scratch!.signIn('owner@example.com', 'Owner');
    const { product } = await restoredOwner.json(`/api/stores/${seeded.storeId}/products`, { method: 'POST', headers: JSONH, body: JSON.stringify({ name: 'Rye Bread' }) });
    expect(await search('rye')).toEqual([product.id]);
  });

  it('applied again, it replaces whatever is there: the store is back to the moment of the backup', async () => {
    await applyDump(scratch!.env, sql);
    expect(await verifyRestore(scratch!.env, manifest)).toEqual([]);
    expect((await rows(scratch!, 'SELECT name FROM products ORDER BY name')).map((r) => r.name).sort()).toEqual([AWKWARD, 'Oat Milk'].sort());
  });

  it('and the operator’s drill script does the same through wrangler itself — and is not fooled by a manifest that lies', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'storemap-drill-run-'));
    // what the script leaves behind is looked for by name: whatever is there now is not its doing
    const before = fs.readdirSync(os.tmpdir()).filter((name: string) => name.startsWith('storemap-restore-drill-'));
    try {
      const script = fileURLToPath(new URL('../../scripts/restore-drill.mjs', (import.meta as { url: string }).url));
      const drill = (file: string) => {
        const started = Date.now();
        const run = spawnSync(process.execPath, [script, '--file', file], { encoding: 'utf8' });
        return { ...run, ms: Date.now() - started };
      };
      const file = path.join(dir, 'backup.sql.gz');
      fs.writeFileSync(file, gzipSync(Buffer.from(sql, 'utf8')));
      const honest = drill(file);
      console.log(`[drill] scripts/restore-drill.mjs on the seeded dump: exit ${honest.status} in ${honest.ms} ms`);
      expect(honest.status, honest.stdout + honest.stderr).toBe(0);
      expect(honest.stdout).toContain('commands executed successfully.');
      expect(honest.stdout).toMatch(/^products\s+2\s+2\s+ok$/m);
      expect(honest.stdout).toMatch(/^map_elements\s+6\s+6\s+ok$/m);
      expect(honest.stdout).toMatch(/every table is at its manifest count, and every foreign key resolves$/m);
      // the same dump, its manifest claiming a product that is not there
      const at = sql.lastIndexOf('-- storemap-backup ');
      fs.writeFileSync(file, gzipSync(Buffer.from(sql.slice(0, at) + sql.slice(at).replace('"products":2', '"products":3'), 'utf8')));
      const caught = drill(file);
      expect(caught.status, caught.stdout).toBe(1);
      expect(caught.stdout).toMatch(/^products\s+3\s+2\s+MISMATCH$/m);
      expect(caught.stdout).toMatch(/^1 check does not match the manifest/m);
      // its throwaway database went with it
      expect(fs.readdirSync(os.tmpdir()).filter((name: string) => name.startsWith('storemap-restore-drill-'))).toEqual(before);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

/* ---- The size the backup is built for: 120,000 products, a pin each — and a
 * table of random bytes, which gzip cannot shrink, so the dump goes to R2 as
 * more than one part. ---- */

describe('a 120,000-product store', () => {
  const PRODUCTS = 120_000;
  const BLOBS = 70; // rows of 100,000 random bytes: 7 MB
  let big: TestServer;
  let scratch: TestServer | undefined;
  let manifest: BackupManifest;
  let sql = '';

  /** The dump's database and statements — everything but the two lines that name the moment it was taken. */
  const body = (text: string) => text.slice(text.indexOf('\nPRAGMA'), text.lastIndexOf('-- storemap-backup'));

  beforeAll(async () => {
    big = await startServer();
    await big.env.DB.batch([
      big.env.DB.prepare("INSERT INTO users (id, email, name, avatar_url, provider, provider_sub) VALUES ('u1', 'owner@example.com', 'Owner', '', 'dev', 'u1')"),
      big.env.DB.prepare("INSERT INTO stores (id, owner_id, name, slug, is_public) VALUES ('s1', 'u1', 'Scale Mart', 'scale-mart', 1)"),
      big.env.DB.prepare("INSERT INTO floors (id, store_id, name, level) VALUES ('f1', 's1', 'Ground', 1)"),
      big.env.DB.prepare('CREATE TABLE payloads (id INTEGER PRIMARY KEY, payload BLOB)'),
    ]);
    // through D1's batch, as a load of the catalogue would go in: 20,000 rows a statement
    for (let at = 0; at < PRODUCTS; at += 20_000) {
      const ids = JSON.stringify(Array.from({ length: Math.min(20_000, PRODUCTS - at) }, (_, i) => at + i));
      await big.env.DB.batch([
        big.env.DB.prepare(
          `INSERT INTO products (id, store_id, name, brand, sku, barcode, price, description)
           SELECT 'p-' || value, 's1', 'Item ' || value, 'Brand ' || (value % 50), 'SKU-' || value, '400' || (1000000000 + value), 1.5,
                  'A description of item ' || value
           FROM json_each(?)`
        ).bind(ids),
        big.env.DB.prepare(
          `INSERT INTO product_locations (id, product_id, floor_id, x, y, rot, meta)
           SELECT 'l-' || value, 'p-' || value, 'f1', (value % 40) * 1.5, (value % 20) * 2.5, 0, '{"shelfId":"e1","shelf_level":1}'
           FROM json_each(?)`
        ).bind(ids),
      ]);
    }
    const random = () => {
      const bytes = new Uint8Array(100_000);
      for (let at = 0; at < bytes.length; at += 60_000) crypto.getRandomValues(bytes.subarray(at, at + 60_000)); // getRandomValues takes 64 KB at a time
      return bytes;
    };
    for (let at = 0; at < BLOBS; at += 35) {
      await big.env.DB.batch(Array.from({ length: Math.min(35, BLOBS - at) }, () => big.env.DB.prepare('INSERT INTO payloads (payload) VALUES (?)').bind(random())));
    }
  }, 120_000);

  afterAll(async () => {
    await scratch?.close();
    await big?.close();
  });

  it('is dumped by the cron in a handful of queries, into one object of more than one part', async () => {
    // the plan is the count: three queries for the schema and it, then one per
    // read batch (test/backup.test.ts counts what the dump sends) — 44 at most
    const plan = await planBackup(big.env);
    const pages = Object.values(plan.pages).reduce((sum, n) => sum + n, 0);
    expect(pages).toBeGreaterThan(20);
    expect(plan.reads.length + 3).toBeLessThanOrEqual(44);
    expect(plan.reads.length + 3).toBeLessThan(pages);

    const started = Date.now();
    await big.worker.scheduled({ cron: '0 * * * *', scheduledTime: new Date() });
    const took = Date.now() - started;
    const newest = (await newestBackup(big.env))!;
    const object = (await big.env.MEDIA.get(newest.key))!;
    // more than 5 MiB gzipped: it went to R2 in more than one part, and is one object
    expect(object.size).toBeGreaterThan(5 * 1024 * 1024);
    expect(object.httpMetadata?.contentType).toBe('application/gzip');
    const metadata = object.customMetadata ?? {};
    manifest = { takenAt: metadata.takenAt!, counts: JSON.parse(metadata.counts!), skipped: JSON.parse(metadata.skipped!) };
    sql = await gunzip(new Uint8Array(await object.arrayBuffer()));
    console.log(`[scale] ${PRODUCTS} products + ${PRODUCTS} pins + ${BLOBS} blobs: ${plan.reads.length + 3} queries, ${object.size} bytes gzipped, ${Buffer.byteLength(sql)} bytes of SQL; the cron took ${took} ms`);
    expect(manifest.counts).toMatchObject({ products: PRODUCTS, product_locations: PRODUCTS, products_fts: PRODUCTS, payloads: BLOBS });
    expect(manifest.skipped).toEqual({ media: { rows: 0, reason: expect.stringContaining('load-demo-photos.mjs') } });
    // no statement is too big for D1, and there is not one a row: 120,000
    // products go in a few hundred INSERTs
    const lines = sql.split('\n');
    const largest = Math.max(...lines.filter((line) => /^(INSERT|UPDATE) /.test(line)).map((line) => Buffer.byteLength(line)));
    expect(largest).toBeLessThanOrEqual(100_000);
    const productInserts = lines.filter((line) => line.startsWith('INSERT INTO "products" (')).length;
    expect(productInserts).toBeGreaterThan(10);
    expect(productInserts).toBeLessThan(1_000);
  }, 120_000);

  it('is the same SQL the cron streamed as exportDatabase() joins, byte for byte', async () => {
    const joined = (await exportDatabase(big.env)).sql;
    expect(body(sql).length).toBeGreaterThan(30_000_000);
    expect(body(sql)).toBe(body(joined));
  }, 120_000);

  it('restores whole in seconds: every count, the search index, the bytes', async () => {
    scratch = await startServer();
    const started = Date.now();
    await applyDump(scratch.env, sql);
    console.log(`[scale] restore of the 120,000-product store: ${Date.now() - started} ms`);
    expect(await verifyRestore(scratch.env, manifest)).toEqual([]);
    expect(await rows(scratch, 'PRAGMA foreign_key_check')).toEqual([]);
    // the index was rebuilt over every product, on the rowids they kept
    const match = (server: TestServer) =>
      rows(server, "SELECT p.rowid AS rowid, p.id AS id FROM products p JOIN products_fts fts ON fts.rowid = p.rowid WHERE products_fts MATCH ?", '"item 119999"');
    expect(await match(scratch)).toEqual(await match(big));
    expect(await match(big)).toEqual([{ rowid: 120_000, id: 'p-119999' }]);
    // first and last rows, and the random bytes as they were
    const ends = 'SELECT (SELECT hex(payload) FROM payloads WHERE id = 1) AS first, (SELECT hex(payload) FROM payloads WHERE id = ?) AS last';
    expect(await rows(scratch, ends, BLOBS)).toEqual(await rows(big, ends, BLOBS));
    const names = 'SELECT id, name, brand, sku, barcode, price, description FROM products WHERE rowid IN (1, 60000, 120000) ORDER BY rowid';
    expect(await rows(scratch, names)).toEqual(await rows(big, names));
    // and the restored Worker serves it: the public search, through the rebuilt index
    const found = await scratch.json(`/api/public/stores/scale-mart/search?q=${encodeURIComponent('item 119999')}`);
    expect(found.results.map((r: { id: string }) => r.id)).toEqual(['p-119999']);
  }, 120_000);
});
