/**
 * The feed addresses Google Merchant Center fetches (src/feeds.ts writes what
 * they say): `/api/feeds/google/<token>/products.tsv` and `…/inventory.tsv`.
 *
 * Open to whoever holds the address — Google sends nothing but the address —
 * so the token is the lock. It is long, it is in the path, and an owner can
 * change it; a wrong one is simply not found, and nothing tells a guesser
 * whether a store exists.
 */
import { Hono } from 'hono';
import type { AppEnv } from '../config';
import { fail, rateLimit } from '../http';
import { executionCtxOf } from '../errors';
import { feedText, storeForFeedToken, noteFeedFetched, type FeedKind } from '../feeds';

const feeds = new Hono<AppEnv>();

// Google comes a few times a day for each; this is for everything else
const limiter = rateLimit({ binding: 'RL_API', windowMs: 60_000, max: 300 });

/** `products.tsv` or `inventory.tsv` — anything else is not a feed. */
const KINDS: Record<string, FeedKind> = { 'products.tsv': 'products', 'inventory.tsv': 'inventory' };

feeds.get('/google/:token/:file', limiter, async (c) => {
  const found = await storeForFeedToken(c.env, String(c.req.param('token')));
  const kind = KINDS[String(c.req.param('file'))];
  // a missing feed and a wrong token read the same from outside
  if (!found || !kind) return fail(c, 404, 'Not found');
  const { store, settings } = found;
  // without the shop's store code Google could not say which shop holds what
  if (kind === 'inventory' && !settings.store_code) return fail(c, 422, 'The store code is not set. The owner sets it on the store’s Google panel; until then there is no inventory feed.');
  const text = await feedText(c.env, store, settings, kind, c.get('config').publicBaseUrl);
  // noted after the answer is on its way: a slow write must not hold Google up, and a failed one loses nothing but a time
  executionCtxOf(c)?.waitUntil(noteFeedFetched(c.env, String(store.id), kind).catch(() => {}));
  const name = `${String(store.slug)}-${kind}.tsv`;
  c.header('Content-Type', 'text/tab-separated-values; charset=utf-8');
  // a person opening the address gets a file, as Google does; named for the shop
  c.header('Content-Disposition', `attachment; filename="${name}"`);
  return c.body(text);
});

export default feeds;
