import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

export const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

// node:sqlite before Node 24 bundles SQLite without FTS5, and migration 006
// (the product search index) would die with a cryptic "no such module: fts5".
// Probe once and fail with a message that names the requirement instead.
const fts5Probe = new DatabaseSync(':memory:');
try {
  fts5Probe.exec('CREATE VIRTUAL TABLE fts5_probe USING fts5(x)');
} catch {
  throw new Error(
    `Node ${process.versions.node}'s built-in SQLite lacks FTS5 (product search needs it). Use Node 24 or newer.`
  );
}
fts5Probe.close();

const MIGRATIONS = [
  {
    name: '001_initial_schema',
    sql: `
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL DEFAULT '',
        avatar_url TEXT NOT NULL DEFAULT '',
        provider TEXT NOT NULL CHECK (provider IN ('google','apple','dev')),
        provider_sub TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE stores (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        address TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        website TEXT NOT NULL DEFAULT '',
        hours TEXT NOT NULL DEFAULT '',
        logo_url TEXT NOT NULL DEFAULT '',
        is_public INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_stores_owner ON stores(owner_id);

      CREATE TABLE floors (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        name TEXT NOT NULL DEFAULT 'Main floor',
        level INTEGER NOT NULL DEFAULT 1,
        width_m REAL NOT NULL DEFAULT 40,
        height_m REAL NOT NULL DEFAULT 30,
        background_url TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_floors_store ON floors(store_id);

      CREATE TABLE map_elements (
        id TEXT PRIMARY KEY,
        floor_id TEXT NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN ('wall','shelf','aisle','zone','entrance','exit','poi')),
        shape TEXT NOT NULL CHECK (shape IN ('rect','polygon','polyline','point')),
        geometry TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        color TEXT NOT NULL DEFAULT '',
        meta TEXT NOT NULL DEFAULT '{}',
        z_index INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX idx_elements_floor ON map_elements(floor_id);

      CREATE TABLE categories (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT '#4f7d3f',
        icon TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX idx_categories_store ON categories(store_id);

      CREATE TABLE products (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
        name TEXT NOT NULL,
        brand TEXT NOT NULL DEFAULT '',
        sku TEXT NOT NULL DEFAULT '',
        barcode TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        price REAL,
        image_url TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_products_store ON products(store_id);

      CREATE TABLE product_locations (
        id TEXT PRIMARY KEY,
        product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        floor_id TEXT NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
        x REAL NOT NULL,
        y REAL NOT NULL,
        rot REAL NOT NULL DEFAULT 0,
        meta TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX idx_locations_product ON product_locations(product_id);
      CREATE INDEX idx_locations_floor ON product_locations(floor_id);
    `,
  },
  {
    name: '002_stock_tracking_and_integrations',
    sql: `
      CREATE TABLE store_api_keys (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        name TEXT NOT NULL DEFAULT '',
        key_hash TEXT NOT NULL UNIQUE,
        key_prefix TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        last_used_at TEXT,
        revoked INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX idx_api_keys_store ON store_api_keys(store_id);

      CREATE TABLE integrations (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        credentials TEXT NOT NULL DEFAULT '{}',
        config TEXT NOT NULL DEFAULT '{}',
        last_sync_at TEXT,
        last_error TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (store_id, provider)
      );
      CREATE INDEX idx_integrations_store ON integrations(store_id);

      CREATE TABLE stock_levels (
        product_id TEXT PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
        quantity REAL NOT NULL DEFAULT 0,
        reorder_point REAL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE stock_movements (
        id TEXT PRIMARY KEY,
        product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        delta REAL NOT NULL,
        resulting_quantity REAL NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'manual',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_movements_product ON stock_movements(product_id);
    `,
  },
  {
    name: '003-floor-snapshots',
    sql: `
      CREATE TABLE floor_snapshots (
        id TEXT PRIMARY KEY,
        floor_id TEXT NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
        elements TEXT NOT NULL,
        element_count INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
      CREATE INDEX idx_snapshots_floor ON floor_snapshots(floor_id, created_at_ms DESC);
    `,
  },
  {
    name: '004-store-geo-views',
    sql: `
      ALTER TABLE stores ADD COLUMN lat REAL;
      ALTER TABLE stores ADD COLUMN lng REAL;
      ALTER TABLE stores ADD COLUMN views INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    name: '005-store-plan',
    sql: `
      ALTER TABLE stores ADD COLUMN plan TEXT NOT NULL DEFAULT 'free';
    `,
  },
  {
    // Full-text search index (docs/INFRASTRUCTURE.md — search cost at scale):
    // LIKE '%q%' scans a store's whole catalog per keystroke; FTS5 serves the
    // same queries from an inverted index. Kept in sync by triggers; category
    // renames are handled by lib/search.js's reindexStoreFts (FK ON DELETE
    // SET NULL actions bypass UPDATE triggers).
    name: '006-product-search-fts',
    sql: `
      CREATE VIRTUAL TABLE products_fts USING fts5(
        name, brand, sku, barcode, category_name,
        tokenize = 'unicode61 remove_diacritics 2'
      );

      INSERT INTO products_fts (rowid, name, brand, sku, barcode, category_name)
        SELECT p.rowid, p.name, p.brand, p.sku, p.barcode, COALESCE(c.name, '')
        FROM products p LEFT JOIN categories c ON c.id = p.category_id;

      CREATE TRIGGER products_fts_ins AFTER INSERT ON products BEGIN
        INSERT INTO products_fts (rowid, name, brand, sku, barcode, category_name)
        VALUES (new.rowid, new.name, new.brand, new.sku, new.barcode,
          COALESCE((SELECT name FROM categories WHERE id = new.category_id), ''));
      END;

      CREATE TRIGGER products_fts_upd AFTER UPDATE OF name, brand, sku, barcode, category_id ON products BEGIN
        DELETE FROM products_fts WHERE rowid = old.rowid;
        INSERT INTO products_fts (rowid, name, brand, sku, barcode, category_name)
          VALUES (new.rowid, new.name, new.brand, new.sku, new.barcode,
            COALESCE((SELECT name FROM categories WHERE id = new.category_id), ''));
      END;

      CREATE TRIGGER products_fts_del AFTER DELETE ON products BEGIN
        DELETE FROM products_fts WHERE rowid = old.rowid;
      END;
    `,
  },
  {
    // Step 1 — store organization: employees join stores with scoped roles
    // (INFRASTRUCTURE.md §9). Owners stay implicit via stores.owner_id; these
    // tables hold everyone else (managers, stock editors, viewers) + invites.
    name: '007-store-members',
    sql: `
      CREATE TABLE IF NOT EXISTS store_members (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('owner','manager','stock','viewer')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (store_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_members_store ON store_members(store_id);
      CREATE INDEX IF NOT EXISTS idx_members_user ON store_members(user_id);

      CREATE TABLE IF NOT EXISTS invitations (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('manager','stock','viewer')),
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        accepted_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_invitations_store ON invitations(store_id);
    `,
  },
  {
    // Sign in with email (magic codes) + Facebook: widen users.provider. A
    // CHECK can't be ALTERed in SQLite — rebuild the table with FKs OFF so
    // the DROP's implicit delete can't cascade into stores/store_members.
    // The pragma is a no-op inside a transaction, so migrate() runs it
    // before BEGIN and restores FKs after COMMIT.
    pragma: 'PRAGMA foreign_keys = OFF;',
    name: '008-auth-email-facebook',
    sql: `
      CREATE TABLE IF NOT EXISTS users_rebuild (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL DEFAULT '',
        avatar_url TEXT NOT NULL DEFAULT '',
        -- 'apple': legacy rows only — no longer a sign-in option
        provider TEXT NOT NULL CHECK (provider IN ('google','apple','dev','email','facebook')),
        provider_sub TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO users_rebuild (id, email, name, avatar_url, provider, provider_sub, created_at)
        SELECT id, email, name, avatar_url, provider, provider_sub, created_at FROM users;
      DROP TABLE users;
      ALTER TABLE users_rebuild RENAME TO users;

      CREATE TABLE IF NOT EXISTS login_tokens (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_login_tokens_email ON login_tokens(email);
    `,
  },
  {
    name: '009-product-image-crop',
    sql: `
      ALTER TABLE products ADD COLUMN image_crop_url TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    // photo credits: every account starts with the free plan's 1000-photo
    // allotment on the account; pay-as-you-go packs top it up (1 credit = 1
    // product photo upload)
    name: '010-user-photo-credits',
    sql: `
      ALTER TABLE users ADD COLUMN photo_credits INTEGER NOT NULL DEFAULT 1000;
    `,
  },
  {
    // size-based photo charging (replaces credits): usage accrues by the
    // byte count of stored images against the account's quota — free quota
    // ≈ 1000 photos at ~200 KB (200 MB); packs extend it
    name: '011-user-photo-storage',
    sql: `
      ALTER TABLE users ADD COLUMN photo_bytes_used INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE users ADD COLUMN photo_bytes_quota INTEGER NOT NULL DEFAULT 209715200;
    `,
  },
  {
    // Demo product photos live in the database: one row per image with its
    // bytes. They used to ship as static SPA assets under
    // frontend/public/demo-products; scripts/seed-demo.mjs now copies them
    // in from backend/demo-products and products reference them at
    // /media/<file> (served by lib/media.js).
    name: '012-media-table',
    sql: `
      CREATE TABLE IF NOT EXISTS media (
        id TEXT PRIMARY KEY,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        etag TEXT NOT NULL,
        data BLOB NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `,
  },
  {
    // Per-instance key/value settings (the Worker's 006 table). The seeder
    // keeps its per-store photo bookkeeping here.
    //
    // This is its own migration on purpose: 012 had already been applied to
    // live databases (as the media table alone) when the need for the table
    // came up — and an applied migration is never re-run, so anything added
    // to it later would never reach those databases. Never edit a migration
    // that has shipped; add the next one.
    name: '013-app-settings',
    sql: `
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
  {
    // A generated catalogue stocks hundreds of thousands of facings, each
    // placed along its shelf (meta.u — see backend/scripts/demo-catalog.mjs).
    // A shelf's planogram window asks for one shelf, one level and a run of
    // positions; this index answers it without reading the whole catalogue.
    name: '014-bulk-catalog-index',
    sql: `
      CREATE INDEX IF NOT EXISTS idx_locations_shelf_window ON product_locations (
        json_extract(meta, '$.shelfId'),
        json_extract(meta, '$.shelf_level'),
        json_extract(meta, '$.u')
      );
    `,
  },
  {
    // The Layout role: may draw the map (fixtures, areas, aisles) but not
    // touch the catalogue — the team position between Stock and Manager. A
    // CHECK can't be ALTERed in SQLite: rebuild both member tables with FKs
    // OFF (as 008 did for users) so the DROPs can't cascade into stores.
    pragma: 'PRAGMA foreign_keys = OFF;',
    name: '015-layout-role',
    sql: `
      CREATE TABLE IF NOT EXISTS store_members_rebuild (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('owner','manager','layout','stock','viewer')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (store_id, user_id)
      );
      INSERT INTO store_members_rebuild (id, store_id, user_id, role, created_at)
        SELECT id, store_id, user_id, role, created_at FROM store_members;
      DROP TABLE store_members;
      ALTER TABLE store_members_rebuild RENAME TO store_members;
      CREATE INDEX IF NOT EXISTS idx_members_store ON store_members(store_id);
      CREATE INDEX IF NOT EXISTS idx_members_user ON store_members(user_id);

      CREATE TABLE IF NOT EXISTS invitations_rebuild (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('manager','layout','stock','viewer')),
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        accepted_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO invitations_rebuild (id, store_id, email, role, token_hash, expires_at, accepted_at, created_at)
        SELECT id, store_id, email, role, token_hash, expires_at, accepted_at, created_at FROM invitations;
      DROP TABLE invitations;
      ALTER TABLE invitations_rebuild RENAME TO invitations;
      CREATE INDEX IF NOT EXISTS idx_invitations_store ON invitations(store_id);
    `,
  },
  {
    // Hanko sign-in: users.provider gains 'hanko'. Same rebuild as 008 (a
    // CHECK can't be ALTERed) — and this table now carries the photo columns
    // 010/011 added, so the rebuild declares and copies them too.
    pragma: 'PRAGMA foreign_keys = OFF;',
    name: '016-hanko-provider',
    sql: `
      CREATE TABLE IF NOT EXISTS users_rebuild (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL DEFAULT '',
        avatar_url TEXT NOT NULL DEFAULT '',
        provider TEXT NOT NULL CHECK (provider IN ('google','apple','dev','email','facebook','hanko')),
        provider_sub TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        photo_credits INTEGER NOT NULL DEFAULT 1000,
        photo_bytes_used INTEGER NOT NULL DEFAULT 0,
        photo_bytes_quota INTEGER NOT NULL DEFAULT 209715200
      );
      INSERT INTO users_rebuild (id, email, name, avatar_url, provider, provider_sub, created_at,
                                 photo_credits, photo_bytes_used, photo_bytes_quota)
        SELECT id, email, name, avatar_url, provider, provider_sub, created_at,
               photo_credits, photo_bytes_used, photo_bytes_quota FROM users;
      DROP TABLE users;
      ALTER TABLE users_rebuild RENAME TO users;
    `,
  },

  // ---- the 017–021 block: one feature each. All plain CREATE/ALTER, no
  // rebuilds, so none needs the FK pragma. ----
  {
    // Search analytics: one row per settled search (and one per result click).
    // No IP, no user — just what was looked for and whether it was found.
    name: '017-search-events',
    sql: `
      CREATE TABLE IF NOT EXISTS search_events (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        q TEXT NOT NULL,
        hits INTEGER NOT NULL DEFAULT 0,
        clicked_product_id TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_search_store_day ON search_events(store_id, created_at);
    `,
  },
  {
    // "This item is not where the map says": signed-in shoppers file these,
    // the owner resolves or dismisses them from the editor.
    name: '018-item-reports',
    sql: `
      CREATE TABLE IF NOT EXISTS item_reports (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        product_id TEXT NOT NULL,
        reporter_user_id TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        resolved_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_reports_store_status ON item_reports(store_id, status);
      CREATE INDEX IF NOT EXISTS idx_reports_reporter_day ON item_reports(reporter_user_id, created_at);
    `,
  },
  {
    // The public directory ("maps in your area"): a store opts in and proves
    // it is who it says — a token on its own website or in its DNS — before
    // it is listed. directory=1 means verified + listed.
    name: '019-store-directory',
    sql: `
      ALTER TABLE stores ADD COLUMN directory INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE stores ADD COLUMN verify_token TEXT NOT NULL DEFAULT '';
      ALTER TABLE stores ADD COLUMN verified_at TEXT;
    `,
  },
  {
    // What kind of place a map is — drives the vocabulary (Shelf/Rack/Stack).
    name: '020-store-kind',
    sql: `
      ALTER TABLE stores ADD COLUMN kind TEXT NOT NULL DEFAULT 'store';
    `,
  },
  {
    // Shopify sync: the integration row (the table exists since 002 but was
    // unused), each product's Shopify variant id, and webhook dedupe.
    name: '021-shopify',
    sql: `
      ALTER TABLE products ADD COLUMN external_id TEXT NOT NULL DEFAULT '';
      CREATE INDEX IF NOT EXISTS idx_products_store_external ON products(store_id, external_id);
      CREATE TABLE IF NOT EXISTS webhook_events (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `,
  },
];

export function migrate() {
  db.exec(`CREATE TABLE IF NOT EXISTS migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  );`);
  const applied = new Set(db.prepare('SELECT name FROM migrations').all().map((r) => r.name));
  for (const m of MIGRATIONS) {
    if (applied.has(m.name)) continue;
    // optional per-migration pragma (e.g. FKs off for a table rebuild) —
    // pragmas are no-ops inside a transaction, so they run before BEGIN
    if (m.pragma) db.exec(m.pragma);
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO migrations (name) VALUES (?)').run(m.name);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    } finally {
      if (m.pragma) db.exec('PRAGMA foreign_keys = ON;');
    }
  }
}

export function newId() {
  return crypto.randomUUID();
}
