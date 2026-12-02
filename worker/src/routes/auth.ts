/** Auth routes (Hanko sign-in, dev/demo login, session). */
import { Hono } from 'hono';
import type { AppEnv, Env } from '../config';
import { providersConfigured } from '../config';
import { verifyOidcToken } from '../crypto';
import { first } from '../db';
import { issueSession, clearSession, upsertUser, currentUser } from '../session';
import { parseCookies } from '../cookies';
import { json, rateLimit } from '../http';

const app = new Hono<AppEnv>();

const loginLimiter = rateLimit({ windowMs: 60_000, max: 30 });
// separate budget: the exchange is a POST from a visitor Hanko already
// authenticated, and it must not compete with the dev/demo login budget
const hankoLimiter = rateLimit({ windowMs: 60_000, max: 60 });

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
  const env = c.env as Env;
  const cfg = c.get('config');
  if (!providersConfigured(cfg).hanko) return json(c, 403, { error: 'Hanko sign-in is not configured on this server.' });
  const body = await c.req.json().catch(() => ({}) as { token?: string });
  const token = parseCookies(c).hanko || String(body?.token || '');
  if (!token) return json(c, 400, { error: 'No sign-in token was provided.' });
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
    return json(c, 401, { error: 'Sign-in could not be verified. Please try again.' });
  }
});

/* ---------------- Dev/demo login ---------------- */

app.post('/dev-login', loginLimiter, async (c) => {
  const env = c.env as Env;
  const cfg = c.get('config');
  if (!providersConfigured(cfg).dev) return json(c, 403, { error: 'Dev login is disabled.' });
  const body = await c.req.json().catch(() => ({}));
  const email = String(body?.email || 'owner@example.com').toLowerCase().slice(0, 200);
  const name = String(body?.name || email.split('@')[0]).slice(0, 100);
  // Dev login accepts any email by design — but never one that already
  // belongs to a Hanko account (that would hand the keys over). dev + legacy
  // email-code accounts are both passwordless email identities — either may enter.
  const existing = await first(env, 'SELECT provider FROM users WHERE email = ?', email);
  if (existing && existing.provider !== 'dev' && existing.provider !== 'email') {
    return json(c, 403, { error: 'This email belongs to an existing account — sign in with its original provider.' });
  }
  const user = await upsertUser(env, { provider: 'dev', sub: email, email, name, avatarUrl: '' });
  await issueSession(c, env, user.id);
  return json(c, 200, { user: { id: user.id, email: user.email, name: user.name } });
});

app.post('/demo-login', loginLimiter, async (c) => {
  const env = c.env as Env;
  const cfg = c.get('config');
  if (!providersConfigured(cfg).dev) return json(c, 403, { error: 'Demo login is disabled.' });
  const email = cfg.demoLoginEmail;
  const user = await upsertUser(env, { provider: 'dev', sub: email, email, name: 'Demo Map Owner', avatarUrl: '' });
  await issueSession(c, env, user.id);
  return json(c, 200, { user: { id: user.id, email: user.email, name: user.name } });
});

/* ---------------- Session info ---------------- */

app.get('/me', async (c) => {
  const u = await currentUser(c, c.env);
  return json(c, 200, {
    user: u ? {
      id: u.id, email: u.email, name: u.name, avatar_url: u.avatar_url, provider: u.provider,
      photo_bytes_used: (u as Record<string, unknown>).photo_bytes_used ?? 0,
      photo_bytes_quota: (u as Record<string, unknown>).photo_bytes_quota ?? 209715200,
    } : null,
    providers: providersConfigured(c.get('config')),
    selfHosted: c.get('config').selfHosted,
  });
});

/** Pay-as-you-go photo storage — like filling up a car: pick an amount, it
 *  lands on the account. Charged by the SIZE of the images stored (MB used),
 *  tracked against the free quota (≈ 1000 photos at ~200 KB = 200 MB) at the
 *  underlying Cloudflare R2 cost ($0.015/GB·mo + ops). Billing itself is not
 *  wired (self-host reality); hosted installs hook their PSP here. */
const MB = 1048576;

app.post('/storage', rateLimit({ windowMs: 60_000, max: 20 }), async (c) => {
  const u = await currentUser(c, c.env);
  if (!u) return json(c, 401, { error: 'Authentication required' });
  const body = await c.req.json<{ mb?: number }>().catch(() => ({}) as { mb?: number });
  const mb = Math.round(Number(body?.mb ?? 0));
  if (!Number.isFinite(mb) || mb < 10 || mb > 10240) return json(c, 400, { error: 'Amount must be 10–10240 MB' });
  await c.env.DB.prepare('UPDATE users SET photo_bytes_quota = photo_bytes_quota + ? WHERE id = ?').bind(mb * MB, u.id).run();
  const row = await first(c.env, 'SELECT photo_bytes_used, photo_bytes_quota FROM users WHERE id = ?', u.id) as { photo_bytes_used?: number; photo_bytes_quota?: number } | null;
  return json(c, 200, { photo_bytes_used: row?.photo_bytes_used ?? 0, photo_bytes_quota: row?.photo_bytes_quota ?? 0, added: mb * MB });
});

app.post('/logout', (c) => {
  clearSession(c);
  return json(c, 200, { ok: true });
});

export default app;
