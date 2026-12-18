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
   * key is set: the first checkout then makes the membership's product in
   * Stripe, with a tax code as Managed Payments needs, and remembers its
   * Price. A Price named here is sold by instead of the one made. Webhook
   * events need the webhook secret too.
   */
  STRIPE_SECRET_KEY?: string;
  STRIPE_YEAR_PRICE_ID?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  /** The API version every call is made on. Unset: the one Managed Payments was released in. */
  STRIPE_API_VERSION?: string;
  /** `off` sells without Managed Payments — for a business Stripe cannot be the merchant of record for. */
  STRIPE_MANAGED_PAYMENTS?: string;
  /** Tests only: point Stripe API calls at a stub. */
  STRIPE_API_BASE?: string;
  /**
   * Which sign-ins this instance offers: SIGNIN_PROVIDER, a comma-separated
   * list of `hanko` and `email` — Hanko alone when nothing is said. `email` is
   * the sign-in kept here rather than with a service (emailauth.ts): its mail
   * goes through Resend, so it is offered only once RESEND_API_KEY is set, and
   * its routes are not there at all until it is named. EMAIL_FROM is who that
   * mail is from, as `StoreMap <no-reply@item.place>`.
   */
  SIGNIN_PROVIDER?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  /** Tests only: point Resend calls at a stub, and lower the password's work factor. */
  RESEND_API_BASE?: string;
  PASSWORD_ITERATIONS?: string;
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
  /** which sign-ins are offered by name (SIGNIN_PROVIDER); `hanko` false when it is left out */
  signin: { hanko: boolean; email: boolean };
  /** the sign-in kept here (emailauth.ts): on when it is named, ready once Resend's key is there */
  emailAuth: { on: boolean; ready: boolean; iterations: number };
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
 * The work a password's hash is given: PBKDF2-HMAC-SHA256 at the count OWASP
 * asks for (600,000 — its Password Storage Cheat Sheet). A test's Env lowers
 * it (PASSWORD_ITERATIONS); a hash made at a lower count is hashed again at
 * this one the next time its password is given.
 */
export const PASSWORD_ITERATIONS = 600_000;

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
  const signin = signinProviders(env);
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
    signin,
    emailAuth: {
      on: signin.email,
      ready: signin.email && Boolean(env.RESEND_API_KEY),
      iterations: Math.max(1_000, Math.floor(Number(env.PASSWORD_ITERATIONS))) || PASSWORD_ITERATIONS,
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

/** The sign-ins SIGNIN_PROVIDER names; Hanko alone when it says nothing. */
export function signinProviders(env: Env): { hanko: boolean; email: boolean } {
  const named = new Set(String(env.SIGNIN_PROVIDER || 'hanko').toLowerCase().split(/[,\s]+/).filter(Boolean));
  return { hanko: named.has('hanko'), email: named.has('email') };
}

/** What the browser needs to know about the instance: which sign-ins to show,
 *  and whether the membership can be bought here (and on what terms). */
export function providersConfigured(config: Config) {
  return {
    // Hanko sign-in appears once its API URL is configured and it is not left
    // out by name; the URL is public (the browser widget talks to it
    // directly), so it travels to the client
    hanko: Boolean(config.hanko.apiUrl) && config.signin.hanko,
    hankoApiUrl: config.hanko.apiUrl,
    // email-and-password sign-in (emailauth.ts): where SIGNIN_PROVIDER names it and Resend's key is set
    email: config.emailAuth.ready,
    membership: {
      available: config.stripe.enabled,
      trialDays: MEMBERSHIP.trialDays,
      gb: MEMBERSHIP.gb,
      priceCents: MEMBERSHIP.priceCents,
    },
  };
}

/**
 * The membership, as advertised: one plan, $20 a year after a free trial.
 * It adds two things to the free plan — 10 GB of photo storage (the free
 * plan's 200 MB) and the store's analytics insights — and nothing else:
 * every store, every product, the team and the stock systems are everyone's.
 * The Stripe Price it is sold by must match these terms — stripe.ts checks
 * before the first checkout.
 *
 * The product the app makes in Stripe is named and described from here, and
 * carries a tax code — as Managed Payments needs, so that Stripe, the
 * merchant of record, can tax the sale. StoreMap is a tool a shop's owner
 * runs their business on: "Software as a service — business use".
 */
export const MEMBERSHIP = {
  trialDays: 30,
  currency: 'usd',
  gb: 10,
  /** how often a member pays */
  interval: 'year',
  priceCents: 2000,
  productName: 'StoreMap membership',
  productDescription: '10 GB of photo storage, and the store’s analytics insights.',
  taxCode: 'txcd_10103001',
} as const;
