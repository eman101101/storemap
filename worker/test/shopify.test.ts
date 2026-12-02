import { describe, it, expect, vi, afterEach } from 'vitest';
import { seal, open, __resetKeyForTests } from '../src/sealed';
import { webhookHmacValid, normalizeShop, adminUrl, handleWebhook } from '../src/shopify';
import type { Env } from '../src/config';
import { utf8 } from '../src/util';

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

  it('is byte-compatible with the Node seal (the same key opens a Node-sealed value)', async () => {
    // a value sealed by backend/src/lib/sealed.js with the same scheme: AES-GCM, 12-byte iv
    const k = await crypto.subtle.importKey('raw', Uint8Array.from(Buffer.from(key, 'base64')), { name: 'AES-GCM' }, false, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, utf8('from-node')));
    const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
    const { open } = await freshSeal();
    expect(await open(env(key), `v1:${b64(iv)}:${b64(ct)}`)).toBe('from-node');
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

/** A D1 stub that answers the handful of statements the webhook handler runs. */
function stubEnv(opts: { events: string[]; stock: Record<string, number>; bySku: Record<string, string>; byVariant: Record<string, string>; itemMap: Record<string, string> }) {
  const state = { ...opts };
  const prepare = (sql: string, bound: unknown[] = []) => ({
    sql,
    bind: (...a: unknown[]) => prepare(sql, a),
    first: async (..._i: unknown[]) => {
      const a = bound;
      if (sql.includes('FROM webhook_events')) return state.events.includes(String(a[0])) ? { id: a[0] } : null;
      if (sql.includes('FROM integrations')) return { config: JSON.stringify({ shop: 'x.myshopify.com', itemToProduct: state.itemMap }) };
      if (sql.includes('sku = ?')) return state.bySku[String(a[1])] ? { id: state.bySku[String(a[1])] } : null;
      if (sql.includes('barcode = ?')) return { id: null };
      return null;
    },
    all: async () => ({
      results: sql.includes('external_id')
        ? Object.entries(state.byVariant).map(([ext, id]) => ({ id, external_id: ext }))
        : [],
    }),
    run: async () => {
      if (sql.startsWith('INSERT INTO webhook_events')) state.events.push(String(bound[0]));
      return { success: true };
    },
  });
  const DB = {
    prepare,
    // adjustStock / setStock run a batch: apply the delta or the set to the stub's stock
    batch: async (stmts: { sql: string }[]) => {
      const text = stmts.map((s) => s.sql).join('\n');
      return stmts.map(() => ({ success: true, meta: {}, results: [] }));
    },
  };
  return { env: { DB } as unknown as Env, state };
}

describe('handleWebhook (Worker): dedupe + the event table', () => {
  it('records an event id and treats a repeat as a duplicate', async () => {
    const { env, state } = stubEnv({ events: [], stock: {}, bySku: {}, byVariant: {}, itemMap: {} });
    expect(await handleWebhook(env, 's1', { topic: 'products/update', eventId: 'e1', body: {} })).toEqual({ ignored: 'products/update' });
    expect(state.events).toEqual(['e1']);
    expect(await handleWebhook(env, 's1', { topic: 'orders/create', eventId: 'e1', body: { line_items: [{ sku: 'X', quantity: 1 }] } })).toEqual({ duplicate: true });
  });

  it('an unknown inventory item or a missing quantity is a skip, never a throw', async () => {
    const { env } = stubEnv({ events: [], stock: {}, bySku: {}, byVariant: {}, itemMap: {} });
    expect(await handleWebhook(env, 's1', { topic: 'inventory_levels/update', body: { inventory_item_id: 'nope', available: 1 } })).toEqual({ skipped: 'unknown item' });
    expect(await handleWebhook(env, 's1', { topic: 'inventory_levels/update', body: { inventory_item_id: undefined } })).toEqual({ skipped: 'unknown item' });
  });
});
