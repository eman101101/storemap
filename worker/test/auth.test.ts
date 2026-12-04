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

  it('/me tells the browser which sign-in to show, and whether the Photo plan is for sale here', async () => {
    const res = await request(authApp(), '/api/auth/me');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { providers: Record<string, unknown>; user: unknown };
    expect(Object.keys(body.providers).sort()).toEqual(['hanko', 'hankoApiUrl', 'photoPlan']);
    expect(body.providers.photoPlan).toEqual({ available: false, priceCents: 200, gb: 10 });
    expect(body.user).toBeNull();

    // the plan is for sale only with both the key and the plan's Price
    const half = await request(authApp({ STRIPE_SECRET_KEY: 'sk_test_x' }), '/api/auth/me');
    expect(((await half.json()) as any).providers.photoPlan.available).toBe(false);
    const whole = await request(authApp({ STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_PHOTO_PRICE_ID: 'price_photo' }), '/api/auth/me');
    expect(((await whole.json()) as any).providers.photoPlan.available).toBe(true);
  });
});
