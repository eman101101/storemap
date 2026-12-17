/**
 * What an account may do. The free plan is for good, and it is nearly
 * everything: every store, every product, the whole team, the stock systems
 * and the feeds. The membership (stripe.ts) adds two things — room for
 * photos (photos.ts: 10 GB against the free plan's 200 MB) and the store's
 * analytics insights. This file is the second of them: the one gate.
 *
 * The gate is in force only where memberships are on sale (Stripe is
 * configured): an instance that cannot take a payment cannot ask anyone to
 * pay, so there the insights are everyone's, as everything was before the
 * membership existed. A membership can also be given by hand —
 * `users.member_until`, a date.
 */
import type { Context } from 'hono';
import type { Config, Env } from './config';
import { first } from './db';
import { fail } from './http';

/** Whether the account is a member now: paid, trialling, or given by hand. */
export async function isMember(env: Env, cfg: Config, ownerId: string): Promise<boolean> {
  if (!cfg.stripe.enabled) return true;
  const row = await first(env, 'SELECT photo_plan_active, member_until FROM users WHERE id = ?', ownerId);
  // a date (2027-01-31), compared as dates: the membership runs through that day
  return Boolean(row?.photo_plan_active) || (typeof row?.member_until === 'string' && row.member_until.slice(0, 10) >= new Date().toISOString().slice(0, 10));
}

/**
 * The 402 that answers a request for the analytics insights when the store's
 * owner is not a member — or null when the owner is, and the route goes on.
 * The answer carries `upgrade: true`, which the page reads as "show the plans".
 */
export async function analyticsLocked(c: Context, env: Env, cfg: Config, ownerId: string): Promise<Response | null> {
  if (await isMember(env, cfg, ownerId)) return null;
  return fail(c, 402, 'Store analytics insights are part of the membership. Join to see them.', { upgrade: true, limit: 'analytics' });
}
