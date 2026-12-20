/**
 * Membership-aware ownership (Step 1 — mirror of the Node ownership.js).
 *
 * A guard loads the row a request is about and throws the 404 when the caller
 * may not have it, so a handler starts with the row itself — no Response to
 * hand back. (The 401 for a request that is not signed in is requireAuth's.)
 */
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { AuthedEnv, Env } from './config';
import { first, run, type D1Row } from './db';
import { purgeStoreCache } from './cache';
import { callerHolds, canEditCatalog, type Access } from './members';

/**
 * The store row, when the caller holds `min` on it (owner via stores.owner_id,
 * or a store_members row).
 */
export async function ownedStore<E extends AuthedEnv>(c: Context<E>, env: Env, storeId: unknown, min: Access = 'stock'): Promise<D1Row> {
  const store = await first(env, 'SELECT * FROM stores WHERE id = ?', String(storeId));
  if (!store || !(await callerHolds(c, env, store.id, min))) throw new HTTPException(404, { message: 'Store not found' });
  return store;
}

/** The same for a floor: the caller's role on ITS store decides. */
export async function ownedFloor<E extends AuthedEnv>(c: Context<E>, env: Env, floorId: unknown, min: Access = 'stock'): Promise<D1Row> {
  const floor = await first(
    env,
    'SELECT f.*, s.owner_id FROM floors f JOIN stores s ON s.id = f.store_id WHERE f.id = ?',
    String(floorId)
  );
  if (!floor || !(await callerHolds(c, env, floor.store_id, min))) throw new HTTPException(404, { message: 'Floor not found' });
  return floor;
}

/**
 * A row that belongs to a store — a category, a product, a pin — for a caller
 * with the catalogue power (catalogCap) on that store. `sql` takes the row's
 * id and selects its `store_id`; `what` names the row in the 404.
 *
 * The power, not the rank: this used to ask for `stock`, which Layout
 * outranks, so a Layout member — whose catalogue is read-only — could change
 * or delete a category, a product or a pin by asking the API directly.
 */
export async function ownedRow<E extends AuthedEnv>(c: Context<E>, env: Env, sql: string, id: unknown, what: string): Promise<D1Row> {
  const row = await first(env, sql, String(id));
  if (!row || !(await callerHolds(c, env, row.store_id, catalogCap))) throw new HTTPException(404, { message: `${what} not found` });
  return row;
}

/** Catalogue-capable: everyone but Layout (owner, manager/"Editor", stock). */
export const catalogCap = canEditCatalog;

export async function touchStore<E extends AuthedEnv>(c: Context<E>, env: Env, storeId: unknown): Promise<void> {
  await run(env, `UPDATE stores SET updated_at = datetime('now') WHERE id = ?`, String(storeId));
  // data changed → drop this store's edge-cached public payload
  await purgeStoreCache(c, env, storeId);
}
