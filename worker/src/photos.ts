/**
 * Photo storage metering. Every account has a free allowance; the Photo plan
 * raises it while the subscription is active. Only a product's ORIGINAL image
 * is metered — its crop is derived from it and free. Bytes are charged to the
 * account that uploaded the image and returned when that image is replaced or
 * removed, so deleting photos frees space.
 */
import type { Env } from './config';
import { all, first, run } from './db';

export const MB_BYTES = 1048576;
export const FREE_PHOTO_BYTES = 200 * MB_BYTES;
export const PLAN_PHOTO_BYTES = 10 * 1024 * MB_BYTES;

export interface PhotoMeter {
  used: number;
  quota: number;
  remaining: number;
  planActive: boolean;
}

export async function photoMeter(env: Env, userId: string): Promise<PhotoMeter> {
  const row = (await first(
    env,
    'SELECT photo_bytes_used, photo_bytes_quota, photo_plan_active FROM users WHERE id = ?',
    userId
  )) as { photo_bytes_used?: number; photo_bytes_quota?: number; photo_plan_active?: number } | null;
  const used = row?.photo_bytes_used ?? 0;
  const quota = row?.photo_bytes_quota ?? FREE_PHOTO_BYTES;
  return { used, quota, remaining: Math.max(0, quota - used), planActive: Boolean(row?.photo_plan_active) };
}

export async function chargePhoto(env: Env, userId: string, bytes: number): Promise<void> {
  if (!userId || bytes <= 0) return;
  await run(env, 'UPDATE users SET photo_bytes_used = photo_bytes_used + ? WHERE id = ?', bytes, userId);
}

/** Charge bytes, but only if they fit in the quota. False = over quota, and
 *  nothing was charged. One statement, so two uploads racing at the limit
 *  cannot both get past it. */
export async function chargePhotoIfWithinQuota(env: Env, userId: string, bytes: number): Promise<boolean> {
  const res = await env.DB.prepare(
    'UPDATE users SET photo_bytes_used = photo_bytes_used + ? WHERE id = ? AND photo_bytes_used + ? <= photo_bytes_quota'
  ).bind(bytes, userId, bytes).run();
  return ((res?.meta?.changes ?? 0) as number) > 0;
}

export async function refundPhoto(env: Env, userId: string, bytes: number): Promise<void> {
  if (!userId || bytes <= 0) return;
  await run(env, 'UPDATE users SET photo_bytes_used = MAX(0, photo_bytes_used - ?) WHERE id = ?', bytes, userId);
}

/**
 * Give back the storage a product's original photo uses, and forget the
 * ledger entry — so the photo can be released twice without giving its bytes
 * back twice. Callers then clear or delete the product row as they would.
 */
export async function releaseProductPhoto(env: Env, product: { id?: string; image_bytes?: number; image_paid_by?: string }): Promise<void> {
  if (!product.id) return;
  const cleared = await env.DB.prepare(
    "UPDATE products SET image_bytes = 0, image_paid_by = '' WHERE id = ? AND image_bytes > 0"
  ).bind(product.id).run();
  if (((cleared?.meta?.changes ?? 0) as number) === 0) return; // nothing on the ledger (already released)
  await refundPhoto(env, product.image_paid_by ?? '', Number(product.image_bytes ?? 0));
}

/** The same for every product of a store that is being deleted. */
export async function releaseStorePhotos(env: Env, storeId: string): Promise<void> {
  const rows = (await all(
    env,
    "SELECT image_paid_by, SUM(image_bytes) AS total FROM products WHERE store_id = ? AND image_bytes > 0 AND image_paid_by <> '' GROUP BY image_paid_by",
    storeId
  )) as { image_paid_by: string; total: number }[];
  for (const r of rows) await refundPhoto(env, r.image_paid_by, Number(r.total));
  await run(env, "UPDATE products SET image_bytes = 0, image_paid_by = '' WHERE store_id = ? AND image_bytes > 0", storeId);
}

/** The plan is active or it has ended: the quota follows it. Ending a plan
 *  never deletes anything — uploads just stop above the free allowance. */
export async function setPlanQuota(env: Env, userId: string, planActive: boolean): Promise<void> {
  if (planActive) {
    // never lower a quota: bytes bought before the plan existed stay usable
    await run(env, 'UPDATE users SET photo_bytes_quota = MAX(photo_bytes_quota, ?) WHERE id = ?', PLAN_PHOTO_BYTES, userId);
  } else {
    await run(env, 'UPDATE users SET photo_bytes_quota = ? WHERE id = ?', FREE_PHOTO_BYTES, userId);
  }
}
