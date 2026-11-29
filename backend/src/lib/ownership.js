import { db } from '../db.js';
import { purgeStoreCache } from './cdn.js';
import { roleForStore, roleAtLeast, canEditCatalog } from './members.js';
import { sendJson, notFound } from './http.js';

/**
 * Membership-aware ownership (Step 1): the caller needs `minRole` on the
 * store (owner via stores.owner_id, or a store_members row). Sends the error
 * response and returns null when they lack it. Defaults to 'stock' — the
 * catalog/stock/uploads baseline.
 */
export function ownedStore(req, res, storeId, min = 'stock') {
  const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(String(storeId));
  const role = store ? roleForStore(req.user.id, store.id) : null;
  // min is a rank ('manager') or a capability (canEditCatalog): the Layout role
  // outranks Stock yet must not touch the catalogue, so the catalogue's gates
  // check the power by name, not the ladder position
  const allowed = typeof min === 'function' ? min(role) : roleAtLeast(role, min);
  if (!store || !role || !allowed) {
    notFound(res, 'Store not found');
    return null;
  }
  return store;
}

/** Loads a floor and verifies the caller's role on its store. */
export function ownedFloor(req, res, floorId, min = 'stock') {
  const floor = db
    .prepare(`SELECT f.*, s.owner_id FROM floors f JOIN stores s ON s.id = f.store_id WHERE f.id = ?`)
    .get(String(floorId));
  const role = floor ? roleForStore(req.user.id, floor.store_id) : null;
  const allowed = typeof min === 'function' ? min(role) : roleAtLeast(role, min);
  if (!floor || !role || !allowed) {
    notFound(res, 'Floor not found');
    return null;
  }
  return floor;
}

/** Catalogue-capable: everyone but Layout (owner, manager/"Editor", stock). */
export const catalogCap = canEditCatalog;

export function touchStore(storeId) {
  db.prepare(`UPDATE stores SET updated_at = datetime('now') WHERE id = ?`).run(storeId);

  purgeStoreCache(storeId); // data changed → drop this store's edge cache
}

export { sendJson };
