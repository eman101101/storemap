# StoreMap — Project Review & Progress Tracker

**As of** 2026-12-04 · **last commit** `a406dd9` · **live on item.place** `4f14bb8`
(shopifyuberadd) — four commits, this round's work among them, are waiting to deploy

This is a plain-language review of every system in the project, the open risks in priority
order, and a tracker of what is built, committed, live or still open. Read §1–2 for the
five-minute picture, §5 when you decide what to fix next, and §6 when you are about to
ship something. To learn the systems by testing yourself, use the companion
[quiz](QUIZ-HOW-IT-WORKS.md). For reference-level detail go to
[ARCHITECTURE.md](ARCHITECTURE.md) and [CODE_REFERENCE.md](CODE_REFERENCE.md). The ranked
list of what is not built yet is in [IMPROVEMENTS.md](IMPROVEMENTS.md). §7 is the change log.

---

## 1. The picture in five minutes

**What the product is.** An owner draws a map of their building — shelves, walls, zones,
entrances — and pins products to shelves. Shoppers open a link or scan a QR code, search
for an item, get a walking route on a 2D or 3D map, and see a shelf planogram showing
exactly where it sits. It works for any building type (store, warehouse, library, office,
pharmacy, facility) because the wording adapts to the kind of place.

| | |
|---|---|
| Code | `frontend/` React + Vite — 91 TypeScript files, ~26.9k lines including tests · `worker/` Hono + D1 — 41 source files, ~7.9k lines, plus 16 test files · `e2e/` Playwright |
| Tests (2026-12-04) | worker **134/134** in 14 files (115 unit, 19 on the real runtime) + types clean · frontend **403/403** in 30 files + types clean · e2e **9 journeys** |
| Production | Cloudflare Worker `storemap` + D1 + R2 — the only server. Hanko sign-in **on** |
| Deployed | `4f14bb8` — the six-feature build (shop-a-list, search analytics, item reports, store directory, any-building vocabulary, Shopify) |
| Not deployed | `95d6cec` (the 13-item batch, the seeder ownership guard) · `03a3472` (the bot check removed) · `d6c9321` (one engine) · `a406dd9` (the Photo plan, per-session sign-in rows, the photo meter, validated bundle import, the WebGL engine, the R13 fix) |

How "what is live" was determined (checked 2026-12-04): the live `/api/auth/me` still
answers with the old provider list — no `stripe` field, so it is not `95d6cec`, and no
`photoPlan`, so it is not this round. A Worker deploy ships code and site together, so the
whole live deployment is `4f14bb8`.

**What needs your attention, in order**

1. **Production is behind, and the missing commit fixes a live data-loss bug.** On every
   cold start the deployed demo seeder deletes any store whose slug is on its retired
   list, without checking who owns it (§5, R1).
2. **The deploy is not a quiet one.** It ends every existing sign-in, once (sessions are
   rows now), and from then on product photos are metered (§5, R14, R15).
3. **The Photo plan is built but not sold until Stripe is set up**: three secrets and a
   webhook endpoint. The Worker refuses to sell unless the Price is exactly $2.00 USD a
   month (§5, R16).
4. **The WebGL engine is on by default wherever WebGL2 exists**, on the strength of
   measurements taken with software GL (§5, R17).
5. **The mobile rotate screen has never run on a real phone** (R5).
6. Everything else that is not built yet is ranked in
   [IMPROVEMENTS.md](IMPROVEMENTS.md).

---

## 2. How the pieces fit

```
                 browser — one React build (2D map, 3D map with two engines, routing, planograms)
                   │  /api/*  JSON          /uploads  floor plans, logos, product photos   /media  demo photos
                   │
             Cloudflare Worker — worker/  Hono + D1 + R2 + the built SPA     ← the only server; item.place
```

Three rules explain most of the project:

- **One engine.** `worker/` is the only server. A server change is made once, with one
  test, and it is what runs in production. The question "should a second server be kept
  in step by hand?" is closed: no. Running StoreMap on your own machine is a separate
  project and is not part of this repository.
- **The browser does the heavy lifting.** The Worker stores and guards data. The 2D map
  (SVG), the 3D view (two engines: a Canvas2D software renderer, and three.js on WebGL),
  walking routes (A*), planograms and most searches are computed in the browser from one
  store payload.
- **Everything is in metres**, with the origin at the floor's top-left corner and y
  increasing downward, in the database, the API, both maps and the router.

**A shopper's request, end to end.** `/s/<slug>` loads the app shell (the Worker injects
the store's title and social tags first). The app fetches the store's public payload,
`/api/public/stores/<slug>`, which is built to be cached at the edge for five minutes and
purged the moment the store is edited. From there the browser draws the map and answers
searches and routes without going
back to the server, except in large "catalogue" stores, where search and shelf planograms
are served by the API.

---

## 3. System by system

Status legend: ✅ live and solid · 🟢 built and tested, waiting to deploy · 🟡 works, with an
open caveat · 🔴 needs action

### 3.1 Sign-in and sessions ✅ sign-in · 🟢 sessions: waiting to deploy

**What it does.** One sign-in method: Hanko (passkeys, email passcodes, social sign-in).
On the Worker, Cloudflare Access is an alternative. There is no built-in local login — the
dev and demo logins, and the optional bot check, were removed this round.

**How it works**

- The Hanko widget writes its own session token into a cookie. The browser hands that
  token to `POST /api/auth/hanko`; the Worker verifies the signature against the tenant's
  published keys, insists on a verified email, creates or updates the `users` row, and
  signs the visitor in.
- **One sign-in, one row.** `issueSessionToken` (in `worker/src/session.ts`) inserts a
  row in `sessions` and returns a signed token whose claims are the user id, that row's
  id (`sid`), an issue time and an expiry 30 days out. The token is the app cookie
  (`st_session`): `HttpOnly`, `SameSite=Lax`, `Secure`.
- **A request is signed in only while the row exists.** `currentUser` checks the
  signature, then joins the `sessions` row to its user — no row, no user.
- **Signing out deletes the row.** `POST /api/auth/logout` ends this device's session;
  with `{ "everywhere": true }` it ends every session of the account. In the UI: Account →
  **Sign out**, and Settings → **Sign out on every device**. The hourly cron drops rows
  that have expired (`pruneSessions`).
- The Worker generates its signing secret on first boot and keeps it in D1, so sessions
  survive across instances. `SESSION_SECRET` is optional and used only for a fresh
  database.
- Without a Hanko project the login page says sign-in isn't configured, and the no-account
  sandbox (`/try/…`) is the only way to try the editor. The tests never use a login page:
  `signIn()` in `worker/test/harness.ts` creates a user, inserts a session row and signs
  the same cookie the Worker sets.
- The seeded example stores belong to built-in demo accounts (`@storemap.demo`). Nobody can
  sign in as those, so a demo store is edited through its spec or after its owner is
  reassigned.

**Watch-outs.** Tokens issued before this change carry no `sid`, so everyone signs in again
once after the deploy (R14). Rate limits are kept per Worker instance, so they throttle
bursts rather than enforce a global quota.

### 3.2 Teams and roles ✅

An owner invites people by email. The invitation link works for 48 hours and only for the
invited address; the person signs in, accepts, and a role is then enforced on every route.
Five roles: **owner** and **manager** (map and catalogue), **layout** (map only), **stock**
(catalogue only), **viewer** (read only). Ownership is always checked by walking up to the
store, so a guessed id reaches nothing.

### 3.3 The editor (2D map) ✅ core · 🟢 latest changes in `95d6cec`

**What it does.** The owner's workspace at `/dashboard/stores/<id>`: draw shelves, walls,
aisles, zones, entrances and points of interest; pin products; edit the catalogue; manage
the store; roll back through history.

**How it works**

- The map is an SVG drawn on demand — no animation loop, so an idle editor does no work.
  Dragging, resizing and rotating work through handles; items snap to a 0.25 m grid and
  butt against neighbouring shelves.
- Autosave replaces a floor's elements wholesale, in atomic batches. Because each save
  re-sends the whole floor, a save that fails half-way is healed by the next one. History
  keeps throttled snapshots (at most one a minute, twenty kept) that can be restored after
  a confirmation.
- The side panel has four tabs: Map, Items, Store, History. Analytics and Reports live
  inside Store (`95d6cec`).
- A nine-step tour spotlights real controls, and a glossary explains every label. Each tour
  step undoes what it changed when you leave it.
- `/try/<slug>` is a sandbox that needs no account: the whole store lives in memory and
  can be exported as a bundle.

**What `95d6cec` changes here.** The product tool is always "Add item group"; the lock
button is "Lock"; hints no longer mention arrow keys and say "lock items or drag empty
space to pan"; a pin's Length goes up to 40 m in 2D and in 3D (height stays 3 m); tour step
4 opens the panel on the Items tab and highlights the handle; the dashboard's store cards
no longer duplicate the shopper-view and export buttons that the editor already has.

### 3.4 The 3D view ✅ classic engine · 🟢 WebGL engine and the drag fix: waiting to deploy

**What it does.** A walk-around 3D view of the same floor, with stocked shelves and a
route ribbon. The camera flight along the route is written but switched off for now
(`FLY_ENABLED` in `frontend/src/components/ViewerPage.tsx`).

**Two engines draw the same picture**

- **Classic** (`frontend/src/lib/render3d.ts`): a software renderer written for this
  project — about 1,700 lines on Canvas 2D, with no WebGL and no 3D library. The camera
  orbits a target point on the floor using yaw, pitch and distance. Faces are depth-ordered
  once per data change with a BSP tree, so each frame only projects, clips and draws
  polygons.
- **WebGL** (`frontend/src/lib/threeScene.ts`): three.js draws the very same faces as
  merged meshes, and the depth buffer takes the place of the BSP. It is loaded on demand,
  as a lazy chunk (≈530 KB, 134 KB gzipped), and only when a 3D view opens with WebGL
  chosen.
- **One overlay for both.** Labels, markers and hit positions come from `drawOverlay` in
  `render3d.ts`. With WebGL, the raster is drawn on a canvas of its own (`.map3d-gl`) and
  the overlay on a transparent Canvas2D above it, so taps, hover cards and labels behave
  the same in either.
- **Who uses which.** The shopper's 3D view follows a per-device preference
  (`getEnginePref` in `frontend/src/lib/prefs.ts`; WebGL unless this device chose
  otherwise). The switch is on the map, above the zoom buttons, and in Settings → "3D
  renderer". The editor and the home-page carousel always use the classic engine.
- **Fallback.** No WebGL2, or a lost context, hands the map back to the classic engine
  (`onEngineUnavailable`), and that device stays on classic from then on.

**Dragging is cheap again (R13).** Every camera move used to re-run React and recompute
each pin's shelf anchor: the shopper page passed a fresh `elements.filter(...)` to the map
on each render, which rebuilt the whole scene and its BSP on each move. Now `floorEls` is
memoised in `ViewerPage.tsx`, pin anchors are memoised (`pins3d` in
`frontend/src/components/Map3D.tsx`), the stocking is a layer of its own
(`stockFacesList`), and camera moves go through `moveCam` — noted at once, drawn on the
next frame, at most one WebGL frame per screen refresh (`requestDraw`).

**Measured** on 2026-12-04, on an M-series Mac in headless Chromium (software GL): JS
main-thread time per pointer move, on Walmart / Home Depot / Convenience Store.

| | WebGL | classic |
|---|---|---|
| before the fix (6× CPU slowdown) | — | about 200–300 / 200–300 / 85 ms |
| unthrottled, after | 0.4 / 0.5 / 1.0 ms | 4.1 / 5.3 / 1.6 ms |
| 6× CPU slowdown, after | 2.2 / 2.5 / 3.5 ms | 24.8 / 33.9 / 9.4 ms |

React render and commit is 0.2–0.6 ms per move on both engines. Take the numbers as
indicative only: the GL was software-rendered, so real frame rates on a phone are still to
be measured (R17). Visually both engines draw the same picture; WebGL's edge antialiasing
is a little harsher (hairline gaps between facings show as crisper one-pixel seams).

### 3.5 Products, pins and item groups ✅ · 🟢 `imgRot` and 40 m in `95d6cec`

**What it does.** Categories → products → pins. A pin is one row saying "this product is
here": a floor, an x and y, a rotation, and a `meta` JSON block.

**How it works**

- `meta` carries everything the planogram needs: which shelf (`shelfId`) and row
  (`shelf_level`), the facing width (`w`), the size on the map (`pinW`, `pinH`), and which
  group the pin belongs to.
- **Item groups** keep the map readable: a run of facings shares one visible titled pin
  (`groupPin`); the individual facings are marked `groupOnly`, so they appear on the
  planogram but not as pins on the map.
- Two different rotations, a recurring source of confusion: `rot` is the pin's own rotation
  on the map; `imgRot` is the quarter-turn of the product photo on the planogram
  (0/90/180/270).

### 3.6 Planograms ✅ · 🟢 photo frame, rotation and row fit in `95d6cec`

**What it does.** A front elevation of one shelf — bays and rows — with each product's
facing where its pin puts it. Three view modes: a schematic diagram, photo plus name, and
image tiles where the photo is the facing. The owner picks a default per shelf; shoppers can
switch for their session.

**How it works.** The planogram is computed in the browser from the shelf's pins: the row
comes from `shelf_level`, the position along the shelf from where the pin sits on the
shelf run, the width from `w`.
The shopper's view closes gaps between facings; the editor shows true positions. Large
catalogue stores get a shelf "window" from the API instead.

**What `95d6cec` changes.** Each photo keeps its own proportions, stands on the shelf board,
and has its border drawn around the image itself. A Rotate button turns a selected photo a
quarter at a time, and the turn survives moving the pin. A row of facings wider than the
shelf is scaled down together instead of piling up.

### 3.7 Routes and trips ✅

**What it does.** From the entrance to the item, as a line on the map with a distance and a
walking time. Several items become one trip with numbered stops.

**How it works**

- The floor is rasterised into 0.25 m cells. A cell is blocked within 0.3 m of any wall or
  shelf — about half a shopper's shoulder width.
- The start is the entrance nearest the goal (falling back to an exit, then the middle of
  the front edge). An 8-direction A* finds the path; the goal snaps to the nearest open
  cell because pins sit inside shelf footprints.
- A string-pulling step removes every waypoint that can be skipped in a straight line, so a
  route is typically 3–7 points.
- Walking time assumes 80 m a minute.
- A trip visits stops in nearest-next order and routes each leg in full, ending each leg in
  the aisle in front of the stop so the legs join into one line.

**Shop-a-list** (`?list=` on a shopper link, live since `4f14bb8`). A list of up to 60
entries — product ids or exact names — is resolved when the link opens and every item found
is added to the trip; the ones not found are listed. An owner can build the link from
picked products, and a shopper can paste a list (from a receipt or an order confirmation).

**Watch-outs.** Routing is single-floor; a multi-floor store shows a route per floor.

### 3.8 Search ✅

Search runs in the browser for most stores. When the public payload omits the full product
list (catalogue stores), it goes to the server, which uses a SQLite full-text index
(`products_fts`) that matches word prefixes and stays in sync through triggers. SKU and
barcode match too.

### 3.9 Search analytics ✅

Most searches never reach a server, so the browser sends a small report after a search
settles and when a result is clicked. The server stores the query text, the hit count and
the clicked product — no IP address, no user — and the owner sees top searches, daily
counts, click-through, and the valuable list: **searched for and not in the store**, each
one a click away from "Add as item".

### 3.10 Item reports ✅ · 🟢 bot check removed

A signed-in shopper can report a product as misplaced. One open report per product per
reporter, at most 20 a day each, and the route is rate-limited. The owner resolves or
dismisses, and can jump to the product on the map. A signed-in account is the only gate:
the optional bot check was removed this round.

### 3.11 Store directory and verification ✅

Owners opt a store into the public directory at `/stores`. To prove they own the business
they publish a token on their own website — a `<meta name="storemap-verify">` tag or a DNS
TXT record — and the server fetches the site and checks it. The fetch refuses private and
loopback addresses. Addresses are geocoded on the server, so shoppers can find verified
stores near them, nearest first. The example stores are listed in the live directory.

### 3.12 Any-building vocabulary and templates ✅

A store has a `kind` — store, warehouse, library, office, pharmacy or facility. The kind
changes the words the editor and viewer use (shelf / rack / stack, aisle / row / corridor)
without touching the engine, and new stores can start from a building template.

### 3.13 Photos and the storage meter 🟢 built, waiting to deploy

**How it works**

- Floor plans and logos go through `/api/uploads`; product photos through the product
  image endpoints. Both check that the bytes really are the image type claimed, store them
  under a random name in R2, and serve them with year-long caching.
- The example stores' photos are different: they are kept inside the database and served
  from `/media/…`.
- **Every account has a photo allowance: 200 MB (209,715,200 bytes), about 1,000 photos.**
  The Photo plan raises it to 10 GB (§3.14).
- **The meter is a ledger** (`worker/src/photos.ts`). The used bytes live on the account
  (`users.photo_bytes_used`); each product records how big its original photo is
  (`image_bytes`) and which account paid for it (`image_paid_by`). An upload charges its
  bytes to the uploading account, replacing a photo swaps the charge, and removing a photo,
  a product or a whole store gives the space back (`releaseProductPhoto`,
  `releaseStorePhotos`, `refundPhoto`). The ledger entry is cleared before the refund, so a
  photo cannot give its bytes back twice.
- **What is metered:** a product's original photo only, by the bytes actually stored.
  Crops (`image-crop`) are free but need an original — otherwise they would be a way
  around the meter. Photos inside an imported store bundle are metered to the importer
  (§3.16). Floor backgrounds, store logos and the example stores' own photos are not
  metered.
- **Photos already stored when the migration ran start at 0** on the ledger, so nobody
  begins over their allowance.

**When the allowance is full**, the server answers **HTTP 402** with a plain explanation, an
`upgrade` flag and the used and total bytes, and the upload is not kept. The editor's
product form then offers "See the Photo plan"; the dashboard's import opens the plan dialog
with that message.

### 3.14 Billing: the Photo plan 🟢 built · 🟡 not sold until Stripe is configured

**What it sells.** One paid plan: **$2.00 USD a month for 10 GB of photo storage**, as a
Stripe subscription. While it is active the account's allowance is 10 GB. Cancelling runs
to the end of the month paid for, then the account goes back to 200 MB. **Nothing is
deleted when a plan ends** — new photos simply need room. The terms are one constant,
`PHOTO_PLAN` in `worker/src/config.ts`, and the pricing dialog shows the same numbers.

**How a subscription is bought and kept in step**

1. `POST /api/auth/plan/checkout` asks Stripe for a Checkout Session in subscription mode,
   on one Price. Before the first checkout, `verifyPlanPrice` reads that Price from Stripe
   and refuses unless it is active, $2.00, USD and billed monthly — so a mistyped
   `STRIPE_PHOTO_PRICE_ID` cannot sell the wrong thing.
2. When the shopper returns, the app calls `/plan/confirm`, which checks the session with
   Stripe (`confirmPlanCheckout`): it must be a paid subscription that belongs to this
   account. The plan is switched on at once, because webhooks can lag a few seconds.
3. From then on `handleStripeWebhookEvent` keeps the account in step with Stripe:
   `invoice.paid` activates or renews, and the three `customer.subscription.*` events
   follow Stripe's status. Each webhook's signature is checked over the raw request body,
   with a five-minute replay window.
4. **Every write sets the same end state however many times it runs**, so a replayed or
   concurrent webhook needs no dedupe table, and the renew date only moves forward.
5. `/plan/cancel` sets cancel-at-period-end in Stripe and here; `/plan/resume` takes it
   back.

**What it needs in production.** Three secrets — `STRIPE_SECRET_KEY`,
`STRIPE_PHOTO_PRICE_ID` and `STRIPE_WEBHOOK_SECRET` — and a webhook endpoint at
`POST /api/webhooks/stripe` listening to `invoice.paid` and the three subscription events.
With no key or no Price the plan is explained in the dialog but not sold
(`providers.photoPlan.available` is false). A wrong Price fails closed: checkout answers
502, and the reason goes to the Worker's log. A missing webhook secret does not stop a
sale, but Stripe's renewals and cancellations then get a 503 and never reach the account
(R16).

### 3.15 Demo seeding 🔴 live bug, fix waiting to deploy

**How it works.** Three example stores — Walmart, Home Depot and a Convenience Store — are
built from specs (`worker/scripts/demo-specs.mjs`, `worker/scripts/demo-catalog.mjs`) with
the whole catalogue stocked, priced and photographed. The seeder runs on **every cold
start** unless `SEED_DEMO` is `"false"`, and brings a demo store up to date when its spec
changed.

**The live bug (R1).** Each run first retires seven slugs the seeder no longer uses:
`sunrise-grocers`, `freshmart-downtown`, `annex-market`, `harbor-warehouse`,
`megamart-central`, `maple-corner`, `grand-mart`. In the deployed code it deletes whatever
store holds the slug, whoever owns it. Slugs are made from store names, so a customer who
names their store "Grand Mart" or one of the other six gets that slug, and the store —
floors, products, pins, everything — is deleted the next time the Worker starts cold.

**The fix in `95d6cec`.** The seeder now acts only on stores owned by a demo account
(`provider = 'dev'` with an `@storemap.demo` address). A customer's store on a retired slug
is left alone, and an example store that someone claimed under their own sign-in is never
rebuilt or filled in. The Worker's tests cover both cases (`worker/test/rebuild.test.ts`)
and fail on the old code.

### 3.16 Import, export, stock and API keys ✅ core · 🟢 bundle import validated and metered

- **Transfer bundle.** A store exports as one JSON file (catalogue, pins, map elements,
  stock, media) and imports elsewhere; a bundle may embed up to 60 MB of images.
- **Every embedded image is checked before anything is written.** `importBundle` (in
  `worker/src/transfer.ts`) runs each one through `detectImage` (in
  `worker/src/storage.ts`): it must be real PNG, JPEG or WebP bytes, and its file
  extension comes from the bytes, never from what the file claims to be. Anything else is
  skipped.
- **Product photos in the bundle are metered to the importer**, exactly as if they had
  uploaded them. The check comes first: a bundle that does not fit the allowance is refused
  with 402 before a single row is written, and if the import fails later the charge goes
  back.
- **CSV.** Products can be imported from CSV, with common column names recognised.
- **Stock.** Quantities per product, and a log where every change writes exactly one
  movement row.
- **API keys.** Per-store keys for the `v1` API. Only a SHA-256 hash is stored; the owner
  sees a prefix, and a key can be revoked and shows when it was last used.

### 3.17 Shopify sync ✅ code live · 🟡 never connected to a real shop

Each store connects itself in the editor (Store → Shopify) with a custom app's Admin API
token. The token is sealed at rest with AES-GCM. A sync pulls variants through Shopify's
GraphQL Admin API, matches them to products by SKU, barcode or name, and writes stock.
Webhooks are verified by HMAC over the raw body and deduplicated by event id: a new order
reduces stock, an inventory update sets it. Connected stores re-sync every hour. All of this
is tested against a stub Shopify API; it has never run against a real shop.

**Watch-outs.** A Shopify event that fails mid-processing is logged and answered with a
success code, so Shopify will not resend it.

### 3.18 Deployment, security and operations 🟡

- **Deploying.** `npm run deploy` in `worker/` builds the site and then runs
  `wrangler deploy`, so code and site ship together. Static files are served from
  Cloudflare's edge; only `/api`, `/uploads`, `/media`, `/s/*` and the SEO files invoke the
  Worker (`run_worker_first` in `wrangler.jsonc`). Database migrations run automatically at
  boot. Nothing deploys by itself: committing and deploying are separate steps.
- **Running locally.** `npm run dev` in `worker/`, or `npx wrangler dev` from the repo
  root, serves the built SPA and the API on `http://localhost:8787` with a local D1 and R2.
- **Migrations.** One numbered list, `MIGRATIONS` in `worker/src/migrate.ts` — 26 today.
  This round adds three: the photo ledger (024), the plan (025) and sessions (026). Each is
  written to be safe to run twice, because two cold starts can race.
- **Headers.** The Worker deliberately sends no Content-Security-Policy, because the page's
  inline pre-paint theme script would break. It does send `X-Content-Type-Options`,
  `X-Frame-Options: DENY`, a strict referrer policy, and a permissions policy that allows
  geolocation only from the site itself — for the directory's "near me".
- **CI** (`.github/workflows/ci.yml`) runs three jobs on every push: `frontend`, `worker`
  (which builds the SPA first, then typechecks and tests, then runs a non-blocking
  dependency audit) and `e2e`.
- **Dependencies** are few: Hono; React, a router, a QR library, the Hanko widget, three.js
  and two fonts. Stripe, Shopify, R2 signing and the token logic are written by hand with
  no SDK.

### 3.19 Documentation 🟡

IMPROVEMENTS.md is rewritten (status and ranking), and this review and the quiz are being
brought up to date with this round. ARCHITECTURE.md is mid-rewrite, and CODE_REFERENCE.md
is the furthest behind: most of it still documents the removed server. When that pass
lands, check that neither still describes a second server. The one stale piece of on-screen
copy found last time is fixed: the invite panel now tells the employee to sign in "with the
same sign-in you use" (`frontend/src/components/Team.tsx`).

---

## 4. Code health

**Strengths**

- **One engine, one suite.** A server change is made and tested once; there is no second
  suite to keep in step, and nothing can drift between two implementations.
- **Every suite is green on the current code**, and the build fails on any type error.
- **Tests exercise the real thing.** Worker unit tests run the real SQL over a
  SQLite-backed D1 double; the integration suite and the e2e suite boot the real Worker
  through Wrangler's test harness and drive it over real HTTP and a real browser.
- **Small attack surface.** Almost no dependencies, validation at every boundary
  (`validateElement` is the only way a row reaches the map), ownership checked by walking
  up the parent chain, magic-byte checks on uploads and imports, an SSRF guard on outbound
  fetches, sealed credentials.
- **Deliberate performance choices** that are documented and tested: render on demand, BSP
  built once per data change, geometry memoised across camera moves, edge caching with
  per-store purge.

**Things to keep an eye on**

- **A few very large files.** `frontend/src/components/EditorPage.tsx` is 4,156 lines,
  `frontend/src/components/MapCanvas.tsx` 2,047, `worker/src/seed.ts` 1,862,
  `frontend/src/lib/render3d.ts` 1,768, `frontend/src/components/Map3D.tsx` 1,149. They are
  coherent, but each is a lot for one file.
- **Two 3D renderers.** They share one set of faces and one overlay, but every drawing
  change now has to look right on both (R17).
- **Rate limits are kept per Worker instance**, so they throttle bursts rather than hold a
  global quota.
- **Bundle size.** The main bundle is 652 kB raw and 212 kB gzipped. Two chunks load only
  when needed: the sign-in widget (169 kB raw, 47 kB gzipped) and three.js (530 kB raw,
  134 kB gzipped).

| Suite | Runner | Count | Covers |
|---|---|---|---|
| `worker/` unit | Vitest, real SQL over a SQLite-backed D1 double (`worker/test/helpers/d1.ts`) | 115 | auth routes, sessions, the photo meter, the plan and its webhooks, migrations and bootstrap, seeding and rebuilds, Shopify, Access and token checks, the stored photos, SEO |
| `worker/` integration | Vitest, the real Worker runtime through Wrangler's harness (`worker/test/harness.ts`) | 19 | the service and its headers, the built SPA, sign-in and sessions, ownership, product photos metered, bundle import, the Photo plan end to end |
| `frontend/` | Vitest (jsdom) + `tsc --noEmit` + build | 403 | geometry, routing, both 3D engines, planograms, planogram photos (the Rotate button in the editor and on the homepage card), screen rotation, components |
| `e2e/` | Playwright, real Worker and real browser | 9 | shopper search → route → 2D → 3D, a multi-stop trip, social tags, Hanko-only sign-in, signing out ends the session, the 3D engine switch, buying the Photo plan against a Stripe stand-in, the plan without Stripe, the editor |

The integration tests and the e2e suite need the SPA built first, because the Worker they
boot serves `frontend/dist`.

---

## 5. Risks and issues, in priority order

| # | Severity | Issue | What to do |
|---|---|---|---|
| **R1** | **Critical — live now** | The deployed seeder deletes stores by slug without checking the owner (§3.15). | Deploy. The fix is committed (`95d6cec`). |
| **R14** | **High — once, at the deploy** | The sessions migration ends every existing sign-in. A token issued before it carries no `sid`, and `currentUser` insists on one, so it is rejected: everyone signs in again, once. Nothing else changes — stores, photos and plan state are untouched. | Expected, not a bug. Say so before deploying and pick a quiet hour. Afterwards, sign in once and reload the dashboard (§6.5). |
| **R15** | **Medium — from this deploy on** | Product photos become metered in production. On the live build nothing is counted today. | Nobody is blocked on day one: photos already stored when the migration ran start at 0 on the ledger, so only new uploads count. Every account has 200 MB, and a full one gets a 402 with a plain explanation and a link to the plan. Show the space left before an upload fails (K4 in IMPROVEMENTS.md). |
| **R16** | **Medium** | The Stripe setup fails safely, but it can still fail. The Worker refuses to sell unless the Price is exactly $2.00 USD billed monthly (`verifyPlanPrice`), and its plan writes are idempotent. But with no key or no Price the plan is not sold at all; a mistyped `STRIPE_PHOTO_PRICE_ID` makes every checkout answer 502, with the reason only in the Worker's log; and a missing `STRIPE_WEBHOOK_SECRET` lets a sale through, then ignores Stripe's renewals and cancellations (the webhook answers 503). | Create the Price as recurring $2.00 USD a month, set the three secrets, register the endpoint for `invoice.paid` and the three subscription events, and make one test-mode payment end to end. After deploying, `GET /api/auth/me` must report `photoPlan.available` as true. |
| **R17** | **Medium** | The WebGL engine is new and optional. It was measured only with software GL, so real-device frame rates are unknown. Devices without WebGL2, and any lost context, fall back to the classic engine; the editor and the home-page carousel stay classic. It is a second renderer to maintain. | Keep three.js to one file (`frontend/src/lib/threeScene.ts`) plus the shared overlay, and keep `frontend/src/lib/threeScene.test.ts` pinning its camera to the classic projection. Measure on real phones, then choose the default (K1 in IMPROVEMENTS.md). |
| **R5** | Medium | The rotate screen was tested only in a desktop browser emulating a phone. On real devices the safe-area padding (notch, home bar) is expected to sit on the wrong edges when turned (not tested), and the turned layout still uses phone-width rules. | Try it on a real phone after deploying. |
| **R18** | Low | three.js is a large second download: its chunk is ≈530 KB, 134 KB gzipped. | Already contained: the chunk is lazy-loaded, and only when a 3D view opens with WebGL chosen, so a visitor who stays in 2D never downloads it. Keep nothing in the main bundle from importing it. |
| **R9** | Low | The reference docs are mid-refresh: CODE_REFERENCE.md still documents the removed server in most of its entries, and ARCHITECTURE.md is half rewritten (§3.19). | When that pass lands, check that neither still describes a second server. |
| **R11** | Info | Shopify has never run against a real shop. | Connect one store when you have a custom app token. |
| **R12** | Info | A Shopify event that fails mid-processing is not retried. | Consider recording failures on the integration and showing them in the editor. |
| **R13** | **Resolved 2026-12-04** | Dragging the 3D view was slow on the largest example stores. Each camera move re-ran React, and because `ViewerPage` passed a fresh `elements.filter(...)` to the map on every render, the whole scene and its BSP were rebuilt and every pin's shelf anchor recomputed — although none of that depends on the camera. | Fixed for both engines: `floorEls` is memoised in `ViewerPage.tsx`, pin anchors are memoised (`pins3d`), the stocking is its own layer (`stockFacesList`), and camera moves go through `moveCam` (§3.4). Measured per pointer move under a 6× CPU slowdown, on Walmart / Home Depot: about 200–300 ms before, 2.2 / 2.5 ms on WebGL and 24.8 / 33.9 ms on classic after. |

**Closed or retired this round**

| # | Was | Now |
|---|---|---|
| R2 | The billing rules contradicted the pricing page | The Photo plan replaced them: one plan, one price, and photos open to every account up to its allowance (§3.14) |
| R3 | A Stripe credit was not crash-safe | Plan writes are idempotent — there is no "record, then credit" pair left to split |
| R4 | Photo usage never went down | The meter is a ledger with refunds (§3.13) |
| R10 | Sessions could not be revoked | Each sign-in is a row, and logout deletes it (§3.1) |
| R8 | `GET /api/boot/providers` could never be reached | Removed this round |
| R6 | Differences between two hand-mirrored engines | Retired with the second engine |
| R7 | The CSP blocked the theme script on the Node server | Retired with the Node server |

---

## 6. Progress tracker

Update this section after each deploy. Status legend:

- ✅ **Live** — deployed and working on item.place
- 🟢 **Ready to deploy** — committed, tests green, not live yet
- 🟡 **Needs you** — built, but needs a key, a decision or a real-device check before it can be called done
- 🔴 **Open issue** — something is wrong today
- ⚪ **Not started** — listed and ranked in IMPROVEMENTS.md

### 6.1 Deployment state

| Commit | Date | What it contains | Live? |
|---|---|---|---|
| `4f14bb8` shopifyuberadd | 2026-12-02 | Six-feature batch: shop-a-list, search analytics, item reports, store directory, any-building vocabulary, Shopify (69 files, +5,468) | Yes |
| `95d6cec` stripeadd | 2026-12-02 | The 13-item batch and the seeder ownership guard (48 files, +2,416). Its billing code has since been replaced by the Photo plan | No |
| `03a3472` devremove | 2026-12-04 | The bot check removed (3 files, −161) | No |
| `d6c9321` renderchange | 2026-12-04 | One engine: the second server, its deploy kit and its in-app page removed, with the per-plan photo gate and the dev and demo logins; demo scripts and photos moved under `worker/` (837 files, +1,477 / −10,483) | No |
| `a406dd9` efdfdf | 2026-12-04 | The Photo plan, the photo meter, sessions, validated bundle import, the WebGL engine and the R13 fix; the test harness, the integration suite, new e2e journeys and CI; IMPROVEMENTS.md (83 files, +3,845 / −1,141) | No |

### 6.2 Feature tracker

| What | Status | To finish it |
|---|---|---|
| One engine: the second server and its mirroring rule removed; demo scripts and photos moved under `worker/` | 🟢 committed in `d6c9321` | Deploy |
| Seeder ownership guard (fixes the live deletion bug) | 🟢 committed in `95d6cec` | Deploy |
| Sign-in sessions: one row per sign-in; Sign out ends it; "Sign out on every device" | 🟢 committed in `a406dd9` | Deploy — everyone signs in again once (R14) |
| Photo meter as a ledger: charged on upload, swapped on replace, returned on remove | 🟢 committed in `a406dd9` | Deploy (R15) |
| Photo plan: $2.00 a month for 10 GB — checkout, return confirmation, cancel at period end, resume, webhooks | 🟡 committed in `a406dd9`; tested against a Stripe stand-in only | The three secrets and the webhook endpoint, then one test-mode payment (§6.6) |
| Bundle import: every image validated, product photos metered, before a row is written | 🟢 committed in `a406dd9` | Deploy |
| WebGL engine for the 3D map, with a per-device switch and a classic fallback | 🟢 committed in `a406dd9` | Deploy; then measure on real phones (R17) |
| 3D drag speed on the largest stores (R13) | 🟢 fixed in `a406dd9` | Deploy |
| Dev login and demo login removed | 🟢 committed in `d6c9321` | Deploy |
| Bot check removed | 🟢 committed in `03a3472` | Deploy |
| Test harness, Worker integration suite, new e2e journeys, CI rebuilt around one engine | 🟢 committed in `a406dd9` | — |
| Docs: IMPROVEMENTS.md rewritten; this review and the quiz updated for this round | 🟡 IMPROVEMENTS.md committed; the review and quiz are in this pass | Finish the pass, and bring ARCHITECTURE.md and CODE_REFERENCE.md in line (R9) |
| Dashboard: shopper-view and export buttons removed from store cards | 🟢 | Deploy |
| Mobile rotate screen (button under the zoom controls) | 🟡 in `95d6cec` | Deploy, then check on a real phone |
| Pin Length up to 40 m (2D and 3D) | 🟢 | Deploy |
| Product tool renamed "Add item group" | 🟢 | Deploy |
| Hints: no arrow-key text; "lock items or drag empty space to pan" | 🟢 | Deploy |
| Lock button renamed "Lock" | 🟢 | Deploy |
| 3D pinch direction | 🟢 | Deploy |
| Tour step 4 opens the panel and highlights its handle | 🟢 | Deploy |
| Analytics and Reports moved under the Store tab | 🟢 | Deploy |
| Planogram: border around the photo, Rotate button, rows that fit | 🟢 | Deploy |
| Homepage planogram example that looks stocked, with price labels | 🟢 | Deploy |
| Shop-a-list links (`?list=`) and list builder | ✅ | — |
| Search analytics | ✅ | — |
| Item reports | ✅ | — |
| Store directory with ownership verification | ✅ | — |
| Any-building vocabulary and templates | ✅ | — |
| Shopify sync | 🟡 code is live | Connect a real shop once you have a custom app token |

### 6.3 What is not built yet

The ranked list lives in [IMPROVEMENTS.md](IMPROVEMENTS.md), under "What is not built
yet, most important first"; the status of every item is in its "Status (December 2026)"
section. It is not repeated here. Its first items are the checks to add around this
round's work: backups with a tested restore (K5), error tracking (J2), a Stripe customer
portal so an expired card does not silently end a plan (K3), and the real-device
measurement of the WebGL engine (K1).

One item the previous review could not verify is now confirmed: imported media goes
through the same image-bytes check as uploads (§3.16).

### 6.4 What deploying this round changes

**Shoppers and owners will see**

- Editor: "Add item group" tool, a "Lock" button, new hint wording, Analytics and Reports
  inside the Store tab, tour step 4 opening the panel, pin Length up to 40 m.
- Planograms: a border around each photo, a Rotate button, and rows that fit the shelf.
- Homepage: a stocked-looking planogram example with price labels.
- Dashboard: store cards without the duplicated buttons.
- Phones: a rotate button under the zoom controls, and pinching in 3D zooms the right way.
- The 3D map: a WebGL / Classic switch above the zoom buttons, and "3D renderer" in
  Settings.
- Account menu: "Photo plan" — 200 MB free, and $2.00 a month for 10 GB, sold only once
  Stripe is configured.
- Everyone is signed out once and signs in again with Hanko.

**Behind the scenes**

- The seeder only touches demo-owned stores.
- Three migrations run: the photo ledger, the plan, sessions.
- Product photos are metered from then on; photos already stored start at 0.
- The "any email" login route is gone for good, and so is the bot check.

### 6.5 Checks after deploying

About five minutes, all read-only:

1. `curl https://item.place/api/auth/me` — `providers` now has `photoPlan` (its
   `available` is false until Stripe is configured) and none of the old build's flags.
2. Open a demo store's editor: the tool reads "Add item group", the button "Lock", and the
   tabs are Map · Items · Store · History.
3. Select a pin: the Length slider reaches 40 m.
4. Open a shelf planogram with photos: the border hugs each photo; a selected facing offers
   Rotate.
5. The homepage planogram shows full rows with price labels.
6. In a phone-sized window: a rotate button sits under the zoom controls in both the
   viewer and the editor.
7. Account menu → Photo plan: 200 MB free, and "$2.00 / month" for 10 GB. While Stripe is
   not configured, the dialog says the plan isn't on sale.
8. Sign in, open the dashboard, then Account → Sign out and press Back: the dashboard asks
   you to sign in again — the session ended on the server.
9. Open a demo store in 3D: the button above the zoom controls reads "WebGL" (or "Classic"
   on a device without WebGL2). Click it: the map redraws on the other engine, and the
   choice survives a reload.
10. `curl -X POST https://item.place/api/auth/dev-login` returns 404 — the route is gone,
    not just switched off.

### 6.6 Decisions needed from you

1. **When to deploy.** This round is committed and tested, and none of it is live.
   Deploying signs everyone out once and starts the photo meter.
2. **Stripe.** Whether to sell the Photo plan from the first day: it takes three secrets
   and one webhook endpoint (§3.14). Test-mode keys first; live keys after one test
   payment.
3. **The default 3D engine.** WebGL is the default wherever WebGL2 exists, on the strength
   of software-GL numbers. Keep it until real phones are measured (K1), or start on the
   classic engine until then?
4. **The rotate screen on a real phone**, after the deploy (R5).
5. **What to build next.** The ranking is in IMPROVEMENTS.md; say which item to pick up.

### 6.7 Next actions, in order

1. **Deploy** — your call: `npm run deploy` in `worker/` (it builds the site first). This
   closes the live deletion bug. Before deploying the login removal, check who owns the
   three example stores on item.place: if one still belongs to a demo account, nobody will
   be able to edit it in the browser afterwards. Look:
   `npx wrangler d1 execute storemap --remote --command "SELECT s.slug, u.email FROM stores s JOIN users u ON u.id = s.owner_id"`.
   To move one to your own account:
   `UPDATE stores SET owner_id = '<your user id>' WHERE slug = '<slug>'`.
2. Tell anyone who signs in that they will do it once more after the deploy (R14).
3. Run the checks in §6.5.
4. Set the three Stripe secrets and the webhook endpoint; make one test-mode payment and
   watch the allowance rise to 10 GB (R16).
5. Try the rotate screen on a real phone (R5).
6. Measure the WebGL engine on real phones, then settle the default (R17, K1).
7. Pick the next item from the ranked list in IMPROVEMENTS.md.

---

## 7. Change log

**2026-12-04 — one engine, the Photo plan, sessions, two 3D engines**

- **One engine.** The hand-mirrored Node server was removed with its deploy kit and the
  in-app page that described it; the Cloudflare Worker is the only server. The demo seed
  scripts and photos moved to `worker/`. The dev login, the demo login and the bot check
  are gone.
- **Photo plan.** $2.00 a month for 10 GB, as a Stripe subscription, replaces the
  pay-as-you-go storage packs. The per-plan gate on uploads is gone too: every account may
  upload photos up to its allowance.
- **Photo meter.** A ledger: charged on upload, swapped on replace, returned on remove.
  Crops are free; imported photos are metered to the importer.
- **Sessions.** One row per sign-in. Logout deletes it, and "Sign out on every device"
  ends them all.
- **3D.** A WebGL engine (three.js, lazy-loaded) beside the classic one, with a shared
  overlay and a per-device switch. R13 is fixed for both engines.
- **Tests.** Worker 134 (115 unit, plus 19 on the real runtime through a new harness),
  frontend 400, e2e 9; CI rebuilt around one engine. The Node server's 95 tests went with
  it.
- **Risks.** R13 resolved; R2, R3, R4, R8 and R10 closed by this work; R6 and R7 retired;
  R14–R18 added. R1 is still live until the deploy.
- **Committed** as `d6c9321` (one engine) and `a406dd9` (the rest). Not deployed when this
  was written.

**2026-12-03 — previous review.** Found the live deletion bug (R1), the billing
contradiction (R2) and the slow 3D drag (R13).
