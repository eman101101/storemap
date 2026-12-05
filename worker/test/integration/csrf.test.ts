/**
 * The CSRF gate on the runtime the Worker deploys to (csrfGuard in
 * src/http.ts): a signed-in session's cookie, sent from another site, changes
 * nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type SignedIn, type TestServer } from '../harness';

const JSONH = { 'content-type': 'application/json' };
const EVIL = 'https://evil.example';
const REFUSED = { error: 'Cross-site request refused' };

let server: TestServer;
let owner: SignedIn;
let storeId: string;

const storeCount = async () =>
  (await server.env.DB.prepare('SELECT COUNT(*) AS n FROM stores').first<{ n: number }>())?.n;
const storeName = async () =>
  (await server.env.DB.prepare('SELECT name FROM stores WHERE id = ?').bind(storeId).first<{ name: string }>())?.name;

beforeAll(async () => {
  server = await startServer();
  owner = await server.signIn('owner@example.com', 'Owner');
  const { store } = await owner.json('/api/stores', { method: 'POST', headers: JSONH, body: JSON.stringify({ name: 'Harness Mart' }) });
  storeId = store.id;
}, 120_000);
afterAll(async () => { await server?.close(); });

describe('cross-site request forgery', () => {
  it("a session cookie sent from another site creates nothing, renames nothing, deletes nothing", async () => {
    const before = await storeCount();
    const forged = [
      // the Origin alone is enough to refuse…
      ['/api/stores', { ...JSONH, origin: EVIL }, { name: 'Hacked Mart' }],
      // …as is what the browser says of it, with the Origin or without
      [`/api/stores/${storeId}`, { ...JSONH, origin: EVIL, 'sec-fetch-site': 'cross-site' }, { name: 'Hacked Mart' }],
      [`/api/stores/${storeId}`, { 'sec-fetch-site': 'cross-site' }, null],
    ] as const;
    const methods = ['POST', 'PATCH', 'DELETE'];
    for (const [i, [path, headers, body]] of forged.entries()) {
      const res = await owner.fetch(path, { method: methods[i], headers, body: body && JSON.stringify(body) });
      expect(res.status, methods[i]).toBe(403);
      expect(await res.json(), methods[i]).toEqual(REFUSED);
    }
    expect(await storeCount()).toBe(before);
    expect(await storeName()).toBe('Harness Mart');
  });

  it("the same request from the site's own origin goes through", async () => {
    // the Origin alone: no browser header to vouch for it
    const res = await owner.fetch(`/api/stores/${storeId}`, {
      method: 'PATCH', headers: { ...JSONH, origin: server.origin }, body: JSON.stringify({ name: 'Renamed Mart' }),
    });
    expect(res.status).toBe(200);
    expect(await storeName()).toBe('Renamed Mart');
  });
});
