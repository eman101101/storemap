/**
 * Misplaced-item reports on D1 (src/reports.ts): what a shopper may file — a
 * daily cap, and one open report on an item — and what the owner is shown of
 * it. Times are the database's own ("two hours ago" is written as the database
 * says it), so no test depends on the clock it runs under.
 */
import { describe, expect, it } from 'vitest';
import type { Env } from '../src/config';
import { migrate } from '../src/migrate';
import { DAILY_REPORT_CAP, reportsToday, fileReport, reportsForStore, setReportStatus } from '../src/reports';
import { sqliteEnv, insertUser } from './helpers/d1';

const SHOPPER = { id: 'shopper' };
const MATE = { id: 'mate' };
const STORE = { id: 's1' };

interface ReportRow {
  id: string;
  product_id: string;
  reporter_user_id: string;
  note: string;
  status: string;
  created_at: string;
  resolved_at: string | null;
}

/** `n` in s1, `p1` … `p<n>` — "Item 1" … — enough that a shopper can reach the cap on distinct items. */
const PRODUCTS = DAILY_REPORT_CAP + 4;

/**
 * A migrated database with two stores: `s1`, with a floor, a shelf on it, and
 * `Item 1` sitting on that shelf; and `s2`, somebody else's, with one product.
 */
async function fresh() {
  const { env, close } = sqliteEnv();
  await migrate(env);
  for (const id of ['owner', 'other', 'shopper', 'mate']) await insertUser(env, id);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO stores (id, owner_id, name, slug) VALUES ('s1', 'owner', 'Corner Mart', 'corner-mart'), ('s2', 'other', 'Elsewhere', 'elsewhere')"),
    env.DB.prepare("INSERT INTO floors (id, store_id, name) VALUES ('f1', 's1', 'Ground')"),
    env.DB.prepare("INSERT INTO map_elements (id, floor_id, type, shape, geometry, label) VALUES ('shelf-1', 'f1', 'shelf', 'rect', '{\"x\":1,\"y\":1,\"w\":4,\"h\":1}', 'Aisle 1')"),
    ...Array.from({ length: PRODUCTS }, (_, i) => env.DB.prepare('INSERT INTO products (id, store_id, name) VALUES (?, ?, ?)').bind(`p${i + 1}`, 's1', `Item ${i + 1}`)),
    env.DB.prepare("INSERT INTO products (id, store_id, name) VALUES ('elsewhere-1', 's2', 'Their Item')"),
    env.DB.prepare("INSERT INTO product_locations (id, product_id, floor_id, x, y, meta) VALUES ('l1', 'p1', 'f1', 2, 3, '{\"shelfId\":\"shelf-1\"}')"),
  ]);
  const reports = async (storeId = 's1') =>
    (await env.DB.prepare('SELECT id, product_id, reporter_user_id, note, status, created_at, resolved_at FROM item_reports WHERE store_id = ? ORDER BY rowid').bind(storeId).all<ReportRow>()).results;
  return { env, close, reports };
}

let sequence = 0;
/** One open report, written straight to the table `ago` by the database's clock — as a report filed that long ago. */
const filed = (env: Env, userId: string, productId: string, ago: string, status = 'open', storeId = 's1') =>
  env.DB.prepare("INSERT INTO item_reports (id, store_id, product_id, reporter_user_id, note, status, created_at) VALUES (?, ?, ?, ?, 'written by hand', ?, datetime('now', ?))")
    .bind(`w${++sequence}`, storeId, productId, userId, status, ago)
    .run();

describe('DAILY_REPORT_CAP', () => {
  it('is twenty', () => {
    expect(DAILY_REPORT_CAP).toBe(20);
  });
});

describe('reportsToday', () => {
  it('is zero for somebody who has filed nothing', async () => {
    const { env, close } = await fresh();
    expect(await reportsToday(env, 'shopper')).toBe(0);
    expect(await reportsToday(env, 'nobody')).toBe(0);
    close();
  });

  it('counts a shopper’s own reports of the last day — a day being the twenty-four hours behind, not the calendar one', async () => {
    const { env, close } = await fresh();
    await filed(env, 'shopper', 'p1', '-2 hours');
    await filed(env, 'shopper', 'p2', '-23 hours');
    await filed(env, 'mate', 'p3', '-1 hour'); // somebody else's
    await filed(env, 'shopper', 'p4', '-25 hours'); // the day before
    await filed(env, 'shopper', 'p5', '-3 days', 'open', 's2'); // another store's
    expect(await reportsToday(env, 'shopper')).toBe(2);
    expect(await reportsToday(env, 'mate')).toBe(1);
    close();
  });

  it('counts a report whatever became of it', async () => {
    const { env, close } = await fresh();
    await filed(env, 'shopper', 'p1', '-2 hours', 'resolved');
    await filed(env, 'shopper', 'p2', '-2 hours', 'dismissed');
    expect(await reportsToday(env, 'shopper')).toBe(2);
    close();
  });
});

describe('fileReport', () => {
  it('files an open report for the shopper, on the product, and says which it made', async () => {
    const { env, close, reports } = await fresh();
    const answer = await fileReport(env, STORE, SHOPPER, { productId: 'p1', note: 'It is on B3, not A1' });
    expect(answer).toEqual({ report: { id: expect.any(String), product_id: 'p1', status: 'open', note: 'It is on B3, not A1', repeated: false } });
    expect(await reports()).toEqual([
      { id: (answer as { report: { id: string } }).report.id, product_id: 'p1', reporter_user_id: 'shopper', note: 'It is on B3, not A1', status: 'open', created_at: expect.any(String), resolved_at: null },
    ]);
    close();
  });

  it('is the 404 of a product that is not there — or is another store’s', async () => {
    const { env, close, reports } = await fresh();
    for (const productId of ['nope', 'elsewhere-1', undefined, null, '']) {
      expect(await fileReport(env, STORE, SHOPPER, { productId, note: 'x' }), String(productId)).toEqual({ error: 'Unknown product', status: 404 });
    }
    expect(await reports()).toEqual([]);
    close();
  });

  it('keeps the note to 300 characters, trimmed; and no note is an empty one', async () => {
    const { env, close } = await fresh();
    const notes: [unknown, string][] = [
      [`  ${'x'.repeat(400)}  `, 'x'.repeat(300)],
      ['  It is on B3  ', 'It is on B3'],
      [null, ''],
      [undefined, ''],
      [42, '42'],
    ];
    for (const [note, kept] of notes) {
      const answer = (await fileReport(env, STORE, SHOPPER, { productId: 'p1', note })) as { report: { note: string } };
      expect(answer.report.note, String(note)).toBe(kept);
    }
    close();
  });

  it('a second report on the same item changes the one that is open, and says it is a repeat', async () => {
    const { env, close, reports } = await fresh();
    const first = (await fileReport(env, STORE, SHOPPER, { productId: 'p1', note: 'It is on B3' })) as { report: { id: string } };
    const again = await fileReport(env, STORE, SHOPPER, { productId: 'p1', note: 'B3, bottom shelf' });
    expect(again).toEqual({ report: { id: first.report.id, product_id: 'p1', status: 'open', note: 'B3, bottom shelf', repeated: true } });
    expect(await reports()).toHaveLength(1); // nothing doubled
    // another item is another report
    const other = (await fileReport(env, STORE, SHOPPER, { productId: 'p2', note: 'A2' })) as { report: { repeated: boolean } };
    expect(other.report.repeated).toBe(false);
    expect(await reports()).toHaveLength(2);
    close();
  });

  it('an item is held only while the report on it is open', async () => {
    const { env, close, reports } = await fresh();
    for (const [productId, status] of [['p1', 'resolved'], ['p2', 'dismissed']] as const) {
      const first = (await fileReport(env, STORE, SHOPPER, { productId, note: 'Here' })) as { report: { id: string } };
      await setReportStatus(env, 's1', first.report.id, status);
      // the owner has dealt with it, and the item is still wrong: a report of its own
      const again = (await fileReport(env, STORE, SHOPPER, { productId, note: 'Still here' })) as { report: { id: string; repeated: boolean } };
      expect(again.report.repeated, status).toBe(false);
      expect(again.report.id, status).not.toBe(first.report.id);
    }
    expect(await reports()).toHaveLength(4);
    close();
  });

  it('one shopper’s open report does not hold the item for another', async () => {
    const { env, close, reports } = await fresh();
    await fileReport(env, STORE, SHOPPER, { productId: 'p1', note: 'Shopper says' });
    const mate = (await fileReport(env, STORE, MATE, { productId: 'p1', note: 'Mate too' })) as { report: { repeated: boolean } };
    expect(mate.report.repeated).toBe(false);
    expect((await reports()).map((r) => r.reporter_user_id)).toEqual(['shopper', 'mate']);
    close();
  });

  it('stops a shopper at the cap for the day, and writes nothing past it', async () => {
    const { env, close, reports } = await fresh();
    for (let i = 1; i < DAILY_REPORT_CAP; i++) expect((await fileReport(env, STORE, SHOPPER, { productId: `p${i}`, note: 'Wrong shelf' })) as { error?: string }).not.toHaveProperty('error');
    expect(await reports()).toHaveLength(DAILY_REPORT_CAP - 1);
    // the twentieth goes in…
    expect(await fileReport(env, STORE, SHOPPER, { productId: `p${DAILY_REPORT_CAP}`, note: 'One more' })).not.toHaveProperty('error');
    // …and the twenty-first does not
    expect(await fileReport(env, STORE, SHOPPER, { productId: `p${DAILY_REPORT_CAP + 1}`, note: 'And another' })).toEqual({
      error: 'You have filed the maximum number of reports for today. Thank you for helping.',
      status: 429,
    });
    expect(await reports()).toHaveLength(DAILY_REPORT_CAP);
    // the cap is each shopper's own
    expect(await fileReport(env, STORE, MATE, { productId: `p${DAILY_REPORT_CAP + 1}`, note: 'Somebody else' })).not.toHaveProperty('error');
    close();
  });

  it('counts the cap from the table: reports from before the last day take no room in it', async () => {
    const { env, close, reports } = await fresh();
    for (let i = 0; i < DAILY_REPORT_CAP; i++) await filed(env, 'shopper', 'p1', '-25 hours');
    await filed(env, 'shopper', 'p2', '-3 days');
    expect(await reports()).toHaveLength(DAILY_REPORT_CAP + 1);
    // yesterday's are forgotten: today starts empty, and a report goes in
    expect(await fileReport(env, STORE, SHOPPER, { productId: 'p3', note: 'Still wrong' })).not.toHaveProperty('error');
    expect(await reports()).toHaveLength(DAILY_REPORT_CAP + 2);
    close();
  });
});

describe('reportsForStore', () => {
  it('lists them open first and newest first, with the reporter, the product and where it sits', async () => {
    const { env, close } = await fresh();
    await filed(env, 'shopper', 'p2', '-3 days', 'resolved');
    await filed(env, 'shopper', 'p1', '-2 hours');
    await filed(env, 'mate', 'p3', '-1 hour');
    await filed(env, 'shopper', 'p4', '-5 hours', 'dismissed');
    await filed(env, 'gone', 'p5', '-30 minutes', 'open'); // a reporter whose account is no more
    const listed = await reportsForStore(env, 's1');
    expect(listed.map((r) => [r.product_id, r.status, r.reporter_email, r.product_name, r.shelf_id, r.note])).toEqual([
      ['p5', 'open', null, 'Item 5', null, 'written by hand'],
      ['p3', 'open', 'mate@example.com', 'Item 3', null, 'written by hand'],
      ['p1', 'open', 'shopper@example.com', 'Item 1', 'shelf-1', 'written by hand'], // where the map says it is
      ['p4', 'dismissed', 'shopper@example.com', 'Item 4', null, 'written by hand'],
      ['p2', 'resolved', 'shopper@example.com', 'Item 2', null, 'written by hand'],
    ]);
    // every field of a row, as the owner's page reads it
    expect(Object.keys(listed[0]!).sort()).toEqual(['created_at', 'id', 'note', 'product_id', 'product_name', 'reporter_email', 'resolved_at', 'shelf_id', 'status'].sort());
    expect(listed[0]).toMatchObject({ id: expect.any(String), created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/), resolved_at: null });
    close();
  });

  it('is nothing for a store without reports, and leaves other stores’ reports out', async () => {
    const { env, close } = await fresh();
    expect(await reportsForStore(env, 's1')).toEqual([]);
    await filed(env, 'other', 'elsewhere-1', '-1 hour', 'open', 's2');
    expect(await reportsForStore(env, 's1')).toEqual([]);
    expect((await reportsForStore(env, 's2')).map((r) => r.product_name)).toEqual(['Their Item']);
    close();
  });
});

describe('setReportStatus', () => {
  it('resolves or dismisses: the status is written, with the moment of it', async () => {
    const { env, close, reports } = await fresh();
    const first = (await fileReport(env, STORE, SHOPPER, { productId: 'p1', note: 'Here' })) as { report: { id: string } };
    for (const status of ['resolved', 'dismissed']) {
      const next = (await fileReport(env, STORE, SHOPPER, { productId: 'p2', note: 'Here' })) as { report: { id: string } };
      expect(await setReportStatus(env, 's1', next.report.id, status)).toEqual({ id: next.report.id, status, resolved_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/) });
    }
    expect((await reports()).map((r) => [r.id !== first.report.id, r.status, r.resolved_at !== null])).toEqual([
      [false, 'open', false],
      [true, 'resolved', true],
      [true, 'dismissed', true],
    ]);
    // a report already dealt with can be dealt with again
    expect(await setReportStatus(env, 's1', first.report.id, 'resolved')).toMatchObject({ id: first.report.id, status: 'resolved' });
    close();
  });

  it('is null, and changes nothing, for a status that is neither', async () => {
    const { env, close, reports } = await fresh();
    const { report } = (await fileReport(env, STORE, SHOPPER, { productId: 'p1', note: 'Here' })) as { report: { id: string } };
    const before = await reports();
    for (const status of ['open', '', 'RESOLVED', 'resolved ', 'closed', 'dismissed\n']) {
      expect(await setReportStatus(env, 's1', report.id, status), JSON.stringify(status)).toBeNull();
    }
    expect(await reports()).toEqual(before);
    close();
  });

  it('is null for a report that is not there — or is another store’s', async () => {
    const { env, close, reports } = await fresh();
    await filed(env, 'other', 'elsewhere-1', '-1 hour', 'open', 's2');
    expect(await setReportStatus(env, 's1', 'no-such-report', 'resolved')).toBeNull();
    expect(await setReportStatus(env, 's1', 'elsewhere-1', 'resolved')).toBeNull();
    expect((await reports('s2'))[0]!.status).toBe('open');
    close();
  });
});
