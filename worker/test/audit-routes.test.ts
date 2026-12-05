/**
 * What the routes record, over the real app (in process): who invited whom,
 * every action the log names leaving one row that says who did what — and
 * only once it has succeeded — and the route that lists a store's log.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { startApi, makeStore, addMember, noNetwork, rows, JSONH, type Api, type Caller } from './helpers/api';
import { setShopifyFetch } from '../src/shopify';
import { sha256Hex } from '../src/util';
import worker from '../src/index';

let api: Api;
let owner: Caller;

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  noNetwork();
  api = await startApi();
  owner = await api.signIn('owner');
});
afterEach(() => {
  api.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A store's log, oldest first: who did which action, to what, with what detail. */
const auditOf = (storeId: string) =>
  rows(api.env, 'SELECT actor_user_id, action, target, detail FROM audit_log WHERE store_id = ? ORDER BY created_at, rowid', storeId);
/** Who invited whom, on a table that keeps an inviter: `invitations` (by email) or `store_members` (by user id). */
const invitersOn = (table: 'invitations' | 'store_members', storeId: string) =>
  rows(api.env, `SELECT ${table === 'invitations' ? 'email' : 'user_id'}, invited_by FROM ${table} WHERE store_id = ?`, storeId);

/** Invite an email and hand back the raw token of the invitation. */
async function invite(who: Caller, storeId: string, email: string, role: string): Promise<string> {
  const { inviteUrl } = await who.post(`/api/stores/${storeId}/members/invite`, { email, role });
  return inviteUrl.split('/').pop();
}

/** Shopify's Admin API, as far as the routes go: the shop a token is for, and one product to sync. */
function shopifyStub() {
  return vi.fn(async (_input: string | URL | RequestInfo, init?: RequestInit) => {
    const query = String((JSON.parse(String(init?.body)) as { query?: string }).query ?? '');
    const data = query.includes('query { shop')
      ? { shop: { name: 'Acme' } }
      : { products: { nodes: [{ id: 'gid://shopify/Product/1', title: 'Soap', vendor: '', variants: { nodes: [{ id: 'gid://shopify/ProductVariant/1', sku: 'SOAP-1', barcode: '', inventoryQuantity: 3, price: '1.5' }] } }], pageInfo: { hasNextPage: false } } };
    return new Response(JSON.stringify({ data }), { status: 200 });
  });
}
const connect = (who: Caller, storeId: string) =>
  who.post(`/api/stores/${storeId}/integrations/shopify`, { shop: 'acme.myshopify.com', token: 'shpatu_secret-token' });

/** The hourly cron, as the runtime hands it to the Worker. */
const HOURLY = { cron: '0 * * * *', scheduledTime: new Date(), noRetry() {} } as unknown as ScheduledController;
const CRON_CTX = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

describe('who invited a member', () => {
  it('an invitation names who sent it; accepting it puts the same name on the member, and the roster shows it', async () => {
    const { store } = await makeStore(owner);
    await api.env.DB.prepare("UPDATE users SET name = 'Ana' WHERE id = 'owner'").run();
    const token = await invite(owner, store.id, 'bob@example.com', 'stock');
    expect(await invitersOn('invitations', store.id)).toEqual([{ email: 'bob@example.com', invited_by: 'owner' }]);

    const bob = await api.signIn('bob', 'bob@example.com');
    expect(await bob.post(`/api/invitations/${token}/accept`, {})).toEqual({ storeId: store.id, role: 'stock' });
    expect(await invitersOn('store_members', store.id)).toEqual([{ user_id: 'bob', invited_by: 'owner' }]);

    // the roster carries the inviter's display name, beside the member's
    const { members } = await bob.json(`/api/stores/${store.id}/members`);
    expect(members.find((m: { user_id: string }) => m.user_id === 'bob')).toMatchObject({ role: 'stock', invited_by: 'owner', invited_by_name: 'Ana' });
  });

  it('the roster leaves the owner uninvited, and a member from before the log existed', async () => {
    const { store } = await makeStore(owner);
    await api.signIn('sam');
    await addMember(api.env, store.id, 'sam', 'viewer');
    const { members } = await owner.json(`/api/stores/${store.id}/members`);
    expect(members.map((m: { user_id: string; invited_by: string; invited_by_name: string | null }) => [m.user_id, m.invited_by, m.invited_by_name])).toEqual([
      ['owner', '', null],
      ['sam', '', null],
    ]);
  });

  it('a member who takes a second invitation gets the inviter of that one', async () => {
    const { store } = await makeStore(owner);
    const bob = await api.signIn('bob', 'bob@example.com');
    await addMember(api.env, store.id, 'bob', 'viewer'); // from before the log existed: no inviter
    const token = await invite(owner, store.id, 'bob@example.com', 'stock');
    expect(await bob.post(`/api/invitations/${token}/accept`, {})).toEqual({ storeId: store.id, role: 'stock' });
    expect(await invitersOn('store_members', store.id)).toEqual([{ user_id: 'bob', invited_by: 'owner' }]);
  });

  it('never swaps an inviter a member already has for an empty one', async () => {
    const { store } = await makeStore(owner);
    const bob = await api.signIn('bob', 'bob@example.com');
    await addMember(api.env, store.id, 'bob', 'viewer');
    await api.env.DB.prepare("UPDATE store_members SET invited_by = 'sam' WHERE user_id = 'bob'").run();
    // an invitation sent before the log existed names nobody (only its token's hash is stored)
    await api.env.DB.prepare(
      `INSERT INTO invitations (id, store_id, email, role, token_hash, expires_at) VALUES ('i1', ?, 'bob@example.com', 'stock', ?, '2099-01-01')`
    ).bind(store.id, await sha256Hex('old-token')).run();
    expect(await bob.post('/api/invitations/old-token/accept', {})).toEqual({ storeId: store.id, role: 'stock' });
    expect(await invitersOn('store_members', store.id)).toEqual([{ user_id: 'bob', invited_by: 'sam' }]);
  });
});

describe('what the routes record', () => {
  it('member.invite: the email invited, and the role', async () => {
    const { store } = await makeStore(owner);
    await invite(owner, store.id, 'Bob@Example.com', 'stock');
    expect(await auditOf(store.id)).toEqual([{ actor_user_id: 'owner', action: 'member.invite', target: 'bob@example.com', detail: 'stock' }]);
  });

  it('member.role: the member, and "from → to"', async () => {
    const { store } = await makeStore(owner);
    await api.signIn('bob');
    await addMember(api.env, store.id, 'bob', 'stock');
    expect(await owner.patch(`/api/stores/${store.id}/members/bob`, { role: 'manager' })).toEqual({ ok: true });
    expect(await auditOf(store.id)).toEqual([{ actor_user_id: 'owner', action: 'member.role', target: 'bob', detail: 'stock → manager' }]);
  });

  it('member.remove: the member, and the role they had', async () => {
    const { store } = await makeStore(owner);
    await api.signIn('bob');
    await addMember(api.env, store.id, 'bob', 'manager');
    expect(await owner.fetch(`/api/stores/${store.id}/members/bob`, { method: 'DELETE' }).then((r) => r.json())).toEqual({ ok: true });
    expect(await auditOf(store.id)).toEqual([{ actor_user_id: 'owner', action: 'member.remove', target: 'bob', detail: 'manager' }]);
  });

  it('member.join: the joiner, recorded as their own action', async () => {
    const { store } = await makeStore(owner);
    const token = await invite(owner, store.id, 'bob@example.com', 'stock');
    const bob = await api.signIn('bob', 'bob@example.com');
    await bob.post(`/api/invitations/${token}/accept`, {});
    expect(await auditOf(store.id)).toEqual([
      { actor_user_id: 'owner', action: 'member.invite', target: 'bob@example.com', detail: 'stock' },
      { actor_user_id: 'bob', action: 'member.join', target: 'bob', detail: 'stock' },
    ]);
  });

  it('store.delete: the store by name and slug — still there once the store is gone', async () => {
    const { store } = await makeStore(owner, 'Doomed Mart');
    expect((await owner.fetch(`/api/stores/${store.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(await rows(api.env, 'SELECT id FROM stores WHERE id = ?', store.id)).toEqual([]);
    expect(await auditOf(store.id)).toEqual([{ actor_user_id: 'owner', action: 'store.delete', target: '', detail: 'Doomed Mart (doomed-mart)' }]);
  });

  it('store.duplicate: on the store that was copied, naming the copy', async () => {
    const { store } = await makeStore(owner, 'Original Mart');
    const { store: clone } = await owner.post(`/api/stores/${store.id}/duplicate`, { name: 'Spare Mart' });
    expect(await auditOf(store.id)).toEqual([{ actor_user_id: 'owner', action: 'store.duplicate', target: clone.id, detail: 'Spare Mart (spare-mart)' }]);
    // the copy starts with a log of its own, empty
    expect(await auditOf(clone.id)).toEqual([]);
  });

  it('store.import: on the store the bundle became', async () => {
    const { store } = await owner.post('/api/stores/import', { format: 'storemap.export/1', store: { name: 'Restored Mart' }, floors: [] });
    expect(await auditOf(store.id)).toEqual([{ actor_user_id: 'owner', action: 'store.import', target: '', detail: 'Restored Mart (restored-mart)' }]);
  });

  it('shopify.connect and shopify.disconnect: the shop domain — and the token nowhere', async () => {
    setShopifyFetch(shopifyStub());
    const { store } = await makeStore(owner);
    expect(await connect(owner, store.id)).toMatchObject({ connected: true, shop: 'acme.myshopify.com' });
    expect((await owner.fetch(`/api/stores/${store.id}/integrations/shopify`, { method: 'DELETE' })).status).toBe(200);
    expect(await auditOf(store.id)).toEqual([
      { actor_user_id: 'owner', action: 'shopify.connect', target: '', detail: 'acme.myshopify.com' },
      { actor_user_id: 'owner', action: 'shopify.disconnect', target: '', detail: 'acme.myshopify.com' },
    ]);
    expect(JSON.stringify(await rows(api.env, 'SELECT * FROM audit_log'))).not.toContain('shpatu_');
  });

  it('shopify.sync: a sync started by hand — the hourly job’s leaves no entry', async () => {
    setShopifyFetch(shopifyStub());
    const { store } = await makeStore(owner);
    await connect(owner, store.id);
    expect(await owner.post(`/api/stores/${store.id}/integrations/shopify/sync`, {})).toMatchObject({ created: 1, updated: 0 });
    expect((await auditOf(store.id)).map((e) => [e.action, e.target, e.detail])).toEqual([
      ['shopify.connect', '', 'acme.myshopify.com'],
      ['shopify.sync', '', '1 created, 0 updated'],
    ]);

    // the hourly job runs the same sync, for every connected store — as the runtime would call it
    await worker.scheduled(HOURLY, api.env, CRON_CTX);
    expect(await auditOf(store.id)).toHaveLength(2);
  });

  it('apikey.create and apikey.revoke: the label and the prefix — never the key', async () => {
    const { store } = await makeStore(owner);
    const made = await owner.post(`/api/stores/${store.id}/keys`, { name: 'Till' });
    expect((await owner.fetch(`/api/stores/keys/${made.key.id}`, { method: 'DELETE' })).status).toBe(200);
    const detail = `Till (${made.key.key_prefix})`;
    expect(await auditOf(store.id)).toEqual([
      { actor_user_id: 'owner', action: 'apikey.create', target: made.key.id, detail },
      { actor_user_id: 'owner', action: 'apikey.revoke', target: made.key.id, detail },
    ]);
    // the key itself, which is shown once and then never again, is in no column
    expect(made.api_key).toMatch(/^skm_[A-Za-z0-9]{48}$/);
    expect(JSON.stringify(await rows(api.env, 'SELECT * FROM audit_log'))).not.toContain(made.api_key.slice(10));
  });
});

describe('an action that does not come off leaves no entry', () => {
  it('a role change: by a manager, for somebody who is not a member, to a role that does not exist', async () => {
    const { store } = await makeStore(owner);
    const manager = await api.signIn('manager');
    await api.signIn('bob');
    await addMember(api.env, store.id, 'manager', 'manager');
    await addMember(api.env, store.id, 'bob', 'stock');
    const refused = [
      [manager, 'bob', { role: 'manager' }],
      [owner, 'nobody', { role: 'manager' }],
      [owner, 'bob', { role: 'boss' }],
    ] as const;
    for (const [who, userId, body] of refused) {
      expect((await who.fetch(`/api/stores/${store.id}/members/${userId}`, { method: 'PATCH', headers: JSONH, body: JSON.stringify(body) })).status).not.toBe(200);
    }
    expect(await auditOf(store.id)).toEqual([]);
  });

  it('an invite: from a viewer, of a manager by a manager, of the owner themself, with a bad email', async () => {
    const { store } = await makeStore(owner);
    const manager = await api.signIn('manager');
    const viewer = await api.signIn('viewer');
    await addMember(api.env, store.id, 'manager', 'manager');
    await addMember(api.env, store.id, 'viewer', 'viewer');
    for (const [who, body] of [
      [viewer, { email: 'new@example.com', role: 'stock' }],
      [manager, { email: 'new@example.com', role: 'manager' }],
      [owner, { email: 'owner@example.com', role: 'stock' }],
      [owner, { email: 'not-an-email', role: 'stock' }],
    ] as const) {
      expect((await who.post(`/api/stores/${store.id}/members/invite`, body)).error).toBeTruthy();
    }
    expect(await auditOf(store.id)).toEqual([]);
    expect(await rows(api.env, 'SELECT id FROM invitations')).toEqual([]);
  });

  it('a removal: of a manager by a manager, of the owner, of somebody who is not a member', async () => {
    const { store } = await makeStore(owner);
    const manager = await api.signIn('manager');
    await addMember(api.env, store.id, 'manager', 'manager');
    const remove = (userId: string) => manager.fetch(`/api/stores/${store.id}/members/${userId}`, { method: 'DELETE' }).then((r) => r.status);
    expect(await remove('manager')).toBe(403); // managers cannot remove each other
    expect(await remove('owner')).toBe(404);
    expect(await remove('nobody')).toBe(404);
    expect(await auditOf(store.id)).toEqual([]);
  });

  it('accepting an invitation as an account it was not sent to', async () => {
    const { store } = await makeStore(owner);
    const token = await invite(owner, store.id, 'bob@example.com', 'stock');
    const other = await api.signIn('other');
    expect((await other.post(`/api/invitations/${token}/accept`, {})).error).toMatch(/sign in with that account/);
    expect((await auditOf(store.id)).map((e) => e.action)).toEqual(['member.invite']);
  });

  it('deleting a store as a manager', async () => {
    const { store } = await makeStore(owner);
    const manager = await api.signIn('manager');
    await addMember(api.env, store.id, 'manager', 'manager');
    expect((await manager.fetch(`/api/stores/${store.id}`, { method: 'DELETE' })).status).toBe(404);
    expect(await auditOf(store.id)).toEqual([]);
  });

  it('deleting a store whose delete fails on the database', async () => {
    const { store } = await makeStore(owner);
    const counting = api.env.DB;
    (api.env as { DB: unknown }).DB = {
      prepare: (statement: string) => {
        if (statement.startsWith('DELETE FROM stores')) throw new Error('D1 is down');
        return counting.prepare(statement);
      },
      batch: (statements: D1PreparedStatement[]) => counting.batch(statements),
    };
    const res = await owner.fetch(`/api/stores/${store.id}`, { method: 'DELETE' });
    (api.env as { DB: unknown }).DB = counting;
    expect(res.status).toBe(500);
    // the store is still there — and so the log must not say it was deleted
    expect(await rows(api.env, 'SELECT id FROM stores WHERE id = ?', store.id)).toHaveLength(1);
    expect(await auditOf(store.id)).toEqual([]);
  });

  it('connecting Shopify with credentials it rejects, or disconnecting what was never connected', async () => {
    setShopifyFetch(shopifyStub());
    const { store } = await makeStore(owner);
    expect((await owner.post(`/api/stores/${store.id}/integrations/shopify`, { shop: 'acme.myshopify.com', token: '' })).error).toBeTruthy();
    setShopifyFetch(async () => new Response('no', { status: 401 }));
    expect((await connect(owner, store.id)).error).toMatch(/did not accept/);
    expect((await owner.fetch(`/api/stores/${store.id}/integrations/shopify`, { method: 'DELETE' })).status).toBe(200);
    expect(await auditOf(store.id)).toEqual([]);
  });

  it('a sync that fails, or one with nothing connected', async () => {
    setShopifyFetch(shopifyStub());
    const { store } = await makeStore(owner);
    expect((await owner.post(`/api/stores/${store.id}/integrations/shopify/sync`, {})).error).toBe('Shopify is not connected');
    await connect(owner, store.id);
    setShopifyFetch(async () => new Response('no', { status: 500 }));
    expect((await owner.post(`/api/stores/${store.id}/integrations/shopify/sync`, {})).error).toMatch(/sync failed/);
    expect((await auditOf(store.id)).map((e) => e.action)).toEqual(['shopify.connect']);
  });

  it('a 21st API key, revoking as somebody who is not the owner, revoking a key twice', async () => {
    const { store } = await makeStore(owner);
    const stock = await api.signIn('stock');
    await addMember(api.env, store.id, 'stock', 'stock'); // the catalogue role may make keys, as it may touch stock
    const made: { id: string }[] = [];
    for (let i = 0; i < 20; i++) made.push((await stock.post(`/api/stores/${store.id}/keys`, { name: `Key ${i}` })).key);
    expect((await owner.post(`/api/stores/${store.id}/keys`, { name: 'One too many' })).error).toBe('Too many API keys');

    const key = made[0];
    expect((await stock.fetch(`/api/stores/keys/${key.id}`, { method: 'DELETE' })).status).toBe(404); // revoking is the owner's alone
    const revoke = () => owner.fetch(`/api/stores/keys/${key.id}`, { method: 'DELETE' }).then((r) => r.status);
    expect(await revoke()).toBe(200);
    expect(await revoke()).toBe(200); // nothing left to revoke — and nothing new to say

    const log = await auditOf(store.id);
    expect(log.map((e) => [e.action, e.actor_user_id])).toEqual([...Array.from({ length: 20 }, () => ['apikey.create', 'stock']), ['apikey.revoke', 'owner']]);
  });

  it('importing something that is not a transfer bundle', async () => {
    expect((await owner.post('/api/stores/import', { hello: 'there' })).error).toBe('Not a StoreMap export file');
    expect(await rows(api.env, 'SELECT id FROM audit_log')).toEqual([]);
  });
});

describe('the log itself', () => {
  it('an action still comes off when its entry cannot be written', async () => {
    const { store } = await makeStore(owner);
    await api.env.DB.prepare('DROP TABLE audit_log').run();
    const { inviteUrl } = await owner.post(`/api/stores/${store.id}/members/invite`, { email: 'bob@example.com', role: 'stock' });
    expect(inviteUrl).toMatch(/^http:\/\/map\.example\/invite\//);
    expect(await rows(api.env, 'SELECT email FROM invitations')).toEqual([{ email: 'bob@example.com' }]);
    // …and the failure is in the log of the Worker, not silently dropped
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('[audit] could not record member.invite'), expect.stringContaining('no such table'));
  });
});

describe('GET /api/stores/:id/audit', () => {
  /** `invites` invitations, the last one the newest entry of the log. */
  async function busy(storeId: string, invites: number) {
    for (let i = 0; i < invites; i++) await owner.post(`/api/stores/${storeId}/members/invite`, { email: `p${i}@example.com`, role: 'viewer' });
  }

  it('is for managers and owners: a member below that rank gets 403, an outsider the 404 of a missing store, nobody unsigned in', async () => {
    const { store } = await makeStore(owner);
    const stranger = await api.signIn('stranger');
    const page = `/api/stores/${store.id}/audit`;
    for (const role of ['viewer', 'stock', 'layout']) {
      const member = await api.signIn(role);
      await addMember(api.env, store.id, role, role);
      // they may use the store's other routes — so this one tells them it is not for them, not that the store is not there
      expect(await member.fetch(page).then(async (r) => [r.status, await r.json()])).toEqual([403, { error: 'Only managers and owners can see the activity log' }]);
    }
    expect((await stranger.fetch(page)).status).toBe(404);
    expect(await api.anon.fetch(page).then(async (r) => [r.status, await r.json()])).toEqual([401, { error: 'Authentication required' }]);
    const manager = await api.signIn('manager');
    await addMember(api.env, store.id, 'manager', 'manager');
    expect((await manager.fetch(page)).status).toBe(200);
    expect((await owner.fetch(page)).status).toBe(200);
  });

  it('answers { entries, more }: the newest first, each saying who did it, and `before` carrying on from the last one', async () => {
    const { store } = await makeStore(owner);
    await api.env.DB.prepare("UPDATE users SET name = 'Ana' WHERE id = 'owner'").run();
    await busy(store.id, 5);
    const now = Math.floor(Date.now() / 1000);

    const page = await owner.json(`/api/stores/${store.id}/audit?limit=2`);
    expect(page.entries.map((e: { target: string }) => e.target)).toEqual(['p4@example.com', 'p3@example.com']);
    expect(page.more).toBe(true);
    expect(page.entries[0]).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/), action: 'member.invite', actor_id: 'owner', actor_name: 'Ana', actor_email: 'owner@example.com',
      target: 'p4@example.com', target_name: '', detail: 'viewer', created_at: expect.any(Number),
    });
    expect(Math.abs(page.entries[0].created_at - now)).toBeLessThanOrEqual(2);

    const rest = await owner.json(`/api/stores/${store.id}/audit?limit=2&before=${page.entries.at(-1).id}`);
    expect(rest.entries.map((e: { target: string }) => e.target)).toEqual(['p2@example.com', 'p1@example.com']);
    expect(rest.more).toBe(true);
    const end = await owner.json(`/api/stores/${store.id}/audit?limit=2&before=${rest.entries.at(-1).id}`);
    expect(end).toEqual({ entries: [expect.objectContaining({ target: 'p0@example.com' })], more: false });
  });

  it('names the member a role change was about', async () => {
    const { store } = await makeStore(owner);
    await api.signIn('bob');
    await api.env.DB.prepare("UPDATE users SET name = 'Bob' WHERE id = 'bob'").run();
    await addMember(api.env, store.id, 'bob', 'stock');
    await owner.patch(`/api/stores/${store.id}/members/bob`, { role: 'manager' });
    const { entries } = await owner.json(`/api/stores/${store.id}/audit`);
    expect(entries[0]).toMatchObject({ action: 'member.role', actor_name: 'owner', target: 'bob', target_name: 'Bob', detail: 'stock → manager' });
  });

  it('lists 30 at a time when that is what is asked for', async () => {
    const { store } = await makeStore(owner);
    await busy(store.id, 35);
    const page = await owner.json(`/api/stores/${store.id}/audit?limit=30`);
    expect(page.entries).toHaveLength(30);
    expect(page.more).toBe(true);
  });

  it('says "a removed account" for an actor whose account is gone', async () => {
    const { store } = await makeStore(owner);
    const manager = await api.signIn('manager');
    await addMember(api.env, store.id, 'manager', 'manager');
    await invite(manager, store.id, 'bob@example.com', 'viewer');
    await api.env.DB.prepare("DELETE FROM users WHERE id = 'manager'").run(); // their membership goes with them
    const { entries } = await owner.json(`/api/stores/${store.id}/audit`);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ action: 'member.invite', actor_id: 'manager', actor_name: 'a removed account', actor_email: '' });
  });

  it('is an empty page for a store that has done nothing yet', async () => {
    const { store } = await makeStore(owner);
    expect(await owner.json(`/api/stores/${store.id}/audit`)).toEqual({ entries: [], more: false });
  });
});
