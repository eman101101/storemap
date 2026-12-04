import { describe, it, expect } from 'vitest';
import type { Env } from '../src/config';
import { migrate } from '../src/migrate';
import {
  photoMeter, chargePhoto, chargePhotoIfWithinQuota, refundPhoto, releaseProductPhoto, releaseStorePhotos, setPlanQuota,
  FREE_PHOTO_BYTES, PLAN_PHOTO_BYTES, MB_BYTES,
} from '../src/photos';
import { sqliteEnv, insertUser } from './helpers/d1';

const MB = (n: number) => n * MB_BYTES;

async function fresh() {
  const { env, close } = sqliteEnv();
  await migrate(env);
  await insertUser(env, 'alice');
  await insertUser(env, 'bob');
  const used = async (id: string) => (await photoMeter(env, id)).used;
  const product = async (id: string) =>
    (await env.DB.prepare('SELECT id, image_bytes, image_paid_by FROM products WHERE id = ?').bind(id).first()) as { id: string; image_bytes: number; image_paid_by: string };
  return { env: env as Env, close, used, product };
}

async function store(env: Env, id: string) {
  await env.DB.prepare("INSERT INTO stores (id, owner_id, name, slug) VALUES (?, 'alice', 'Test Mart', ?)").bind(id, id).run();
  await env.DB.prepare('INSERT INTO categories (id, store_id, name, color) VALUES (?, ?, ?, ?)').bind(`c-${id}`, id, 'Snacks', '#112233').run();
}
async function item(env: Env, id: string, storeId: string, bytes: number, payer: string) {
  await env.DB.prepare('INSERT INTO products (id, store_id, category_id, name, image_url, image_bytes, image_paid_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, storeId, `c-${storeId}`, `Item ${id}`, '/uploads/x.jpg', bytes, payer).run();
}

describe('photo metering', () => {
  it('charges, refunds, and never goes below zero', async () => {
    const { env, close, used } = await fresh();
    expect(await photoMeter(env, 'alice')).toEqual({ used: 0, quota: FREE_PHOTO_BYTES, remaining: FREE_PHOTO_BYTES, planActive: false });
    await chargePhoto(env, 'alice', MB(30));
    await chargePhoto(env, 'alice', MB(5));
    expect(await used('alice')).toBe(MB(35));
    await refundPhoto(env, 'alice', MB(5));
    expect(await used('alice')).toBe(MB(30));
    await refundPhoto(env, 'alice', MB(100)); // more than was ever charged
    expect(await used('alice')).toBe(0);
    await refundPhoto(env, 'nobody', MB(10)); // an unknown account is harmless
    expect(await used('alice')).toBe(0);
    close();
  });

  it('lets a photo in only if the whole of it fits, and charges nothing otherwise', async () => {
    const { env, close, used } = await fresh();
    expect(await chargePhotoIfWithinQuota(env, 'alice', MB(150))).toBe(true);
    expect(await chargePhotoIfWithinQuota(env, 'alice', MB(51))).toBe(false); // 201 MB would not fit
    expect(await used('alice')).toBe(MB(150));
    expect(await chargePhotoIfWithinQuota(env, 'alice', MB(50))).toBe(true); // exactly full
    expect(await chargePhotoIfWithinQuota(env, 'alice', 1)).toBe(false);
    expect(await used('alice')).toBe(FREE_PHOTO_BYTES);
    close();
  });

  it('the plan raises the allowance and never lowers a bigger one; ending it returns to the free allowance', async () => {
    const { env, close } = await fresh();
    await setPlanQuota(env, 'alice', true);
    expect(await chargePhotoIfWithinQuota(env, 'alice', PLAN_PHOTO_BYTES)).toBe(true);
    await setPlanQuota(env, 'alice', false);
    const meter = await photoMeter(env, 'alice');
    expect(meter).toMatchObject({ used: PLAN_PHOTO_BYTES, quota: FREE_PHOTO_BYTES, remaining: 0, planActive: false });
    expect(await chargePhotoIfWithinQuota(env, 'alice', 1)).toBe(false); // full: nothing is deleted, uploads just stop
    await refundPhoto(env, 'alice', PLAN_PHOTO_BYTES - MB(10));
    expect(await chargePhotoIfWithinQuota(env, 'alice', MB(10))).toBe(true);
    close();
  });

  it('gives a product photo its space back when the product goes, and a whole store the same', async () => {
    const { env, close, used, product } = await fresh();
    await store(env, 's1');
    await store(env, 's2');
    await item(env, 'p1', 's1', MB(10), 'alice');
    await item(env, 'p2', 's1', MB(20), 'bob');
    await item(env, 'p3', 's1', 0, ''); // a photo set by URL is not on the ledger
    await item(env, 'p4', 's2', MB(5), 'alice');
    await chargePhoto(env, 'alice', MB(15));
    await chargePhoto(env, 'bob', MB(20));

    await releaseProductPhoto(env, await product('p1'));
    expect(await used('alice')).toBe(MB(5));
    // releasing it again gives nothing back twice
    await releaseProductPhoto(env, await product('p1'));
    expect(await used('alice')).toBe(MB(5));

    await releaseStorePhotos(env, 's1');
    expect(await used('bob')).toBe(0);
    expect(await used('alice')).toBe(MB(5)); // p4 belongs to another store
    close();
  });
});
