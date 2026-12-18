/** Sessions + user upsert on D1. */
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Context, Next } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { AppEnv, Env } from './config';
import { signHs256, verifyHs256 } from './crypto';
import { first, run } from './db';
import { newId } from './util';

const COOKIE = 'st_session';

/**
 * The session cookie's attributes: readable by the server alone (HttpOnly),
 * sent on same-site navigations (SameSite=Lax), over TLS only (Secure — a
 * Worker sits behind a TLS-terminating edge), for the whole site.
 */
const COOKIE_OPTIONS = { path: '/', secure: true, httpOnly: true, sameSite: 'Lax' } as const;

export interface UserRow {
  id: string;
  email: string;
  name: string;
  avatar_url: string;
  provider: string;
  photo_bytes_used?: number;
  photo_bytes_quota?: number;
  photo_plan_active?: number;
  photo_plan_renews_at?: string;
  photo_plan_cancel_at?: string;
  stripe_customer_id?: string;
  stripe_subscription_id?: string;
  /** how the member pays ('year' | 'month'), when the trial ends, that the
   *  trial has been had, and a membership given by hand (migrate.ts 030) */
  membership_interval?: string;
  membership_trial_ends_at?: string;
  membership_trial_used_at?: string;
  member_until?: string;
  /** the subscription's state as Stripe last said it (migrate.ts 032; stripe.ts) */
  membership_status?: string;
  [key: string]: unknown;
}

/**
 * One sign-in = one row in `sessions`. The cookie token carries the row's id;
 * a request is signed in only while the row exists and has not expired, so
 * logging out (which deletes the row) ends the session for good — a copied
 * cookie stops working with it.
 */
export async function issueSessionToken(env: Env, secret: string, userId: string, days = 30): Promise<string> {
  const sid = newId();
  const now = Math.floor(Date.now() / 1000);
  const exp = now + days * 86400;
  await run(env, 'INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', sid, userId, now, exp);
  return signHs256({ sub: userId, sid, iat: now, exp }, secret);
}

export async function issueSession(c: Context<AppEnv>, env: Env, userId: string): Promise<void> {
  const cfg = c.get('config');
  const token = await issueSessionToken(env, cfg.sessionSecret, userId, cfg.sessionDays);
  setCookie(c, COOKIE, token, { ...COOKIE_OPTIONS, maxAge: cfg.sessionDays * 86400 });
}

/** Delete the session behind this request's cookie — or all of the user's. */
export async function endSession(c: Context<AppEnv>, env: Env, everywhere = false): Promise<void> {
  const token = getCookie(c, COOKIE);
  if (!token) return;
  try {
    const payload = await verifyHs256(token, c.get('config').sessionSecret);
    if (!payload.sub || !payload.sid) return;
    await run(
      env,
      everywhere ? 'DELETE FROM sessions WHERE user_id = ?' : 'DELETE FROM sessions WHERE id = ? AND user_id = ?',
      ...(everywhere ? [payload.sub] : [payload.sid, payload.sub])
    );
  } catch {
    /* not a valid session — nothing to end */
  }
}

/** Hourly: drop rows that have expired. */
export async function pruneSessions(env: Env): Promise<void> {
  await run(env, 'DELETE FROM sessions WHERE expires_at < ?', Math.floor(Date.now() / 1000));
}

/** Log out: the cookie goes with the session row (Max-Age=0). */
export function clearSession(c: Context<AppEnv>): void {
  deleteCookie(c, COOKIE, COOKIE_OPTIONS);
}

export async function currentUser(c: Context<AppEnv>, env: Env): Promise<UserRow | null> {
  const token = getCookie(c, COOKIE);
  if (token) {
    try {
      const cfg = c.get('config');
      const payload = await verifyHs256(token, cfg.sessionSecret);
      if (payload.sub && payload.sid && payload.exp * 1000 >= Date.now()) {
        // one indexed lookup joins the session row to its user: no row, no user
        const user = await first(
          env,
          `SELECT u.id, u.email, u.name, u.avatar_url, u.provider, u.photo_bytes_used, u.photo_bytes_quota,
                  u.photo_plan_active, u.photo_plan_renews_at, u.photo_plan_cancel_at, u.stripe_customer_id, u.stripe_subscription_id,
                  u.membership_interval, u.membership_trial_ends_at, u.membership_trial_used_at, u.member_until, u.membership_status
             FROM sessions s JOIN users u ON u.id = s.user_id
            WHERE s.id = ? AND s.user_id = ? AND s.expires_at > ?`,
          payload.sid, payload.sub, Math.floor(Date.now() / 1000)
        );
        if (user) return user as UserRow;
      }
    } catch {
      /* bad/Expired cookie — fall through to Cloudflare Access */
    }
  }
  // Cloudflare Access: the edge verified the visitor and injected a signed
  // assertion; map its email to a user (no-op unless ACCESS_TEAM_DOMAIN is set).
  const { userFromAccess } = await import('./access');
  return userFromAccess(c, env);
}

/** Hono middleware: resolves c.get('user') for every /api request. */
export async function attachUser(c: Context<AppEnv>, next: Next): Promise<void> {
  c.set('user', await currentUser(c, c.env));
  await next();
}

/**
 * Hono middleware: answers 401 unless the request is signed in. A router that
 * puts it in front of its routes is typed AuthedEnv, so its handlers read
 * `user` as a UserRow rather than checking for null again.
 */
export async function requireAuth<E extends AppEnv>(c: Context<E>, next: Next): Promise<void> {
  if (!c.get('user')) throw new HTTPException(401, { message: 'Authentication required' });
  await next();
}

/** Upsert a user from an OIDC identity claim set. */
export async function upsertUser(env: Env, { provider, sub, email, name, avatarUrl }: {
  provider: string;
  sub: string;
  email: string;
  name: string;
  avatarUrl: string;
}): Promise<UserRow> {
  const existing = await first(env, 'SELECT * FROM users WHERE provider = ? AND provider_sub = ?', provider, sub);
  if (existing) {
    await run(
      env,
      'UPDATE users SET email = ?, name = ?, avatar_url = ? WHERE id = ?',
      email || existing.email,
      name ?? existing.name,
      avatarUrl ?? existing.avatar_url,
      existing.id
    );
    return (await first(env, 'SELECT * FROM users WHERE id = ?', existing.id)) as UserRow;
  }
  const byEmail = await first(env, 'SELECT * FROM users WHERE email = ?', email);
  if (byEmail) {
    // Same human, new provider — link the identity instead of creating a dupe.
    // A password typed at a sign-up this address never confirmed (emailauth.ts)
    // goes with it: the account is now the one this provider has just proved.
    await run(
      env,
      `UPDATE users SET provider = ?, provider_sub = ?, name = COALESCE(NULLIF(?, ''), name),
       avatar_url = COALESCE(NULLIF(?, ''), avatar_url),
       password_hash = CASE WHEN email_verified_at IS NULL THEN NULL ELSE password_hash END,
       password_set_at = CASE WHEN email_verified_at IS NULL THEN NULL ELSE password_set_at END
       WHERE id = ?`,
      provider, sub, name ?? '', avatarUrl ?? '', byEmail.id
    );
    return (await first(env, 'SELECT * FROM users WHERE id = ?', byEmail.id)) as UserRow;
  }
  const id = newId();
  await run(
    env,
    'INSERT INTO users (id, email, name, avatar_url, provider, provider_sub) VALUES (?, ?, ?, ?, ?, ?)',
    id, email, name ?? '', avatarUrl ?? '', provider, sub
  );
  return (await first(env, 'SELECT * FROM users WHERE id = ?', id)) as UserRow;
}
