/** Owner-facing store features on D1:
 *  search analytics, misplaced-item reports, directory verification, Shopify. */
import { Hono, type Context, type Next } from 'hono';
import type { AuthedEnv, StoreEnv } from '../config';
import { json, badRequest, notFound } from '../http';
import { ownedStore } from '../ownership';
import { searchAnalytics } from '../analytics';
import { first } from '../db';
import { reportsForStore, setReportStatus } from '../reports';
import { verifyWebsite, verifyDns, newVerifyToken, normalizeWebsite } from '../verify';
import { run } from '../db';
import * as shopify from '../shopify';
import { requireAuth } from '../session';
import { recordAudit } from '../audit';

/** Every feature route is about one store — `/api/stores/:storeId/…` — that
 *  the caller manages. `featureStore` loads it (access-checked) onto the
 *  context, so each handler starts from `c.get('store')`. */
export const features = new Hono<StoreEnv>();
features.use('*', requireAuth);

/**
 * The store of a `/:storeId/…` feature route, for a caller who manages it:
 * anyone else gets the 404 ownedStore gives. Registered on each ROUTE rather
 * than for the whole router on purpose — a router-wide `use('*')` would also
 * gate the member and catalogue routes mounted under the same `/api/stores`
 * prefix (Hono applies a middleware to every later-registered handler whose
 * path matches), and those admit other roles.
 */
async function featureStore<E extends StoreEnv>(c: Context<E>, next: Next): Promise<void> {
  c.set('store', await ownedStore(c, c.env, c.req.param('storeId'), 'manager'));
  await next();
}

// ---- search analytics ----
features.get('/:storeId/analytics/search', featureStore, async (c) => {
  const days = Math.min(365, Math.max(1, Number(c.req.query('days')) || 30));
  return json(c, 200, await searchAnalytics(c.env, String(c.get('store').id), days));
});

// ---- Shopify: connect, sync, status, disconnect ----
features.get('/:storeId/integrations/shopify', featureStore, async (c) => {
  const row = await shopify.integrationFor(c.env, String(c.get('store').id));
  if (!row) return json(c, 200, { connected: false });
  const cfg = JSON.parse(row.config ?? '{}');
  return json(c, 200, { connected: true, shop: cfg.shop, last_sync_at: row.last_sync_at, last_error: row.last_error, last_summary: cfg.lastSummary ?? null });
});

features.post('/:storeId/integrations/shopify', featureStore, async (c) => {
  const store = c.get('store');
  const body = await c.req.json().catch(() => ({}));
  const shop = shopify.normalizeShop(body?.shop);
  const token = String(body?.token || '').trim();
  const secret = String(body?.secret || '').trim();
  if (!shop) return badRequest(c, 'Enter the shop domain, e.g. acme.myshopify.com');
  if (!token) return badRequest(c, 'Enter the Admin API access token');
  // the credentials are tested before they are kept: a typo is caught now
  try {
    const probed = await shopify.probeShopify(shop, token);
    await shopify.saveIntegration(c.env, String(store.id), { shop, token, secret });
    // the domain only: the token itself never reaches the log
    await recordAudit(c.env, { storeId: String(store.id), actorId: c.get('user').id, action: 'shopify.connect', detail: shop });
    return json(c, 200, { connected: true, shop, shopName: probed?.name ?? null });
  } catch (err) {
    return badRequest(c, `Shopify did not accept these credentials: ${(err as Error).message}`);
  }
});

features.post('/:storeId/integrations/shopify/sync', featureStore, async (c) => {
  const env = c.env;
  const sid = String(c.get('store').id);
  if (!(await shopify.integrationFor(env, sid))) return badRequest(c, 'Shopify is not connected');
  try {
    const summary = await shopify.syncStore(env, sid);
    const cfg = JSON.parse((await shopify.integrationFor(env, sid))?.config ?? '{}');
    await run(env, "UPDATE integrations SET config = ? WHERE store_id = ? AND provider = 'shopify'", JSON.stringify({ ...cfg, lastSummary: { ...summary, at: new Date().toISOString() } }), sid);
    // A sync by hand is somebody's act; the hourly job's is not, and it never comes through here.
    await recordAudit(env, { storeId: sid, actorId: c.get('user').id, action: 'shopify.sync', detail: `${summary.created} created, ${summary.updated} updated` });
    return json(c, 200, summary);
  } catch (err) {
    await run(env, "UPDATE integrations SET last_error = ? WHERE store_id = ? AND provider = 'shopify'", String((err as Error).message).slice(0, 500), sid);
    return badRequest(c, `The sync failed: ${(err as Error).message}`);
  }
});

/** The shop domain an integration row was connected to — '' for a config that no longer parses. */
function shopDomainOf(row: { config?: unknown }): string {
  try {
    return String((JSON.parse(String(row.config ?? '{}')) as { shop?: unknown }).shop ?? '');
  } catch {
    return '';
  }
}

features.delete('/:storeId/integrations/shopify', featureStore, async (c) => {
  const env = c.env;
  const sid = String(c.get('store').id);
  // which shop it was has to be read before the row goes
  const connected = await shopify.integrationFor(env, sid);
  await shopify.removeIntegration(env, sid);
  // nothing was connected: nothing was disconnected, and there is nothing to record
  if (connected) await recordAudit(env, { storeId: sid, actorId: c.get('user').id, action: 'shopify.disconnect', detail: shopDomainOf(connected) });
  return json(c, 200, { ok: true });
});

// ---- the public directory: prove the website is yours, then be listed ----
features.post('/:storeId/verify/token', featureStore, async (c) => {
  const store = c.get('store');
  const site = normalizeWebsite(store.website);
  if (!site) return badRequest(c, 'Add your website to the store details first');
  const token = newVerifyToken();
  await run(c.env, 'UPDATE stores SET verify_token = ? WHERE id = ?', token, store.id);
  return json(c, 200, { token, website: site.origin });
});

features.post('/:storeId/verify', featureStore, async (c) => {
  const store = c.get('store');
  if (!store.verify_token) return badRequest(c, 'Get a verification token first');
  const body = await c.req.json().catch(() => ({}));
  const r = body?.method === 'dns' ? await verifyDns(store.website, String(store.verify_token)) : await verifyWebsite(store.website, String(store.verify_token));
  if (r.verified) {
    // the token did its job — it is not reused
    await run(c.env, "UPDATE stores SET directory = 1, verified_at = datetime('now'), verify_token = '' WHERE id = ?", store.id);
  }
  return json(c, r.verified ? 200 : 202, r);
});

features.delete('/:storeId/directory', featureStore, async (c) => {
  await run(c.env, 'UPDATE stores SET directory = 0 WHERE id = ?', c.get('store').id);
  return json(c, 200, { ok: true });
});

// ---- misplaced-item reports (owner side) ----
features.get('/:storeId/reports', featureStore, async (c) => {
  return json(c, 200, { reports: await reportsForStore(c.env, String(c.get('store').id)) });
});

/** App-level (mounted at /api): PATCH /api/reports/:id — the row says which
 *  store, and the gate is on that store. The auth check is on the route, not
 *  router-wide: at /api that would wall off the public routes. */
export const reportStatus = new Hono<AuthedEnv>();
reportStatus.patch('/reports/:reportId', requireAuth, async (c) => {
  const env = c.env;
  // the report's store is not in the path — gate on the row's own store
  const row = await first(env, 'SELECT store_id FROM item_reports WHERE id = ?', String(c.req.param('reportId')));
  if (!row) return notFound(c, 'Report not found');
  const store = await ownedStore(c, env, String(row.store_id), 'manager');
  const body = await c.req.json().catch(() => ({}));
  const updated = await setReportStatus(env, String(store.id), String(c.req.param('reportId')), String(body?.status || ''));
  if (!updated) return badRequest(c, 'status must be resolved or dismissed');
  return json(c, 200, { report: updated });
});
