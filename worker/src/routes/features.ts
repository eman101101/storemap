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
import { memberOnly } from '../membership';
import { announceStock, deliverStockEvents, feedUrl, removeStockSource, removeWebhook, saveStockSource, saveWebhook, stockSourceStatus, syncStockSource, webhookStatus } from '../connectors';
import { feedCounts, feedItems, feedUrls, googleIntegrationFor, newFeedToken, readGoogleSettings, removeGoogleIntegration, saveGoogleIntegration } from '../feeds';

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
  const limit = await memberOnly(c, c.env, c.get('config'), String(c.get('store').owner_id), 'analytics');
  if (limit) return limit;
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
  const limit = await memberOnly(c, c.env, c.get('config'), String(store.owner_id), 'shopify');
  if (limit) return limit;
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
    announceStock(c, sid); // Shopify moved counts: the shop's webhook is told, behind the response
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

// ---- Google: the feeds Merchant Center fetches — turn on, set, change the address, turn off ----

/** What the panel shows: whether the feeds are on, their addresses, what the
 *  owner chose, what the feeds can say of the items, and when Google last came. */
async function googleStatus(c: Context<StoreEnv>, storeId: string): Promise<Record<string, unknown>> {
  const row = await googleIntegrationFor(c.env, storeId);
  const counts = feedCounts(await feedItems(c.env, storeId));
  if (!row) return { connected: false, settings: null, urls: null, counts, last_fetch: {} };
  const base = c.get('config').publicBaseUrl;
  return {
    connected: true,
    settings: row.settings,
    // the addresses need the token: a box that would not open leaves the page without them
    urls: row.token ? feedUrls(base, row.token) : null,
    counts,
    last_fetch: row.fetched,
  };
}

features.get('/:storeId/integrations/google', featureStore, async (c) => {
  return json(c, 200, await googleStatus(c, String(c.get('store').id)));
});

features.post('/:storeId/integrations/google', featureStore, async (c) => {
  const env = c.env;
  const store = c.get('store');
  // the feeds are the membership's to turn on and to change — as Shopify is to connect. What is on already
  // keeps answering and can be seen (GET below), and can always be turned off: the gate is never on what
  // Google already holds, nor on leaving.
  const limit = await memberOnly(c, env, c.get('config'), String(store.owner_id), 'feeds');
  if (limit) return limit;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const had = await googleIntegrationFor(env, String(store.id));
  const read = readGoogleSettings(body, had?.settings);
  if ('problem' in read) return badRequest(c, read.problem);
  await saveGoogleIntegration(env, String(store.id), read.settings);
  // the first save turned the feeds on: an act worth a line, as connecting Shopify is
  if (!had) await recordAudit(env, { storeId: String(store.id), actorId: c.get('user').id, action: 'google.connect', detail: read.settings.store_code ? `store code ${read.settings.store_code}` : 'no store code yet' });
  return json(c, 200, await googleStatus(c, String(store.id)));
});

/** A new address: the old one stops answering at once — for one that has got out. */
features.post('/:storeId/integrations/google/rotate', featureStore, async (c) => {
  const env = c.env;
  const store = c.get('store');
  // a new address is a change: the membership's, as setting one is
  const limit = await memberOnly(c, env, c.get('config'), String(store.owner_id), 'feeds');
  if (limit) return limit;
  const had = await googleIntegrationFor(env, String(store.id));
  if (!had) return badRequest(c, 'The Google feeds are not on');
  await saveGoogleIntegration(env, String(store.id), had.settings, newFeedToken());
  return json(c, 200, await googleStatus(c, String(store.id)));
});

features.delete('/:storeId/integrations/google', featureStore, async (c) => {
  const env = c.env;
  const store = c.get('store');
  const had = await googleIntegrationFor(env, String(store.id));
  await removeGoogleIntegration(env, String(store.id));
  // nothing was on: nothing was turned off, and there is nothing to record
  if (had) await recordAudit(env, { storeId: String(store.id), actorId: c.get('user').id, action: 'google.disconnect', detail: had.settings.store_code });
  return json(c, 200, { ok: true });
});

// ---- other stock systems: a file to take counts from, an address to tell of every change ----

features.get('/:storeId/integrations/stock-source', featureStore, async (c) => {
  return json(c, 200, await stockSourceStatus(c.env, String(c.get('store').id)));
});

features.post('/:storeId/integrations/stock-source', featureStore, async (c) => {
  const env = c.env;
  const store = c.get('store');
  // a connector is the stock API's kin: the membership's to set up, as a key is. What is set keeps running
  const limit = await memberOnly(c, env, c.get('config'), String(store.owner_id), 'api_keys');
  if (limit) return limit;
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { url?: unknown; token?: unknown };
  const url = feedUrl(body.url);
  if (!url) return badRequest(c, 'Enter the address of the stock file, as https://…');
  await saveStockSource(env, String(store.id), { url, token: String(body.token ?? '') });
  return json(c, 200, await stockSourceStatus(env, String(store.id)));
});

features.post('/:storeId/integrations/stock-source/sync', featureStore, async (c) => {
  const env = c.env;
  const store = c.get('store');
  if (!(await stockSourceStatus(env, String(store.id))).connected) return badRequest(c, 'No stock source is connected');
  try {
    const summary = await syncStockSource(env, String(store.id));
    // counts have changed: the shop's webhook is told now, behind the response
    announceStock(c, String(store.id));
    return json(c, 200, summary);
  } catch (err) {
    await run(env, "UPDATE integrations SET last_error = ? WHERE store_id = ? AND provider = 'stock-source'", String((err as Error).message).slice(0, 500), String(store.id));
    return badRequest(c, `The file could not be read: ${(err as Error).message}`);
  }
});

features.delete('/:storeId/integrations/stock-source', featureStore, async (c) => {
  await removeStockSource(c.env, String(c.get('store').id));
  return json(c, 200, { ok: true });
});

features.get('/:storeId/integrations/webhook', featureStore, async (c) => {
  return json(c, 200, await webhookStatus(c.env, String(c.get('store').id)));
});

/** Turn the webhook on, or point it somewhere else. The secret comes back this once: it is not shown again. */
features.post('/:storeId/integrations/webhook', featureStore, async (c) => {
  const env = c.env;
  const store = c.get('store');
  const limit = await memberOnly(c, env, c.get('config'), String(store.owner_id), 'api_keys');
  if (limit) return limit;
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { url?: unknown };
  const url = feedUrl(body.url);
  if (!url) return badRequest(c, 'Enter the address to tell, as https://…');
  const secret = await saveWebhook(env, String(store.id), url);
  return json(c, 200, { ...(await webhookStatus(env, String(store.id))), secret });
});

/** Send what waits now, rather than on the hour. */
features.post('/:storeId/integrations/webhook/send', featureStore, async (c) => {
  const env = c.env;
  const store = c.get('store');
  if (!(await webhookStatus(env, String(store.id))).connected) return badRequest(c, 'No webhook is connected');
  let sent;
  try {
    sent = await deliverStockEvents(env, String(store.id));
  } catch (err) {
    return badRequest(c, `The address could not be reached: ${(err as Error).message}`);
  }
  return json(c, sent.error ? 502 : 200, { ...sent, status: await webhookStatus(env, String(store.id)) });
});

features.delete('/:storeId/integrations/webhook', featureStore, async (c) => {
  await removeWebhook(c.env, String(c.get('store').id));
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
