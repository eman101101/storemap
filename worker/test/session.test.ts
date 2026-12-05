import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../src/config';
import { migrate } from '../src/migrate';
import { issueSession, clearSession, issueSessionToken, currentUser, endSession, pruneSessions } from '../src/session';
import { signHs256 } from '../src/crypto';
import { sqliteEnv, insertUser } from './helpers/d1';

const SECRET = 'unit-secret';

/** A tiny app around the session functions, as the auth routes use them: who is the caller, sign them in and out. */
function appFor(env: Env, sessionDays = 30) {
  const app = new Hono<any>();
  app.use('*', async (c, next) => {
    c.set('config', { sessionSecret: SECRET, sessionDays });
    await next();
  });
  app.get('/', async (c) => c.json({ userId: (await currentUser(c, env))?.id ?? null }));
  app.post('/login', async (c) => {
    await issueSession(c, env, 'u1');
    return c.json({ ok: true });
  });
  app.post('/logout', async (c) => {
    await endSession(c, env, c.req.query('everywhere') === '1');
    clearSession(c);
    return c.json({ ok: true });
  });
  return {
    /** What signing in or out tells the browser to keep: the Set-Cookie header, verbatim. */
    setCookie: async (path: 'login' | 'logout', token?: string) => {
      const res = await app.request(`http://x/${path}`, { method: 'POST', headers: token ? { cookie: `st_session=${token}` } : {} }, env as any, {} as any);
      return res.headers.get('set-cookie');
    },
    whoami: async (cookie?: string) => {
      const res = await app.request('http://x/', cookie ? { headers: { cookie } } : {}, env as any, {} as any);
      return ((await res.json()) as { userId: string | null }).userId;
    },
    logout: async (token: string, everywhere = false) => {
      await app.request(`http://x/logout${everywhere ? '?everywhere=1' : ''}`, { method: 'POST', headers: { cookie: `st_session=${token}` } }, env as any, {} as any);
    },
  };
}

async function fresh() {
  const { env, close } = sqliteEnv({ SESSION_SECRET: SECRET });
  await migrate(env);
  await insertUser(env, 'u1');
  await insertUser(env, 'u2');
  const sessions = async (userId = 'u1') =>
    (await env.DB.prepare('SELECT id, expires_at FROM sessions WHERE user_id = ? ORDER BY id').bind(userId).all()).results;
  return { env, close, sessions };
}

describe('sessions: one row per sign-in', () => {
  it('signs in the user of an existing session row, and nobody without one', async () => {
    const { env, close, sessions } = await fresh();
    const { whoami } = appFor(env);
    expect(await whoami()).toBeNull();
    const token = await issueSessionToken(env, SECRET, 'u1');
    expect(await sessions()).toHaveLength(1);
    expect(await whoami(`st_session=${token}`)).toBe('u1');
    expect(await whoami(`other=x; st_session=${token}`)).toBe('u1');
    // the same signature without the row is nothing — the row is the session
    await env.DB.prepare('DELETE FROM sessions').run();
    expect(await whoami(`st_session=${token}`)).toBeNull();
    close();
  });

  it('logging out ends that session for good, and only that one', async () => {
    const { env, close, sessions } = await fresh();
    const { whoami, logout } = appFor(env);
    const laptop = await issueSessionToken(env, SECRET, 'u1');
    const phone = await issueSessionToken(env, SECRET, 'u1');
    expect(await sessions()).toHaveLength(2);

    await logout(laptop);
    expect(await sessions()).toHaveLength(1);
    expect(await whoami(`st_session=${laptop}`)).toBeNull(); // a copied cookie dies with it
    expect(await whoami(`st_session=${phone}`)).toBe('u1');

    await logout(phone, true); // "sign out everywhere"
    expect(await sessions()).toHaveLength(0);
    close();
  });

  it('refuses a token from before sessions existed, a tampered one, and one signed with another key', async () => {
    const { env, close } = await fresh();
    const { whoami } = appFor(env);
    const legacy = await signHs256({ sub: 'u1', iat: 1, exp: 9_999_999_999 }, SECRET);
    expect(await whoami(`st_session=${legacy}`)).toBeNull();

    const good = await issueSessionToken(env, SECRET, 'u1');
    const [h, p, s] = good.split('.');
    const forged = `${h}.${Buffer.from(JSON.stringify({ sub: 'u2', sid: 'nope', iat: 1, exp: 9_999_999_999 })).toString('base64url')}.${s}`;
    expect(await whoami(`st_session=${forged}`)).toBeNull();
    expect(await whoami(`st_session=${h}.${p}.${s.slice(0, -2)}ab`)).toBeNull();
    expect(await whoami(`st_token=${good}`)).toBeNull(); // only its own cookie
    close();
  });

  it('an expired or deleted session is not signed in, and the hourly prune clears expired rows', async () => {
    const { env, close, sessions } = await fresh();
    const { whoami } = appFor(env);
    const live = await issueSessionToken(env, SECRET, 'u1');
    const stale = await issueSessionToken(env, SECRET, 'u1');
    await env.DB.prepare('UPDATE sessions SET expires_at = 1 WHERE id = ?').bind(JSON.parse(Buffer.from(stale.split('.')[1], 'base64url').toString()).sid).run();
    expect(await whoami(`st_session=${stale}`)).toBeNull();
    expect(await whoami(`st_token=${live}`)).toBeNull();
    expect(await whoami(`st_session=${live}`)).toBe('u1');

    await pruneSessions(env);
    expect(await sessions()).toHaveLength(1);
    close();
  });

  it('deleting a user takes their sessions with them', async () => {
    const { env, close } = await fresh();
    const { whoami } = appFor(env);
    const token = await issueSessionToken(env, SECRET, 'u2');
    expect(await whoami(`st_session=${token}`)).toBe('u2');
    await env.DB.prepare('DELETE FROM users WHERE id = ?').bind('u2').run();
    expect(await whoami(`st_session=${token}`)).toBeNull();
    close();
  });
});

/* ---- the cookie itself: the same attributes the hand-rolled one carried ---- */

/** A Set-Cookie header's attributes by lower-cased name; one without a value is ''. */
function attributes(header: string | null) {
  return Object.fromEntries(
    (header ?? '').split(';').slice(1).map((part) => {
      const [name, value = ''] = part.trim().split('=');
      return [name.toLowerCase(), value];
    })
  );
}
const EVERYWHERE = { path: '/', httponly: '', secure: '', samesite: 'Lax' };

describe('the session cookie', () => {
  it("is scoped to the whole site, lives the session's days, and no script can read it", async () => {
    const { env, close } = await fresh();
    const header = await appFor(env, 30).setCookie('login');
    expect(header).toMatch(/^st_session=[\w-]+\.[\w-]+\.[\w-]+; /); // the signed token, first
    expect(attributes(header)).toEqual({ ...EVERYWHERE, 'max-age': String(30 * 86400) });
    // the days are the configuration's
    expect(attributes(await appFor(env, 7).setCookie('login'))['max-age']).toBe(String(7 * 86400));
    close();
  });

  it('is taken back with the same attributes on the way out', async () => {
    const { env, close, sessions } = await fresh();
    const { setCookie } = appFor(env);
    const token = await issueSessionToken(env, SECRET, 'u1');
    const header = await setCookie('logout', token);
    expect(header).toMatch(/^st_session=; /);
    expect(attributes(header)).toEqual({ ...EVERYWHERE, 'max-age': '0' });
    expect(await sessions()).toHaveLength(0);
    close();
  });
});
