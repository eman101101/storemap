/**
 * What an account may do. Everyone has the free plan for good; the membership
 * (stripe.ts) lifts its limits. The rule the limits follow: they stop an
 * owner ADDING past them — nothing already there is hidden or deleted, and a
 * shopper never meets one, because the public map is never limited.
 *
 * The limits are in force only where memberships are on sale (Stripe is
 * configured): an instance that cannot take a payment cannot ask anyone to
 * pay, so there everything is as free as it was before the membership existed.
 * A membership can also be given by hand — `users.member_until`, a date.
 */
import type { Context } from 'hono';
import { FREE_PLAN, type Config, type Env } from './config';
import { first } from './db';
import { fail } from './http';

/** What is the member's alone, by name. `stores` and `products` are counted; the rest are simply on or off. */
export type Feature = 'stores' | 'products' | 'team' | 'shopify' | 'api_keys' | 'analytics' | 'feeds' | 'orders';

/** What each limit says when it is met. */
const WORDS: Record<Feature, string> = {
  stores: `The free plan holds ${FREE_PLAN.stores} ${FREE_PLAN.stores === 1 ? 'store' : 'stores'}. Join to add more.`,
  products: `The free plan holds ${FREE_PLAN.products} products. Join to add more.`,
  team: 'The free plan is for the owner alone. Join to invite your team.',
  shopify: 'Keeping in step with Shopify is part of the membership. Join to connect your shop.',
  api_keys: 'API keys are part of the membership. Join to connect another system.',
  analytics: 'What shoppers searched for is part of the membership. Join to see it.',
  feeds: "Google's product feeds are part of the membership. Join to set one up.",
  orders: 'Purchase orders and suppliers are part of the membership. Join to use them.',
};

/** What an account has, and how far it may go. `max` is null where there is no limit. */
export interface Standing {
  member: boolean;
  /** memberships are on sale here, so the free plan's limits are in force */
  limited: boolean;
  stores: { used: number; max: number | null };
  products: { used: number; max: number | null };
}

async function counts(env: Env, ownerId: string): Promise<{ stores: number; products: number }> {
  const row = await first(
    env,
    `SELECT (SELECT COUNT(*) FROM stores WHERE owner_id = ?) AS stores,
            (SELECT COUNT(*) FROM products WHERE store_id IN (SELECT id FROM stores WHERE owner_id = ?)) AS products`,
    ownerId, ownerId,
  );
  return { stores: Number(row?.stores ?? 0), products: Number(row?.products ?? 0) };
}

/** Whether the account is a member now: paid, trialling, or given by hand. */
export async function isMember(env: Env, cfg: Config, ownerId: string): Promise<boolean> {
  if (!cfg.stripe.enabled) return true;
  const row = await first(env, 'SELECT photo_plan_active, member_until FROM users WHERE id = ?', ownerId);
  // a date (2027-01-31), compared as dates: the membership runs through that day
  return Boolean(row?.photo_plan_active) || (typeof row?.member_until === 'string' && row.member_until.slice(0, 10) >= new Date().toISOString().slice(0, 10));
}

/** The account's standing, with how much of each counted limit it has used. */
export async function standingFor(env: Env, cfg: Config, ownerId: string): Promise<Standing> {
  const member = await isMember(env, cfg, ownerId);
  const owned = await counts(env, ownerId);
  const limited = cfg.stripe.enabled && !member;
  return {
    member, limited: cfg.stripe.enabled,
    stores: { used: owned.stores, max: limited ? FREE_PLAN.stores : null },
    products: { used: owned.products, max: limited ? FREE_PLAN.products : null },
  };
}

/**
 * How many more of a counted limit an account may add — null where there is
 * no limit (a member's, or an instance that sells no memberships).
 */
export async function roomFor(env: Env, cfg: Config, ownerId: string, what: 'stores' | 'products'): Promise<number | null> {
  if (await isMember(env, cfg, ownerId)) return null;
  return Math.max(0, FREE_PLAN[what] - (await counts(env, ownerId))[what]);
}

/**
 * The 402 that says a limit is met. The answer carries `upgrade: true`, which
 * the page reads as "show the plans".
 */
export function limitMet(c: Context, what: Feature, extra: Record<string, unknown> = {}): Response {
  return fail(c, 402, WORDS[what], { upgrade: true, limit: what, ...extra });
}

/** The answer for an owner whose plan does not include `what` — or null when it does. */
export async function memberOnly(c: Context, env: Env, cfg: Config, ownerId: string, what: Feature): Promise<Response | null> {
  if (await isMember(env, cfg, ownerId)) return null;
  return limitMet(c, what);
}
