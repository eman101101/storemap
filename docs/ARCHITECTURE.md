# StoreMap — Architecture & Technical Reference

This document is the deep, implementation-level companion to [README.md](../README.md)
(the what/why) and [PLAN.md](PLAN.md) (the original design plan — a historical
document). For function-by-function documentation of every file see [CODE_REFERENCE.md](CODE_REFERENCE.md);
for the prioritized backlog see [IMPROVEMENTS.md](IMPROVEMENTS.md); for scale, backups
and cost see [INFRASTRUCTURE.md](INFRASTRUCTURE.md). It explains **how
every part of StoreMap actually works**: the data model, the Worker (its
cross-site check, rate limits, error tracking, audit log and backups among
it), the 2D SVG map engine, the two 3D engines (the classic painter with the
full camera and clipping math, and the WebGL engine beside it), the wayfinder,
the editor, the photo meter and the Photo plan, the demo seeder, and the test
suites.

---

## 1. System overview

```
┌───────────────────────────────┐        ┌────────────────────────────────────────┐
│ Browser (any device)          │        │ Cloudflare Worker — one engine         │
│                               │        │ (worker/src/index.ts, Hono)            │
│  React 19 SPA (Vite build)    │──API──▶│ ├─ Auth: Hanko (RS256 JWT)             │
│  ┌─────────────────────────┐  │ assets │ ├─ Sessions: one row per sign-in       │
│  │ Shopper viewer /s/:slug │  │◀───────│ ├─ REST API (JSON)                     │
│  │  · 2D SVG map engine    │  │        │ ├─ StockTrack v1 key API               │
│  │  · 3D: Canvas2D + WebGL │  │        │ ├─ Photo meter + Photo plan (Stripe)   │
│  │  · A* wayfinder         │  │        │ ├─ /s/:slug share pages, sitemap       │
│  │ Editor /dashboard/...   │  │        │ └─ CSRF check · rate-limit bindings    │
│  └─────────────────────────┘  │        │ D1 (SQLite) ── maps, catalogue,        │
└───────────────────────────────┘        │               sessions, the meter,     │
                                         │               the demo photos          │
                                         │ R2 bucket  ── uploaded images, backups │
                                         │ Assets     ── the built SPA            │
                                         └────────────────────────────────────────┘
```

**A request's path through the Worker** (`worker/src/index.ts`):

1. **Assets first.** `run_worker_first` in `wrangler.jsonc` sends only
   `/api/*`, `/uploads/*`, `/media/*`, `/s/*`, `/sitemap.xml` and `/robots.txt`
   through the Worker; every other path is answered by the platform straight
   from the built SPA (`frontend/dist`).
2. **Set-up, once per isolate.** Each request builds its `Config` with
   `makeConfig(c.env, origin)` and gets the session secret from `bootstrap()`.
   On a fresh isolate `bootstrap` also runs the migrations and seeds the
   example stores — once, shared by every request that arrives while it runs.
3. **Cross-site check.** `csrfGuard` (`worker/src/http.ts`) runs for all of
   `/api/*` before anything touches the database: a POST, PUT, PATCH or
   DELETE that a browser says is cross-site, or that names a foreign
   `Origin`, is refused with 403. `/api/webhooks/*` and `/api/v1/*` are
   exempt (§4.3).
4. **Identity.** `attachUser` resolves the `st_session` cookie — or a Cloudflare
   Access assertion — into `c.get('user')`, or leaves it null (§4.3).
5. **Routes**, mounted in order: `/api/health`, `/api/auth`, `/api/stores`
   (stores, then stock, CSV and the store features on the same prefix),
   `/api/floors`, `/api/public`, `/api/v1`, `/api/webhooks`, then the catalogue
   and team routers at `/api` — the activity log is one of the team routes —
   and `/api/uploads` (§4.4). Each open or expensive route carries its own
   limiter, backed by a Rate Limiting binding (§4.3).
6. **Headers on the way out.** `nosniff`, a strict referrer policy,
   `X-Frame-Options: DENY`, a locked-down Permissions-Policy, and
   `Cache-Control: no-store` on `/api` responses unless the handler set its
   own — the public store payload does (5 minutes at the edge for the map, 1
   for its item pages, §4.2).

Design principles:

1. **One Worker, one origin.** The Worker serves both the API and the built
   SPA, so session cookies are first-party and deployment is a single
   release — `npm run deploy` in `worker/` builds the SPA and the Worker
   together (§13).
2. **Few heavy dependencies.** The classic 3D view is first-party TypeScript on
   Canvas2D; three.js — the other 3D engine — is a lazy chunk fetched only when
   a 3D map opens with WebGL chosen (§8.3.1). The database is D1, a managed
   SQLite reached through a binding; media is an R2 binding. The main bundle
   is 464 kB and gzips to about 156 kB (the build of `1b99782`); the sign-in
   widget (~47 kB gzipped) and three.js (~134 kB gzipped) load on demand.
3. **Meters are the universal unit.** Every coordinate in the database, the API, both
   renderers, and the wayfinder is in meters. Origin is the floor's top-left corner
   with **y increasing downward** (screen convention) and **z increasing upward**
   (3D only — the 2D map has no z).
4. **Renders on demand.** Neither 3D engine runs a continuous frame loop. Frames are
   drawn when the camera, data, or viewport changes — idle means zero work, which
   matters for phones and old laptops.

---

## 2. Repository layout

```
wrangler.jsonc           deploy config: bindings (DB, MEDIA, ASSETS), vars, five Rate
                         Limiting bindings, the hourly cron
worker/                  the only engine — a Cloudflare Worker
  src/
    index.ts             entry: middleware, route mounting, /uploads + /media, SEO, cron
    config.ts            Env bindings + per-request Config; the Photo plan's terms (PHOTO_PLAN)
    db.ts                first / all / run / count / stmt over D1
    migrate.ts           MIGRATIONS (001–029) + bootstrap(), once per isolate
    seed.ts              builds the example stores — their plans live in one place,
                         scripts/demo-specs.mjs, which this imports (§11)
    session.ts           one row per sign-in: currentUser, attachUser, upsertUser
    access.ts            Cloudflare Access sign-in (optional)
    photos.ts            the photo meter  ·  stripe.ts  the Photo plan (§4.7)
    transfer.ts          store export / import bundles (§4.8)
    storage.ts           R2 media + the daily budget  ·  media.ts  demo photos from D1
    cache.ts             edge cache for public payloads  ·  ownership.ts  the role gates
    backup.ts            the hourly backup: dump, gzip, store, prune (§4.11)
    audit.ts             the activity log (§4.10)  ·  errors.ts  error reports (§4.9)
    stock.ts csv.ts shopify.ts sealed.ts members.ts analytics.ts reports.ts
    verify.ts geocode.ts search.ts seo.ts http.ts validate.ts crypto.ts util.ts
    routes/
      auth.ts stores.ts floors.ts catalog.ts public.ts uploads.ts stock.ts
      data.ts (CSV + StockTrack v1) features.ts members.ts webhooks.ts
  scripts/               demo-specs.mjs, demo-catalog.mjs, load-demo-catalog.mjs,
                        load-demo-photos.mjs …; deploy.mjs (the deploy chain, §13),
                        upload-sourcemaps.mjs, restore-drill.mjs (§4.11)
  demo-products/         the example maps' photo files
  test/                  unit tests, the D1 double, the Wrangler harness; integration/
                        the tests that boot the real runtime
frontend/
  src/
    main.tsx App.tsx      router (each page lazy-loaded behind ErrorBoundary), auth
                          context, the login and plan dialogs, top-nav (hidden on /s/:slug)
    contexts.ts           the auth, login-modal and plan-modal contexts (§5)
    api.ts                typed fetch wrapper (JSON + raw uploads)
    types.ts              row types; the parsed element union and typed meta (§6)
    styles.css            design tokens + all component styles
    lib/
      geometry.ts         shared 2D math: viewport transforms, rect corners,
                          hit tests, shelfAnchor (pin→shelf-face snapping)
      mapColors.ts        element palette + the 3D theme, shared by both renderers
      navgrid.ts          wayfinder: grid build + A* + smoothing (§7)
      camera3d.ts sceneBuild.ts faces.ts bsp.ts pickFixture.ts
      classicRenderer.ts overlay.ts labels.ts
                          the classic 3D engine, one module per concern (§8);
                          render3d.ts is the barrel the components import
      idleWork.ts         a generator run a slice at a time in idle time (§8.5)
      threeScene.ts       WebGL engine: the same faces as three.js meshes (§8.3.1)
      prefs.ts            per-device 2D/3D and renderer choice, and whether the
                          frame guard may switch it (§8.3.1)
      frameGuard.ts       counts WebGL frames while a shopper drags (§8.3.1)
      productPage.ts      a paged store's items: merge a page, list them (§9)
      csvPreview.ts       the CSV import's preview — a mirror of the server's parser
      reporter.ts         error reports from the browser (§4.9)
    components/
      Landing.tsx Login.tsx Dashboard.tsx StockPage.tsx
      ViewerPage.tsx      shopper experience (state owner for route + camera)
      MapCanvas.tsx       2D SVG engine + editor interactions (§6)
      Map3D.tsx           3D canvas component, both engines (§8)
      ShelfDetail.tsx     planogram modal (bays/levels/facings)
      EditorPage.tsx      owner editor: layout, tool rail, wiring (§10)
      editor/             its panels (element, floor, history, pins, products, store)
                          and its hooks: usePinStore, useAutosave, useSidePanel,
                          useProductPlacement, usePlanogramEditor, tourSteps
      CsvImportModal.tsx  the one CSV import dialog (§10)
      Team.tsx            the Team modal (roster, invites, recent activity) · InviteAcceptPage
      PricingModal.tsx    the Photo plan dialog  ·  ui.tsx  Field/Modal primitives
docs/                     PLAN.md (design plan) · ARCHITECTURE.md (this file)
e2e/                      Playwright journeys over the real Worker
```

---

## 3. Data model

D1 tables (see the `MIGRATIONS` list in `worker/src/migrate.ts`; ids are UUID strings):

| table | purpose | notable columns |
|---|---|---|
| `users` | sign-in identities | `email UNIQUE`, `provider`, `provider_sub` — `hanko` is the live sign-in; `dev` holds the example stores' demo owners and Cloudflare Access identities; the rest are legacy values. The photo meter: `photo_bytes_used`, `photo_bytes_quota` (200 MB by default). The Photo plan: `stripe_customer_id`, `stripe_subscription_id`, `photo_plan_active`, `photo_plan_renews_at`, `photo_plan_cancel_at` |
| `sessions` | one row per sign-in (§4.3) | `user_id`, `created_at`, `expires_at` (unix seconds); indexed on `user_id` and `expires_at` |
| `stores` | one row per store | `owner_id → users`, `slug UNIQUE`, `is_public 0 or 1`, profile fields (address/hours/phone/website/logo_url), `kind` (what sort of place it is), the directory fields (`directory`, `verify_token`, `verified_at`), `lat` / `lng` |
| `floors` | one per store level | `width_m`, `height_m` (the floor slab size), `level`, `background_url` (tracing image) |
| `map_elements` | every drawn fixture | `type`, `shape`, `geometry` (JSON, meters), `label`, `color` ('' = type default), `z_index` |
| `categories` | product groupings | `name`, `color` (drives marker/stocking colors), `icon` |
| `products` | catalog | `category_id → categories SET NULL`, `name`, `brand`, `sku` (unique per store), `barcode`, `price`, `image_url`, `image_crop_url`; the photo ledger `image_bytes`, `image_paid_by` — who uploaded the original and how big it is (§4.7); `external_id` (a Shopify variant's gid) and `inventory_item_id` (reserved for the resumable Shopify sync — no code writes it yet) |
| `product_locations` | a pin: "this product is here" | `product_id`, `floor_id`, `x`, `y`, `rot`, `meta` (the owning shelf, planogram placement, group flags) |
| `stock_levels` / `stock_movements` | built-in stock tracking | per-product quantity + full delta log — a movement is written only when the count changes (§4.5) |
| `store_api_keys` | StockTrack v1 credentials | `key_hash` (SHA-256), `key_prefix` shown in UI |
| `store_members` / `invitations` | teams | role is one of `owner`, `manager`, `layout`, `stock`, `viewer`; an invitation stores a `token_hash` and expires 48 h after it is made; both carry `invited_by` — who sent the invitation that brought the member in (migration 027) |
| `audit_log` | the activity log (§4.10) | `store_id`, `actor_user_id`, `action` (one of `AUDIT_ACTIONS`), `target`, `detail` (≤ 500 chars), `created_at` (whole seconds, from the database clock). No foreign key to `stores`, so a deleted store's history outlives it; indexed on `(store_id, created_at)` and `(actor_user_id, created_at)` |
| `integrations` | a store's Shopify connection | `credentials` sealed AES-256-GCM, `config` (shop domain, item→product ids), `last_sync_at`, `last_error` |
| `webhook_events` | Shopify webhook dedupe | `id` = `X-Shopify-Webhook-Id`, recorded before the event is handled |
| `search_events` | search analytics | `store_id`, `q`, `hits`, `clicked_product_id` — no IP, no user |
| `item_reports` | misplaced-item reports | `status` (`open`, `resolved` or `dismissed`), `reporter_user_id`; the per-reporter daily cap is counted from this table |
| `floor_snapshots` | autosave history | `elements` (the floor's whole element JSON), `element_count`, `created_at_ms`; at most 20 per floor |
| `media` | the example maps' product photos | `mime`, `size`, `etag`, `data` (the bytes) — served at `/media/<file>` |
| `products_fts` | full-text search index | FTS5 over name / brand / sku / barcode / category, kept current by triggers on `products` |
| `app_settings` | key/value store for the Worker | the generated `session_secret` and `credentials_key`; the seeder's `seed:layout:<slug>`, `seed:building:<slug>`, `seed:catalog:<slug>`, `seed:photos:<slug>` |
| `r2_budget` | the media circuit breaker | `day`, `used` — one row per UTC day |
| `migrations` | applied-script ledger | `name UNIQUE` — `migrate()` records each script with `INSERT OR IGNORE`, so a concurrent cold start is harmless |

Three of this round's details live in indexes and columns rather than tables:
`028-catalog-order` adds `idx_products_store_name` on
`products(store_id, name COLLATE NOCASE, id)` — the public pager, the CSV
export and the v1 lists all order a store's items by name (ignoring case),
then by id, so with the index the order comes out a page at a time instead of
a sort of the whole store; `029-shopify-inventory-item` adds
`products.inventory_item_id` and its index, kept for the resumable Shopify
sync (§4.6).

**Element geometry JSON** (parsed by `types.parseElement` into `MapElement.geom`):

| shape | JSON | notes |
|---|---|---|
| `rect` | `{ x, y, w, h, rot }` | `rot` degrees clockwise around the rect center |
| `polygon` | `[[x,y], …]` | closed; used for zone polys |
| `polyline` | `[[x,y], …]` | open; walls and aisle markings |
| `point` | `{ x, y }` | entrance / exit / POI |

**Element types and their meaning**

| type | blocking for walking? | 2D | 3D |
|---|---|---|---|
| `wall` | yes | filled rect / thick line | box, 3.2 m tall |
| `shelf` | yes | filled rect | box, 1.5 m tall |
| `zone` | no | translucent rect/poly tint | flat tint, 0.06 m |
| `aisle` | no | dashed polyline | flat ribbon, 0.04 m |
| `entrance` / `exit` / `poi` | no | circled glyph + label | billboard pin, 1.35 m |

---

## 4. The Worker — deep dive

### 4.1 App bootstrap (`worker/src/index.ts`)

The entry point exports `{ fetch, scheduled }`. `fetch` sends `/api`, `/uploads`,
`/media`, `/s/` and the two SEO paths through the Hono app and hands everything
else to the `ASSETS` binding — the same list as `run_worker_first` in
`wrangler.jsonc`. Inside the app, a global middleware builds the per-request
`Config` with `makeConfig(c.env, origin)` and gets the session secret from
`bootstrap()`; a second middleware sets the security headers on the way out:
`X-Content-Type-Options: nosniff`,
`Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`,
and a `Permissions-Policy` that disables camera and microphone (geolocation
stays allowed — "maps in your area" asks the shopper where they are). `/api`
responses get `Cache-Control: no-store` unless the handler set its own — the
edge-cached public store payload sets `public, s-maxage=300`, and its item
pages `s-maxage=60` (§4.2). There is deliberately no CSP: `index.html` carries
an inline pre-paint script a strict CSP could break.

Router order matters: `/api/auth`, `/api/stores` (stores, then stock, CSV and
the store features mounted on the same prefix), `/api/floors`, `/api/public`
and `/api/v1` (both reachable without a cookie by design), `/api/webhooks`,
**then** the routers mounted at bare `/api` — the catalogue and the team
routes — followed by `/api/uploads`; a JSON 404 (`Unknown API endpoint`)
catches the rest of `/api`. For all of `/api/*`, `csrfGuard` runs first and
`attachUser` after it (§4.3). Unknown `/api` paths never return an HTML stack.

Handlers follow Hono's own conventions rather than hand-rolled equivalents.
The app is `new Hono<AppEnv>()` (`config.ts` types the bindings), so `c.env`
needs no cast. A handler that needs a store, floor, member or product calls a
loader — `ownedStore`, `ownedFloor`, `floorOf(rank)`, `featureStore`,
`storeOf`, `memberOf(rank)`, `productOf` — which **throws** the 401, 403 or
404 as an `HTTPException` and returns the row; nothing is unwrapped with
`instanceof Response`. `app.onError(handleError)` (`http.ts`) turns those into
JSON `{ error }` (an `HTTPException` keeps its status, anything else is a 500
plus a log and — when `SENTRY_DSN` is set — a report to the error tracker,
§4.9), so a router mounted on a bare `new Hono()` would answer with text.
The loaders are registered per route, never with a router-wide `use`: a
router-wide one would also catch the member and catalogue routes mounted under
the same `/api/stores` prefix. Cookies go through `hono/cookie` and base64
through `hono/utils/encode`; bodies are read with `jsonBody`; and each
resource's field schema in `validate.ts` (`STORE_FIELDS`, `PRODUCT_FIELDS`,
`CATEGORY_FIELDS`, `FLOOR_FIELDS`) is shared by its POST and its PATCH, so
the two cannot drift.

Outside `/api`: `GET /uploads/:name` serves an uploaded image from R2
(`serveImage` — immutable year-long cache, a labelled placeholder once the
daily media budget is spent); `GET /media/:name` (and `/media/gen/:name`)
serve the example maps' stored photos from D1 (`serveMedia` — cached a day,
revalidated by ETag); `GET /s/*` reads the SPA shell from the assets binding
and, for a public store, injects Open Graph / Twitter meta tags, a JSON-LD
block and a per-store `<title>` — scanned QR codes and shared links preview the
store (name, logo) instead of the generic SPA tag. `/sitemap.xml` and
`/robots.txt` are generated the same way. The platform answers every other
path with the SPA, falling back to `index.html` so deep links like
`/dashboard/stores/xyz` work on hard refresh.

`scheduled()` runs the hourly cron (`0 * * * *` in `wrangler.jsonc`): the
same first-boot bootstrap a request gets, then `hourlyJobs` — three jobs, in
this order:

1. **Shopify.** Re-sync every store connected to Shopify — one store failing is
   recorded on that store's row and does not stop the others.
2. **Sessions.** `pruneSessions` drops expired sign-in rows.
3. **Backup.** When the newest backup is over 20 hours old (or there is
   none), `writeBackup` dumps the database to R2 (§4.11). It runs last, so
   everything before it has changed the database for the last time this hour;
   a failure is logged and reported, never thrown, and the next hour simply
   tries again.

An error that escapes the cron itself is reported the same way and then
re-thrown, so the platform still sees the failure.

### 4.2 Media, the daily budget and the edge cache

**Uploads** (`worker/src/storage.ts`). Raw bytes arrive at `POST /api/uploads`
(floor plans and logos) or at `POST /api/products/:id/image` and
`…/image-crop` (product photos). Each is checked against its magic bytes —
`detectImage` is the one gate every stored image passes, and a bundle import
goes through it too (§4.8) — then `saveImage` writes it to the `MEDIA` bucket
as `uploads/<uuid>.<ext>`, under a name that never changes, and returns
`/uploads/<name>`. `serveImage` answers with
`Cache-Control: public, max-age=31536000, immutable`. `deleteImage` removes an
object when its row is replaced or goes away — best-effort, since cleanup must
never fail the request that triggered it — and touches only URLs this app
stored itself.

**The R2 daily budget.** Uploads, image serving and image deletion each pass
`r2BudgetOk`: an atomic counter in `r2_budget` per UTC day, against
`R2_DAILY_BUDGET` (default 25,000 operations). Past it, images answer with a
labelled placeholder SVG, uploads answer 503, and the isolate stops
re-checking for the rest of the day — so the rest of the site keeps working
and a flood cannot turn into a bill. `0` disables the breaker.

**The edge cache** (`worker/src/cache.ts`). `GET /api/public/stores/:slug` —
the shopper's map payload — goes through `cachedJson`: a hit is served from
Cloudflare's cache (`caches.default`) and never touches D1; a miss is built,
stored for 5 minutes (`s-maxage=300`) and returned with `X-Cache: MISS`.
`touchStore` (`worker/src/ownership.ts`) — the choke-point most public-data
mutations call — bumps `stores.updated_at` and calls `purgeStoreCache`, which
drops that store's cached payload under both the request origin and
`PUBLIC_BASE_URL`; a deleted store is purged by slug (`purgeStoreSlug`).
**Write first, then purge**: purging before the write lets a concurrent miss
re-cache the stale payload for the whole TTL. Not every mutation calls it yet:
adding, moving or deleting a pin (`worker/src/routes/catalog.ts`), the CSV
import, the v1 API and the transfer import do not, so a shopper can see those
up to 5 minutes late (§14).

**Item pages are cached apart** (`cachedJson` takes a `ttlSeconds`, 60 here).
A store with more than `INLINE_PRODUCT_CAP` (2,000) products cannot ship whole
(§4.4), and the rest is fetched a page at a time from
`GET /api/public/stores/:slug/products?cursor=&limit=`. A Worker can only
delete from the cache by exact address, and every cursor is an address of its
own, so those pages cannot be purged — they are kept for a minute instead,
under a key that includes the cursor. The cursor carries the store's
`updated_at` as its version: a page asked for after an edit answers **409**
`{ error: 'This store just changed — reload its map', stale: true }` with
`no-store`, because the map — which is purged on every edit — always carries a
fresh cursor. The service worker does not keep item pages: its rule matches
only the map's address.

**Example photos** live in D1, not R2 (`worker/src/media.ts`): the `media`
table holds one row per image with its bytes, written by `npm run photos` in
`worker/`. They therefore never eat into the media budget that owners'
uploads depend on.

### 4.3 Sessions & auth

- **One row per sign-in** (`worker/src/session.ts`, table `sessions`).
  `issueSessionToken` inserts a row with a fresh id (`sid`) and an `expires_at`
  30 days out, then signs an HS256 JWT `{ sub, sid, iat, exp }` (`signHs256` in
  `worker/src/crypto.ts`). It travels in the cookie `st_session` — `HttpOnly`,
  `SameSite=Lax`, `Secure` (a Worker always sits behind TLS). `currentUser`
  verifies the signature and then joins `sessions` to `users` on that `sid`:
  no row, or an expired one, means anonymous. So **logging out ends the
  session for good** — `POST /api/auth/logout` deletes the row (`endSession`),
  and with the body `{ "everywhere": true }` every row of the account; the
  hourly cron prunes expired rows (`pruneSessions`). A cookie copied before
  logout stops working with it. Tokens issued before the table existed carry
  no `sid` and match no row, so everyone signs in again after the deploy that
  introduced it.
- **The signing secret.** `SESSION_SECRET` is used only for a database that
  has no stored secret yet; otherwise the secret generated on first boot
  lives in `app_settings` (`session_secret`), so sign-ins survive whatever
  the binding says and across isolates.
- **Hanko** (`POST /api/auth/hanko` in `worker/src/routes/auth.ts`): the SPA
  embeds the `<hanko-auth>` widget (passkeys, email passcodes, social
  providers — all handled by Hanko). It writes an RS256 session JWT to a
  JavaScript-readable `hanko` cookie; the client POSTs it (the cookie rides
  along, or the token in the body), and the route verifies the token against
  the tenant's JWKS with `verifyOidcToken` — signature, audience = the App URL
  or its bare host (Hanko's WebAuthn RP ID), issuer optional (the tenant URL
  or its host), expiry — and requires a verified email, then exchanges it for
  the app's own `st_session`. User upsert keyed on `(provider, provider_sub)`;
  the same email arriving through a new provider links into the existing
  account (`upsertUser`). The provider's key set is cached for an hour; a
  token whose header names a `kid` the set has not seen asks the provider for
  it again — at most once every 30 s per endpoint, so a made-up `kid` cannot
  drive fetches — so a rotated key is picked up at once instead of locking
  everybody out until the cache expires. Only a header with no `kid` at all
  falls back to the set's first key: a named key that is not there is a miss,
  never a reason to try another one.
- **Cloudflare Access** (optional; `worker/src/access.ts`): with
  `ACCESS_TEAM_DOMAIN` set, a request that carries the
  `Cf-Access-Jwt-Assertion` header the edge injects is verified against the
  team's public certs (`fetchJwks`, `verifyEs256WithKeys`; issuer, and
  audience when `ACCESS_AUD` is set) and mapped to a user by email. A request
  without a token is unaffected.
- **`GET /api/auth/me`** tells the browser what it needs: the user — with
  `photo_bytes_used`, `photo_bytes_quota` and `photo_plan` — or null, and
  `providers`: whether Hanko is configured and whether the Photo plan is for
  sale (`providersConfigured` in `worker/src/config.ts`).
- **No built-in local login.** Hanko is the only way in — there is no dev or
  demo login route (the tests assert the removed ones answer 404). Tests mint
  a session directly: `startServer().signIn()` in `worker/test/harness.ts`
  calls `upsertUser` and `issueSessionToken`, and the unit tests use
  `sqliteEnv` / `insertUser` from `worker/test/helpers/d1.ts`. The `dev`
  provider value survives for the seeder's demo-owner accounts
  (`*@storemap.demo`), which nobody can sign in as, and for Access identities.

#### 4.3.1 The cross-site check (`csrfGuard`)

The `SameSite=Lax` cookie is the first layer against cross-site request
forgery; `csrfGuard` (`worker/src/http.ts`, mounted on `/api/*` ahead of
`attachUser`, so a refusal costs no database round trip) is the second. A
POST, PUT, PATCH or DELETE under `/api/` must prove it comes from the site,
and the proof is two headers a browser sets and page script cannot forge:

- `Sec-Fetch-Site: cross-site` is refused whatever else the request says.
- An `Origin` that is neither the request's own origin nor `PUBLIC_BASE_URL`
  is refused too — this is what stops a sibling subdomain, whose page is
  same-site, so the Lax cookie does travel with the request. A mismatching
  `Origin` still passes when the browser says `same-origin`: a reverse proxy or
  dev server in front (the Vite dev proxy forwards the header untouched) can
  make the request URL's origin differ, and the browser's own word is the
  stronger evidence. `Origin: null` is treated like any other foreign value.
- A request carrying neither header is not a browser (curl, a script) and
  passes — the residual risk, and the reason this is a second layer rather
  than the whole defence.

A refusal is 403 `{ error: 'Cross-site request refused' }`. `/api/webhooks/*`
is server-to-server and verified by signature, and `/api/v1/*` opens with an
API key, not a cookie: the gate is not for them, and it never inspects a GET.
The unit tests (`worker/test/csrf.test.ts`) run the matrix in process and the
integration tests (`worker/test/integration/csrf.test.ts`) send a real
cross-site POST through the Worker runtime.

#### 4.3.2 Rate limits (five shared bindings)

`rateLimit({ binding, max, windowMs })` (`worker/src/http.ts`) reads a Rate
Limiting binding off the env by name and asks it `limit({ key })`; the key is
`cf-connecting-ip`, then the first `x-forwarded-for`, then `unknown`. With a
binding the count is Cloudflare's, so a limit holds across the isolates
serving a location; without one (the unit tests, an older config) it is a
fixed window in memory per isolate — burst control, not a quota. Either way a
refusal is 429 with `Retry-After`. The bindings are declared in
`wrangler.jsonc` (`ratelimits`, one namespace each), and each limiter's `max`
and `windowMs` must equal its binding's `limit` and `period` — the drift test
`worker/test/rate-limit.test.ts` fails if they disagree, or if a binding is
unused or two share a namespace.

| binding | a minute, per address | the routes |
|---|---|---|
| `RL_API` | 300 | the whole StockTrack v1 API |
| `RL_SIGNIN` | 60 | `POST /api/auth/hanko` |
| `RL_SEARCH` | 120 | the public search and the search beacon (they share the budget) |
| `RL_IMAGE` | 30 | product image and crop uploads, the geocoder (shared) |
| `RL_STRICT` | 20 | the Photo plan routes (the Customer Portal included), `POST /api/uploads`, misplaced-item reports (shared) |

Two properties to keep in mind: limiters on one binding **share** a budget
(uploads, the plan routes and reports all draw on 20 a minute per address),
and Cloudflare's counters are **per location and approximate** — each location
counts for itself, and a burst can get a little past the number. A binding
that throws takes the request down with a 500: fail closed.

### 4.4 REST API (owner-scoped unless noted)

All shapes are JSON; errors are `{ error: string }`. Auth = the `st_session`
cookie. Owner routes resolve the caller's role on the store and answer 404
for a store the caller has no role on (see the ownership model below).

| area | endpoints | notes |
|---|---|---|
| stores | `GET /api/stores/mine` · `POST /api/stores` · `PATCH/DELETE /api/stores/:id` · `GET /api/stores/:id/full` · `POST /api/stores/:id/duplicate` | `full` returns floors + elements + categories + products + locations and the caller's `role` — one request boots the editor; it carries an ETag, so an unchanged store answers 304. Deleting a store first gives its products' photos back (§4.7) |
| transfer | `GET /api/stores/:id/export` · `POST /api/stores/import` | a self-contained bundle with its images embedded (§4.8); `?media=0` exports the metadata only |
| floors | `POST /api/stores/:id/floors` · `PATCH/DELETE /api/floors/:id` | floor delete cascades elements + pins (FK `ON DELETE CASCADE`); a store keeps at least one floor |
| elements | `PUT /api/floors/:id/elements` | **bulk replace** of the floor's elements — this is what autosave calls; the client sends the complete list (≤ 2000), each through `validateElement`, and the statements go as consecutive atomic D1 batches of 50 |
| catalog | `POST /api/stores/:id/{categories,products}` · `PATCH/DELETE /api/{categories,products}/:id` · `POST /api/products/:id/locations` · `DELETE /api/locations/:id` | every nested path resolves the caller's role through its parent row (`ownedStore`, `ownedFloor` in `worker/src/ownership.ts`); a product may carry several pins per floor — with a `locationId` the call moves that pin, without one it adds a facing |
| product images | `POST/DELETE /api/products/:id/image` · `POST/DELETE /api/products/:id/image-crop` | the original is metered (§4.7); the crop is free but needs an original |
| Photo plan | `POST /api/auth/plan/{checkout,confirm,cancel,resume,portal}` · `POST /api/webhooks/stripe` | §4.7; `portal` opens Stripe's Customer Portal for an account on the plan |
| public | `GET /api/public/stores` · `GET /api/public/geocode` · `GET /api/public/stores/:slug` · `GET /api/public/stores/:slug/products` · `GET /api/public/stores/:slug/search` · `GET …/shelves/:shelfId/window` · `GET …/products/:id` · `POST …/search/events` · `POST …/reports` | no auth (reports need a signed-in account); only `is_public = 1` stores; the store payload is edge-cached for 5 minutes and its item pages for 1, the rest is not |
| stock | `GET /api/stores/:id/stock` · `POST …/stock/{adjust,set}` | `GET` returns the levels and the 50 most recent movements; quantity changes append to `stock_movements` (delta, resulting qty, reason, source) — a `set` to the count the product already has appends nothing |
| integrations | `GET/POST/DELETE /api/stores/:id/integrations/shopify` · `POST …/integrations/shopify/sync` · `POST /api/stores/:id/integrations/csv` · `GET /api/stores/:id/catalog.csv` | Shopify credentials are tested before they are kept; the CSV import answers `{ imported, total, errors, errors_more }`, the export streams (§4.6) |
| v1 (API key) | `GET /api/v1/{store,products,stock,map}` · `POST /api/v1/products` (upsert) · `POST /api/v1/stock/{adjust,set}` | key via `Authorization: Bearer skm_…` or `X-API-Key`; keys stored hashed; revocation is immediate; 300 requests a minute per address on the `RL_API` binding; `/products` and `/stock` are paged — `limit` 1..2000 (the default, and the most a larger request gets), `cursor` opaque, and a `next` that is `null` on the last page |
| analytics · reports · directory | `GET /api/stores/:id/analytics/search` · `GET /api/stores/:id/reports` · `PATCH /api/reports/:id` · `POST /api/stores/:id/verify/token` · `POST /api/stores/:id/verify` · `DELETE /api/stores/:id/directory` | `worker/src/routes/features.ts`; a report's store is not in the path, so that gate reads the row's own store |
| team | `GET /api/stores/:id/members` · `POST …/members/invite` · `PATCH/DELETE …/members/:userId` · `GET /api/invitations/:token` · `POST /api/invitations/:token/accept` · `GET /api/stores/:id/audit` | `worker/src/routes/members.ts`; an invitation is accepted only by the signed-in email it was sent to; the audit route lists the activity log for managers and owners (§4.10) |
| uploads | `POST /api/uploads?store=<id>` (raw bytes, or multipart) | magic-byte validation, 10 MB cap, store-scoped; floor plans and logos — not metered |
| health | `GET /api/health` | `{ ok, service, runtime, time }` and, when the bucket can be asked, `backup: { newest, taken_at, age_hours, kept }` — `null` until the first backup exists (§4.11) |

The public search and the search beacon share 120 requests a minute from one
address on the `RL_SEARCH` binding — the viewer asks on every keystroke, so
the limit has to be generous, but not absent. Every limiter and its binding
is in §4.3.2.

**Ownership model**: nothing is authorized by id-guessing luck — `ownedStore` /
`ownedFloor` load the parent row, resolve the caller's role on it
(`roleForStore` in `worker/src/members.ts`: a `store_members` row, or `owner`
through `stores.owner_id`) and return the 404 themselves when the role falls
short (not 403 — no existence leak). A gate names either a rank — `viewer`,
`stock`, `layout`, `manager`, `owner`, compared with `roleAtLeast` — or a
power: `catalogCap` lets everyone but Layout touch the catalogue, because
Layout outranks Stock yet must not edit products. The integration tests
(`worker/test/integration/worker.test.ts`) assert that another account gets
404 on `GET …/full` and on `PATCH`, and never sees the store in `/mine`.

### 4.5 Stock core (`worker/src/stock.ts`) & API keys

Every quantity change funnels through `adjustStock`, which runs **one atomic
D1 batch**: lazily create the level row, apply the delta, append exactly one
`stock_movements` row whose `resulting_quantity` is read from the updated row
inside the same batch, and read the level back. `setStock` is the same batch
with the delta computed as `target − quantity` *inside* it, so two concurrent
sets cannot both derive from a stale baseline — and absolute and relative
updates are indistinguishable in the log. **A `set` writes a movement only
when the count actually changes** (`… WHERE product_id = ? AND quantity <> ?`):
the hourly Shopify sync and a re-imported CSV set counts that are already
right, and each used to log a row of delta 0 — at catalogue scale, millions of
them. The route's response is unchanged. `upsertProduct` is the shared upsert
for Shopify and the v1 API: with a SKU it is one atomic
`INSERT … ON CONFLICT` on the unique `(store_id, sku)` index (migration 010);
without one it matches by barcode, then name-with-empty-SKU; it updates only
provided fields and optionally sets a quantity through the movement-logged
paths. `importCsvRows` (§4.6) plays the same rules out for a whole file in a
handful of batches. API keys are `skm_…` values stored **hashed** (SHA-256)
with a display prefix; `storeForApiKey` resolves the key and stamps
`last_used_at`; `keyFromHeaders` reads `Authorization: Bearer …` or `X-API-Key`.
Creating and revoking a key is recorded in the activity log (§4.10).

### 4.6 Integrations: Shopify and CSV

**Shopify** (`worker/src/shopify.ts`): each store connects itself in the
editor (shop domain, a custom app's Admin API access token and its webhook
secret); the credentials are sealed with `seal` (`worker/src/sealed.ts` —
AES-256-GCM under `CREDENTIALS_KEY`, or a key generated once into
`app_settings`). `syncStore` pages the GraphQL Admin API (250 products a
page, API version pinned in the file) and maps each **variant** through
`upsertProduct` by SKU, then barcode, sets stock absolutely from
`inventoryQuantity`, stores the variant gid in `products.external_id`, and
records item→product ids in the integration's config for the inventory
webhooks. It is idempotent — Shopify is the source of truth — and because D1
has no multi-statement transactions each write stands on its own, so a run cut
short mid-way is safe. The hourly cron syncs every connected store
(`connectedStoreIds`). `webhookHmacValid` compares the canonical base64
**strings** timing-safely — decoded bytes would forgive a character appended
to a valid signature — which is why `POST /api/webhooks/shopify` reads the raw
body (`arrayBuffer()`) before parsing. `handleWebhook` dedupes on
`X-Shopify-Webhook-Id` with one statement, `INSERT … ON CONFLICT(id) DO
NOTHING`: the delivery that changes no row is a duplicate and stops there, so
two overlapping deliveries of one event cannot both get past the check. It
adjusts stock on `orders/create` (by SKU, barcode,
variant gid or bare variant id) and sets it on `inventory_levels/update`.
The sync is unchanged by this round and is still built for a small shop: it
writes each variant on its own, through `upsertProduct`, and stops after 40
pages of 250 products. A batched, resumable rewrite was started and paused at
the owner's request: its partial work is kept outside this repository, and
migration `029` — which reserves `products.inventory_item_id` — is in place
for it (§14).

**CSV** (`worker/src/csv.ts`, `worker/src/stock.ts`). A small RFC-4180-ish
parser (`parseCsv` — quoted fields, embedded commas and newlines, blank and
whitespace-only lines dropped) and, for exports, `csvCell`, which prefixes a
cell that starts with `=`, `+`, `-` or `@` so a spreadsheet cannot read it as a
formula. `MAX_CSV_ROWS` is 5,000 — **lines, the header among them**, so 4,999
rows of data is the most one request carries (the cap's message says "5,000
rows"). `rowsFromCsv` maps tolerant headers (`item_code`, `upc`,
`product_name`, `rrp`…) onto the common product shape; an empty `price` or
`stock` cell means no price / no count.

**Import** — `POST /api/stores/:id/integrations/csv`. The rows go through
`importCsvRows`, the bulk writer that does what `upsertProduct` would do for
each row but in a handful of D1 round trips: the products the file could
match are read first (one indexed lookup for its SKUs, one pass for its
barcodes and names), and the writes are then played out in file order as
statements on rows already known, at most 560 statements to a batch
(`IMPORT_BATCH_STATEMENTS`). A row keyed by SKU updates the product that has
it; one keyed by barcode, then name, updates only a product the store already
has; a row with no name can only update. A test imports one file both ways —
this and `upsertProduct` row by row — and compares every row
(`worker/test/csv-import.test.ts`).

The route answers `{ imported, total, errors, errors_more }`. `errors` holds
at most 500 entries (`MAX_CSV_ERRORS`) in file order — `{ row, name, sku,
error, imported }`, the row numbered as a spreadsheet numbers it (the header
is row 1) — and `errors_more` counts the rest. `imported: false` is a row that
was skipped; `imported: true` is one saved with a value left blank (a price or
a quantity that is not a number). An empty cell is never reported.

**Export** — `GET /api/stores/:id/catalog.csv` streams: the header line goes
out at once, then keyset pages of 5,000 rows (`EXPORT_PAGE`) in the
catalogue's order (§3), each cell as `csvCell` writes it, so no single D1
answer holds a whole catalogue (about 25 queries for 120,000 products). An
empty store exports the header line alone.

**Three behaviour changes of this round.** A blank `Stock` cell now means
"no count" — it used to become 0, so a re-import zeroed every count the file
left blank. `setStock` no longer logs a movement when the count is unchanged
(§4.5). And a whitespace-only row is dropped as a blank one. (The byte-order
mark was never a bug: `trim()` already takes it off the first header; a
regression test and a comment now say so.) CSV round-trips — parse, `toCsv`,
tolerant headers, the formula guard, the cap — are covered by
`worker/test/csv.test.ts` and `worker/test/unit.test.ts`.

### 4.7 Photo storage: the meter and the Photo plan

**Terms** (`PHOTO_PLAN` in `worker/src/config.ts`; `FREE_PHOTO_BYTES` and
`PLAN_PHOTO_BYTES` in `worker/src/photos.ts`): every account starts with
**200 MB** (about 1,000 product photos); the **Photo plan** is **$2.00 a
month for 10 GB**, sold as a Stripe subscription. While it is active the
account's quota is 10 GB; cancelling runs to the end of the period paid for;
when a plan ends the quota returns to 200 MB and **nothing is deleted** — new
photos simply need room.

**The meter** (`worker/src/photos.ts`). Two counters live on the user —
`photo_bytes_used`, `photo_bytes_quota` — and a ledger on each product says
who paid for its photo and how big it is (`image_bytes`, `image_paid_by`):

- **What is metered**: a product's **original** photo only, charged to the
  **uploading account** at upload, by the stored bytes. Crops (`image-crop`)
  are derived from the original and free — and therefore need one. Floor
  backgrounds and store logos are not metered. The photos inside an imported
  store bundle are metered to the importer (§4.8).
- **Charge**: `chargePhotoIfWithinQuota` is one conditional
  `UPDATE … WHERE photo_bytes_used + ? <= photo_bytes_quota`, so two uploads
  racing at the last free megabytes cannot both get past the limit.
- **Swap**: replacing a photo first gives the old bytes back
  (`releaseProductPhoto`), then charges the new ones conditionally. Over
  quota, the old charge is put back and the new image is deleted — the old
  photo stays.
- **Refund**: `refundPhoto` (floored at 0) gives bytes back;
  `releaseProductPhoto` clears the product's ledger entry in the same step,
  so a photo can be released twice without being refunded twice;
  `releaseStorePhotos` does the same for every product of a store being
  deleted, each to the account that paid.
- **Full**: the server answers **HTTP 402** with
  `{ error, upgrade, photo_bytes_used, photo_bytes_quota }`; the editor's
  product form and the dashboard's import then offer **See the Photo plan**.
- **Photos already stored when migration 024 ran start at 0** on the ledger:
  removing one refunds nothing.

**The plan** (`worker/src/stripe.ts`; routes in `worker/src/routes/auth.ts`,
the webhook in `worker/src/routes/webhooks.ts`). No SDK — plain `fetch` and
WebCrypto.

1. **Checkout** — `POST /api/auth/plan/checkout` → `createPlanCheckout`: a
   Checkout Session in subscription mode for the configured Price
   (`STRIPE_PHOTO_PRICE_ID`), with the account's id in the metadata (and its
   Stripe customer reused if it has one). Before the first checkout
   `verifyPlanPrice` reads the Price from Stripe and refuses unless it is
   active, $2.00, USD and billed monthly — a mistyped id cannot sell the
   wrong thing. It is read once per isolate, and a failed check is not
   cached, so fixing the Price takes effect without a redeploy.
2. **Confirm** — Stripe sends the browser back with the session id;
   `POST /api/auth/plan/confirm` → `confirmPlanCheckout` re-reads the session
   with Stripe, checks it belongs to this account and is a paid subscription,
   and turns the plan on at once (`activatePlan`: the customer and
   subscription ids, the paid-through date, the quota). Webhooks can lag a
   few seconds; this does not wait for them.
3. **Cancel / resume** — `POST /api/auth/plan/cancel` and `/resume` →
   `setPlanCancellation` flips Stripe's `cancel_at_period_end` and records
   the date.
4. **Webhooks** — `POST /api/webhooks/stripe` verifies the `Stripe-Signature`
   header (`verifyStripeSignature`: HMAC-SHA256 over the raw body, 5-minute
   tolerance) and hands the event to `handleStripeWebhookEvent`:
   `invoice.paid` activates or renews (the first invoice moments after
   Checkout, then every renewal); `customer.subscription.created` and
   `.updated` follow Stripe's status (`active`, `trialing` and `past_due`
   stay on — Stripe is still retrying — and `canceled` ends the plan);
   `customer.subscription.deleted` ends it (`deactivatePlan`). Anything else
   is ignored. An event that throws mid-processing is answered 500 (Shopify's
   is answered 200 so it is not retried), logged, and reported to the error
   tracker (§4.9).
5. **The Customer Portal** — `POST /api/auth/plan/portal` →
   `createPortalSession`: one Stripe call makes a short-lived link to
   Stripe's hosted portal, where a subscriber changes card or sees an
   invoice; the plan dialog's **Manage payment** sends the browser there and
   back to the page it came from. It needs a Stripe customer, so it answers
   409 for an account that never went through Checkout, 400 when the plan is
   not for sale, and 502 when Stripe refuses — which it does until the portal
   is activated in the Stripe dashboard (test mode and live mode are
   separate; no redeploy is needed).

Every write here is idempotent — it sets the same end state however many
times it runs — and the renew date only moves forward, so a replayed or
concurrent webhook needs no dedupe table. `setPlanQuota` never lowers a quota
when a plan starts (bytes bought earlier stay usable).

**Not for sale**: billing is on only when both `STRIPE_SECRET_KEY` and
`STRIPE_PHOTO_PRICE_ID` are set (`config.stripe.enabled`), and
`providersConfigured` reports it as `photoPlan.available`. Without them the
pricing dialog explains the plan and shows no Subscribe button, and the
checkout route answers 400. `STRIPE_API_BASE` exists for the tests, to point
the calls at a stand-in.

### 4.8 Store bundles: export and import (`worker/src/transfer.ts`)

`GET /api/stores/:id/export` → `buildExportBundle`: one JSON document
(`format: storemap.export/1`) holding the store's profile, floors, categories,
products, elements, pins and stock levels — rows referred to by index, no ids
— with every internal image read from R2 and embedded base64 (`?media=0`
leaves the images out). A pin travels with `shelf`, the **index** of its
element in the bundle (`null` for a pin on open floor, or one whose shelf the
bundle does not carry), and `meta`, everything else it had; its `shelfId` is
left out, since ids are minted afresh on import. The store's `kind` travels
with it. The frontend sandbox (`localStore.ts`) writes and reads the same
bundle with the same rules.

`POST /api/stores/import` → `importBundle` restores one as a **new draft
store** owned by the importer, in this order:

1. **Shape and size** — the format tag, and caps (`LIMITS`: 30 floors, 500
   categories, 20,000 elements, 20,000 products, 40,000 pins, 2,000 media
   files; 60 MB of embedded media) → 400.
2. **Every image is decoded and validated before anything is written** —
   `detectImage` on the bytes: only real PNG, JPEG or WebP is kept, and each
   file's extension comes from its bytes, never from what the bundle claims.
   Anything else is dropped.
3. **The photo charge, up front** — the originals the bundle brings are
   totalled and charged to the importer with `chargePhotoIfWithinQuota`; a
   bundle that does not fit is refused with **402 before a single row is
   written**.
4. **Media, then rows** — images are re-saved to R2 under new names (one that
   cannot be stored has its charge returned), elements go through
   `validateElement` (invalid ones are skipped), and the rows are inserted in
   consecutive atomic D1 batches of 50. If a batch fails, the photo charge
   goes back; what earlier batches wrote is at most a private draft, never a
   public store.
5. **Pins are re-pointed** — a restored pin's meta is rebuilt from the
   bundle's `shelf` index and carried `meta`: the shelf becomes the id the
   element was given in *this* import; a `shelfId` arriving inside the carried
   meta is some other store's id and is ignored; a carried meta over 2,000
   characters is dropped whole, never cut mid-JSON; and an older bundle, which
   carries neither, restores its pins on open floor.

**Not finished at catalogue scale.** The export has no cap, but the import's
`LIMITS` (20,000 products, 40,000 pins) still apply, so a larger store exports
a bundle that its own import refuses. And `GET /api/stores/:id/full` — the
request that boots the editor — and `GET /api/stores/:id/stock` still return
the whole catalogue: 62.7 MB and 20.6 MB measured locally at 120,000 products.
Both are open work, paused at the owner's request (§14).

### 4.9 Error tracking (`worker/src/errors.ts`)

An unhandled error used to leave one line in a log tail. `reportError(err,
context, env, ctx?)` sends it to Sentry or GlitchTip — in
Sentry's envelope format, written by hand, with no SDK — and is **opt-in**: with
no `SENTRY_DSN` nothing is sent, and errors are only logged as before. It
never throws, never holds a request up (the report is handed to
`ctx.waitUntil`, with a 10 s timeout), and sends at most 20 reports a minute
per isolate, so a bug in a hot path cannot turn into a bill.

It is called from three places: `handleError` (`worker/src/http.ts`) on the
500 branch — a deliberate `HTTPException` is a refusal, not news; both webhook
routes, when an event fails mid-processing (tagged with the Shopify topic and
store, or the Stripe event type and id); and `scheduled()`, before the cron's
error is re-thrown.

What is sent is the error and what locates it — and nothing else: the
request's path, method and content type, the route pattern, short tags, the
signed-in account's opaque id, and the release (the full commit sha, defined
as `__RELEASE__` at deploy time, §13). **Never a request body, a cookie, a
session token, a query string or a header other than content-type.** Emails,
IPv4 and IPv6 addresses and query strings are stripped wherever they hide in a
string — a message, a tag, a frame — and an invitation's token in a path is
replaced with `[token]`. The browser has its twin, `frontend/src/lib/reporter.ts`
(§5), aligned by hand: the two packages share no code.

### 4.10 The audit log (`worker/src/audit.ts`)

`audit_log` (migration `027-audit`, §3) records who did what to a store.
`recordAudit(env, { storeId, actorId, action, target, detail })` writes one
row **after** the action has succeeded — never before, and never when it was
refused — and never throws: a log that cannot be written is reported (one
line) and the request goes on to answer for the action itself. The twelve
actions, `AUDIT_ACTIONS`:

| action | target | detail |
|---|---|---|
| `member.invite` | the email invited | the role |
| `member.role` | the member's user id | `stock → manager` |
| `member.remove` | the member's user id | the role they had |
| `member.join` | the joiner (the actor is the joiner) | the role |
| `store.delete` | — | `Name (slug)`, written after the delete |
| `store.duplicate` | the copy's id (the entry is on the store that was copied) | the copy's `Name (slug)` |
| `store.import` | — | the new store's `Name (slug)` |
| `shopify.connect` · `shopify.disconnect` | — | the shop domain — the token never reaches the log |
| `shopify.sync` | — | `12 created, 30 updated` — a sync started by hand only |
| `apikey.create` · `apikey.revoke` | the key's id | `label (prefix)` — never the key |

`GET /api/stores/:id/audit?limit=&before=` lists a store's log newest first
(`listAudit`) as `{ entries, more }`: `limit` 1..200 (default 50), `before`
the id of the last entry already listed — keyset paging on
`(created_at, rowid)`, since `created_at` is whole seconds and entries written
in one second are told apart by their place in the table. Each entry names its
actor (`actor_name`, `actor_email` — `a removed account` once the user is
gone) and, for the three member actions, its target. Managers and owners only:
a member below manager gets 403 (they already have the store, so a 404 would
tell them nothing), a stranger gets the 404 of a store that does not exist,
and an anonymous caller 401. The Team modal shows the latest 30 (§5).
`listMembers` also returns each member's `invited_by` and `invited_by_name`.

### 4.11 Backups (`worker/src/backup.ts`)

D1 is the only copy of every account, map and catalogue. Its Time Travel
answers "I broke the data an hour ago"; the backup is the independent copy for
the day the database itself is gone, and it needs no secret and nothing beyond
what the Worker already has.

- **When.** The hourly cron's last job (§4.1) takes a backup when the newest
  is over 20 hours old (`BACKUP_EVERY_MS`) or there is none, so a missed run
  catches up the next hour.
- **What.** One gzipped SQLite script per dump, written as **one** object —
  `backups/storemap-<UTC timestamp>.sql.gz` in the existing `MEDIA` bucket.
  A manifest (`takenAt`, each table's row count, and what was left out) goes
  in the object's custom metadata and on the dump's last line.
- **What a dump holds.** Every table except `media` (the demo photos, reloaded
  with `npm run photos`), with indexes, triggers and views; `products_fts` is
  created empty and rebuilt from `products` once the data is in. Rowids are
  preserved (draw order and the search index's join survive). The dump opens
  with `DROP TABLE IF EXISTS` in reverse dependency order, so it **replaces
  every table it names** and applies to an empty, a migrated or a populated
  database. It holds what D1 holds — `app_settings`, with the session secret
  and the Shopify credential key, among it. **Treat a dump like the
  database.**
- **Fitting one invocation.** The dump must fit the Free plan's 50 queries to
  D1 and 128 MB of memory. So it is planned before a row is read (three
  queries say what every table holds), then read as at most 40 batches
  (`DUMP_LIMITS.readBudget`), none heavier than 8 MiB or 20,000 rows; D1
  counts a batch as one query. A table that does not fit is left out and named
  in the manifest — whole, never in part, when other tables point at it. If a
  table changes under the read, that dump is not written.
- **How it is written.** Read a batch at a time, gzipped as it goes through
  `CompressionStream`, and piped into an R2 multipart upload in parts of
  exactly 5 MiB (the last may be shorter) — so the database can be far larger
  than the Worker's memory. Rows share `INSERT` statements packed under
  96,000 bytes (one statement per row would have a restore of a large store
  take minutes); a value too big for one statement (D1's 100 KB) goes in, in
  pieces.
- **Retention.** The 14 newest are kept (`KEEP_BACKUPS` — about two weeks).
  Nothing older is deleted unless the new dump was stored whole: any failure
  aborts the upload, so no half-written object ever reaches the listing.
- **Seeing that it runs.** `GET /api/health` carries `backup: { newest,
  taken_at, age_hours, kept }` (`backupStatus`) — `null` while the bucket
  holds none, and left out when the bucket cannot be asked. A failed backup is
  logged, reported through `errors.ts`, and never stops the hour's other jobs.
- **Restoring** is the operator's own command, by hand — it replaces every
  table the dump names:
  `npx wrangler r2 object get storemap-media/backups/<key>.sql.gz --remote --file dump.sql.gz`,
  then `gunzip dump.sql.gz`, then
  `npx wrangler d1 execute storemap --remote --file=dump.sql`. The
  restore drill, `worker/scripts/restore-drill.mjs`, does exactly that into a
  throwaway local D1 from a dump in hand (`--file`) or one read from the real
  bucket (`--remote --key backups/<key>.sql.gz` — one read, since Wrangler
  cannot list a bucket), and exits 0 only if every table is at its manifest
  count and no foreign key dangles. It touches a temporary directory and
  nothing else. The
  dump's own split is `splitStatements` (`worker/src/migrate.ts`), now
  literal- and comment-aware because a dump carries user text: a `;`, a quote
  or the word `BEGIN` inside a value is data, not syntax.

---

## 5. Frontend architecture

- **Routing** (`App.tsx`): `/` landing · `/login` · `/invite/:token` ·
  `/stores` (the public directory) · `/dashboard` · `/dashboard/stores/:id`
  (editor) · `/dashboard/stores/:id/stock` · `/try/:slug` (the sandbox
  editor) · `/s/:slug` (shopper). The landing and the shopper viewer load with
  the main bundle; every other page is `lazy()`-loaded on its own chunk and
  rendered inside an `ErrorBoundary` (`components/ErrorBoundary.tsx`) that
  shows a recovery screen instead of a blank one when a route throws. The top
  navigation is **not rendered** on `/s/:slug` — the shopper viewer is a
  full-bleed experience with floating overlays only.
- **Contexts** (`contexts.ts`): `AuthContext` — `App` fetches
  `GET /api/auth/me` once and exposes `{ user, providers, loading, refresh }`
  via `useAuth()`; the editor/dashboard guard by redirecting when `me`
  returns no user. Two more contexts hang off it: `openLogin` (the sign-in
  dialog, from wherever a page needs an account — `useLoginModal()`) and
  `openPlan` (the Photo plan dialog, from wherever the server answered 402 —
  `usePlanModal()`). `App` also finishes the Photo plan's Checkout return
  (`?plan=success&session_id=…`).
- **API client** (`api.ts`): thin typed wrapper; every method throws on non-2xx with
  the server's `error` message. Binary upload is a separate raw fetch.
- **A paged store** (`lib/productPage.ts`): the pure part of what the viewer
  does with a store whose items do not all fit its map payload (§4.4).
  `searchesOnServer(data)` — a loaded catalogue or a `products_page` means the
  server does the searching; `mergePage` adds a page's items and their pins to
  the payload without repeating one it already holds; `browseHits` lists the
  first 40 loaded items the way a search hit is listed (`BROWSE_ROWS`);
  `moreToSee` says whether "Show more" reveals more of what is loaded or must
  fetch a page.
- **The CSV import** (`components/CsvImportModal.tsx`, `lib/csvPreview.ts`):
  one dialog, opened from the editor's Products panel and from the Stock page.
  `lib/csvPreview.ts` **mirrors the server's parser and header aliases**
  (`worker/src/csv.ts`) — the two packages share no code, so a change to one
  must be made in the other; the preview is only as honest as that mirror, and
  the server's row numbers line up with the preview's because both drop the
  same blank rows. `previewCsv` says which column feeds what, which headers are
  ignored, how many rows and how many requests; `chunkCsv` cuts a file too big
  for one request into requests of 2,000 data rows (`CHUNK_ROWS`), the header
  repeated on each.
- **Error reporting** (`lib/reporter.ts`): the browser's twin of
  `worker/src/errors.ts` (§4.9), aligned by hand. `installGlobalReporter()`
  (called first thing in `main.tsx`) catches what nobody else does — a
  window `error`, an unhandled rejection — and the `ErrorBoundary` reports
  what React catches, with the component that was rendering, so nothing is
  reported twice. Opt-in by `VITE_SENTRY_DSN`, which is baked into the bundle
  at build time; the same privacy rules, and a flood limit of 20 a minute per
  page load. It sends the page's path (never its query) and the `User-Agent`.
- **The Team modal** (`components/Team.tsx`): the roster — each member with who
  invited them — invites, role changes and removal, and for managers and
  owners a "recent activity" list: the latest 30 entries of the store's audit
  log, each turned into a line (`auditLine`). `InviteAcceptPage` is the
  `/invite/:token` route.
- **Planogram engine** (`lib/shelfLayout.ts`): pure functions turn a shelf
  element + its pins into bays/levels/facings (`computeShelfLayout`), driven by
  per-shelf `meta` (bays/levels/facing width) and pin coordinates in the
  shelf's local frame — the ShelfDetail modal shows exactly what the map shows.
- **State**: each page owns its state locally (no global store). The two stateful
  engines (2D canvas, 3D canvas) are controlled components — `ViewerPage` owns the
  3D `Camera3D` object so toggling 2D↔3D never resets the user's angle, and the
  editor owns `elements` + undo history. The 3D renderer is not component state:
  it is a per-device preference in `lib/prefs.ts` (§8.3.1), beside a second key
  that says whether the frame guard may still switch it.

---

## 6. 2D map engine — `MapCanvas.tsx` + `lib/geometry.ts`

The 2D view is pure SVG: one `<svg>` sized to the container, everything inside a
`<g transform="translate(tx ty) scale(scale)">`. World meters map to screen px via
`worldToScreen(p, vp) = { x: p.x·scale + tx, y: p.y·scale + ty }`; the inverse is
`screenToWorld`. `fitViewport(w, h, cw, ch, pad)` computes a scale/offset that fits
the floor slab with padding. Strokes that must stay constant on screen (borders,
route lines, selection handles) use `vectorEffect="non-scaling-stroke"` so they're
specified in px while the geometry stays in meters.

**Scene order** (SVG paints in document order): tracing image → floor slab → grid
patterns (`<pattern>` in world units) → elements (in `z_index` order) → route →
draft previews → product pins → selection overlay. Text labels are SVG `<text>`
with a screen-constant `fontSize` derived from `12.5 / scale`.

**Editing state machine** (edit mode): `pointerdown` picks an interaction based on
tool and hit test — `pan` (empty space / shift / middle button), `move` (element
drag with grid snap), `resize` (one of 8 handles), `rotate` (rotation handle,
shift = 15° steps), `draw-rect` (shelf/wall/zone tools), or point placement.
Two pointers switch to pinch-zoom (`pinch` ref holds start distance + viewport).
`pointerup` without movement is a click: select (edit mode) or open a shelf's
layout (viewer mode).

**Hit testing** (`elementContains`): points use a radius; rects inverse-rotate the
point into the rect's local frame then AABB-test (so rotation is exact); polygons
ray-cast; polylines test distance-to-segment. Tolerance is
`max(0.25, 7/scale)` meters — a screen-constant grab radius.

**Undo/autosave contract**: `onElementsChange(elements, 'begin' | 'live' | 'push')`.
`begin` snapshots history at gesture start without marking dirty; `live` mutates
during a drag (no new snapshot); `push` commits a finished change (snapshot + dirty
+ autosave). The editor's autosave (`components/editor/useAutosave.ts`) is
debounced (700 ms after the last change) and sends `PUT
/floors/:id/elements` with the floor's complete element list — the server replaces
all rows in one transaction, so there is no merge state to corrupt. A change made
while a write is in flight is not lost: the hook counts revisions and sends the
newer list as soon as the write returns.

**Elements and meta** (`types.ts`): a row from the API is a `MapElementRow`
with `shape` and a JSON `geometry` string. `parseElement(row)` turns it into a
discriminated union — `RectElement` (`shape: 'rect'`, `geom: RectGeom`),
`PointElement`, or `PolyElement` (a polyline or a polygon, `geom` a point list) —
so a check of `shape` narrows `geom` and no caller casts. `makeElement(base,
shape, geom)` and `withGeom(el, geom)` are the ways to build one, and
`isRectElement` / `isPointElement` / `isPolyElement` / `isShelfRect` are the
guards; a filtered list narrows only through a named guard (`els.filter(isShelfRect)`),
which is why the guards exist. The free-form `meta` JSON of an element or a pin
is read through `metaOf(row)`, typed `ElementMeta` / `LocationMeta`: it returns
`{}` for missing, empty, unparsable or non-object meta, so no caller parses it
by hand.

---

## 7. Wayfinder — `lib/navgrid.ts`

Purpose: given a floor, its fixtures, and a goal point, produce a natural walking
path from the entrance that doesn't clip shelves.

1. **Grid build** (`buildNavGrid`): rasterize a padded box around the floor
   (1 m margin) into `cell = 0.25 m` cells. A cell is **blocked** if:
   - it doesn't intersect the floor slab, or
   - its center is within `clearance = 0.3 m` of any `wall`/`shelf` geometry
     (reuses `elementContains` with tolerance — exact for rotated rects, distance
     for polylines). `zone`/`aisle`/points are walkable. 0.3 m ≈ half a shopper's
     shoulder width; two parallel shelves 1.5 m apart leave a 0.9 m virtual corridor.
2. **Start** (`pickStartPoint`): the entrance `point` element nearest the goal
   (straight-line); falls back to any exit, then the floor's bottom-edge midpoint.
3. **Search** (`astar`): 8-directional A*. Octile heuristic (admissible for 8-way):
   `h = (max(dc,dr) + (√2−1)·min(dc,dr)) · cell`. Diagonal moves are allowed only
   when *both* orthogonal neighbours are open (no corner cutting). The priority
   queue is a binary min-heap over a packed cell index with a shared `fScore`
   Float64Array; stale heap entries are skipped via a closed bitmap.
4. **Goal snapping** (`nearestOpen`): pins often sit inside a shelf footprint. The
   goal (and start) snap to the nearest open cell within 6 m, spiral-searched by
   world distance. The returned path rewrites its endpoints to the *exact* start
   and goal points (not cell centers).
5. **Smoothing** (`simplifyPath`): greedy string-pulling — from the current point,
   walk the list backwards to the farthest point whose straight line to it is
   clear of every fixture at the full clearance (`blockingObstacle`), emit it,
   continue. Typical store routes collapse to 3–7 waypoints.
6. **Assembly** (`computeRoute`): clamps the goal into the floor, builds the grid,
   runs A*, smooths, and returns `{ points, distanceM, start, goal }` — or `null`
   if the goal is unreachable (e.g. inside a sealed stockroom).
7. **Walk time**: `WALK_M_PER_MIN = 80` (brisk shopping pace) → the badge's
   "≈ N min".

Cost: grid build is O(cells + fixture AABB cells); for a 54×36 m floor that's
~31 k cells and runs in a few ms — cheap enough to recompute per selection.
The route is recomputed when the elements change (editing shifts shelves).

---

## 8. 3D engines — the classic modules, `lib/threeScene.ts` + `Map3D.tsx`

Two engines draw the 3D map, and they draw the same picture. The **classic**
one is a software 3D pipeline on Canvas2D — no WebGL, no scene graph, no
render loop — whose depth order comes from a BSP tree. The **WebGL** one hands
the very same faces to three.js as merged meshes and lets the depth buffer
take the place of the BSP. Both share one camera model (§8.2), the same mesh
builders (§8.7–8.10) and the same screen-space overlay (§8.3), so labels,
markers and taps behave identically in either. `Map3D` takes an `engine` prop:
`'classic'` is the default; `'webgl'` is what the shopper's 3D view asks for
(§8.3.1).

The classic engine is one module per concern. `lib/render3d.ts` is only the
barrel the components import; the tests import the modules directly.

| module | what lives there | section |
|---|---|---|
| `camera3d.ts` | the `Camera3D` model, projection, near-plane clip, `fitCamera`, pinch distance | §8.1, §8.2, §8.4 |
| `faces.ts` | the `Face` type and the mesh builders — `boxFaces`, `shelfFaces`, `routeFaces`, `stockFaces` — and tiling | §8.6–8.10 |
| `sceneBuild.ts` | elements → faces: `buildSceneFaces`, the shelf's level of detail by distance | §8.7 |
| `bsp.ts` | the ordering: `buildFaceBSP` / `traverseFaceBSP`, the step generators (`buildFaceBSPSteps`, `buildSceneBSPSteps`, `buildLayeredBSPSteps`), the per-layer cache (`sceneLayers`, `unbuiltFaces`) and `IDLE_BSP_FACES` | §8.5 |
| `idleWork.ts` | `runWhenIdle`, `sliceGenerator`: a generator run a slice at a time in the browser's idle time | §8.5 |
| `frameGuard.ts` | `FrameGuard`: counts WebGL frames while a shopper interacts and switches a slow device to classic | §8.3.1 |
| `classicRenderer.ts` | `renderScene` — one Canvas2D frame | §8.3 |
| `overlay.ts` · `labels.ts` | `drawOverlay`, the screen-space pass both engines share: labels, markers, hit positions | §8.9 |
| `pickFixture.ts` | which fixture a tap hit | §8.9 |
| `mapColors.ts` | the element palette and the 3D theme (`MODERN_THEME`, `DARK_THEME`) | — |

### 8.1 Coordinate system

World axes match the 2D map: **x/y across the floor (y down, matching screen
convention), z up, everything in meters**. A shelf at `y = 6` is at the *north* end
because y grows southward — same as the 2D view, so toggling 2D↔3D never flips the
store. WebGL's own frame is right-handed, so the WebGL engine mirrors every
point — the scene and the camera together — to (x, −y, z), which leaves the
picture untouched (§8.3.1).

### 8.2 Camera model

```ts
interface Camera3D { yaw, pitch, dist, tx, ty, tz, fov? }
```

The camera orbits a **target** `(tx, ty, tz)`. Derivation (this is the exact math in
`toCamera`): translate the point by `−target`, rotate around **z** by `yaw`:

```
x1 = dx·cos(yaw) − dy·sin(yaw)
y1 = dx·sin(yaw) + dy·cos(yaw)
```

The eye sits at rotated-frame position `(0, +dist·cos(pitch), +dist·sin(pitch))` —
i.e. in world space:

```
eye = ( tx + dist·cos(pitch)·sin(yaw),
        ty + dist·cos(pitch)·cos(yaw),
        tz + dist·sin(pitch) )                        // cameraEye()
```

The view depth and screen-up of a point are then:

```
depth = dist − y1·cos(pitch) − dz·sin(pitch)   // distance along the view axis
up    = dz·cos(pitch) − y1·sin(pitch)          // height in the view plane
```

At `pitch = π/2` (straight down) `depth = dist − dz` and `up = −y1`, so the floor
plane maps exactly like the 2D map (x right, y down). At lower pitches the far edge
of the store rises toward the horizon. Perspective divide:

```
f  = (h/2) / tan(fov/2)          // fov = 50° vertical
sx = w/2 + f·x1/depth
sy = h/2 − f·up/depth
```

### 8.3 Frame pipeline

`renderScene(ctx, w, h, cam, elements, input)` — `lib/classicRenderer.ts`,
`input` a `ClassicFrameInput` (`overlay.ts`) — runs, in order:

1. **Order the faces.** `input.bsp` is the `LayeredBSP[]` that `Map3D` keeps
   for the scene and stocking faces — one tree per draw layer, built with
   `buildLayeredBSP` and rebuilt only for the layer whose faces changed (§8.5).
   On a big floor the trees may still be building when the first frames are
   asked for: until the first ones exist the map draws nothing (and says
   "Preparing the 3D view…"), and after that it keeps drawing from its previous
   order while a rebuild is pending. Each tree is walked from the eye for an
   exact back-to-front order. This is the only path: there is no painter
   fallback, and no tree is ever built under WebGL, where the frame goes
   through three.js instead.
2. **Project + clip** every face (§8.4); a face wholly off the canvas is
   skipped before its path is built.
3. **Draw** — backdrop gradient, then each face as a filled/stroked path; a
   product photo is painted into a facing's quad once it is large enough and
   near-parallelogram on screen.
4. **Overlay faces** — the route ribbon (`input.overlayFaces`), always visible
   even across shelf blocks.
5. **Overlay** (always on top): `drawOverlay` — route endpoint discs, marker
   billboards, product pin dots, trip stops and element labels — which also
   returns the hit positions (`SceneHits`: `PinHit[]` and `AisleHit[]`) used
   for tap targeting.

Step 5 is the part both engines share: `drawOverlay` was lifted out of
`renderScene` so the WebGL engine could paint the same overlay on a transparent
Canvas2D above its own raster.

### 8.3.1 The WebGL engine — `lib/threeScene.ts`

- **Loaded on demand.** `Map3D` imports the module only when a 3D view opens
  with WebGL chosen. It is a lazy chunk (≈530 KB, ≈134 KB gzipped, three.js
  `0.187.0` included), so visitors who never open a 3D map never download it.
- **Same faces, merged meshes.** The faces already carry their shaded colours
  (`buildSceneFaces`, `stockFaces`, `routeFaces`), so nothing here lights or
  sorts: `buildMesh` triangulates each list (`triangulate` — a fan for
  convex quads, ear-clipping for anything else) into one mesh per draw layer,
  and `GlScene.setGeometry` swaps a layer's geometry wholesale when the data
  behind it changes. Orbiting only moves the camera.
- **Depth by the depth buffer.** No BSP and no painter sort: the GPU resolves
  what is in front. The near plane is `GL_NEAR = 0.5 m` (the classic engine
  clips at 0.25 m) because a depth buffer spends its precision there.
  See-through markings (zones, aisle ribbons) draw without writing depth; the
  route is drawn on top, with the depth test off.
- **Same pixels.** `aimCamera` puts the three.js camera where `cameraEye(cam)`
  is, with the same vertical field of view and up direction, so a world point
  lands on the same screen pixel `project()` computes. The map's world is x
  right, y **down**, z up — a left-handed frame — so every point is mirrored
  to (x, −y, z), scene and camera together, which leaves the picture
  untouched. `threeScene.test.ts` holds the two engines to the same pixels.
- **The overlay, shared.** With WebGL the raster canvas (`.map3d-gl`) sits
  under a transparent Canvas2D that carries `drawOverlay`'s labels, markers
  and hit positions (the overlay canvas's `data-engine` attribute reads
  `webgl` or `classic`). Taps, hover cards and labels therefore mean the same
  in both engines.
- **Fallback.** `Map3D` asks for WebGL only when `engine === 'webgl'` and the
  map is not in edit mode. `webglAvailable()` probes for a WebGL2 context; a
  probe that fails, a context the device takes back later
  (`webglcontextlost`) or a module that cannot load all hand the map to the
  classic engine and call `onEngineUnavailable`. Edit mode is always classic.
- **Who asks for it.** The shopper's 3D view (`ViewerPage.tsx`) follows a
  per-device preference in `lib/prefs.ts` — `getEnginePref` / `setEnginePref`,
  the localStorage key `storemap.engine`, default `'webgl'`. The switch is the
  `.engine-toggle` button on the map (above the zoom buttons) and
  **Settings → 3D renderer**; `setEnginePref` also announces the change on
  `window` (`ENGINE_EVENT`), so a 3D map that is open switches at once. The
  editor and the home-page carousel (`Landing.tsx`) stay classic.
- **The frame guard** (`lib/frameGuard.ts`). WebGL is the default, but
  whether a device can really carry it is learned only from that device's
  own frames. While WebGL is drawing, every frame's interval goes to
  `noteWebGLFrame`, and only the frames that are the map's experience of a
  shopper count: **WebGL frames only**, only while the tab is visible, and
  only within 1.5 s of a pointer or wheel event on the map canvas
  (`INTERACTION_MS`). Intervals over 250 ms are not frames (a tab switched, a
  long task elsewhere) and are ignored; 30 fps is not jank. There is no
  verdict before 60 counted frames across 3 separate interactions; the guard
  trips when frames over 40 ms are at least 30% of them, or their mean is over
  40 ms — and then stops observing. The rule leans towards staying on WebGL:
  a capable device must never be switched by mistake, and a janky one will
  show itself again on the next drag. When it trips, `autoDowngradeEngine`
  (`prefs.ts`) switches this device to classic and announces it like a
  choice, with `detail.auto` on the event, so every open map switches and the
  viewer says why (§9). A second localStorage key, `storemap.engine.guard`,
  holds the state: `'on'` (a first visit — the guard may switch), `'auto'`
  (the guard switched this device), `'off'` (a person chose an engine — the
  guard is retired for good, because `setEnginePref` writes `'off'`). To keep
  a test on WebGL whatever the device does, write `'off'` there before the
  page loads. **Settings** shows the figures: under the renderer picker, a
  line — "WebGL · 11 ms per frame" (the mean over the latest frames), "WebGL ·
  not measured yet", or on Classic one of three lines saying why. The figure
  does not survive a reload; the reason does. No real phone has been profiled
  yet (§14).
- **Frames on demand here too.** Camera moves go through `moveCam`, which
  notes the new position at once and asks for a draw; `requestDraw` coalesces
  those asks into at most one WebGL frame per display refresh.

### 8.4 Near-plane clipping

`project()` returns `null` for points with `depth < NEAR` (`NEAR = 0.25 m`). A face
with *any* vertex behind that plane cannot be projected as-is. Naively skipping the
whole face makes walls vanish when the camera closes in — the classic "cut out
areas" bug. Instead, faces are taken into camera space (`toCamera`) and clipped
against the plane `depth = NEAR` with the Sutherland–Hodgman single-plane algorithm
(`clipPolygonNear`): for each edge, keep inside vertices and insert the exact
intersection point at parameter `t = (NEAR − a.depth)/(b.depth − a.depth)`. The
clipped polygon is projected with the near vertices pinned at `depth = NEAR`, so a
wall you fly into renders as a partial quad instead of disappearing. Faces fully
behind the camera clip to nothing and are skipped.

### 8.5 Layering + the BSP (the depth-order contract)

Canvas2D has no depth buffer, so "which shape is in front" must be answered by draw
order — and draw order must be **exact**, not heuristic. The engine answers it in
two parts:

**Layers** partition the scene into classes that never legitimately compete on depth
(stacked/coplanar geometry like markings on the floor). Each layer is drawn fully
before the next:

| layer | contents | why |
|---|---|---|
| 0 | floor slab tiles | everything stands on it |
| 0.25 | 1 m grid lines | markings over tiles |
| 0.5 | flat decals (zone tints, aisle ribbons) | markings over grid |
| 1 | route ribbon | under fixtures, over markings |
| 2 (default) | extruded solids (walls, shelves, stocking) | the actual store |
| overlay | billboards, pin dots, labels | always readable |

**Within a layer, order comes from a BSP tree** (`buildFaceBSP`,
`traverseFaceBSP`): the tree is built once per data change — each node splits space
with the *plane its largest face lies in*, at whatever angle that face is (only a
line, which has no plane of its own, falls back to the axis it has no extent along),
partitioning the remaining faces into below/above and splitting any face that
straddles the plane. Traversing from the eye (draw far side first, then the node's
coplanar faces, then the near side) yields an **exact back-to-front order for any
camera position** — shelves never paint over walls that occlude them, walls never
cover shelves in front of them, and nothing disappears, at any angle. This replaced
an earlier centroid-depth heuristic whose quantization showed up as dashes along
walls at grazing angles. The split plane must be the face's true one: snapping it to
the nearest axis is fine while every fixture is axis-aligned, but a floor of angled
shelves (the Walmart plan's 45° runs) was cut along planes that were not its own.

The stocking blocks no longer backface-cull: with exact ordering, a block on a far
face is simply covered by the shelf's own near faces.

**Building the trees.** The build is a generator: `buildFaceBSPSteps` pauses
every 2,000 faces of work (`PAUSE_EVERY_FACES`) — a tally shared by every
level of the recursion, so no step runs long whichever pass it falls in — and
`buildFaceBSP` simply drains it. A tree built in slices and one built at once
are the same in every node, because it is the same code
(`frontend/src/lib/bsp.test.ts` holds the old implementation beside it as the
oracle). `buildSceneBSPSteps` and `buildLayeredBSPSteps` layer one tree per
draw layer on top of that.

Two things keep the cost down on the map, where the faces change often (a
hover lifts one facing):

- **Trees are cached per layer**, keyed by the identity of the layer's face
  list. `sceneLayers(base, over)` splits the fixture faces and the stocking
  faces into one list per layer, and gives back the very same lists for faces
  that have not changed — so a change to the stocking rebuilds the solids
  layer alone and keeps the floor, grid and decals, which on a big-box floor
  cost more than the fixtures do. `unbuiltFaces` says how many faces of these
  layers still have no tree.
- **3,000 faces or more still to order** (`IDLE_BSP_FACES`), `Map3D` builds them
  in idle time instead of in one go: `runWhenIdle` (`lib/idleWork.ts`) runs the
  generator in slices of at most 8 ms (`IDLE_SLICE_MS`) on
  `requestIdleCallback`, with a 200 ms timeout (`IDLE_TIMEOUT_MS`) so that a
  page being dragged still gets through, and a zero-delay timer where idle
  callbacks are missing (Safari). Pending work is cancelled when the faces
  change or the map unmounts. Under the threshold — and always in the editor,
  where a dragged fixture must follow the pointer — the trees are built at
  once. WebGL builds none of this.

### 8.6 Face tiling (kept for BSP quality + fewer splits)

Faces are still tiled by `subdivideFaces`: every quad with an edge longer than
`MAX_TILE_M = 4 m` is split into a bilinear grid of ≤4 m tiles (the 54×36 m floor
becomes 14×9 = 126 tiles). The BSP no longer *needs* tiling for correctness — it
splits straddling faces itself — but pre-tiled faces keep the tree balanced, keep
per-face work bounded, and give the rasterizer reasonably sized polygons. Horizontal
solid faces (box tops) additionally split finely along their depth (0.6 m rows) so
the sliver of border shelving that peeks over a wall top renders as a smooth thin
band rather than per-face steps.

Two hard-won rules from the same investigation:

1. **Never mutate a cached face array.** `renderScene` once pushed per-frame
   stocking/route faces into the caller's cached array — every frame appended that
   frame's faces, and stale (later-culled) stocking blocks accumulated and kept
   rendering through walls. The frame now only reads: it collects the ordered
   faces into a list of its own and writes to none of the arrays it is given.
2. **Keep fixtures off wall faces.** The demo seeder leaves a 0.15 m gap between
   border shelving and the wall: a shelf face exactly coplanar with a wall face is
   an exact draw-order tie (a coin flip in any painter-style renderer).

### 8.6.1 Why the classic engine has no z-buffer

A per-pixel z-buffer rasterised in JavaScript (software, into ImageData) means
covering every pixel of every face in script each frame — an order of magnitude
more per-frame work than drawing ~2000 polygon paths. So the classic engine
moves the cost to build time (the BSP, once per data change) and keeps
per-frame work at project + clip + stroke, which is what keeps it viable on
low-end devices. The WebGL engine (§8.3.1) does use a depth buffer — on the
GPU, where it is nearly free — and that is what lets it skip the BSP
altogether.

### 8.7 Mesh building

- `boxFaces(base, height, color)` extrudes a polygon footprint: a top face plus one
  quad per edge, each shaded by `lit(normal, color) = shade(color, 0.55 + 0.45·|n·L|)`
  with key light `L = (−0.38, −0.5, 0.78)`. Tops are bright, sides split into two
  brightness bands — enough depth cueing at zero cost.
- Type heights: `wall 3.2`, `shelf 1.5`, `zone 0.06`, `aisle 0.04` meters.
- Flat decals (height ≤ 0.12) draw as translucent quads in layer 0.5.
- Wall *polylines* extrude each segment into a 0.22 m thick box.
- Everything passes through `subdivideFaces` (§8.6).

### 8.8 Stocking visuals

Every pinned product renders as a small vertical "facing" block standing on its
shelf's wall face — this is why shelves look stocked. `shelfAnchor(p, elements)`
(`lib/geometry.ts`) finds the nearest point on the nearest shelf outline and its
**outward normal** (edge normal oriented away from the shelf's center). The block is
a 0.9 × 0.86 m quad at the anchor, offset 0.04 m proud of the face, spanning
z 0.32–1.18, colored by category with a ±6 % deterministic brightness jitter keyed
on the pin position. Blocks are not camera-culled — the BSP orders them exactly, so
a block on a far face is covered by the shelf's own near faces, and the stocking
faces can live in the cached scene BSP instead of being rebuilt per frame.

### 8.9 Pins, markers, labels

- **Product pins**: `Map3D` anchors each visible pin with `shelfAnchor`; stocked
  items render as a colored dot on the wall face (z ≈ 1.05 m, bigger when focused,
  plus a floor ring and a name label). Items not near a shelf fall back to a
  free-standing pole marker (2.1 m; 2.6 m focused). Hit-testing reuses the
  projected dot/base positions `drawOverlay` returns (`PinHit[]`): a tap within 18 px
  selects the product, which re-routes and re-anchors everything. Because the
  overlay is shared, these positions are the same under either engine.
- **Entrance/exit/POI markers** are billboards (screen-space line + dot + label) —
  immune to the perspective distortion that made extruded poles look like cones when
  the camera walked past them.
- **Element labels** are laid out in three rounds — areas, then the aisles' names,
  then shelf titles — and each clears what is already written, the markers and their
  labels included. Sizes are depth-scaled (`clamp(8.5, 260/depth, 14)` px), each name
  is measured in its own font, and two names are tested as they lie (turned boxes),
  so a name along a diagonal strip does not crowd out its neighbours. An aisle's
  name lies on the floor along its strip in capitals at any distance, never under
  10 px — the number alone where the strip is too short on screen for the whole
  name ("Aisle 34" → "34"); a shelf's title lies along its shelf within about 36 m;
  every other label is skipped beyond 200 m. Labels with identical text that
  project within 140 px of each other draw once — so the four segments of
  "Aisle 1" don't stack.

### 8.10 Route ribbon

`routeFaces` turns the route polyline into a 0.45 m wide flat ribbon at z = 0.07
(one quad per segment, plus a square joint patch at each interior vertex so 90°
turns have no notches), in layer 1 — always under fixtures, over markings. The
start gets a green disc, the goal an orange one. In 2D the same polyline renders as
a white-cased orange SVG line (`vectorEffect="non-scaling-stroke"` keeps it 3.5 px
at any zoom).

### 8.11 The camera belongs to the viewer

The camera object lives in `ViewerPage` (not the canvas component), so
toggling 2D↔3D preserves the user's angle, and selecting a new item resets it to
`fitCamera`. Drag orbits, the wheel or a pinch zooms, a middle-button drag pans;
nothing animates on its own. (An overhead drone flight down the route once
lived here; it was removed as unused — the route is drawn, not flown.)

### 8.12 Performance engineering

- **No render loop**: frames draw only when `cam`, size, data, route, or stocking
  change (pointer-driven state updates at pointer-event rate). The WebGL engine
  coalesces those asks into one frame per display refresh.
- **Depth order kept per layer**: a tree is built once per face list and kept
  for as long as that list lives (§8.5), so a stocking change re-orders the
  solids alone and never the floor, the grid or the decals.
- **A big floor is ordered in idle time**: with `IDLE_BSP_FACES` (3,000) faces
  or more still to order, the classic engine builds in slices of ≤ 8 ms on idle
  callbacks, and the map keeps drawing from its previous order meanwhile —
  stale beats blank, and only a floor's very first frame has nothing to show.
- **The frame guard costs one subtraction a frame**: it only reads the
  intervals WebGL already produces, and stops entirely once this device has
  an engine of its own (§8.3.1).
- **Cached geometry**: `sceneFaces = useMemo(buildSceneFaces(floor, elements))` —
  camera changes skip mesh building and tiling entirely; under WebGL the three
  layers (fixtures, stocking, route) are replaced only when the data behind
  them changes.
- **Nothing is rebuilt on a camera move.** `ViewerPage` hands `Map3D` a memoised
  `floorEls` — it once passed a fresh `elements.filter(...)` each render, which
  rebuilt the whole scene and its BSP on every move — the pin anchors are
  memoised (`pins3d`), and the stocking is its own layer (`stockFacesList`).
  `moveCam` notes a camera move at once and schedules a draw, instead of
  waiting for the next React render.
- **DPR cap 2**; face budget after tiling ≈ 800–1200 quads for a 54×36 m store,
  well inside Canvas2D's comfort zone; the demo store draws in ~2–4 ms per frame.
- **Cheap culling**: near-plane clip is O(vertices), and faces wholly off the
  canvas are dropped before a path is built.

**Measured** on an M-series Mac in headless Chromium (SwiftShader — software
GL), JS main-thread time per pointer move, on the three example stores:

| | WebGL | classic |
|---|---|---|
| unthrottled (walmart / home-depot / convenience) | 0.4 / 0.5 / 1.0 ms | 4.1 / 5.3 / 1.6 ms |
| 6× CPU slowdown | 2.2 / 2.5 / 3.5 ms | 24.8 / 33.9 / 9.4 ms |

React render + commit is 0.2–0.6 ms per move on both engines. Caveat: the GL
was software-rendered, and no real phone has been profiled — WebGL stays the
default, and the frame guard (§8.3.1) is the per-device decision until one
is. Visually both engines draw the same picture; WebGL's edge
antialiasing is a little harsher (hairline gaps between facings show as
crisper one-pixel seams).

---

## 9. Shopper viewer UX (`ViewerPage.tsx`)

State machine of a search:

```
[landing: full store, no pins]
  └─ type in search box ──▶ dropdown of matches (name · brand · price · floor)
       └─ pick one ──▶ focusResult():
            · reset 3D camera to fitCamera(floor)          (original angle)
            · computeRoute(entrance → pin)                 (orange route + badge)
            · keep only the selected item's marker visible
            · search box clears
                 └─ drag / wheel ──▶ manual orbit (route + badge persist)
                 └─ 2D toggle ──▶ SVG view: route + pin on the shelf outline line
                 └─ ✕ on badge ──▶ clear route + marker
```

The map preview shows **no item markers** until the shopper searches — matches appear
while the dropdown is open, and afterwards only the selected item's marker remains
(`pins` filter on `hasSearch` / `focusedProductId`). Tapping a pin on either map
re-runs `focusResult` for that product. The document title becomes
`"<store> · StoreMap"`, and the 2D/3D choice persists in localStorage. So does
the 3D renderer: the toggle above the zoom buttons (and Settings → 3D
renderer) flips the per-device preference between WebGL and classic
(§8.3.1), and the map switches at once. When the frame guard is what switched
it, the viewer says so once, in a dismissible notice — "Switched to the
classic 3D engine — WebGL ran slowly on this device. The WebGL button on the
map switches it back." — which does not survive a reload and is not shown in
the editor's preview.

**A store with more items than its map payload carries.** The payload holds
the first 2,000 items by name and `products_page` says where the rest is
(§4.2, §4.4); from there the viewer behaves like a loaded-catalogue store:

- **Search is the server's.** `searchesOnServer(data)` is true for a paged
  store, so the search goes to `/search` — which records the search itself, so
  the browser sends no search beacon of its own (a click on a result is still
  reported by the browser).
- **With nothing typed, the list browses.** The dropdown lists the first 40
  loaded items (`browseHits`, `BROWSE_ROWS`) with **Show more products** at
  the end: a click reveals 40 more of what is loaded, and only when all of it
  is on show does the next click fetch a page (`moreToSee` → `'fetch'`) —
  never two at once. `mergePage` adds the page's items and their pins. If the
  fetch fails, the list stays and says so; on a 409 the store changed under
  the cursor, so the map is loaded again and the list starts from the top.
- **Everything that names an item works past the first page**: a deep link
  (`?p=`), a list link (`?list=`) and the report modal ask the server for an
  item the payload did not carry (`/products/:id`).
- **The pin list is a Map.** Looking a pin up by its product used to search
  the payload for each pin — a cost that grew with the square of the number of
  pins. It is now built once into a `Map`, so it is linear in what is loaded.

---

## 10. Owner editor (`EditorPage.tsx`)

Layout: top bar (store name, floor tabs + add, Undo/Redo, **⧉ Duplicate**,
Re center, Preview, **⬇ Export**, **⬆ Import**, Tutorial, Glossary, SaveBadge —
the sandbox says "sandbox" where the badge goes) · a tool rail on the left ·
the map canvas · a side panel with four tabs (Map / Items / Store / History)
that can be hidden, and pulls out for a tab that needs it.

**Structure.** `EditorPage.tsx` is the editor's route: it owns the layout, the
tool state and the wiring, and little else. The panels it shows live in
`components/editor/` — the selected element's properties (`ElementPanel`), floor
settings (`FloorPanel`), the autosave history (`HistoryPanel`), product pins
(`PinPanel`), the catalogue (`ProductsPanel`), the store's profile
(`StorePanel`) — with what they share in `components/editor/shared.tsx`: the
`EditorApiContext`, the tool rail's table and hints, `SideTab`, `SaveState`.
What the editor *does* lives in hooks beside them, each tested on its own:

| hook | owns |
|---|---|
| `usePinStore` | the floor's pins: which shelf owns each, a facing's group role (`groupPin` / `groupOnly`), moving a pin and persisting it |
| `useAutosave` | the save state and the debounced `PUT /floors/:id/elements`; an edit made during a write goes out with the next one |
| `useSidePanel` | the side panel's tab, and the tour's "pull it out, then put it back" |
| `useProductPlacement` | the product tool: fill a shelf with a named group, place one item, the pin queue |
| `usePlanogramEditor` | the planogram editor's actions — move, copy, remove a facing — and a shelf's planogram options |
| `buildTourSteps` (`tourSteps.tsx`) | the editor tour's steps, built once per session |

The same file serves the signed-in editor and the no-account sandbox. The
difference is one object, an `EditorApi`: `api.ts` for an account,
`LocalSession` (`localStore.ts`) for the sandbox. The hooks take it as an
argument; the panels read it from `EditorApiContext`.

| tool | draws | notes |
|---|---|---|
| Select | — | drag to move; drag handles to resize/rotate; `R` rotates 90°; Delete removes; **arrow keys nudge** (0.25 m, Shift = 1 m); the panel's Position section offers a nudge pad plus exact X/Y fields |
| Pick filter (toolbar, Select tool) | — | **Fixtures** = normal element picking; **Products** = clicks select/drag product pins only — floor, walls and shelves are never grabbed. A click (no drag) opens the Products tab with the row flashed; a drag moves the pin locally and upserts it on release (`POST /api/products/:id/locations` — one API call per gesture) |
| Duplicate (top bar) | — | offset-copies the selected element (+0.5, +0.5 m) |
| Shelf | rect | 1.5 m box, valid pin target, blocks walking |
| Wall / Wall line | rect / polyline | 3.2 m boxes; line walls extrude per segment |
| Aisle | polyline | non-blocking floor marking ribbon |
| Zone | rect | translucent tint decal |
| Entrance / Point | point | route start; billboards in 3D |
| Product pin | — | pick a product in the Products tab, click the shelf |
| Add item group | — | the Group / Single toggle beside 2D/3D. **Group**: click a shelf and fill it with a named group of items — the name becomes the shelf's label, each item gets one facing. **Single**: place one item, on or off a shelf; a ghost of the facing follows the pointer |

**⧉ Duplicate** (top bar) offset-copies the selected element by (+0.5, +0.5) m and
selects the copy — rows, walls, whole fixture runs clone in one click. The side
panel's Map tab shows the selected element's properties (type color, label,
exact geometry, duplicate/preview/delete) or the floor settings (name, width/height
in meters, floor-plan tracing image, delete). Products tab: filter, add/edit/delete,
category management, 📍 place-pin mode and **⇪ Import CSV**. Store tab: profile fields + logo.

**Importing products from a CSV file** (`components/CsvImportModal.tsx`, §5).
**⇪ Import CSV** sits beside the **⬇ CSV** export in the Products tab — where
owners look for it — and the Stock page's button opens the same dialog. A
CSV file (`.csv` or .txt) up to 32 MB (`MAX_FILE_BYTES`) is dropped on it or
chosen, or CSV is pasted; a spreadsheet workbook (`.xlsx` and the like) or
UTF-16 text is refused, with the way to save it properly. Nothing is sent
until the owner has seen the preview: which column feeds what, which headers
are ignored, a warning when the file has neither a name nor an SKU column,
the first five rows, and how many requests it will take. A file too big for
one request goes up in batches of 2,000 data rows, one at a time with the
header repeated, with the progress shown ("Importing N of M rows… (batch b of
B)"); **Stop** halts after the batch in flight, and three failed batches in a
row halt it too — that is a bad moment (signed out, offline), not a bad
batch. Afterwards every row that needs the owner is listed with what to do
about it, and **Copy failed rows as CSV** puts them on the clipboard to fix
and import again. A batch that went is never sent again, so a halted import
leaves its earlier batches committed. The report's row numbers are the
file's, as a spreadsheet numbers it, because the browser mirrors the server's
parser and drops the same blank lines (§5).

Autosave (`useAutosave`): every committed change marks the store dirty; 700 ms
after the last change it sends `PUT /floors/:id/elements` with the full element
list; the badge cycles Saved → Unsaved → Saving… → Saved ✓ (with a retry button
on failure). Undo/redo are in-memory array snapshots per floor, the last 100
kept. **⬇ Export** downloads the map as a transfer bundle (§4.8) — through the
API for a signed-in store, as the sandbox's own file otherwise — and **⬆
Import** restores one: as a new draft store for an account, in place in the
sandbox.

**Autosave history (the changelog).** Each successful `PUT /elements` calls
`maybeSnapshot`: a row in `floor_snapshots` is written **at most once per 60 s per
floor** (active drawing autosaves every few hundred ms — unthrottled snapshots would
spam the DB and slow the save path) and **at most 20 rows per floor are kept**
(oldest pruned on insert). Bounded storage: 20 × (full elements JSON) — a few KB for
typical floors, capped at a few MB for a maximal 2000-element floor. The editor's
History tab lists snapshots newest-first ("Latest · N elements · time") with a
one-click **Restore**: it fetches the snapshot's elements, loads them as a normal
`push` history step, and lets autosave persist them — so a restore is itself
undoable and re-snapshotted.

---

## 11. Demo seeder (`worker/src/seed.ts` + `worker/scripts/demo-specs.mjs`)

Builds the three homepage examples — **Walmart Example** (`walmart-example`, a
96 × 62 m big-box plan), **Home Depot Example** (`home-depot-example`,
155 × 73.4 m) and **Convenience Store Example** (`convenience-store-example`,
15.9 × 13.2 m) — from three pure spec builders: `walmartSpec()`,
`homeDepotSpec()` and `cornerStoreSpec()`. The specs are the plans — every
shelf, zone and pin, as data — and they live in exactly one place,
`worker/scripts/demo-specs.mjs`: the seeder imports that file (so the Worker
bundles it) instead of keeping a second copy, and the catalogue loader reads
the same one. `seed.ts` itself is the machinery that writes a spec's rows.

- **Every area is a department (a zone) and every shelf one titled item
  group**: one map pin per group (`meta.groupPin`, sized to the group's plan
  length), the items inside it as planogram-only facings (`meta.groupOnly`).
  Nothing sits in a catalogue unstocked — `stockEverything` sweeps anything the
  grouping left out onto the nearest group, its own department's first.
- **Demo owners**: each store belongs to a built-in demo account
  (`walmart@storemap.demo` and its two siblings, provider `dev`), which nobody
  can sign in as.
- **Seeded on every cold start.** `bootstrap()` calls `seedDemoMaps` on each
  fresh isolate (unless `SEED_DEMO` is `"false"`). Per-store idempotency makes
  that a handful of cheap reads: `seedExample` lays a store out again only
  when its floor size, its pin count or its `layoutVersion`
  (`seed:layout:<slug>` in `app_settings`) says the seeded layout is stale —
  and only while the demo account still owns the store. A store someone
  claimed as their own is never touched. The same pass retires the examples
  earlier databases seeded (Freshmart Downtown, Harbor Warehouse, …) and
  brings each store's listing — name, address, description, hours — to its
  spec.
- **Photos never rebuild a store.** Every demo item references a stored photo
  (`/media/<file>`); when the spec's picks change, `repointPhotos` updates the
  urls in place (a fingerprint is kept under `seed:photos:<slug>`), so product
  ids and deep links stay stable.
- **A rebuild is held off.** `seedExample` takes a build lock
  (`seed:building:<slug>`) before the store's first row changes. The public
  API waits on it with `waitForBuild` (up to 8 s, polling every 250 ms) and
  otherwise answers **503 — try again**, a status no cache keeps. A lock
  older than 5 minutes had its isolate die under it, and the next boot takes
  it over.
- **The big-box catalogues are loaded off the Worker.** The seeder writes each
  store's floor plan and its own demo items only. The generated assortments —
  Walmart 120,000, Home Depot 40,000, Convenience Store 8,000 SKUs, made by
  `worker/scripts/demo-catalog.mjs` — are far too many rows for a request to
  write; `worker/scripts/load-demo-catalog.mjs` loads them from your machine
  and records it under `seed:catalog:<slug>`, from which point the public
  payload carries the demo's own items only and search goes through the
  full-text index (the deploy runbook's step 2a has the procedure). Until the
  record is written, a catalogue still loading is served like any store too
  big for its payload: its first 2,000 items inline and the rest paged (§4.2).
  `worker/scripts/demo-specs.mjs` is the one source of the three specs: the
  seeder imports it (so the Worker bundles it), and so does that loader;
  `worker/test/seed.test.ts` pins each spec as shipped, so a change to one is
  made deliberately.
- **The photos live in the database.** The 455 files in
  `worker/demo-products/` are copied into the `media` table by
  `npm run photos` in `worker/` (`worker/scripts/load-demo-photos.mjs`), once
  per database.

---

## 12. Testing inventory

**Worker** (Vitest — 486 tests in 44 files; `cd worker && npm test`):

- *Unit tests, 422 in 34 files*, over a D1 double backed by a real in-memory
  SQLite (`test/helpers/d1.ts`: `sqliteEnv`, `insertUser`), so the Worker's
  SQL runs exactly as written:
  - `unit.test.ts` — base64url, HS256, `timingSafeEqual`, `validateElement`
    (rotation wrapping, bad payloads), CSV parsing / round-trips / header
    mapping / the formula-injection guard, `locationJson`, `pinMetaJson`,
    `slugify`, the R2 circuit breaker, team-role capabilities.
  - `session.test.ts` — one row per sign-in: logout ends it for good, a token
    from before sessions existed is refused, the hourly prune, and the
    attributes on the session cookie.
  - `access.test.ts`, `hanko.test.ts` — Access (ES256) and Hanko (RS256)
    token verification: wrong key, issuer, audience, expiry, and a token whose
    key the cached set has not seen.
  - `auth.test.ts` — there is no local login route; `/me` reports the
    providers and whether the Photo plan is for sale.
  - `photos.test.ts` — charge, refund, never below zero; the conditional
    charge; the plan raising the allowance and ending it; release on product
    and store deletion.
  - `stripe.test.ts` — the Price check, checkout, confirm / cancel / resume,
    the webhooks, signature verification, the Customer Portal link.
  - `migrate.test.ts`, `rebuild.test.ts`, `seed.test.ts` — bootstrap once per
    isolate; a statement another cold start already applied is skipped and
    the rest of the migration still runs, while any other error leaves it
    unrecorded to run again; example rebuilds and the build lock; the example
    specs (every item stocked and photographed; the seeder writes each spec's
    rows and nothing else, and each spec is pinned as shipped).
  - `stores.test.ts`, `catalog.test.ts`, `access-control.test.ts`,
    `public-search.test.ts`, `transfer.test.ts` — the routes, called in
    process through the real Hono app (`test/helpers/api.ts`: `startApi()`
    boots it over the D1 double with no network): no session is a JSON 401 and
    a stranger gets the 404 of a store that does not exist, on every route;
    each role sees what its rank allows; a field that is not text is refused
    rather than stored as a null; deleting a store also deletes its cropped
    photos from R2; duplicating one reads it in a constant number of queries and re-points each pin at its shelf's copy;
    a search is answered even when its analytics row cannot be written, and
    the 121st in a minute from one address is told to slow down; a bundle
    carries each pin with its shelf and brings it back on that shelf.
  - `csrf.test.ts` — the cross-site check: another site, a sibling subdomain,
    `Origin: null`, every mutating method, the site itself, and the browser's
    `same-origin` winning over a mismatching URL (§4.3.1).
  - `rate-limit.test.ts` — every limiter agrees with its binding and every
    binding is used exactly once; a limiter asks its binding first and nothing
    counts beside it; a binding that fails is a fault; the in-memory fallback
    (§4.3.2).
  - `audit.test.ts`, `audit-routes.test.ts` — migration 027 on a fresh, an
    older and a half-migrated database; `recordAudit` and `listAudit`; every
    route records its action with the right target and detail; who invited a
    member; who may read the log (§4.10).
  - `catalog-order.test.ts` — migrations 028 and 029 on the same three kinds
    of database, and a page read through the new index.
  - `backup.test.ts` — the plan and its budget, a dump that round-trips a
    database row for row (rowids included), oversized values, the manifest,
    one object in parts, nothing deleted when a dump was not stored, the
    newest-then-14 retention, `backupStatus`, and the restore drill driven
    with recorded commands (§4.11).
  - `errors.test.ts` — the envelope that arrives at the tracker, the privacy
    rules (no body, cookie, session token or query string; an email, an IPv4
    or IPv6 address and an invitation's token in a path, stripped wherever they
    hide), the flood limit, and that nothing is sent without a DSN.
    `webhook-reports.test.ts`, `scheduled-report.test.ts` — a webhook or a cron
    that fails is reported and behaves as before (§4.9).
  - `csv.test.ts` — the parser, the byte-order mark, the tolerant headers, an
    empty `Stock` cell, `csvCell`. `csv-import.test.ts` — `setStock` writes no
    movement for an unchanged count; `importCsvRows` leaves the database
    exactly as a row-at-a-time import would; the route's report.
    `catalog-export.test.ts` — the streamed export is byte for byte the one
    the one-shot builder wrote. `v1-paging.test.ts` — the two paged lists, a
    `limit` past the maximum, a foreign cursor (§4.4).
  - `public-page.test.ts` — a store that fits is served exactly as before;
    the first 2,000 by name; the pages continue the map with no gap and no
    overlap; a bad cursor; a stale one (§4.2).
  - `deploy.test.ts`, `upload-sourcemaps.test.ts` — the deploy chain with
    recorded commands (the release, the stamp of a clean and of a dirty tree,
    the maps taken out of the site, the dry run) and the source-map upload
    against a local stand-in for the tracker's API (§13).
  - `media.test.ts` — the stored demo photos. `seo.test.ts` — share-page
    metadata injection. `shopify.test.ts` — sealed credentials, the webhook
    HMAC, `handleWebhook` (an event delivered twice is processed once).
- *Integration tests, 64 in 10 files* (`test/integration/`) — the **real
  Worker runtime** through Wrangler's test harness (`test/harness.ts`,
  `startServer()`): a local D1, a local R2, the built SPA, real HTTP and the
  rate-limit bindings `wrangler.jsonc` declares. `worker.test.ts` (20):
  health and headers, the SPA and deep links, Hanko-only sign-in, sessions,
  ownership (another account gets 404), element bulk replace, photo metering
  end to end (upload, replace, 402, crop, refunds), a validated bundle
  import, the Photo plan against a local stand-in for Stripe (subscribe,
  cancel, resume, webhooks, a wrong Price), and the webhook dedupe on real D1.
  The rest: `csrf.test.ts` (2) — a cross-site POST through the runtime;
  `rate-limit.test.ts` (3) — the bindings count where the Worker's memory is
  not; `audit.test.ts` (6); `backup.test.ts` (10) — a backup end to end,
  from the cron to the bucket and back into a database; `portal.test.ts` (4);
  `error-report.test.ts` (2); `public-page.test.ts` (6), `public-scale.test.ts`
  (6) and `catalog-scale.test.ts` (5) — the pager, a 120,000-item store, and
  the import and export at that size. All need `frontend/dist` built first.

**Frontend** (Vitest + jsdom, 666 tests in 53 files; `cd frontend && npm test`):

- `geometry.test.ts` — transforms, fit, hit tests, shelfAnchor snapping.
- `navgrid.test.ts` — grid blocking/clearance, routing around shelves with a
  Euclidean clearance sweep, sealed-room unreachability, simplification invariants,
  start-point selection.
- `render3d.test.ts` — projection/depth properties, exact BSP ordering,
  box/route/stocking meshes, scene composition, tiling, near-plane clipping,
  palette.
- `bsp.test.ts` (14) — the step generators against the recursive builder they
  replaced, kept in the file as the oracle: the same tree and the same
  back-to-front order wherever the build was paused; the per-layer cache
  rebuilding only the layer that changed (§8.5). `idleWork.test.ts` (11) — a
  slice is never empty and always finishes; `runWhenIdle` with and without
  idle callbacks, and its cancel.
- `threeScene.test.ts` — `aimCamera` lands every point on the pixel the
  classic projection computes; `triangulate` (convex, concave, no area); the
  vertex buffers.
- `frameGuard.test.ts` (18) — every rule of the guard: what counts as a frame,
  what does not, when there is a verdict and which way it goes (§8.3.1).
  `prefs.test.ts` (8) — the three keys, and that a person's choice retires the
  guard.
- `Map3D.test.tsx` — classic unless asked otherwise, the fallback when WebGL
  is unavailable, edit mode never asking for WebGL, orbit and pitch limits.
  `Map3D.bsp.test.tsx` (6) — a small floor ordered on the spot, a big one in
  idle time, the map drawing from its old trees meanwhile, the editor never
  waiting. `Map3D.frameGuard.test.tsx` (7) — the guard fed by real frames of
  the component: switched while dragging, left alone when smooth or idle, a
  hidden tab not blamed, a chosen engine kept.
- `productPage.test.ts` (16) — when a store searches on the server, a page
  merged without repeats, the browse list, what "Show more" does next.
  `ViewerPage.test.tsx` (10) — the paged viewer end to end, including the 409.
  `ViewerPage.engineNotice.test.tsx` (5) — the notice said once, dismissed for
  good, silent in the editor's preview. `Help.engine.test.tsx` (6) — the
  Settings line in each of its states. `SearchBox.test.tsx` (16) — its
  `footer` slot among them.
- `csvPreview.test.ts` (15) — the mirror of the server's parser, the column
  map, the preview and the chunks. `CsvImportModal.test.tsx` (20) — a file
  read, a workbook or a UTF-16 file refused, the batches sent one at a time,
  three failures halting, Stop, the report and the rows copied.
  `components/editor/ProductsPanel.test.tsx` (2) — the import button beside
  the export.
- `reporter.test.ts` (22) — the SPA's envelope, its privacy rules and its
  flood limit. `ErrorBoundary.test.tsx` (5) — what React catches is reported
  once. `buildConfig.test.ts` (5) — source maps only when asked, the release
  and the stamp (§13).
- `components/editor/*.test.ts`, 73 tests — the editor's hooks, each on its
  own with a fake `EditorApi`: `usePinStore` (20) — pin moves, the group role
  of a facing, a re-placed pin replacing its old row rather than joining it;
  `useProductPlacement` (18) — creating a group writes the shelf's label and
  planogram length in one change, placing into a pin queue;
  `usePlanogramEditor` (13) — "Add copy" finds a free spot and counts the
  original among the occupied; `useSidePanel` (9); `useAutosave` (6) — an edit
  made while a write is in flight is not lost; `tourSteps` (5);
  `ProductsPanel` (2).
- `types.test.ts` — `metaOf` reads an element's or a pin's meta, and empty,
  unparsable or non-object meta is `{}`.
- `ShelfDetail.test.tsx` — planogram modal interactions, the editor's Rotate.
- `Landing.test.tsx` — the homepage's planogram card: stocked runs with price
  labels, and Rotate turning an item's whole run in its edit mode.
- `localStore.test.ts` — the no-account sandbox store: the transfer bundle it
  writes and reads, a pin's shelf surviving a round trip.
- `Team.test.tsx` (9) — the roster names each member's inviter; "recent
  activity" asks for the latest 30 and words every action (§4.10).
- …and the rest of the lib and the components: shelf windows, sections, item
  groups, building templates, screen rotation, aisles, facings' photos, pinch,
  shopping lists, vocabulary, map labels, the grid hero, the account menu,
  help and settings, login, the Photo plan dialog.

**End-to-end** (Playwright, 9 journeys; `cd e2e && npm test` builds the SPA
first): the same harness boots the real Worker on a port of its own choosing
(`e2e/playwright.config.ts`, `e2e/journeys.spec.ts`) and walks: shopper
search → route → 2D/3D, the multi-stop trip, OG meta, Hanko-only sign-in,
signing out ends the session on the server, the 3D engine switch, buying the
Photo plan against a Stripe stand-in, the plan without Stripe, editor
draw → autosave → history.

`npm run build` runs `tsc --noEmit` + `vite build` — type errors fail the
build (`npm run typecheck` in `worker/` is the Worker's equivalent), and both
`tsconfig`s turn on `noUnusedLocals` and `noUnusedParameters`, so a value that
is declared and never used fails it too. ESLint (flat config,
`eslint.config.js` in each package) runs as `npm run lint` in `frontend/` —
where `react-hooks/exhaustive-deps` is an error — and in `worker/`. CI
(`.github/workflows/ci.yml`) runs the three jobs — `frontend` (lint, tests,
build), `worker` (builds the SPA first, then lint, typecheck, tests) and `e2e`
(installs the frontend's and the Worker's dependencies, because the suite
builds the SPA and boots the real Worker) — on every push. The `worker` job
ends with a **Source maps** step that runs only when the `SENTRY_AUTH_TOKEN`
secret is set (§13); CI never deploys.

---

## 13. Deployment

- **One deploy unit.** `wrangler.jsonc` at the repo root is the whole
  configuration: the Worker (`worker/src/index.ts`), the built SPA as assets
  (`frontend/dist`, `not_found_handling: single-page-application`), the D1
  binding `DB`, the R2 binding `MEDIA`, the five Rate Limiting bindings
  (§4.3.2), the vars `PUBLIC_BASE_URL` and `R2_DAILY_BUDGET`, and the hourly
  cron. `npm run dev` in `worker/` (or `npx wrangler dev` from the repo
  root) runs the same thing locally on `http://localhost:8787` against a
  local D1 and R2.
- **The deploy chain** (`worker/scripts/deploy.mjs`, `npm run deploy` in
  `worker/`). One release — the commit in the working tree — goes out as:
  1. **The release is named**: the full commit sha. A tree with uncommitted
     changes is no commit's code, and is warned about.
  2. **The SPA is built** with the release baked in (`VITE_RELEASE`) and with
     hidden source maps (`VITE_SOURCEMAPS=1`) — `frontend/vite.config.ts`
     emits maps only for a build that asks: a plain `npm run build`, the test
     harness, CI's test jobs and a direct `wrangler deploy` write none. On a
     clean tree the build's stamp is the release too (`VITE_BUILD_ID`), so
     every build of a commit makes the very same files — which is what lets
     maps uploaded elsewhere fit this deploy.
  3. **Source maps are uploaded** when `SENTRY_AUTH_TOKEN` is set: the Worker
     bundle is built locally (`wrangler deploy --dry-run --outdir`) and
     `upload-sourcemaps.mjs` sends its map and the SPA's to the tracker for
     that release. A failure there warns and goes on — it must never stop a
     deploy. Without the token the step is skipped; CI's Source maps step does
     it for `main`'s commits instead. The SPA bundle embeds its DSN
     (`VITE_SENTRY_DSN`), so CI and the deploy machine must be given the same
     value or the maps do not fit.
  4. **Every `*.map` leaves `frontend/dist`**: the source is never published.
  5. **`wrangler deploy`** runs, with the release defined as `__RELEASE__`
     for the Worker's error reports.
  `npm run deploy -- --dry-run` runs the whole chain but the last command.
- **Settings and secrets.** Plain vars live in `wrangler.jsonc`; secrets are
  set with `npx wrangler secret put NAME` or in the dashboard: `HANKO_API_URL`
  (the Hanko tenant URL; `HANKO_APP_URL` only if the registered App URL
  differs from where the site is served), `STRIPE_SECRET_KEY`,
  `STRIPE_PHOTO_PRICE_ID` and `STRIPE_WEBHOOK_SECRET` (the Photo plan —
  without them it is explained but not sold), the optional
  `CREDENTIALS_KEY`, `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`, and `SENTRY_DSN`
  (error tracking — unset, nothing is sent). The tracker's upload needs
  `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` and `SENTRY_PROJECT` on the deploy machine
  and in CI. `SESSION_SECRET` is not needed: the Worker generates one on
  first boot and keeps it in D1.
- **First boot.** The first request after a deploy runs the pending migrations
  and the example-store seed. Health check: `GET /api/health` — it also says
  whether a backup exists (§4.11).
- **TLS** ends at Cloudflare's edge, so cookies are always `Secure`; a custom
  domain gets its certificate automatically, and Cloudflare's WAF
  rate-limiting rules can sit in front of `/api/*`.
- The ordered runbook — lock-down, sign-in, selling the plan, custom domain,
  rollbacks — is [DEPLOY-CLOUDFLARE.md](DEPLOY-CLOUDFLARE.md); hosting at
  scale is [INFRASTRUCTURE.md](INFRASTRUCTURE.md).

---

## 14. Known limitations & rendering notes

- **One heuristic is left in the classic engine's ordering**: a subtree that
  cannot subdivide further within `MAX_BSP_DEPTH` (64) becomes a leaf holding
  several faces, and traversal sorts that leaf back-to-front by centroid depth
  (`emitLeaf` in `bsp.ts`). Everywhere else the order is exact, and there is no
  painter fallback — `renderScene` needs its trees and `Map3D` draws nothing
  until the first ones exist (§8.3, §8.5).
- **The WebGL engine** draws the same picture with a little harsher edge
  antialiasing (hairline gaps between facings show as crisper one-pixel seams),
  and its speed has been measured under software GL only — on one desktop. No
  real phone has been profiled: WebGL stays the default, and the frame guard is
  the per-device decision until one is (§8.3.1). Edit mode always uses the
  classic engine.
- **Not every edit refreshes the shopper's cached map.** `touchStore` purges
  the map payload, but adding, moving or deleting a pin, the CSV import, the
  v1 API and the transfer import do not call it, so a shopper can see those up
  to 5 minutes late (§4.2).
- **The editor is not built for a catalogue-sized store yet.** `GET
  /api/stores/:id/full` and `GET /api/stores/:id/stock` return the whole
  catalogue (62.7 MB and 20.6 MB at 120,000 products), and the transfer export
  has no cap while its import keeps `LIMITS` of 20,000 products and 40,000 pins
  (§4.8). This work is paused at the owner's request.
- **The Shopify sync is built for a small shop**: one write per variant, 40
  pages of 250 at most (§4.6). And variants that share a SKU but carry
  different counts make every sync write those values in turn and log a
  movement each way — a movement log that fills with pairs that cancel out.
- **Rate limits are per Cloudflare location and approximate**, and the limiters
  on one binding share a budget (uploads, the plan routes and reports: 20 a
  minute per address between them) (§4.3.2).
- **The cross-site check lets a request with neither header through.** A
  browser always sends `Origin` on a mutating request, so that is a script or
  curl — but it is the residual risk of a check built on browser-set headers
  (§4.3.1).
- **Error tracking has never run against the real service.** The envelopes and
  the source-map upload are tested against local stand-ins only; no DSN is set
  in production, so nothing is sent yet (§4.9, §13).
- **A paged store's item pages cannot be purged** — each cursor is its own
  cache address — so they live a minute, and a cursor from before an edit is
  answered 409 (§4.2). The search on a 120,000-item store still builds a
  temporary B-tree for its `GROUP BY`. And `Landing.tsx` shows how many items
  a paged store has *loaded* (the first 2,000), not `products_page.total`.
- **CSV import, in the small print**: the cap's message says "5,000 rows" but
  means 5,000 lines with the header (4,999 of data); a report's row numbers
  skip blank lines, as a spreadsheet's do not, so they run lower than the
  spreadsheet's wherever the file has one; and a batch that fails leaves the
  batches before it committed, which no test covers (§4.6, §10).
- **A stock-role member can create API keys.** The key routes are gated by
  `catalogCap`, which admits Stock; it is a long-standing policy, now visible
  in the activity log.
- **Backups**: a fresh bucket gets its first dump from the first cron after a
  deploy, and until then `/api/health` says `backup: null` (item.place's first
  was written on 2026-12-05). No dump has
  yet been restored into the real database, and the cron's memory and CPU use
  against the Free plan's limits is unverified. The local R2 rejects multipart
  parts of unequal size (real R2 is untried; parts are cut to exactly 5 MiB).
  R2 caps an object's custom metadata at 8,192 bytes; the manifest is about
  400 and nothing enforces the cap (§4.11).
- Decals (zones/aisles) are deliberately non-blocking and draw in fixed layer order
  to avoid depth ties with the floor.
- The nav grid is 2D — no stairs/multi-floor routing yet (multi-floor stores show
  routes per floor; a future stair-hop graph would extend `computeRoute`).
- Camera state is per-session (not persisted); only the 2D/3D
  choice and the 3D renderer are, per device.
