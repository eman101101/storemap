/**
 * Demo map seeder — pure row arrays inserted via D1 batches. Seeds the
 * three homepage examples (Walmart, Home Depot and the Convenience Store: every
 * department area carries shelf groups — ONE titled pin per group sized to the
 * group's plan length, items stocked as planogram-only `groupOnly`
 * facings) under built-in demo owner accounts (`*@storemap.demo`). No login
 * exists for those accounts — a demo store is edited through its spec, or
 * after its owner_id is pointed at a real user.
 * Former examples (Freshmart Downtown, Annex Market, Harbor Warehouse,
 * Megamart Central, Maple Corner Store, Grand Mart) are retired on boot.
 *
 * The specs themselves — each store's floor plan, catalogue and stocking — are
 * not written here: they come from scripts/demo-specs.mjs, the one source,
 * which the catalogue loader that stocks these shelves reads too
 * (scripts/load-demo-catalog.mjs). It is bundled into the Worker with this
 * file, so it may import nothing of Node's; the types this file reads a spec
 * through are hand-written in scripts/demo-specs.d.mts — grow them with a spec.
 *
 * Every catalogue item faces on a shelf: a shopper's search lists an item
 * with no facing as "out of stock". And the demo photos are stored IN the
 * database (the `media` table, see media.ts) — a present store is never
 * rebuilt because a photo changed; its product urls are updated in place.
 */
import type { Env } from './config';
import { all, first, run } from './db';
import { newId } from './util';
import { demoPhotoUrl } from './media';
import { cornerStoreSpec, homeDepotSpec, stockEverything, walmartSpec } from '../scripts/demo-specs.mjs';
import type { NodeSpec as Spec } from '../scripts/demo-specs.mjs';

/** id, floor_id, type, shape, geometry, label, color, z_index — meta is inlined as '{}' in the SQL. */
type ElemRow = [string, string, string, string, string, string, string, string, number];
type ProdRow = [string, string, string | null, string, string, string, string, string, number, string];
type LocRow = [string, string, string, number, number, string];

const ELEMENT_SQL = `INSERT INTO map_elements (id, floor_id, type, shape, geometry, label, color, meta, z_index)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
const PRODUCT_SQL = `INSERT INTO products (id, store_id, category_id, name, brand, sku, barcode, description, price, image_url)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
const LOCATION_SQL = `INSERT INTO product_locations (id, product_id, floor_id, x, y, rot, meta) VALUES (?, ?, ?, ?, ?, 0, ?)`;

/** Chunk statements — D1 batches stay comfortably within limits. */
function chunks<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function insertAll(env: Env, sql: string, rows: unknown[][]): Promise<void> {
  for (const chunk of chunks(rows, 40)) {
    await env.DB.batch(chunk.map((r) => env.DB.prepare(sql).bind(...r)));
  }
}

/** Create (or reuse) a demo owner account; returns its id. */
async function ensureDemoOwner(
  env: Env,
  email = 'annex@storemap.demo',
  name = 'Annex Demo',
  providerSub = 'annex-demo'
): Promise<string> {
  const owner = await first(env, 'SELECT id FROM users WHERE email = ?', email);
  if (owner) return owner.id as string;
  const uid = newId();
  await env.DB
    .prepare("INSERT INTO users (id, email, name, provider, provider_sub) VALUES (?, ?, ?, 'dev', ?)")
    .bind(uid, email, name, providerSub)
    .run();
  return uid;
}

/**
 * Brings a demo store's listing — its name, address, description and hours —
 * to its spec's. An example that was renamed or described afresh has to reach
 * the databases that seeded it under the old name; nothing is written while
 * they agree.
 */
async function syncStoreListing(env: Env, storeId: string, spec: Spec): Promise<void> {
  const row = await first(env, 'SELECT name, address, description, hours FROM stores WHERE id = ?', storeId);
  if (!row) return;
  if (row.name === spec.name && row.address === spec.address && row.description === spec.description && row.hours === spec.hours) return;
  await env.DB
    .prepare('UPDATE stores SET name = ?, address = ?, description = ?, hours = ? WHERE id = ?')
    .bind(spec.name, spec.address, spec.description, spec.hours, storeId)
    .run();
}

async function ensureStore(
  env: Env,
  ownerId: string,
  opts: { slug: string; name: string; address: string; description: string; hours: string; floorName: string; w: number; h: number }
): Promise<{ id: string; floorId: string }> {
  let store = await first(env, 'SELECT id FROM stores WHERE slug = ?', opts.slug);
  if (!store) {
    const sid = newId();
    await env.DB
      .prepare(
        `INSERT INTO stores (id, owner_id, name, slug, address, description, hours, is_public)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
      )
      .bind(sid, ownerId, opts.name, opts.slug, opts.address, opts.description, opts.hours)
      .run();
    store = { id: sid };
  }
  let floor = await first(env, 'SELECT id FROM floors WHERE store_id = ? ORDER BY level LIMIT 1', store.id);
  if (!floor) {
    const fid = newId();
    await env.DB
      .prepare('INSERT INTO floors (id, store_id, name, level, width_m, height_m) VALUES (?, ?, ?, 1, ?, ?)')
      .bind(fid, store.id, opts.floorName, opts.w, opts.h)
      .run();
    floor = { id: fid };
  } else {
    // Keep the floor's size in sync with the spec on re-seed.
    await env.DB
      .prepare('UPDATE floors SET width_m = ?, height_m = ? WHERE id = ?')
      .bind(opts.w, opts.h, floor.id)
      .run();
  }
  return { id: store.id as string, floorId: floor.id as string };
}

/**
 * The layout version of a spec that names none of its own (parity with
 * scripts/demo-catalog.mjs). The version a store was laid out under is
 * kept under `seed:layout:<slug>`; a present store laid out under another
 * version is rebuilt — which is also what retires a loaded catalogue, since
 * its rows go with the rebuild. So change a spec's own `layoutVersion`, not
 * this: the other examples then keep their catalogues.
 */
const LAYOUT_VERSION = 3;
const layoutVersionOf = (spec: Spec) => spec.layoutVersion ?? LAYOUT_VERSION;
const layoutKey = (slug: string) => `seed:layout:${slug}`;
/**
 * Set while an example store is being laid out: it holds the time the build
 * started. The public API holds shoppers' requests off the store until it is
 * gone. Without it, a request reading the store between its old rows going and
 * its new ones landing got an empty store — which the edge cache then served
 * for five minutes and a shopper's offline copy kept for a day ("0 items").
 */
const buildingKey = (slug: string) => `seed:building:${slug}`;
/** A build this old had its isolate die under it: the next boot takes it over. */
const BUILD_STALE_MS = 5 * 60_000;
/** How long a request waits on a build in progress before it says to try again. */
export const REBUILD_WAIT_MS = 8_000;
const BUILD_POLL_MS = 250;
/** A store's generated catalogue is recorded as loaded under this key (scripts/load-demo-catalog.mjs writes it). */
const catalogKey = (slug: string) => `seed:catalog:${slug}`;
/** A generated catalogue's facings carry their place along the shelf (meta.u — see demo-catalog.mjs); the demo's own facings never do. */
const OWNED_FACINGS = "json_extract(meta, '$.u') IS NULL";

const skuOf = (spec: Spec, i: number) => `${spec.skuPrefix}-${String(i + 1).padStart(spec.skuPad ?? 3, '0')}`;

/** Is an example store being laid out (again) right now? */
export async function storeIsBuilding(env: Env, slug: string): Promise<boolean> {
  const row = await first(env, 'SELECT value FROM app_settings WHERE key = ?', buildingKey(slug));
  return !!row && Date.now() - Number(row.value) < BUILD_STALE_MS;
}

/**
 * Wait for a store's build to finish: true once the store can be read whole,
 * false if it is still being laid out after `waitMs`. A caller that gets false
 * must not read the store — answer "try again", with a status nothing caches.
 */
export async function waitForBuild(env: Env, slug: string, waitMs = REBUILD_WAIT_MS): Promise<boolean> {
  for (let waited = 0; ; waited += BUILD_POLL_MS) {
    if (!(await storeIsBuilding(env, slug))) return true;
    if (waited >= waitMs) return false;
    await new Promise((resolve) => setTimeout(resolve, BUILD_POLL_MS));
  }
}

/**
 * Take the build lock for an example store. Won outright when no build is
 * recorded; a build recorded BUILD_STALE_MS ago is taken for abandoned and
 * taken over by a compare-and-set, so of two isolates trying at once only one
 * wins. A build in progress is left to the request that started it — two
 * rebuilds interleaving would leave the second's deletions under the first's
 * inserts.
 */
async function takeBuildLock(env: Env, slug: string): Promise<boolean> {
  const now = Date.now();
  const key = buildingKey(slug);
  const fresh = await env.DB.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING').bind(key, String(now)).run();
  if (Number(fresh.meta?.changes ?? 0) > 0) return true;
  const current = await first(env, 'SELECT value FROM app_settings WHERE key = ?', key);
  if (!current || now - Number(current.value) < BUILD_STALE_MS) return false;
  const took = await env.DB.prepare('UPDATE app_settings SET value = ? WHERE key = ? AND value = ?').bind(String(now), key, String(current.value)).run();
  return Number(took.meta?.changes ?? 0) > 0;
}

/**
 * A cheap change signal for a present store's photos: a fingerprint of
 * every photo url the spec assigns, in catalogue order. A mismatch means the
 * spec's picks — or the url scheme itself — changed since the store was last
 * synced. It is kept in app_settings, so the usual cold start costs one tiny
 * read instead of the whole catalogue.
 */
async function photoFingerprint(spec: Spec): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(spec.products.map((p) => p.image ?? '').join('\n')));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
const photoSyncKey = (slug: string) => `seed:photos:${slug}`;
const markPhotosInSync = (env: Env, spec: Spec, print: string) =>
  run(
    env,
    'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    photoSyncKey(spec.slug),
    print
  );

/**
 * Bring a present store's product photos up to date WITHOUT rebuilding it
 * (parity with the node seeder's repointPhotos). A photo picked later — or
 * the move of the whole set from static files into the media table — only
 * changes an url, so the rows are updated in place and product ids stay put
 * (deep links keep working). Only urls of the demo's own photo set are ever
 * replaced: a photo the owner uploaded, or one they removed, is left alone.
 * The one exception is a store's FIRST sync (none recorded yet): it was
 * seeded before photos were tracked, so its empty photo fields are filled too.
 */
async function repointPhotos(env: Env, spec: Spec, storeId: string, firstSync: boolean): Promise<number> {
  // only the demo's own items are looked at: a loaded catalogue (120,000 SKUs
  // without photos) is left out by its first SKU
  const marker = await first(env, 'SELECT value FROM app_settings WHERE key = ?', catalogKey(spec.slug));
  const fromSku = marker ? String(JSON.parse(String(marker.value)).fromSku ?? '') : '';
  const rows = await all(env, 'SELECT id, sku, image_url FROM products WHERE store_id = ? AND sku < ?', storeId, fromSku);
  const bySku = new Map(rows.map((r) => [String(r.sku), r]));
  const updates: D1PreparedStatement[] = [];
  spec.products.forEach((p, i) => {
    const cur = bySku.get(skuOf(spec, i));
    const image = p.image ?? '';
    const vacant = firstSync && cur?.image_url === '' && image !== '';
    if (cur && cur.image_url !== image && (!!demoPhotoUrl(cur.image_url) || vacant)) {
      updates.push(env.DB.prepare('UPDATE products SET image_url = ? WHERE id = ?').bind(image, cur.id));
    }
  });
  for (const update of chunks(updates, 50)) await env.DB.batch(update);
  await markPhotosInSync(env, spec, await photoFingerprint(spec));
  return updates.length;
}

async function seedExample(env: Env, spec: Spec, ownerEmail: string, ownerName: string): Promise<void> {
  const stray = stockEverything(spec);
  if (stray) console.log(`[boot] ${spec.name}: ${stray} catalogue items had no facing — added to a group`);
  const ownerId = await ensureDemoOwner(env, ownerEmail, ownerName, `${spec.slug}-demo`);
  // What the store already has, read before anything is written — and before
  // its rows are made sure of: a mismatch of the floor's size means the spec
  // grew and the seeded layout is stale, so it gets wiped and rebuilt (parity
  // with the node seed script's rebuild signal).
  const prior = await first(
    env,
    `SELECT s.id AS store_id, s.owner_id AS owner_id, f.id AS floor_id, f.width_m AS w, f.height_m AS h
     FROM floors f JOIN stores s ON s.id = f.store_id WHERE s.slug = ? ORDER BY f.level LIMIT 1`,
    spec.slug
  );
  const storeId = prior?.store_id as string | undefined;
  const floorId = prior?.floor_id as string | undefined;
  const shelfRow = floorId ? await first(env, "SELECT COUNT(*) AS n FROM map_elements WHERE floor_id = ? AND type = 'shelf'", floorId) : null;
  const shelves = Number(shelfRow?.n ?? 0);
  // A store can be left stale three ways: half-seeded (shelves + products
  // written, pins never inserted — an older seed version's work), seeded by
  // an older spec (its pin count no longer matches this spec's), or laid out
  // under another layout/SKU version. The skip-when-present check below
  // would keep it frozen forever, so rebuild — but only while the store is
  // still the demo's own (a user-claimed store is left as its owner made it).
  // Only the demo's own facings are counted: a loaded catalogue's facings are
  // not part of the layout, and go with it when it is rebuilt.
  const locRow = floorId ? await first(env, `SELECT COUNT(*) AS n FROM product_locations WHERE floor_id = ? AND ${OWNED_FACINGS}`, floorId) : null;
  const demoOwned = String(prior?.owner_id ?? '') === String(ownerId);
  // From here on the slug is the demo's own: free, or held by its account. A
  // store another account holds is theirs — its dimensions are not a "size
  // change" to rebuild on, and an empty one is not the demo's to fill.
  if (prior && !demoOwned) return;
  const laidOut = await first(env, 'SELECT value FROM app_settings WHERE key = ?', layoutKey(spec.slug));
  const layoutChanged = laidOut?.value !== String(layoutVersionOf(spec));
  const locDrift = Number(locRow?.n ?? 0) !== spec.locations.length;
  const sizeChanged = !!prior && (Math.abs(Number(prior.w) - spec.w) > 0.01 || Math.abs(Number(prior.h) - spec.h) > 0.01);
  const stale = sizeChanged || locDrift || layoutChanged;
  if (shelves > 0 && !stale) {
    // present: keep it, but bring its photos up to date in place. Changed
    // photos used to trigger a rebuild — which threw away every product id
    // (and deep link to them) for the sake of a new url
    const synced = await first(env, 'SELECT value FROM app_settings WHERE key = ?', photoSyncKey(spec.slug));
    if (synced?.value !== (await photoFingerprint(spec))) {
      const n = await repointPhotos(env, spec, storeId!, synced?.value === undefined);
      if (n) console.log(`[boot] ${spec.name}: ${n} product photos updated in place`);
    }
    // …and its listing: a store seeded under an earlier name or description takes its spec's
    await syncStoreListing(env, storeId!, spec);
    return; // already present — idempotent
  }
  if (shelves > 0) {
    console.log(`[boot] ${spec.name} ${sizeChanged ? 'spec changed' : locDrift ? `stale pins (${locRow?.n} vs ${spec.locations.length})` : 'layout version changed'} — rebuilding layout`);
  }
  // One build at a time, and the flag shoppers' requests wait on goes up
  // before the store's first row does — so no store is ever read without it
  if (!(await takeBuildLock(env, spec.slug))) {
    console.log(`[boot] ${spec.name} is being laid out by another request — leaving it to it`);
    return;
  }
  // the store and its floor are made sure of only now (a first seed), and the
  // floor's size brought to the spec's
  const built = await ensureStore(env, ownerId, {
    slug: spec.slug, name: spec.name, address: spec.address,
    description: spec.description, hours: spec.hours, floorName: spec.floorName, w: spec.w, h: spec.h,
  });
  const newStoreId = built.id;
  const newFloorId = built.floorId;
  // a rebuilt store keeps its row: its listing follows its spec (a first seed's was written whole)
  if (prior) await syncStoreListing(env, newStoreId, spec);

  const elements: ElemRow[] = spec.elements.map((e, z) => [
    newId(), newFloorId, e.type, e.shape, JSON.stringify(e.geometry), e.label, e.color ?? '', e.meta ?? '{}', z + 1,
  ]);
  const catRows: unknown[][] = [];
  const catIds: Record<string, string> = {};
  for (const c of spec.categories) {
    const id = newId();
    catIds[c.name] = id;
    catRows.push([id, newStoreId, c.name, c.color, c.icon]);
  }
  const prodRows: ProdRow[] = [];
  const locRows: LocRow[] = [];
  const prodIds = spec.products.map((p, i) => {
    const id = newId();
    const price = p.price ?? Math.round((1.49 + ((i * 61) % 2400) / 100) * 100) / 100;
    prodRows.push([
      id, newStoreId, catIds[p.category], p.name, p.brand, skuOf(spec, i), '', '', price, p.image ?? '',
    ]);
    return id;
  });
  const specLevels = 3;
  for (const l of spec.locations) {
    locRows.push([newId(), prodIds[l.product], newFloorId, l.x, l.y, JSON.stringify({
      shelf_level: l.level ?? (l.product % specLevels) + 1,
      w: l.w ?? 1,
      ...(l.pinW != null ? { pinW: l.pinW } : {}),
      ...(l.pinH != null ? { pinH: l.pinH } : {}),
      ...(l.groupOnly ? { groupOnly: 1 } : {}),
      ...(l.groupPin ? { groupPin: 1 } : {}),
    })]);
  }

  // a clean slate, taken in one go: the store as it was (and whatever an
  // abandoned build left half-written) goes here — the catalogue with it
  await env.DB.batch([
    env.DB.prepare('DELETE FROM product_locations WHERE floor_id = ?').bind(newFloorId),
    env.DB.prepare('DELETE FROM products WHERE store_id = ?').bind(newStoreId),
    env.DB.prepare('DELETE FROM categories WHERE store_id = ?').bind(newStoreId),
    env.DB.prepare('DELETE FROM map_elements WHERE floor_id = ?').bind(newFloorId),
    env.DB.prepare('DELETE FROM app_settings WHERE key = ?').bind(catalogKey(spec.slug)),
    env.DB.prepare('UPDATE stores SET description = ?, hours = ? WHERE id = ?').bind(spec.description, spec.hours, newStoreId),
  ]);
  await insertAll(env, ELEMENT_SQL, elements);
  // shelves without an explicit planogram length draw at the 3 m auto length
  // (see the frontend's computeShelfLayout) — no blanket override
  await insertAll(env, 'INSERT INTO categories (id, store_id, name, color, icon) VALUES (?, ?, ?, ?, ?)', catRows);
  await insertAll(env, PRODUCT_SQL, prodRows);
  await insertAll(env, LOCATION_SQL, locRows);
  // the store is whole: recorded as laid out, and let off for shoppers to read, in the same breath
  await env.DB.batch([
    env.DB.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .bind(photoSyncKey(spec.slug), await photoFingerprint(spec)),
    env.DB.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .bind(layoutKey(spec.slug), String(layoutVersionOf(spec))),
    env.DB.prepare('DELETE FROM app_settings WHERE key = ?').bind(buildingKey(spec.slug)),
  ]);
  console.log(`[boot] seeded ${spec.name}: ${spec.elements.length} elements, ${spec.products.length} products (${spec.locations.length} pinned)`);
}

/** Seed the example stores (Walmart Example, Home Depot Example, Convenience Store
 *  Example). Retires demo maps from databases that already seeded older
 *  examples — slug deletions cascade, and only while a demo account still
 *  owns the store; per-store idempotency keeps the boot check cheap. Safe to
 *  race. */
export async function seedDemoMaps(env: Env): Promise<void> {
  await ensureDemoOwner(env);
  for (const slug of [
    'sunrise-grocers',
    'freshmart-downtown',
    'annex-market',
    'harbor-warehouse',
    'megamart-central',
    'maple-corner',
    'grand-mart',
  ]) {
    await deleteDemoStore(env, slug);
  }
  await seedExample(env, walmartSpec(), 'walmart@storemap.demo', 'Walmart Demo');
  await seedExample(env, homeDepotSpec(), 'homedepot@storemap.demo', 'Home Depot Demo');
  await seedExample(env, cornerStoreSpec(), 'corner@storemap.demo', 'Corner Store Demo');
  // nothing further to announce: each seed, rebuild and retirement has logged
  // its own line, and a boot that found all three in place logs nothing
}

/** Remove a demo store wholesale — used to retire old examples from databases
 *  that already seeded them. Matched on the slug *and* a demo account as the
 *  owner: a slug this seeder dropped may since have been taken by a customer's
 *  own store (their "Harbor Warehouse"), which must survive the boot. */
async function deleteDemoStore(env: Env, slug: string): Promise<void> {
  const st = await first(
    env,
    `SELECT s.id AS id FROM stores s JOIN users u ON u.id = s.owner_id
     WHERE s.slug = ? AND u.provider = 'dev' AND u.email LIKE '%@storemap.demo'`,
    slug
  );
  if (!st) return;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM product_locations WHERE floor_id IN (SELECT id FROM floors WHERE store_id = ?)').bind(st.id),
    env.DB.prepare('DELETE FROM floor_snapshots WHERE floor_id IN (SELECT id FROM floors WHERE store_id = ?)').bind(st.id),
    env.DB.prepare('DELETE FROM map_elements WHERE floor_id IN (SELECT id FROM floors WHERE store_id = ?)').bind(st.id),
    env.DB.prepare('DELETE FROM products WHERE store_id = ?').bind(st.id),
    env.DB.prepare('DELETE FROM categories WHERE store_id = ?').bind(st.id),
    env.DB.prepare('DELETE FROM floors WHERE store_id = ?').bind(st.id),
    env.DB.prepare('DELETE FROM store_members WHERE store_id = ?').bind(st.id),
    env.DB.prepare('DELETE FROM stores WHERE id = ?').bind(st.id),
  ]);
  console.log(`[boot] retired demo store ${slug}`);
}
