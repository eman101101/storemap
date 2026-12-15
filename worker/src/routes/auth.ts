/** Auth routes (Hanko sign-in, session, the membership). */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv, Env, MembershipInterval } from '../config';
import { providersConfigured } from '../config';
import { verifyOidcToken } from '../crypto';
import { json, rateLimit, badRequest, fail } from '../http';
import { issueSession, clearSession, endSession, upsertUser, currentUser, requireAuth, type UserRow } from '../session';
import { getCookie } from 'hono/cookie';
import { createMembershipCheckout, confirmMembershipCheckout, setMembershipCancellation, createPortalSession, membershipStatus, PlanError } from '../stripe';
import { FREE_PHOTO_BYTES } from '../photos';
import { standingFor } from '../membership';

const app = new Hono<AppEnv>();

const hankoLimiter = rateLimit({ binding: 'RL_SIGNIN', windowMs: 60_000, max: 60 });

/* ---------------- Hanko ---------------- */

/** Hostname of a URL, tolerating scheme-less input. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  }
}

/**
 * The <hanko-auth> widget writes its session JWT to a JavaScript-readable
 * `hanko` cookie (its default). The browser then POSTs here with that cookie
 * attached; the token is verified against the tenant's JWKS (RS256, aud = the
 * App URL or its bare host — Hanko's WebAuthn RP ID — iss optional, email
 * nested as { address, is_verified }) and exchanged for an app session. The
 * token may also travel in the body, for widgets configured to keep it in
 * sessionStorage instead.
 */
app.post('/hanko', hankoLimiter, async (c) => {
  const env = c.env;
  const cfg = c.get('config');
  if (!providersConfigured(cfg).hanko) return fail(c, 403, 'Hanko sign-in is not configured on this server.');
  const body = await c.req.json().catch(() => ({}) as { token?: string });
  const token = getCookie(c, 'hanko') || String(body?.token || '');
  if (!token) return badRequest(c, 'No sign-in token was provided.');
  try {
    const claims = await verifyOidcToken(token, {
      jwksUrl: `${cfg.hanko.apiUrl}/.well-known/jwks.json`,
      // aud is the bare WebAuthn RP ID (e.g. "item.place") unless the tenant
      // configures Session.Audience, and iss is omitted without a configured
      // session issuer — accept both forms; the JWKS signature is the real gate
      issuer: [cfg.hanko.apiUrl, hostOf(cfg.hanko.apiUrl)],
      audience: [cfg.hanko.appUrl, hostOf(cfg.hanko.appUrl)],
      issuerOptional: true,
    });
    const email = String(claims.email?.address || '').toLowerCase();
    if (!claims.sub || !email || !claims.email.is_verified) throw new Error('no verified email');
    const user = await upsertUser(env, {
      provider: 'hanko',
      sub: claims.sub,
      email,
      name: String(claims.username || email.split('@')[0]).slice(0, 100),
      avatarUrl: '',
    });
    await issueSession(c, env, user.id);
    return json(c, 200, { user: { id: user.id, email: user.email, name: user.name } });
  } catch (err) {
    console.error('Hanko sign-in failed:', (err as Error).message);
    return fail(c, 401, 'Sign-in could not be verified. Please try again.');
  }
});

/* ---------------- Session info ---------------- */

app.get('/me', async (c) => {
  const u = await currentUser(c, c.env);
  const cfg = c.get('config');
  return json(c, 200, {
    user: u ? {
      id: u.id, email: u.email, name: u.name, avatar_url: u.avatar_url, provider: u.provider,
      photo_bytes_used: u.photo_bytes_used ?? 0,
      photo_bytes_quota: u.photo_bytes_quota ?? FREE_PHOTO_BYTES,
      // the plan the account is on, and how much of the free plan's limits it has used
      membership: { ...membershipStatus(u), ...(await standingFor(c.env, cfg, u.id)) },
    } : null,
    providers: providersConfigured(cfg),
  });
});

/* ---------------- The membership ---------------- */

const planLimiter = rateLimit({ binding: 'RL_STRICT', windowMs: 60_000, max: 20 });

/**
 * The answer when a plan call throws. What the call says of this request or
 * account is the browser's to know (a PlanError carries its status: another
 * account's checkout, a payment not completed…). A call that failed is not:
 * its detail goes to the operator's log, and the browser is told `again`.
 */
function planFailure(c: Context, what: string, err: unknown, again: string): Response {
  if (err instanceof PlanError) return fail(c, err.status, err.message);
  console.error(`Membership ${what} failed:`, (err as Error).message);
  return fail(c, 502, again);
}

const intervalOf = (v: unknown): MembershipInterval | null => (v === 'year' || v === 'month' ? v : null);

/** Start the subscription: the Stripe Checkout URL to send the browser to. An
 *  account's first checkout is its free trial — no card — unless it says to
 *  skip it. `interval` is how the member will pay: a year (the default) or a
 *  month. `requestKey` names this one attempt for the browser: sent again
 *  after a lost answer, it is answered with the link already made. */
app.post('/plan/checkout', planLimiter, requireAuth, async (c) => {
  const env = c.env as Env;
  const cfg = c.get('config');
  if (!cfg.stripe.enabled) return badRequest(c, 'The membership is not for sale on this instance');
  const u = c.get('user') as UserRow;
  if (u.photo_plan_active) return fail(c, 409, 'This account is already a member', { membership: membershipStatus(u) });
  const body = await c.req.json().catch(() => ({}) as { interval?: unknown; skipTrial?: unknown; returnPath?: unknown; requestKey?: unknown });
  const interval = intervalOf(body?.interval) ?? 'year';
  try {
    const session = await createMembershipCheckout(env, cfg.publicBaseUrl, {
      user: u,
      interval,
      trial: body?.skipTrial !== true && !u.membership_trial_used_at,
      returnPath: body?.returnPath,
      requestKey: body?.requestKey,
    });
    return json(c, 200, { url: session.url, sessionId: session.id });
  } catch (err) {
    // a misconfigured Price lands here too — the detail is for the operator's log
    return planFailure(c, 'checkout', err, 'Checkout could not be started. Please try again in a moment.');
  }
});

/** The browser is back from Stripe: confirm the session and turn the membership
 *  on. The session id in the request says which checkout it is; that the
 *  signed-in account is the one it was made for is checked here, against our
 *  own record of it. */
app.post('/plan/confirm', planLimiter, requireAuth, async (c) => {
  const env = c.env as Env;
  const cfg = c.get('config');
  if (!cfg.stripe.enabled) return badRequest(c, 'The membership is not for sale on this instance');
  const u = c.get('user') as UserRow;
  const body = await c.req.json().catch(() => ({}) as { sessionId?: unknown });
  const sessionId = String(body?.sessionId || '').trim();
  if (!sessionId) return badRequest(c, 'sessionId is required');
  try {
    const membership = await confirmMembershipCheckout(env, u.id, sessionId);
    return json(c, 200, { ok: true, membership });
  } catch (err) {
    return planFailure(c, 'confirm', err, 'Could not confirm the subscription just now. Please try again in a moment.');
  }
});

/** Cancel at the end of the period already paid for (or of the trial). Nothing is deleted. */
app.post('/plan/cancel', planLimiter, requireAuth, async (c) => {
  const u = c.get('user') as UserRow;
  if (!u.photo_plan_active) return fail(c, 409, 'This account is not a member');
  const body = await c.req.json().catch(() => ({}) as { requestKey?: unknown });
  try {
    const membership = await setMembershipCancellation(c.env, u, true, { requestKey: body?.requestKey });
    return json(c, 200, { ok: true, membership });
  } catch (err) {
    return planFailure(c, 'cancel', err, 'Could not cancel just now. Please try again.');
  }
});

/** Take a cancellation back. */
app.post('/plan/resume', planLimiter, requireAuth, async (c) => {
  const u = c.get('user') as UserRow;
  if (!u.photo_plan_active) return fail(c, 409, 'This account is not a member');
  const body = await c.req.json().catch(() => ({}) as { requestKey?: unknown });
  try {
    const membership = await setMembershipCancellation(c.env as Env, u, false, { requestKey: body?.requestKey });
    return json(c, 200, { ok: true, membership });
  } catch (err) {
    return planFailure(c, 'resume', err, 'Could not update just now. Please try again.');
  }
});

/** Stripe's Customer Portal — change card, see invoices — for an account on
 *  the plan. The link is short-lived, so it is made afresh on every click. */
app.post('/plan/portal', planLimiter, requireAuth, async (c) => {
  const env = c.env as Env;
  const cfg = c.get('config');
  if (!cfg.stripe.enabled) return badRequest(c, 'The membership is not for sale on this instance');
  const u = c.get('user') as UserRow;
  // never through Checkout: there is no Stripe customer for a portal to open on
  if (!u.stripe_customer_id) return fail(c, 409, 'This account has no billing history');
  const body = await c.req.json().catch(() => ({}) as { returnPath?: unknown; requestKey?: unknown });
  try {
    const session = await createPortalSession(env, cfg.publicBaseUrl, { user: u, returnPath: body?.returnPath, requestKey: body?.requestKey });
    return json(c, 200, { url: session.url });
  } catch (err) {
    const detail = (err as Error).message;
    // Stripe turns the portal down until it is activated and configured in its
    // dashboard — a setting, not code, and separate for test mode and live mode
    const fix = /portal/i.test(detail)
      ? ' — activate and configure the Customer Portal at https://dashboard.stripe.com/settings/billing/portal (in the mode this key is for); no redeploy is needed'
      : '';
    console.error(`Membership portal failed: ${detail}${fix}`);
    return fail(c, 502, 'Could not open the payment pages just now. Please try again in a moment.');
  }
});

/** Log out: deletes this session's row, so its cookie stops working at once.
 *  `{ everywhere: true }` ends every session of the account. */
app.post('/logout', async (c) => {
  const body = await c.req.json().catch(() => ({}) as { everywhere?: unknown });
  await endSession(c, c.env, body?.everywhere === true);
  clearSession(c);
  return json(c, 200, { ok: true });
});

export default app;
