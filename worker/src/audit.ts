/**
 * The audit log: who did what to a store. A route records its action once the
 * action has succeeded — never before, and never when it was refused. The log
 * is kept for the people who run the store, so recording is best-effort: it
 * must not fail the request it describes.
 */
import type { Env } from './config';
import { all, first, run, type D1Row } from './db';
import { newId } from './util';

/**
 * Every action the log records, and what each keeps:
 *  - member.invite       target: the email invited · detail: the role
 *  - member.role         target: the member's user id · detail: "stock → manager"
 *  - member.remove       target: the member's user id · detail: the role they had
 *  - member.join         an invitation accepted · target: the joiner's user id · detail: the role
 *  - store.delete        detail: "Name (slug)"
 *  - store.duplicate     on the store that was copied · target: the copy's id · detail: the copy's "Name (slug)"
 *  - store.import        a transfer bundle restored · detail: "Name (slug)"
 *  - shopify.connect     detail: the shop domain
 *  - shopify.disconnect  detail: the shop domain
 *  - shopify.sync        a sync started by hand, never the hourly one · detail: "12 created, 30 updated"
 *  - apikey.create       target: the key's id · detail: "label (prefix)" — never the key itself
 *  - apikey.revoke       as create
 * The frontend's activity list (frontend/src/types.ts) knows the same names.
 */
export const AUDIT_ACTIONS = [
  'member.invite', 'member.role', 'member.remove', 'member.join',
  'store.delete', 'store.duplicate', 'store.import',
  'shopify.connect', 'shopify.disconnect', 'shopify.sync',
  'apikey.create', 'apikey.revoke',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** How the store.* entries name a store. */
export const storeLabel = (store: D1Row): string => `${store.name} (${store.slug})`;

export interface AuditEvent {
  storeId: string;
  actorId: string;
  action: AuditAction;
  /** What it was done to: a user id, an email, a key's id… */
  target?: string;
  /** A short summary of it (AUDIT_ACTIONS above says what each action keeps). */
  detail?: string;
}

/** What one entry may hold: a summary, not a copy of what was sent. */
const DETAIL_MAX = 500;
const TARGET_MAX = 200;

/**
 * Write one entry. Never throws: a log that cannot be written is reported
 * (here, once) and the request goes on to answer for the action itself.
 */
export async function recordAudit(env: Env, event: AuditEvent): Promise<void> {
  try {
    await run(
      env,
      `INSERT INTO audit_log (id, store_id, actor_user_id, action, target, detail) VALUES (?, ?, ?, ?, ?, ?)`,
      newId(), String(event.storeId), String(event.actorId), event.action,
      String(event.target ?? '').slice(0, TARGET_MAX), String(event.detail ?? '').slice(0, DETAIL_MAX)
    );
  } catch (err) {
    console.error(`[audit] could not record ${event.action} on store ${event.storeId}:`, (err as Error).message);
  }
}

/** An account that no longer exists is still an actor — named as this. */
export const REMOVED_ACCOUNT = 'a removed account';

/** The actions whose target is an account, so the entry names it too. */
const ACCOUNT_TARGETS = ['member.role', 'member.remove', 'member.join'] as const;

/** One entry as it is listed: the row, with the people in it named. */
export interface AuditEntry {
  id: string;
  action: AuditAction;
  actor_id: string;
  /** The actor's display name — REMOVED_ACCOUNT once their account is gone. */
  actor_name: string;
  actor_email: string;
  target: string;
  /** The target's display name where the target is an account ('' otherwise). */
  target_name: string;
  detail: string;
  /** Seconds since the epoch. */
  created_at: number;
}

/** The most one page holds, whatever is asked for. */
const MAX_LIMIT = 200;

/**
 * One page of a store's log, newest first. `before` is the id of the last
 * entry already listed: the page is whatever comes older than that, so a log
 * that grows while it is being read is paged without an entry repeated or
 * skipped.
 *
 * Entries are ordered by when they were written. created_at is whole seconds
 * and an id is random, so entries written in one second are told apart by the
 * row's place in the table (rowid — the log only ever grows).
 */
export async function listAudit(
  env: Env,
  storeId: string,
  { limit = 50, before }: { limit?: number; before?: string } = {}
): Promise<{ entries: AuditEntry[]; more: boolean }> {
  // 1..MAX_LIMIT entries; anything else is a request for the default
  const size = Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit) || 50));
  let cursor: { createdAt: number; seq: number } | null = null;
  if (before) {
    const last = await first(env, 'SELECT created_at, rowid AS seq FROM audit_log WHERE id = ? AND store_id = ?', before, storeId);
    // a cursor that names no entry of this store has nothing after it
    if (!last) return { entries: [], more: false };
    cursor = { createdAt: Number(last.created_at), seq: Number(last.seq) };
  }
  const rows = await all(
    env,
    `SELECT a.id, a.action, a.actor_user_id, a.target, a.detail, a.created_at,
            COALESCE(NULLIF(u.name, ''), u.email, ?) AS actor_name,
            COALESCE(u.email, '') AS actor_email,
            CASE WHEN a.action IN (${ACCOUNT_TARGETS.map(() => '?').join(', ')})
                 THEN COALESCE(NULLIF(t.name, ''), t.email, ?) ELSE '' END AS target_name
     FROM audit_log a
     LEFT JOIN users u ON u.id = a.actor_user_id
     LEFT JOIN users t ON t.id = a.target
     WHERE a.store_id = ?
       ${cursor ? 'AND (a.created_at < ? OR (a.created_at = ? AND a.rowid < ?))' : ''}
     ORDER BY a.created_at DESC, a.rowid DESC
     LIMIT ?`,
    REMOVED_ACCOUNT, ...ACCOUNT_TARGETS, REMOVED_ACCOUNT, String(storeId),
    ...(cursor ? [cursor.createdAt, cursor.createdAt, cursor.seq] : []),
    size + 1
  );
  // named field by field rather than cast: D1's rows are all `unknown` to the
  // compiler, and a column renamed in the query must not slip through as undefined
  const entries = rows.slice(0, size).map(
    (r): AuditEntry => ({
      id: String(r.id),
      action: r.action as AuditAction, // the routes write none but AUDIT_ACTIONS; the compiler cannot see that
      actor_id: String(r.actor_user_id),
      actor_name: String(r.actor_name),
      actor_email: String(r.actor_email),
      target: String(r.target),
      target_name: String(r.target_name),
      detail: String(r.detail),
      created_at: Number(r.created_at),
    })
  );
  // one row past the page says whether another page is waiting
  return { entries, more: rows.length > size };
}
