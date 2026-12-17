/**
 * What an account may do (src/membership.ts). The free plan is nearly
 * everything; the analytics insights are the membership's, and the one gate
 * is on them alone. And a product made in bulk keeps to a cap that is no
 * plan's (src/stock.ts): a stock source never makes an item.
 */
import { describe, it, expect } from 'vitest';
import { makeConfig } from '../src/config';
import { migrate } from '../src/migrate';
import { sqliteEnv, insertUser } from './helpers/d1';
import { isMember } from '../src/membership';
import { upsertProduct, importCsvRows } from '../src/stock';
import { rowsFromCsv, csvRowProblem } from '../src/csv';
import { rows } from './helpers/api';

/** A migrated database whose user (`u1`) owns one store (`s1`). `forSale` turns the membership on — and its gate with it. */
async function fresh(forSale = false) {
  const { env, close } = sqliteEnv(forSale ? { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_YEAR_PRICE_ID: 'price_year' } : {});
  await migrate(env);
  await insertUser(env, 'u1');
  await insertUser(env, 'u2');
  await env.DB.prepare("INSERT INTO stores (id, owner_id, name, slug) VALUES ('s1', 'u1', 'Test Mart', 'test-mart')").run();
  const cfg = makeConfig(env, 'https://item.place');
  return { env, close, cfg };
}

describe('what an account may do', () => {
  it('where no membership is for sale, every account is a member — the insights are everyone’s', async () => {
    const { env, close, cfg } = await fresh();
    expect(cfg.stripe.enabled).toBe(false);
    expect(await isMember(env, cfg, 'u1')).toBe(true);
    close();
  });

  it('where one is, an account is a member by its subscription or by a membership given by hand — and by nothing else', async () => {
    const { env, close, cfg } = await fresh(true);
    expect(await isMember(env, cfg, 'u1')).toBe(false);
    // a membership given by hand runs through its date
    await env.DB.prepare("UPDATE users SET member_until = '2999-01-01' WHERE id = 'u1'").run();
    expect(await isMember(env, cfg, 'u1')).toBe(true);
    await env.DB.prepare("UPDATE users SET member_until = '2000-01-01' WHERE id = 'u1'").run();
    expect(await isMember(env, cfg, 'u1')).toBe(false);
    await env.DB.prepare('UPDATE users SET photo_plan_active = 1 WHERE id = \'u1\'').run();
    expect(await isMember(env, cfg, 'u1')).toBe(true);
    close();
  });
});

describe('making products in bulk keeps to the cap it is given', () => {
  it('an import makes new products only up to its cap; updates always go in, and a row held back is reported as not saved', async () => {
    const { env, close } = await fresh();
    await upsertProduct(env, 's1', { name: 'Beans', sku: 'BEANS', price: 1 });
    const file = rowsFromCsv('name,sku,price\r\nBeans,BEANS,2\r\nNew one,N1,3\r\nNew two,N2,3\r\nNew three,N3,4\r\n');
    const written = await importCsvRows(env, 's1', file, { createCap: 2 });
    // the update, and the two new products the cap allows; the third is held back
    expect(written).toEqual([true, true, true, false]);
    expect((await rows(env, 'SELECT name, price FROM products ORDER BY name')).map((p) => [p.name, p.price])).toEqual([['Beans', 2], ['New one', 3], ['New two', 3]]);
    expect(csvRowProblem(file[3], written[3])).toBe('The row was not imported.');
    // without a cap there is none
    expect(await importCsvRows(env, 's1', rowsFromCsv('name,sku\nNew three,N3\n'))).toEqual([true]);
    close();
  });
});
