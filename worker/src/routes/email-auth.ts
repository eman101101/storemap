/**
 * Email-and-password sign-in (emailauth.ts): sign up, sign in, and the links
 * that confirm an address or set a password. None of it is here unless
 * SIGNIN_PROVIDER names it — the guard below answers 404 for everything under
 * /api/auth/email, so the browser finds nothing to call. Named without
 * Resend's key, it answers 503: nothing could be confirmed.
 *
 * Who has an account is not said. A sign-up and a request for a link answer
 * the same whether or not the address is known, a wrong password is the same
 * answer as an unknown one, and a sign-in for an address without an account
 * does the work of a real one, so that it takes no less time.
 */
import { Hono, type Context } from 'hono';
import type { AppEnv, Config, Env } from '../config';
import { json, jsonBody, rateLimit, badRequest, fail, notFound } from '../http';
import { issueSession } from '../session';
import { first, run, runMeta } from '../db';
import { newId } from '../util';
import {
  hashPassword, issueLink, iterationsOf, resetMail, sendMail, standInHash, takeBack, takeLink, verifyMail, verifyPassword,
  type LinkPurpose, type Mail,
} from '../emailauth';

const app = new Hono<AppEnv>();

const strictLimiter = rateLimit({ binding: 'RL_STRICT', windowMs: 60_000, max: 20 });
const signinLimiter = rateLimit({ binding: 'RL_SIGNIN', windowMs: 60_000, max: 60 });

/** Not this instance's sign-in: nothing here answers. */
app.use('*', async (c, next) => {
  const { on, ready } = c.get('config').emailAuth;
  if (!on) return notFound(c);
  if (!ready) return fail(c, 503, 'Email sign-in is not configured on this server.');
  await next();
});

const EMAIL_MAX = 254;
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 200;

/** An address as it is kept and looked up: trimmed and lower-case. */
function readEmail(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  return s.length <= EMAIL_MAX && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
}

/** A password of 8 to 200 characters, with no control character in it — none of those is a password's to hold. */
function readPassword(v: unknown): string | null {
  if (typeof v !== 'string' || v.length < PASSWORD_MIN || v.length > PASSWORD_MAX) return null;
  for (let i = 0; i < v.length; i++) {
    const code = v.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null;
  }
  return v;
}

function readToken(v: unknown): string {
  return typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : '';
}

/** An account as the password sign-in sees it: its password columns beside its name. */
interface Account {
  id: string;
  email: string;
  name: string;
  password_hash: string | null;
  email_verified_at: string | null;
  signin_failed_count: number;
  signin_failed_at: number | null;
}

const accountByEmail = async (env: Env, email: string): Promise<Account | null> =>
  (await first(
    env,
    'SELECT id, email, name, password_hash, email_verified_at, signin_failed_count, signin_failed_at FROM users WHERE email = ?',
    email
  )) as Account | null;

/** The page a link opens, with the token that is the link. */
const linkTo = (cfg: Config, page: 'verify' | 'reset', token: string): string =>
  `${cfg.publicBaseUrl}/${page}?token=${encodeURIComponent(token)}`;

/** Sends a mail; false when it did not go. What Resend said goes to the log — never the key it was asked with. */
async function send(env: Env, cfg: Config, mail: Mail): Promise<boolean> {
  try {
    await sendMail(env, cfg, mail);
    return true;
  } catch (err) {
    console.error('Email sign-in: a mail was not sent:', (err as Error).message);
    return false;
  }
}

/**
 * The link an account is sent when one is due: the confirming one while its
 * address is unconfirmed and its password is set, otherwise the one that sets
 * a password — it confirms the address too. Whether the mail went, or null
 * when one was sent less than a minute ago (that one is still on its way). A
 * link whose mail did not go is taken back, so that it neither stands nor
 * holds the next asking back.
 */
async function sendLink(env: Env, cfg: Config, account: Pick<Account, 'id' | 'email' | 'password_hash' | 'email_verified_at'>): Promise<boolean | null> {
  const purpose: LinkPurpose = account.password_hash && !account.email_verified_at ? 'verify' : 'reset';
  const token = await issueLink(env, account.id, purpose);
  if (!token) return null;
  const link = linkTo(cfg, purpose, token);
  const went = await send(env, cfg, purpose === 'verify' ? verifyMail(cfg, account.email, link) : resetMail(cfg, account.email, link));
  if (!went) await takeBack(env, token);
  return went;
}

async function signedIn(c: Context<AppEnv>, env: Env, userId: string): Promise<Response> {
  const u = (await first(env, 'SELECT id, email, name FROM users WHERE id = ?', userId)) as { id: string; email: string; name: string } | null;
  // an account that is gone took its links with it (migrate.ts 033)
  if (!u) return notFound(c);
  await issueSession(c, env, u.id);
  return json(c, 200, { user: { id: u.id, email: u.email, name: u.name } });
}

/* ---------------- Sign up ---------------- */

/** A new account: unconfirmed until the link sent to it is opened — until
 *  then its password opens nothing. An address that already has an account
 *  gets the same answer, and no password stored: what goes to it is the way
 *  to set one, for whoever reads the mail. */
app.post('/signup', strictLimiter, async (c) => {
  const env = c.env;
  const cfg = c.get('config');
  const body = await jsonBody(c);
  const email = readEmail(body.email);
  if (!email) return badRequest(c, 'Enter an email address.');
  const password = readPassword(body.password);
  if (!password) return badRequest(c, 'A password needs at least 8 characters.');

  const existing = await accountByEmail(env, email);
  if (existing) {
    // the same work as a new account's, so that the time this takes says nothing
    await hashPassword(password, cfg.emailAuth.iterations);
    return json(c, 200, { ok: true, sent: (await sendLink(env, cfg, existing)) === true });
  }

  const id = newId();
  const made = await runMeta(
    env,
    `INSERT INTO users (id, email, name, avatar_url, provider, provider_sub, password_hash, password_set_at)
     VALUES (?, ?, ?, '', 'email', ?, ?, ?)
     ON CONFLICT(email) DO NOTHING`,
    id, email, email.split('@')[0].slice(0, 100), id, await hashPassword(password, cfg.emailAuth.iterations), new Date().toISOString()
  );
  if (made.changes === 1) return json(c, 200, { ok: true, sent: (await sendLink(env, cfg, { id, email, password_hash: 'set', email_verified_at: null })) === true });
  // two sign-ups at once with one address: the other one's account is the one that stands
  return json(c, 200, { ok: true, sent: (await sendLink(env, cfg, (await accountByEmail(env, email))!)) === true });
});

/* ---------------- Sign in ---------------- */

const WRONG = 'Email or password is not right.';

/** Ten wrong passwords in a quarter of an hour lock the password for the rest
 *  of that while — counted from the first of them, and ended by the link that
 *  sets a new one. */
const MAX_FAILURES = 10;
const FAILURE_WINDOW = 15 * 60;

const lockedOut = (u: Account): boolean =>
  u.signin_failed_count >= MAX_FAILURES && u.signin_failed_at !== null && Math.floor(Date.now() / 1000) - u.signin_failed_at < FAILURE_WINDOW;

async function countFailure(env: Env, id: string): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const since = now - FAILURE_WINDOW;
  await run(
    env,
    `UPDATE users SET signin_failed_count = CASE WHEN signin_failed_at > ? THEN signin_failed_count + 1 ELSE 1 END,
       signin_failed_at = CASE WHEN signin_failed_at > ? THEN signin_failed_at ELSE ? END
     WHERE id = ?`,
    since, since, now, id
  );
}

app.post('/signin', signinLimiter, async (c) => {
  const env = c.env;
  const cfg = c.get('config');
  const body = await jsonBody(c);
  const email = readEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!email || !password) return fail(c, 401, WRONG);

  const u = await accountByEmail(env, email);
  // an address without an account, or an account without a password, is checked against a hash nobody knows — the same work
  const checked = await verifyPassword(password, u?.password_hash || (await standInHash(cfg.emailAuth.iterations)));
  // and while the password is locked it counts as wrong, whatever it is
  const right = checked && u !== null && !lockedOut(u);
  if (!u || !right) {
    if (u?.password_hash) await countFailure(env, u.id);
    return fail(c, 401, WRONG);
  }
  if (!u.email_verified_at) {
    // the password is right, so this is the account's own — who may be told what is not done yet
    return fail(c, 403, 'This email hasn’t been confirmed yet. Open the link we sent you.');
  }
  await run(env, 'UPDATE users SET signin_failed_count = 0, signin_failed_at = NULL WHERE id = ?', u.id);
  // a hash made at less work than is asked for now is made again at this work
  if (iterationsOf(u.password_hash!) < cfg.emailAuth.iterations) {
    await run(env, 'UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(password, cfg.emailAuth.iterations), u.id);
  }
  return signedIn(c, env, u.id);
});

/* ---------------- The links ---------------- */

/** A link, asked for. The answer is the same for an address with no account — and nothing is sent to it. */
app.post('/link', strictLimiter, async (c) => {
  const env = c.env;
  const cfg = c.get('config');
  const email = readEmail((await jsonBody(c)).email);
  if (!email) return badRequest(c, 'Enter an email address.');
  const u = await accountByEmail(env, email);
  if (u) await sendLink(env, cfg, u);
  return json(c, 200, { ok: true });
});

/** The confirming link, opened: the address is the account's from here on, and the browser is signed in. */
app.post('/verify', strictLimiter, async (c) => {
  const env = c.env;
  const token = readToken((await jsonBody(c)).token);
  const userId = token ? await takeLink(env, token, 'verify') : null;
  if (!userId) return fail(c, 400, 'That link has expired or has been used. Ask for another one.');
  await run(env, 'UPDATE users SET email_verified_at = ? WHERE id = ?', new Date().toISOString(), userId);
  return signedIn(c, env, userId);
});

/** The password-setting link, opened with a new password. It ends every
 *  session the account had — the password is new because the old one is not
 *  to be trusted — and opens one. */
app.post('/reset', strictLimiter, async (c) => {
  const env = c.env;
  const cfg = c.get('config');
  const body = await jsonBody(c);
  // the password is judged first, so that one too short does not use the link up
  const password = readPassword(body.password);
  if (!password) return badRequest(c, 'A password needs at least 8 characters.');
  const token = readToken(body.token);
  const userId = token ? await takeLink(env, token, 'reset') : null;
  if (!userId) return fail(c, 400, 'That link has expired or has been used. Ask for another one.');
  const now = new Date().toISOString();
  await run(
    env,
    `UPDATE users SET password_hash = ?, password_set_at = ?, email_verified_at = COALESCE(email_verified_at, ?),
       signin_failed_count = 0, signin_failed_at = NULL
     WHERE id = ?`,
    await hashPassword(password, cfg.emailAuth.iterations), now, now, userId
  );
  await run(env, 'DELETE FROM sessions WHERE user_id = ?', userId);
  return signedIn(c, env, userId);
});

export default app;
