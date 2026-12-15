/** Store organization routes, and the log of what was done to the team. */
import { Hono, type Context, type Next } from 'hono';
import type { AuthedEnv } from '../config';
import { first, run } from '../db';
import { json, badRequest, notFound, fail } from '../http';
import { requireAuth } from '../session';
import {
  memberStore, listMembers, createInvitation, findInvitation, acceptInvitation, roleAtLeast, INVITE_ROLES, type MemberContext,
} from '../members';
import { recordAudit, listAudit } from '../audit';
import { touchStore } from '../ownership';
import { memberOnly } from '../membership';

/** The member routes are about one store — `/stores/:id/members…` — with the caller's own role on it. */
type MemberEnv = AuthedEnv & { Variables: { member: MemberContext } };

const app = new Hono<MemberEnv>();

/**
 * The store of a `/stores/:id/members…` route and the caller's role on it,
 * for a caller whose role is at least `min` — anyone else gets the 404
 * memberStore gives. Registered on each ROUTE: the rank a route needs is the
 * route's own, and the invitation routes beside them are about no store.
 */
/** `min` is a role name, as memberStore takes it. */
function memberOf(min: string) {
  return async (c: Context<MemberEnv>, next: Next): Promise<void> => {
    c.set('member', await memberStore(c, c.env, c.req.param('id'), min));
    await next();
  };
}

app.get('/stores/:id/members', requireAuth, memberOf('viewer'), async (c) => {
  const env = c.env;
  const m = c.get('member');
  return json(c, 200, { members: await listMembers(env, String(m.store.id)), role: m.role });
});

app.post('/stores/:id/members/invite', requireAuth, memberOf('manager'), async (c) => {
  const env = c.env;
  const m = c.get('member');
  // inviting is the owner's plan to allow, whoever sends the invitation
  const owner = await first(env, 'SELECT owner_id FROM stores WHERE id = ?', m.store.id);
  const limit = await memberOnly(c, env, c.get('config'), String(owner?.owner_id ?? ''), 'team');
  if (limit) return limit;
  const body = await c.req.json().catch(() => ({}));
  const email = String(body?.email || '').trim().toLowerCase().slice(0, 200);
  const role = String(body?.role || '');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return badRequest(c, 'A valid email is required');
  if (!INVITE_ROLES.includes(role)) return badRequest(c, 'Role must be manager, layout, stock or viewer');
  if (role === 'manager' && m.role !== 'owner') {
    return fail(c, 403, 'Only the owner can invite managers');
  }
  // The owner cannot be invited as a member — their authority comes from
  // stores.owner_id, and a members row would shadow it with a lesser role.
  const ownerEmail = await first(
    env,
    'SELECT u.email AS email FROM stores s JOIN users u ON u.id = s.owner_id WHERE s.id = ?',
    m.store.id
  );
  if (ownerEmail && String(ownerEmail.email).toLowerCase() === email) {
    return fail(c, 403, 'The store owner already has full access');
  }
  const actorId = c.get('user').id;
  const token = await createInvitation(env, String(m.store.id), email, role, actorId);
  await recordAudit(env, { storeId: String(m.store.id), actorId, action: 'member.invite', target: email, detail: role });
  const cfg = c.get('config');
  return json(c, 201, { inviteUrl: `${cfg.publicBaseUrl}/invite/${token}`, role, email });
});

app.patch('/stores/:id/members/:userId', requireAuth, memberOf('owner'), async (c) => {
  const env = c.env;
  const m = c.get('member');
  const body = await c.req.json().catch(() => ({}));
  const role = String(body?.role || '');
  if (!INVITE_ROLES.includes(role)) return badRequest(c, 'Role must be manager, layout, stock or viewer');
  const row = await first(env, 'SELECT * FROM store_members WHERE store_id = ? AND user_id = ?', m.store.id, c.req.param('userId'));
  if (!row) return notFound(c, 'Member not found');
  await run(env, 'UPDATE store_members SET role = ? WHERE id = ?', role, row.id);
  await recordAudit(env, { storeId: String(m.store.id), actorId: c.get('user').id, action: 'member.role', target: String(row.user_id), detail: `${row.role} → ${role}` });
  return json(c, 200, { ok: true });
});

app.delete('/stores/:id/members/:userId', requireAuth, memberOf('manager'), async (c) => {
  const env = c.env;
  const m = c.get('member');
  const target = await first(
    env,
    `SELECT m.*, CASE WHEN s.owner_id = m.user_id THEN 1 ELSE 0 END AS is_owner
     FROM store_members m JOIN stores s ON s.id = m.store_id
     WHERE m.store_id = ? AND m.user_id = ?`,
    m.store.id, c.req.param('userId')
  );
  if (!target || target.is_owner) return notFound(c, 'Member not found');
  if (m.role !== 'owner' && target.role !== 'stock' && target.role !== 'viewer') {
    return fail(c, 403, 'Only the owner can remove managers');
  }
  await run(env, 'DELETE FROM store_members WHERE id = ?', target.id);
  await recordAudit(env, { storeId: String(m.store.id), actorId: c.get('user').id, action: 'member.remove', target: String(target.user_id), detail: String(target.role) });
  return json(c, 200, { ok: true });
});

/* ---------------- The log ---------------- */

app.get('/stores/:id/audit', requireAuth, memberOf('viewer'), async (c) => {
  const m = c.get('member');
  // A member below manager gets a 403, not memberStore's 404: they already have
  // the store, so "not for you" tells them nothing — and a stranger still gets
  // the 404, from the guard, before reaching here.
  if (!roleAtLeast(m.role, 'manager')) return fail(c, 403, 'Only managers and owners can see the activity log');
  const page = await listAudit(c.env, String(m.store.id), { limit: Number(c.req.query('limit')), before: c.req.query('before') || undefined });
  return json(c, 200, page);
});

/* ---------------- Invitations ---------------- */

app.get('/invitations/:token', async (c) => {
  const inv = await findInvitation(c.env, c.req.param('token'));
  if (!inv) return notFound(c, 'This invitation is invalid or has expired.');
  return json(c, 200, { invitation: { storeName: inv.store_name, role: inv.role, email: inv.email } });
});

app.post('/invitations/:token/accept', requireAuth, async (c) => {
  const result = await acceptInvitation(c.env, String(c.req.param('token') || ''), c.get('user'));
  if ('error' in result) return json(c, result.status, { error: result.error });
  const joiner = c.get('user').id;
  await recordAudit(c.env, { storeId: result.storeId, actorId: joiner, action: 'member.join', target: joiner, detail: result.role });
  await touchStore(c, c.env, result.storeId);
  return json(c, 200, { storeId: result.storeId, role: result.role });
});

export default app;
