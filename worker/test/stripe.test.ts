import { describe, it, expect } from 'vitest';
// @ts-expect-error — Node's crypto types are not in the worker's tsconfig; tests run under Node
import { createHmac } from 'node:crypto';
import {
  storagePriceCents, safeReturnPath, verifyStripeSignature, createStorageCheckout,
  creditStorageSession, handleStripeWebhookEvent, MB_BYTES,
} from '../src/stripe';
import { makeConfig, type Env } from '../src/config';
import { utf8 } from '../src/util';

const sign = (body: string, secret: string, ts = 1_700_000_000) =>
  `t=${ts},v1=${createHmac('sha256', secret).update(`${ts}.${body}`, 'utf8').digest('hex')}`;

/** Minimal in-memory fake D1 supporting users + webhook_events for creditStorageSession tests. */
function fakeEnv(quotaStart = 200 * MB_BYTES) {
  const users = new Map<string, { id: string; photo_bytes_used: number; photo_bytes_quota: number }>([
    ['u1', { id: 'u1', photo_bytes_used: 0, photo_bytes_quota: quotaStart }],
  ]);
  const events = new Set<string>();
  const DB = {
    prepare(sql: string) {
      return {
        bind(...params: any[]) {
          return {
            async first() {
              if (sql.includes('FROM users')) {
                const u = users.get(String(params[0]));
                return u ? { ...u } : null;
              }
              return null;
            },
            async run() {
              if (sql.includes('INSERT OR IGNORE INTO webhook_events')) {
                const id = String(params[0]);
                if (events.has(id)) return { meta: { changes: 0 } };
                events.add(id);
                return { meta: { changes: 1 } };
              }
              if (sql.includes('UPDATE users SET photo_bytes_quota')) {
                const [added, id] = params;
                const u = users.get(String(id));
                if (u) u.photo_bytes_quota += Number(added);
                return { meta: { changes: u ? 1 : 0 } };
              }
              return { meta: { changes: 0 } };
            },
          };
        },
      };
    },
  };
  return {
    env: {
      DB,
      STRIPE_SECRET_KEY: 'sk_test_worker',
      STRIPE_WEBHOOK_SECRET: 'whsec_worker',
    } as unknown as Env,
    users,
  };
}

describe('Stripe pay-as-you-go (Worker)', () => {
  it('computes 50¢ per 200 MB by default and enforces Stripe $0.50 floor', () => {
    expect(storagePriceCents(200, 50)).toBe(50);
    expect(storagePriceCents(400, 50)).toBe(100);
    expect(storagePriceCents(50, 50)).toBe(50);
    expect(storagePriceCents(200, 5)).toBe(50);
    expect(storagePriceCents(4000, 5)).toBe(100);
  });

  it('sanitizes return paths against open redirects', () => {
    expect(safeReturnPath('/dashboard?a=1')).toBe('/dashboard');
    expect(safeReturnPath('//evil.com')).toBe('/dashboard');
    expect(safeReturnPath('https://evil.com')).toBe('/dashboard');
  });

  it('verifies Stripe-Signature HMAC-SHA256 with replay window and secret rotation', async () => {
    const body = '{"id":"evt_1","type":"checkout.session.completed"}';
    const now = 1_700_000_000;
    const header = sign(body, 'whsec_worker', now);
    expect(await verifyStripeSignature(utf8(body), header, 'whsec_worker', now)).toBe(true);
    expect(await verifyStripeSignature(utf8(body), `t=${now},v1=${'a'.repeat(64)},${header.split(',')[1]}`, 'whsec_worker', now)).toBe(true);
    expect(await verifyStripeSignature(utf8(body + ' '), header, 'whsec_worker', now)).toBe(false);
    expect(await verifyStripeSignature(utf8(body), header, 'whsec_wrong', now)).toBe(false);
    expect(await verifyStripeSignature(utf8(body), header, 'whsec_worker', now + 400)).toBe(false);
  });

  it('builds a valid Stripe Checkout form body for 200 MB at $0.50', async () => {
    const { env } = fakeEnv();
    const cfg = makeConfig(env, 'https://item.place');
    let capturedBody = '';
    const res = await createStorageCheckout(env, cfg, {
      user: { id: 'u1', email: 'a@b.com' },
      mb: 200,
      returnPath: '/dashboard',
      fetchImpl: (async (_url: any, init: any) => {
        capturedBody = String(init?.body || '');
        return new Response(JSON.stringify({ id: 'cs_test_w1', url: 'https://checkout.stripe.com/pay/cs_test_w1' }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(res).toEqual({ id: 'cs_test_w1', url: 'https://checkout.stripe.com/pay/cs_test_w1', amount_cents: 50 });
    const params = new URLSearchParams(capturedBody);
    expect(params.get('line_items[0][price_data][unit_amount]')).toBe('50');
    expect(params.get('metadata[mb]')).toBe('200');
    expect(params.get('metadata[user_id]')).toBe('u1');
    expect(params.get('success_url')).toBe('https://item.place/dashboard?storage=success&session_id={CHECKOUT_SESSION_ID}');
  });

  it('credits a paid session exactly once across webhook + confirm', async () => {
    const { env, users } = fakeEnv(200 * MB_BYTES);
    const session = {
      id: 'cs_test_idem',
      payment_status: 'paid',
      metadata: { kind: 'photo_storage', user_id: 'u1', mb: '200' },
    };
    const r1 = await handleStripeWebhookEvent(env, { type: 'checkout.session.completed', data: { object: session } });
    expect(r1.credited).toBe(true);
    expect(users.get('u1')!.photo_bytes_quota).toBe(400 * MB_BYTES);

    const r2 = await creditStorageSession(env, session);
    expect(r2.alreadyCredited).toBe(true);
    expect(r2.added).toBe(0);
    expect(users.get('u1')!.photo_bytes_quota).toBe(400 * MB_BYTES);

    // unpaid session never credits
    const r3 = await creditStorageSession(env, { ...session, id: 'cs_test_unpaid', payment_status: 'unpaid' });
    expect(r3.credited).toBe(false);
    expect(r3.reason).toBe('unpaid');
  });
});
