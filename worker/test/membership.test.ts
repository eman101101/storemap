/**
 * What an account may do (src/membership.ts), and the two places a product is
 * made in bulk that keep to it (src/stock.ts): a capped import leaves out the
 * rows that would make a new product and says which; an upsert told not to
 * create updates what is there and makes nothing.
 */
import { describe, it, expect } from 'vitest';
import { makeConfig, type Env } from '../src/config';
import { migrate } from '../src/migrate';
import { sqliteEnv, insertUser } from './helpers/d1';
import { isMember, roomFor, standingFor } from '../src/membership';
import { upsertProduct, importCsvRows } from '../src/stock';
import { rowsFromCsv, csvRowProblem } from '../src/csv';
import { rows } from './helpers/api';

/** A migrated database whose user (`u1`) owns one store (`s1`). `forSale` turns the membership on — and the limits with it. */
async function fresh(forSale = false) {
  const { env, close } = sqliteEnv(forSale ? { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_YEAR_PRICE_ID: 'price_year' } : {});
  await migrate(env);
  await insertUser(env, 'u1');
  await insertUser(env, 'u2');
  await env.DB.prepare("INSERT INTO stores (id, owner_id, name, slug) VALUES ('s1', 'u1', 'Test Mart', 'test-mart')").run();
  const cfg = makeConfig(env, 'https://item.place');
  return { env, close, cfg };
}

/** `n` products straight into the store, numbered from `from`. */
const seed = async (env: Env, n: number, from = 0) => {
  for (let i = 0; i < n; i += 10) {
    await env.DB.batch(Array.from({ length: Math.min(10, n - i) }, (_, k) => env.DB.prepare('INSERT INTO products (id, store_id, name) VALUES (?, ?, ?)').bind(`p${from + i + k}`, 's1', `Product ${from + i + k}`)));
  }
};

describe('what an account may do', () => {
  it('where no membership is for sale, nothing is limited — every account is a member', async () => {
    const { env, close, cfg } = await fresh();
    expect(cfg.stripe.enabled).toBe(false);
    expect(await isMember(env, cfg, 'u1')).toBe(true);
    expect(await roomFor(env, cfg, 'u1', 'stores')).toBeNull();
    expect(await roomFor(env, cfg, 'u1', 'products')).toBeNull();
    expect(await standingFor(env, cfg, 'u1')).toEqual({ member: true, limited: false, stores: { used: 1, max: null }, products: { used: 0, max: null } });
    close();
  });

  it('where it is, the free plan has room for one store and 500 products — counted across everything the account owns', async () => {
    const { env, close, cfg } = await fresh(true);
    await seed(env, 498);
    expect(await standingFor(env, cfg, 'u1')).toEqual({ member: false, limited: true, stores: { used: 1, max: 1 }, products: { used: 498, max: 500 } });
    expect(await roomFor(env, cfg, 'u1', 'stores')).toBe(0);
    expect(await roomFor(env, cfg, 'u1', 'products')).toBe(2);
    // an account with nothing yet has all of it
    expect(await roomFor(env, cfg, 'u2', 'stores')).toBe(1);
    expect(await roomFor(env, cfg, 'u2', 'products')).toBe(500);
    // past the limit there is no room, never a negative one
    await seed(env, 10, 1000);
    expect(await roomFor(env, cfg, 'u1', 'products')).toBe(0);
    // a member — here by a membership given by hand — has none to count
    await env.DB.prepare("UPDATE users SET member_until = '2999-01-01' WHERE id = 'u1'").run();
    expect(await roomFor(env, cfg, 'u1', 'products')).toBeNull();
    expect(await roomFor(env, cfg, 'u1', 'stores')).toBeNull();
    expect(await standingFor(env, cfg, 'u1')).toMatchObject({ member: true, products: { max: null } });
    close();
  });
});

describe('making products in bulk keeps to the room there is', () => {
  it('an import makes new products only up to its cap, and says which rows it held back; updates always go in', async () => {
    const { env, close } = await fresh();
    await upsertProduct(env, 's1', { name: 'Beans', sku: 'BEANS', price: 1 });
    const file = rowsFromCsv('name,sku,price\r\nBeans,BEANS,2\r\nNew one,N1,3\r\nNew two,N2,3\r\nNew three,N3,4\r\n');
    const capped: number[] = [];
    const written = await importCsvRows(env, 's1', file, { createCap: 2, capped });
    // the update, and the two new products the cap allows; the third is held back
    expect(written).toEqual([true, true, true, false]);
    expect(capped).toEqual([3]);
    expect((await rows(env, 'SELECT name, price FROM products ORDER BY name')).map((p) => [p.name, p.price])).toEqual([['Beans', 2], ['New one', 3], ['New two', 3]]);
    // the row it held back is reported with the import's own reason — a row with nothing to save keeps its own
    const reason = 'Not added: the free plan holds 500 products. Join to add the rest.';
    expect(csvRowProblem(file[3], written[3], reason)).toBe(reason);
    expect(csvRowProblem({ name: '', sku: '', barcode: '' }, false, reason)).toMatch(/^No name, SKU or barcode/);
    // without a cap there is none
    expect(await importCsvRows(env, 's1', rowsFromCsv('name,sku\nNew three,N3\n'), { createCap: null })).toEqual([true]);
    close();
  });

  it('an upsert told not to create updates a product the store has, and makes nothing new', async () => {
    const { env, close } = await fresh();
    const beans = await upsertProduct(env, 's1', { name: 'Beans', sku: 'BEANS' });
    // by SKU, by barcode, and by name among the products without a SKU
    const loose = await upsertProduct(env, 's1', { name: 'Rice', barcode: '0123456789012' });
    expect(await upsertProduct(env, 's1', { name: 'Beans', sku: 'BEANS', price: 2 }, { canCreate: false })).toMatchObject({ created: false, product: { id: beans!.product.id, price: 2 } });
    expect(await upsertProduct(env, 's1', { barcode: '0123456789012', price: 3 }, { canCreate: false })).toMatchObject({ created: false, product: { id: loose!.product.id, price: 3 } });
    expect(await upsertProduct(env, 's1', { name: 'Rice', brand: 'Own' }, { canCreate: false })).toMatchObject({ created: false, product: { brand: 'Own' } });
    // …and a row that would be a new product is not written, whichever way it is keyed
    expect(await upsertProduct(env, 's1', { name: 'Peas', sku: 'PEAS' }, { canCreate: false })).toBeNull();
    expect(await upsertProduct(env, 's1', { name: 'Corn', barcode: '0987654321098' }, { canCreate: false })).toBeNull();
    expect(await upsertProduct(env, 's1', { name: 'Salt' }, { canCreate: false })).toBeNull();
    expect((await rows(env, 'SELECT name FROM products ORDER BY name')).map((p) => p.name)).toEqual(['Beans', 'Rice']);
    close();
  });
});
