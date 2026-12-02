/** Owner-facing store features on D1 (port of backend/src/routes/storeFeatures.js):
 *  search analytics, misplaced-item reports, directory verification, Shopify. */
import { Hono } from 'hono';
import type { AppEnv, Env } from '../config';
import { json, badRequest, notFound } from '../http';
import { ownedStore } from '../ownership';
import { searchAnalytics } from '../analytics';
import { first } from '../db';
import { fileReport, reportsForStore, setReportStatus } from '../reports';
import { verifyWebsite, verifyDns, newVerifyToken, normalizeWebsite } from '../verify';
import { run } from '../db';
import * as shopify from '../shopify';

export const features = new Hono<AppEnv>();

features.use('*', async (c, next) => {
  if (!c.get('user')) return json(c, 401, { error: 'Authentication required' });
  await next();
});

// ---- search analytics ----
features.get('/:storeId/analytics/search', async (c) => {
  const env = c.env as Env;
  const store = await ownedStore(c, env, c.req.param('storeId'), 'manager');
  if (store instanceof Response) return store;
  const days = Math.min(365, Math.max(1, Number(c.req.query('days')) || 30));
  return json(c, 200, await searchAnalytics(env, String(store.id), days));
});

// ---- Shopify: connect, sync, status, disconnect ----
features.get('/:storeId/integrations/shopify', async (c) => {
  const env = c.env as Env;
  const store = await ownedStore(c, env, c.req.param('storeId'), 'manager');
  if (store instanceof Response) return store;
  const row = await shopify.integrationFor(env, String(store.id));
  if (!row) return json(c, 200, { connected: false });
  const cfg = JSON.parse(row.config ?? '{}');
  return json(c, 200, { connected: true, shop: cfg.shop, last_sync_at: row.last_sync_at, last_error: row.last_error, last_summary: cfg.lastSummary ?? null });
});

features.post('/:storeId/integrations/shopify', async (c) => {
  const env = c.env as Env;
  const store = await ownedStore(c, env, c.req.param('storeId'), 'manager');
  if (store instanceof Response) return store;
  const body = await c.req.json().catch(() => ({}));
  const shop = shopify.normalizeShop(body?.shop);
  const token = String(body?.token || '').trim();
  const secret = String(body?.secret || '').trim();
  if (!shop) return badRequest(c, 'Enter the shop domain, e.g. acme.myshopify.com');
  if (!token) return badRequest(c, 'Enter the Admin API access token');
  // the credentials are tested before they are kept: a typo is caught now
  try {
    const probed = await shopify.probeShopify(shop, token);
    await shopify.saveIntegration(env, String(store.id), { shop, token, secret });
    return json(c, 200, { connected: true, shop, shopName: probed?.name ?? null });
  } catch (err) {
    return badRequest(c, `Shopify did not accept these credentials: ${(err as Error).message}`);
  }
});

features.post('/:storeId/integrations/shopify/sync', async (c) => {
  const env = c.env as Env;
  const store = await ownedStore(c, env, c.req.param('storeId'), 'manager');
  if (store instanceof Response) return store;
  const sid = String(store.id);
  if (!(await shopify.integrationFor(env, sid))) return badRequest(c, 'Shopify is not connected');
  try {
    const summary = await shopify.syncStore(env, sid);
    const cfg = JSON.parse((await shopify.integrationFor(env, sid))?.config ?? '{}');
    await run(env, "UPDATE integrations SET config = ? WHERE store_id = ? AND provider = 'shopify'", JSON.stringify({ ...cfg, lastSummary: { ...summary, at: new Date().toISOString() } }), sid);
    return json(c, 200, summary);
  } catch (err) {
    await run(env, "UPDATE integrations SET last_error = ? WHERE store_id = ? AND provider = 'shopify'", String((err as Error).message).slice(0, 500), sid);
    return badRequest(c, `The sync failed: ${(err as Error).message}`);
  }
});

features.delete('/:storeId/integrations/shopify', async (c) => {
  const env = c.env as Env;
  const store = await ownedStore(c, env, c.req.param('storeId'), 'manager');
  if (store instanceof Response) return store;
  await shopify.removeIntegration(env, String(store.id));
  return json(c, 200, { ok: true });
});

// ---- the public directory: prove the website is yours, then be listed ----
features.post('/:storeId/verify/token', async (c) => {
  const env = c.env as Env;
  const store = await ownedStore(c, env, c.req.param('storeId'), 'manager');
  if (store instanceof Response) return store;
  const site = normalizeWebsite(store.website);
  if (!site) return badRequest(c, 'Add your website to the store details first');
  const token = newVerifyToken();
  await run(env, 'UPDATE stores SET verify_token = ? WHERE id = ?', token, store.id);
  return json(c, 200, { token, website: site.origin });
});

features.post('/:storeId/verify', async (c) => {
  const env = c.env as Env;
  const store = await ownedStore(c, env, c.req.param('storeId'), 'manager');
  if (store instanceof Response) return store;
  if (!store.verify_token) return badRequest(c, 'Get a verification token first');
  const body = await c.req.json().catch(() => ({}));
  const r = body?.method === 'dns' ? await verifyDns(store.website, String(store.verify_token)) : await verifyWebsite(store.website, String(store.verify_token));
  if (r.verified) {
    // the token did its job — it is not reused
    await run(env, "UPDATE stores SET directory = 1, verified_at = datetime('now'), verify_token = '' WHERE id = ?", store.id);
  }
  return json(c, r.verified ? 200 : 202, r);
});

features.delete('/:storeId/directory', async (c) => {
  const env = c.env as Env;
  const store = await ownedStore(c, env, c.req.param('storeId'), 'manager');
  if (store instanceof Response) return store;
  await run(env, 'UPDATE stores SET directory = 0 WHERE id = ?', store.id);
  return json(c, 200, { ok: true });
});

// ---- misplaced-item reports (owner side) ----
features.get('/:storeId/reports', async (c) => {
  const env = c.env as Env;
  const store = await ownedStore(c, env, c.req.param('storeId'), 'manager');
  if (store instanceof Response) return store;
  return json(c, 200, { reports: await reportsForStore(env, String(store.id)) });
});

/** App-level (mounted at /api): PATCH /api/reports/:id — the row says which
 *  store, and the gate is on that store. The auth check is on the route, not
 *  router-wide: at /api that would wall off the public routes. */
export const reportStatus = new Hono<AppEnv>();
reportStatus.patch('/reports/:reportId', async (c) => {
  if (!c.get('user')) return json(c, 401, { error: 'Authentication required' });
  const env = c.env as Env;
  // the report's store is not in the path — gate on the row's own store
  const row = await first(env, 'SELECT store_id FROM item_reports WHERE id = ?', String(c.req.param('reportId')));
  if (!row) return notFound(c, 'Report not found');
  const store = await ownedStore(c, env, String(row.store_id), 'manager');
  if (store instanceof Response) return store;
  const body = await c.req.json().catch(() => ({}));
  const updated = await setReportStatus(env, String(store.id), c.req.param('reportId'), String(body?.status || ''));
  if (!updated) return badRequest(c, 'status must be resolved or dismissed');
  return json(c, 200, { report: updated });
});
