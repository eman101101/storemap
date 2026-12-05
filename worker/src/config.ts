/** Bindings + per-request configuration, and the Hono environment built on them. */
import type { D1Row } from './db';
import type { UserRow } from './session';

export interface Env {
  DB: D1Database;
  MEDIA: R2Bucket;
  ASSETS: Fetcher;
  /**
   * Rate limits (wrangler.jsonc `ratelimits`). Optional: the unit tests build
   * an Env by hand, and rateLimit() counts in memory when a binding is missing.
   */
  RL_API?: RateLimit;
  RL_SIGNIN?: RateLimit;
  RL_SEARCH?: RateLimit;
  RL_IMAGE?: RateLimit;
  RL_STRICT?: RateLimit;

  PUBLIC_BASE_URL?: string;
  SESSION_SECRET?: string;
  HANKO_API_URL?: string;
  HANKO_APP_URL?: string;
  /** "false" turns off seeding the example stores on boot. */
  SEED_DEMO?: string;
  /**
   * Stripe — the Photo plan (see stripe.ts). Billing is on when the secret key
   * and the plan's Price id are both set; webhook events need the webhook
   * secret too.
   */
  STRIPE_SECRET_KEY?: string;
  STRIPE_PHOTO_PRICE_ID?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  /** Tests only: point Stripe API calls at a stub. */
  STRIPE_API_BASE?: string;
  CREDENTIALS_KEY?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  R2_DAILY_BUDGET?: string;
  MAX_UPLOAD_BYTES?: string;
  /**
   * Error reporting (errors.ts): a Sentry-protocol DSN, for Sentry or a
   * self-hosted GlitchTip. Unset in production until the tracker's project
   * exists: with no DSN nothing is sent and errors are only logged, as before.
   */
  SENTRY_DSN?: string;
}

export interface Config {
  isProd: boolean;
  sessionDays: number;
  sessionSecret: string; // resolved during bootstrap (binding or D1-stored generated one)
  publicBaseUrl: string; // var or request origin
  maxUploadBytes: number;
  /** Seed the example stores on a cold start (SEED_DEMO=false turns it off). */
  seedDemo: boolean;
  // Hanko (hanko.io): passkeys, email passcodes and social sign-in in one
  // widget. apiUrl is the tenant URL from the Hanko console; appUrl is the
  // "App URL" registered there — it is the token's audience.
  hanko: { apiUrl: string; appUrl: string };
  // Stripe and the Photo plan (secrets stay in env).
  stripe: { enabled: boolean; priceId: string };
}

/**
 * Shared Hono generics: every sub-app sees the same bindings, and the
 * variables the middlewares set on the context.
 *  - `config`: the first middleware of index.ts, for every request.
 *  - `user`: attachUser, for /api/* — null for an anonymous request.
 */
export type AppEnv = {
  Bindings: Env;
  Variables: {
    user: UserRow | null;
    config: Config;
  };
};

/**
 * A router behind requireAuth: every route of it has answered 401 to
 * everybody else, so its handlers read `user` as a signed-in UserRow.
 */
export type AuthedEnv = AppEnv & { Variables: { user: UserRow } };

/** A router whose routes each load the store the request is about (`store`). */
export type StoreEnv = AuthedEnv & { Variables: { store: D1Row } };

export function makeConfig(env: Env, origin: string): Config {
  const isProd = true; // Workers run production always — dev gates are explicit
  const priceId = String(env.STRIPE_PHOTO_PRICE_ID || '').trim();
  return {
    isProd,
    sessionDays: 30,
    sessionSecret: env.SESSION_SECRET || '', // filled in by bootstrap (app_settings)
    publicBaseUrl: (env.PUBLIC_BASE_URL || origin).replace(/\/+$/, ''),
    maxUploadBytes: Number(env.MAX_UPLOAD_BYTES) || 10 * 1024 * 1024,
    seedDemo: env.SEED_DEMO !== 'false',
    hanko: {
      apiUrl: (env.HANKO_API_URL || '').replace(/\/+$/, ''),
      appUrl: (env.HANKO_APP_URL || env.PUBLIC_BASE_URL || origin).replace(/\/+$/, ''),
    },
    stripe: {
      // billing needs the key to call Stripe and the Price to charge
      enabled: Boolean(env.STRIPE_SECRET_KEY && priceId),
      priceId,
    },
  };
}

/** What the browser needs to know about the instance: which sign-in to show,
 *  and whether the Photo plan can be bought here (and on what terms). */
export function providersConfigured(config: Config) {
  return {
    // Hanko sign-in appears once its API URL is configured; the URL is public
    // (the browser widget talks to it directly), so it travels to the client
    hanko: Boolean(config.hanko.apiUrl),
    hankoApiUrl: config.hanko.apiUrl,
    photoPlan: {
      available: config.stripe.enabled,
      priceCents: PHOTO_PLAN.priceCents,
      gb: PHOTO_PLAN.gb,
    },
  };
}

/** The Photo plan, as advertised. The Stripe Price it is sold by must match
 *  these terms — stripe.ts checks before the first checkout. */
export const PHOTO_PLAN = {
  name: 'StoreMap Photos',
  priceCents: 200,
  currency: 'usd',
  gb: 10,
  interval: 'month',
} as const;
