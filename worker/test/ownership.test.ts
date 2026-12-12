/**
 * The guards in front of the owner's routes (src/ownership.ts), on a real
 * database with a member of every role: who is handed the row a route is about,
 * who gets the 404 of a row that is not there, and what touching a store does.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { makeConfig, type AuthedEnv, type Env } from '../src/config';
import { migrate } from '../src/migrate';
import { ownedStore, ownedFloor, ownedRow, catalogCap, touchStore } from '../src/ownership';
import { ROLES, canEditCatalog } from '../src/members';
import type { UserRow } from '../src/session';
import { sqliteEnv, insertUser } from './helpers/d1';

/** The in-process app is asked on this origin. */
const OWN = 'http://map.example';
/** The roles a member row can hold, least first. (The owner is no member: the store says so.) */
const MEMBERS = ['viewer', 'stock', 'layout', 'manager'];
/** Every rank a gate can ask for, least first. */
const LADDER = [...MEMBERS, 'owner'];
/** Everybody in the database. */
const EVERYONE = ['owner', ...MEMBERS, 'stranger', 'other'];

/**
 * A migrated database with two stores. `s1` is the owner's, with a member of
 * every role on it, a floor `f1`, a category `c1` and a product `p1`; `s2`
 * belongs to somebody else, with a floor `f2` of its own.
 */
async function fresh() {
  const { env, close } = sqliteEnv();
  await migrate(env);
  for (const id of EVERYONE) await insertUser(env, id);
  const put = (sql: string, ...params: unknown[]) => env.DB.prepare(sql).bind(...params);
  await env.DB.batch([
    put("INSERT INTO stores (id, owner_id, name, slug) VALUES ('s1', 'owner', 'Alice’s', 'alices'), ('s2', 'other', 'Elsewhere', 'elsewhere')"),
    put("INSERT INTO floors (id, store_id, name, level) VALUES ('f1', 's1', 'Ground', 1), ('f2', 's2', 'Upstairs', 2)"),
    put("INSERT INTO categories (id, store_id, name) VALUES ('c1', 's1', 'Dairy')"),
    put("INSERT INTO products (id, store_id, name) VALUES ('p1', 's1', 'Milk')"),
    ...MEMBERS.map((role) => put('INSERT INTO store_members (id, store_id, user_id, role) VALUES (?, ?, ?, ?)', `m-${role}`, 's1', role, role)),
  ]);
  return { env, close };
}

/** A request context whose signed-in caller is `userId` — as attachUser leaves it for a handler. */
async function contextFor(env: Env, userId: string): Promise<Context<AuthedEnv>> {
  let seen: Context<AuthedEnv> | undefined;
  const app = new Hono<AuthedEnv>();
  app.use('*', async (c, next) => {
    c.set('config', makeConfig(c.env, OWN));
    c.set('user', { id: userId } as UserRow);
    await next();
  });
  app.all('*', (c) => {
    seen = c;
    return c.body(null);
  });
  await app.request(`${OWN}/api/stores/s1`, {}, env, { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext);
  return seen!;
}

/** A context per caller, by user id. */
async function callers(env: Env) {
  return Object.fromEntries(await Promise.all(EVERYONE.map(async (id) => [id, await contextFor(env, id)]))) as Record<string, Context<AuthedEnv>>;
}

/** What a guard did: the row it handed back, or the refusal it threw. Anything else is a fault, and fails the test. */
type Outcome = { row: Record<string, unknown> } | { status: number; message: string };
async function outcome(guard: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { row: (await guard()) as Record<string, unknown> };
  } catch (err) {
    if (!(err instanceof HTTPException)) throw err;
    return { status: err.status, message: err.message };
  }
}

const NOT_FOUND = (what: string) => ({ status: 404, message: `${what} not found` });
/** The category guard of the catalogue routes, as it is written there. */
const CATEGORY = 'SELECT c.*, s.owner_id FROM categories c JOIN stores s ON s.id = c.store_id WHERE c.id = ?';

afterEach(() => vi.unstubAllGlobals());

describe('ownedStore', () => {
  it('hands the owner — and every member — the store row itself', async () => {
    const { env, close } = await fresh();
    const c = await callers(env);
    const stored = (await env.DB.prepare("SELECT * FROM stores WHERE id = 's1'").first())!;
    for (const who of ['owner', ...MEMBERS]) {
      const row = await ownedStore(c[who]!, env, 's1', 'viewer');
      expect(row, who).toEqual(stored); // the whole row: a handler starts from it, and strips what it must
      expect(row).toMatchObject({ id: 's1', name: 'Alice’s', slug: 'alices', owner_id: 'owner' });
    }
    close();
  });

  it('lets a member through from the rank a route asks for, and no lower — the owner through all of them', async () => {
    const { env, close } = await fresh();
    const c = await callers(env);
    for (const member of MEMBERS) {
      for (const min of LADDER) {
        const got = await outcome(() => ownedStore(c[member]!, env, 's1', min));
        const id = 'row' in got ? got.row.id : got;
        expect(id, `${member} asks for ${min}`).toEqual(ROLES[member] >= ROLES[min] ? 's1' : NOT_FOUND('Store'));
      }
    }
    // so: deleting is the owner's alone, and Layout — which outranks Stock — passes a stock gate
    expect(await outcome(() => ownedStore(c.manager!, env, 's1', 'owner'))).toEqual(NOT_FOUND('Store'));
    expect((await ownedStore(c.layout!, env, 's1', 'stock')).id).toBe('s1');
    for (const min of LADDER) expect((await ownedStore(c.owner!, env, 's1', min)).id, min).toBe('s1');
    close();
  });

  it('gives a stranger, and an owner of another store, the 404 of a store that is not there', async () => {
    const { env, close } = await fresh();
    const c = await callers(env);
    for (const who of ['stranger', 'other']) {
      for (const min of LADDER) expect(await outcome(() => ownedStore(c[who]!, env, 's1', min)), `${who} at ${min}`).toEqual(NOT_FOUND('Store'));
    }
    // …and everybody, for an id that is no store — or nothing much at all
    for (const id of ['no-such-store', undefined, null, 0, {}]) {
      expect(await outcome(() => ownedStore(c.owner!, env, id)), String(id)).toEqual(NOT_FOUND('Store'));
    }
    close();
  });

  it('asks for a power by name as well as a rank: the catalogue is everyone’s but Layout’s', async () => {
    const { env, close } = await fresh();
    const c = await callers(env);
    // Layout outranks Stock on the ladder, yet the catalogue is not its role's to touch
    for (const who of EVERYONE) {
      const got = await outcome(() => ownedStore(c[who]!, env, 's1', catalogCap));
      expect([who, 'row' in got ? got.row.id : got], `${who} at the catalogue gate`).toEqual([who, ['owner', 'manager', 'stock'].includes(who) ? 's1' : NOT_FOUND('Store')]);
    }
    close();
  });
});

describe('ownedFloor', () => {
  it('hands back the floor, with its store’s owner on it, to the store’s members', async () => {
    const { env, close } = await fresh();
    const c = await callers(env);
    const stored = (await env.DB.prepare("SELECT * FROM floors WHERE id = 'f1'").first())!;
    for (const who of ['owner', 'stock', 'layout', 'manager']) {
      expect(await ownedFloor(c[who]!, env, 'f1'), who).toEqual({ ...stored, owner_id: 'owner' });
    }
    // a viewer may look at a floor's snapshots, but may not edit its elements: the route says which
    expect(await outcome(() => ownedFloor(c.viewer!, env, 'f1'))).toEqual(NOT_FOUND('Floor'));
    expect((await ownedFloor(c.viewer!, env, 'f1', 'viewer')).id).toBe('f1');
    close();
  });

  it('decides by the role on ITS store: a manager here is a stranger to another store’s floor', async () => {
    const { env, close } = await fresh();
    const c = await callers(env);
    expect(await outcome(() => ownedFloor(c.manager!, env, 'f2'))).toEqual(NOT_FOUND('Floor'));
    expect(await outcome(() => ownedFloor(c.other!, env, 'f1'))).toEqual(NOT_FOUND('Floor'));
    // …and the rank a route asks for is the route's own: to draw a floor takes Layout
    expect(await outcome(() => ownedFloor(c.stock!, env, 'f1', 'layout'))).toEqual(NOT_FOUND('Floor'));
    expect((await ownedFloor(c.layout!, env, 'f1', 'layout')).id).toBe('f1');
    close();
  });

  it('gives a floor that is not there the same 404', async () => {
    const { env, close } = await fresh();
    const c = await callers(env);
    for (const id of ['no-such-floor', undefined, null]) {
      expect(await outcome(() => ownedFloor(c.owner!, env, id)), String(id)).toEqual(NOT_FOUND('Floor'));
    }
    close();
  });
});

describe('ownedRow', () => {
  // Layout is not in these tables. As written, ownedRow lets it through — it
  // asks for the rank `stock`, which Layout outranks — though the catalogue is
  // not that role's to touch (catalogCap, above). Whether that is meant is for
  // the module to say; nothing here pins it either way.
  const EDITORS = ['owner', 'manager', 'stock'];
  const OTHERS = ['viewer', 'stranger', 'other'];

  it('hands back the row its SQL selects — with the store’s owner on it — to a caller who may edit', async () => {
    const { env, close } = await fresh();
    const c = await callers(env);
    for (const who of EDITORS) {
      expect(await ownedRow(c[who]!, env, CATEGORY, 'c1', 'Category'), who).toMatchObject({
        id: 'c1', store_id: 's1', name: 'Dairy', color: '#4f7d3f', icon: '', owner_id: 'owner',
      });
    }
    close();
  });

  it('names the row in the 404 — the same one for a row that is not there and for one that is not the caller’s', async () => {
    const { env, close } = await fresh();
    const c = await callers(env);
    for (const who of OTHERS) expect(await outcome(() => ownedRow(c[who]!, env, CATEGORY, 'c1', 'Category')), who).toEqual(NOT_FOUND('Category'));
    for (const id of ['no-such-category', undefined, null]) {
      expect(await outcome(() => ownedRow(c.owner!, env, CATEGORY, id, 'Category')), String(id)).toEqual(NOT_FOUND('Category'));
    }
    // the `what` a route passes is what the caller is told is missing
    const product = 'SELECT p.*, s.owner_id FROM products p JOIN stores s ON s.id = p.store_id WHERE p.id = ?';
    expect(await outcome(() => ownedRow(c.stranger!, env, product, 'p1', 'Product'))).toEqual(NOT_FOUND('Product'));
    close();
  });
});

describe('catalogCap', () => {
  it('is the catalogue power by name: everyone’s but Layout’s', () => {
    expect(catalogCap).toBe(canEditCatalog);
    for (const role of ['owner', 'manager', 'stock']) expect(catalogCap(role), role).toBe(true);
    for (const role of ['layout', 'viewer']) expect(catalogCap(role), role).toBe(false);
  });
});

describe('touchStore', () => {
  /** A Cache API that only notes what it is asked to drop. */
  function edge() {
    const deleted: string[] = [];
    vi.stubGlobal('caches', { default: { delete: async (req: Request) => { deleted.push(req.url); } } });
    return deleted;
  }

  it('stamps the store as changed now, and drops its edge-cached payload', async () => {
    const deleted = edge();
    const { env, close } = await fresh();
    const c = await callers(env);
    const stale = '2000-01-01 00:00:00';
    const updatedAt = async (id: string) => String((await env.DB.prepare('SELECT updated_at FROM stores WHERE id = ?').bind(id).first<{ updated_at: string }>())!.updated_at);
    await env.DB.prepare("UPDATE stores SET updated_at = ? WHERE id IN ('s1', 's2')").bind(stale).run();
    await touchStore(c.owner!, env, 's1');
    const now = await updatedAt('s1');
    expect(now).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/); // as the database writes its own clock
    expect(now > stale).toBe(true);
    expect(deleted).toEqual([`${OWN}/api/public/stores/alices`]); // data changed: shoppers get the new map
    expect(await updatedAt('s2')).toBe(stale); // …and no other store's
    close();
  });

  it('a store that is not there is touched, and purged, as nothing — and nothing fails', async () => {
    const deleted = edge();
    const { env, close } = await fresh();
    const c = await callers(env);
    for (const id of ['no-such-store', undefined, null]) await expect(touchStore(c.owner!, env, id), String(id)).resolves.toBeUndefined();
    expect(deleted).toEqual([]);
    close();
  });
});
