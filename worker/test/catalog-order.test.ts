/**
 * Migrations 028 and 029. 028 is the index every page, export and owner search
 * sorts by — a store's items by name ignoring case, then by id, the order the
 * catalogue is listed in — so a page no longer sorts the whole store. 029 is
 * the Shopify inventory item id a synced variant carries, with the index an
 * inventory webhook resolves it through.
 *
 * As 027's (test/audit.test.ts): each applies on a fresh database, is
 * tolerated on a re-run, and upgrades a database left at the migration before.
 */
import { describe, it, expect } from 'vitest';
import type { Env } from '../src/config';
import { migrate } from '../src/migrate';
import { sqliteEnv, insertUser } from './helpers/d1';

/** A migrated database. */
async function fresh() {
  const { env, close } = sqliteEnv();
  await migrate(env);
  return { env, close };
}

/**
 * A database as 027 left it: neither index, and no inventory item id on a
 * product. `withItems` puts a store with two items in it first, so the upgrade
 * has rows to work on.
 */
async function at027(withItems = false) {
  const { env, close } = sqliteEnv();
  await migrate(env);
  if (withItems) await seed(env);
  await env.DB.prepare('DROP INDEX idx_products_store_name').run();
  await env.DB.prepare('DROP INDEX idx_products_store_inventory_item').run();
  await env.DB.prepare('ALTER TABLE products DROP COLUMN inventory_item_id').run();
  await env.DB.prepare("DELETE FROM migrations WHERE name IN ('028-catalog-order', '029-shopify-inventory-item')").run();
  return { env, close };
}

/** A database as 028 left it: the catalogue order indexed, no inventory item id. */
async function at028() {
  const { env, close } = sqliteEnv();
  await migrate(env);
  await seed(env);
  await env.DB.prepare('DROP INDEX idx_products_store_inventory_item').run();
  await env.DB.prepare('ALTER TABLE products DROP COLUMN inventory_item_id').run();
  await env.DB.prepare("DELETE FROM migrations WHERE name = '029-shopify-inventory-item'").run();
  return { env, close };
}

/** An account (`u1`) whose store (`s1`) carries two items. */
async function seed(env: Env) {
  await insertUser(env, 'u1');
  await env.DB.prepare("INSERT INTO stores (id, owner_id, name, slug) VALUES ('s1', 'u1', 'Mart', 'mart')").run();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO products (id, store_id, name) VALUES ('p1', 's1', 'Milk')"),
    env.DB.prepare("INSERT INTO products (id, store_id, name) VALUES ('p2', 's1', 'Bread')"),
  ]);
}

const ledger = async (env: Env) =>
  ((await env.DB.prepare('SELECT name FROM migrations ORDER BY id').all()).results as { name: string }[]).map((r) => r.name);
const columns = async (env: Env, table: string) =>
  ((await env.DB.prepare('SELECT name FROM pragma_table_info(?)').bind(table).all()).results as { name: string }[]).map((r) => r.name);
/** How a database defines an index — its CREATE INDEX, or nothing. */
const indexSql = async (env: Env, name: string) =>
  ((await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?").bind(name).all()).results as { sql: string }[]).map((r) => r.sql);
/** How a database answers a statement — its query plan, a line a step. */
const plan = async (env: Env, sql: string, ...params: unknown[]) =>
  ((await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...params).all()).results as { detail: string }[]).map((r) => r.detail);

/** A page of a store's items — the items after a cursor's, in the catalogue's order — as the public routes write the cursor's position (a row-value comparison). */
const PAGE = `SELECT p.id FROM products p
  WHERE p.store_id = ? AND (p.name COLLATE NOCASE, p.id) > (?, ?)
  ORDER BY p.name COLLATE NOCASE, p.id LIMIT ?`;
/** The same page as the owner routes write it: the same rows, with the cursor's name as a range the index can seek to. */
const OWNER_PAGE = `SELECT p.id FROM products p
  WHERE p.store_id = ? AND p.name COLLATE NOCASE >= ? AND (p.name COLLATE NOCASE > ? OR p.id > ?)
  ORDER BY p.name COLLATE NOCASE, p.id LIMIT ?`;
/** Both, with what each binds: the store, where the cursor stands, and the page's size. */
const KEYSET_PAGES = [
  { name: 'the row-value comparison', sql: PAGE, params: ['s1', 'Milk', 'p1', 200] },
  { name: 'the range the owner routes seek with', sql: OWNER_PAGE, params: ['s1', 'Milk', 'Milk', 'p1', 200] },
];
/** The item of one store that carries an inventory item id, as an inventory webhook looks it up. */
const BY_INVENTORY_ITEM = 'SELECT id FROM products WHERE store_id = ? AND inventory_item_id = ?';

describe('migration 028-catalog-order', () => {
  it('applies on a fresh database: one index — the store, the name ignoring case, the id — and a page is read through it, with nothing to sort', async () => {
    const { env, close } = await fresh();
    expect(await ledger(env)).toContain('028-catalog-order');
    expect(await indexSql(env, 'idx_products_store_name')).toEqual(['CREATE INDEX idx_products_store_name ON products(store_id, name COLLATE NOCASE, id)']);
    for (const { name, sql, params } of KEYSET_PAGES) {
      const steps = (await plan(env, sql, ...params)).join('\n');
      expect(steps, name).toMatch(/USING (COVERING )?INDEX idx_products_store_name/);
      expect(steps, name).not.toMatch(/TEMP B-TREE/);
    }
    close();
  });

  it('is tolerated on a re-run', async () => {
    const { env, close } = await fresh();
    await migrate(env);
    await migrate(env);
    expect((await ledger(env)).filter((name) => name === '028-catalog-order')).toEqual(['028-catalog-order']); // recorded once
    expect(await indexSql(env, 'idx_products_store_name')).toHaveLength(1); // nothing was added twice
    close();
  });

  it('finishes a run another cold start left after its statement: the index is there, the record is not', async () => {
    const { env, close } = await fresh();
    await env.DB.prepare("DELETE FROM migrations WHERE name = '028-catalog-order'").run();
    await migrate(env); // CREATE INDEX IF NOT EXISTS — a no-op, and the migration is recorded
    expect((await ledger(env)).filter((name) => name === '028-catalog-order')).toEqual(['028-catalog-order']);
    expect(await indexSql(env, 'idx_products_store_name')).toHaveLength(1);
    close();
  });

  it('upgrades a database that is at 027: a page sorted in full before, read through the index after', async () => {
    const { env, close } = await at027(true);
    expect(await indexSql(env, 'idx_products_store_name')).toEqual([]);
    for (const { name, sql, params } of KEYSET_PAGES) {
      const before = (await plan(env, sql, ...params)).join('\n');
      expect(before, name).toMatch(/TEMP B-TREE/);
      expect(before, name).not.toContain('idx_products_store_name');
    }

    await migrate(env);

    expect(await ledger(env)).toContain('028-catalog-order');
    for (const { name, sql, params } of KEYSET_PAGES) {
      const after = (await plan(env, sql, ...params)).join('\n');
      expect(after, name).toMatch(/USING (COVERING )?INDEX idx_products_store_name/);
      expect(after, name).not.toMatch(/TEMP B-TREE/);
    }
    close();
  });
});

describe('migration 029-shopify-inventory-item', () => {
  it('applies on a fresh database: the column on every product, empty until a sync writes it, and its index', async () => {
    const { env, close } = await fresh();
    await seed(env);
    expect(await ledger(env)).toContain('029-shopify-inventory-item');
    expect(await columns(env, 'products')).toContain('inventory_item_id');
    expect(await indexSql(env, 'idx_products_store_inventory_item')).toEqual([
      'CREATE INDEX idx_products_store_inventory_item ON products(store_id, inventory_item_id)',
    ]);
    // a product made after the migration carries the empty id
    expect(await env.DB.prepare('SELECT id, inventory_item_id FROM products ORDER BY id').all()).toMatchObject({
      results: [{ id: 'p1', inventory_item_id: '' }, { id: 'p2', inventory_item_id: '' }],
    });
    const steps = (await plan(env, BY_INVENTORY_ITEM, 's1', 'inv-1')).join('\n');
    expect(steps).toContain('USING INDEX idx_products_store_inventory_item');
    close();
  });

  it('is tolerated on a re-run', async () => {
    const { env, close } = await fresh();
    // the first ALTER was applied, and the run was never recorded
    await env.DB.prepare("DELETE FROM migrations WHERE name = '029-shopify-inventory-item'").run();
    await migrate(env); // "duplicate column name" — tolerated
    expect(await ledger(env)).toContain('029-shopify-inventory-item');
    expect((await columns(env, 'products')).filter((c) => c === 'inventory_item_id')).toEqual(['inventory_item_id']); // the column once
    expect(await indexSql(env, 'idx_products_store_inventory_item')).toHaveLength(1);
    close();
  });

  it('upgrades a database that is at 028: the items a store already has come out with the empty id', async () => {
    const { env, close } = await at028();
    expect(await columns(env, 'products')).not.toContain('inventory_item_id');

    await migrate(env);

    expect(await ledger(env)).toContain('029-shopify-inventory-item');
    expect(await columns(env, 'products')).toContain('inventory_item_id');
    // what was there before keeps its rows, each with the empty id
    expect(await env.DB.prepare('SELECT id, name, inventory_item_id FROM products ORDER BY id').all()).toMatchObject({
      results: [
        { id: 'p1', name: 'Milk', inventory_item_id: '' },
        { id: 'p2', name: 'Bread', inventory_item_id: '' },
      ],
    });
    expect(await indexSql(env, 'idx_products_store_inventory_item')).toEqual([
      'CREATE INDEX idx_products_store_inventory_item ON products(store_id, inventory_item_id)',
    ]);
    // and an id written from now on is found through the index
    await env.DB.prepare("UPDATE products SET inventory_item_id = 'inv-1' WHERE id = 'p2'").run();
    const found = await env.DB.prepare(BY_INVENTORY_ITEM).bind('s1', 'inv-1').all();
    expect(found.results).toEqual([{ id: 'p2' }]);
    expect((await plan(env, BY_INVENTORY_ITEM, 's1', 'inv-1')).join('\n')).toContain('USING INDEX idx_products_store_inventory_item');
    close();
  });
});
