/**
 * Connectors to other stock systems — for the shop whose stock lives in more
 * than one place, as most do:
 *
 *   a stock source    a file at an address another system keeps up to date —
 *                     the CSV its till or its inventory software publishes, a
 *                     sheet — fetched every hour, and whenever the owner
 *                     asks. Each row's count becomes the item's.
 *
 *   a stock webhook   an address of another system's, told of every change
 *                     to the shop's counts as it happens. Each delivery is
 *                     signed with a secret both sides hold, so the other
 *                     system can be sure who sent it — and is tried again,
 *                     hour by hour, until it is taken.
 *
 * Both are rows of `integrations`, under 'stock-source' and 'stock-webhook',
 * their secrets sealed as Shopify's are. What the webhook is told is gathered
 * from stock_events, which a trigger fills from the ledger as it is written
 * (migration 031): no path that changes a count has to remember to speak.
 */
import type { Context } from 'hono';
import type { Env } from './config';
import { all, first, run } from './db';
import * as sealed from './sealed';
import { importCsvRows } from './stock';
import { rowsFromCsv } from './csv';
import { executionCtxOf } from './errors';

const SOURCE = 'stock-source';
const WEBHOOK = 'stock-webhook';

/** What "the source of stock" writes its movements as. */
export const SOURCE_MOVEMENT = 'source';

/** An address another system serves from: http(s), with a host. '' for anything else. */
export function feedUrl(sent: unknown): string {
  try {
    const url = new URL(String(sent ?? '').trim());
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !url.hostname) return '';
    return url.toString().slice(0, 2000);
  } catch {
    return '';
  }
}

// ---- the stock source ----

interface SourceRow { store_id: string; config: string; credentials: string; last_sync_at: string | null; last_error: string }

async function sourceOf(env: Env, storeId: string): Promise<{ url: string; token: string; row: SourceRow } | null> {
  const row = (await first(env, "SELECT store_id, config, credentials, last_sync_at, last_error FROM integrations WHERE store_id = ? AND provider = ?", String(storeId), SOURCE)) as SourceRow | null;
  if (!row) return null;
  let config: Record<string, unknown> = {};
  let token = '';
  try {
    config = JSON.parse(row.config ?? '{}');
    token = String(JSON.parse(await sealed.open(env, row.credentials)).token ?? '');
  } catch {
    /* a box that will not open is a source with no token: the fetch will say if that is not enough */
  }
  return { url: String(config.url ?? ''), token, row };
}

/** What the panel shows of a store's stock source. */
export async function stockSourceStatus(env: Env, storeId: string) {
  const had = await sourceOf(env, storeId);
  if (!had) return { connected: false };
  let config: { lastSummary?: unknown } = {};
  try {
    config = JSON.parse(had.row.config ?? '{}');
  } catch {
    /* no summary to show */
  }
  return {
    connected: true, url: had.url, has_token: had.token !== '', last_sync_at: had.row.last_sync_at, last_error: had.row.last_error,
    last_summary: config.lastSummary ?? null,
  };
}

/** Turn a source on, or point it somewhere else: the address, and a token to send as a Bearer if it needs one. */
export async function saveStockSource(env: Env, storeId: string, { url, token = '' }: { url: string; token?: string }): Promise<void> {
  const box = await sealed.seal(env, JSON.stringify({ token: token.trim().slice(0, 500) }));
  await run(
    env,
    `INSERT INTO integrations (id, store_id, provider, credentials, config) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(store_id, provider) DO UPDATE SET credentials = excluded.credentials, config = excluded.config, last_error = ''`,
    crypto.randomUUID(), String(storeId), SOURCE, box, JSON.stringify({ url }),
  );
}

export async function removeStockSource(env: Env, storeId: string): Promise<void> {
  await run(env, 'DELETE FROM integrations WHERE store_id = ? AND provider = ?', String(storeId), SOURCE);
}

/** Every store with a source, for the hourly run. */
async function sourcedStores(env: Env): Promise<string[]> {
  const rows = await all(env, "SELECT store_id FROM integrations WHERE provider = ?", SOURCE);
  return rows.map((r) => String(r.store_id));
}

/** The headers another system may have written for a count, a SKU or a barcode — as tolerant of names as the file import is. */
const QUANTITY_KEYS = ['quantity', 'qty', 'stock', 'on_hand', 'quantity_on_hand', 'available'];
const SKU_KEYS = ['sku', 'item_code', 'code'];
const BARCODE_KEYS = ['barcode', 'upc', 'ean', 'gtin'];

/** A JSON list of stock as the import's rows: one object per item. */
export function rowsFromJson(text: string): Record<string, unknown>[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const list = Array.isArray(parsed) ? parsed : Array.isArray((parsed as { items?: unknown })?.items) ? ((parsed as { items: unknown[] }).items) : Array.isArray((parsed as { products?: unknown })?.products) ? ((parsed as { products: unknown[] }).products) : null;
  if (!list) return null;
  const pick = (lower: Record<string, unknown>, keys: string[]) => {
    for (const key of keys) if (lower[key] !== undefined && lower[key] !== null && lower[key] !== '') return lower[key];
    return undefined;
  };
  return list.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const lower = Object.fromEntries(Object.entries(item as Record<string, unknown>).map(([k, v]) => [k.trim().toLowerCase().replace(/\s+/g, '_'), v]));
    const quantity = pick(lower, QUANTITY_KEYS);
    const sku = pick(lower, SKU_KEYS);
    const barcode = pick(lower, BARCODE_KEYS);
    const name = lower.name ?? lower.product_name ?? lower.title;
    // a row that cannot be matched to anything, or says no count, is not a row
    if (quantity === undefined || (!sku && !barcode && !name)) return [];
    return [{ sku: sku ?? '', barcode: barcode ?? '', name: name ?? '', quantity }];
  });
}

/** A tab-separated file as the comma-separated one the import reads: its cells quoted as the import would quote them. */
export function tsvAsCsv(text: string): string {
  return text.split(/\r?\n/).map((line) => line.split('\t').map((cell) => `"${cell.replace(/"/g, '""')}"`).join(',')).join('\n');
}

/** What a fetched file says, in the import's rows — or null for a file that is neither CSV nor JSON. */
export function rowsFromSource(text: string, contentType = ''): Record<string, unknown>[] | null {
  const head = text.slice(0, 2000);
  const firstLine = head.split(/\r?\n/)[0] ?? '';
  const tabs = (firstLine.match(/\t/g) ?? []).length;
  const commas = (firstLine.match(/,/g) ?? []).length;
  if (tabs > commas && tabs > 0) return rowsFromCsv(tsvAsCsv(text));
  if (/json/i.test(contentType) || /^\s*[[{]/.test(text)) return rowsFromJson(text);
  return rowsFromCsv(text);
}

/** Fetch the source and make the shop's counts what it says. Counts alone: a source never makes an item. */
export async function syncStockSource(env: Env, storeId: string, fetchImpl: typeof fetch = fetch): Promise<{ rows: number; matched: number; changed: number }> {
  const source = await sourceOf(env, storeId);
  if (!source?.url) throw new Error('No stock source is connected');
  const res = await fetchImpl(source.url, {
    headers: { accept: 'text/csv, application/json, text/tab-separated-values;q=0.9, */*;q=0.1', ...(source.token ? { authorization: `Bearer ${source.token}` } : {}) },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`The address answered ${res.status}`);
  const text = (await res.text()).slice(0, 25_000_000);
  const rows = rowsFromSource(text, res.headers.get('content-type') ?? '');
  if (!rows) throw new Error('The file is neither CSV nor JSON');
  if (!rows.length) throw new Error('The file says nothing: no rows with a count');
  // how many of the shop's counts the source has moved, before and after: the difference is this read's doing
  // (a movement's time is to the second — two reads inside one would not be told apart by it)
  const moved = async () =>
    Number(
      (
        await first(
          env,
          'SELECT COUNT(*) AS c FROM stock_movements m JOIN products p ON p.id = m.product_id WHERE p.store_id = ? AND m.source = ?',
          String(storeId),
          SOURCE_MOVEMENT
        )
      )?.c ?? 0
    );
  const before = await moved();
  // createCap 0: a row that would make a new item is not written — a source says what an item's count is, never that there is one
  const written = await importCsvRows(env, storeId, rows, { source: SOURCE_MOVEMENT, createCap: 0 });
  const summary = { rows: rows.length, matched: written.filter(Boolean).length, changed: (await moved()) - before };
  await run(
    env,
    "UPDATE integrations SET last_sync_at = datetime('now'), last_error = '', config = json_set(config, '$.lastSummary', json(?)) WHERE store_id = ? AND provider = ?",
    JSON.stringify(summary), String(storeId), SOURCE,
  );
  return summary;
}

// ---- the stock webhook ----

/** A new shared secret, for the other system to check deliveries by. */
export function newWebhookSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes));
}

/** The signature of a delivery: HMAC-SHA256 of its body, as hex. */
export async function signWebhook(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(atob(secret), (c) => c.charCodeAt(0)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  return `sha256=${[...mac].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

async function webhookOf(env: Env, storeId: string): Promise<{ url: string; secret: string; row: SourceRow } | null> {
  const row = (await first(env, "SELECT store_id, config, credentials, last_sync_at, last_error FROM integrations WHERE store_id = ? AND provider = ?", String(storeId), WEBHOOK)) as SourceRow | null;
  if (!row) return null;
  let config: Record<string, unknown> = {};
  let secret = '';
  try {
    config = JSON.parse(row.config ?? '{}');
    secret = String(JSON.parse(await sealed.open(env, row.credentials)).secret ?? '');
  } catch {
    /* a box that will not open signs nothing: a delivery is refused, and the panel says so */
  }
  return { url: String(config.url ?? ''), secret, row };
}

/** How many deliveries of a store are waiting, and how many were given up on. */
async function eventCounts(env: Env, storeId: string): Promise<{ pending: number; failed: number }> {
  const row = await first(
    env,
    "SELECT SUM(state = 'pending') AS pending, SUM(state = 'failed') AS failed FROM stock_events WHERE store_id = ?",
    String(storeId),
  );
  return { pending: Number(row?.pending ?? 0), failed: Number(row?.failed ?? 0) };
}

export async function webhookStatus(env: Env, storeId: string) {
  const had = await webhookOf(env, storeId);
  if (!had) return { connected: false, ...(await eventCounts(env, storeId)) };
  let config: { lastSummary?: unknown } = {};
  try {
    config = JSON.parse(had.row.config ?? '{}');
  } catch {
    /* no summary to show */
  }
  return {
    connected: true, url: had.url, has_secret: had.secret !== '', last_sync_at: had.row.last_sync_at, last_error: had.row.last_error,
    last_summary: config.lastSummary ?? null, ...(await eventCounts(env, storeId)),
  };
}

/** Turn the webhook on, or point it somewhere else. The secret is made anew each time: the old one stops working. */
export async function saveWebhook(env: Env, storeId: string, url: string): Promise<string> {
  const secret = newWebhookSecret();
  const box = await sealed.seal(env, JSON.stringify({ secret }));
  await run(
    env,
    `INSERT INTO integrations (id, store_id, provider, credentials, config) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(store_id, provider) DO UPDATE SET credentials = excluded.credentials, config = excluded.config, last_error = ''`,
    crypto.randomUUID(), String(storeId), WEBHOOK, box, JSON.stringify({ url }),
  );
  return secret;
}

export async function removeWebhook(env: Env, storeId: string): Promise<void> {
  await run(env, 'DELETE FROM integrations WHERE store_id = ? AND provider = ?', String(storeId), WEBHOOK);
}

/** How many tries a delivery gets, an hour apart, before it is let go. */
export const DELIVERY_TRIES = 8;
/** Movements to a delivery: a few hundred is one small request everywhere. */
const DELIVERY_BATCH = 500;

/**
 * Send what is waiting to the other system — one batch of it, signed.
 * Taken (any 2xx): the movements are marked delivered. Refused or unheard
 * of: they wait for the next hour, and after DELIVERY_TRIES tries are let go
 * (kept, as "failed", for the owner to see). The result says how many went
 * and how many wait, so a caller can go on until nothing does.
 */
export async function deliverStockEvents(env: Env, storeId: string, fetchImpl: typeof fetch = fetch): Promise<{ delivered: number; waiting: number; error: string | null }> {
  const webhook = await webhookOf(env, storeId);
  if (!webhook) return { delivered: 0, waiting: 0, error: null };
  const events = (await all(
    env,
    `SELECT e.id, e.attempts, m.delta, m.resulting_quantity, m.reason, m.source, m.created_at AS moved_at,
            m.product_id, p.sku, p.barcode, p.name
     FROM stock_events e JOIN stock_movements m ON m.id = e.movement_id JOIN products p ON p.id = m.product_id
     WHERE e.store_id = ? AND e.state = 'pending' ORDER BY e.created_at, e.rowid LIMIT ?`,
    String(storeId), DELIVERY_BATCH,
  )) as { id: string; attempts: number; delta: number; resulting_quantity: number; reason: string; source: string; moved_at: string; product_id: string; sku: string; barcode: string; name: string }[];
  if (!events.length) return { delivered: 0, waiting: 0, error: null };

  const body = JSON.stringify({
    type: 'stock.changed',
    store_id: String(storeId),
    at: new Date().toISOString(),
    // one entry per movement, oldest first: applied in order, the last one leaves each count where it is
    movements: events.map((e) => ({
      product_id: e.product_id, sku: e.sku, barcode: e.barcode, name: e.name,
      delta: e.delta, quantity: e.resulting_quantity, reason: e.reason, source: e.source,
      at: e.moved_at.endsWith('Z') ? e.moved_at : `${e.moved_at.replace(' ', 'T')}Z`,
    })),
  });
  const ids = events.map((e) => e.id);
  let error: string;
  try {
    const res = await fetchImpl(webhook.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-storemap-event': 'stock.changed',
        'x-storemap-signature': await signWebhook(webhook.secret, body),
        'x-storemap-delivery': crypto.randomUUID(),
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      await run(env, `UPDATE stock_events SET state = 'delivered', delivered_at = datetime('now') WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids));
      const summary = { delivered: events.length, at: new Date().toISOString() };
      await run(
        env,
        "UPDATE integrations SET last_sync_at = datetime('now'), last_error = '', config = json_set(config, '$.lastSummary', json(?)) WHERE store_id = ? AND provider = ?",
        JSON.stringify(summary), String(storeId), WEBHOOK,
      );
      const waiting = (await eventCounts(env, storeId)).pending;
      return { delivered: events.length, waiting, error: null };
    }
    error = `The address answered ${res.status}`;
  } catch (err) {
    error = `The address could not be reached: ${(err as Error).message}`.slice(0, 300);
  }
  // not taken: one try is spent, and the last of them lets the movements go
  const gaveUp = events.every((e) => e.attempts + 1 >= DELIVERY_TRIES);
  await run(
    env,
    `UPDATE stock_events SET attempts = attempts + 1, state = CASE WHEN attempts + 1 >= ? THEN 'failed' ELSE state END WHERE id IN (SELECT value FROM json_each(?))`,
    DELIVERY_TRIES, JSON.stringify(ids),
  );
  await run(
    env,
    "UPDATE integrations SET last_error = ? WHERE store_id = ? AND provider = ?",
    gaveUp ? `Gave up after ${DELIVERY_TRIES} tries. ${error}` : error, String(storeId), WEBHOOK,
  );
  return { delivered: 0, waiting: (await eventCounts(env, storeId)).pending, error: gaveUp ? `Gave up after ${DELIVERY_TRIES} tries. ${error}` : error };
}

/** Send everything that waits, batch after batch, until nothing does or a delivery is refused. */
export async function drainStockEvents(env: Env, storeId: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  for (let round = 0; round < 20; round++) {
    const out = await deliverStockEvents(env, storeId, fetchImpl);
    if (!out.delivered || !out.waiting) return;
  }
}

/** After a route has changed counts: the shop's webhook is told now, behind the response. Nothing is waited on. */
export function announceStock(c: Context, storeId: string): void {
  executionCtxOf(c)?.waitUntil(drainStockEvents(c.env, storeId).catch(() => {}));
}

/** Every store with a webhook, for the hourly run. */
async function hookedStores(env: Env): Promise<string[]> {
  const rows = await all(env, "SELECT store_id FROM integrations WHERE provider = ?", WEBHOOK);
  return rows.map((r) => String(r.store_id));
}

/** The hourly round: every stock source is fetched, and every webhook is brought up to date — a store failing never stops the next. */
export async function hourlyConnectors(env: Env, fetchImpl: typeof fetch = fetch): Promise<void> {
  for (const storeId of await sourcedStores(env)) {
    try {
      await syncStockSource(env, storeId, fetchImpl);
    } catch (err) {
      await run(env, "UPDATE integrations SET last_error = ? WHERE store_id = ? AND provider = ?", String((err as Error).message).slice(0, 500), storeId, SOURCE).catch(() => {});
    }
  }
  for (const storeId of [...new Set([...(await hookedStores(env)), ...(await sourcedStores(env))])]) {
    // until nothing waits, or nothing goes: a refused delivery ends the round for that store
    for (let round = 0; round < 20; round++) {
      try {
        const out = await deliverStockEvents(env, storeId, fetchImpl);
        if (!out.delivered || !out.waiting) break;
      } catch (err) {
        await run(env, "UPDATE integrations SET last_error = ? WHERE store_id = ? AND provider = ?", String((err as Error).message).slice(0, 500), storeId, WEBHOOK).catch(() => {});
        break;
      }
    }
  }
}
