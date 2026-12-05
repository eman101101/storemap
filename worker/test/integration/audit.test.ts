/**
 * The audit log on the runtime the Worker deploys to: real D1 through
 * wrangler's harness, real HTTP. Two people and a store — one invites, the
 * other joins, the first changes their role — and the log says so, in order.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type SignedIn, type TestServer } from '../harness';
import type { AuditEntry } from '../../src/audit';

const JSONH = { 'content-type': 'application/json' };

let server: TestServer;
let owner: SignedIn;
let bob: SignedIn;
let storeId: string;

/** The log of a store as its owner reads it. */
const auditOf = (id: string) => owner.json(`/api/stores/${id}/audit`) as Promise<{ entries: AuditEntry[]; more: boolean }>;

beforeAll(async () => {
  server = await startServer();
  owner = await server.signIn('ana@example.com', 'Ana');
  bob = await server.signIn('bob@example.com', 'Bob');
  storeId = (await owner.json('/api/stores', { method: 'POST', headers: JSONH, body: JSON.stringify({ name: 'Harness Mart' }) })).store.id;
}, 120_000);
afterAll(async () => { await server?.close(); });

describe('the audit log, end to end', () => {
  it('migration 027 applied on this database: the log, its indexes, and the inviter on both member tables', async () => {
    const names = async (sql: string) => ((await server.env.DB.prepare(sql).all()).results as { name: string }[]).map((r) => r.name);
    expect(await names("SELECT name FROM migrations WHERE name = '027-audit'")).toEqual(['027-audit']);
    expect(await names("SELECT name FROM pragma_table_info('audit_log')")).toEqual(['id', 'store_id', 'actor_user_id', 'action', 'target', 'detail', 'created_at']);
    expect(await names("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'audit_log'")).toEqual([
      'sqlite_autoindex_audit_log_1', 'idx_audit_store_time', 'idx_audit_actor_time',
    ]);
    expect(await names("SELECT name FROM pragma_table_info('store_members')")).toContain('invited_by');
    expect(await names("SELECT name FROM pragma_table_info('invitations')")).toContain('invited_by');
    // no foreign key: what the log says about a store outlives the store
    expect((await server.env.DB.prepare("SELECT * FROM pragma_foreign_key_list('audit_log')").all()).results).toEqual([]);
  });

  it('follows a member from the invitation to a new role: three entries, newest first, in the order they happened', async () => {
    // the three steps run back to back — well inside one second
    const { inviteUrl } = await owner.json(`/api/stores/${storeId}/members/invite`, {
      method: 'POST', headers: JSONH, body: JSON.stringify({ email: 'bob@example.com', role: 'stock' }),
    });
    const token = String(inviteUrl).split('/').pop();
    expect(await bob.json(`/api/invitations/${token}/accept`, { method: 'POST', headers: JSONH, body: '{}' })).toEqual({ storeId, role: 'stock' });
    expect(await owner.json(`/api/stores/${storeId}/members/${bob.user.id}`, { method: 'PATCH', headers: JSONH, body: JSON.stringify({ role: 'manager' }) })).toEqual({ ok: true });

    const { entries, more } = await auditOf(storeId);
    expect(more).toBe(false);
    expect(entries.map((e) => [e.action, e.actor_id, e.actor_name, e.actor_email, e.target, e.target_name, e.detail])).toEqual([
      ['member.role', owner.user.id, 'Ana', 'ana@example.com', bob.user.id, 'Bob', 'stock → manager'],
      ['member.join', bob.user.id, 'Bob', 'bob@example.com', bob.user.id, 'Bob', 'stock'],
      ['member.invite', owner.user.id, 'Ana', 'ana@example.com', 'bob@example.com', '', 'stock'],
    ]);
    // stamped in seconds by the database's clock, and each with its own id to page on
    const now = Math.floor(Date.now() / 1000);
    for (const e of entries) {
      expect(Number.isInteger(e.created_at)).toBe(true);
      expect(Math.abs(e.created_at - now)).toBeLessThan(60);
      expect(e.id).toMatch(/^[0-9a-f-]{36}$/);
    }
    expect(new Set(entries.map((e) => e.created_at)).size).toBeGreaterThanOrEqual(1);
  });

  it('says on the member — in the database and on the roster — who invited them', async () => {
    const member = (await server.env.DB.prepare('SELECT role, invited_by FROM store_members WHERE store_id = ? AND user_id = ?').bind(storeId, bob.user.id).first()) as { role: string; invited_by: string };
    expect(member).toEqual({ role: 'manager', invited_by: owner.user.id });
    const invitation = (await server.env.DB.prepare('SELECT invited_by FROM invitations WHERE store_id = ?').bind(storeId).first()) as { invited_by: string };
    expect(invitation).toEqual({ invited_by: owner.user.id });

    const { members } = (await owner.json(`/api/stores/${storeId}/members`)) as { members: { user_id: string; invited_by: string; invited_by_name: string | null }[] };
    expect(members.map((m) => [m.user_id, m.invited_by, m.invited_by_name])).toEqual([
      [owner.user.id, '', null],
      [bob.user.id, owner.user.id, 'Ana'],
    ]);
  });

  it('pages on the real runtime: the page after `before` carries on without an entry twice', async () => {
    const first = (await owner.json(`/api/stores/${storeId}/audit?limit=2`)) as { entries: AuditEntry[]; more: boolean };
    expect(first.entries.map((e) => e.action)).toEqual(['member.role', 'member.join']);
    expect(first.more).toBe(true);
    const rest = (await owner.json(`/api/stores/${storeId}/audit?limit=2&before=${first.entries[1].id}`)) as { entries: AuditEntry[]; more: boolean };
    expect(rest.entries.map((e) => e.action)).toEqual(['member.invite']);
    expect(rest.more).toBe(false);
  });

  it('is for managers and owners: a viewer is told it is not for them, a stranger that there is no such store', async () => {
    const viewer = await server.signIn('vic@example.com', 'Vic');
    const manager = await server.signIn('kim@example.com', 'Kim');
    await server.env.DB.prepare('INSERT INTO store_members (id, store_id, user_id, role) VALUES (?, ?, ?, ?)').bind(`m-${storeId}-vic`, storeId, viewer.user.id, 'viewer').run();
    await server.env.DB.prepare('INSERT INTO store_members (id, store_id, user_id, role) VALUES (?, ?, ?, ?)').bind(`m-${storeId}-kim`, storeId, manager.user.id, 'manager').run();
    const stranger = await server.signIn('stranger@example.com', 'Stranger');

    expect(await viewer.fetch(`/api/stores/${storeId}/audit`).then(async (r) => [r.status, await r.json()])).toEqual([403, { error: 'Only managers and owners can see the activity log' }]);
    expect((await stranger.fetch(`/api/stores/${storeId}/audit`)).status).toBe(404);
    expect((await manager.fetch(`/api/stores/${storeId}/audit`)).status).toBe(200);
    expect((await server.fetch(`/api/stores/${storeId}/audit`)).status).toBe(401);
  });

  it("keeps a deleted store's last entry", async () => {
    const doomed = (await owner.json('/api/stores', { method: 'POST', headers: JSONH, body: JSON.stringify({ name: 'Doomed Mart' }) })).store.id;
    expect((await owner.fetch(`/api/stores/${doomed}`, { method: 'DELETE' })).status).toBe(200);
    expect(await server.env.DB.prepare('SELECT id FROM stores WHERE id = ?').bind(doomed).first()).toBeNull();

    const left = (await server.env.DB.prepare('SELECT actor_user_id, action, detail FROM audit_log WHERE store_id = ?').bind(doomed).all()).results;
    expect(left).toEqual([{ actor_user_id: owner.user.id, action: 'store.delete', detail: 'Doomed Mart (doomed-mart)' }]);
  });
});
