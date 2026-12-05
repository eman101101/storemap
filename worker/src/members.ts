/**
 * Store organization on the Worker: roles, and what a caller's role lets them
 * reach (the guards in ownership.ts build on callerHolds), and invitations.
 */
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { AuthedEnv, Env } from './config';
import { all, first, run, type D1Row } from './db';
import { newId, randomToken, sha256Hex } from './util';
import type { UserRow } from './session';

export const ROLES: Record<string, number> = { viewer: 0, stock: 1, layout: 2, manager: 3, owner: 4 };
export const INVITE_ROLES = ['manager', 'layout', 'stock', 'viewer'];

export const roleAtLeast = (role: string, min: string): boolean => ROLES[role] >= ROLES[min];

/**
 * The least a caller must hold on a store: a rank on the ladder ('manager'),
 * or a capability checked by name (canEditCatalog). The Layout role outranks
 * Stock yet must not touch the catalogue, so the catalogue's gates check the
 * power, not the ladder position.
 */
export type Access = string | ((role: string) => boolean);

/** Whether the signed-in caller holds `min` on a store. */
export async function callerHolds<E extends AuthedEnv>(c: Context<E>, env: Env, storeId: unknown, min: Access): Promise<boolean> {
  const role = await roleForStore(env, c.get('user').id, String(storeId));
  return role !== null && (typeof min === 'function' ? min(role) : roleAtLeast(role, min));
}

/** The two write powers, checked by name: Layout has the map, Stock the
 *  catalogue, Manager and Owner both. */
export const canEditMap = (role: string): boolean => role === 'owner' || role === 'manager' || role === 'layout';
export const canEditCatalog = (role: string): boolean => role === 'owner' || role === 'manager' || role === 'stock';

/** Resolve the caller's role for a store, or null (owner_id = implicit owner). */
export async function roleForStore(env: Env, userId: string, storeId: string): Promise<string | null> {
  const member = await first(env, 'SELECT role FROM store_members WHERE store_id = ? AND user_id = ?', String(storeId), String(userId));
  if (member) return member.role as string;
  const owner = await first(env, 'SELECT 1 FROM stores WHERE id = ? AND owner_id = ?', String(storeId), String(userId));
  return owner ? 'owner' : null;
}

export interface MemberContext {
  store: D1Row;
  /** The caller's role — the routes that manage members need it, not just whether it is enough. */
  role: string;
}

/**
 * The store and the caller's role on it, when that role is at least `min`.
 * No such store, no membership and too low a role are all the same 404 — a
 * caller without access must not learn that the store exists.
 */
export async function memberStore<E extends AuthedEnv>(c: Context<E>, env: Env, storeId: unknown, min = 'stock'): Promise<MemberContext> {
  const store = await first(env, 'SELECT * FROM stores WHERE id = ?', String(storeId));
  const role = store ? await roleForStore(env, c.get('user').id, String(store.id)) : null;
  if (!store || role === null || !roleAtLeast(role, min)) throw new HTTPException(404, { message: 'Store not found' });
  return { store, role };
}

/** Every store the user can see (owned or a member of). */
export function storesForUser(env: Env, userId: string) {
  return all(
    env,
    `SELECT DISTINCT s.* FROM stores s
     LEFT JOIN store_members m ON m.store_id = s.id AND m.user_id = ?
     WHERE s.owner_id = ? OR m.user_id = ?
     ORDER BY s.created_at DESC`,
    String(userId), String(userId), String(userId)
  );
}

/** Members list: the implicit owner + explicit rows, with user info — and, for
 *  a member, who invited them (by display name; the owner was never invited). */
export async function listMembers(env: Env, storeId: string) {
  const owner = await first(
    env,
    `SELECT u.id AS user_id, u.email, u.name, 'owner' AS role, u.created_at AS joined_at,
            '' AS invited_by, NULL AS invited_by_name
     FROM stores s JOIN users u ON u.id = s.owner_id WHERE s.id = ?`,
    String(storeId)
  );
  const members = await all(
    env,
    `SELECT m.user_id, u.email, u.name, m.role, m.created_at AS joined_at,
            m.invited_by, COALESCE(NULLIF(inv.name, ''), inv.email) AS invited_by_name
     FROM store_members m JOIN users u ON u.id = m.user_id
     LEFT JOIN users inv ON inv.id = m.invited_by
     WHERE m.store_id = ? ORDER BY m.created_at`,
    String(storeId)
  );
  return owner ? [owner, ...members] : members;
}

/** Create an invitation; returns the raw token (only its hash is stored).
 *  `invitedBy` is the user id of who sent it. */
export async function createInvitation(env: Env, storeId: string, email: string, role: string, invitedBy = '', ttlHours = 48): Promise<string> {
  const token = randomToken(24);
  const expires = new Date(Date.now() + ttlHours * 3600_000).toISOString();
  await run(
    env,
    `INSERT INTO invitations (id, store_id, email, role, token_hash, expires_at, invited_by) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    newId(), String(storeId), email.toLowerCase().slice(0, 200), role, await sha256Hex(token), expires, String(invitedBy)
  );
  return token;
}

/** Look up a live invitation by raw token; null when missing/expired/used. */
export async function findInvitation(env: Env, token: string) {
  const inv = await first(
    env,
    'SELECT i.*, s.name AS store_name FROM invitations i JOIN stores s ON s.id = i.store_id WHERE i.token_hash = ?',
    await sha256Hex(String(token || ''))
  );
  if (!inv || inv.accepted_at || new Date(String(inv.expires_at)).getTime() < Date.now()) return null;
  return inv;
}

/** What accepting an invitation came to: the membership gained, or the refusal (with its status). */
export type InvitationResult = { storeId: string; role: string } | { error: string; status: number };

/** Accept: signed-in email must match the invited email; burns the token. */
export async function acceptInvitation(env: Env, token: string, user: Pick<UserRow, 'id' | 'email'>): Promise<InvitationResult> {
  const inv = await findInvitation(env, token);
  if (!inv) return { error: 'This invitation is invalid or has expired.', status: 404 };
  if (String(user.email || '').toLowerCase() !== String(inv.email)) {
    return { error: `This invitation was sent to ${inv.email} — sign in with that account.`, status: 403 };
  }
  // The owner's authority comes from stores.owner_id, but roleForStore prefers
  // a members row — accepting an invite to their own store would downgrade
  // them to the invited role. Never let that happen.
  const owner = await first(
    env,
    'SELECT u.email AS email FROM stores s JOIN users u ON u.id = s.owner_id WHERE s.id = ?',
    inv.store_id
  );
  if (owner && String(owner.email).toLowerCase() === String(inv.email)) {
    return { error: 'This email owns the store and cannot join it as a member.', status: 403 };
  }
  // The invitation's sender is kept on the member. A member who takes a second
  // invitation keeps the inviter they already have when this one names none (it
  // was sent before senders were recorded) — an empty value never replaces one.
  await run(
    env,
    `INSERT INTO store_members (id, store_id, user_id, role, invited_by) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(store_id, user_id) DO UPDATE SET role = excluded.role,
       invited_by = CASE WHEN excluded.invited_by = '' THEN store_members.invited_by ELSE excluded.invited_by END`,
    newId(), inv.store_id, user.id, inv.role, String(inv.invited_by ?? '')
  );
  await run(env, `UPDATE invitations SET accepted_at = datetime('now') WHERE id = ?`, inv.id);
  return { storeId: String(inv.store_id), role: String(inv.role) };
}
