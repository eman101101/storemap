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
        │  Node.js + Express                        │
        │  · Hanko sign-in (RS256 JWT, verified)    │
        │  · REST API  · SQLite  · static SPA       │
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
- **3D fly-through on demand** — selecting a product draws the walking route
  (A* on a 0.25 m nav grid built from the floor's shelves and walls, with a 0.3 m
  shopper clearance, kept exactly on every segment — the route ends in the aisle
  in front of the shelf, never on it) straight away and resets the camera to the store's original
  angle; one tap on the **✈ Fly the route** button in the top bar sends the camera
  on an overhead drone flight down the path to the item, holding one constant
  angle from takeoff to arrival. Skip button included; touching the map takes
  manual control anytime. Toggling 2D↔3D keeps your 3D angle.
- **Route overlay everywhere** — the orange route + distance/walk-time badge
  stays on screen in both 3D and the classic 2D SVG view.
- **Lightweight 3D engine** — hand-rolled Canvas-2D projection + painter's
  algorithm with near-plane polygon clipping (geometry straddling the camera
  renders correctly instead of vanishing). Shelves look stocked: every pinned
  product draws a colored facing block on its shelf face. No WebGL, no three.js,
  a few KB of code, smooth on low-end devices.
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

**Product photos** (paid plan · included in local mode)
- Attach a photo to any product from the editor; shoppers see thumbnails in
  search results and the item sheet.
- Included with **local mode** (self-hosted: `SELF_HOSTED=true`); on hosted
  instances it requires the store's plan to be `pro`.

**Stock**
- Built-in stock tracking: per-product levels, adjust/set counts, full movement log
- CSV interchange: paste-import products/stock, export `catalog.csv`
- CSV interchange: paste-import products and stock counts from any spreadsheet or
  system, and export the catalog any time (`catalog.csv`)
- CSV export (`/api/stores/:id/catalog.csv`) in a standard interchange format
- **StockTrack API** — an independent, key-based tracking API (`/api/v1`) any third party
  (POS, e-commerce, scripts, even another StoreMap store) can use to read and update stock

## Quick start (local)

Requirements: **Node.js ≥ 22.5** (uses the built-in `node:sqlite`).

```bash
# 1. backend
cd backend
npm install
npm run dev            # serves API + frontend on http://localhost:8787

# 2. frontend (only needed while developing the UI)
cd ../frontend
npm install
npm run dev            # Vite dev server on http://localhost:5173, proxies to 8787
```

For production use, build the SPA and let the backend serve it:

```bash
cd frontend && npm run build   # outputs frontend/dist
cd ../backend && npm start     # single origin on :8787
```

Without a Hanko project connected, the login page offers a **local demo login**
(`ENABLE_DEV_LOGIN`, on by default outside production) so you can try everything
immediately — including a one-click **"Open the demo maps"** button that signs you
straight into the seeded demo stores, no form needed.

The three homepage example stores — **Walmart Example** (`/s/walmart-example`,
a 96×62 m big-box plan), **Home Depot Example** (`/s/home-depot-example`) and
**Convenience Store Example** (`/s/convenience-store-example`, a 15.9×13.2 m
convenience-store plan). A self-hosted
instance seeds them on first boot; by hand:

```bash
cd backend && node scripts/seed-demo.mjs                  # idempotent
node scripts/seed-demo.mjs --reset-home-depot-example     # rebuild just one
```

Every shelf in them is one titled item group — a single map pin, with the items
living inside its planogram — and every catalogue item faces on a shelf (an item
with no facing would list as "out of stock" in a search). Every item carries a
photo, looked up from `scripts/demo-photos.json`:

```bash
node scripts/fetch-demo-photos.mjs        # grocery items — Open Food Facts
node scripts/fetch-demo-photos-cc.mjs     # everything else — openly-licensed photos
```

Both are resumable and rate-limit aware (the sources allow a few hundred look-ups
a day), so running one again on a later day upgrades the items still showing a
generated packshot.

**The photos live in the database, not in the frontend.** The files sit in
`backend/demo-products/` (photo credits: the `ATTRIBUTION*.md` files there); the
seeder copies them into the `media` table and products reference them at
`/media/<file>`. A present store is updated in place when its photos change —
it is never rebuilt for a photo — so product ids stay stable. The Cloudflare
Worker can't bundle the set, so load it into its database by hand:
`cd worker && npm run photos` for `wrangler dev`, `-- --remote` for a deployment.

## Tests

A full test suite guards the mapping functionality so it won't break:

**Backend** (`node:test`, boots the real Express app + throwaway SQLite):

```bash
cd backend
npm test               # 67 tests: API integration (auth, ownership, CRUD, search, uploads)
                       # + stock tracking, API keys & the v1 API, adapter normalisation,
                       # CSV parser/round-trips, element validation units,
                       # the example maps (every item stocked, photos in the database,
                       # in-place upgrades) and the /media route
npm run smoke          # boots the real server and walks the whole user journey
```

**Worker** (Vitest, the Cloudflare port):

```bash
cd worker
npm run typecheck     # tsc over the Worker
npm test              # 48 tests: crypto, sessions, validation, CSV …, the stored
                       # photos, the example specs — and that they describe the
                       # same maps as backend/scripts/demo-specs.mjs
```

**Frontend** (Vitest + Testing Library, jsdom):

```bash
cd frontend
npm test               # 222 tests: coordinate transforms, hit-testing, resize/translate,
                       # shelf planogram computation, element parse/serialise,
                       # ShelfDetail component (bays, levels, facings, interactions),
                       # wayfinding (nav grid, A* around shelves, unreachable goals,
                       # routes ending in the aisle at the full clearance, trips),
                       # 3D projection, box/route mesh building, the Account menu
```

The mapping core is covered on both sides: element validation (`test/validate.test.mjs`)
rejects malformed geometry server-side, while `geometry.test.ts` pins down the client-side
transform/hit-test math that drawing, selection and tapping rely on.

**End-to-end** (Playwright, boots the real server + built SPA):

```bash
cd e2e && npm ci && npx playwright install chromium && npm test
# 4 journeys: shopper search→route→2D/3D, multi-stop trips, OG meta, editor
# draw→autosave→history snapshots
```
CI runs all three suites on every push (`.github/workflows/ci.yml`).

## Self-hosting (free)

Run your own instance at $0: on your own computer (Node 24+, a free tunnel for a
public URL) or one-click on Cloudflare Workers (D1 database + R2 media, free
tier, persistent). The current guide — rendered in-app at **/self-host** — lives
on the [`storemaplocal` repo](https://github.com/eman101101/storemaplocal),
along with sign-in options (demo login, Hanko, Cloudflare Access).

## Deploying online

**Cloudflare Workers (recommended — free tier, ~20 min):** follow the ordered
runbook in [docs/DEPLOY-CLOUDFLARE.md](docs/DEPLOY-CLOUDFLARE.md) — one-click
deploy (D1 + R2 + edge assets provisioned automatically), then lock-down,
sign-in, custom domain and rate limiting.

**Fly.io alternative (Stage 0, ~15 min):** follow
[docs/DEPLOY.md](docs/DEPLOY.md) — Fly.io + Cloudflare (free CDN) + R2 media and
backups, ≈$6–8/month at launch. The scale plan behind it lives in
[docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md).

### 1. Configure environment

Copy [.env.example](.env.example) and set at minimum:

| Variable | Notes |
|---|---|
| `PUBLIC_BASE_URL` | Your public HTTPS origin, e.g. `https://map.myshop.com` |
| `SESSION_SECRET` | Long random string (generator command in the example file) |
| `NODE_ENV` | `production` |

### 2. Hanko sign-in

1. Create a free project at [cloud.hanko.io](https://cloud.hanko.io) and set its **App URL**
   to `https://YOUR-DOMAIN` (exactly — the sign-in token's audience must match it)
2. Copy the project's **API URL** (`https://<tenant>.hanko.io`) into `HANKO_API_URL`

Passkeys and email passcodes work with no further setup. To offer Google / GitHub /
Microsoft sign-in too, add them as providers *inside* the Hanko console — no change here.

Optional, instance-wide (see `.env.example`): `TURNSTILE_SITE_KEY` /
`TURNSTILE_SECRET_KEY` (the bot check on item reports — without them reports
need a signed-in account only), `CREDENTIALS_KEY` (seals stored Shopify tokens;
generated for you when unset) and `SHOPIFY_SYNC_CRON=true` (hourly Shopify
re-sync on a Node self-host).

### 3. Run it

**Docker (recommended):**

```bash
export PUBLIC_BASE_URL=https://map.myshop.com
export SESSION_SECRET=$(node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))")
# …plus HANKO_API_URL from step 2 (or use an env file)
docker compose up -d --build
```

SQLite lives on the `storemap-data` volume (`/data`), together with uploaded floor-plan
images — back that volume up and you're done.

**Any Node host** (Fly.io, Render, Railway, a VPS with systemd, …):

```bash
cd frontend && npm ci && npm run build
cd ../backend && npm ci --omit=dev
NODE_ENV=production PUBLIC_BASE_URL=https://… SESSION_SECRET=… node src/index.js
```

Point a TLS-terminating proxy (Caddy/Nginx/your platform) at the port and set
`TRUST_PROXY=true`.

### Local mode & one-click deploy (self-hosting)

Run your own instance and every paid-tier feature — product photos — is
included:

1. Deploy this repo to any Node/Docker host (Railway reads `railway.json`;
   Fly uses `fly.toml`; `docker compose up` works locally).
2. Set `SELF_HOSTED=true` (plus `SESSION_SECRET`, `PUBLIC_BASE_URL`,
   `TRUST_PROXY=true` behind a proxy) and mount `/data`.
3. First boot with an empty database seeds the demo maps automatically
   (`SEED_DEMO=false` to skip). Sign in via **Open the demo maps** and edit.

Step-by-step tutorials for Railway, Fly, Render and a VPS + Cloudflare
tunnel: [docs/TUTORIAL-SELF-HOST.md](docs/TUTORIAL-SELF-HOST.md).
Railway specifics: [docs/HOSTING-RAILWAY.md](docs/HOSTING-RAILWAY.md).

### Health check

`GET /api/health` → `{"ok":true,…}` (used by the Docker HEALTHCHECK).

## Security notes

- Sessions: HMAC-signed, `httpOnly`, `SameSite=Lax`, `Secure` in production; 30-day expiry
- Hanko sign-in: the widget's session JWT is verified server-side against the tenant's
  JWKS — RS256 signature, issuer (the tenant URL), audience (the App URL) and expiry —
  and only then exchanged for an app session. Unverified-email tokens are refused
- Item reports need a signed-in account, are capped per reporter per day,
  one open report per item per reporter, and — when Cloudflare Turnstile is
  configured — a bot-check token verified server-side
- Store-directory verification fetches an owner-supplied URL: http(s) only, the
  host resolved first and refused if it is private/loopback/link-local, every
  redirect hop re-checked, the body size-capped
- Shopify webhooks are verified by an HMAC over the raw request body
  (timing-safe); a re-serialised body can never verify. Access tokens are
  sealed with AES-256-GCM before they are stored
- Every nested resource is ownership-checked server-side
- Parameterized SQL only; JSON body limit 2 MB; uploads limited to PNG/JPEG/WebP ≤ 10 MB
  with magic-byte validation; login endpoints rate-limited; standard hardening headers
- Never run with `ENABLE_DEV_LOGIN=true` in production

## Project layout

```
backend/            Express API + auth + SQLite (zero native deps)
  src/app.js        app factory  ·  src/index.js  bootstrap
  src/auth/         sessions, Hanko JWT verification
  src/routes/       stores, floors/elements, catalog, public, uploads
  src/lib/media.js  the example maps' product photos, kept in the `media` table
  demo-products/    those photo files (copied into the database by the seeder)
  test/             API integration tests + smoke test
  scripts/          demo-specs.mjs — the three example stores as specs
                    seed-demo.mjs — seeds them (layout, stock, photos)
frontend/           React + TypeScript + Vite SPA
  src/components/   MapCanvas (SVG engine), Map3D (canvas 3D engine),
                    EditorPage, ViewerPage, Dashboard…
  src/lib/          geometry (2D transforms) · navgrid (A* wayfinding)
                    render3d (projection + painter's algorithm)
docs/PLAN.md        architecture & design decisions
docs/ARCHITECTURE.md deep technical reference — data model, API, both map engines,
                    camera/clip math, wayfinder, seeder, tests
docs/INFRASTRUCTURE.md hosting & scale plan — 100K maps worldwide, backups,
                    employee roles, warehouses, offline maps, cost model
docs/MOBILE-APPS.md  iOS + Android plan — Capacitor shells over this SPA,
                    barcode scan-to-route, push, store compliance
docs/CODE_REFERENCE.md function-level documentation of every backend/frontend file
docs/IMPROVEMENTS.md  the prioritized improvement backlog — review of every page
                     and subsystem with impact/effort ratings
```

## API overview

| Area | Endpoints |
|---|---|
| Auth | `POST /api/auth/hanko` (exchange the Hanko session) · `POST /api/auth/dev-login` · `GET /api/auth/me` · `POST /api/auth/logout` |
| Stores | `GET /api/stores/mine` · `POST /api/stores` · `PATCH/DELETE /api/stores/:id` · `GET /api/stores/:id/full` |
| Floors & map | `POST /api/stores/:id/floors` · `PATCH/DELETE /api/floors/:id` · `PUT /api/floors/:id/elements` (bulk autosave) · `GET /api/floors/:id/snapshots[/:id]` (autosave history) |
| Catalog | `POST /api/stores/:id/{categories,products}` · `PATCH/DELETE /api/{categories,products}/:id` · `POST /api/products/:id/locations` · `DELETE /api/locations/:id` |
| Public | `GET /api/public/stores?q=` or `?lat=&lng=&radius=` · `GET /api/public/geocode?q=` · `GET /api/public/stores/:slug` · `GET /api/public/stores/:slug/search?q=` · `POST /api/public/stores/:slug/search/events` (analytics beacon) · `POST /api/public/stores/:slug/reports` (signed in) |
| Analytics (owner) | `GET /api/stores/:id/analytics/search?days=` |
| Item reports (owner) | `GET /api/stores/:id/reports` · `PATCH /api/reports/:id` |
| Directory (owner) | `POST /api/stores/:id/verify/token` · `POST /api/stores/:id/verify` · `DELETE /api/stores/:id/directory` |
| Shopify (owner) | `GET/POST/DELETE /api/stores/:id/integrations/shopify` · `POST /api/stores/:id/integrations/shopify/sync` |
| Shopify (webhook) | `POST /api/webhooks/shopify` — HMAC-verified |
| Media | `POST /api/uploads` (raw image bytes) · served at `/uploads/*` |
| Demo photos | `GET /media/<file>` — the example maps' product photos, kept in the database |
| Stock (owner) | `GET /api/stores/:id/stock` · `POST /api/stores/:id/stock/{adjust,set}` · `GET/POST /api/stores/:id/keys` · `DELETE /api/stores/keys/:keyId` |
| CSV (owner) | `POST /api/stores/:id/integrations/csv` · `GET /api/stores/:id/catalog.csv` |
| Product images (owner) | `POST /api/products/:id/image` (raw bytes; paid plan or local mode) · `DELETE /api/products/:id/image` |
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

