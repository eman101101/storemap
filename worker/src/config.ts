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
  /**
   * Stripe — the membership (see stripe.ts). Billing is on when the secret
   * key is set: the first checkout then makes the membership's products in
   * Stripe, each with a tax code as Managed Payments needs, and remembers
   * their Prices. A Price named here is sold by instead of the one made —
   * the year's, or the month's. Webhook events need the webhook secret too.
   */
  STRIPE_SECRET_KEY?: string;
  STRIPE_YEAR_PRICE_ID?: string;
  STRIPE_MONTH_PRICE_ID?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  /** The API version every call is made on. Unset: the one Managed Payments was released in. */
  STRIPE_API_VERSION?: string;
  /** `off` sells without Managed Payments — for a business Stripe cannot be the merchant of record for. */
  STRIPE_MANAGED_PAYMENTS?: string;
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
  // Hanko (hanko.io): passkeys, email passcodes and social sign-in in one
  // widget. apiUrl is the tenant URL from the Hanko console; appUrl is the
  // "App URL" registered there — it is the token's audience.
  hanko: { apiUrl: string; appUrl: string };
  // Stripe and the membership (secrets stay in env).
  stripe: { enabled: boolean; apiVersion: string; managedPayments: boolean };
}

/**
 * The API version every Stripe call names, and the webhooks are sent in:
 * the release Managed Payments was introduced in (Stripe's changelog,
 * February 2026) — a call that names an older one is refused for
 * `managed_payments`. Not a guess to be moved on: it changes when the
 * integration is upgraded and tested against the new release.
 */
export const STRIPE_API_VERSION = '2026-02-25.preview';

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
  return {
    isProd,
    sessionDays: 30,
    sessionSecret: env.SESSION_SECRET || '', // filled in by bootstrap (app_settings)
    publicBaseUrl: (env.PUBLIC_BASE_URL || origin).replace(/\/+$/, ''),
    maxUploadBytes: Number(env.MAX_UPLOAD_BYTES) || 10 * 1024 * 1024,
    hanko: {
      apiUrl: (env.HANKO_API_URL || '').replace(/\/+$/, ''),
      appUrl: (env.HANKO_APP_URL || env.PUBLIC_BASE_URL || origin).replace(/\/+$/, ''),
    },
    stripe: {
      // billing is on once there is a key to call Stripe by: the Prices to
      // charge are made (or named) by the first checkout
      enabled: Boolean(env.STRIPE_SECRET_KEY),
      apiVersion: String(env.STRIPE_API_VERSION || '').trim() || STRIPE_API_VERSION,
      managedPayments: String(env.STRIPE_MANAGED_PAYMENTS || '').trim().toLowerCase() !== 'off',
    },
  };
}

/** What the browser needs to know about the instance: which sign-in to show,
 *  and whether the membership can be bought here (and on what terms). */
export function providersConfigured(config: Config) {
  const { stores, products } = FREE_PLAN;
  return {
    // Hanko sign-in appears once its API URL is configured; the URL is public
    // (the browser widget talks to it directly), so it travels to the client
    hanko: Boolean(config.hanko.apiUrl),
    hankoApiUrl: config.hanko.apiUrl,
    membership: {
      available: config.stripe.enabled,
      trialDays: MEMBERSHIP.trialDays,
      gb: MEMBERSHIP.gb,
      // both intervals are on sale wherever the membership is: a Price that
      // is not configured is not on sale, and its price reads as null
      prices: {
        year: { priceCents: MEMBERSHIP.prices.year.priceCents },
        month: { priceCents: config.stripe.enabled ? MEMBERSHIP.prices.month.priceCents : null },
      },
      free: {
        stores,
        products,
        // unlimited while this instance sells no memberships at all
        limited: config.stripe.enabled,
      },
    },
  };
}

/** How a member pays: a year at a time, or a month at a time. */
export type MembershipInterval = 'year' | 'month';

/**
 * The membership, as advertised. Each Stripe Price it is sold by must match
 * these terms — stripe.ts checks before the first checkout. The month costs
 * more per year than the year does: the card fees on twelve small payments
 * are the monthly plan's price, not the yearly plan's.
 *
 * The products the app makes in Stripe are named and described from here,
 * and carry a tax code — as Managed Payments needs, so that Stripe, the
 * merchant of record, can tax the sale. StoreMap is a tool a shop's owner
 * runs their business on: "Software as a service — business use".
 */
export const MEMBERSHIP = {
  trialDays: 30,
  currency: 'usd',
  gb: 10,
  productName: 'StoreMap membership',
  productDescription: 'Every store, the whole team, 10 GB of photos, and the stock systems and feeds.',
  taxCode: 'txcd_10103001',
  prices: {
    year: { priceCents: 2000, interval: 'year' },
    month: { priceCents: 200, interval: 'month' },
  },
} as const;

/**
 * The free plan, for good — what an account keeps whatever it decides about
 * paying. These limits stop an owner ADDING past them; nothing already there
 * is hidden, and a shopper never sees a limit (the public map is never one).
 */
export const FREE_PLAN = {
  /** stores an account may own */
  stores: 1,
  /** products across everything the account owns */
  products: 500,
} as const;
