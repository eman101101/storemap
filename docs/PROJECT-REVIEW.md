# StoreMap — Project Review & Progress Tracker

**As of** 2026-12-03 · **last commit** `95d6cec` (stripeadd) · **live on item.place** the previous
build, `4f14bb8` (shopifyuberadd)

This is a plain-language review of every system in the project, the open risks in priority
order, and a tracker of what is built, committed, live or still open. Read §1–2 for the
five-minute picture, §5 when you decide what to fix next, and §6–7 when you are about to
ship something. To learn the systems by testing yourself, use the companion
[quiz](QUIZ-HOW-IT-WORKS.md). For reference-level detail go to
[ARCHITECTURE.md](ARCHITECTURE.md) and [CODE_REFERENCE.md](CODE_REFERENCE.md).

---

## 1. The picture in five minutes

**What the product is.** An owner draws a map of their building — shelves, walls, zones,
entrances — and pins products to shelves. Shoppers open a link or scan a QR code, search
for an item, get a walking route on a 2D or 3D map, and see a shelf planogram showing
exactly where it sits. It works for any building type (store, warehouse, library, office,
pharmacy, facility) because the wording adapts to the kind of place.

| | |
|---|---|
| Code | `frontend/` React + Vite — 88 files, ~27.7k lines · `backend/` Express + SQLite — 40 files, ~5.4k lines · `worker/` Hono + D1 — 42 files, ~7.6k lines |
| Tests (run 2026-12-04, on the code described here) | backend **95/95** · worker **99/99** + types clean · frontend **372/372** + types clean + build OK · e2e **5/5** |
| Production | Cloudflare Worker `storemap` + D1 + R2. Self-hosted mode **on** · Hanko sign-in **on** |
| Deployed | `4f14bb8` — the six-feature build (shop-a-list, search analytics, item reports, store directory, any-building vocabulary, Shopify) |
| Not deployed | `95d6cec` — the 13-item batch, the seeder ownership guard, and Stripe — and, on top of it, the removal of the dev login and Turnstile (uncommitted) |

How "what is live" was determined: the live JavaScript bundle contains strings that only
exist in `4f14bb8` (for example the old "Lock items — pan only" tooltip) and none of the
strings unique to `95d6cec`; and the live `/api/auth/me` has no `stripe` field. A Worker
deploy ships code and site together, so the whole live deployment is the previous commit.

**What needs your attention, in order**

1. **Production is one commit behind, and the missing commit fixes a live data-loss bug.**
   On every cold start the deployed demo seeder deletes any store whose slug is on its
   retired list, without checking who owns it (§5, R1).
2. **Pay-as-you-go is not ready to charge anyone.** It needs Stripe keys and a webhook, and
   more importantly a pricing decision: the rules in the code contradict the pricing page
   (R2).
3. **The mobile rotate screen has never run on a real phone** (R5).
4. A handful of smaller follow-ups, listed in §5.

---

## 2. How the pieces fit

```
                 browser — one React build (2D map, 3D map, routing, planograms)
                   │  /api/*  JSON          /uploads  floor plans & logos   /media  demo photos
     ┌─────────────┴──────────────┐
  Node engine                  Cloudflare Worker        ← item.place runs this one
  backend/  Express + SQLite    worker/  Hono + D1 + R2
     └─────────────┬────────────┘
         same API, same schema — every server change is made in both
```

Three rules explain most of the project:

- **Two engines, one contract.** The same server exists twice: `backend/` for self-hosting
  on any machine (Dockerfile, Fly and Railway configs are in the repo) and `worker/` for
  Cloudflare's edge. They are hand-mirrored, so any server change has to land in both, with
  tests in both.
- **The browser does the heavy lifting.** The servers store and guard data. The 2D map
  (SVG), the 3D view (a software renderer), walking routes (A*), planograms and most
  searches are computed in the browser from one store payload.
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

### 3.1 Sign-in and sessions ✅

**What it does.** One sign-in method: Hanko (passkeys, email passcodes, social sign-in).
On the Worker, Cloudflare Access is an alternative. There is no built-in local login — the
dev and demo logins were removed from both servers on 2026-12-04.

**How it works**

- The Hanko widget writes its own session token into a cookie. The browser hands that
  token to `POST /api/auth/hanko`; the server verifies the signature against the tenant's
  published keys, insists on a verified email, creates or updates the `users` row, and sets
  its own cookie.
- The app cookie (`st_session`) is a signed token holding the user id and an expiry, valid
  30 days. It is `HttpOnly`, `SameSite=Lax`, and `Secure` in production.
- The Worker generates its signing secret on first boot and keeps it in D1, so sessions
  survive across instances. Node requires `SESSION_SECRET` in production.
- Without a Hanko project the login page says sign-in isn't configured, and the no-account
  sandbox (`/try/…`) is the only way to try the editor. The tests never use a login page:
  `backend/test/helpers.mjs` creates a user and signs the same cookie the server sets.
- The seeded example stores belong to built-in demo accounts (`@storemap.demo`). Nobody can
  sign in as those, so a demo store is edited through its spec or after its owner is
  reassigned.

**Watch-outs.** Sessions are stateless: signing out clears the cookie, but a copied cookie
keeps working until it expires (R10). Revocation was deferred earlier by request.

### 3.2 Teams and roles ✅

An owner invites people by email. The invitation link works for 48 hours and only for the
invited address; the person signs in, accepts, and a role is then enforced on every route.
Five roles: **owner** and **manager** (map and catalogue), **layout** (map only), **stock**
(catalogue only), **viewer** (read only). Ownership is always checked by walking up to the
store, so a guessed id reaches nothing.

**Watch-outs.** The invite panel's help text still says the employee should "sign in with
Google"; sign-in is Hanko now (R9).

### 3.3 The editor (2D map) ✅ core · 🟢 latest changes in `95d6cec`

**What it does.** The owner's workspace at `/dashboard/stores/<id>`: draw shelves, walls,
aisles, zones, entrances and points of interest; pin products; edit the catalogue; manage
the store; roll back through history.

**How it works**

- The map is an SVG drawn on demand — no animation loop, so an idle editor does no work.
  Dragging, resizing and rotating work through handles; items snap to a 0.25 m grid and
  butt against neighbouring shelves.
- Autosave replaces a floor's elements in one transaction. History keeps throttled
  snapshots (at most one a minute, twenty kept) that can be restored after a confirmation.
- The side panel has four tabs: Map, Items, Store, History. Analytics and Reports live
  inside Store (`95d6cec`).
- A nine-step tour spotlights real controls, and a glossary explains every label. Each tour
  step undoes what it changed when you leave it.
- `/try/<slug>` is a sandbox that needs no account: the whole store lives in memory and
  can be exported as a bundle.

**What `95d6cec` changes here.** The product tool is always "Add item group"; the lock
button is "Lock"; hints no longer mention arrow keys and say "lock items or drag empty
space to pan"; a pin's Length goes up to 40 m on both engines (height stays 3 m); tour step
4 opens the panel on the Items tab and highlights the handle; the dashboard's store cards
no longer duplicate the shopper-view and export buttons that the editor already has.

### 3.4 The 3D view ✅ · 🟢 pinch fix in `95d6cec`

**What it does.** A walk-around 3D view of the same floor, with stocked shelves, a route
ribbon and a camera flight along the route.

**How it works.** It is a software renderer written for this project — about 1,700 lines on
Canvas 2D, with no WebGL and no 3D library. The camera orbits a target point on the floor
using yaw, pitch and distance. Faces are depth-ordered once per data change with a BSP
tree, so each frame only projects, clips and draws polygons. That is what keeps it fast on
phones.

**What `95d6cec` changes.** Pinching was inverted: spreading your fingers zoomed out and
bringing them together zoomed in. It is now
`distance = start distance × start spread ÷ current spread`, so spreading zooms in, the way
every map app works.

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
one a click away from "Add as product".

### 3.10 Item reports ✅

A signed-in shopper can report a product as misplaced. One open report per product per
reporter, at most 20 a day each, and the route is rate-limited. The owner resolves or
dismisses, and can jump to the product on the map. A signed-in account is the only gate:
the optional Turnstile bot check was removed from the code on 2026-12-04.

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

### 3.13 Photos and the storage quota 🟡

**How it works**

- Floor plans and logos go through `/api/uploads`; product photos through the product
  image endpoints. Both check that the bytes really are the image type claimed, store them
  under a random name, and serve them with year-long caching. Files live in R2 on the
  Worker and on disk on Node.
- The example stores' photos are different: they are kept inside the database and served
  from `/media/…`.
- An account has a photo storage quota: 200 MB (209,715,200 bytes), about 1,000 photos.
  Each product photo upload adds its byte size to the account's usage — but only while the
  meter is running (first bullet below).

**Watch-outs — this is where the billing model needs work (R2, R4)**

- **The meter only runs when the instance is not self-hosted.** item.place is self-hosted,
  so nothing is counted or limited there today.
- **Usage only ever goes up.** Replacing a photo five times charges five times; deleting a
  photo gives nothing back.
- **Who may upload photos is decided by plan, not by quota** (see 3.14).

### 3.14 Billing: pay-as-you-go with Stripe 🟡 not deployed · 🔴 needs a pricing decision

**What `95d6cec` builds.** The Plans modal defaults to a 200 MB pack. With a Stripe key
configured, "Pay $0.50 with Stripe" opens Stripe Checkout; without one, "Fill up" adds the
quota directly for free. The price is 50 cents per 200 MB: Cloudflare R2 storage costs about
$0.003 a month for 200 MB, but Stripe refuses card charges under $0.50, so the minimum
charge is the floor. Larger amounts scale in step (400 MB = $1.00). The rate is a setting
(`STRIPE_STORAGE_CENTS_PER_200MB`).

**How a payment is credited exactly once**

1. The server creates a one-time Checkout Session tagged with the user id and the megabytes.
2. When the shopper returns, the app asks the server to fetch the session from Stripe and
   confirm it. The server refuses if the session belongs to another account.
3. Stripe also sends a webhook. Its signature is checked over the raw request body with a
   five-minute replay window.
4. Both paths go through the same function, which records the session id in a dedupe table
   before adding the quota, so whichever arrives second does nothing.

**The problem.** Three rules in the code do not agree with each other or with the pricing
page:

| | Says |
|---|---|
| The pricing page | Free includes 1,000 photos (200 MB); buy more as you go |
| Who may upload photos (`lib/entitlements`) | Only the `pro` plan — unless the instance is self-hosted |
| The meter | Counts bytes only when not self-hosted; never gives any back |

Because the plan check runs before the quota check, on a hosted instance a free-plan store
cannot upload a single product photo, and nothing can change that: plan changes are
"managed by billing", and no billing sets `pro`. A storage pack only raises the quota. So
as written, **a pack bought on a hosted instance would not let its buyer upload**, and on
item.place today it would sell something that is never measured.

**Recommended fix (your decision, see §6.6).** Let the free plan include photos up to the
account's quota, keep `pro` as an unlimited tier, meter every upload, and return the bytes
when a photo is removed or replaced. Switch item.place out of self-hosted mode only when
that is in place. Until then, do not add Stripe keys to production.

### 3.15 Demo seeding 🔴 live bug, fix waiting to deploy

**How it works.** Three example stores — Walmart, Home Depot and a Convenience Store — are
built from specs (`backend/scripts/demo-specs.mjs`, `backend/scripts/demo-catalog.mjs`) with the whole
catalogue stocked, priced and photographed. On the Worker the seeder runs on **every cold
start** while the instance is self-hosted, and brings a demo store up to date when its spec
changed. On Node it is `backend/scripts/seed-demo.mjs`.

**The live bug (R1).** Each run first retires seven slugs the seeder no longer uses:
`sunrise-grocers`, `freshmart-downtown`, `annex-market`, `harbor-warehouse`,
`megamart-central`, `maple-corner`, `grand-mart`. In the deployed code it deletes whatever
store holds the slug, whoever owns it. Slugs are made from store names, so a customer who
names their store "Grand Mart" or one of the other six gets that slug, and the store —
floors, products, pins, everything — is deleted the next time the Worker starts cold.

**The fix in `95d6cec`.** The seeder now acts only on stores owned by a demo account
(`provider = 'dev'` with an `@storemap.demo` address). A customer's store on a retired slug
is left alone, and an example store that someone claimed under their own sign-in is never
rebuilt or filled in. The Worker has new tests that fail on the old code; the Node script
was checked by running it against throwaway databases.

### 3.16 Import, export, stock and API keys ✅

- **Transfer bundle.** A store exports as one JSON file (catalogue, pins, map elements,
  stock, media) and imports elsewhere; imports up to 64 MB are accepted.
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
reduces stock, an inventory update sets it. On the Worker, connected stores re-sync every
hour. All of this is tested against a stub Shopify API; it has never run against a real
shop.

**Watch-outs.** A Shopify event that fails mid-processing is logged and answered with a
success code, so Shopify will not resend it.

### 3.18 Deployment, security and operations 🟡

- **Deploying.** `npx wrangler deploy` from the repo root builds the site and deploys the
  Worker. Static files are served from Cloudflare's edge; only `/api`, `/uploads`, `/media`,
  `/s/*` and the SEO files invoke the Worker. Database migrations run automatically at
  boot. Nothing deploys by itself: committing and deploying are separate steps.
- **Migrations.** Node has 21 (`backend/src/db.js`), the Worker 23
  (`worker/src/migrate.ts`) — the numbering differs, the end state is the same schema.
  `95d6cec` adds none.
- **Headers.** Node sends a Content-Security-Policy; the Worker deliberately does not,
  because the page's inline pre-paint theme script would break (and on Node that script is
  blocked today — R7). Both allow geolocation for the directory's "near me".
- **CI** (`.github/workflows/ci.yml`) runs the frontend, backend and e2e suites on every
  push, plus a non-blocking dependency audit.
- **Dependencies** are few: Express; Hono; React, a router, a QR library, the Hanko widget
  and two fonts. Stripe, Shopify, R2 signing and the token logic are written by hand with
  no SDK.

### 3.19 Documentation 🟡

The reference docs are good but have fallen behind the last two commits. None of
ARCHITECTURE.md, CODE_REFERENCE.md or README mention Stripe, the rotate screen, planogram
photo rotation or the "Add item group" rename (README does cover shop-a-list).
ARCHITECTURE.md still says the frontend has 67 tests (it has 372) and gzips to 117 kB (it
is 214 kB plus a 47 kB lazy chunk), and its deployment section does not mention the Worker.
IMPROVEMENTS.md lists teams, the store directory and full-text search as open; all three
are built. One sentence of on-screen copy is stale too: the invite panel tells an employee
to "sign in with Google" (`frontend/src/components/Team.tsx`).

---

## 4. Code health

**Strengths**

- **Every suite is green on the current commit**, and the build fails on any type error.
- **Tests exercise the real thing.** Backend tests boot the real server against a throwaway
  database; the e2e suite drives real browser journeys; both engines have their own tests
  for shared features (Stripe, Shopify, seeding, the pin meta).
- **Small attack surface.** Almost no dependencies, validation at every boundary
  (`validateElement` is the only way a row reaches the map), ownership checked by walking
  the parent chain, magic-byte checks on uploads, an SSRF guard on outbound fetches,
  sealed credentials.
- **Deliberate performance choices** that are documented and tested: render on demand, BSP
  built once per data change, edge caching with per-store purge.

**Things to keep an eye on**

- **Parity depends on discipline.** The two engines are mirrored by hand and there is no
  test that compares them, so small differences slip in. Two exist today (R6).
- **A few very large files.** `frontend/src/components/EditorPage.tsx` is 4,156 lines,
  `frontend/src/components/MapCanvas.tsx` 2,047, `worker/src/seed.ts` 1,859,
  `frontend/src/lib/render3d.ts` 1,744. They are coherent, but each is a lot for one file.
- **Webhook processing is "dedupe, then act" in two separate steps** on both Shopify and
  Stripe paths (R3).
- **Bundle size** has roughly doubled since the architecture doc was written: 654 kB raw,
  214 kB gzipped, plus 47 kB for the sign-in widget loaded on demand.

| Suite | Runner | Count | Covers |
|---|---|---|---|
| `backend/` | `node:test`, real app + throwaway SQLite | 95 | auth, ownership, stores, catalogue, pins, uploads, search, analytics, reports, directory, Shopify, Stripe, seeding, media |
| `worker/` | Vitest + `tsc --noEmit` | 99 | the same features on D1, plus migrations, seeding, SEO, Hanko token checks |
| `frontend/` | Vitest (jsdom) + `tsc --noEmit` + build | 372 | geometry, routing, the 3D engine, planograms, planogram photos, screen rotation, components |
| `e2e/` | Playwright, real server | 5 | shopper search → route → 2D → 3D, a multi-stop trip, social tags, the sign-in modal, the editor |

---

## 5. Risks and issues, in priority order

| # | Severity | Issue | What to do |
|---|---|---|---|
| **R1** | **Critical — live now** | The deployed seeder deletes stores by slug without checking the owner (§3.15). | Deploy `95d6cec`. |
| **R2** | **High** | The billing rules contradict the pricing page; a storage pack would not let its buyer upload on a hosted instance, and is unmetered on item.place (§3.14). | Decide the pricing model (§6.6), then change the entitlement rule on both engines. |
| **R3** | Medium | A Stripe credit is not crash-safe. "Record the session" and "add the quota" are two separate writes. If the second fails, Stripe's retry sees the session as already handled and the buyer is never credited. | Wrap both writes in one transaction (Node) or one D1 batch (Worker). |
| **R4** | Medium | Photo usage never decreases; any amount from 10 MB is accepted at the $0.50 floor, so 10 MB costs as much as 200 MB; refunds are ignored; there is no purchase record in the app; US dollars only. | Return bytes on delete/replace, set a 200 MB minimum, and decide the refund and currency policy. |
| **R5** | Medium | The rotate screen was tested only in a desktop browser emulating a phone. On real devices the safe-area padding (notch, home bar) is expected to sit on the wrong edges when turned (not tested), and the turned layout still uses phone-width rules. | Try it on a real phone after deploying. |
| **R6** | Low–Medium | Engine differences: the Node storage endpoints have no rate limit (the Worker allows 20 a minute), and a Stripe failure is reported differently on each. | Add the limiter and a shared error shape; consider a test that calls both engines with the same requests. |
| **R7** | Low | On Node-served deployments the CSP blocks the inline theme script, so a console error appears on every page load. | Move the script into a file, or allow its hash. |
| **R8** | Low | `GET /api/boot/providers` is registered after the catch-all and can never be reached. Nothing calls it. | Remove it. |
| **R9** | Low | The reference docs are behind the code, and the invite panel still says "sign in with Google" (§3.19). | Refresh ARCHITECTURE.md, CODE_REFERENCE.md and the status list in IMPROVEMENTS.md; fix the invite sentence. |
| **R10** | Low | Sessions cannot be revoked before they expire. | Deferred earlier by request; revisit before real scale. |
| **R11** | Info | Shopify has never run against a real shop. | Connect one store when you have a custom app token. |
| **R12** | Info | A Shopify event that fails mid-processing is not retried. | Consider recording failures on the integration and showing them in the editor. |
| **R13** | Medium | Dragging the 3D view is slow on the largest example stores for a weak phone. Every camera move re-runs React and recomputes each pin's shelf anchor (`shelfAnchor` in `frontend/src/lib/geometry.ts`, called per pin from `frontend/src/components/Map3D.tsx`), although neither depends on the camera. Drawing itself is about 5% of the work. Measured 2026-12-04 in headless Chromium with a 6× CPU slowdown, per pointer move: about 200–300 ms of main-thread work on the Walmart and Home Depot examples, 85 ms on the Convenience Store; about 50 ms on the Home Depot example without the slowdown. Indicative only — not a real phone. | Memoise the anchors and pin flags per map change, and move the camera without a React state update. Small change; measure before and after. |

---

## 6. Progress tracker

Update this section after each deploy. Status legend:

- ✅ **Live** — deployed and working on item.place
- 🟢 **Ready to deploy** — committed, tests green, not live yet
- 🟡 **Needs you** — built, but needs a key, a decision or a real-device check before it can be called done
- 🔴 **Open issue** — something is wrong today
- ⚪ **Not started**

### 6.1 Deployment state

| Commit | Date | What it contains | Live? |
|---|---|---|---|
| `95d6cec` stripeadd | 2026-12-02 | The 13-item batch, the seeder ownership guard, Stripe (48 files, +2,416) | No |
| `4f14bb8` shopifyuberadd | 2026-12-02 | Six-feature batch: shop-a-list, search analytics, item reports, store directory, any-building vocabulary, Shopify (69 files, +5,468) | Yes |

### 6.2 Feature tracker

| What | Status | To finish it |
|---|---|---|
| Seeder ownership guard (fixes the live deletion bug) | 🔴 fixed in `95d6cec`, not live | Deploy |
| Dashboard: shopper-view and export buttons removed from store cards | 🟢 | Deploy |
| Mobile rotate screen (button under the zoom controls) | 🟡 in `95d6cec` | Deploy, then check on a real phone |
| Pin Length up to 40 m (2D and 3D, both engines) | 🟢 | Deploy |
| Product tool renamed "Add item group" | 🟢 | Deploy |
| Hints: no arrow-key text; "lock items or drag empty space to pan" | 🟢 | Deploy |
| Lock button renamed "Lock" | 🟢 | Deploy |
| 3D pinch direction | 🟢 | Deploy |
| Tour step 4 opens the panel and highlights its handle | 🟢 | Deploy |
| Analytics and Reports moved under the Store tab | 🟢 | Deploy |
| Planogram: border around the photo, Rotate button, rows that fit | 🟢 | Deploy |
| Homepage planogram example that looks stocked, with price labels | 🟢 | Deploy |
| Pay-as-you-go: 200 MB pack | 🟡 in `95d6cec` | Pricing decision (§6.6), then keys |
| Pay-as-you-go: Stripe Checkout, webhook, return confirmation | 🟡 in `95d6cec`, tested against a stub only | Pricing decision, then test-mode keys and a webhook endpoint, then one test payment |
| Photo usage that goes down when a photo is removed | ⚪ | Decide with the pricing model |
| Crash-safe Stripe credit (R3) | ⚪ | Small change on both engines |
| Shop-a-list links (`?list=`) and list builder | ✅ | — |
| Search analytics | ✅ | — |
| Item reports | ✅ | — |
| Store directory with ownership verification | ✅ | — |
| Any-building vocabulary and templates | ✅ | — |
| Shopify sync | 🟡 code is live | Connect a real shop once you have a custom app token |
| Dev login, demo login and Turnstile removed | 🟢 in the working tree, uncommitted | Deploy — the "any email" login route is gone for good |
| Session revocation | ⚪ | Deferred earlier by request |
| 3D drag speed on the largest stores (R13) | ⚪ | Small change; say the word and it gets done with before/after numbers |

### 6.3 Carried over from IMPROVEMENTS.md

That review (October) is still the idea backlog. Its status list was re-checked against the
code today.

**Done since that status list was written:** C2 store directory and "near me" · D1 teams and
roles · I6 full-text search.

**Still open:** A7 multi-language shopper UI · C4 QR code per category · D3 chains (several
stores under one owner) · D6 low-stock email digests · E1 splitting the public payload for
very large stores · F1 session revocation · F2 an explicit CSRF token (today it is
`SameSite=Lax` plus JSON-only APIs) · I2 product variants · I3 price history · I4 outbound
webhooks on stock changes · I5 a library of adapter test fixtures · J1 backup restore
drills · J2 error tracking · J4 visual regression tests for the 3D engine · J6 an OpenAPI
spec · H2 native app shells · H4 an offline edit queue.

**Not verified by this review:** F3, whether imported media goes through the same
image-bytes check as uploads.

### 6.4 What deploying `95d6cec` changes

**Shoppers and owners will see**

- Editor: "Add item group" tool, a "Lock" button, new hint wording, Analytics and Reports
  inside the Store tab, tour step 4 opening the panel, pin Length up to 40 m.
- Planograms: a border around each photo, a Rotate button, and rows that fit the shelf.
- Homepage: a stocked-looking planogram example with price labels.
- Dashboard: store cards without the duplicated buttons.
- Phones: a rotate button under the zoom controls, and pinching in 3D zooms the right way.

**Behind the scenes**

- The seeder only touches demo-owned stores.
- Stripe endpoints exist but sleep until a key is set. Until then the Plans modal shows
  "Fill up", free, as today.
- No database migration runs.

### 6.5 Checks after deploying

About five minutes, all read-only:

1. `curl https://item.place/api/auth/me` — `providers` now contains `"stripe": false`.
2. Open a demo store's editor: the tool reads "Add item group", the button "Lock", and the
   tabs are Map · Items · Store · History.
3. Select a pin: the Length slider reaches 40 m.
4. Open a shelf planogram with photos: the border hugs each photo; a selected facing offers
   Rotate.
5. The homepage planogram shows full rows with price labels.
6. In a phone-sized window: a rotate button sits under the zoom controls in both the
   viewer and the editor.
7. Account menu → Plan & storage: 200 MB by default.
8. `curl -X POST https://item.place/api/auth/dev-login` returns 404 — the route is gone,
   not just switched off.

### 6.6 Decisions needed from you

1. **Pricing model.** Recommended: free includes photos up to the 200 MB quota; extra
   storage is bought in packs; `pro` stays as an unlimited tier for later. Alternative: keep
   "photos need pro" and sell the pro plan instead of storage packs — a different product.
2. **Minimum purchase.** Should the smallest pack be a full 200 MB, rather than any amount
   from 10 MB at the same price?
3. **Refunds and currency.** Should a refund take the quota back? Is US dollars alone fine?
4. **Stripe mode.** Test keys first, live keys only after the pricing model is settled.
5. **Self-hosted mode on item.place.** Keep it on (everything free, nothing metered) until
   the pricing model is decided.
6. **Follow-ups.** Whether to fix R3, R4, R6, R7 and R8 and refresh the docs now.

### 6.7 Next actions, in order

1. **Deploy `95d6cec`** — your call: `npx wrangler deploy` from the repo root. This closes
   the live deletion bug. Before deploying the login removal on top of it, check who owns
   the three example stores on item.place: if one still belongs to a demo account, nobody
   will be able to edit it in the browser afterwards. Look:
   `npx wrangler d1 execute storemap --remote --command "SELECT s.slug, u.email FROM stores s JOIN users u ON u.id = s.owner_id"`.
   To move one to your own account:
   `UPDATE stores SET owner_id = '<your user id>' WHERE slug = '<slug>'`.
2. Run the checks in §6.5.
3. Decide the pricing model (§6.6). The entitlement change is small on both engines and I
   can make it with tests.
4. Switch Stripe on in test mode: set the two secrets, add the webhook endpoint, pay one
   test charge, confirm the quota rises.
5. Try the rotate screen on a real phone.
6. The smaller fixes (R3, R4, R6, R7, R8) and the documentation refresh, when you want them.
7. Speed up 3D dragging on the largest stores (R13) if shoppers will use it on
   low-end phones. It does not need a WebGL library.
