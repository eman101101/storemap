/** Floor routes incl. the elements autosave + snapshots (port of floors.js). */
import { Hono, type Context, type Next } from 'hono';
import type { AuthedEnv, Env } from '../config';
import { all, first, run, stmt, type D1Row } from '../db';
import type { Access } from '../members';
import { newId } from '../util';
import { json, badRequest, jsonBody, notFound } from '../http';
import { readFields, invalidField, validateElement, FLOOR_FIELDS, type ElementRow } from '../validate';
import { ownedFloor, touchStore } from '../ownership';
import { deleteImage } from '../storage';
import { requireAuth } from '../session';

/** Every route here is about one floor — `/api/floors/:floorId…` — loaded onto the context for its handler. */
type FloorEnv = AuthedEnv & { Variables: { floor: D1Row } };

const app = new Hono<FloorEnv>();
// Every route here needs a signed-in member of the store: 401 for anybody else.
app.use('*', requireAuth);

/**
 * The floor of the route, for a caller who holds at least `min` on its store
 * — anyone else gets the 404 ownedFloor gives. Registered on each ROUTE, not
 * for the whole router: the rank a route needs is the route's own.
 */
function floorOf(min: Access) {
  return async (c: Context<FloorEnv>, next: Next): Promise<void> => {
    c.set('floor', await ownedFloor(c, c.env, c.req.param('floorId'), min));
    await next();
  };
}

/** PATCH /api/floors/:floorId — rename, resize, set background image. */
app.patch('/:floorId', floorOf('layout'), async (c) => {
  const env = c.env;
  const floor = c.get('floor');
  const body = await jsonBody(c);
  const fields = readFields(FLOOR_FIELDS, body);
  // a name that is blank — or not text at all — is no name
  if ('name' in fields && !fields.name) return badRequest(c, 'Floor name is required');
  const invalid = invalidField(fields);
  if (invalid === 'width_m' || invalid === 'height_m') return badRequest(c, `${invalid} must be between 1 and 500 meters`);
  if (invalid === 'level') return badRequest(c, 'Invalid level');
  if (invalid) return badRequest(c, `Invalid value for ${invalid}`);
  const updates: Record<string, unknown> = { ...fields };
  const keys = Object.keys(updates);
  if (keys.length) {
    await run(env, `UPDATE floors SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => updates[k]), floor.id);
    await touchStore(c, env, floor.store_id as string);
    if (updates.background_url !== undefined && updates.background_url !== floor.background_url) {
      await deleteImage(env, floor.background_url); // the replaced background
    }
  }
  return json(c, 200, { floor: await first(env, 'SELECT * FROM floors WHERE id = ?', floor.id) });
});

app.delete('/:floorId', floorOf('layout'), async (c) => {
  const env = c.env;
  const floor = c.get('floor');
  const cnt = await first(env, 'SELECT COUNT(*) c FROM floors WHERE store_id = ?', floor.store_id);
  if (Number(cnt?.c ?? 0) <= 1) return badRequest(c, 'A store must keep at least one floor');
  await run(env, 'DELETE FROM floors WHERE id = ?', floor.id);
  await touchStore(c, env, floor.store_id as string);
  await deleteImage(env, floor.background_url); // the floor's background dies with it
  return json(c, 200, { ok: true });
});

/**
 * PUT /api/floors/:floorId/elements — bulk replace the floor's elements.
 * The editor's autosave endpoint. NOT atomic all-or-nothing: D1 documents
 * no per-batch statement count that could hold a whole floor (each statement
 * is capped at 100 bound parameters and a Worker invocation at 50 queries
 * on the free plan / 1000 paid — see the D1 limits page), so statements go
 * as consecutive 50-statement batches, each atomic on its own. A failure
 * mid-way leaves earlier chunks applied (partial apply); the editor's next
 * autosave re-sends the full floor and heals the gap.
 */
app.put('/:floorId/elements', floorOf('layout'), async (c) => {
  const env = c.env;
  const floor = c.get('floor');
  const body = await jsonBody(c);
  const list = Array.isArray(body?.elements) ? body.elements : null;
  if (!list) return badRequest(c, 'elements must be an array');
  if (list.length > 2000) return badRequest(c, 'Too many elements on one floor');

  const rows: { id: string; r: unknown[]; row: ElementRow }[] = [];
  const seenIds = new Set<string>();
  for (const input of list) {
    const row = validateElement(input);
    if (!row) return badRequest(c, 'Invalid element in payload');
    const id = row.id && !seenIds.has(row.id) ? row.id : newId();
    seenIds.add(id);
    rows.push({ id, row, r: [id, floor.id, row.type, row.shape, row.geometry, row.label, row.color, row.meta, row.z_index] });
  }

  const statements = [
    stmt(env, 'DELETE FROM map_elements WHERE floor_id = ?', floor.id),
    ...rows.map(({ r }) => stmt(env, ELEMENT_INSERT, ...r)),
  ];
  for (let i = 0; i < statements.length; i += 50) {
    await env.DB.batch(statements.slice(i, i + 50));
  }
  await touchStore(c, env, floor.store_id as string);
  await maybeSnapshot(env, String(floor.id), rows);
  const elements = await all(env, 'SELECT * FROM map_elements WHERE floor_id = ? ORDER BY z_index ASC, rowid ASC', String(floor.id));
  return json(c, 200, { elements });
});

const ELEMENT_INSERT = `INSERT INTO map_elements (id, floor_id, type, shape, geometry, label, color, meta, z_index)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/* ---------------- autosave snapshots (the editor's changelog) ---------------- */

const SNAP_MIN_INTERVAL_MS = 60_000;
const SNAP_MAX_PER_FLOOR = 20;

async function maybeSnapshot(env: Env, floorId: string, rows: { id: string; row: ElementRow }[]): Promise<void> {
  const last = await first(
    env,
    'SELECT created_at_ms FROM floor_snapshots WHERE floor_id = ? ORDER BY created_at_ms DESC LIMIT 1',
    floorId
  );
  if (last && Date.now() - Number(last.created_at_ms) < SNAP_MIN_INTERVAL_MS) return;
  const elements = rows.map(({ id, row }) => ({
    id,
    // floor_id must be in the stored rows — restores re-inflate elements
    // straight from this JSON and the editor filters by floor_id
    floor_id: floorId,
    type: row.type,
    shape: row.shape,
    geometry: row.geometry,
    label: row.label,
    color: row.color,
    meta: row.meta,
    z_index: row.z_index,
  }));
  await run(
    env,
    'INSERT INTO floor_snapshots (id, floor_id, elements, element_count, created_at_ms) VALUES (?, ?, ?, ?, ?)',
    newId(), floorId, JSON.stringify(elements), elements.length, Date.now()
  );
  const ids = await all(
    env,
    'SELECT id FROM floor_snapshots WHERE floor_id = ? ORDER BY created_at_ms DESC LIMIT -1 OFFSET ?',
    floorId,
    SNAP_MAX_PER_FLOOR
  );
  for (const { id } of ids) await run(env, 'DELETE FROM floor_snapshots WHERE id = ?', id);
}

app.get('/:floorId/snapshots', floorOf('viewer'), async (c) => {
  const floor = c.get('floor');
  const snapshots = await all(
    c.env,
    'SELECT id, element_count, created_at_ms FROM floor_snapshots WHERE floor_id = ? ORDER BY created_at_ms DESC',
    floor.id
  );
  return json(c, 200, { snapshots });
});

app.get('/:floorId/snapshots/:snapId', floorOf('viewer'), async (c) => {
  const floor = c.get('floor');
  const row = await first(c.env, 'SELECT * FROM floor_snapshots WHERE id = ? AND floor_id = ?', c.req.param('snapId'), floor.id);
  if (!row) return notFound(c, 'Snapshot not found');
  return json(c, 200, {
    snapshot: {
      id: row.id,
      element_count: row.element_count,
      created_at_ms: row.created_at_ms,
      elements: JSON.parse(row.elements as string),
    },
  });
});

export default app;
