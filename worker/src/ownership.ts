/** Membership-aware ownership (Step 1) — mirror of the Node ownership.js. */
import type { Context } from 'hono';
import type { Env } from './config';
import { first, run } from './db';
import { notFound } from './http';
import { roleForStore, roleAtLeast, canEditCatalog } from './members';

/**
 * Returns the store row when the caller holds `minRole` (owner via
 * stores.owner_id, or a store_members row); otherwise the error Response —
 * handlers do `if (store instanceof Response) return store;`.
 */
export async function ownedStore(
  c: Context,
  env: Env,
  storeId: unknown,
  min: string | ((role: string) => boolean) = 'stock'
): Promise<Record<string, unknown> | Response> {
  const store = await first(env, 'SELECT * FROM stores WHERE id = ?', String(storeId));
  const role = store ? await roleForStore(env, c.get('user').id, String(store.id)) : null;
  // min is a rank ('manager') or a capability (canEditCatalog): the Layout role
  // outranks Stock yet must not touch the catalogue, so the catalogue's gates
  // check the power by name, not the ladder position
  const allowed = typeof min === 'function' ? !!role && min(role) : !!role && roleAtLeast(role, min);
  if (!store || !role || !allowed) return notFound(c, 'Store not found');
  return store;
}

/** Loads a floor and verifies the caller's role on its store. */
export async function ownedFloor(
  c: Context,
  env: Env,
  floorId: unknown,
  min: string | ((role: string) => boolean) = 'stock'
): Promise<Record<string, unknown> | Response> {
  const floor = await first(
    env,
    'SELECT f.*, s.owner_id FROM floors f JOIN stores s ON s.id = f.store_id WHERE f.id = ?',
    String(floorId)
  );
  const role = floor ? await roleForStore(env, c.get('user').id, String(floor.store_id)) : null;
  const allowed = typeof min === 'function' ? !!role && min(role) : !!role && roleAtLeast(role, min);
  if (!floor || !role || !allowed) return notFound(c, 'Floor not found');
  return floor;
}

/** Catalogue-capable: everyone but Layout (owner, manager/"Editor", stock). */
export const catalogCap = canEditCatalog;

export async function touchStore(c: Context, env: Env, storeId: unknown): Promise<void> {
  await run(env, `UPDATE stores SET updated_at = datetime('now') WHERE id = ?`, String(storeId));
  // data changed → drop this store's edge-cached public payload
  const { purgeStoreCache } = await import('./cache');
  await purgeStoreCache(c, env, storeId);
}
