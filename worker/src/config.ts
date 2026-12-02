/** Bindings + per-request configuration (port of backend/src/config.js). */

export interface Env {
  DB: D1Database;
  MEDIA: R2Bucket;
  ASSETS: Fetcher;

  SELF_HOSTED?: string;
  ENABLE_DEV_LOGIN?: string;
  PUBLIC_BASE_URL?: string;
  SESSION_SECRET?: string;
  DEMO_LOGIN_EMAIL?: string;
  HANKO_API_URL?: string;
  HANKO_APP_URL?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_STORAGE_CENTS_PER_200MB?: string;
  CREDENTIALS_KEY?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  R2_DAILY_BUDGET?: string;
  MAX_UPLOAD_BYTES?: string;
}

export interface Config {
  isProd: boolean;
  selfHosted: boolean;
  devLogin: boolean;
  sessionDays: number;
  sessionSecret: string; // resolved during bootstrap (var or D1-stored generated one)
  publicBaseUrl: string; // var or request origin
  demoLoginEmail: string;
  maxUploadBytes: number;
  // Hanko (hanko.io): passkeys, email passcodes and social sign-in in one
  // widget. apiUrl is the tenant URL from the Hanko console; appUrl is the
  // "App URL" registered there — it is the token's audience.
  hanko: { apiUrl: string; appUrl: string };
  // the public half of Cloudflare Turnstile (the secret stays in env only)
  turnstileSiteKey: string;
  // Stripe Checkout for pay-as-you-go photo storage (200 MB packs; secrets stay in env)
  stripe: { enabled: boolean; centsPer200Mb: number };
}

/** Shared Hono generics: every sub-app sees the same bindings + variables. */
export type AppEnv = {
  Bindings: Env;
  Variables: { user: any; config: Config; store: any; body: any };
};

export function makeConfig(env: Env, origin: string): Config {
  const isProd = true; // Workers run production always — dev gates are explicit
  return {
    isProd,
    // A Cloudflare deployment is the operator's own instance — local mode
    // (paid-tier features included, demo stores seeded) is the default.
    // SELF_HOSTED=false opts out, for a hosted-style Worker deployment.
    selfHosted: env.SELF_HOSTED !== 'false',
    // Never available in production unless explicitly enabled — same rule as Node.
    devLogin: env.ENABLE_DEV_LOGIN === 'true',
    sessionDays: 30,
    sessionSecret: env.SESSION_SECRET || '', // filled in by bootstrap (app_settings)
    publicBaseUrl: (env.PUBLIC_BASE_URL || origin).replace(/\/+$/, ''),
    demoLoginEmail: (env.DEMO_LOGIN_EMAIL || 'annex@storemap.demo').toLowerCase(),
    maxUploadBytes: Number(env.MAX_UPLOAD_BYTES) || 10 * 1024 * 1024,
    hanko: {
      apiUrl: (env.HANKO_API_URL || '').replace(/\/+$/, ''),
      appUrl: (env.HANKO_APP_URL || env.PUBLIC_BASE_URL || origin).replace(/\/+$/, ''),
    },
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || '',
    stripe: {
      enabled: Boolean(env.STRIPE_SECRET_KEY),
      centsPer200Mb: Math.max(1, Math.round(Number(env.STRIPE_STORAGE_CENTS_PER_200MB || 50))),
    },
  };
}

export function providersConfigured(config: Config) {
  return {
    // Hanko sign-in appears once its API URL is configured; the URL is public
    // (the browser widget talks to it directly), so it travels to the client
    hanko: Boolean(config.hanko.apiUrl),
    hankoApiUrl: config.hanko.apiUrl,
    // the public half of the Turnstile pair — an empty string means "no widget"
    turnstileSiteKey: config.turnstileSiteKey,
    stripe: config.stripe.enabled,
    stripeCentsPer200Mb: config.stripe.centsPer200Mb,
    dev: config.devLogin,
  };
}
