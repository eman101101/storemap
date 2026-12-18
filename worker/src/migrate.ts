/**
 * Schema migrations + first-boot bootstrap. Runs once per isolate; guarded so
 * concurrent cold starts can't double-apply.
 */
import type { Env } from './config';
import { all, first, run } from './db';
import { randomToken } from './util';

const MIGRATIONS: { name: string; sql: string; batch?: boolean }[] = [
  {
    name: '001_initial_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL DEFAULT '',
        avatar_url TEXT NOT NULL DEFAULT '',
        provider TEXT NOT NULL CHECK (provider IN ('google','apple','dev')),
        provider_sub TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS stores (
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
      CREATE INDEX IF NOT EXISTS idx_stores_owner ON stores(owner_id);
      CREATE TABLE IF NOT EXISTS floors (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        name TEXT NOT NULL DEFAULT 'Main floor',
        level INTEGER NOT NULL DEFAULT 1,
        width_m REAL NOT NULL DEFAULT 40,
        height_m REAL NOT NULL DEFAULT 30,
        background_url TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_floors_store ON floors(store_id);
      CREATE TABLE IF NOT EXISTS map_elements (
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
      CREATE INDEX IF NOT EXISTS idx_elements_floor ON map_elements(floor_id);
      CREATE TABLE IF NOT EXISTS categories (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT '#4f7d3f',
        icon TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_categories_store ON categories(store_id);
      CREATE TABLE IF NOT EXISTS products (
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
      CREATE INDEX IF NOT EXISTS idx_products_store ON products(store_id);
      CREATE TABLE IF NOT EXISTS product_locations (
        id TEXT PRIMARY KEY,
        product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        floor_id TEXT NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
        x REAL NOT NULL,
        y REAL NOT NULL,
        rot REAL NOT NULL DEFAULT 0,
        meta TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX IF NOT EXISTS idx_locations_product ON product_locations(product_id);
      CREATE INDEX IF NOT EXISTS idx_locations_floor ON product_locations(floor_id);
    `,
  },
  {
    name: '002_stock_tracking_and_integrations',
    sql: `
      CREATE TABLE IF NOT EXISTS store_api_keys (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        name TEXT NOT NULL DEFAULT '',
        key_hash TEXT NOT NULL UNIQUE,
        key_prefix TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        last_used_at TEXT,
        revoked INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_api_keys_store ON store_api_keys(store_id);
      CREATE TABLE IF NOT EXISTS stock_levels (
        product_id TEXT PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
        quantity REAL NOT NULL DEFAULT 0,
        reorder_point REAL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS stock_movements (
        id TEXT PRIMARY KEY,
        product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        delta REAL NOT NULL,
        resulting_quantity REAL NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'manual',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_movements_product ON stock_movements(product_id);
    `,
  },
  {
    name: '003-floor-snapshots',
    sql: `
      CREATE TABLE IF NOT EXISTS floor_snapshots (
        id TEXT PRIMARY KEY,
        floor_id TEXT NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
        elements TEXT NOT NULL,
        element_count INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_snapshots_floor ON floor_snapshots(floor_id, created_at_ms DESC);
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
    name: '006-app-settings',
    sql: `
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
  {
    name: '007-r2-budget',
    sql: `
      CREATE TABLE IF NOT EXISTS r2_budget (
        day TEXT PRIMARY KEY,
        used INTEGER NOT NULL DEFAULT 0
      );
    `,
  },
  {
    // Full-text search index.
    // Rowid-based triggers stay correct through FK SET NULL and cascades.
    name: '008-product-search-fts',
    sql: `
      CREATE VIRTUAL TABLE IF NOT EXISTS products_fts USING fts5(
        name, brand, sku, barcode, category_name,
        tokenize = 'unicode61 remove_diacritics 2'
      );

      -- Backfill must be idempotent: a cold-start race loser re-runs this
      -- migration, and a plain INSERT ... SELECT would duplicate every row.
      DELETE FROM products_fts;
      INSERT INTO products_fts (rowid, name, brand, sku, barcode, category_name)
        SELECT p.rowid, p.name, p.brand, p.sku, p.barcode, COALESCE(c.name, '')
        FROM products p LEFT JOIN categories c ON c.id = p.category_id;

      CREATE TRIGGER IF NOT EXISTS products_fts_ins AFTER INSERT ON products BEGIN
        INSERT INTO products_fts (rowid, name, brand, sku, barcode, category_name)
        VALUES (new.rowid, new.name, new.brand, new.sku, new.barcode,
          COALESCE((SELECT name FROM categories WHERE id = new.category_id), ''));
      END;

      CREATE TRIGGER IF NOT EXISTS products_fts_upd AFTER UPDATE OF name, brand, sku, barcode, category_id ON products BEGIN
        DELETE FROM products_fts WHERE rowid = old.rowid;
        INSERT INTO products_fts (rowid, name, brand, sku, barcode, category_name)
        VALUES (new.rowid, new.name, new.brand, new.sku, new.barcode,
          COALESCE((SELECT name FROM categories WHERE id = new.category_id), ''));
      END;

      CREATE TRIGGER IF NOT EXISTS products_fts_del AFTER DELETE ON products BEGIN
        DELETE FROM products_fts WHERE rowid = old.rowid;
      END;
    `,
  },
  {
    // Step 1 — store organization.
    name: '009-store-members',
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
    // One product per (store, sku) — makes SKU upserts race-free (concurrent
    // imports can no longer duplicate a SKU). Existing duplicates are deduped
    // first, keeping the lowest rowid per (store_id, sku); NULL/empty SKUs
    // stay allowed via the partial index.
    name: '010-unique-store-sku',
    sql: `
      DELETE FROM products
       WHERE sku IS NOT NULL AND sku != ''
         AND rowid NOT IN (
           SELECT MIN(rowid) FROM products WHERE sku IS NOT NULL AND sku != '' GROUP BY store_id, sku
         );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_products_store_sku
        ON products(store_id, sku) WHERE sku IS NOT NULL AND sku != '';
    `,
  },
  {
    // Sign in with email (magic codes) + Facebook: widen users.provider. A
    // CHECK can't be ALTERed in SQLite — rebuild the table with FKs OFF so
    // the DROP's implicit delete can't cascade into stores/store_members
    // (verified against remote D1: with FKs on, the naive rebuild wipes
    // stores). Runs as ONE batch: pragma state does not survive separate
    // D1 statements.
    batch: true,
    name: '011-auth-email-facebook',
    sql: `
      PRAGMA foreign_keys=OFF;
      CREATE TABLE IF NOT EXISTS users_rebuild (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL DEFAULT '',
        avatar_url TEXT NOT NULL DEFAULT '',
        provider TEXT NOT NULL CHECK (provider IN ('google','apple','dev','email','facebook')),
        provider_sub TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO users_rebuild (id, email, name, avatar_url, provider, provider_sub, created_at)
        SELECT id, email, name, avatar_url, provider, provider_sub, created_at FROM users;
      DROP TABLE users;
      ALTER TABLE users_rebuild RENAME TO users;
      PRAGMA foreign_keys=ON;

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
    name: '012-product-image-crop',
    sql: `
      ALTER TABLE products ADD COLUMN image_crop_url TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    // photo credits: every account starts with the free plan's 1000-photo
    // allotment on the account; pay-as-you-go packs top it up (1 credit = 1
    // product photo upload)
    name: '013-user-photo-credits',
    sql: `
      ALTER TABLE users ADD COLUMN photo_credits INTEGER NOT NULL DEFAULT 1000;
    `,
  },
  {
    // size-based photo charging (replaces credits): usage accrues by the
    // byte count of stored images against the account's quota — free quota
    // ≈ 1000 photos at ~200 KB (200 MB); packs extend it
    name: '014-user-photo-storage',
    sql: `
      ALTER TABLE users ADD COLUMN photo_bytes_used INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE users ADD COLUMN photo_bytes_quota INTEGER NOT NULL DEFAULT 209715200;
    `,
  },
  {
    // Product photos can live in the database: one row per image with its
    // bytes. The example stores' photos are such a set — loaded by hand; the
    // Worker only serves it (media.ts) — and products reference them at
    // /media/<file>.
    name: '015-media-table',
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
    // A generated catalogue stocks hundreds of thousands of facings, each
    // placed along its shelf (meta.u). A shelf's planogram window asks for
    // one shelf, one level and a run of positions; this index answers it
    // without reading the whole catalogue
    name: '016-bulk-catalog-index',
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
    // OFF (the pragma holds only inside one batch), as 011 did for users.
    batch: true,
    name: '017-layout-role',
    sql: `
      PRAGMA foreign_keys=OFF;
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
      PRAGMA foreign_keys=ON;
    `,
  },
  {
    // Hanko sign-in: users.provider gains 'hanko'. Same one-batch rebuild as
    // 011 (a CHECK can't be ALTERed; the pragma holds only inside a batch) —
    // and users now carries the photo columns 013/014 added, so the rebuild
    // declares and copies them too.
    batch: true,
    name: '018-hanko-provider',
    sql: `
      PRAGMA foreign_keys=OFF;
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
      PRAGMA foreign_keys=ON;
    `,
  },

  // ---- the 019–023 block: one feature each. Plain
  // CREATE/ALTER, no batch — statements run one by one and are idempotent. ----
  {
    // Search analytics: one row per settled search (and per result click).
    name: '019-search-events',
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
    // "This item is not where the map says": signed-in shoppers file these.
    name: '020-item-reports',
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
    // The public directory: opt-in + proof of ownership before listing.
    name: '021-store-directory',
    sql: `
      ALTER TABLE stores ADD COLUMN directory INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE stores ADD COLUMN verify_token TEXT NOT NULL DEFAULT '';
      ALTER TABLE stores ADD COLUMN verified_at TEXT;
    `,
  },
  {
    // What kind of place a map is — drives the vocabulary.
    name: '022-store-kind',
    sql: `
      ALTER TABLE stores ADD COLUMN kind TEXT NOT NULL DEFAULT 'store';
    `,
  },
  {
    // Shopify sync. The integrations table was never created on D1 (002 here
    // only made the keys/stock tables), so it is created in this migration.
    name: '023-shopify',
    sql: `
      CREATE TABLE IF NOT EXISTS integrations (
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
      CREATE INDEX IF NOT EXISTS idx_integrations_store ON integrations(store_id);
      ALTER TABLE products ADD COLUMN external_id TEXT NOT NULL DEFAULT '';
      CREATE INDEX IF NOT EXISTS idx_products_store_external ON products(store_id, external_id);
      CREATE TABLE IF NOT EXISTS webhook_events (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `,
  },
  {
    // Photo storage metering: which account uploaded a product's original
    // photo and how big it is, so the bytes go back when that image is
    // replaced or removed. The crop is derived from the original and never
    // charged.
    name: '024-product-photo-ledger',
    sql: `
      ALTER TABLE products ADD COLUMN image_bytes INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE products ADD COLUMN image_paid_by TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    // The Photo plan on the account: a Stripe subscription.
    name: '025-user-photo-plan',
    sql: `
      ALTER TABLE users ADD COLUMN stripe_customer_id TEXT NOT NULL DEFAULT '';
      ALTER TABLE users ADD COLUMN stripe_subscription_id TEXT NOT NULL DEFAULT '';
      ALTER TABLE users ADD COLUMN photo_plan_active INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE users ADD COLUMN photo_plan_renews_at TEXT NOT NULL DEFAULT '';
      ALTER TABLE users ADD COLUMN photo_plan_cancel_at TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    // Sessions: one row per sign-in. The cookie carries the session id, and a
    // request is signed in only while that row exists and has not expired —
    // so logging out ends that session for good, copied cookie or not.
    name: '026-sessions',
    sql: `
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
    `,
  },
  {
    // The audit log: one row per recorded action, saying who did what to
    // which store. It has no foreign key to stores on purpose — a deleted
    // store's history must outlive it. created_at is whole seconds from the
    // database's own clock; entries written in the same second are ordered by
    // when they were written (listAudit, audit.ts).
    // invited_by: who sent the invitation that brought a member in — on the
    // invitation, and copied onto the member when it is accepted.
    name: '027-audit',
    sql: `
      CREATE TABLE IF NOT EXISTS audit_log (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL,
        actor_user_id TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL DEFAULT (unixepoch())
      );
      CREATE INDEX IF NOT EXISTS idx_audit_store_time ON audit_log(store_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_audit_actor_time ON audit_log(actor_user_id, created_at);
      ALTER TABLE store_members ADD COLUMN invited_by TEXT NOT NULL DEFAULT '';
      ALTER TABLE invitations ADD COLUMN invited_by TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    // Every page, export and owner search lists a store's items by name,
    // ignoring case, then by id (src/routes/public.ts, stores.ts). At 120,000
    // items that was a sort of the whole store per request; with this index
    // the order comes out of the index, a page at a time.
    name: '028-catalog-order',
    sql: `
      CREATE INDEX IF NOT EXISTS idx_products_store_name ON products(store_id, name COLLATE NOCASE, id);
    `,
  },
  {
    // Shopify's inventory webhooks name an inventory ITEM, which is not the
    // variant: a synced variant carries its id, and the index finds the one
    // product of a store by it (src/shopify.ts).
    name: '029-shopify-inventory-item',
    sql: `
      ALTER TABLE products ADD COLUMN inventory_item_id TEXT NOT NULL DEFAULT '';
      CREATE INDEX IF NOT EXISTS idx_products_store_inventory_item ON products(store_id, inventory_item_id);
    `,
  },

  // ---- 030–: the membership ----
  {
    // The membership on the account. The subscription itself stays in the
    // photo_plan_* columns of 025, which it has always been: the plan began as
    // photo storage alone, and grew into everything a member gets. What is
    // new: how the member pays, when the free trial ends, that the trial has
    // been had (once an account), and a membership given by hand —
    // member_until, a date, set in the database for an account that is owed one.
    name: '030-membership',
    sql: `
      ALTER TABLE users ADD COLUMN membership_interval TEXT NOT NULL DEFAULT '';
      ALTER TABLE users ADD COLUMN membership_trial_ends_at TEXT NOT NULL DEFAULT '';
      ALTER TABLE users ADD COLUMN membership_trial_used_at TEXT NOT NULL DEFAULT '';
      ALTER TABLE users ADD COLUMN member_until TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    // Stock control: who the shop buys from, the orders it raises to them and
    // what came of each, and what each item costs and comes packed as. A
    // physical count and the low-stock line need no tables of their own: a
    // count is movements in the ledger, as every change is.
    //
    // stock_events is the way out to other systems: one row per movement of a
    // store that has a webhook, written by the trigger below — from wherever
    // the movement came (a count, an order received, a file, Shopify, the API)
    // — until it has been delivered. The trigger is what makes that complete:
    // no write path has to remember to announce itself.
    name: '031-stock-control',
    sql: `
      CREATE TABLE IF NOT EXISTS suppliers (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        contact TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_suppliers_store ON suppliers(store_id);

      CREATE TABLE IF NOT EXISTS purchase_orders (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        supplier_id TEXT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
        number INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        note TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        ordered_at TEXT,
        received_at TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_purchase_orders_number ON purchase_orders(store_id, number);

      CREATE TABLE IF NOT EXISTS purchase_order_lines (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
        product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        quantity REAL NOT NULL,
        cost_price REAL,
        received_quantity REAL
      );
      CREATE INDEX IF NOT EXISTS idx_purchase_order_lines_order ON purchase_order_lines(order_id);
      CREATE INDEX IF NOT EXISTS idx_purchase_order_lines_product ON purchase_order_lines(product_id);

      CREATE TABLE IF NOT EXISTS stock_events (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        movement_id TEXT NOT NULL REFERENCES stock_movements(id) ON DELETE CASCADE,
        state TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        delivered_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_stock_events_pending ON stock_events(store_id, state);

      CREATE TRIGGER IF NOT EXISTS stock_movement_event AFTER INSERT ON stock_movements
      WHEN EXISTS (SELECT 1 FROM integrations i JOIN products pr ON pr.store_id = i.store_id
                   WHERE pr.id = NEW.product_id AND i.provider = 'stock-webhook')
      BEGIN
        INSERT INTO stock_events (id, store_id, movement_id)
        SELECT lower(hex(randomblob(16))), pr.store_id, NEW.id FROM products pr WHERE pr.id = NEW.product_id;
      END;

      ALTER TABLE products ADD COLUMN supplier_id TEXT NOT NULL DEFAULT '';
      ALTER TABLE products ADD COLUMN supplier_code TEXT NOT NULL DEFAULT '';
      ALTER TABLE products ADD COLUMN cost_price REAL;
      ALTER TABLE products ADD COLUMN pack_size REAL;
    `,
  },
  {
    // The membership's billing, as records of its own (stripe.ts). A checkout
    // is written here BEFORE Stripe is asked for it, under an id of our own
    // that travels to Stripe as both the idempotency key and the session's
    // client_reference_id: so a request that is retried — after a crash, a
    // timeout — is answered with the session the first attempt made, and an
    // event that outruns the save still finds its row. billing_operations is
    // the same record for every other call that changes something at Stripe.
    //
    // The account also carries the subscription's own status as Stripe last
    // said it, with the moment that was read: a write lands only if nothing
    // read later has landed, so an older event cannot undo a newer one.
    name: '032-membership-billing',
    sql: `
      ALTER TABLE users ADD COLUMN membership_status TEXT NOT NULL DEFAULT '';
      ALTER TABLE users ADD COLUMN membership_synced_at TEXT NOT NULL DEFAULT '';

      CREATE TABLE IF NOT EXISTS membership_checkouts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        interval TEXT NOT NULL,
        trial INTEGER NOT NULL,
        price_id TEXT NOT NULL,
        amount_cents INTEGER NOT NULL,
        currency TEXT NOT NULL,
        state TEXT NOT NULL,
        session_id TEXT NOT NULL DEFAULT '',
        customer_id TEXT NOT NULL DEFAULT '',
        subscription_id TEXT NOT NULL DEFAULT '',
        request TEXT NOT NULL,
        result TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_membership_checkouts_user ON membership_checkouts(user_id, created_at);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_membership_checkouts_session ON membership_checkouts(session_id) WHERE session_id <> '';

      CREATE TABLE IF NOT EXISTS billing_operations (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        user_id TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL,
        request TEXT NOT NULL,
        result TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `,
  },
  {
    // Email-and-password sign-in (emailauth.ts), the alternative to Hanko that
    // SIGNIN_PROVIDER names. An account made by it is a `provider = 'email'`
    // row — already among the permitted — with its password hash (empty until
    // one is set), when its address was proved by a link sent to it, and the
    // failed attempts that lock the password for a while. A link sent by
    // email is a row in email_tokens: kept as a hash, good once, for a while.
    name: '033-email-signin',
    sql: `
      ALTER TABLE users ADD COLUMN password_hash TEXT;
      ALTER TABLE users ADD COLUMN password_set_at TEXT;
      ALTER TABLE users ADD COLUMN email_verified_at TEXT;
      ALTER TABLE users ADD COLUMN signin_failed_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE users ADD COLUMN signin_failed_at INTEGER;

      CREATE TABLE IF NOT EXISTS email_tokens (
        hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        purpose TEXT NOT NULL CHECK (purpose IN ('verify','reset')),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_email_tokens_user ON email_tokens(user_id, purpose);
    `,
  },
];

/**
 * Split SQL into statements. Triggers (BEGIN…END blocks) contain semicolons
 * internally, so a naive ';' split truncates them — accumulate until BEGIN/END
 * keywords balance instead.
 *
 * Those decisions are read off a copy with string literals and comments
 * blanked out: a backup dump (backup.ts) carries user text, and a ';', a quote
 * or the word BEGIN inside a value is data, not syntax. A piece that holds
 * nothing but comments is not a statement (D1 refuses to run one).
 */
export function splitStatements(sql: string): string[] {
  const code = sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length));
  const out: string[] = [];
  // the statement being assembled, and its syntax-only twin
  let cur = '';
  let curCode = '';
  let from = 0;
  const take = (upto: number) => {
    cur = cur ? `${cur};${sql.slice(from, upto)}` : sql.slice(from, upto);
    curCode = curCode ? `${curCode};${code.slice(from, upto)}` : code.slice(from, upto);
    from = upto + 1;
  };
  for (let i = code.indexOf(';'); i !== -1; i = code.indexOf(';', i + 1)) {
    take(i);
    const begins = (curCode.match(/\bBEGIN\b/g) || []).length;
    const ends = (curCode.match(/\bEND\b/g) || []).length;
    if (begins === 0 || ends >= begins) {
      if (curCode.trim()) out.push(cur.trim());
      cur = '';
      curCode = '';
    }
  }
  take(code.length);
  if (curCode.trim()) out.push(cur.trim());
  return out;
}

/**
 * Apply pending migrations. Safe to run again at any time — another isolate
 * may be mid-migration, or this one may be recovering an abandoned bootstrap
 * (see bootstrap()): every statement is an IF NOT EXISTS, a tolerated
 * duplicate or a re-runnable backfill, and the ledger insert is OR IGNORE.
 */
export async function migrate(env: Env): Promise<void> {
  await run(
    env,
    `CREATE TABLE IF NOT EXISTS migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );`
  );
  const applied = new Set((await all(env, 'SELECT name FROM migrations')).map((r) => r.name as string));
  for (const m of MIGRATIONS) {
    if (applied.has(m.name)) continue;
    // ALTER TABLE can't run inside a D1 batch with other DDL; statements run
    // one by one — each migration is idempotent via IF NOT EXISTS / its guard.
    // EXCEPT migrations flagged `batch`: they need pragma state (e.g.
    // foreign_keys=OFF around a table rebuild) to hold across statements,
    // which only survives within a single batch/transaction.
    if (m.batch) {
      // One transaction: it either applies whole or not at all.
      try {
        await env.DB.batch(splitStatements(m.sql).map((s) => env.DB.prepare(s)));
      } catch (err) {
        if (!tolerable(err)) throw err;
      }
    } else {
      for (const statement of splitStatements(m.sql)) {
        // The guard is per statement: one ALTER that another cold start
        // applied first must not abandon the statements after it — they would
        // never run again, since the migration is recorded as applied below.
        try {
          await run(env, statement);
        } catch (err) {
          if (!tolerable(err)) throw err;
        }
      }
    }
    // OR IGNORE: a concurrent isolate may have recorded this migration first
    // (the UNIQUE constraint on name is the loser's only failure mode).
    await run(env, 'INSERT OR IGNORE INTO migrations (name) VALUES (?)', m.name);
  }
}

/**
 * The error of a statement that another isolate applied first — 004/005's
 * ALTERs fail with "duplicate column" once the column is there. Only these
 * are tolerated; anything else fails the migration, which then stays
 * unrecorded and is run again by the next cold start.
 */
function tolerable(err: unknown): boolean {
  return /duplicate column|already exists|unique constraint/i.test(String((err as Error).message || ''));
}

/**
 * The session-signing secret. SESSION_SECRET, when set, is used for a fresh
 * database; a database that already generated one keeps it, so existing
 * sign-ins survive whatever the binding says.
 */
async function resolveSessionSecret(env: Env): Promise<string> {
  const row = await first(env, "SELECT value FROM app_settings WHERE key = 'session_secret'");
  if (row) return row.value as string;
  const secret = String(env.SESSION_SECRET || '').trim() || randomToken(48);
  await run(env, "INSERT OR IGNORE INTO app_settings (key, value) VALUES ('session_secret', ?)", secret);
  const stored = await first(env, "SELECT value FROM app_settings WHERE key = 'session_secret'");
  return (stored?.value as string) || secret;
}

/* ---- once per isolate, shared by every request ---- */

/** The bootstrap in flight on this isolate — the one started by whichever request got here first. */
let booting: Promise<string> | null = null;
/** Set the moment a bootstrap succeeds; every later request just reads it. */
let booted: string | null = null;

/**
 * How long a request waits on a bootstrap that ANOTHER request started before
 * it gives up on that one and runs its own. A cold start is ~1.5 s of D1
 * round-trips, so this is only ever reached by a run that was abandoned.
 */
const FOLLOW_MS = 10_000;

/**
 * Wait on another request's bootstrap — never without a way out. A promise
 * belongs to the request that created it: if that request ends while the
 * bootstrap is still pending, the promise can never settle, and the runtime
 * either rejects the wait or leaves it hanging. An isolate left holding such a
 * promise failed EVERY request it got for the rest of its life. Resolves null
 * when the wait failed or has taken implausibly long, so the caller can start
 * a bootstrap of its own instead.
 */
function follow(attempt: Promise<string>): Promise<string | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), FOLLOW_MS);
    attempt.then(
      (secret) => {
        clearTimeout(timer);
        resolve(secret);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      }
    );
  });
}

/**
 * First-boot bootstrap: migrations, then the session secret. Resolves with
 * the session secret.
 *
 * Once per isolate: requests that arrive while it is in flight share the one
 * run. `keepAlive` is that run's lifeline — the request that starts it hands
 * the promise to ctx.waitUntil(), which keeps the request (and so the promise)
 * alive until the run settles even if the request itself ends first. Should a
 * run be abandoned anyway, the next request waits it out (follow()) and then
 * runs a bootstrap of its own, so the isolate heals instead of staying dead.
 */
export async function bootstrap(
  env: Env,
  keepAlive?: (pending: Promise<unknown>) => void
): Promise<string> {
  if (booted !== null) return booted;
  // A failure clears `booting` itself; an abandoned run has nobody left to do
  // that, so the waiter does. Either way, look again before starting one: other
  // waiters may already have got a new run going.
  for (let waited = 0; booting && waited < 2; waited++) {
    const running = booting;
    const secret = await follow(running);
    if (secret !== null) return (booted ??= secret);
    if (booting === running) booting = null;
  }
  const attempt = (async () => {
    await migrate(env);
    return resolveSessionSecret(env);
  })();
  booting = attempt;
  // the derived promise never rejects: waitUntil() logs a rejection as an uncaught exception
  keepAlive?.(attempt.catch(() => {}));
  try {
    const secret = await attempt;
    booted = secret;
    return secret;
  } catch (err) {
    // Never memoise failure — a losing isolate must be able to retry on the
    // next request instead of 500ing for its whole lifetime.
    if (booting === attempt) booting = null;
    throw err;
  }
}
