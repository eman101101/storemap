/** Shopify webhooks: POST /api/webhooks/shopify.
 *  Authenticated by HMAC over the RAW body — Hono's arrayBuffer() is the
 *  untouched bytes; parsing first would re-serialise and break the signature. */
import { Hono } from 'hono';
import type { AppEnv, Env } from '../config';
import { json } from '../http';
import { executionCtxOf, reportError } from '../errors';
import { webhookHmacValid, handleWebhook, storeIdForShop, credentialsFor } from '../shopify';
import { verifyStripeSignature, handleStripeWebhookEvent } from '../stripe';

export const webhooks = new Hono<AppEnv>();

webhooks.post('/shopify', async (c) => {
  const env = c.env as Env;
  const topic = String(c.req.header('x-shopify-topic') || '');
  const shop = String(c.req.header('x-shopify-shop-domain') || '').toLowerCase();
  const hmac = c.req.header('x-shopify-hmac-sha256');
  const eventId = c.req.header('x-shopify-webhook-id');
  if (!topic || !shop) return json(c, 400, { error: 'Not a Shopify webhook' });

  const storeId = await storeIdForShop(env, shop);
  // an unknown shop gets a 200: there is nothing to do, and Shopify would only retry a 404
  if (!storeId) return json(c, 200, { ok: true, ignored: 'unknown shop' });
  const creds = await credentialsFor(env, storeId).catch(() => null);
  if (!creds?.secret) return json(c, 503, { error: 'Webhook secret not configured for this shop' });

  const raw = await c.req.arrayBuffer();
  if (!(await webhookHmacValid(raw, hmac, creds.secret))) return json(c, 401, { error: 'Invalid signature' });
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return json(c, 400, { error: 'Malformed body' });
  }
  try {
    const result = await handleWebhook(env, storeId, { topic, body, eventId });
    // 200 always: Shopify retries anything else, and a bad event is not fixable by retrying
    return json(c, 200, { ok: true, result });
  } catch (err) {
    console.error('Shopify webhook failed:', (err as Error).message);
    // the most valuable failure to hear about: a shop whose events are dropped, and retried, and given up on
    void reportError(err, { request: c, tags: { webhook: 'shopify', topic, store: storeId } }, env, executionCtxOf(c));
    return json(c, 200, { ok: false, error: 'Webhook could not be processed' });
  }
});

/** Stripe webhooks: POST /api/webhooks/stripe. Authenticated by Stripe-Signature
 *  HMAC-SHA256 over the raw body bytes. */
webhooks.post('/stripe', async (c) => {
  const env = c.env as Env;
  const secret = env.STRIPE_WEBHOOK_SECRET || '';
  if (!secret) return json(c, 503, { error: 'Stripe webhook secret is not configured' });

  const raw = await c.req.arrayBuffer();
  if (!(await verifyStripeSignature(raw, c.req.header('stripe-signature'), secret))) {
    return json(c, 401, { error: 'Invalid Stripe signature' });
  }
  let event: Record<string, any>;
  try {
    event = JSON.parse(new TextDecoder().decode(raw)) as Record<string, any>;
  } catch {
    return json(c, 400, { error: 'Malformed body' });
  }
  try {
    const result = await handleStripeWebhookEvent(env, event);
    return json(c, 200, { ok: true, result });
  } catch (err) {
    console.error('Stripe webhook failed:', (err as Error).message);
    void reportError(err, { request: c, tags: { webhook: 'stripe', event_type: event?.type, event: event?.id } }, env, executionCtxOf(c));
    return json(c, 500, { ok: false, error: 'Webhook could not be processed' });
  }
});
