# StoreMap — Global Hosting & Scale Plan (100K maps)

**Status: part built, part plan.** StoreMap runs on one Cloudflare Worker
(`worker/`) with a D1 database and an R2 bucket behind it; §4–§8 describe that
deployment as it is. The rest specifies how StoreMap scales from there to
~100,000 store maps with worldwide delivery, online backups, employee
logins/permissions, warehouse support, and offline map transfer — at the lowest
realistic monthly cost.

Companion docs: [README](../README.md) (product) · [ARCHITECTURE.md](ARCHITECTURE.md)
(current implementation) · [PLAN.md](PLAN.md) (original design) ·
[DEPLOY-CLOUDFLARE.md](DEPLOY-CLOUDFLARE.md) (the deploy runbook).

---

## 1. Executive summary

**The stack, as deployed:**

| Layer | Choice | Why cheapest |
|---|---|---|
| Global edge / CDN / DNS / TLS / DDoS | **Cloudflare** | the Worker's own platform: the SPA is served as static assets and public map JSON from the Worker's edge cache, so shopper traffic reaches D1 only on a cache miss |
| App hosting | **Cloudflare Workers** — one Worker, `storemap` | nothing to run: one deployment, no machines, no containers |
| Database | **D1** (SQLite, binding `DB`) | the app's SQL runs on it as written, behind an async API; no server to operate |
| Media (floor plans, logos, product photos) | **Cloudflare R2** (binding `MEDIA`) | $0.015/GB-mo, **$0 egress** — images are served straight through Cloudflare |
| Backups | D1 Time Travel + scheduled `d1 export`; R2 copied out; per-store export bundles | pennies — see §7 |

**Cost curve (see §13 for the math):** R2 storage is the only line with a unit
price this document commits to. Workers and D1 fit the free tier at launch and
move to the paid plan when a daily limit is hit — loading the three example
catalogues alone is about 1.8 million rows written.

| Stage | Stores | Est. monthly |
|---|---|---|
| Launch | ≤ 1 K | R2 ≈ $0.30; Workers and D1 free, or the paid plan |
| Growth | ≤ 10 K | R2 ≈ $0.75; the paid plan |
| Scale | ≤ 100 K | R2 ≈ $4 (200 GB, versioned); the paid plan |

The architecture principle that makes this cheap: **reads are public and
immutable-ish, writes are rare.** Shopper map views (the 99% traffic) are served
from the edge cache worldwide for free; only owner edits and cache misses reach
the database. One Worker in front of one database is therefore the whole shape
until the per-database ceiling of §5.

---

## 2. Requirements → design mapping

| Requirement | Answer |
|---|---|
| Up to 100 K maps | §3 traffic model, §5 data layer phases, §13 scale stage |
| Online backup | §7 D1 Time Travel + exports, R2 copies |
| Worldwide hosting | §6 the edge cache in front of one Worker |
| Cheapest price | §13 cost model per stage |
| A managed platform that scales (nothing of our own to run) | §4 platform decision — Cloudflare Workers (+ compared alternatives) |
| Employee logins & edit permissions | §9 roles, schema, permission matrix, invite flow |
| Warehouse support | §10 sites, bins, transfers, pick routes |
| Offline transfer of maps | §11 PWA offline, export/import bundle, offline edit queue |

---

## 3. Traffic & size model (the numbers that drive everything)

Assumptions per average store: 2 floors, 40 map elements, 50 products, 50 pins,
2 MB uploaded media (floor plan + logo). Shoppers: 500 views/store/month (QR-code
driven, bursty on weekends).

- **Rows**: 100 K stores × ~140 rows ≈ 14 M rows ≈ **5–7 GB** of database. SQLite
  holds that comfortably — though not in one D1 (§5).
- **Media**: 100 K × 2 MB ≈ 200 GB → R2 ≈ **$3/mo**, served with $0 egress.
- **Shopper reads**: 50 M views/mo ≈ 19 req/s average, ~10× weekend peaks
  (~200 req/s). All cacheable (§6).
- **Editor writes**: autosave is throttled to ≤ 1/min/floor (already built).
  If 3% of stores are actively editing at peak: 3 K editors × ~0.2 saves/min ≈
  **10 writes/s** — trivial for one D1 writer. What is metered is rows
  written: an autosave re-inserts the floor's whole element list.

Conclusion: the workload is *read-heavy, edge-cacheable, write-light*. One
Worker behind a global edge, in front of one database, is the correct shape
until the database ceiling of §5.

---

## 4. Hosting platform decision

**Constraints:** a Worker is invoked per request — there is no long-lived
process and no local disk. A cold start re-runs the first-boot steps
(migrations, the example-store seed) once per isolate; state lives in D1 and
R2, reached through bindings; SQL is async, and a multi-statement transaction
is an atomic D1 batch.

| Option | Fit | Verdict |
|---|---|---|
| **Cloudflare Workers + D1 + R2** ✅ | the whole app in one Worker (`worker/src/index.ts`): Hono routes, the SPA as static assets, a SQLite database and an object store by binding, an hourly cron, an edge cache — nothing to provision but the database and the bucket | **What runs.** Deploys and rollbacks are Wrangler commands; the scale path is "shard the database" (§5) |
| A long-lived app server on a VM (Fly.io, Railway, Render) | a process to keep alive with its own TLS, backups and deploys | Rejected: nothing of our own to run |
| Hetzner + Coolify | best raw €/vCPU, but self-managed machines and a 2026 price hike that made US/Asia locations 2–3× EU pricing | Budget alternative for one region only |
| Neon Postgres, AWS (ECS/Fargate, Lightsail) | powerful, but cost and complexity overkill until ≫100 K stores | Later options, if a SQLite shard is ever not enough |

**Topology (as deployed — the bindings are in the repo-root `wrangler.jsonc`):**

```
Cloudflare edge — DNS · TLS · WAF / rate-limiting rules
│
├─ Static assets (frontend/dist) — the built SPA; these paths never invoke the Worker
│
├─ Edge cache (caches.default) — the public map JSON, 5 min, purged per store on an edit
│
└─ Worker `storemap` (worker/src/index.ts) — Hono routes, per-isolate rate limits,
   │  security headers; invoked for /api, /uploads, /media, /s, sitemap and robots
   │
   ├─ D1 `storemap` (binding DB) — maps, catalogue, sessions, the photo meter, the demo photos
   ├─ R2 `storemap-media` (binding MEDIA) — uploaded images, behind the daily media budget
   ├─ Outbound — Hanko (sign-in tokens), Stripe (Checkout + webhooks), Shopify (Admin API)
   └─ Hourly cron (0 * * * *) — Shopify re-sync, session prune
```

---

## 5. Data layer strategy (phased, smallest change first)

**Phase A — one D1 (now → ~10 K stores).** Every table lives in the one
`storemap` database (binding `DB`), reached through the async helpers in
`worker/src/db.ts`. In practice:

- A **D1 batch is atomic** on its own, and nothing holds across separate
  batches, so a large write (element autosave, store duplication, a bundle
  import) is sent as consecutive 50-statement batches — each atomic on its
  own, and the caller designed to heal a partial apply (the editor re-sends
  the whole floor).
- **Rows written are the metered quantity.** The free plan allows a database
  100,000 rows written a day (00:00 UTC to 00:00 UTC) and nothing can write
  once past that until the next day; the paid plan has no daily cap. A store's
  autosave is cheap; seeding the example catalogues is not (≈ 5 rows written
  per catalogue row).
- **Migrations run at boot** (`worker/src/migrate.ts`), idempotent and safe to
  race with another cold start — there is no migration step to run by hand.

One D1 is fine to ~8–10K stores; shard by store when approaching it.

**Phase B — shard by store (escape hatch > 10 K or write-heavy).**
Store rows never join across stores, so the natural shard key is `store_id`:
`shards = hash(store_id) % N` → N databases, each behind a Worker bound to it;
one routing Worker resolves `/api/stores/:id*` and `/s/:slug` (after one
slug→shard lookup cached at the edge) and forwards the request. Public reads
stay cached regardless of shard count. No code change on this path until
needed.

**5.1 Media is off the database (done).** Uploaded images live in R2 from the
start (`worker/src/storage.ts`): magic-byte-validated bytes are written as
`uploads/<uuid>.<ext>` and the returned URL is stored in `background_url` /
`logo_url` / `image_url` / `image_crop_url`; the Worker serves them with a
year-long immutable cache. Deleting or replacing media removes the object
(best-effort). Versioning on the bucket, if switched on, is the rollback for a
deleted object. The R2 daily budget (§8) bounds what media can cost on a bad
day. The example maps' own photos are the exception by design: they sit in D1
(`media`), so they never draw on the budget owners' uploads depend on.

---

## 6. Worldwide delivery (the free part)

- **DNS/CDN**: a custom domain on the Worker; TLS is automatic. What is cached
  where:
  - `/assets/*` (SPA bundle, content-hashed): served as static assets — these
    paths never invoke the Worker (`run_worker_first` in `wrangler.jsonc` lists
    only `/api/*`, `/uploads/*`, `/media/*`, `/s/*` and the two SEO files).
  - `/api/public/stores/:slug` (the shopper's map JSON): 5 minutes in the
    Worker's edge cache (`caches.default`, `worker/src/cache.ts`) — shoppers get
    ≤ 5-min-old maps without touching D1, and D1 sees only cache misses.
  - `/uploads/*` (R2 media): immutable keys, 1 year. `/media/*` (the example
    maps' photos): 1 day, revalidated by ETag.
  - Everything else under `/api/*`: `no-store` (already the default on every
    API response).
- **Invalidation on publish/edit**: after a successful elements autosave or
  publish toggle — every public-data mutation — `touchStore` drops that
  store's cached payload from the edge cache (`worker/src/cache.ts`), so
  shoppers see the change within seconds. No purge API is involved.
- **Offline on the shopper's phone**: the service worker (`frontend/public/sw.js`)
  keeps the app shell and the last public payloads for 30 days and shows the
  saved map first — the QR flow works with no signal after the first view
  (§11.1).
- **Edit latency worldwide**: an edit is one request to the Worker and a
  handful of database queries, wherever the owner is. The Worker's own rate
  limiting is per isolate (§8) — a burst limit per location, not a global
  quota.

---

## 7. Backup & disaster recovery

| Layer | Mechanism | RPO / retention |
|---|---|---|
| D1 | **Time Travel** — built-in point-in-time restore: `npx wrangler d1 time-travel restore storemap --timestamp "<ISO>"` | point-in-time |
| D1 (file copy) | `npx wrangler d1 export storemap --remote --output backup.sql` on a schedule, kept off Cloudflare | as often as it runs |
| R2 media | the bucket holds the only copy of owners' images: copy the objects out with any S3-compatible client against the bucket's S3 endpoint (an R2 API token) — Wrangler's `r2 object get` fetches them one at a time | as often as it runs |
| Per store | `GET /api/stores/:id/export` — a bundle with the store's images embedded; `POST /api/stores/import` restores it as a draft | on demand |
| Code | every deploy is a version; roll back from the dashboard or with Wrangler (the runbook's §8) | every deployment |

**RTO targets:** there is no machine to lose — a Worker has no local state, so
"the app died" has no equivalent. A bad deploy is undone with a rollback
(seconds); data is undone with a Time Travel restore or by re-importing the
last export. What deserves a drill is the data side: quarterly, restore the
newest `backup.sql` into a scratch database
(`npx wrangler d1 execute <scratch-db> --remote --file backup.sql`, the way the
runbook's test copy is loaded) and diff row counts against production. Add
that as a scheduled job, and an alarm on the age of the newest export.

---

## 8. Ops, security, monitoring (cheap-tier)

- **Account**: one Cloudflare account owns the Worker `storemap`, the D1
  database `storemap` and the R2 bucket `storemap-media` — all three named in
  the repo-root `wrangler.jsonc`. A second Worker plus its own database and
  bucket on the same account makes a test copy (the runbook's §8); the one rule
  is never to let the test Worker bind the live database.
- **Secrets**: `npx wrangler secret put NAME` (or the dashboard) — never in the
  repo: `HANKO_API_URL`, `STRIPE_SECRET_KEY`, `STRIPE_PHOTO_PRICE_ID`,
  `STRIPE_WEBHOOK_SECRET`, and the optional `CREDENTIALS_KEY`,
  `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`. The session secret is generated on first
  boot and kept in D1 — `SESSION_SECRET` only seeds a fresh database — and no
  rotation step is wired (changing it would end every sign-in).
- **The R2 daily budget** (`R2_DAILY_BUDGET`, default 25,000 operations a
  day — reads, writes and deletes): the circuit breaker that keeps media cost
  bounded. Past it, images answer with a labelled placeholder and uploads
  pause until the next UTC day, while the map itself keeps working. Raise it
  in `wrangler.jsonc` as stores grow; `0` switches the breaker off.
- **The hourly cron** (`0 * * * *`): re-syncs every Shopify-connected store and
  drops expired sign-in sessions. With no store connected it is one read and
  one delete.
- **Rate limiting**: Cloudflare's WAF rate-limiting rules in front of `/api/*`
  (runbook step 5) — before the Worker, so blocked bots never touch the
  database — plus the Worker's own fixed-window limits on every sensitive
  route (sign-in, uploads, image uploads, reports, the v1 API). Those are per
  isolate: burst control, not a global quota.
- **Monitoring**: dashboard → Workers & Pages → storemap → Metrics; D1 and R2
  have their own usage tabs. Set a billing notification as an alarm bell, and
  watch the two things that bite first — rows written against the free plan's
  daily allowance, and the R2 budget tripping. The Worker says so in its logs
  (`[boot] demo seed failed`, `[media] no stored photos …`, a failed Shopify or
  Stripe webhook). UptimeRobot (or any pinger) on `/api/health`.
- **Deploys and rollbacks**: `npm run deploy` in `worker/` builds the SPA and
  runs `wrangler deploy`; pushes to `main` redeploy automatically if the
  repository is connected to Workers Builds. To preview a change, `npx wrangler versions
  upload` gives a URL on the same Worker, to promote or discard; to undo a
  deploy, Dashboard → storemap → Deployments → Rollback. A preview shares the
  production database, so schema-changing migrations deserve a rehearsal on
  the test copy first.
- **Multi-tenant hygiene at 100 K**: slugs are `UNIQUE` already; add per-store API
  key quotas when StockTrack v1 usage grows (simple counters table).

---

## 9. Employee logins & editing permissions (spec)

> **Status (2026-12-04): built.** Teams ship — roles `owner`, `manager`,
> `layout`, `stock`, `viewer` (`worker/src/members.ts`), invitations by email
> as 48-hour single-use links, and every owner route gated server-side on the
> caller's role (`worker/src/ownership.ts`). Sign-in is Hanko (or Cloudflare
> Access), not the OIDC providers this spec assumed. Not built from the spec
> below: `audit_log` and `floor_snapshots.edited_by`. The spec is kept as the
> design record; the permission matrix in force is the code's (`ROLES`,
> `canEditMap`, `canEditCatalog`).

A store has one `owner_id`. The spec below adds teams on top of it without
breaking anything.

### 9.1 Schema (additive migration)

```
store_members(id, store_id→stores, user_id→users, role TEXT CHECK IN
              ('owner','manager','editor','stock','viewer'),
              invited_by→users, created_at)  UNIQUE(store_id, user_id)

invitations(id, store_id, email, role, token_hash, expires_at 48h,
            accepted_at)   -- magic-link invites, single-use

audit_log(id, store_id, user_id, action, entity, entity_id, detail JSON,
          created_at)     -- every elements PUT, product CRUD, transfer, restore
floor_snapshots.edited_by → users   -- changelog entries name their author
```

### 9.2 Permission matrix (enforced server-side — in the code: `worker/src/ownership.ts`)

| Capability | owner | manager | editor | stock | viewer |
|---|---|---|---|---|---|
| Edit map (elements PUT, restore) | ✅ | ✅ | ✅ | — | — |
| Products & categories CRUD | ✅ | ✅ | ✅ | — | — |
| Place/move pins | ✅ | ✅ | ✅ | — | — |
| Adjust stock, receive transfers | ✅ | ✅ | — | ✅ | — |
| View map + stock dashboard | ✅ | ✅ | ✅ | ✅ | ✅ |
| Integrations & API keys | ✅ | ✅ | — | — | — |
| Invite members (≤ own role) | ✅ | ✅ | — | — | — |
| Publish toggle, store profile | ✅ | ✅ | — | — | — |
| Delete store / transfer ownership / billing | ✅ | — | — | — | — |

Rules: a manager can never create an owner; editors can't touch stock numbers
(map team ≠ inventory team); everything defaults closed (`viewer` sees nothing
public-only unless granted).

### 9.3 Sign-in & session spec

- Identity: keep Google/Apple OIDC; **add email magic-link** for employees
  without them (same `users` table, `provider='email'`): POST email → rate-limited
  (5/h/ip) → single-use 15-min link → session identical to today's HMAC cookie.
- Invites: owner pastes emails → invitation links → user signs in with any method
  matching that email → membership row created.
- Sessions: viewer/stock 30 d (as today); editor/manager 12 h inactivity timeout
  (config per store later). Cookie flags unchanged.
- Client: editor toolbar shows "Signed in as X · role" + member management panel
  under the Store tab (list, invite, change role, remove).

### 9.4 What changes where (checklist for implementation)

1. ✅ Built — the tables above are migrations `009-store-members` and
   `017-layout-role` in `worker/src/migrate.ts`.
2. ✅ Built — `worker/src/ownership.ts`: `ownedStore` and `ownedFloor` take the
   minimum role, and every route declares it.
3. Not built: autosave writes `floor_snapshots.edited_by`; History tab shows
   "by ⟨name⟩".
4. Not built: audit-log inserts piggyback on the same transactions.

---

## 10. Warehouse support for stores (spec)

> **Status (2026-12-04): not built, except that a map can already be marked as
> a warehouse (`stores.kind`) and gets warehouse vocabulary and templates.**

Model: a grocery "store account" can have multiple **sites** — front-of-house
floors it already has, plus one or more backroom/warehouse sites. Editors draw
warehouse racks with the same tools; products live in both places with separate
quantities; the existing A* engine becomes a picking route engine.

### 10.1 Schema

```
sites(id, store_id→stores, name, kind 'store'|'warehouse', address)
floors.site_id → sites          -- nullable, defaults to the store's first site
product_locations.meta.bin_code -- rack/bin label for warehouse picks
stock_levels.site_id            -- quantity per site (today it is per product only)

transfer_orders(id, store_id, product_id, qty,
                from_site_id, to_site_id,
                status 'draft'|'in_transit'|'received'|'cancelled',
                created_by→users, created_at, received_at)
```

`stock_movements` gains `transfer_id` so a received transfer writes two linked
movements (−from site, +to site) atomically.

### 10.2 Behavior

- **Warehouse maps**: same editor, same shapes; warehouse sites get rack-style
  labels and are excluded from the shopper viewer by default (`is_public` per
  site, default off for warehouses).
- **Restock flow**: in the store view, a product below reorder point shows
  "Send from warehouse" if `stock_levels(warehouse) > 0` → creates a draft
  transfer → stock role marks it in transit → receiving at the shelf confirms
  quantity and posts both movements.
- **Pick routes**: a warehouse pick list (all items for a transfer order) is
  ordered by the existing `navgrid` A*: nearest-neighbor tour across bin
  anchors on the warehouse floor, drawn on the 2D/3D map exactly like shopper
  routes. This is a pure reuse of the wayfinder — zero new geometry code.
- **Permissions**: warehouse staff get `stock` (§9) — they see maps read-only,
  manage transfers, never edit fixtures.
- **Integrations**: POS sync targets the *store* site; a WMS/ERP adapter
  (a sibling of `worker/src/shopify.ts`) targets warehouse stock.

---

## 11. Offline transfer of maps (spec)

> **Status (2026-12-04):** §11.1 is built (the service worker,
> `frontend/public/sw.js`). §11.2 is built in a different shape than sketched
> here — one JSON document, `storemap.export/1`, with images embedded base64,
> every image's bytes and the importer's photo storage checked before the
> first row is written (`worker/src/transfer.ts`; ARCHITECTURE §4.8). §11.3 is
> not built.

Three distinct meanings, all specified:

### 11.1 Offline viewing on shopper phones (PWA)

In-store Wi-Fi is often bad — the QR flow must work offline after first view.

- Add a service worker: **precache** the hashed SPA bundle; **runtime-cache**
  `GET /api/public/stores/:slug` with stale-while-revalidate (network TTL 5 min,
  cache 30 d) into Cache Storage; store the last 5 viewed stores' payloads in
  IndexedDB (payloads are a few KB gzipped).
- UI: offline banner ("Offline — showing saved map"), taps on search are hidden
  or served from the cached product list (search runs client-side against the
  cached payload — the whole catalog is already in that JSON).
- Route+fly features work offline (all client-side math) — a shopper can pull up
  the route to an item with airplane mode on, after having opened the map once.

### 11.2 Export / import bundle (transfer between accounts or instances)

```
GET  /api/stores/:id/export   →  storemap-bundle v1
{
  "format": "storemap-bundle", "version": 1, "exported_at": "...",
  "store": {...}, "categories": [...], "products": [...],
  "sites": [...],                       // v1.1 when §10 lands
  "floors": [...], "elements": [...], "locations": [...],
  "media": [{ "key": "stores/<id>/<uuid>.webp", "sha256": "..." }]
}
POST /api/stores/import       ←  same shape (multipart incl. media files)
```

- Export streams media from R2 or emits signed URLs; import re-uploads and
  re-keys under the new store id. Element geometry passes through the existing
  `validateElement` — the server never trusts imported JSON.
- Roles: export = owner/manager; import = any owner (creates a new store,
  preserving or regenerating ids; collisions impossible because ids are
  namespaced on write).
- Same endpoint doubles as **manual backup** and as "chain copies a template
  store into store #57".

### 11.3 Offline *editing* queue (deliberately minimal)

Full CRDT/offline-collab editing is rejected as over-engineering for v1. Instead:

- The editor already autosaves to an outbox in IndexedDB when offline; on
  reconnect each queued elements-PUT is replayed tagged with the
  `floor_snapshots` id it was based on.
- Server compare: if the floor's head snapshot moved on (someone else edited),
  the replay is rejected 409 with both versions; the UI offers **Keep mine /
  Load theirs**. Last-writer-wins otherwise. This is ~150 lines of client code,
  no new server concepts, and covers the real case (owner edits in a dead-Zone
  stockroom).

---

## 12. Rollout plan (stages, triggers, actions)

| Stage | Trigger | Actions |
|---|---|---|
| **0 — Launch** (≤1 K stores) | now | ✅ **running on this stack** — one Worker on Cloudflare (D1 + R2 + static assets), the edge cache, the R2 daily budget, the hourly cron. Runbook: [DEPLOY-CLOUDFLARE.md](DEPLOY-CLOUDFLARE.md) |
| **1 — Growth** (≤10 K) | more stores, or the free plan's daily limits | ✅ built: teams and roles (§9); PWA offline (§11.1); export/import (§11.2). Next: a scheduled `d1 export` and R2 copy kept off-site, and the restore drill of §7 |
| **2 — Scale** (≤100 K) | approaching ~10 K stores in one database | shard by store (Phase B §5); warehouse sites (§10) if enterprise accounts demand |
| **3 — Beyond** | >100 K or write spikes | more shards; revisit the data layer if a SQLite shard is not enough |

---

## 13. Cost model (monthly, USD)

Three things are metered on this stack: **Workers**, **D1** (storage and the
rows it reads and writes) and **R2** (storage and operations).
The free plan covers a launch; the paid plan removes the daily caps. This
section keeps the one unit price the document has always carried — R2 storage
at $0.015/GB-month — and leaves Workers and D1 to Cloudflare's pricing pages,
which change more often than this file.

**Phase 0 — Launch (~1 K stores, ~2 GB DB, 20 GB media)**

| Item | Cost |
|---|---|
| Cloudflare (DNS, TLS, WAF) | $0 |
| Workers + D1 | free plan, or the paid plan while the example catalogues are loaded (≈ 1.8 million rows written) |
| R2: 20 GB + ops (free tier covers ops) | ~$0.30 |
| **Total** | **~$0.30 + the paid plan, once it is needed** |

**Phase 1 — Growth (~10 K stores, ~1 GB DB→10 GB, 40 GB media)**

| Item | Cost |
|---|---|
| Workers + D1 | the paid plan; D1 storage and rows read grow with the catalogue — the line to watch |
| R2 40 GB + versioning | ~$0.75 |
| **Total** | **~$0.75 + the paid plan** |

**Phase 2 — Scale (100 K stores, ~6 GB data in all, 200 GB media)**

| Item | Cost |
|---|---|
| Workers + D1 | the paid plan |
| R2 200 GB (+ versioned noncurrent ~60 d) | ~$4 |
| Uptime check (UptimeRobot free) | $0 |
| **Total** | **~$4 + the paid plan** |

> The Photo plan ($2 a month for 10 GB) is priced against this: an account on
> the plan that fills its 10 GB costs ≈ $0.15 a month in R2 storage at list
> price, before operations.

---

## 14. Risks & open questions

1. **One D1 is the Phase-A ceiling** — fine at ~10 writes/s, but the Phase-B
   trigger should be codified: the rule of thumb is 8–10 K stores per database,
   and a p95 autosave latency above ~500 ms is the signal to watch.
2. **Only public data may be cached.** The Worker puts one payload in the edge
   cache — the public store map (`cachedJson`) — and every other `/api`
   response leaves with `no-store`. A CI check that hits owner endpoints with
   a warm cache and asserts they are never served from it is still to add.
3. **Offline edit conflicts** (§11.3) choose LWW by default — acceptable while
   editing is per-store and rare; revisit if chains have many simultaneous
   editors per store.
4. **Import trust**: ✅ built — bundle imports validate every image's bytes
   (`detectImage`) and every element (`validateElement`) before the first row
   is written, on the same code path as uploads.
5. **GDPR/data residency** (EU grocers may ask): the data lives where
   Cloudflare keeps the D1 database and the R2 bucket. A residency guarantee
   needs a separate deployment placed accordingly — priced as a dedicated stack
   per chain, not the platform; it is not designed here.

---

*The R2 figure is Cloudflare's list price (researched Oct 2026 — see
[Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing)).
Workers and D1 prices are on Cloudflare's own pricing pages. Re-verify
quarterly.*
