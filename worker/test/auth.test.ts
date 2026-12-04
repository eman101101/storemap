import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import authRoutes from '../src/routes/auth';
import { makeConfig, type Env } from '../src/config';

/**
 * Sign-in is Hanko only. The dev and demo logins earlier builds mounted behind
 * ENABLE_DEV_LOGIN are gone — not switched off — and no flag for them reaches
 * the browser. Mirrors the "no built-in local login" test in
 * backend/test/api.test.mjs.
 */
function authApp(env: Record<string, string> = {}) {
  const app = new Hono<any>();
  app.use('*', async (c, next) => {
    c.set('config', makeConfig(env as unknown as Env, 'http://map.example'));
    await next();
  });
  app.route('/api/auth', authRoutes);
  return app;
}

const request = (app: Hono<any>, path: string, init: RequestInit = {}) =>
  app.request(`http://map.example${path}`, init, {} as Env, {} as ExecutionContext);

describe('auth routes (Worker)', () => {
  it('has no local login: the removed routes answer 404, whatever the env says', async () => {
    const app = authApp({ ENABLE_DEV_LOGIN: 'true', DEMO_LOGIN_EMAIL: 'demo@example.com' });
    for (const route of ['dev-login', 'demo-login']) {
      const res = await request(app, `/api/auth/${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'anyone@example.com' }),
      });
      expect(res.status, route).toBe(404);
      expect(res.headers.get('set-cookie'), route).toBeNull();
    }
  });

  it('/me lists the providers without a dev or Turnstile flag', async () => {
    const res = await request(authApp(), '/api/auth/me');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { providers: Record<string, unknown>; user: unknown };
    expect(Object.keys(body.providers).sort()).toEqual(['hanko', 'hankoApiUrl', 'stripe', 'stripeCentsPer200Mb']);
    expect(body.user).toBeNull();
  });
});
