import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;

// Public origin of the deployment; the Hanko audience defaults to it.
const publicOrigin = (env.PUBLIC_BASE_URL || `http://localhost:${env.PORT || 8787}`).replace(/\/+$/, '');

export const isProd = env.NODE_ENV === 'production';

export const config = {
  isProd,
  port: Number(env.PORT || 8787),
  publicBaseUrl: publicOrigin,
  dataDir: path.resolve(env.DATA_DIR || path.join(__dirname, '..', 'data')),
  dbPath: path.resolve(env.DATA_DIR || path.join(__dirname, '..', 'data'), 'storemap.db'),
  uploadsDir: path.resolve(env.DATA_DIR || path.join(__dirname, '..', 'data'), 'uploads'),
  frontendDist: path.resolve(env.FRONTEND_DIST || path.join(__dirname, '..', '..', 'frontend', 'dist')),
  sessionSecret: env.SESSION_SECRET || '',
  sessionDays: Number(env.SESSION_DAYS || 30),
  // Session/OAuth cookies carry the Secure attribute in production. A
  // self-host serving plain HTTP on a LAN can opt out with COOKIE_SECURE=false.
  cookieSecure: isProd && env.COOKIE_SECURE !== 'false',

  // Hanko (hanko.io): passkeys, email passcodes and social sign-in in one
  // widget. apiUrl is the tenant URL from the Hanko console; appUrl is the
  // "App URL" registered there — it is the token's audience.
  hanko: {
    apiUrl: (env.HANKO_API_URL || '').replace(/\/+$/, ''),
    appUrl: (env.HANKO_APP_URL || publicOrigin).replace(/\/+$/, ''),
  },
  // The key that seals integration credentials (Shopify tokens) at rest.
  // Unset → generated once and kept in app_settings. Set it (32 bytes,
  // base64) to share one key across several nodes.
  credentialsKey: env.CREDENTIALS_KEY || '',
  // Cloudflare Turnstile: the bot check on shopper-filed item reports. The
  // site key is public (the browser widget needs it); the secret is not.
  // Unset → reports need a signed-in account only (fine for a private self-host).
  turnstile: {
    siteKey: env.TURNSTILE_SITE_KEY || '',
    secretKey: env.TURNSTILE_SECRET_KEY || '',
  },
  // Stripe Checkout for pay-as-you-go photo storage (200 MB packs). Unset →
  // self-host mode (direct free quota top-ups, no payment required).
  stripe: {
    secretKey: env.STRIPE_SECRET_KEY || '',
    webhookSecret: env.STRIPE_WEBHOOK_SECRET || '',
    // USD cents per 200 MB pack. Cloudflare R2 is ~$0.003/mo per 200 MB;
    // Stripe's minimum card charge is 50 cents ($0.50).
    centsPer200Mb: Math.max(1, Math.round(Number(env.STRIPE_STORAGE_CENTS_PER_200MB || 50))),
  },
  // Local/demo login without OAuth credentials. Never available in production
  // unless explicitly enabled.
  devLogin: env.ENABLE_DEV_LOGIN === 'true' || (!isProd && env.ENABLE_DEV_LOGIN !== 'false'),
  // One-click "open the demo maps" login target — the account that owns the
  // seeded demo stores (seed-demo.mjs). Overridable via DEMO_LOGIN_EMAIL.
  demoLoginEmail: (env.DEMO_LOGIN_EMAIL || 'annex@storemap.demo').toLowerCase(),
  // Self-hosted "local mode": the operator runs their own instance. Local
  // mode enables paid-tier features (product images) for every store and
  // seeds demo content on first boot. Set SELF_HOSTED=true on self-hosts.
  selfHosted: env.SELF_HOSTED === 'true',
  // First boot of a self-hosted instance auto-seeds the demo maps
  // (disable with SEED_DEMO=false).
  seedDemo: env.SEED_DEMO !== 'false',
  maxUploadBytes: 10 * 1024 * 1024,

  // ---- Stage 0 cloud storage / CDN (docs/INFRASTRUCTURE.md) ----
  // All optional: unset means local-disk media and no edge caching — exactly
  // how local development has always worked.
  r2:
    env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && env.R2_BUCKET
      ? {
          accountId: env.R2_ACCOUNT_ID,
          accessKeyId: env.R2_ACCESS_KEY_ID,
          secretAccessKey: env.R2_SECRET_ACCESS_KEY,
          bucket: env.R2_BUCKET,
        }
      : null,
  cdn: {
    // Presence of both enables Cache-Tag headers on public routes and
    // tag-purges after edits (Cloudflare API).
    zoneId: env.CF_ZONE_ID || '',
    apiToken: env.CF_API_TOKEN || '',
  },
};

export function providersConfigured() {
  return {
    // Hanko sign-in appears once its API URL is configured; the URL is public
    // (the browser widget talks to it directly), so it travels to the client
    hanko: Boolean(config.hanko.apiUrl),
    hankoApiUrl: config.hanko.apiUrl,
    // the public half of the Turnstile pair — an empty string means "no widget"
    turnstileSiteKey: config.turnstile.siteKey,
    // Stripe pay-as-you-go storage billing: when configured, top-ups redirect to Checkout
    stripe: Boolean(config.stripe.secretKey),
    stripeCentsPer200Mb: config.stripe.centsPer200Mb,
    dev: config.devLogin,
  };
}

for (const dir of [config.dataDir, config.uploadsDir]) {
  fs.mkdirSync(dir, { recursive: true });
}

if (isProd && !config.sessionSecret) {
  // Fail fast rather than run with an insecure default.
  throw new Error('SESSION_SECRET must be set when NODE_ENV=production');
}
