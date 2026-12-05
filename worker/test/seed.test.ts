/**
 * The example maps as scripts/demo-specs.mjs — their one source — writes them:
 * the Worker's seeder (src/seed.ts) imports that file, and so does the
 * catalogue loader that stocks these shelves from it. Every catalogue item
 * faces on a shelf (an item with no facing lists as "out of stock" in a
 * shopper's search) and every photo is a stored one. With no second copy left
 * to keep in step, what these pin down is a change to a spec: a store that is
 * already seeded sees a changed plan only through a rebuild.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error — Node's crypto types are not in the worker's tsconfig; tests run under Node
import { createHash } from 'node:crypto';
// @ts-expect-error — Node's fs types are not in the worker's tsconfig; tests run under Node
import { existsSync } from 'node:fs';
// @ts-expect-error — Node's path types are not in the worker's tsconfig; tests run under Node
import path from 'node:path';
// @ts-expect-error — Node's url types are not in the worker's tsconfig; tests run under Node
import { fileURLToPath } from 'node:url';
import { seedDemoMaps } from '../src/seed';
import type { Env } from '../src/config';
import { walmartSpec, homeDepotSpec, cornerStoreSpec, stockEverything } from '../scripts/demo-specs.mjs';
import type { NodeSpec } from '../scripts/demo-specs.mjs';

const MAPS = [
  ['walmart-example', walmartSpec],
  ['home-depot-example', homeDepotSpec],
  ['convenience-store-example', cornerStoreSpec],
] as const;

/** In the rect's own frame, so a rotated run (a vertical shelf is a rot-90
 *  rect) is judged by its real footprint — the same inverse rotation as the
 *  app's elementContains. */
const inside = (rect: { x: number; y: number; w: number; h: number; rot?: number }, p: { x: number; y: number }) => {
  const a = (-(rect.rot ?? 0) * Math.PI) / 180;
  const dx = p.x - (rect.x + rect.w / 2);
  const dy = p.y - (rect.y + rect.h / 2);
  const lx = rect.w / 2 + dx * Math.cos(a) - dy * Math.sin(a);
  const ly = rect.h / 2 + dx * Math.sin(a) + dy * Math.cos(a);
  return lx >= 0 && lx <= rect.w && ly >= 0 && ly <= rect.h;
};

describe('example specs', () => {
  it('every example stocks its whole catalogue — one pin per group', () => {
    for (const [slug, build] of MAPS) {
      const spec = build();
      const shelves = spec.elements.filter((e) => e.type === 'shelf');
      const pins = spec.locations.filter((l) => l.groupPin);
      expect(spec.slug, 'the spec names its store').toBe(slug);
      expect(pins.length, `${slug}: one map pin per shelf group`).toBe(shelves.length);
      // the layout version is each example's own — bumped alone, so a rebuild of one store never takes the
      // other two (and their loaded catalogues) with it
      expect(spec.layoutVersion, `${slug}: names the layout version it is written under`).toBeGreaterThan(0);
      expect(new Set(pins.map((l) => l.product)).size, `${slug}: each pin belongs to its own item`).toBe(pins.length);
      // nothing sits in the catalogue unstocked — that is what a search lists as "out of stock"
      expect([...new Set(spec.locations.map((l) => l.product))].sort((a, b) => a - b), `${slug}: every item faces on a shelf`).toEqual(
        spec.products.map((_, i) => i)
      );
      expect(stockEverything(structuredClone(spec)), `${slug}: the sweep that stocks strays has nothing to do`).toBe(0);
      expect(spec.products.length, `${slug}: a real catalogue`).toBeGreaterThan(50);
      for (const l of spec.locations) {
        expect(Number.isInteger(l.product) && l.product >= 0 && l.product < spec.products.length, `${slug}: facing of a real item`).toBe(true);
        if (!l.groupOnly) continue;
        expect(shelves.some((s) => inside(s.geometry as never, l)), `${slug}: facing of "${spec.products[l.product].name}" lies on a shelf`).toBe(true);
      }
      const departments = new Set(shelves.map((s) => JSON.parse(s.meta ?? '{}').department));
      for (const c of spec.categories) expect(departments.has(c.name), `${slug}: category "${c.name}" is shelved`).toBe(true);
    }
  });

  it('every item references a stored photo by its database url', () => {
    // the url names a row of the `media` table, which
    // scripts/load-demo-photos.mjs fills from demo-products/
    for (const [slug, build] of MAPS) {
      for (const p of build().products) {
        expect(p.image ?? '', `${slug}: "${p.name}" → ${p.image}`).toMatch(/^\/media\/(?:gen\/)?[a-z0-9-]+\.(?:jpg|svg)$/);
      }
    }
  });

  it('every referenced photo is a file in demo-products (what gets loaded into the database)', () => {
    // (import.meta.url is Node's; the Workers types don't declare it)
    const dir = fileURLToPath(new URL('../demo-products/', (import.meta as { url: string }).url));
    for (const [slug, build] of MAPS) {
      for (const p of build().products) {
        // /media/<file> or /media/gen/<file> — the path under demo-products/
        const file = path.join(dir, (p.image ?? '').replace(/^\/media\//, ''));
        expect(existsSync(file), `${slug}: "${p.name}" → ${p.image} has no file`).toBe(true);
      }
    }
  });

  it('the sweep stocks an item the grouping left out — its department first, any shelf otherwise', () => {
    // a copy: the specs hand out their category list by reference
    const spec = structuredClone(cornerStoreSpec());
    const shelves = spec.elements.filter((e) => e.type === 'shelf');
    const coffee = shelves.find((s) => s.label === 'Coffee & Tea')!;
    spec.categories.push({ name: 'Magazines', color: '#777777', icon: '📖', items: [] });
    const base = spec.products.length;
    spec.products.push(
      { name: 'Auto Weekly', category: 'Magazines', brand: 'X' }, // a category with no shelf
      { name: 'Crossword Book', category: 'Coffee & Tea', brand: 'X' } // an extra item of a shelved category
    );
    const facing = (i: number) => spec.locations.find((l) => l.product === i);
    expect(facing(base)).toBeUndefined();
    expect(stockEverything(spec)).toBe(2);
    expect(stockEverything(spec), 'idempotent').toBe(0);
    for (const i of [base, base + 1]) {
      expect(facing(i)?.groupOnly, 'a planogram-only facing, never a second map pin').toBe(1);
      expect(facing(i)?.groupPin).toBeUndefined();
    }
    expect(inside(coffee.geometry as never, facing(base + 1)!), 'an item of a shelved category joins one of its shelves').toBe(true);
    expect(inside(shelves[0].geometry as never, facing(base)!), 'an item of an unshelved category takes the first shelf').toBe(true);
  });
});

describe('a spec as the Worker\'s seeder reads it', () => {
  it('is what gets written: a fresh boot inserts each store\'s rows, and only those', async () => {
    // an empty database: every lookup comes back empty and every write takes. What is recorded is every
    // INSERT with what it binds — the seeder's own rows, not a copy of the specs
    const answer = { success: true, meta: { changes: 1 }, results: [] as unknown[] };
    const writes: { sql: string; params: unknown[] }[] = [];
    const prepare = (sql: string, params: unknown[] = []) => {
      return {
        bind: (...bound: unknown[]) => prepare(sql, bound),
        first: async () => null,
        all: async () => answer,
        run: async () => {
          writes.push({ sql, params });
          return answer;
        },
      };
    };
    const env = { DB: { prepare, batch: async (stmts: ReturnType<typeof prepare>[]) => Promise.all(stmts.map((s) => s.run())) } } as unknown as Env;
    await seedDemoMaps(env);

    // which store each row is written for: its own row names its slug, and its floor row follows from that
    const slugOf = new Map<unknown, string>();
    for (const w of writes) {
      if (w.sql.startsWith('INSERT INTO stores')) slugOf.set(w.params[0], String(w.params[3]));
      if (w.sql.startsWith('INSERT INTO floors')) slugOf.set(w.params[0], slugOf.get(w.params[1])!);
    }
    // A spec's rows, and the bound parameter each belongs to its store through: its floor (elements,
    // facings) or its store row (categories, products). The stores', floors', users' and app_settings'
    // rows are the seeder's bookkeeping, not a spec's — not counted
    const OWNER_PARAM: Record<string, number> = { map_elements: 1, categories: 1, products: 1, product_locations: 2 };
    const inserted: Record<string, Record<string, number>> = {};
    for (const w of writes) {
      if (!w.sql.startsWith('INSERT INTO ')) continue;
      const table = w.sql.slice('INSERT INTO '.length).split(' ')[0];
      if (!(table in OWNER_PARAM)) continue;
      const slug = slugOf.get(w.params[OWNER_PARAM[table]]);
      if (!slug) continue;
      inserted[slug] = inserted[slug] ?? {};
      inserted[slug][table] = (inserted[slug][table] ?? 0) + 1;
    }
    // the three stores, and nothing written for a store that is not one of them
    expect(Object.keys(inserted).sort()).toEqual(MAPS.map(([slug]) => slug).sort());
    for (const [slug, build] of MAPS) {
      const spec = build();
      expect(inserted[slug], `${slug}: one row per row of its spec, in each table`).toEqual({
        map_elements: spec.elements.length,
        categories: spec.categories.length,
        products: spec.products.length,
        product_locations: spec.locations.length,
      });
    }
  });

  it('carries every field the seeder binds to a column — the types it reads them through are written by hand', () => {
    // Nothing checks demo-specs.d.mts against the specs themselves, and the seeder binds a spec's fields
    // straight into columns that refuse nulls: a field the types promise and a spec lacks would only show
    // at boot, on a fresh database
    const text = (v: unknown) => typeof v === 'string' && v.trim() !== '';
    for (const [slug, build] of MAPS) {
      const spec = build();
      for (const key of ['slug', 'name', 'address', 'description', 'hours', 'floorName', 'skuPrefix'] as const) {
        expect(text(spec[key]), `${slug}: ${key} is written as text`).toBe(true);
      }
      for (const e of spec.elements) {
        expect(text(e.type) && text(e.shape) && typeof e.label === 'string' && e.geometry !== undefined, `${slug}: element "${e.label}"`).toBe(true);
      }
      for (const c of spec.categories) expect(text(c.name) && text(c.color) && text(c.icon), `${slug}: category "${c.name}"`).toBe(true);
      for (const p of spec.products) {
        expect(text(p.name) && text(p.brand), `${slug}: product "${p.name}"`).toBe(true);
        expect(spec.categories.some((c) => c.name === p.category), `${slug}: product "${p.name}" is of one of the spec's categories`).toBe(true);
      }
    }
  });
});

/* A present store is rebuilt only when its floor's size, its facing count or its layout version differs from
 * its spec's (src/seed.ts) — anything else a spec changes, a moved shelf or a renamed item say, reaches a
 * database that already seeded the store only if `layoutVersion` goes up with it. Each spec is therefore
 * pinned here next to the version it is written under, so that changing it stops here: bump the version
 * with it when the stores must be rebuilt for it, and bring the pin up to date either way. */
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
/** A spec by its rows — among them the counts a present store is compared with: its floor's size and its facing count. */
const rows = (spec: NodeSpec) => ({
  layoutVersion: spec.layoutVersion,
  floor: [spec.w, spec.h],
  sku: [spec.skuPrefix, spec.skuPad],
  elements: spec.elements.length,
  shelves: spec.elements.filter((e) => e.type === 'shelf').length,
  categories: spec.categories.length,
  products: spec.products.length,
  facings: spec.locations.length,
  pins: spec.locations.filter((l) => l.groupPin).length,
});
/** What a present store takes only through a rebuild: its floor, the plan, the catalogue's names and order
 *  (they fix the SKUs) and the stocking. Not the photos or the listing — those are brought up to date in place. */
const rebuilt = (spec: NodeSpec) =>
  JSON.stringify([
    spec.floorName, spec.w, spec.h, spec.skuPrefix, spec.skuPad,
    spec.elements, spec.categories.map((c) => [c.name, c.color, c.icon]), spec.products.map((p) => [p.name, p.category, p.brand]),
    spec.locations,
  ]);

/** Each example as last shipped: its rows, and the digest of everything a present store takes only through a rebuild. */
const PINS = {
  'walmart-example': {
    layoutVersion: 3, floor: [96, 62], sku: ['WMX', 6], elements: 179, shelves: 112, categories: 35, products: 1100, facings: 1100, pins: 112,
    rebuilt: '3047dbad7d853fbae8fb0f2e78d5ab02e50d1185ddbbd6c408ff656324ea1c3b',
  },
  'home-depot-example': {
    layoutVersion: 4, floor: [155, 73.4], sku: ['HDX', 5], elements: 363, shelves: 231, categories: 19, products: 704, facings: 704, pins: 231,
    rebuilt: 'eec716f11e82f273025fdac1070f8036f0f9f63f870c8b90a6465f9bafa8a01a',
  },
  'convenience-store-example': {
    layoutVersion: 4, floor: [15.9, 13.2], sku: ['CNV', 4], elements: 65, shelves: 44, categories: 17, products: 160, facings: 160, pins: 44,
    rebuilt: 'ca49138c6cc3bc01fdb2921d91813c2c5053979cb0c1a361d977349040d2f898',
  },
} as const;

describe('each spec as last shipped', () => {
  for (const [slug, build] of MAPS) {
    it(`${slug}: the same rows under the same layout version`, () => {
      const spec = build();
      const { rebuilt: digest, ...counts } = PINS[slug];
      expect(rows(spec), `${slug}: its rows, under its layout version`).toEqual(counts);
      expect(sha(rebuilt(spec)), `${slug}: the floor, the plan, the catalogue's names and the stocking`).toBe(digest);
    });
  }
});
