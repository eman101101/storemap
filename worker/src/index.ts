/**
 * StoreMap Cloudflare Worker — entry point.
 * Same-origin single deployment: /api/* (Hono + D1), /uploads/* (R2), SEO
 * routes, and the built SPA served from the ASSETS binding by the platform.
 */
import { Hono, type Context } from 'hono';
import type { Env, AppEnv } from './config';
import { makeConfig, providersConfigured } from './config';
import { bootstrap } from './migrate';
import { attachUser } from './session';
import { json } from './http';
import { serveImage } from './storage';
import { serveMedia } from './media';
import authRoutes from './routes/auth';
import storeRoutes from './routes/stores';
import floorRoutes from './routes/floors';
import catalogRoutes from './routes/catalog';
import publicRoutes from './routes/public';
import uploadRoutes from './routes/uploads';
import stockRoutes from './routes/stock';
import { csv, v1 } from './routes/data';
import { features, reportStatus } from './routes/features';
import { webhooks } from './routes/webhooks';
import { connectedStoreIds, syncStore } from './shopify';
import { run } from './db';
import memberRoutes from './routes/members';
import { sitemap, robots, serveSpa } from './seo';

type AppEnvFull = AppEnv & { Variables: { user: any; config: any; store: any; body: any } };

const app = new Hono<AppEnvFull>();

/**
 * Keep the request alive until `pending` settles (ctx.waitUntil). The app is
 * also driven without an execution context (the unit tests) — nothing to do there.
 */
function keepAlive(c: Context<AppEnvFull>, pending: Promise<unknown>): void {
  try {
    c.executionCtx.waitUntil(pending);
  } catch {
    /* no execution context — not running inside a Worker request */
  }
}

/* ---- Per-request setup: config from bindings, then first-boot bootstrap.
 * Mounted globally: /s/* and SEO routes need config too (bootstrap itself is
 * memoised per isolate, so the cost is one-time). ---- */
app.use('*', async (c, next) => {
  const origin = new URL(c.req.url).origin;
  const cfg = makeConfig(c.env, origin);
  // First boot on a fresh isolate: migrations + generated session secret + demo maps.
  // The request that starts the bootstrap keeps it alive: a promise dies with
  // the request that created it (see bootstrap()).
  cfg.sessionSecret = await bootstrap(c.env, cfg.selfHosted, (pending) => keepAlive(c, pending));
  c.set('config', cfg);
  await next();
});

/* ---- Security headers on every worker-served response (API, uploads,
 * /s/* share pages, sitemap/robots) — /api gets the full set below; the SPA
 * pages must not be framable either. Deliberately no CSP: index.html has an
 * inline pre-paint script a strict CSP could break. ---- */
app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('X-Frame-Options', 'DENY');
  // geolocation=(self): "maps in your area" asks the shopper where they are
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
  // API responses are dynamic — but keep a handler's own Cache-Control
  // (edge-cached public payloads set `public, s-maxage`), only defaulting
  // to no-store when none was set.
  if (c.req.path.startsWith('/api') && !c.res.headers.has('Cache-Control')) {
    c.header('Cache-Control', 'no-store');
  }
});

app.use('/api/*', attachUser);

app.get('/api/health', (c) => {
  return json(c, 200, { ok: true, service: 'storemap', runtime: 'cloudflare-workers', time: new Date().toISOString() });
});

app.route('/api/auth', authRoutes);
app.route('/api/stores', storeRoutes);
app.route('/api/stores', stockRoutes);
app.route('/api/stores', csv);
app.route('/api/stores', features);
app.route('/api', reportStatus); // PATCH /api/reports/:id
app.route('/api/floors', floorRoutes);
app.route('/api/public', publicRoutes);
app.route('/api/v1', v1);
app.route('/api/webhooks', webhooks);
app.route('/api', catalogRoutes);
app.route('/api', memberRoutes); // members + invitations
app.route('/api/uploads', uploadRoutes);

app.all('/api/*', (c) => json(c, 404, { error: 'Unknown API endpoint' }));

/* ---- Uploaded images from R2 ---- */
app.get('/uploads/:name', async (c) => {
  try {
    const res = await serveImage(c.env, c.req.param('name'));
    return res ?? c.body(null, 404);
  } catch (err) {
    console.error('uploads serve failed:', err);
    return c.body(null, 502);
  }
});

/* ---- Demo product photos (kept in the D1 database — see media.ts) ---- */
const storedPhoto = async (c: Context<AppEnvFull>, file: string) => {
  const res = await serveMedia(c.env, file, c.req.header('If-None-Match'));
  return res ?? c.body(null, 404);
};
app.get('/media/:name', (c) => storedPhoto(c, c.req.param('name')));
app.get('/media/gen/:name', (c) => storedPhoto(c, `gen/${c.req.param('name')}`));

/* ---- SEO + shopper share links ---- */
app.get('/sitemap.xml', (c) => sitemap(c));
app.get('/robots.txt', (c) => robots(c));
app.get('/s/*', (c) => serveSpa(c));

/* ---- Login provider availability for the SPA shell (cheap, cached per isolate) ---- */
app.get('/api/boot/providers', (c) => json(c, 200, providersConfigured(c.get('config'))));

/** Hourly: re-sync every store connected to Shopify. One store failing
 *  must not stop the others; each failure lands on that store's row. */
async function syncAllConnected(env: Env): Promise<void> {
  const ids = await connectedStoreIds(env);
  for (const id of ids) {
    try {
      await syncStore(env, id);
    } catch (err) {
      await run(env, "UPDATE integrations SET last_error = ? WHERE store_id = ? AND provider = 'shopify'", String((err as Error).message).slice(0, 500), id).catch(() => {});
    }
  }
}

export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // the same first-boot bootstrap a request gets (migrations, secret)
    const origin = env.PUBLIC_BASE_URL || 'https://cron.internal';
    const cfg = makeConfig(env, origin);
    cfg.sessionSecret = await bootstrap(env, cfg.selfHosted, () => {});
    if (controller.cron === '0 * * * *' || controller.cron === '* * * * *') await syncAllConnected(env);
  },

  async fetch(request: Request, env: Env, ctx: unknown): Promise<Response> {
    // /s/:slug pages and SEO paths run through the worker (run_worker_first in
    // wrangler.jsonc); everything else is served straight from the asset CDN.
    const url = new URL(request.url);
    if (
      url.pathname.startsWith('/api') ||
      url.pathname.startsWith('/uploads') ||
      url.pathname.startsWith('/media') ||
      url.pathname === '/sitemap.xml' ||
      url.pathname === '/robots.txt'
    ) {
      return app.fetch(request, env, ctx as any);
    }
    if (url.pathname.startsWith('/s/')) {
      // serveSpa needs the Hono context helpers — route through the app.
      return app.fetch(request, env, ctx as any);
    }
    return env.ASSETS.fetch(request);
  },
};
