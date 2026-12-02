import { Router } from 'express';
import { config, providersConfigured } from '../config.js';
import { db } from '../db.js';
import { handler, sendJson, badRequest, parseCookies, rateLimit } from '../lib/http.js';
import { issueSession, clearSession, upsertUser, currentUser, requireAuth, devLoginAllowed } from '../auth/session.js';
import { hankoEnabled, identityFromToken } from '../auth/hanko.js';
import {
  stripeEnabled, createStorageCheckout, fetchCheckoutSession, creditStorageSession, MB_BYTES,
} from '../lib/stripe.js';

const router = Router();

const loginLimiter = rateLimit({ windowMs: 60_000, max: 30 });
// separate budget: the exchange is a POST from a visitor Hanko already
// authenticated, and it must not compete with the dev/demo login budget
const hankoLimiter = rateLimit({ windowMs: 60_000, max: 60 });

// ---- Hanko sign-in ----
// The <hanko-auth> widget writes its session JWT to a JavaScript-readable
// `hanko` cookie (its default). The browser then POSTs here with that cookie
// attached; the token is verified against the tenant's JWKS and exchanged for
// an app session. The token may also arrive in the body, for deployments that
// configure the widget to keep it in sessionStorage instead.
router.post('/hanko', hankoLimiter, handler(async (req, res) => {
  if (!hankoEnabled()) return sendJson(res, 403, { error: 'Hanko sign-in is not configured on this server.' });
  const token = parseCookies(req).hanko || String(req.body?.token || '');
  if (!token) return sendJson(res, 400, { error: 'No sign-in token was provided.' });
  let user;
  try {
    user = upsertUser(await identityFromToken(token));
  } catch (err) {
    console.error('Hanko sign-in failed:', err.message);
    return sendJson(res, 401, { error: 'Sign-in could not be verified. Please try again.' });
  }
  issueSession(res, user.id);
  sendJson(res, 200, { user: { id: user.id, email: user.email, name: user.name } });
}));

// ---- Dev/demo login (disabled in production unless ENABLE_DEV_LOGIN=true) ----
router.post('/dev-login', loginLimiter, handler(async (req, res) => {
  if (!providersConfigured().dev) return sendJson(res, 403, { error: 'Dev login is disabled.' });
  const email = String(req.body?.email || 'owner@example.com').toLowerCase().slice(0, 200);
  if (!devLoginAllowed(email)) {
    return sendJson(res, 403, { error: 'This email belongs to a Hanko account — sign in with Hanko.' });
  }
  const name = String(req.body?.name || email.split('@')[0]).slice(0, 100);
  const user = upsertUser({ provider: 'dev', sub: email, email, name, avatarUrl: '' });
  issueSession(res, user.id);
  sendJson(res, 200, { user: { id: user.id, email: user.email, name: user.name } });
}));

// ---- One-click demo login: the account that owns the seeded demo maps ----
// Same gate as dev-login (never available in production unless explicitly
// enabled), but no form: the login page links straight here so anyone can
// open and edit the demo/test maps without typing anything.
router.post('/demo-login', loginLimiter, handler(async (_req, res) => {
  if (!providersConfigured().dev) return sendJson(res, 403, { error: 'Demo login is disabled.' });
  const email = config.demoLoginEmail;
  if (!devLoginAllowed(email)) {
    return sendJson(res, 403, { error: 'This email belongs to a Hanko account — sign in with Hanko.' });
  }
  const user = upsertUser({ provider: 'dev', sub: email, email, name: 'Demo Map Owner', avatarUrl: '' });
  issueSession(res, user.id);
  sendJson(res, 200, { user: { id: user.id, email: user.email, name: user.name } });
}));

// ---- Session info ----
router.get('/me', (req, res) => {
  const u = currentUser(req);
  sendJson(res, 200, {
    user: u ? {
      id: u.id, email: u.email, name: u.name, avatar_url: u.avatar_url, provider: u.provider,
      photo_bytes_used: u.photo_bytes_used ?? 0,
      photo_bytes_quota: u.photo_bytes_quota ?? 209715200,
    } : null,
    providers: providersConfigured(),
  });
});

/** Pay-as-you-go photo storage — like filling up a car: pick an amount (200 MB
 *  packs by default), it lands on the account. Charged by the SIZE of the
 *  images stored (MB used), tracked against the free quota (≈ 1000 photos at
 *  ~200 KB = 200 MB) at a rate anchored near Cloudflare R2 ($0.015/GB·mo) and
 *  Stripe's $0.50 minimum charge. When STRIPE_SECRET_KEY is configured this
 *  opens a Stripe Checkout Session; self-hosts without Stripe keys top up free. */
router.post('/storage', requireAuth, handler(async (req, res) => {
  const mb = Math.round(Number(req.body?.mb ?? 0));
  if (!Number.isFinite(mb) || mb < 10 || mb > 10240) return badRequest(res, 'Amount must be 10–10240 MB');
  if (stripeEnabled()) {
    const session = await createStorageCheckout({
      user: req.user,
      mb,
      returnPath: req.body?.returnPath,
    });
    return sendJson(res, 200, {
      checkout: true,
      url: session.url,
      sessionId: session.id,
      mb,
      amount_cents: session.amount_cents,
    });
  }
  db.prepare('UPDATE users SET photo_bytes_quota = photo_bytes_quota + ? WHERE id = ?').run(mb * MB_BYTES, req.user.id);
  const row = db.prepare('SELECT photo_bytes_used, photo_bytes_quota FROM users WHERE id = ?').get(req.user.id);
  sendJson(res, 200, { photo_bytes_used: row.photo_bytes_used, photo_bytes_quota: row.photo_bytes_quota, added: mb * MB_BYTES });
}));

/** Called when the browser returns from Stripe Checkout (?storage=success&session_id=...).
 *  Fetches the session directly from Stripe and idempotently credits the quota
 *  (safe if the webhook already ran, and gives immediate feedback if not). */
router.post('/storage/confirm', requireAuth, handler(async (req, res) => {
  if (!stripeEnabled()) return badRequest(res, 'Stripe is not configured on this server');
  const sessionId = String(req.body?.sessionId || '').trim();
  if (!sessionId) return badRequest(res, 'sessionId is required');
  let session;
  try {
    session = await fetchCheckoutSession(sessionId);
  } catch (err) {
    return badRequest(res, err.message || 'Could not verify Stripe session');
  }
  const ownerId = String(session?.metadata?.user_id || session?.client_reference_id || '');
  if (ownerId !== String(req.user.id)) {
    return sendJson(res, 403, { error: 'Checkout session belongs to another account' });
  }
  const result = creditStorageSession(session);
  if (!result.credited && !result.alreadyCredited) {
    return badRequest(res, result.reason === 'unpaid' ? 'Payment has not completed yet' : 'Could not apply storage top-up');
  }
  sendJson(res, 200, {
    ok: true,
    alreadyCredited: Boolean(result.alreadyCredited),
    mb: result.mb,
    added: result.added,
    photo_bytes_used: result.photo_bytes_used,
    photo_bytes_quota: result.photo_bytes_quota,
  });
}));

router.post('/logout', (_req, res) => {
  clearSession(res);
  sendJson(res, 200, { ok: true });
});

export default router;
