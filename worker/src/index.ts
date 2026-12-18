/**
 * StoreMap Cloudflare Worker — entry point.
 * Same-origin single deployment: /api/* (Hono + D1), /uploads/* (R2), SEO
 * routes, and the built SPA served from the ASSETS binding by the platform.
 */
import { Hono, type Context } from 'hono';
import { makeConfig, type AppEnv, type Env } from './config';
import { bootstrap } from './migrate';
import { attachUser, pruneSessions } from './session';
import { json, handleError, csrfGuard, notFound } from './http';
import { reportError } from './errors';
import { serveImage } from './storage';
import { serveMedia } from './media';
import authRoutes from './routes/auth';
import emailAuthRoutes from './routes/email-auth';
import storeRoutes from './routes/stores';
import floorRoutes from './routes/floors';
import catalogRoutes from './routes/catalog';
import publicRoutes from './routes/public';
import feedRoutes from './routes/feeds';
import orderRoutes from './routes/orders';
import uploadRoutes from './routes/uploads';
import stockRoutes from './routes/stock';
import { csv, v1 } from './routes/data';
import { features, reportStatus } from './routes/features';
import { webhooks } from './routes/webhooks';
import { connectedStoreIds, syncStore } from './shopify';
import { hourlyConnectors } from './connectors';
import { run } from './db';
import memberRoutes from './routes/members';
import { sitemap, robots, serveSpa } from './seo';
import { BACKUP_EVERY_MS, backupStatus, newestBackup, writeBackup } from './backup';

const app = new Hono<AppEnv>();
// An error that escapes a handler answers in JSON, like every deliberate
// error: an HTTPException (the guards throw these) with its own status,
// anything else as a 500.
app.onError(handleError);

/**
 * Keep the request alive until `pending` settles (ctx.waitUntil). The app is
 * also driven without an execution context (the unit tests) — nothing to do there.
 */
function keepAlive(c: Context<AppEnv>, pending: Promise<unknown>): void {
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
  // First boot on a fresh isolate: migrations + the session secret.
  // The request that starts the bootstrap keeps it alive: a promise dies with
  // the request that created it (see bootstrap()).
  cfg.sessionSecret = await bootstrap(c.env, (pending) => keepAlive(c, pending));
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
  // geolocation=(self): "maps in your area" asks the shopper where they are.
  // camera=(self): the store view reads the barcode on a shopper's pack with
  // it (SearchBox's Scan) — the browser still asks the shopper's leave, every
  // time the page is the one asking for it. Microphones stay off: nothing asks.
  c.header('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(self)');
  // API responses are dynamic — but keep a handler's own Cache-Control
  // (edge-cached public payloads set `public, s-maxage`), only defaulting
  // to no-store when none was set.
  if (c.req.path.startsWith('/api') && !c.res.headers.has('Cache-Control')) {
    c.header('Cache-Control', 'no-store');
  }
});

/* ---- CSRF: a mutating /api request that can carry the session cookie must
 * come from the site itself (the decision is written in http.ts). Ahead of
 * attachUser, so a refused request costs no database round trip. ---- */
app.use('/api/*', csrfGuard);

app.use('/api/*', attachUser);

app.get('/api/health', async (c) => {
  // the newest backup, so an operator can see from outside that they run:
  // one listing of the bucket a call; a bucket that cannot be asked says nothing
  const backup = await backupStatus(c.env).catch(() => undefined);
  return json(c, 200, {
    ok: true, service: 'storemap', runtime: 'cloudflare-workers', time: new Date().toISOString(),
    ...(backup !== undefined && { backup }),
  });
});

app.route('/api/auth/email', emailAuthRoutes); // 404, all of it, unless SIGNIN_PROVIDER names it
app.route('/api/auth', authRoutes);
app.route('/api/stores', storeRoutes);
app.route('/api/stores', stockRoutes);
app.route('/api/stores', csv);
app.route('/api/stores', features);
app.route('/api/stores', orderRoutes); // suppliers, purchase orders, a physical count
app.route('/api', reportStatus); // PATCH /api/reports/:id
app.route('/api/floors', floorRoutes);
app.route('/api/public', publicRoutes);
app.route('/api/feeds', feedRoutes); // the addresses Google fetches: open to the token's holder
app.route('/api/v1', v1);
app.route('/api/webhooks', webhooks);
app.route('/api', catalogRoutes);
app.route('/api', memberRoutes); // members + invitations
app.route('/api/uploads', uploadRoutes);

app.all('/api/*', (c) => notFound(c, 'Unknown API endpoint'));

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
const storedPhoto = async (c: Context<AppEnv>, file: string) => {
  const res = await serveMedia(c.env, file, c.req.header('If-None-Match'));
  return res ?? c.body(null, 404);
};
app.get('/media/:name', (c) => storedPhoto(c, c.req.param('name')));
app.get('/media/gen/:name', (c) => storedPhoto(c, `gen/${c.req.param('name')}`));

/* ---- SEO + shopper share links ---- */
app.get('/sitemap.xml', (c) => sitemap(c));
app.get('/robots.txt', (c) => robots(c));
app.get('/s/*', (c) => serveSpa(c));

/** Hourly: re-sync every store connected to Shopify (one store failing must
 *  not stop the others — each failure lands on that store's row), drop
 *  sign-in sessions that have expired, and take a backup when the newest one
 *  is over 20 hours old (src/backup.ts). Checked hourly, so a run that was
 *  missed or failed is caught up by the next hour on its own. */
async function hourlyJobs(env: Env): Promise<void> {
  const ids = await connectedStoreIds(env);
  for (const id of ids) {
    try {
      await syncStore(env, id);
    } catch (err) {
      await run(env, "UPDATE integrations SET last_error = ? WHERE store_id = ? AND provider = 'shopify'", String((err as Error).message).slice(0, 500), id).catch(() => {});
    }
  }
  // other stock systems: every stock source fetched, every webhook brought up to date
  await hourlyConnectors(env).catch((err) => console.error('[connectors] hourly run failed:', (err as Error).message));
  await pruneSessions(env);
  // Last: it is the longest job, and everything before it has now changed the
  // database for the last time this hour. A failure is logged and reported,
  // never thrown — and never silent: a backup that quietly stopped writing is
  // the one thing this must not do. The next hour's run simply tries again.
  try {
    const last = await newestBackup(env);
    if (!last || Date.now() - last.takenAt.getTime() > BACKUP_EVERY_MS) {
      const done = await writeBackup(env);
      const missing = Object.entries(done.manifest.skipped).filter(([table]) => table !== 'media');
      console.log(`[backup] ${done.key} — ${(done.bytes / 1048576).toFixed(2)} MiB compressed, ${done.parts} part(s), ${(done.ms / 1000).toFixed(1)} s${done.pruned.length ? `, ${done.pruned.length} older removed` : ''}`);
      if (missing.length) {
        // stored all the same — and named in its manifest, so a restore never mistakes it for whole
        console.warn(`[backup] ${done.key} is incomplete: ${missing.map(([table, { rows }]) => `${rows} rows of ${table}`).join(', ')}`);
      }
    }
  } catch (err) {
    console.error(`[backup] not written: ${(err as Error).message}`);
    await reportError(err, { transaction: 'backup', tags: { job: 'cron' } }, env);
  }
}

export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    try {
      // the same first-boot bootstrap a request gets (migrations, secret)
      const origin = env.PUBLIC_BASE_URL || 'https://cron.internal';
      const cfg = makeConfig(env, origin);
      cfg.sessionSecret = await bootstrap(env, () => {});
      if (controller.cron === '0 * * * *' || controller.cron === '* * * * *') await hourlyJobs(env);
    } catch (err) {
      // a cron has no caller to see it fail: hear about it, then let the
      // platform see the failure as it always did
      void reportError(err, { transaction: 'cron', tags: { job: 'cron', cron: controller.cron } }, env, ctx);
      throw err;
    }
  },

  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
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
      return app.fetch(request, env, ctx);
    }
    if (url.pathname.startsWith('/s/')) {
      // serveSpa needs the Hono context helpers — route through the app.
      return app.fetch(request, env, ctx);
    }
    return env.ASSETS.fetch(request);
  },
};
