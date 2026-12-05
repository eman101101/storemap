import { describe, it, expect, vi, afterEach } from 'vitest';
import { seal, open, __resetKeyForTests } from '../src/sealed';
import { webhookHmacValid, normalizeShop, adminUrl, handleWebhook } from '../src/shopify';
import type { Env } from '../src/config';
import { utf8 } from '../src/util';
import { migrate } from '../src/migrate';
import { run } from '../src/db';
import { sqliteEnv, insertUser } from './helpers/d1';

/** HMAC-SHA256 base64 — computed with Node's crypto, independently of the code under test. */
// @ts-expect-error — Node's crypto types are not in the worker's tsconfig; the test runs under Node
import { createHmac } from 'node:crypto';
const sign = (body: string, secret: string) => createHmac('sha256', secret).update(body).digest('base64');

afterEach(() => vi.unstubAllGlobals());

// the box caches its key per module: each case resets it to bring its own
// key (in production the key never changes within an isolate)
async function freshSeal() {
  __resetKeyForTests();
  return { seal, open };
}

describe('sealed credentials (Worker)', () => {
  const env = (key?: string) => ({ DB: {}, CREDENTIALS_KEY: key }) as unknown as Env;
  const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');

  it('seals and opens with the key from env, and the plaintext is nowhere in the sealed value', async () => {
    const { seal, open } = await freshSeal();
    const sealed = await seal(env(key), 'shpatu_SECRET-TOKEN');
    expect(sealed).toMatch(/^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    expect(sealed).not.toContain('SECRET');
    expect(await open(env(key), sealed)).toBe('shpatu_SECRET-TOKEN');
  });

  it('a different key cannot open it (GCM authenticates)', async () => {
    const other = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
    const { seal, open } = await freshSeal();
    const sealed = await seal(env(key), 'top secret');
    // a NEW isolate (or a rotated key) derives the other key — it has no cache to reuse
    __resetKeyForTests();
    await expect(open(env(other), sealed)).rejects.toThrow();
  });

  it('a tampered ciphertext is refused', async () => {
    const { seal, open } = await freshSeal();
    const sealed = await seal(env(key), 'top secret');
    const [v, iv, ct] = sealed.split(':');
    const flipped = ct.slice(0, -2) + (ct.endsWith('AA') ? 'BB' : 'AA');
    await expect(open(env(key), [v, iv, flipped].join(':'))).rejects.toThrow();
  });

  it('refuses a value that is not a sealed box', async () => {
    const { open } = await freshSeal();
    await expect(open(env(key), 'plaintext')).rejects.toThrow('not a sealed value');
  });

  it('opens a value sealed with the same scheme (AES-GCM, 12-byte iv)', async () => {
    // a value sealed with the same scheme: AES-GCM, 12-byte iv
    const k = await crypto.subtle.importKey('raw', Uint8Array.from(Buffer.from(key, 'base64')), { name: 'AES-GCM' }, false, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, utf8('from-node')));
    const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
    const { open } = await freshSeal();
    expect(await open(env(key), `v1:${b64(iv)}:${b64(ct)}`)).toBe('from-node');
  });

  // Pinned: Shopify credentials that are already sealed in D1 must keep
  // opening, and new boxes must look exactly the same. These were sealed by
  // the hand-rolled base64 of the first implementation (standard alphabet,
  // padded), under this key and a fixed iv.
  it('opens — and seals again, byte for byte — the boxes earlier builds wrote', async () => {
    const earlier = {
      key: 'AwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dw=',
      boxes: {
        'shpatu_SECRET-TOKEN': 'v1:WlpaWlpaWlpaWlpa:ZC0Jq4j0fVDGZvS1jwyq4q9zlOZKNJNeEnAW1i0nrrmAHVE=',
        '{"token":"shpatu_abc","secret":"whsec_xyz"}': 'v1:WlpaWlpaWlpaWlpa:bGcNpZfkTCG5B9WYq0CK2LtXuOCfeElr6glxJb0aK4ZUP3fYZ3CQXblyD1fOT1IlmzH4E7ov/3X5r/U=',
      },
    };
    const { seal, open } = await freshSeal();
    expect(await open(env(earlier.key), earlier.boxes['shpatu_SECRET-TOKEN'])).toBe('shpatu_SECRET-TOKEN');
    expect(await open(env(earlier.key), earlier.boxes['{"token":"shpatu_abc","secret":"whsec_xyz"}'])).toBe('{"token":"shpatu_abc","secret":"whsec_xyz"}');

    // the iv is the only random part of a box: fix it, and sealing is reproducible
    const random = vi.spyOn(crypto, 'getRandomValues').mockImplementation(((buf: Uint8Array) => buf.fill(0x5a)) as never);
    try {
      for (const [plain, box] of Object.entries(earlier.boxes)) expect(await seal(env(earlier.key), plain)).toBe(box);
    } finally {
      random.mockRestore();
    }
  });
});

describe('webhook HMAC (Worker)', () => {
  const secret = 'whsec_abc123';
  const body = '{"id": 99, "line_items": []}';

  it('accepts the real signature over the exact raw bytes', async () => {
    expect(await webhookHmacValid(utf8(body), sign(body, secret), secret)).toBe(true);
    expect(await webhookHmacValid(new TextEncoder().encode(body).buffer, sign(body, secret), secret)).toBe(true);
  });

  it('rejects a re-serialised body, a wrong secret, and a missing header', async () => {
    const good = sign(body, secret);
    expect(await webhookHmacValid(JSON.stringify(JSON.parse(body)), good, secret)).toBe(false);
    expect(await webhookHmacValid(body, good, 'wrong')).toBe(false);
    expect(await webhookHmacValid(body, undefined, secret)).toBe(false);
    expect(await webhookHmacValid(body, '', secret)).toBe(false);
    expect(await webhookHmacValid(body, 'not base64!!', secret)).toBe(false);
  });

  it('rejects a valid signature with a character appended (decoded bytes would forgive it)', async () => {
    const good = sign(body, secret);
    expect(await webhookHmacValid(body, good + 'x', secret)).toBe(false);
  });

  it('is byte-identical to the Node implementation for the same inputs', async () => {
    // both must agree with a signature computed independently
    for (const b of ['{}', body, 'x'.repeat(5000)]) {
      expect(await webhookHmacValid(b, sign(b, secret), secret)).toBe(true);
    }
  });
});

describe('shop domain normalisation', () => {
  it('accepts a bare domain or a pasted admin URL', () => {
    expect(normalizeShop('acme.myshopify.com')).toBe('acme.myshopify.com');
    expect(normalizeShop('https://acme.myshopify.com/admin')).toBe('acme.myshopify.com');
    expect(normalizeShop('ACME.myshopify.com')).toBe('acme.myshopify.com');
    expect(normalizeShop('not a host')).toBeNull();
    expect(normalizeShop('')).toBeNull();
    expect(normalizeShop('-bad.com')).toBeNull();
  });
  it('targets the GraphQL Admin API on the pinned version', () => {
    expect(adminUrl('acme.myshopify.com')).toBe('https://acme.myshopify.com/admin/api/2026-10/graphql.json');
  });
});

/**
 * A real database with one store, one product (sku BEANS-1) and a Shopify
 * connection whose sync mapped inventory item 7 to that product — what the
 * webhook handler reads.
 */
async function fresh() {
  const { env, close } = sqliteEnv();
  await migrate(env);
  await insertUser(env, 'demo');
  await env.DB.prepare("INSERT INTO stores (id, owner_id, name, slug) VALUES ('s1', 'demo', 'Shop', 'shop')").run();
  await env.DB.prepare("INSERT INTO products (id, store_id, name, sku, barcode) VALUES ('p1', 's1', 'Beans', 'BEANS-1', '0123456789')").run();
  await run(
    env,
    "INSERT INTO integrations (id, store_id, provider, credentials, config) VALUES ('i1', 's1', 'shopify', '{}', ?)",
    JSON.stringify({ shop: 'x.myshopify.com', itemToProduct: { 'gid://shopify/InventoryItem/7': 'p1', '7': 'p1' } })
  );
  const stock = async () =>
    (await env.DB.prepare('SELECT quantity FROM stock_levels WHERE product_id = ?').bind('p1').first<{ quantity: number }>())?.quantity ?? null;
  const events = async () => (await env.DB.prepare('SELECT id FROM webhook_events ORDER BY id').all()).results.map((r) => r.id);
  return { env, close, stock, events };
}

const order = { topic: 'orders/create', eventId: 'order-1', body: { name: '#1001', line_items: [{ sku: 'BEANS-1', quantity: 3 }] } };

describe('handleWebhook: an event is processed once, however many times — or how close together — Shopify delivers it', () => {
  it('records an event id and treats a repeat as a duplicate', async () => {
    const { env, close, events } = await fresh();
    expect(await handleWebhook(env, 's1', { topic: 'products/update', eventId: 'e1', body: {} })).toEqual({ ignored: 'products/update' });
    expect(await events()).toEqual(['e1']);
    // the same id under another topic is still that event
    expect(await handleWebhook(env, 's1', { topic: 'orders/create', eventId: 'e1', body: { line_items: [{ sku: 'BEANS-1', quantity: 1 }] } })).toEqual({
      duplicate: true,
    });
    expect(await events()).toEqual(['e1']);
    close();
  });

  it('two deliveries of one event that overlap: one is processed, the rest are duplicates, and none fails', async () => {
    const { env, close, stock } = await fresh();
    // Shopify retries while the first delivery is still being handled: both
    // start before either has written its event id
    const deliveries = await Promise.all([handleWebhook(env, 's1', order), handleWebhook(env, 's1', order), handleWebhook(env, 's1', order)]);
    expect(deliveries.filter((r) => 'adjusted' in r)).toEqual([{ adjusted: 1 }]);
    expect(deliveries.filter((r) => 'duplicate' in r)).toEqual([{ duplicate: true }, { duplicate: true }]);
    // the order took its three units once — not once per delivery
    expect(await stock()).toBe(-3);
    close();
  });

  it('an event with no id is handled every time (nothing to recognise it by)', async () => {
    const { env, close, stock } = await fresh();
    const { eventId: _unheadered, ...anonymous } = order;
    await handleWebhook(env, 's1', anonymous);
    await handleWebhook(env, 's1', anonymous);
    expect(await stock()).toBe(-6);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM webhook_events').first())?.n).toBe(0);
    close();
  });

  it('an unknown inventory item or a missing quantity is a skip, never a throw', async () => {
    const { env, close } = await fresh();
    expect(await handleWebhook(env, 's1', { topic: 'inventory_levels/update', eventId: 'e1', body: { inventory_item_id: 'nope', available: 1 } })).toEqual({
      skipped: 'unknown item',
    });
    expect(await handleWebhook(env, 's1', { topic: 'inventory_levels/update', eventId: 'e2', body: { inventory_item_id: undefined } })).toEqual({
      skipped: 'unknown item',
    });
    close();
  });
});
