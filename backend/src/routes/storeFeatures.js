/**
 * Owner-facing features that live under a store: search analytics, misplaced
 * item reports, directory verification and the Shopify connection. Every
 * route is ownership-checked; the role gate is per feature — seeing what
 * shoppers searched is a manager's view, resolving reports is too.
 */
import { Router } from 'express';
import { db, newId } from '../db.js';
import { requireAuth } from '../auth/session.js';
import { handler, sendJson, badRequest, notFound } from '../lib/http.js';
import { ownedStore } from '../lib/ownership.js';
import { searchAnalytics } from '../lib/analytics.js';
import { fileReport, reportsForStore, setReportStatus } from '../lib/reports.js';
import { verifyWebsite, verifyDns, newVerifyToken, normalizeWebsite } from '../lib/verify.js';
import * as shopify from '../lib/shopify.js';

const router = Router();
router.use(requireAuth);

// ---- search analytics ----
router.get('/:storeId/analytics/search', handler(async (req, res) => {
  const store = ownedStore(req, res, req.params.storeId, 'manager');
  if (!store) return;
  const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
  sendJson(res, 200, searchAnalytics(store.id, days));
}));


// ---- Shopify: connect, sync, status, disconnect ----
// Owner or manager: a connection hands Shopify the keys to the catalogue.
router.get('/:storeId/integrations/shopify', handler(async (req, res) => {
  const store = ownedStore(req, res, req.params.storeId, 'manager');
  if (!store) return;
  const row = shopify.integrationFor(store.id);
  if (!row) return sendJson(res, 200, { connected: false });
  const cfg = JSON.parse(row.config ?? '{}');
  sendJson(res, 200, {
    connected: true,
    shop: cfg.shop,
    last_sync_at: row.last_sync_at,
    last_error: row.last_error,
    last_summary: cfg.lastSummary ?? null,
  });
}));

router.post('/:storeId/integrations/shopify', handler(async (req, res) => {
  const store = ownedStore(req, res, req.params.storeId, 'manager');
  if (!store) return;
  const shop = shopify.normalizeShop(req.body?.shop);
  const token = String(req.body?.token || '').trim();
  const secret = String(req.body?.secret || '').trim();
  if (!shop) return badRequest(res, 'Enter the shop domain, e.g. acme.myshopify.com');
  if (!token) return badRequest(res, 'Enter the Admin API access token');
  // the credentials are tested before they are kept: a typo is caught now
  try {
    const probed = await shopify.probeShopify(shop, token);
    await shopify.saveIntegration(store.id, { shop, token, secret });
    sendJson(res, 200, { connected: true, shop, shopName: probed?.name ?? null });
  } catch (err) {
    badRequest(res, `Shopify did not accept these credentials: ${err.message}`);
  }
}));

router.post('/:storeId/integrations/shopify/sync', handler(async (req, res) => {
  const store = ownedStore(req, res, req.params.storeId, 'manager');
  if (!store) return;
  if (!shopify.integrationFor(store.id)) return badRequest(res, 'Shopify is not connected');
  try {
    const summary = await shopify.syncStore(store.id);
    // remember the last run for the status view
    const cfg = JSON.parse(shopify.integrationFor(store.id)?.config ?? '{}');
    db.prepare("UPDATE integrations SET config = ? WHERE store_id = ? AND provider = 'shopify'")
      .run(JSON.stringify({ ...cfg, lastSummary: { ...summary, at: new Date().toISOString() } }), store.id);
    sendJson(res, 200, summary);
  } catch (err) {
    db.prepare("UPDATE integrations SET last_error = ? WHERE store_id = ? AND provider = 'shopify'").run(String(err.message).slice(0, 500), store.id);
    badRequest(res, `The sync failed: ${err.message}`);
  }
}));

router.delete('/:storeId/integrations/shopify', handler(async (req, res) => {
  const store = ownedStore(req, res, req.params.storeId, 'manager');
  if (!store) return;
  await shopify.removeIntegration(store.id);
  sendJson(res, 200, { ok: true });
}));

// ---- the public directory: prove the website is yours, then be listed ----
// Owner only: choosing to be listed speaks for the business.
router.post('/:storeId/verify/token', handler(async (req, res) => {
  const store = ownedStore(req, res, req.params.storeId, 'manager');
  if (!store) return;
  if (!normalizeWebsite(store.website)) return badRequest(res, 'Add your website to the store details first');
  const token = newVerifyToken();
  db.prepare('UPDATE stores SET verify_token = ? WHERE id = ?').run(token, store.id);
  sendJson(res, 200, { token, website: normalizeWebsite(store.website).origin });
}));

router.post('/:storeId/verify', handler(async (req, res) => {
  const store = ownedStore(req, res, req.params.storeId, 'manager');
  if (!store) return;
  if (!store.verify_token) return badRequest(res, 'Get a verification token first');
  const method = req.body?.method === 'dns' ? verifyDns : verifyWebsite;
  const r = await method(store.website, store.verify_token);
  if (r.verified) {
    // the token did its job — it is not reused
    db.prepare("UPDATE stores SET directory = 1, verified_at = datetime('now'), verify_token = '' WHERE id = ?").run(store.id);
  }
  sendJson(res, r.verified ? 200 : 202, r);
}));

router.delete('/:storeId/directory', handler(async (req, res) => {
  const store = ownedStore(req, res, req.params.storeId, 'manager');
  if (!store) return;
  db.prepare('UPDATE stores SET directory = 0 WHERE id = ?').run(store.id);
  sendJson(res, 200, { ok: true });
}));

// ---- misplaced-item reports (owner side) ----
router.get('/:storeId/reports', handler(async (req, res) => {
  const store = ownedStore(req, res, req.params.storeId, 'manager');
  if (!store) return;
  sendJson(res, 200, { reports: reportsForStore(store.id) });
}));

/** App-level: the status route is /api/reports/:id (the store is not in the
 *  path — the row says which store, and the gate is on that store). */
export const reportStatusRouter = Router();
// the auth check is ON the route, not router-wide: mounted at /api, a
// router-wide requireAuth would wall off every public route below it
reportStatusRouter.patch('/reports/:reportId', requireAuth, handler(async (req, res) => {
  // the report's store is not in the path — gate on the row's own store
  const row = db.prepare('SELECT store_id FROM item_reports WHERE id = ?').get(String(req.params.reportId));
  if (!row) return notFound(res, 'Report not found');
  const store = ownedStore(req, res, row.store_id, 'manager');
  if (!store) return;
  const status = String(req.body?.status || '');
  const updated = setReportStatus(store.id, req.params.reportId, status);
  if (!updated || updated.badStatus) return badRequest(res, 'status must be resolved or dismissed');
  sendJson(res, 200, { report: updated });
}));


export default router;
