/**
 * Shopify webhooks: POST /api/webhooks/shopify. Unauthenticated by session —
 * the request is authenticated by its HMAC instead. Shopify signs the RAW
 * body, so app.js mounts express.raw() for this path ahead of the JSON
 * parser; this route reads req.body as the untouched Buffer.
 */
import { Router } from 'express';
import { config } from '../config.js';
import { sendJson } from '../lib/http.js';
import { webhookHmacValid, handleWebhook, storeIdForShop, credentialsFor } from '../lib/shopify.js';
import { verifyStripeSignature, handleStripeWebhookEvent } from '../lib/stripe.js';

const router = Router();

router.post('/', async (req, res) => {
  const topic = String(req.headers['x-shopify-topic'] || '');
  const shop = String(req.headers['x-shopify-shop-domain'] || '').toLowerCase();
  const hmac = req.headers['x-shopify-hmac-sha256'];
  const eventId = req.headers['x-shopify-webhook-id'];
  if (!topic || !shop) return sendJson(res, 400, { error: 'Not a Shopify webhook' });

  const storeId = storeIdForShop(shop);
  // an unknown shop gets a 200: there is nothing to do, and Shopify would
  // only retry a 404 forever
  if (!storeId) return sendJson(res, 200, { ok: true, ignored: 'unknown shop' });
  const creds = await credentialsFor(storeId).catch(() => null);
  if (!creds?.secret) return sendJson(res, 503, { error: 'Webhook secret not configured for this shop' });

  // the signature is over the exact bytes received — never a re-stringified parse
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body) ?? '');
  if (!webhookHmacValid(raw, hmac, creds.secret)) return sendJson(res, 401, { error: 'Invalid signature' });

  let body;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    return sendJson(res, 400, { error: 'Malformed body' });
  }
  try {
    const result = handleWebhook(storeId, { topic, body, eventId });
    // 200 always: Shopify retries anything else, and a bad event is not fixable by retrying
    sendJson(res, 200, { ok: true, result });
  } catch (err) {
    console.error('Shopify webhook failed:', err.message);
    sendJson(res, 200, { ok: false, error: 'Webhook could not be processed' });
  }
});

/** Stripe webhooks: POST /api/webhooks/stripe. Verified against the raw body
 *  using the Stripe-Signature HMAC-SHA256 header (`t=...,v1=...`). */
export const stripeWebhookRouter = Router();

stripeWebhookRouter.post('/', (req, res) => {
  const secret = config.stripe.webhookSecret;
  if (!secret) return sendJson(res, 503, { error: 'Stripe webhook secret is not configured' });

  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body) ?? '');
  if (!verifyStripeSignature(raw, req.headers['stripe-signature'], secret)) {
    return sendJson(res, 401, { error: 'Invalid Stripe signature' });
  }
  let event;
  try {
    event = JSON.parse(raw.toString('utf8'));
  } catch {
    return sendJson(res, 400, { error: 'Malformed body' });
  }
  try {
    const result = handleStripeWebhookEvent(event);
    sendJson(res, 200, { ok: true, result });
  } catch (err) {
    console.error('Stripe webhook failed:', err.message);
    sendJson(res, 500, { ok: false, error: 'Webhook could not be processed' });
  }
});

export default router;
