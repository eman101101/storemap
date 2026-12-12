/**
 * The FTS5 helpers (src/search.ts): what becomes of a shopper's keystrokes as
 * a MATCH expression, and the re-indexing that follows a category's rename or
 * removal. The index is the real one (migrate() builds it on the D1 double),
 * so every expression here is run by SQLite's FTS5 itself.
 */
import { describe, expect, it } from 'vitest';
import { migrate } from '../src/migrate';
import { ftsExpression, reindexStoreFts } from '../src/search';
import { sqliteEnv, insertUser } from './helpers/d1';

/**
 * A migrated database with two stores. `s1` has two products in its category
 * `c-dairy`, a bread of its own, and one with neither brand nor category;
 * `s2` has a milk of its own in a dairy of its own. The insert triggers fill
 * the index as the rows go in.
 */
async function fresh() {
  const { env, close } = sqliteEnv();
  await migrate(env);
  await insertUser(env, 'u1');
  await env.DB.batch([
    env.DB.prepare("INSERT INTO stores (id, owner_id, name, slug) VALUES ('s1', 'u1', 'One', 'one'), ('s2', 'u1', 'Two', 'two')"),
    env.DB.prepare("INSERT INTO categories (id, store_id, name) VALUES ('c-dairy', 's1', 'Dairy'), ('c-bakery', 's1', 'Bakery'), ('c2', 's2', 'Dairy')"),
    env.DB.prepare("INSERT INTO products (id, store_id, name, brand, sku, barcode, category_id) VALUES ('milk', 's1', 'Oat Milk 2%', 'Oatly', 'OAT-1', '4006381333931', 'c-dairy')"),
    env.DB.prepare("INSERT INTO products (id, store_id, name, category_id) VALUES ('semi', 's1', 'Semi-skimmed Milk', 'c-dairy')"),
    env.DB.prepare("INSERT INTO products (id, store_id, name, brand) VALUES ('barista', 's1', 'Barista', 'Oatly Barista')"),
    env.DB.prepare("INSERT INTO products (id, store_id, name, category_id) VALUES ('bread', 's1', 'Bread', 'c-bakery')"),
    env.DB.prepare("INSERT INTO products (id, store_id, name, brand, sku, barcode, category_id) VALUES ('milk2', 's2', 'Milk', 'DairyCo', 'M-2', '5012345678900', 'c2')"),
  ]);
  /** The names of `s1`'s products the expression finds, as the shopper search reads the index. */
  const found = async (input: unknown) =>
    (
      await env.DB.prepare(
        "SELECT p.id FROM products p JOIN products_fts fts ON fts.rowid = p.rowid WHERE products_fts MATCH ? AND p.store_id = 's1' ORDER BY p.id"
      )
        .bind(ftsExpression(input))
        .all<{ id: string }>()
    ).results.map((r) => r.id);
  /** What the index holds for a store's products, by product. */
  const index = (storeId: string) =>
    env.DB.prepare('SELECT rowid, name, brand, sku, barcode, category_name FROM products_fts WHERE rowid IN (SELECT rowid FROM products WHERE store_id = ?) ORDER BY rowid')
      .bind(storeId)
      .all<{ rowid: number; name: string; brand: string; sku: string; barcode: string; category_name: string }>()
      .then((r) => r.results);
  return { env, close, found, index };
}

describe('ftsExpression', () => {
  it('is a prefix search on each word, quoted', () => {
    expect(ftsExpression('oat milk')).toBe('"oat"* "milk"*');
    expect(ftsExpression('OAT')).toBe('"oat"*');
    expect(ftsExpression('Milk 2%')).toBe('"milk"* "2%"*');
  });

  it('is null — not searchable — for anything with no word in it', () => {
    for (const input of ['', '   ', '\n\t', '!!!', '?? --', null, undefined, 0, false]) expect(ftsExpression(input), String(input)).toBeNull();
  });

  it('keeps the first six words, and lets the rest go', () => {
    expect(ftsExpression('one two three four five six seven eight')).toBe('"one"* "two"* "three"* "four"* "five"* "six"*');
  });

  it('splits on any whitespace, and drops what holds no letter or number', () => {
    expect(ftsExpression('oat\tmilk\nbread')).toBe('"oat"* "milk"* "bread"*');
    expect(ftsExpression('  milk !!! 2% && ')).toBe('"milk"* "2%"*');
  });

  it('doubles a quote inside a word, so no quote can end the term early', () => {
    expect(ftsExpression('say "hi"')).toBe('"say"* """hi"""*');
    expect(ftsExpression('"')).toBeNull();
  });

  it('reads letters of every script as words', () => {
    expect(ftsExpression('Crème café 日本語')).toBe('"crème"* "café"* "日本語"*');
  });

  it('finds what it says on the real index: every word a prefix, on the name, the brand, the code, the barcode or the category', async () => {
    const { close, found } = await fresh();
    expect(await found('oat milk')).toEqual(['milk']); // all the words, whatever column each is in
    expect(await found('oat')).toEqual(['barista', 'milk']); // a keystroke: the name of one, the brand of the other
    expect(await found('MIL')).toEqual(['milk', 'semi']);
    expect(await found('oat bre')).toEqual([]); // one word without the other is nothing
    expect(await found('bake')).toEqual(['bread']); // by its category
    expect(await found('4006381')).toEqual(['milk']); // by its barcode
    expect(await found('zzz')).toEqual([]);
    close();
  });

  it('is always a query FTS5 accepts, and its words are only ever words', async () => {
    const { close, found } = await fresh();
    // operators, a column filter, a stray caret, brackets and quotes: none of it is syntax
    for (const typed of ['bread OR milk', 'milk" OR *', 'NEAR(milk bread)', '^milk', 'milk AND (SELECT', "'milk'", 'name:milk', 'milk*', '+milk -bread']) {
      expect(ftsExpression(typed), typed).toBeTypeOf('string');
      await expect(found(typed), typed).resolves.toBeTypeOf('object');
    }
    // an OR is two words that must both be there — not a wider search
    expect(ftsExpression('bread OR milk')).toBe('"bread"* "or"* "milk"*');
    expect(await found('bread OR milk')).toEqual([]);
    expect(await found('milk OR bread')).toEqual([]);
    close();
  });
});

describe('reindexStoreFts', () => {
  it('follows a category’s rename, which no product trigger sees', async () => {
    const { env, close, index } = await fresh();
    expect((await index('s1')).find((r) => r.name === 'Oat Milk 2%')).toMatchObject({ category_name: 'Dairy' });
    await env.DB.prepare("UPDATE categories SET name = 'Chilled' WHERE id = 'c-dairy'").run();
    // the index still says what the category was called
    expect((await index('s1')).map((r) => [r.name, r.category_name])).toEqual([
      ['Oat Milk 2%', 'Dairy'],
      ['Semi-skimmed Milk', 'Dairy'],
      ['Barista', ''],
      ['Bread', 'Bakery'],
    ]);
    await reindexStoreFts(env, 's1');
    expect((await index('s1')).map((r) => [r.name, r.category_name])).toEqual([
      ['Oat Milk 2%', 'Chilled'],
      ['Semi-skimmed Milk', 'Chilled'],
      ['Barista', ''],
      ['Bread', 'Bakery'],
    ]);
    close();
  });

  it('follows a category’s removal too: its products are left in no category, not in one that is gone', async () => {
    const { env, close, index } = await fresh();
    await env.DB.prepare("DELETE FROM categories WHERE id = 'c-bakery'").run();
    expect((await env.DB.prepare("SELECT category_id FROM products WHERE id = 'bread'").first<{ category_id: string | null }>())!.category_id).toBeNull();
    // (The comment in search.ts says the SET NULL leaves the index saying
    // "Bakery". On this SQLite it does not: the product trigger fires with the
    // foreign key. What is promised is the state after, which holds either way.)
    await reindexStoreFts(env, 's1');
    expect((await index('s1')).map((r) => [r.name, r.category_name])).toEqual([
      ['Oat Milk 2%', 'Dairy'],
      ['Semi-skimmed Milk', 'Dairy'],
      ['Barista', ''],
      ['Bread', ''],
    ]);
    close();
  });

  it('rewrites a store’s own rows — whole, as the triggers write them — and touches nobody else’s', async () => {
    const { env, close, index } = await fresh();
    await env.DB.prepare("UPDATE categories SET name = 'Chilled' WHERE id = 'c-dairy'").run();
    await env.DB.prepare("UPDATE categories SET name = 'Elsewhere' WHERE id = 'c2'").run();
    const before = await index('s1');
    const elsewhereBefore = await index('s2');
    await reindexStoreFts(env, 's1');
    await reindexStoreFts(env, 's1'); // and again: nothing doubles
    const after = await index('s1');
    expect(after).toHaveLength(before.length);
    expect(after.map((r) => r.rowid)).toEqual(before.map((r) => r.rowid)); // the product's own rowid, as the search joins on it
    expect(after).toEqual([
      { rowid: expect.any(Number), name: 'Oat Milk 2%', brand: 'Oatly', sku: 'OAT-1', barcode: '4006381333931', category_name: 'Chilled' },
      { rowid: expect.any(Number), name: 'Semi-skimmed Milk', brand: '', sku: '', barcode: '', category_name: 'Chilled' },
      { rowid: expect.any(Number), name: 'Barista', brand: 'Oatly Barista', sku: '', barcode: '', category_name: '' },
      { rowid: expect.any(Number), name: 'Bread', brand: '', sku: '', barcode: '', category_name: 'Bakery' },
    ]);
    expect(await index('s2')).toEqual(elsewhereBefore); // still "Dairy": that store has not been re-indexed
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM products_fts').first<{ n: number }>()).toEqual({ n: 5 });
    close();
  });

  it('is nothing to do for a store without products — or without a store', async () => {
    const { env, close, index } = await fresh();
    const before = await index('s2');
    await reindexStoreFts(env, 'no-such-store');
    expect(await index('s2')).toEqual(before);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM products_fts').first<{ n: number }>()).toEqual({ n: 5 });
    close();
  });
});
