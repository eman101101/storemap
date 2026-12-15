/**
 * The audit log (src/audit.ts) and its migration: what recording an event
 * leaves in the database, that recording can never fail the request it
 * describes, and how the log is listed — newest first, in pages that neither
 * repeat nor skip.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Env } from '../src/config';
import { migrate } from '../src/migrate';
import { sqliteEnv, insertUser } from './helpers/d1';
import { recordAudit, listAudit } from '../src/audit';
import { AUDIT_ACTIONS } from '../../shared/auditActions';

afterEach(() => vi.restoreAllMocks());

/** A migrated database with three accounts (an account's name is its id here). */
async function fresh() {
  const { env, close } = sqliteEnv();
  await migrate(env);
  for (const id of ['ana', 'bob', 'cal']) await insertUser(env, id);
  return { env, close };
}

/** A database as 026 left it: no log, no inviter on a member or an invitation. */
async function at026() {
  const { env, close } = await fresh();
  await env.DB.prepare('DROP TABLE audit_log').run(); // its two indexes go with it
  await env.DB.prepare("DELETE FROM migrations WHERE name = '027-audit'").run();
  for (const table of ['store_members', 'invitations']) await env.DB.prepare(`ALTER TABLE ${table} DROP COLUMN invited_by`).run();
  return { env, close };
}

const columns = async (env: Env, table: string) =>
  ((await env.DB.prepare("SELECT name FROM pragma_table_info(?)").bind(table).all()).results as { name: string }[]).map((r) => r.name);
const ledger = async (env: Env) =>
  ((await env.DB.prepare("SELECT name FROM migrations WHERE name = '027-audit'").all()).results as { name: string }[]).map((r) => r.name);
/** The inviter one row names — `where` picks the row of a table that keeps one. */
const inviterOn = async (env: Env, table: 'store_members' | 'invitations', where: string) =>
  ((await env.DB.prepare(`SELECT invited_by FROM ${table} WHERE ${where}`).first()) as { invited_by: string } | null)?.invited_by;
const logRows = (env: Env) =>
  env.DB.prepare('SELECT id, store_id, actor_user_id, action, target, detail, created_at FROM audit_log ORDER BY rowid').all().then((r) => r.results as Record<string, unknown>[]);

describe('migration 027-audit', () => {
  it('applies on a fresh database: the log, its two indexes, and the inviter on both member tables', async () => {
    const { env, close } = await fresh();
    expect(await ledger(env)).toEqual(['027-audit']);
    expect(await columns(env, 'audit_log')).toEqual(['id', 'store_id', 'actor_user_id', 'action', 'target', 'detail', 'created_at']);
    expect(await columns(env, 'store_members')).toContain('invited_by');
    expect(await columns(env, 'invitations')).toContain('invited_by');
    // (sqlite_autoindex_audit_log_1 is the id's own, which every TEXT PRIMARY KEY gets)
    const indexes = (await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'audit_log'").all()).results as { name: string }[];
    expect(indexes.map((i) => i.name)).toEqual(['sqlite_autoindex_audit_log_1', 'idx_audit_store_time', 'idx_audit_actor_time']);

    // a row is stamped as integer seconds by the database itself…
    await recordAudit(env, { storeId: 's1', actorId: 'ana', action: 'member.invite' });
    const [row] = await logRows(env);
    expect(typeof row.created_at).toBe('number');
    expect(row.created_at).toBeGreaterThanOrEqual(Math.floor(Date.now() / 1000) - 2);
    expect(row.created_at).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 2);
    // …and defaults an event's optional parts to empty text
    expect(row).toMatchObject({ store_id: 's1', actor_user_id: 'ana', action: 'member.invite', target: '', detail: '' });

    // the log outlives what it describes: nothing in it points at a store
    const fks = (await env.DB.prepare("SELECT * FROM pragma_foreign_key_list('audit_log')").all()).results;
    expect(fks).toEqual([]);
    close();
  });

  it('is tolerated on a re-run', async () => {
    const { env, close } = await fresh();
    await migrate(env);
    await migrate(env);
    expect(await ledger(env)).toEqual(['027-audit']);
    expect(await columns(env, 'audit_log')).toHaveLength(7); // nothing was added twice
    close();
  });

  it('upgrades a database that is at 026: members and invitations come out with no inviter', async () => {
    const { env, close } = await at026();
    await insertUser(env, 'owner');
    await env.DB.prepare("INSERT INTO stores (id, owner_id, name, slug) VALUES ('s1', 'owner', 'Shop', 'shop')").run();
    await env.DB.prepare("INSERT INTO store_members (id, store_id, user_id, role) VALUES ('m1', 's1', 'ana', 'stock')").run();
    await env.DB.prepare(
      `INSERT INTO invitations (id, store_id, email, role, token_hash, expires_at) VALUES ('i1', 's1', 'bob@example.com', 'viewer', 'h', '2099-01-01')`
    ).run();
    expect(await columns(env, 'store_members')).not.toContain('invited_by');

    await migrate(env);

    expect(await ledger(env)).toEqual(['027-audit']);
    expect(await inviterOn(env, 'store_members', "id = 'm1'")).toBe('');
    expect(await inviterOn(env, 'invitations', "id = 'i1'")).toBe('');
    // and what is written from now on names its inviter
    await env.DB.prepare("UPDATE invitations SET invited_by = 'owner' WHERE id = 'i1'").run();
    expect(await inviterOn(env, 'invitations', "id = 'i1'")).toBe('owner');
    close();
  });

  it('finishes, on real SQLite, a run another cold start left after its first statement', async () => {
    const { env, close } = await at026();
    // 027's first ALTER was applied by another isolate a moment earlier; the rest never ran
    await env.DB.prepare("ALTER TABLE store_members ADD COLUMN invited_by TEXT NOT NULL DEFAULT ''").run();

    await migrate(env); // "duplicate column name" — tolerated, and the rest still lands

    expect(await columns(env, 'invitations')).toContain('invited_by');
    expect(await columns(env, 'audit_log')).toHaveLength(7);
    expect(await ledger(env)).toEqual(['027-audit']);
    close();
  });
});

describe('the actions the log knows', () => {
  it('are the ones the routes record', () => {
    expect(AUDIT_ACTIONS).toEqual([
      'member.invite', 'member.role', 'member.remove', 'member.join',
      'store.delete', 'store.duplicate', 'store.import',
      'shopify.connect', 'shopify.disconnect', 'shopify.sync',
      'google.connect', 'google.disconnect',
      'order.create', 'order.send', 'order.receive', 'order.cancel', 'stock.count',
      'apikey.create', 'apikey.revoke',
    ]);
  });
});

describe('recordAudit', () => {
  it('writes one row per event: the store, the actor, the action, what it was done to and the detail', async () => {
    const { env, close } = await fresh();
    await recordAudit(env, { storeId: 's1', actorId: 'ana', action: 'member.invite', target: 'bob@example.com', detail: 'stock' });
    await recordAudit(env, { storeId: 's1', actorId: 'ana', action: 'member.role', target: 'bob', detail: 'stock → manager' });
    const rows = await logRows(env);
    expect(rows.map((r) => [r.store_id, r.actor_user_id, r.action, r.target, r.detail])).toEqual([
      ['s1', 'ana', 'member.invite', 'bob@example.com', 'stock'],
      ['s1', 'ana', 'member.role', 'bob', 'stock → manager'],
    ]);
    expect(new Set(rows.map((r) => r.id)).size).toBe(2);
    close();
  });

  it('bounds what it keeps: 500 characters of detail, 200 of target', async () => {
    const { env, close } = await fresh();
    await recordAudit(env, { storeId: 's1', actorId: 'ana', action: 'store.delete', target: 't'.repeat(5000), detail: 'd'.repeat(5000) });
    const [row] = await logRows(env);
    expect(String(row.detail)).toBe('d'.repeat(500));
    expect(String(row.target)).toBe('t'.repeat(200));
    close();
  });

  it('never fails the caller when the write does — and says so in the log', async () => {
    const { env, close } = await fresh();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await env.DB.prepare('DROP TABLE audit_log').run();
    await expect(recordAudit(env, { storeId: 's1', actorId: 'ana', action: 'store.delete', detail: 'Shop (shop)' })).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0])).toContain('store.delete');
    expect(String(error.mock.calls[0])).toContain('no such table');
    close();
  });
});

/** Write log rows directly — in the order, and with the timestamps, a test chooses. */
function seed(env: Env, rows: { id: string; at: number; store?: string; actor?: string; action?: string; target?: string; detail?: string }[]) {
  for (const r of rows) {
    env.DB.prepare('INSERT INTO audit_log (id, store_id, actor_user_id, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(r.id, r.store ?? 's1', r.actor ?? 'ana', r.action ?? 'member.invite', r.target ?? '', r.detail ?? '', r.at)
      .run();
  }
}

describe('listAudit', () => {
  /** Six rows of one store — in two seconds of three, written in an order their ids do not follow — and two of another. */
  async function busy() {
    const { env, close } = await fresh();
    seed(env, [
      { id: 'x1', at: 1000 }, { id: 'a9', at: 1000 }, { id: 'm5', at: 1000 },
      { id: 'b2', at: 2000 }, { id: 'z8', at: 2000 },
      { id: 'c3', at: 3000 },
      { id: 'o1', at: 3500, store: 's2' }, { id: 'o2', at: 1000, store: 's2' },
    ]);
    return { env, close };
  }
  const ids = (entries: { id: string }[]) => entries.map((e) => e.id);

  it('lists a store’s log newest first — and entries written in the same second in the order they were written', async () => {
    const { env, close } = await busy();
    const { entries, more } = await listAudit(env, 's1');
    // the ids of the first second sort x1, m5, a9: had they broken the tie, a9 would come last
    expect(ids(entries)).toEqual(['c3', 'z8', 'b2', 'm5', 'a9', 'x1']);
    expect(more).toBe(false);
    close();
  });

  it('gives each entry its actor’s name and email', async () => {
    const { env, close } = await fresh();
    seed(env, [{ id: 'e1', at: 1000, actor: 'ana' }]);
    const [entry] = (await listAudit(env, 's1')).entries;
    expect(entry).toEqual({
      id: 'e1', action: 'member.invite', actor_id: 'ana', actor_name: 'ana', actor_email: 'ana@example.com',
      target: '', target_name: '', detail: '', created_at: 1000,
    });
    close();
  });

  it('names an actor with no display name by their email', async () => {
    const { env, close } = await fresh();
    await env.DB.prepare("UPDATE users SET name = '' WHERE id = 'ana'").run();
    seed(env, [{ id: 'e1', at: 1000, actor: 'ana' }]);
    expect((await listAudit(env, 's1')).entries[0]).toMatchObject({ actor_name: 'ana@example.com', actor_email: 'ana@example.com' });
    close();
  });

  it('shows an actor whose account is gone as "a removed account"', async () => {
    const { env, close } = await fresh();
    seed(env, [{ id: 'e1', at: 1000, actor: 'ana' }]);
    await env.DB.prepare("DELETE FROM users WHERE id = 'ana'").run();
    expect((await listAudit(env, 's1')).entries[0]).toMatchObject({ actor_id: 'ana', actor_name: 'a removed account', actor_email: '' });
    close();
  });

  it('names the member an entry is about — by name, by email, or as removed — and nothing else', async () => {
    const { env, close } = await fresh();
    await env.DB.prepare("UPDATE users SET name = '' WHERE id = 'cal'").run();
    await env.DB.prepare("DELETE FROM users WHERE id = 'bob'").run();
    seed(env, [
      { id: 'r1', at: 4000, action: 'member.role', target: 'ana' },
      { id: 'r2', at: 3000, action: 'member.remove', target: 'cal' },
      { id: 'r3', at: 2000, action: 'member.join', target: 'bob' },
      { id: 'r4', at: 1000, action: 'member.invite', target: 'ana@example.com' },
    ]);
    const { entries } = await listAudit(env, 's1');
    expect(entries.map((e) => [e.action, e.target, e.target_name])).toEqual([
      ['member.role', 'ana', 'ana'],
      ['member.remove', 'cal', 'cal@example.com'],
      ['member.join', 'bob', 'a removed account'],
      ['member.invite', 'ana@example.com', ''],
    ]);
    close();
  });

  it('pages by the last entry shown: no entry twice, none left out — whatever lands meanwhile', async () => {
    const { env, close } = await busy();
    const first = await listAudit(env, 's1', { limit: 2 });
    expect(ids(first.entries)).toEqual(['c3', 'z8']);
    expect(first.more).toBe(true);
    // written after that page was read: older than its last entry, so the next page must still have it
    seed(env, [{ id: 'late', at: 1500 }]);

    const seen: string[] = [];
    let page = first;
    while (true) {
      seen.push(...ids(page.entries));
      if (!page.more) break;
      page = await listAudit(env, 's1', { limit: 2, before: page.entries.at(-1)!.id });
    }
    expect(seen).toEqual(['c3', 'z8', 'b2', 'late', 'm5', 'a9', 'x1']);
    close();
  });

  it('answers a cursor that names no entry of this store with an empty page', async () => {
    const { env, close } = await busy();
    expect(await listAudit(env, 's1', { before: 'no-such-entry' })).toEqual({ entries: [], more: false });
    // the cursor is an id of the log it pages: another store's entry is none of this one's
    expect(await listAudit(env, 's1', { before: 'o1' })).toEqual({ entries: [], more: false });
    close();
  });

  it('keeps a page between one entry and 200, and takes anything else as the default', async () => {
    const { env, close } = await busy();
    seed(env, Array.from({ length: 300 }, (_, i) => ({ id: `n${String(i).padStart(3, '0')}`, at: 9000 })));
    const size = async (limit?: number) => (await listAudit(env, 's1', { limit })).entries.length;
    expect(await size()).toBe(50);
    expect(await size(0)).toBe(50);
    expect(await size(Number.NaN)).toBe(50);
    expect(await size(-5)).toBe(1);
    expect(await size(2.7)).toBe(2);
    expect(await size(100_000)).toBe(200);
    close();
  });
});
