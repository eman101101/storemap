import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import authRoutes from '../src/routes/auth';
import { makeConfig, type Env } from '../src/config';

/**
 * Sign-in is Hanko only. The dev and demo logins earlier builds mounted behind
 * ENABLE_DEV_LOGIN are gone — not switched off — and no flag for them reaches
 * the browser. The integration suite covers the same promise over HTTP.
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

  it('/me tells the browser which sign-in to show, and whether the membership is for sale here', async () => {
    const res = await request(authApp(), '/api/auth/me');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { providers: Record<string, any>; user: unknown };
    expect(Object.keys(body.providers).sort()).toEqual(['hanko', 'hankoApiUrl', 'membership']);
    // where nothing is for sale there are no limits: every account has everything
    expect(body.providers.membership).toEqual({
      available: false, trialDays: 30, gb: 10, prices: { year: { priceCents: 2000 }, month: { priceCents: null } },
      free: { stores: 1, products: 500, limited: false },
    });
    expect(body.user).toBeNull();

    // the membership is for sale once the key is set — the free plan's limits
    // with it — and both intervals with it: the Prices to sell by are the
    // app's to make in Stripe, or the operator's where they name them
    const keyed = await request(authApp({ STRIPE_SECRET_KEY: 'sk_test_x' }), '/api/auth/me');
    expect(((await keyed.json()) as any).providers.membership).toMatchObject({
      available: true, prices: { year: { priceCents: 2000 }, month: { priceCents: 200 } }, free: { limited: true },
    });
  });
});
