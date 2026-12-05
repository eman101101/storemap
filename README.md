# StoreMap 🛒🗺️

**An in-store product mapping web app.** Shoppers search a product and see exactly where
it is on an interactive, top-down 2D map of the store — on any device, with no app to
install. Store owners draw and edit their maps with a built-in browser editor and sign in
with **Hanko** (passkeys, email passcodes, or social sign-in).

```
┌────────────────────────────────────────────────────────────────┐
│  Shopper (any device)            Store owner                   │
│  /s/harbor-market                /dashboard                    │
│  search "milk" → pin on map      draw shelves, pin products    │
└───────────────┬──────────────────────────┬─────────────────────┘
                │        one origin        │
        ┌───────▼──────────────────────────▼───────┐
        │  Cloudflare Worker (Hono) — one engine   │
        │  · Hanko sign-in (RS256 JWT, verified)   │
        │  · REST API  · Photo plan (Stripe)       │
        │  · D1 (SQLite)  · R2 media  · static SPA │
        └──────────────────────────────────────────┘
```

---

## Features

**For shoppers** — no account needed
- Public map page per store: `/s/<slug>` (link or printed QR code)
- **Shop a list** — `/s/<slug>?list=<item>,<item>,…` opens the map with a whole
  list routed as one trip (nearest-first, numbered stops). Paste a list in the
  trip panel, or the owner builds a link + QR from picked items. Bring a list
  from anywhere — an order confirmation, a receipt, a note.
- **Find a store near you** — `/stores` lists verified stores within a radius of
  your location or a typed place. A store only appears once it has proved it
  owns its website (a meta tag or DNS record on its own domain).
- **Report an item out of place** — signed-in shoppers can flag an item that is
  not where the map says; the store's team sees it and resolves it.
- **Full-screen immersive 3D** — the map fills the browser window behind a single
  floating search box (no menus, no panels); drag to orbit, scroll/pinch to zoom.
- Instant product search (name, brand, SKU, barcode, category) in the floating
  search box, results in a dropdown. The map preview stays clean — item markers
  appear only while searching, and the selected item's marker stays afterwards.
- **Item markers on the fixture** — a product's dot sits on the shelf face it is
  stocked against: on the shelf outline in 2D, on the shelf wall in 3D.
- **3D routes on demand** — selecting a product draws the walking route
  (A* on a 0.25 m nav grid built from the floor's shelves and walls, with a 0.3 m
  shopper clearance, kept exactly on every segment — the route ends in the aisle
  in front of the shelf, never on it) straight away, and the aisle names stand
  upright between the shelves in 3D. Toggling 2D↔3D keeps your 3D angle.
- **Route overlay everywhere** — the orange route + distance/walk-time badge
  stays on screen in both 3D and the classic 2D SVG view.
- **Two 3D engines, one picture** — the shopper's 3D map is drawn either with
  **WebGL** (three.js on the GPU) or with the **classic Canvas-2D painter**
  (near-plane polygon clipping, so geometry straddling the camera renders
  instead of vanishing, and depth ordered exactly by a BSP tree). Labels,
  markers and taps behave the same in both, and a device without WebGL2 falls
  back to classic on its own. WebGL is the default where available, and
  three.js is loaded on demand — only when a 3D map opens with WebGL chosen —
  so visitors who never open a 3D map never download it. Shelves look
  stocked: every pinned product draws a colored facing block on its shelf
  face.
- **Pick your renderer** — a toggle above the zoom buttons (or Settings →
  **3D renderer**) switches between WebGL and classic; the choice is kept per
  device.
- **Themes** — light/dark/system appearance for the whole app via the
  **Account** menu in the top bar (which also holds sign-in, FAQ and Settings),
  saved per device. Dark mode restyles the whole UI **and the 3D map**
  (dim fixtures, dark backdrop, light labels).
- Multi-floor support, entrance/exit markers, tap a shelf (2D) to see its layout
- Aisle labels on the map (2D and 3D); hover an aisle's `≡` symbol for what's
  stocked along it
- Touch-first: one-finger pan, pinch zoom, two-finger drag to pan the 3D
  camera sideways; fully responsive

**For store owners & their teams** — Hanko sign-in
- **Search analytics** — what shoppers looked for, what they found, and the
  "searched for, not in the store" list (one click adds the item). A day-by-day
  chart and a click-through rate, per store.
- **Item reports** — shoppers' out-of-place reports, with the item, the
  shopper's note, and Resolve / Dismiss / Show on map.
- **Any kind of building** — a map can be a store, warehouse, library, office,
  pharmacy or general facility. The words follow (racks in rows, stacks in
  aisles), and each kind starts from a template of its typical fixtures.
- **Shopify sync** — pull a Shopify catalogue in by SKU and keep stock in step:
  an order on Shopify takes the item off the count. Hourly re-sync, and
  webhook events as they happen. Credentials are sealed at rest.
- **Store organization** — invite employees by email with scoped roles:
  *Editor* (everything but billing/deletion), *Layout* (draw the map; catalog
  read-only), *Stock* (adjust stock, edit products — maps stay read-only),
  *Viewer* (read-only). Invite links work 48h and only for the invited email;
  the owner keeps billing & deletion and can change anyone's role later.
- **Move a store** — export it as one file (floors, map, catalogue, pins,
  stock and its images) and import it into another account. Every embedded
  image is verified before anything is written, and the photos it brings
  count against the importer's storage.

**For store owners** — Hanko sign-in
- Guided map editor with a **pick filter** — *Fixtures* selects shelves/walls/zones,
  *Products* selects and drags product pins without ever grabbing the floor or walls
- **Autosave history** — every minute of editing keeps a snapshot (max 20 per floor,
  auto-pruned); the History tab lists them as a changelog and restores any of them
  with one click
- Guided map editor: walls, shelves, aisles, zones, POIs
  - rectangles, polygons, polylines, points on a meter grid with snapping
  - move / resize / rotate (rotation handle, `R` key, or the panel's ° field),
    duplicate, undo–redo, keyboard shortcuts (`R`, `Del`, `Esc`)
  - **Shelf tool + starter template** — drag shelf rows on the grid, or start a new
    map from the blank-shelves template (walls, entrance, labelled aisle rows)
  - optional uploaded floor-plan image to trace over
  - debounced autosave — draw and it's saved
- Product catalogue with categories, prices, brands, SKUs
- Pin products to shelves; move them anytime
- **Shelf layout view** — tap a shelf on the public map (or “View shelf layout” in the
  editor) to see the actual front of the shelf: bays, levels, and each product's facing
  exactly where its map pin places it
- Publish toggle, public link, printable QR code
- Store profile: hours, address, phone, website, logo

**Product photos** — metered storage and the Photo plan
- Attach a photo to any product from the editor; shoppers see thumbnails in
  search results and the item sheet.
- Every account starts with **200 MB** of photo storage (about 1,000 product
  photos). The **Photo plan** — the only paid plan — is **$2 a month for
  10 GB**; cancelling runs to the end of the month paid for, then the account
  goes back to 200 MB, and nothing is deleted.
- Storage is metered by the bytes a product's original photo takes. Replacing
  a photo swaps the charge; removing a photo, a product or a whole store gives
  the space back.

**Stock**
- Built-in stock tracking: per-product levels, adjust/set counts, full movement log
- CSV interchange: paste-import products/stock, export `catalog.csv`
- CSV interchange: paste-import products and stock counts from any spreadsheet or
  system, and export the catalog any time (`catalog.csv`)
- CSV export (`/api/stores/:id/catalog.csv`) in a standard interchange format
- **StockTrack API** — an independent, key-based tracking API (`/api/v1`) any third party
  (POS, e-commerce, scripts, even another StoreMap store) can use to read and update stock

## Quick start (local)

Requirements: **Node.js** (CI runs 24) and npm.

```bash
# 1. install
npm install --prefix worker && npm install --prefix frontend

# 2. build the SPA — the Worker serves frontend/dist
npm --prefix frontend run build

# 3. run the Worker (the only engine) on http://localhost:8787
cd worker && npm run dev            # = wrangler dev --config ../wrangler.jsonc
```

`npx wrangler dev` from the repo root is the same thing; it uses a Wrangler
installed on the machine or fetches one, while `worker/` pins the version the
project is tested with. For hot-reloading UI work run the Vite dev server
beside it: `cd frontend && npm run dev` (port 5173, proxying `/api`,
`/uploads` and `/media` to 8787).

To put it online, `npm run deploy` from `worker/` builds the SPA and deploys
the Worker — see [docs/DEPLOY-CLOUDFLARE.md](docs/DEPLOY-CLOUDFLARE.md).

Sign-in is Hanko only — there is no built-in local login. Until a Hanko project
is connected (step 2 of "Deploying online" below) the login page says so; the
editor can still be tried without an account — on the homepage, **Edit a copy —
free** opens a demo map in the no-account sandbox.

The three homepage example stores — **Walmart Example** (`/s/walmart-example`,
a 96×62 m big-box plan), **Home Depot Example** (`/s/home-depot-example`) and
**Convenience Store Example** (`/s/convenience-store-example`, a 15.9×13.2 m
convenience-store plan). The Worker seeds them on every cold start (`SEED_DEMO`,
on by default; `"false"` turns it off), under demo accounts nobody can sign
in as.

Every shelf in them is one titled item group — a single map pin, with the items
living inside its planogram — and every catalogue item faces on a shelf (an item
with no facing would list as "out of stock" in a search). Every item carries a
photo, looked up from `scripts/demo-photos.json` (both scripts run from
`worker/`):

```bash
node scripts/fetch-demo-photos.mjs        # grocery items — Open Food Facts
node scripts/fetch-demo-photos-cc.mjs     # everything else — openly-licensed photos
```

Both are resumable and rate-limit aware (the sources
allow a few hundred look-ups a day), so running one again on a later day
upgrades the items still showing a generated packshot.

**The photos live in the database, not in the frontend.** The files sit in
`worker/demo-products/` (photo credits: the `ATTRIBUTION*.md` files there);
`npm run photos` in `worker/` loads them into the `media` table and products
reference them at `/media/<file>`. A present store is updated in place when its
photos change — it is never rebuilt for a photo — so product ids stay stable.
The Worker can't bundle the set, so load it into its database by hand:
`npm run photos` for `wrangler dev`, `npm run photos -- --remote` for a
deployment.

## Tests

Three suites guard the mapping functionality so it won't break:

**Worker** (Vitest — the server):

```bash
cd worker
npm run typecheck     # tsc --noEmit
npm run lint          # ESLint (flat config)
npm test              # 193 tests in 19 files
```

173 unit tests in 18 files run over a SQLite-backed D1 double
(`worker/test/helpers/d1.ts`), so the real SQL runs: crypto and sessions,
Hanko and Access token verification, element validation, CSV, the photo meter,
the Photo plan against a stand-in for Stripe, Shopify, the example specs — and
the routes themselves, called in process through the real Hono app
(`worker/test/helpers/api.ts`): who may do what, what each field accepts,
deleting and duplicating a store, the public search and its limit, the
transfer bundle. The
other 20 (`worker/test/integration/worker.test.ts`) run the **real Worker
runtime** through Wrangler's test harness (`worker/test/harness.ts`) — a local
D1, a local R2, the built SPA and real HTTP — so they need the SPA built first
(`npm --prefix frontend run build`).

**Frontend** (Vitest + Testing Library, jsdom):

```bash
cd frontend
npm run lint           # ESLint (flat config); react-hooks/exhaustive-deps is an error
npm test               # 484 tests in 37 files: coordinate transforms, hit-testing, resize/translate,
                       # shelf planogram computation, element parse/serialise,
                       # ShelfDetail component (bays, levels, facings, interactions),
                       # wayfinding (nav grid, A* around shelves, unreachable goals,
                       # routes ending in the aisle at the full clearance, trips),
                       # 3D projection, box/route mesh building, the shared overlay,
                       # the WebGL camera, the Account menu, the Photo plan dialog,
                       # the editor hooks (pins, autosave, side panel, product
                       # placement, planogram edits), the editor tour, types
```

`tsc` runs with `noUnusedLocals` and `noUnusedParameters`, so `npm run build`
also fails on a value that is declared and never used.

The mapping core is covered on both sides: element validation
(`worker/test/unit.test.ts`) rejects malformed geometry server-side, while
`geometry.test.ts` pins down the client-side transform/hit-test math that
drawing, selection and tapping rely on.

**End-to-end** (Playwright, boots the real Worker + built SPA):

```bash
cd e2e && npm ci && npx playwright install chromium && npm test
# 9 journeys: shopper search→route→2D/3D, multi-stop trips, OG meta,
# Hanko-only sign-in, signing out ends the session on the server, the 3D
# engine switch, buying the Photo plan against a Stripe stand-in, the plan
# without Stripe, editor draw→autosave→history snapshots
```

`npm test` there builds the SPA first; the suite needs the Worker's
dependencies too (`npm ci --prefix ../worker`). CI runs all three suites on
every push (`.github/workflows/ci.yml`): `frontend`, `worker` (builds the SPA
first, then typecheck + tests) and `e2e`.

## Deploying online

**Cloudflare Workers (recommended — free tier, ~20 min):** follow the ordered
runbook in [docs/DEPLOY-CLOUDFLARE.md](docs/DEPLOY-CLOUDFLARE.md) — deploy
(D1 + R2 + edge assets), then lock-down, sign-in, selling the Photo plan,
custom domain and rate limiting. The scale plan behind it lives in
[docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md).

StoreMap on your own hardware is a separate project: the `storemaplocal` branch
follows `eman101101/storemaplocal.git`.

### 1. Configure environment

Deploy config is `wrangler.jsonc` at the repo root (bindings, the hourly cron
and the plain vars); secrets are set with `npx wrangler secret put NAME` or in
the dashboard:

| Setting | Notes |
|---|---|
| `PUBLIC_BASE_URL` | Plain var. Your public HTTPS origin once it is fixed, e.g. `https://map.myshop.com`; empty = the request origin |
| `HANKO_API_URL` | Secret. The Hanko tenant URL (step 2) |
| `STRIPE_SECRET_KEY` · `STRIPE_PHOTO_PRICE_ID` · `STRIPE_WEBHOOK_SECRET` | Secrets. Sell the Photo plan (runbook, step 4b); unset, the plan is explained but not sold |
| `CREDENTIALS_KEY` | Optional secret. Seals stored Shopify tokens; generated for you when unset |

### 2. Hanko sign-in

1. Create a free project at [cloud.hanko.io](https://cloud.hanko.io) and set its **App URL**
   to `https://YOUR-DOMAIN` (exactly — the sign-in token's audience must match it)
2. Copy the project's **API URL** (`https://<tenant>.hanko.io`) into `HANKO_API_URL`

Passkeys and email passcodes work with no further setup. To offer Google / GitHub /
Microsoft sign-in too, add them as providers *inside* the Hanko console — no change here.

The hourly Shopify re-sync is part of the Worker's cron (`triggers.crons` in
`wrangler.jsonc`) and runs only for stores that are connected.

### 3. Run it

```bash
cd worker && npm run deploy   # builds the SPA, then `wrangler deploy`
```

The first request to the deployed Worker migrates the database and lays out
the example stores.

### Health check

`GET /api/health` → `{"ok":true,…}`.

## Security notes

- Sessions: one row per sign-in. The `st_session` cookie is an HMAC-signed
  (HS256) JWT carrying that row's id — `httpOnly`, `SameSite=Lax`, `Secure`,
  30-day expiry — and a request counts as signed in only while the row exists
  and has not expired, so logging out ends the session on the server
- Hanko sign-in: the widget's session JWT is verified server-side against the tenant's
  JWKS — RS256 signature, issuer (the tenant URL), audience (the App URL) and expiry —
  and only then exchanged for an app session. Unverified-email tokens are refused
- Item reports need a signed-in account, are capped per reporter per day,
  one open report per item per reporter, and the route is rate-limited
- Store-directory verification fetches an owner-supplied URL: http(s) only, the
  host resolved first and refused if it is private/loopback/link-local, every
  redirect hop re-checked, the body size-capped
- Shopify webhooks are verified by an HMAC over the raw request body
  (timing-safe); a re-serialised body can never verify. Access tokens are
  sealed with AES-256-GCM before they are stored
- Stripe webhooks are verified the same way (HMAC-SHA256 over the raw body,
  5-minute replay window), and the Photo plan's Price is checked against the
  advertised terms before anything is sold
- Every nested resource is ownership- and role-checked server-side
- Parameterized SQL only; uploads limited to PNG/JPEG/WebP ≤ 10 MB
  with magic-byte validation (the same gate applies to every image inside an
  imported store bundle); login endpoints rate-limited; standard hardening headers
- No built-in local login: the only ways in are Hanko and Cloudflare Access

## Project layout

```
wrangler.jsonc     the Worker's deploy config: D1 binding DB, R2 binding MEDIA,
                   the SPA's assets, vars, the hourly cron
worker/            the only engine — a Cloudflare Worker (Hono + D1 + R2)
  src/index.ts     entry point: middleware, route mounting, the hourly cron
  src/routes/      auth, stores, floors, catalog, public, uploads, stock,
                   data (CSV + StockTrack v1), features, members, webhooks
  src/photos.ts    the photo meter  ·  src/stripe.ts  the Photo plan
  src/session.ts   one row per sign-in  ·  src/transfer.ts  store export/import
  src/migrate.ts   migrations + first-boot bootstrap  ·  src/seed.ts  the example stores
  demo-products/   the example maps' photo files (loaded into the `media` table)
  test/            173 unit tests + 20 integration tests over the real runtime
  scripts/         demo-specs.mjs — the three example stores as specs
                   load-demo-catalog.mjs / load-demo-photos.mjs — load them
frontend/           React + TypeScript + Vite SPA
  src/App.tsx       routes, each page lazy-loaded behind an ErrorBoundary
  src/contexts.ts   the shared React contexts  ·  src/types.ts  rows, elements, meta
  src/components/   MapCanvas (SVG engine), Map3D (both 3D engines),
                    EditorPage (the editor's route: layout, tools, wiring),
                    ViewerPage, Dashboard…
  src/components/editor/
                    the editor's panels (element, floor, history, pins,
                    products, store) and its hooks (pins, autosave, side panel,
                    product placement, planogram edits, tour steps)
  src/lib/          geometry (2D transforms) · navgrid (A* wayfinding)
                    render3d — the classic 3D engine, one module per concern
                    (camera3d, sceneBuild, bsp, classicRenderer, overlay, labels,
                    faces, pickFixture) behind a short barrel
                    threeScene (three.js, on demand)
                    prefs (the per-device 2D/3D and renderer choice)
e2e/                Playwright journeys against the real Worker
docs/PLAN.md        the original design plan (a historical document)
docs/ARCHITECTURE.md deep technical reference — data model, API, both 3D engines,
                    camera/clip math, wayfinder, seeder, tests
docs/CODE_REFERENCE.md function-level documentation of the Worker and frontend files
docs/DEPLOY-CLOUDFLARE.md the deploy runbook — sign-in, the Photo plan, rollbacks
docs/INFRASTRUCTURE.md hosting & scale plan — 100K maps worldwide, backups,
                    employee roles, warehouses, offline maps, cost model
docs/PROJECT-REVIEW.md plain-language review of every system, its risks and a tracker
docs/QUIZ-HOW-IT-WORKS.md a quiz on how the project works, with an answer key
docs/IMPROVEMENTS.md  the prioritized improvement backlog — review of every page
                     and subsystem with impact/effort ratings
```

## API overview

| Area | Endpoints |
|---|---|
| Auth | `POST /api/auth/hanko` (exchange the Hanko session) · `GET /api/auth/me` (the user with their photo meter and plan, plus `providers`) · `POST /api/auth/logout` (the body `{ "everywhere": true }` ends every session of the account) |
| Photo plan | `POST /api/auth/plan/{checkout,confirm,cancel,resume}` · webhook `POST /api/webhooks/stripe` — HMAC-verified |
| Stores | `GET /api/stores/mine` · `POST /api/stores` · `PATCH/DELETE /api/stores/:id` · `GET /api/stores/:id/full` · `POST /api/stores/:id/duplicate` |
| Store transfer (owner) | `GET /api/stores/:id/export` (a bundle with its images embedded) · `POST /api/stores/import` (restores one as a new draft store) |
| Floors & map | `POST /api/stores/:id/floors` · `PATCH/DELETE /api/floors/:id` · `PUT /api/floors/:id/elements` (bulk autosave) · `GET /api/floors/:id/snapshots[/:id]` (autosave history) |
| Catalog | `POST /api/stores/:id/{categories,products}` · `PATCH/DELETE /api/{categories,products}/:id` · `POST /api/products/:id/locations` · `DELETE /api/locations/:id` |
| Product images (owner) | `POST/DELETE /api/products/:id/image` (raw bytes; metered against the account's photo storage — 402 when it is full) · `POST/DELETE /api/products/:id/image-crop` (free, but needs an original) |
| Team (owner) | `GET /api/stores/:id/members` · `POST /api/stores/:id/members/invite` · `PATCH/DELETE /api/stores/:id/members/:userId` · `GET /api/invitations/:token` · `POST /api/invitations/:token/accept` |
| Public | `GET /api/public/stores?q=` or `?lat=&lng=&radius=` · `GET /api/public/geocode?q=` · `GET /api/public/stores/:slug` · `GET /api/public/stores/:slug/search?q=` · `POST /api/public/stores/:slug/search/events` (analytics beacon) · `POST /api/public/stores/:slug/reports` (signed in) |
| Analytics (owner) | `GET /api/stores/:id/analytics/search?days=` |
| Item reports (owner) | `GET /api/stores/:id/reports` · `PATCH /api/reports/:id` |
| Directory (owner) | `POST /api/stores/:id/verify/token` · `POST /api/stores/:id/verify` · `DELETE /api/stores/:id/directory` |
| Shopify (owner) | `GET/POST/DELETE /api/stores/:id/integrations/shopify` · `POST /api/stores/:id/integrations/shopify/sync` |
| Shopify (webhook) | `POST /api/webhooks/shopify` — HMAC-verified |
| Media | `POST /api/uploads?store=<id>` (raw image bytes) · served at `/uploads/*` |
| Demo photos | `GET /media/<file>` — the example maps' product photos, kept in the database |
| Stock (owner) | `GET /api/stores/:id/stock` · `POST /api/stores/:id/stock/{adjust,set}` · `GET/POST /api/stores/:id/keys` · `DELETE /api/stores/keys/:keyId` |
| CSV (owner) | `POST /api/stores/:id/integrations/csv` · `GET /api/stores/:id/catalog.csv` |
| StockTrack v1 (API key) | `GET /api/v1/store` · `GET /api/v1/products` · `GET /api/v1/stock` · `POST /api/v1/products` · `POST /api/v1/stock/{adjust,set}` · `GET /api/v1/map` |

### StockTrack v1 — independent tracking API

Any external system can integrate with just an API key (create one under
**Stock → Independent tracking API** in the dashboard):

```bash
# read stock
curl -H "Authorization: Bearer skm_…" https://your-host/api/v1/stock

# report a sale from any POS / system (also accepts X-API-Key)
curl -X POST -H "Authorization: Bearer skm_…" -H "Content-Type: application/json" \
  -d '{"sku":"MILK-2","delta":-1,"source":"my-pos"}' \
  https://your-host/api/v1/stock/adjust

# upsert products + stock in one call (matched by sku, then barcode, then name)
curl -X POST -H "X-API-Key: skm_…" -H "Content-Type: application/json" \
  -d '{"name":"Oat Milk 1L","sku":"OAT-1L","price":2.5,"quantity":14}' \
  https://your-host/api/v1/products
```

