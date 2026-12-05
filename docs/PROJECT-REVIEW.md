# StoreMap — Project Review & Progress Tracker

**As of** 2026-12-05 · **live on item.place** `2ba45aa` (Worker version
`438ca888-1c5a-4c03-81c3-a487bfc1fa5e`, deployed 17:33 UTC) — the safety-and-scale
round with its two follow-ups. The round itself, `1b99782`, went live earlier that day
as Worker version `17596edb-c68e-4a5e-8eb0-3fa728226cf8`.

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
| Code | `frontend/` React + Vite — 146 TypeScript files, ~33.6k lines including tests · `worker/` Hono + D1 — 43 source files, ~8.9k lines, plus 44 test files · `e2e/` Playwright |
| Tests (2026-12-05) | worker **486** in 44 files (422 unit, 64 on the real runtime) + types clean + lint at 0 errors · frontend **666** in 53 files + types clean + lint clean · e2e **9 journeys**. CI is green on `1b99782` (484 tests there; the two since add one unit test and one on the real runtime). Before this round: worker 193, frontend 485 |
| Production | Cloudflare Worker `storemap` + D1 + R2 — the only server. Hanko sign-in **on**. Stripe is **not configured**, so the Photo plan is explained but not sold. No error tracker is configured, so errors are only logged |
| Deployed | `2ba45aa` — everything on `main`: the safety-and-scale round `1b99782` (the cross-site check, rate limits on platform bindings, backups, error tracking (off until a DSN is set), the audit log, CSV import under Products, bulk writes and paged lists for big catalogues, the paged public payload, the idle 3D build and the frame guard, the Stripe Customer Portal), then `0fd670a` (the engine notice's wording) and `healthbackup` (`/api/health` reports the newest backup). Live since 2026-12-05, 17:33 UTC (§6.1, §7) |
| Not deployed | Nothing — every commit on `main` is live |

How "what is live" was checked (2026-12-05). After the first deploy of the round
(`1b99782`): `/api/health` answered OK, and the live database ran migrations 027, 028
and 029 on boot. The three example stores were byte-identical to before it — Walmart
179 elements / 1,100 products / 1,100 pins, Home Depot 363 / 704 / 704, Convenience
Store 65 / 160 / 160. A cross-site POST was refused with 403 `Cross-site request
refused`; the new owner routes (`POST /api/auth/plan/portal`,
`GET /api/stores/:id/audit`) answer 401 to an anonymous caller; the products route
answers 400 to a bad cursor. The account accepted the five Rate Limiting bindings — the
documentation did not say which plans have them, so this deploy is the proof that this
account does. After the last deploy (`2ba45aa`): `/api/health` answers OK with
`backup: { newest: "backups/storemap-2026-12-05T17:00:06.877Z.sql.gz", taken_at:
"2026-12-05T17:00:06.877Z", age_hours: 0.6, kept: 1 }` — the first production backup,
written by the hourly cron at 17:00:06 UTC while the previous version was still
serving; the three example stores are byte-identical to before the round's first
deploy; the home page serves the new build; and a cross-site POST answers 403. The
deploy ran from a tree whose only uncommitted changes were documents, so the deployed
code is exactly `2ba45aa`'s. CI is green on both: `1b99782` (run 47541714336) and
`2ba45aa` (run 47543185889) — frontend, worker and e2e all succeeded.

**What needs your attention, in order**

1. **Error tracking is built and sends nothing.** It needs a Sentry or GlitchTip project
   and four settings (§5, R19). Until then every failure is one line in a log tail.
2. **The first backup exists; nobody has restored one.** The hourly cron wrote the
   first production dump at 17:00 UTC on 2026-12-05, and `curl
   https://item.place/api/health` names it. Two halves of the safety net are still
   missing: the restore drill has never been run on a dump from the real bucket, and R2
   versioning — which would bring back a deleted or overwritten file — is one command
   not yet run (§5, R20).
3. **Stripe**: the Photo plan is not sold until three secrets and a webhook endpoint
   are set (R16). The Customer Portal, new this round, also has to be switched on in
   the Stripe dashboard — and Stripe's failed-payment emails with it.
4. **WebGL stays the default 3D engine**, now with a guard that switches a slow device
   to classic. No real phone has been profiled; the guard is the per-device decision
   until one is (§5, R17).
5. **Two pieces of work were paused at your request and are not finished**: the editor
   at catalogue scale (the editor's boot request still returns a whole catalogue —
   62.7 MB at 120,000 products) and the Shopify sync rewrite (R21, R22).
6. **The mobile rotate screen has never run on a real phone** (R5).
7. Everything else that is not built yet is ranked in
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
searches and routes without going back to the server, except in two kinds of store:
large "catalogue" stores (the three examples), where search and shelf planograms are
served by the API, and — since this round — any store with more than 2,000 items, whose
map carries its first 2,000 and fetches the rest a page at a time. Every request that
changes something has first passed the cross-site check and a rate limit.

---

## 3. System by system

Status legend: ✅ live and solid · 🟢 built and tested, waiting to deploy · 🟡 works, with an
open caveat · 🔴 needs action

### 3.1 Sign-in and sessions ✅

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

**Watch-outs.** Tokens issued before the sessions migration carry no `sid`, so everyone
signed in again once when `df58c7c` deployed (R14). Rate limits are the platform's since
2026-12-05: five Rate Limiting bindings count per address across all the Worker's
instances. Each Cloudflare location still counts for itself, the numbers are
approximate, and the limiters that share a binding share one budget (R23).

**The cross-site check (live since 2026-12-05).** Every request that changes something
under `/api` has to prove it comes from the site itself, before anything touches the
database. A request the browser marks `Sec-Fetch-Site: cross-site` is refused outright.
So is one whose `Origin` is another site's — a sibling subdomain included, where the
session cookie does travel. The answer is 403 `Cross-site request refused`. Stripe and
Shopify webhooks (checked by signature) and the `v1` API (opened with an API key) are
exempt. A request that carries neither header is not a browser and passes.

### 3.2 Teams and roles ✅ with an activity log since 2026-12-05

An owner invites people by email. The invitation link works for 48 hours and only for the
invited address; the person signs in, accepts, and a role is then enforced on every route.
Five roles: **owner** and **manager** (map and catalogue), **layout** (map only), **stock**
(catalogue only), **viewer** (read only). Ownership is always checked by walking up to the
store, so a guessed id reaches nothing.

**Who did what.** The Worker now keeps a log per store, with twelve actions: inviting,
removing or changing the role of a member; a member joining; deleting, duplicating or
importing a store; connecting or disconnecting Shopify; a sync started by hand; and
creating or revoking an API key. An entry is written only once the action has succeeded,
never when it was refused. A key is logged by its label and prefix, never the key itself.
Managers and owners see the latest 30 as "recent activity" in the Team modal
(`GET /api/stores/:id/audit`), and the roster says who invited each member. A deleted
store's history outlives it. The log makes one thing visible: a **stock**-role member
has always been able to create API keys for the store, and still can; only the owner can
revoke one (R24).

### 3.3 The editor (2D map) ✅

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

**Import from a CSV file (live since 2026-12-05).** The import now sits under
**Products** in the editor — **⇪ Import CSV**, beside the CSV export — where owners
looked for it; the Stock page's button opens the same dialog. A file is dropped on it or
pasted in, and nothing is sent until the owner has seen a preview: which column feeds
what, which are ignored, the first rows, and how many requests it will take. Afterwards
every row that needs a look is listed with what to do about it, and the failed rows can
be copied out as CSV, to fix and import again. One behaviour changed on purpose: an empty
`Stock` cell now means "no count". It used to mean zero, so re-importing a file zeroed
every count that the file left blank. §3.16 has the server side.

### 3.4 The 3D view ✅ classic engine · 🟡 WebGL engine: live, on by default and guarded since 2026-12-05; measured only with software GL (R17)

**What it does.** A walk-around 3D view of the same floor, with stocked shelves and a
route ribbon. A camera flight along the route was written, switched off, and has now
been removed; selecting an item draws the route and nothing moves on its own.

**Two engines draw the same picture**

- **Classic** (`frontend/src/lib/` — `camera3d`, `faces`, `sceneBuild`, `bsp`,
  `classicRenderer`, `overlay`, `labels` and `pickFixture`, imported through the short
  `render3d.ts` barrel): a software renderer written for this
  project, on Canvas 2D, with no WebGL and no 3D library. The camera
  orbits a target point on the floor using yaw, pitch and distance. Faces are depth-ordered
  once per data change with a BSP tree, so each frame only projects, clips and draws
  polygons.
- **WebGL** (`frontend/src/lib/threeScene.ts`): three.js draws the very same faces as
  merged meshes, and the depth buffer takes the place of the BSP. It is loaded on demand,
  as a lazy chunk (≈530 KB, 134 KB gzipped), and only when a 3D view opens with WebGL
  chosen.
- **One overlay for both.** Labels, markers and hit positions come from `drawOverlay` in
  `frontend/src/lib/overlay.ts`. With WebGL, the raster is drawn on a canvas of its own (`.map3d-gl`) and
  the overlay on a transparent Canvas2D above it, so taps, hover cards and labels behave
  the same in either.
- **Names on the floor (live since 2026-12-04).** An aisle's name is written
  along its strip in capitals, as the 2D map has it — the number alone where the strip is
  too short on screen for the whole name — at any distance, and never over a marker or its
  label. Three things had kept them off the default 3D view of a big store: a 200 m cull
  that dropped the far half of the floor, every name measured in the font of the label
  before it, and names tested as axis-aligned boxes, so a diagonal name crowded out its
  neighbours. On Home Depot's default view 41 of 43 aisles are now named (none were); on
  Walmart all 16, on desktop and phone.
- **Who uses which.** The shopper's 3D view follows a per-device preference
  (`getEnginePref` in `frontend/src/lib/prefs.ts`; WebGL unless this device chose
  otherwise). The switch is on the map, above the zoom buttons, and in Settings → "3D
  renderer". The editor and the home-page carousel always use the classic engine.
- **Fallback.** No WebGL2, or a lost context, hands the map back to the classic engine
  (`onEngineUnavailable`), and that device stays on classic from then on.
- **A slow device switches itself (live since 2026-12-05).** No real phone had been
  measured, so the guard is the per-device decision: `frontend/src/lib/frameGuard.ts`
  times WebGL frames only in the second and a half after a pointer or wheel event on
  the map, in a visible tab. A frame slower than 40 ms counts as slow. No verdict is
  given before 60 frames across three separate interactions; then, if 30% of the frames
  were slow or their mean is over 40 ms, the map switches to the classic engine once
  and says why: "Switched to the classic 3D engine — WebGL ran slowly on this device.
  The WebGL button on the map switches it back." The guard then stays retired on that
  device — the button does switch it back, and a person's choice is never
  second-guessed. Settings shows the same measurement ("WebGL · 11 ms per frame"), so
  the owner can read real numbers off a real phone.
- **Big stores no longer wait on the BSP (live since 2026-12-05).** The classic engine
  orders its faces with a BSP tree, and on a big floor the trees are enough work to
  hold up the first frame. They are now built in short slices while the browser is
  idle (`frontend/src/lib/idleWork.ts`, at most 8 ms a slice). A store with fewer than
  3,000 faces still to order builds its trees at once; the editor always builds at
  once. Each layer of the scene keeps its own tree, so a change to the stocking
  re-orders the solids alone, never the floor or the grid. While a build runs, the map
  goes on drawing the last trees it had; only a floor's very first frame has nothing
  to show, and then it says "Preparing the 3D view…".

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

### 3.5 Products, pins and item groups ✅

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

### 3.6 Planograms ✅

**What it does.** A front elevation of one shelf — bays and rows — with each product's
facing where its pin puts it. Three view modes: a schematic diagram, photo plus name, and
image tiles where the photo is the facing. The owner picks a default per shelf; shoppers can
switch for their session.

**How it works.** The planogram is computed in the browser from the shelf's pins: the row
comes from `shelf_level`, the position along the shelf from where the pin sits on the
shelf run, the width from `w`.
The shopper's view closes gaps between facings; the editor shows true positions. Large
catalogue stores get a shelf "window" from the API instead.

**Photo frame and rotation (`95d6cec`).** Each photo keeps its own proportions, stands on
the shelf board, and has its border drawn around the image itself. In the editor a Rotate
button turns a selected photo a quarter at a time, and the turn survives moving the pin.
The planogram editor is reached from a pin's panel: click the shelf group's pin on the map,
then **Edit planogram**. A row of facings wider than the shelf is scaled down together
instead of piling up. A turned photo is clipped to its upright frame, not to a frame
turned with it — the rounded clip used to turn with the photo and cut off the top and
bottom of a photo set upright (fixed; live since 2026-12-04).

**The homepage card** (`ShelfCard` in `frontend/src/components/Landing.tsx`). The two best
demo shelves, chosen for photo coverage and for how well their size reads on a card
(`usePlanogramPicks`), shown stocked as runs of facings with price labels. **Edit
planogram** is a local sandbox — drag, resize, rows, length, and since `df58c7c` a Rotate
button, which turns the photo for the item's whole run (one sideways facing between upright
neighbours reads as a glitch). Nothing is saved.

**A planogram is only as good as its photos.** The Screwdrivers & Plier Sets shelf reached
the homepage with a 440×97 photo of one screwdriver lying flat, which shrank to a sliver in
every planogram. Its two weakest photos were re-picked through the same openly-licensed
pipeline as the rest (`worker/scripts/fetch-demo-photos-cc.mjs`), credited in
`worker/demo-products/ATTRIBUTION-CC.md`, and loaded into the live database with
`npm run photos -- --remote`.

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
barcode match too. A result always shows the product's photo, or its category dot when it
has none — the toggle that used to hide the photos is gone (live since 2026-12-04).

**Big catalogues page (live since 2026-12-05).** The public payload used to carry every
product, and a big enough store made it too heavy to send. It now carries the first
2,000 by name and a `products_page` that says where the rest is asked for;
`GET /api/public/stores/:slug/products` serves the rest 200 items at a time, each page
cached at the edge for a minute. The shopper sees "Show more products" and the list
grows as pages arrive. A store that pages is searched on the server, like a catalogue
store. A page's cursor carries the store's version: if the store was edited while the
page was on its way, the next page answers 409 and the map reloads. No example store is
big enough to page — the largest, Walmart, has 1,100 products — so the live site has not
shown this to a shopper yet. The integration suite has, on a generated store of 120,000
items (§4).

### 3.9 Search analytics ✅

Most searches never reach a server, so the browser sends a small report after a search
settles and when a result is clicked. The server stores the query text, the hit count and
the clicked product — no IP address, no user — and the owner sees top searches, daily
counts, click-through, and the valuable list: **searched for and not in the store**, each
one a click away from "Add as item".

### 3.10 Item reports ✅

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

### 3.13 Photos and the storage meter ✅ live since 2026-12-04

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

### 3.14 Billing: the Photo plan 🟡 live, but not sold until Stripe is configured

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
6. **Manage payment (live since 2026-12-05).** While the plan is active — ending or not
   — the plan dialog offers **Manage payment**. It asks `POST /api/auth/plan/portal` for
   a link to Stripe's Customer Portal, where the owner changes card or downloads an
   invoice, and sends them back to the page they were on. The Worker only asks Stripe
   for the link; the portal's pages are Stripe's. An account with no billing history
   gets 409; if Stripe cannot be asked, 502 with a plain message. Like checkout, the
   route is rate-limited and needs a signed-in account.

**What it needs in production.** Three secrets — `STRIPE_SECRET_KEY`,
`STRIPE_PHOTO_PRICE_ID` and `STRIPE_WEBHOOK_SECRET` — and a webhook endpoint at
`POST /api/webhooks/stripe` listening to `invoice.paid` and the three subscription events.
With no key or no Price the plan is explained in the dialog but not sold
(`providers.photoPlan.available` is false). A wrong Price fails closed: checkout answers
502, and the reason goes to the Worker's log. A missing webhook secret does not stop a
sale, but Stripe's renewals and cancellations then get a 503 and never reach the account
(R16). Two more switches live in Stripe's dashboard, not in this code: the Customer
Portal has to be activated there before **Manage payment** can work, and "Send emails
when card payments fail" decides whether Stripe mails the owner when a renewal fails.
As far as this review knows neither is done yet, and nothing here has been checked
against the real service (§6.6).

### 3.15 Demo seeding ✅ ownership guard live since 2026-12-04

**How it works.** Three example stores — Walmart, Home Depot and a Convenience Store — are
built from specs (`worker/scripts/demo-specs.mjs`, `worker/scripts/demo-catalog.mjs`) with
the whole catalogue stocked, priced and photographed. The seeder runs on **every cold
start** unless `SEED_DEMO` is `"false"`, and brings a demo store up to date when its spec
changed.

**The bug it had (R1, closed 2026-12-04).** Each run first retires seven slugs the seeder
no longer uses: `sunrise-grocers`, `freshmart-downtown`, `annex-market`,
`harbor-warehouse`, `megamart-central`, `maple-corner`, `grand-mart`. In the code that was
live until then it deleted whatever store holds the slug, whoever owns it. Slugs are made
from store names, so a customer who names their store "Grand Mart" or one of the other six
gets that slug, and the store — floors, products, pins, everything — was deleted the next
time the Worker started cold.

**The fix (`95d6cec`, live in `df58c7c`).** The seeder now acts only on stores owned by a
demo account
(`provider = 'dev'` with an `@storemap.demo` address). A customer's store on a retired slug
is left alone, and an example store that someone claimed under their own sign-in is never
rebuilt or filled in. The Worker's tests cover both cases (`worker/test/rebuild.test.ts`)
and fail on the old code.

### 3.16 Import, export, stock and API keys ✅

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
- **CSV.** Products can be imported from a CSV file, with common column names recognised —
  since 2026-12-05 from the editor's Products tab as well as the Stock page (§3.3). The
  dialog sends a file in requests of 2,000 rows each; the Worker takes at most 5,000
  lines in one request, the header included, and refuses a larger one whole — with a
  message that says "5,000 rows", though 4,999 is the most a file can carry. The rows
  are written in a few large database batches, in the file's order and by the same
  matches as before: a SKU updates the product that has it, then a barcode, then a
  name among the products without a SKU. The largest request is about forty database
  calls, where writing a row at a time was thousands.
  The answer is `{ imported, total, errors, errors_more }`: `errors` holds at most 500
  problem rows, each with its line number as the spreadsheet numbers lines and what to
  do about it, and `errors_more` is how many problem rows there are beyond those. A
  blank line is not counted, so the line numbers agree with the spreadsheet only
  while the file has none. A request is not one
  transaction: if a later batch fails, the rows of the batches before it stay imported —
  no test covers that case. The dialog stops after three failed requests in a row. The
  export, `GET /api/stores/:id/catalog.csv`, streams a page at a time instead of being
  built whole in memory, but it can still out-grow what one import request takes (R21).
- **Stock.** Quantities per product, and a log where every change writes exactly one
  movement row. Since 2026-12-05, setting a count that is already right writes no
  movement — it used to add one — so a file imported twice leaves no trace the second
  time. An empty `Stock` cell in a file means "no count"; it used to mean zero.
- **API keys.** Per-store keys for the `v1` API. Only a SHA-256 hash is stored; the owner
  sees a prefix, and a key can be revoked and shows when it was last used. Since
  2026-12-05 every key created or revoked is in the store's activity log (§3.2). Any
  member with catalogue access — so a **stock**-role member too — may create a key; only
  the owner may revoke one (R24).
- **The `v1` lists page (live since 2026-12-05).** `GET /api/v1/products` and
  `GET /api/v1/stock` answer `{ products, next }` and `{ items, next }`: up to 2,000 rows
  in name order, `next` a cursor that asks for the page after, and null on the last one.
  `limit` is a whole number from 1 to 2,000 (more is 2,000); a cursor this API did not
  issue is refused with 400. A whole store in one body was tens of megabytes at catalogue
  size.

### 3.17 Shopify sync ✅ code live · 🟡 never connected to a real shop

Each store connects itself in the editor (Store → Shopify) with a custom app's Admin API
token. The token is sealed at rest with AES-GCM. A sync pulls variants through Shopify's
GraphQL Admin API, matches them to products by SKU, barcode or name, and writes stock.
Webhooks are verified by HMAC over the raw body and deduplicated by event id: a new order
reduces stock, an inventory update sets it. Connected stores re-sync every hour. All of this
is tested against a stub Shopify API; it has never run against a real shop.

**Watch-outs.** A Shopify event that fails mid-processing is logged and answered with a
success code, so Shopify will not resend it.

**Unchanged this round, on purpose.** A sync still writes one product at a time and asks
Shopify for at most 40 pages of 250. A rewrite — one write per variant, paged, inside
D1's limits on a big shop — was begun and then paused: its notes are kept outside the
repository, and none of its code is here (R22). Migration `029` lays one stone for it, a
column for Shopify's inventory-item id that nothing writes yet. One gap the movement log
shows plainly: when several variants share one SKU they all land on the same product,
each sets its count in turn, and the log records every change.

### 3.18 Deployment, security and operations 🟡

- **Deploying.** `npm run deploy` in `worker/` runs `worker/scripts/deploy.mjs`: it
  builds the site and then runs `wrangler deploy`, so code and site ship together, and
  since 2026-12-05 both carry the commit's sha as their release. When a Sentry auth
  token is set the script also builds once more to upload source maps for that release;
  if the upload fails it warns and goes on. `npm run deploy -- --dry-run` runs the whole
  chain without deploying. Static files are served from Cloudflare's edge; only `/api`,
  `/uploads`, `/media`, `/s/*` and the SEO files invoke the Worker (`run_worker_first`
  in `wrangler.jsonc`). Database migrations run automatically at boot. Nothing deploys by
  itself: committing and deploying are separate steps, and CI never deploys.
- **Running locally.** `npm run dev` in `worker/`, or `npx wrangler dev` from the repo
  root, serves the built SPA and the API on `http://localhost:8787` with a local D1 and R2.
- **Migrations.** One numbered list, `MIGRATIONS` in `worker/src/migrate.ts` — 29 today.
  This round adds three: the activity log (027), the catalogue's name order (028) and a
  Shopify inventory-item id (029). Each is written to be safe to run twice, because two
  cold starts can race.
- **Who may call.** Every request that changes something passes the cross-site check, and
  the open or expensive routes sit behind a rate limit (§3.1). Since 2026-12-05 the
  limits are counted by five Rate Limiting bindings in `wrangler.jsonc` — Cloudflare's
  own counters — instead of a tally inside each Worker instance, so a limit now holds
  across instances.
- **Headers.** The Worker deliberately sends no Content-Security-Policy, because the page's
  inline pre-paint theme script would break. It does send `X-Content-Type-Options`,
  `X-Frame-Options: DENY`, a strict referrer policy, and a permissions policy that allows
  geolocation only from the site itself — for the directory's "near me".
- **CI** (`.github/workflows/ci.yml`) runs three jobs on every push: `frontend` (lint,
  tests, build), `worker` (which builds the SPA first, then lints, typechecks and tests,
  then runs a non-blocking dependency audit) and `e2e` (which installs the frontend's
  and the Worker's dependencies, because the suite builds the SPA and boots the real
  Worker). The Worker job ends by uploading source maps, but only when a Sentry token is
  set among the repository's secrets.
- **The hourly cron** runs three jobs in order: re-sync the stores connected to Shopify,
  drop expired sign-in sessions, and take a backup when the newest is over 20 hours old.
  The backup runs last, and a failure there is logged and reported without failing the
  cron.
- **Dependencies** are few: Hono; React, a router, a QR library, the Hanko widget, three.js
  and two fonts. Stripe, Shopify, R2 signing and the token logic are written by hand with
  no SDK.

### 3.19 Documentation ✅ — two documents not updated this pass

IMPROVEMENTS.md is re-ranked for this round (status and ranking). ARCHITECTURE.md,
CODE_REFERENCE.md, INFRASTRUCTURE.md, `worker/README.md` and this review describe what
this round added — the cross-site check, the Rate Limiting bindings, backups, error
tracking, the activity log, the paged lists and the idle 3D build — and `worker/README.md`
has the settings a deploy needs, the deploy chain and the backup commands. The root
README no longer carries local setup or deploy steps; local setup is to be written up
separately. Two documents were left as they were in this pass, and so still describe the
code before this round: the deploy runbook and the quiz. Every file path these documents
cite was checked to exist.

### 3.20 The safety nets: backups and error tracking ✅ built and live · 🟡 a first dump in the bucket, none restored from it yet; no reports sent

**Backups (live since 2026-12-05).** The hourly cron takes one when the newest is over
20 hours old: a compressed SQL dump of the whole database, written to the media bucket
under `backups/`, and the last 14 are kept. The dump is planned before a row is read,
so that it fits one cron run on the Free plan's limits; whatever does not fit is left
out and named in the manifest, never guessed at. The `media` table — the example
stores' photos, which live in the database — is left out on purpose (it is reloaded
from the repository), and so is the search index, which is rebuilt on restore. A
manifest of what was taken (when, and how many rows of each table) is stored twice: in
the object's metadata and as the last line of the file. `GET /api/health` reports the
newest one, its age and how many are kept — since the deploy of `2ba45aa`. The first
production dump was written at 17:00:06 UTC on 2026-12-05, by the cron while the
previous version (`17596edb`) was still serving. A restore is
three commands — fetch the object from the bucket, unzip it, apply it to the database
with `wrangler d1 execute`; `worker/README.md` has them, and they replace every table
the dump names — and `worker/scripts/restore-drill.mjs` proves a dump
comes back into a throwaway database with the same row counts. A dump holds everything
D1 holds — the session secret and the Shopify credential key included — so it is to be
treated exactly like the database. What is not done: the drill has only ever run on
dumps made locally, never on one read back from the real bucket, and R2 versioning —
which would bring back a deleted or overwritten file — is one command not yet run
(R20).

**Error tracking (live since 2026-12-05, sending nothing).** A request that fails with a
500, a webhook that throws and a cron that fails are reported to Sentry or GlitchTip
(`worker/src/errors.ts`), and a page that throws while rendering is reported from the
browser too (`frontend/src/lib/reporter.ts`). Nothing is sent unless `SENTRY_DSN` is set
on the Worker and `VITE_SENTRY_DSN` was set when the site was built. The deployed site
was built without one — its main bundle holds no tracking address — so today a failure
is still one line in a log. A report carries the error, where it happened and the
release it ran on, and deliberately nothing else: no request body, no cookie, no query
string, and an email or an IP address in a message is masked. Each side sends at most 20
reports a minute, and a slow tracker never delays the request. Nothing has been checked
against a real Sentry project (R19).

**Deployment facts for this round.** On its first request the live Worker ran
migrations 027–029, and its schema now ends at `029-shopify-inventory-item`.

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

- **A few very large files — smaller than they were, still large.**
  `frontend/src/components/MapCanvas.tsx` is 1,951 lines, `EditorPage.tsx` 1,494 (from
  4,156: its panels and hooks now live in `components/editor/`), `ViewerPage.tsx` 1,547
  (1,399 before this round added the paged list and the engine notice), `Map3D.tsx`
  1,086 (1,016). The old 1,768-line `render3d.ts` is eight modules behind a 25-line
  barrel, and `worker/src/seed.ts` went from 1,862 lines to 420 when the example plans
  moved to their one source, `worker/scripts/demo-specs.mjs`. `MapCanvas.tsx` is the one
  that is still a lot for a file.
- **Lint is at zero errors, not zero warnings.** 50 `no-explicit-any` warnings remain in
  the Worker (JWT claims, and the Stripe, Shopify and test internals), and 20 effects in
  the frontend carry `eslint-disable-line react-hooks/exhaustive-deps` — mostly in
  `MapCanvas`, `Map3D` and `ViewerPage`. Each hides a dependency the effect reads on
  purpose; making the list honest changes when the effect runs, so they were left. This
  round added none on either side.
- **Two 3D renderers.** They share one set of faces and one overlay, but every drawing
  change now has to look right on both (R17).
- **The editor is not finished at catalogue scale (R21).** The public side now pages;
  the owner's side does not. The editor's boot request returns a whole catalogue — 62.7
  MB at 120,000 products — and the Stock page 20.6 MB. The CSV export can out-grow what
  one import request takes. That work was started and paused.
- **Some writes do not refresh the cached map (R25).** Adding or removing a pin, a CSV
  import and the `v1` API's writes change the database without purging the store's
  public payload, so a shopper can see the map as it was up to five minutes earlier.
  The map, catalogue, photo, floor and plan routes do purge it.
- **Rate limits are approximate (R23).** They are Cloudflare's own counters since this
  round. Each Cloudflare location counts for itself, the figures are not exact, and the
  limiters that share one of the five bindings share one budget.
- **Bundle size.** The main bundle is 464 kB raw and 156 kB gzipped on this round's build
  (450 and 151 before it; 652 before the owner pages became lazy chunks). Chunks that
  load only when needed: three.js (530 kB raw, 134 kB gzipped), the sign-in widget
  (169 kB raw, 47 kB gzipped), the editor (126 kB raw, 39 kB gzipped), and the
  dashboard, stock, directory, sandbox, team and CSV-import pages (4–15 kB each).

| Suite | Runner | Count | Covers |
|---|---|---|---|
| `worker/` unit | Vitest, real SQL over a SQLite-backed D1 double (`worker/test/helpers/d1.ts`); the routes in process through the real Hono app (`worker/test/helpers/api.ts`) | 422 in 34 files | auth routes, sessions, the photo meter, the plan, its webhooks and the Customer Portal, migrations and bootstrap, seeding and rebuilds, Shopify, Access and token checks, the stored photos, SEO, backups and the restore of a dump, the audit log, error reports, the cross-site check, the deploy and source-map scripts; and the routes themselves — who may do what, what each field accepts, deleting and duplicating a store, the public search and its limit, the paged public payload, the CSV import against the row-at-a-time path, the `v1` lists, the transfer bundle |
| `worker/` integration | Vitest, the real Worker runtime through Wrangler's harness (`worker/test/harness.ts`), in 10 files under `worker/test/integration/` | 64 | the service and its headers, the built SPA, sign-in and sessions, ownership, metered photos, bundle import, a Shopify event delivered twice, the Photo plan end to end (20); a backup written by the cron, pruned, reported by the health route and restored into a second Worker — a small database and one of 120,000 products (10); a store of 120,000 items — its pages, its search, an item's route (6); the item pages of a big store and the 409 on a changed store (6); the CSV import and the export on real D1 (5); the Customer Portal (4); the rate-limit bindings (3); the cross-site check on real headers (2); error reports leaving the Worker (2); the audit log's route and roles (6) |
| `frontend/` | Vitest (jsdom) + `tsc --noEmit` + build | 666 in 53 files | geometry, routing, both 3D engines and the BSP's idle build, the frame guard and the engine preference, the paged viewer, the CSV import dialog and its preview, the error reporter, planograms, planogram photos (the Rotate button in the editor and on the homepage card), screen rotation, the editor's hooks (pins, autosave, side panel, product placement, planogram edits, tour), typed meta and elements, components |
| `e2e/` | Playwright, real Worker and real browser | 9 | shopper search → route → 2D → 3D, a multi-stop trip, social tags, Hanko-only sign-in, signing out ends the session, the 3D engine switch, buying the Photo plan against a Stripe stand-in, the plan without Stripe, the editor |

The integration tests and the e2e suite need the SPA built first, because the Worker they
boot serves `frontend/dist`.

---

## 5. Risks and issues, in priority order

| # | Severity | Issue | What to do |
|---|---|---|---|
| **R14** | **Happened 2026-12-04** | The sessions migration ended every existing sign-in, once. A token issued before it carried no `sid`, and `currentUser` insists on one, so it was rejected. Nothing else changed — stores, photos and plan state are untouched. | Expected, not a bug. Anyone who was signed in signs in again with Hanko and reloads the dashboard. |
| **R15** | **Medium — live since 2026-12-04** | Product photos are metered in production. | Nobody began over their allowance: photos already stored when the migration ran started at 0 on the ledger, so only new uploads count. Every account has 200 MB, and a full one gets a 402 with a plain explanation and a link to the plan. Show the space left before an upload fails (K4 in IMPROVEMENTS.md). |
| **R19** | **Medium — live since 2026-12-05** | Error tracking is built and sends nothing. A failed request, a failed webhook and a failed cron are reported to Sentry or GlitchTip only when `SENTRY_DSN` is set on the Worker, and the browser reports only when `VITE_SENTRY_DSN` was set while the site was built. The deployed site was built without one, and no tracking project has been created as far as this review knows. So a failure in production is still one line in a log tail, and nobody is told. | Create one project at Sentry or GlitchTip. Set `SENTRY_DSN` on the Worker and `VITE_SENTRY_DSN` as a build variable — that one is baked into the site, so it needs a new deploy. Add `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` and `SENTRY_PROJECT` so that reports name their release and the deploy uploads source maps. Then make a request fail on purpose and find it in the project. None of this has been checked against the real service. |
| **R20** | **Medium — live since 2026-12-05; the first dump is confirmed** | Backups run; a restore has never been proved from the real bucket. The first production dump was written by the hourly cron at 17:00:06 UTC on 2026-12-05, and the `backup` field of `/api/health` names it. Nothing watches the job beyond one log line and that field, so a cron that quietly stops is noticed only when someone looks. The drill has only ever run on dumps made locally. A dump holds the session secret and the Shopify credential key. R2 versioning, which would bring back a deleted or overwritten file, is not on. | Run the drill on that first dump once (`worker/scripts/restore-drill.mjs`, from `worker/`, with `--remote --key backups/storemap-2026-12-05T17:00:06.877Z.sql.gz`). Turn on versioning: `npx wrangler r2 bucket versioning enable storemap-media`. Point a pinger at `/api/health`, to notice a `backup` that turns `null` or old. Until the first two are done, "backed up" is a claim without proof. |
| **R16** | **Medium** | The Stripe setup fails safely, but it can still fail. The Worker refuses to sell unless the Price is exactly $2.00 USD billed monthly (`verifyPlanPrice`), and its plan writes are idempotent. But with no key or no Price the plan is not sold at all — the state on item.place at the last check (`photoPlan.available` is false; not re-checked for this review); a mistyped `STRIPE_PHOTO_PRICE_ID` makes every checkout answer 502, with the reason only in the Worker's log; a missing `STRIPE_WEBHOOK_SECRET` lets a sale through, then ignores Stripe's renewals and cancellations (the webhook answers 503); and **Manage payment**, new since 2026-12-05, will answer 502 until the Customer Portal is switched on in Stripe's dashboard. | Create the Price as recurring $2.00 USD a month, set the three secrets, register the endpoint for `invoice.paid` and the three subscription events, switch on the Customer Portal and "Send emails when card payments fail" in the Stripe dashboard, and make one test-mode payment end to end. Then `GET /api/auth/me` must report `photoPlan.available` as true, and **Manage payment** must open Stripe's portal. |
| **R17** | **Medium** | The WebGL engine is the default, and no real phone has ever been measured — only software GL on a desktop. Since 2026-12-05 a frame guard switches a device to the classic engine when WebGL draws slowly on it, so the worst case is a few slow drags, not a slow map for good. The guard's line — a frame slower than 40 ms — has not been checked on a real phone either, and WebGL is never measured outside a drag. Devices without WebGL2, and any lost context, fall back to the classic engine; the editor and the home-page carousel stay classic. It is still a second renderer to maintain. | Keep three.js to one file (`frontend/src/lib/threeScene.ts`) plus the shared overlay, and keep `frontend/src/lib/threeScene.test.ts` pinning its camera to the classic projection. Measure on real phones: after a drag, Settings → "3D renderer" shows "WebGL · N ms per frame", which is the number to collect. Then settle the default and the guard's line (K1 in IMPROVEMENTS.md). |
| **R21** | **Medium — work paused** | The editor is not finished at catalogue scale. The public side pages now; the owner's side does not. The editor's boot request returns a whole catalogue — 62.7 MB at 120,000 products — and the Stock page 20.6 MB. The CSV export can grow past what one import request takes, and a store past 20,000 products can be exported as a bundle but not imported back, because the bundle import refuses more. The parts that shipped — the public payload's pages, the bulk CSV import, the paged `v1` lists — are live; the work on the editor itself was started and paused on request. | Resume it as one piece of work: page the editor's lists the way the public payload pages, and make the export, the import and the bundle agree on one size. Until then, keep the biggest real catalogue well below the scale the tests use. |
| **R22** | **Low — work paused** | The Shopify sync was to be rewritten for big shops — one write per variant, paged, inside D1's limits — and was paused. The code is as it was: a sync writes one product at a time and can spend six database calls on each. Variants that share a SKU land on the same product, each setting its count in turn. Nothing of the rewrite is in the repository. | Leave it until a real shop is connected (R11) and its size is known. Migration `029` already has the column the rewrite needs. |
| **R5** | Medium | The rotate screen was tested only in a desktop browser emulating a phone. On real devices the safe-area padding (notch, home bar) is expected to sit on the wrong edges when turned (not tested), and the turned layout still uses phone-width rules. | Try it on a real phone. |
| **R25** | Low | Some writes do not refresh the cached map. Adding or removing a pin, a CSV import and the `v1` API's writes change the database without purging the store's public payload, so a shopper can see the map as it was up to five minutes earlier. The map, catalogue, photo, floor and plan routes do purge it. | Purge the store after those writes too — `touchStore` in `worker/src/ownership.ts`, called after the write, is all it takes — and add each route to the test that checks a purge. |
| **R24** | Low | A **stock**-role member can create API keys for the store — the `v1` API can then change stock and products from outside — although the role's description is "adjust stock, edit products". Only the owner can revoke a key. Since 2026-12-05 every key created is in the activity log, so the owner can see it. Small and old: the CSV cap's message says "5,000 rows" while 4,999 is the most a file can carry. | Decide whether **stock** may hold keys. If not, raise the gate on key creation to manager; if yes, say so in the Team panel. Either way, make the cap's message count the header. |
| **R23** | Info | The rate limits are Cloudflare's since 2026-12-05, so they hold across the Worker's instances — but each Cloudflare location counts for itself, the numbers are approximate, and the limiters that share one of the five bindings share one budget: the Photo plan's routes, floor-plan uploads and item reports all draw on `RL_STRICT` (20 a minute), and product photos and the geocoder on `RL_IMAGE` (30 a minute). | Accept it. If one route is ever starved by another on the same binding, give it a binding of its own in `wrangler.jsonc`. |
| **R18** | Low | three.js is a large second download: its chunk is ≈530 KB, 134 KB gzipped. | Already contained: the chunk is lazy-loaded, and only when a 3D view opens with WebGL chosen, so a visitor who stays in 2D never downloads it. Keep nothing in the main bundle from importing it. |
| **R11** | Info | Shopify has never run against a real shop. | Connect one store when you have a custom app token. |
| **R12** | Info | A Shopify event that fails mid-processing is not retried. | Consider recording failures on the integration and showing them in the editor. |
| **R13** | **Resolved 2026-12-04** | Dragging the 3D view was slow on the largest example stores. Each camera move re-ran React, and because `ViewerPage` passed a fresh `elements.filter(...)` to the map on every render, the whole scene and its BSP were rebuilt and every pin's shelf anchor recomputed — although none of that depends on the camera. | Fixed for both engines, and live since 2026-12-04: `floorEls` is memoised in `ViewerPage.tsx`, pin anchors are memoised (`pins3d`), the stocking is its own layer (`stockFacesList`), and camera moves go through `moveCam` (§3.4). Measured per pointer move under a 6× CPU slowdown, on Walmart / Home Depot: about 200–300 ms before, 2.2 / 2.5 ms on WebGL and 24.8 / 33.9 ms on classic after. |

**Closed or retired**

| # | Was | Now |
|---|---|---|
| R1 | The deployed seeder deleted stores by slug without checking who owns them (§3.15) | Fixed in `95d6cec`; live since the deploy of `df58c7c` on 2026-12-04 |
| R9 | The reference docs mostly described the removed server | ARCHITECTURE.md and CODE_REFERENCE.md were rewritten for one engine (§3.19) |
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
| `4f14bb8` shopifyuberadd | 2026-12-02 | Six-feature batch: shop-a-list, search analytics, item reports, store directory, any-building vocabulary, Shopify (69 files, +5,468) | Yes, since 2026-12-02 |
| `95d6cec` stripeadd | 2026-12-02 | The 13-item batch and the seeder ownership guard (48 files, +2,416). Its billing code has since been replaced by the Photo plan | Yes, since 2026-12-04 |
| `03a3472` devremove | 2026-12-04 | The bot check removed (3 files, −161) | Yes, since 2026-12-04 |
| `d6c9321` renderchange | 2026-12-04 | One engine: the second server, its deploy kit and its in-app page removed, with the per-plan photo gate and the dev and demo logins; demo scripts and photos moved under `worker/` (837 files, +1,477 / −10,483) | Yes, since 2026-12-04 |
| `a406dd9` efdfdf | 2026-12-04 | The Photo plan, the photo meter, sessions, validated bundle import, the WebGL engine and the R13 fix; the test harness, the integration suite, new e2e journeys and CI; IMPROVEMENTS.md (83 files, +3,845 / −1,141) | Yes, since 2026-12-04 |
| `df58c7c` planogramrotate | 2026-12-04 | The documentation pass for one engine; Rotate on the homepage planogram card and its header fix; two demo photos re-picked (20 files, +3,077 / −1,568) | Yes — deployed 2026-12-04 as Worker version `72dbf495` |
| `8eefe55` lintrefactor | 2026-12-04 | The four shopper-view fixes; the CI e2e job fixed, ESLint and the unused checks; the bug fixes; the refactoring of the editor, the 3D engine and the Worker (156 files, +13,581 / −8,652) | Yes — deployed 2026-12-04 as Worker version `420174cc` |
| `9f8f8a9` Rename project to 'item.place' and simplify README | 2026-12-04 | README only: the title and two trimmed sentences, edited on GitHub | Nothing to deploy — the README is not served |
| `534d865` cijourney | 2026-12-04 | The editor's end-to-end journey reads its click points off the map (1 file) | Nothing to deploy — a test only |
| `fc36137` reviewlive | 2026-12-04 | Docs only: this review's notes on what was live (3 files) | Nothing to deploy — documentation |
| `1b99782` safetyandscale | 2026-12-05 | Safety and scale: the cross-site check, Rate Limiting bindings, backups, error tracking, the activity log, CSV import under Products with bulk writes, paged lists for big catalogues, the idle 3D build and the frame guard, the Customer Portal; migrations 027–029 (104 files, +14,996 / −329) | Yes — deployed 2026-12-05 as Worker version `17596edb-c68e-4a5e-8eb0-3fa728226cf8` |
| `0fd670a` noticecopy | 2026-12-05 | The wording of the viewer's engine notice, and its test (2 files) | Yes — deployed with the next commit, 2026-12-05 17:33 UTC |
| `2ba45aa` healthbackup | 2026-12-05 | `/api/health` reports the newest backup (`backupStatus` in `worker/src/backup.ts`), with one unit test and one on the real runtime (4 files) | Yes — deployed 2026-12-05, 17:33 UTC, as Worker version `438ca888-1c5a-4c03-81c3-a487bfc1fa5e` |

The first five commits went live in one deploy. On its first request the live database ran
migrations 024–026; its six stores (the three examples and three customer stores) and
1,965 products were the same before and after. The demo photos were then loaded into it:
20 written (the 18 the live database lacked and the 2 re-picked below), none removed.

`8eefe55` then went live in a second deploy, with no new migration: the live database's
schema stayed at `026-sessions`. The three example stores' public data — counts, ids
and each pin's shelf — was compared before and after and had not changed.

`1b99782` went live on 2026-12-05 as Worker version
`17596edb-c68e-4a5e-8eb0-3fa728226cf8`. On its first request the live database ran
migrations 027–029; its schema now ends at `029-shopify-inventory-item`. The three
example stores were the same before and after — Walmart 179 elements / 1,100 products /
1,100 pins, Home Depot 363 / 704 / 704, Convenience Store 65 / 160 / 160 — and a
cross-site POST was refused with 403.

`0fd670a` and `healthbackup` then went live together in one deploy — as `2ba45aa`,
Worker version `438ca888-1c5a-4c03-81c3-a487bfc1fa5e`, at 17:33 UTC on 2026-12-05 —
with no new migration. That deploy ran from a tree whose only uncommitted changes were
documents, so the deployed code is exactly `2ba45aa`'s. Because the tree was not clean,
the build's stamp is the build time rather than the commit; that only matters for
matching source maps, and no tracker is configured. The first production dump had been
written an hour before, by the cron on the previous version, and the new
`/api/health` reports it: `backup: { newest:
"backups/storemap-2026-12-05T17:00:06.877Z.sql.gz", taken_at:
"2026-12-05T17:00:06.877Z", age_hours: 0.6, kept: 1 }`. After the deploy the three
example stores are byte-identical to before the round's first deploy, the home page
serves the new build, and a cross-site POST answers 403. Nothing is left on `main`
undeployed.

### 6.2 Feature tracker

| What | Status | To finish it |
|---|---|---|
| One engine: the second server and its mirroring rule removed; demo scripts and photos moved under `worker/` | ✅ | — |
| Seeder ownership guard (fixes the live deletion bug) | ✅ | — |
| Sign-in sessions: one row per sign-in; Sign out ends it; "Sign out on every device" | ✅ | — |
| Photo meter as a ledger: charged on upload, swapped on replace, returned on remove | ✅ | Show the space left before an upload fails (K4 in IMPROVEMENTS.md) |
| Photo plan: $2.00 a month for 10 GB — checkout, return confirmation, cancel at period end, resume, webhooks | 🟡 live, but tested against a Stripe stand-in only, and not sold while Stripe is unconfigured | The three secrets and the webhook endpoint, then one test-mode payment (§6.6) |
| Bundle import: every image validated, product photos metered, before a row is written | ✅ | — |
| WebGL engine for the 3D map, with a per-device switch and a classic fallback | 🟡 live and on by default; measured only with software GL | Measure on real phones, then settle the default (R17) |
| 3D drag speed on the largest stores (R13) | ✅ | — |
| Dev login and demo login removed | ✅ | — |
| Bot check removed | ✅ | — |
| Test harness, Worker integration suite, new e2e journeys, CI rebuilt around one engine | ✅ | — |
| Docs: IMPROVEMENTS.md rewritten; the reference docs, the deploy runbook, both READMEs, this review and the quiz updated for one engine | ✅ | — |
| Planogram on the homepage card: Rotate in its edit mode, and a long shelf name no longer pushes the button off its line | ✅ | — |
| Demo photos for the Screwdrivers & Plier Sets shelf: a cased screwdriver set and a fanned set of hex keys, both openly licensed | ✅ | — |
| Dashboard: shopper-view and export buttons removed from store cards | ✅ | — |
| Mobile rotate screen (button under the zoom controls) | 🟡 live | Check it on a real phone (R5) |
| Pin Length up to 40 m (2D and 3D) | ✅ | — |
| Product tool renamed "Add item group" | ✅ | — |
| Hints: no arrow-key text; "lock items or drag empty space to pan" | ✅ | — |
| Lock button renamed "Lock" | ✅ | — |
| 3D pinch direction | ✅ | — |
| Tour step 4 opens the panel and highlights its handle | ✅ | — |
| Analytics and Reports moved under the Store tab | ✅ | — |
| Planogram: border around the photo, Rotate button, rows that fit | ✅ | — |
| Homepage planogram example that looks stocked, with price labels | ✅ | — |
| Shop-a-list links (`?list=`) and list builder | ✅ | — |
| Search analytics | ✅ | — |
| Item reports | ✅ | — |
| Store directory with ownership verification | ✅ | — |
| Any-building vocabulary and templates | ✅ | — |
| Shopify sync | 🟡 code is live | Connect a real shop once you have a custom app token |
| Shopper-view round: search results always carry their photo, a one-line top bar on phones, aisle names in 3D, rotated planogram photos no longer cut off | ✅ live since 2026-12-04 | — |
| Safety nets: the CI e2e job fixed, ESLint in both packages, unused checks on | ✅ live — lint at 0 errors (50 warnings left) | Clear the `any` warnings and the 20 hook-dependency suppressions, or accept them |
| Eleven bug fixes: export/import in the signed-in editor, a bundle's pin placement, the migration runner, orphaned crops in R2, the N+1 duplicate, webhook dedupe, the JWKS key lookup, the public search limit, sandbox pin-move parity, the error boundary | ✅ live — each has a test that fails on the old code | The signed-in editor's Export and Import buttons were not exercised in a browser; try them once |
| Refactoring: the editor split into panels and hooks, the 3D engine into modules, typed meta and the element union, lazy routes, dead code removed; Hono conventions and one source for the demo plans in the Worker | ✅ live — no behaviour meant to change | `MapCanvas.tsx` (1,951 lines) is the next file to split |
| CI green on GitHub, e2e job included | ✅ since `534d865` | The editor journey only covers the desktop layout (1280 px wide); at 1024×600 it stops on B11 |
| Cross-site request check on every route under `/api` that changes something | ✅ live since 2026-12-05 | — |
| Rate limits counted by Cloudflare's Rate Limiting bindings (five of them) | ✅ live since 2026-12-05 | Accept that they are per location and approximate (R23) |
| Backups: a dump every 20 hours on the hourly cron, the last 14 kept, a restore drill | 🟡 live; the first production dump is in the bucket (2026-12-05 17:00 UTC) | Run the drill on it, switch on R2 versioning (R20) |
| `/api/health` reports the newest backup | ✅ live since 2026-12-05, 17:33 UTC (`2ba45aa`) | — |
| Error tracking for the Worker and the browser, with privacy masking | 🟡 built and live; sends nothing | A project and its DSNs (R19) |
| Release stamp and source maps on deploy | ✅ in the deploy script | Source maps upload only with a Sentry token (R19) |
| Activity log per store: "recent activity" in the Team modal, "invited by" on the roster | ✅ live since 2026-12-05 | Decide whether a **stock**-role member may create API keys (R24) |
| CSV import under Products in the editor: preview, column mapping, a row-by-row report, failed rows to copy | ✅ live since 2026-12-05 | Make the cap's message count the header (R24); test a failed batch |
| Bulk writes: the CSV import in batches; `setStock` writes a movement only when the count moves | ✅ live since 2026-12-05 | — |
| The public payload pages past 2,000 items; item pages cached for a minute; 409 on a changed store | ✅ live since 2026-12-05 | No example store is big enough to page, so watch the first real one |
| The `v1` lists page by cursor; the CSV export streams | ✅ live since 2026-12-05 | — |
| The editor and the Stock page at catalogue scale | ⚪ not finished — paused; the editor's boot request still returns a whole catalogue (62.7 MB at 120,000 products) | Resume (R21) |
| The Shopify sync rewritten for big shops | ⚪ not finished — paused; none of it is in the repository | Resume once a real shop's size is known (R22) |
| The classic 3D engine builds its trees in idle slices, one tree per layer | ✅ live since 2026-12-05 | — |
| Frame guard: a slow device switches itself to the classic engine once, and says why | ✅ live since 2026-12-05 | Measure on real phones, then settle the guard's line (R17, K1) |
| Stripe Customer Portal ("Manage payment") | 🟡 built and live | Switch the portal on in Stripe's dashboard; never run against real Stripe (R16) |
| The cached map is purged after every write | 🟡 not after a pin change, a CSV import or a `v1` write | Purge on those routes too (R25) |
| Docs: this review, IMPROVEMENTS.md, the reference docs and `worker/README.md` updated for this round; the README's local-setup and deploy sections removed, to be written up separately; the deploy runbook and the quiz not updated | ✅ | The runbook and the quiz still describe the code before this round |
| CI green on `1b99782` (frontend, worker and e2e) | ✅ since 2026-12-05 | The two commits since it have no CI result in this review |

### 6.3 What is not built yet

The ranked list lives in [IMPROVEMENTS.md](IMPROVEMENTS.md), under "What is not built
yet, most important first"; the status of every item is in its "Status (December 2026)"
section. It is not repeated here. Its first items are now the two pieces of work that
were paused this round — the editor at catalogue scale (K6, R21) and the Shopify sync
rewrite (K7, R22) — and then the checks to finish around what shipped: a first backup
confirmed and versioning switched on (K5, R20), a tracking project for the error
reports (J2, R19), the Stripe dashboard switches (K3, R16), the purge on the writes that
skip it (K8, R25), and the real-device measurement of the WebGL engine (K1).

One item the previous review could not verify is now confirmed: imported media goes
through the same image-bytes check as uploads (§3.16).

### 6.4 What this round changed on the live site (deployed 2026-12-05)

**Shoppers see**

- A store with more than 2,000 items opens with its first 2,000 and a "Show more
  products" button; the rest arrives a page at a time. No example store is that big
  yet, so nobody has seen this on item.place.
- On a slow device the 3D map switches itself to the classic engine once and says why;
  the WebGL button switches it back. (The notice's final wording came with `0fd670a`.)
- A big store's 3D view builds its draw order in the background, so opening it no longer
  freezes the page; "Preparing the 3D view…" shows until its first trees are ready.
- Settings → "3D renderer" has a line under the switch: "WebGL · not measured yet"
  until the map has been dragged, then "WebGL · N ms per frame" — or why this device is
  on Classic.
- The plan dialog offers **Manage payment** to a subscriber. It will not work until the
  Customer Portal is switched on in Stripe's dashboard.
- Nothing else moved for shoppers: nobody was signed out, and stores, photos and plans
  are as they were.

**Owners see**

- **⇪ Import CSV** under Products in the editor, with a preview, a column mapping, a
  row-by-row report and "Copy failed rows as CSV". An empty `Stock` cell now means "no
  count".
- The Team modal lists "recent activity", and the roster says who invited each member.
- The Stock page's log: setting a count that is already right adds no movement.

**Behind the scenes**

- Three migrations ran: the activity log (027), the catalogue's name order (028) and a
  Shopify inventory-item id (029).
- Every request that changes something under `/api` passes the cross-site check.
- Rate limits are counted by five of Cloudflare's Rate Limiting bindings.
- The hourly cron re-syncs Shopify stores, drops expired sessions, and takes a backup
  when the newest is over 20 hours old; the last 14 are kept.
- A failed request, webhook or cron is reported to Sentry or GlitchTip once a DSN is
  set. None is, so failures are only logged.
- The Worker and the site carry the commit they were built from, as their release.
- `/api/health` carries `backup: { newest, taken_at, age_hours, kept }`: the newest
  dump, when it was taken, how old it is and how many are kept. The first production
  dump was written at 17:00 UTC on 2026-12-05, an hour before the last deploy.

#### The round before it (deployed 2026-12-04)

**Shoppers and owners see**

- Editor: "Add item group" tool, a "Lock" button, new hint wording, Analytics and Reports
  inside the Store tab, tour step 4 opening the panel, pin Length up to 40 m.
- Planograms: a border around each photo, a Rotate button in the editor's planogram and
  on the homepage card's edit mode, and rows that fit the shelf.
- Homepage: a stocked-looking planogram example with price labels, whose Screwdrivers &
  Plier Sets shelf now shows a cased screwdriver set and a fanned set of hex keys instead
  of a flat sliver and a pale wash.
- Dashboard: store cards without the duplicated buttons.
- Phones: a rotate button under the zoom controls, and pinching in 3D zooms the right way.
- The 3D map: a WebGL / Classic switch above the zoom buttons, and "3D renderer" in
  Settings.
- Account menu: "Photo plan" — 200 MB free, and $2.00 a month for 10 GB, sold only once
  Stripe is configured.
- Everyone who was signed in was signed out once, and signs in again with Hanko.

**Behind the scenes**

- The seeder only touches demo-owned stores.
- Three migrations ran: the photo ledger, the plan, sessions.
- Product photos are metered from then on; photos already stored started at 0.
- The "any email" login route is gone for good, and so is the bot check.

### 6.5 Checks after deploying

**Run against item.place on 2026-12-05, after the round's two deploys.** After
`1b99782`: `/api/health` answered OK, and the live database ran migrations 027–029 on
boot. The three example stores' counts were the same before and after, a cross-site
POST was refused with 403, the two new owner routes answered 401 to an anonymous
caller, and the account accepted the five Rate Limiting bindings. After `2ba45aa`
(17:33 UTC): `/api/health` answers OK and names the first production dump — `backup:
{ newest: "backups/storemap-2026-12-05T17:00:06.877Z.sql.gz", taken_at:
"2026-12-05T17:00:06.877Z", age_hours: 0.6, kept: 1 }` — the three example stores are
byte-identical to before the round's first deploy, the home page serves the new build,
and a cross-site POST answers 403 (§1). Not exercised on the live site: anything that
needs a signed-in account (checks 5–7 below), a store big enough to page, a device slow
enough for the frame guard, and a restore.

About five minutes, all read-only:

1. `curl https://item.place/api/health` → `ok: true`, and `backup` names the newest
   dump with its age in hours and how many are kept. It is `null` only while the
   bucket holds none — which, from now on, would mean the cron has stopped.
2. `curl -X POST https://item.place/api/stores -H 'Origin: https://example.com'` → 403
   `Cross-site request refused`, before any sign-in is asked for.
3. `curl 'https://item.place/api/public/stores/walmart-example/products?cursor=abc'` →
   400 `Bad cursor`.
4. Open a demo store in 3D and drag it. A desktop will almost certainly stay on WebGL —
   the guard is for slow devices.
5. Sign in, open an editor → Products: **⇪ Import CSV** sits beside the CSV button, and
   its preview shows the column mapping before anything is sent.
6. Still signed in, open Team: "recent activity" lists the store's latest actions, and
   each member says who invited them.
7. Account menu → Photo plan: there is no **Manage payment** while the account has no
   plan.
8. Settings → "3D renderer": the line under the switch reads "WebGL · not measured yet"
   until a 3D map has been dragged, then "WebGL · N ms per frame".

#### The round before it (run on 2026-12-04, after the deploy of `df58c7c`)

Checks 1–6, 9 and 10 passed (1 and 10 by `curl`, the rest by a scripted browser — 2, 3,
4, 5, 6 and 9). Checks 7 and 8 need a signed-in account, so they are still to do. Two
further checks passed: the two re-picked photos are served byte-for-byte as committed,
and the Worker's log showed 35 requests, all answered, with no error.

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

1. **Error tracking.** Sentry or GlitchTip, and when. It is one project, two DSNs and a
   deploy (R19).
2. **Backups.** Whether to switch on versioning for the media bucket, which keeps the
   older version of every overwritten or deleted file. It is one command (R20).
3. **Stripe.** Whether to sell the Photo plan from today: it takes three secrets, one
   webhook endpoint and two switches in Stripe's dashboard — the Customer Portal and
   failed-payment emails (§3.14). Test-mode keys first; live keys after one test payment.
4. **API keys for the stock role.** A **stock**-role member can create keys for the `v1`
   API and always could. Keep that, or raise it to manager? (R24)
5. **The paused work.** The editor at catalogue scale (R21) and the Shopify sync rewrite
   (R22) were both stopped on request. Resume one now, or wait until a real shop and a
   real big catalogue exist?
6. **The default 3D engine.** WebGL is the default wherever WebGL2 exists, with a guard
   that switches a slow device to classic. Keep that until real phones are measured (K1),
   or start on the classic engine until then?
7. **The rotate screen on a real phone** (R5).
8. **What to build next.** The ranking is in IMPROVEMENTS.md; say which item to pick up.

### 6.7 Next actions, in order

1. Run the restore drill on the first dump, which is in the bucket:
   `worker/scripts/restore-drill.mjs`, from `worker/`, with `--remote --key` and the
   key `/api/health` names (R20). It reads the bucket once and touches nothing else.
2. Switch on versioning for the media bucket (R20).
3. Create the tracking project, set `SENTRY_DSN` and `VITE_SENTRY_DSN`, deploy again, make
   a request fail on purpose and find it (R19).
4. Set the three Stripe secrets, the webhook endpoint and the two dashboard switches;
   make one test-mode payment and open **Manage payment** (R16).
5. Sign in and run checks 5–7 in §6.5 — the CSV import, the Team modal, the plan dialog —
   and the two still open from the round before.
6. Try the rotate screen on a real phone (R5), and measure WebGL on one (R17, K1).
7. Purge the cached map on the writes that skip it, with a test each (R25).
8. Resume the paused work you pick: the editor at catalogue scale (R21) or the Shopify
   sync rewrite (R22).
9. Pick the next item from the ranked list in IMPROVEMENTS.md.

---

## 7. Change log

**2026-12-05 — live since that day: safety and scale**

- **The cross-site check.** Every POST, PUT, PATCH and DELETE under `/api` now has to come
  from the site itself. A request marked `Sec-Fetch-Site: cross-site` is refused, and so
  is one whose `Origin` is another site's — a sibling subdomain included. The answer is
  403, given before anything touches the database. Webhooks (checked by signature) and
  the `v1` API (opened with a key) are exempt (§3.1).
- **Rate limits moved to Cloudflare's own counters.** Five Rate Limiting bindings in
  `wrangler.jsonc`, one per group of routes: the `v1` API, sign-in, the public search and
  its beacon, product photos and the geocoder, and the Photo plan with uploads and item
  reports. A limit now holds across the Worker's instances; where no binding is declared,
  as in a test run, an in-memory count is used instead (§3.1, R23).
- **Backups.** The hourly cron dumps the whole database to the media bucket when the
  newest dump is over 20 hours old, and keeps the last 14. The dump is planned to fit one
  cron run; the manifest says what was taken and what was left out. A restore is three
  commands, and a drill script proves a dump restores to its own counts (§3.20, R20). It
  replaces the hand-run `wrangler d1 export` that the deploy runbook still describes.
- **Error tracking.** A failed request, a failed webhook and a failed cron are reported
  in Sentry's format — to Sentry or GlitchTip, only once a DSN is set — with request
  bodies, cookies, query strings, email addresses and IP addresses kept out. The browser
  reports a page that throws the same way (§3.20, R19).
- **The activity log.** Twelve actions per store, written once the action has succeeded:
  members invited, changed and removed, stores deleted, duplicated and imported, Shopify
  connected and synced, API keys created and revoked. The Team modal shows the latest 30,
  and the roster says who invited whom. Migration 027 (§3.2).
- **CSV import, rebuilt.** The dialog lives under Products in the editor: a preview with
  the column mapping before anything is sent, a row-by-row report after, the failed rows
  to copy out. The Worker writes a file in a few large batches — the largest request is
  about forty database calls where it was thousands — and `setStock` writes a movement
  only when the count moves. An empty `Stock` cell means "no count"; it used to mean
  zero, so a re-imported file used to zero every count it left blank. The export streams
  a page at a time, byte for byte as before (§3.3, §3.16).
- **Big catalogues page.** The public payload carries a store's first 2,000 items and
  says where the rest is; item pages of 200 follow, cached for a minute, and a page asked
  with a cursor from before an edit is answered 409 so the map reloads. The `v1` lists
  page by cursor, 2,000 at a time. Migration 028 gives the catalogue its name order
  (§3.8, §3.16).
- **3D: an idle build and a frame guard.** The classic engine builds its BSP trees in
  short slices while the browser is idle, one tree per layer of the scene, so that
  building them no longer freezes the page and a change to the stocking re-orders one
  layer instead of the whole scene. WebGL is still the default, and a device whose WebGL
  frames are slow while the map is dragged is switched to classic once, with a notice;
  the WebGL button switches it back (§3.4, R17).
- **Stripe Customer Portal.** "Manage payment" in the plan dialog opens Stripe's portal
  for a subscriber and brings them back (§3.14). It needs the portal switched on in
  Stripe's dashboard, which is not done.
- **The deploy chain.** `npm run deploy` in `worker/` now builds the site and the Worker
  as one release, stamped with the commit's sha; with a Sentry token it also uploads
  source maps for that release. `-- --dry-run` runs everything but the deploy (§3.18).
- **Migration 029** adds a column for Shopify's inventory-item id. Nothing writes it yet;
  it is the first stone of the Shopify sync rewrite, which was paused (R22).
- **Not finished, paused on request.** The editor's boot request still returns a whole
  catalogue — 62.7 MB at 120,000 products, and 20.6 MB for the Stock page — and a store
  past 20,000 products can be exported but not imported back, because the bundle import
  refuses more. Some writes do not purge the cached map: pin changes, CSV imports and the
  `v1` API's (R21, R25).
- **Tests.** Worker 486 in 44 files (422 unit in 34, 64 on the real runtime in 10) — up
  from 193 in 19; frontend 666 in 53 files, from 485 in 37; e2e 9. Lint is unchanged at 0
  errors: 50 `no-explicit-any` warnings in the Worker and 20 hook-dependency suppressions
  in the frontend. No suite was run for this documentation pass; the counts are read off
  the files. CI on `1b99782` is green — frontend, worker and e2e all succeeded (run
  47541714336) — with 484 Worker tests there; the two commits since add one unit test and
  one on the real runtime.
- **Committed** as `1b99782` (104 files, +14,996 / −329) and **deployed** on 2026-12-05
  as Worker version `17596edb-c68e-4a5e-8eb0-3fa728226cf8`; on its first request the live
  database ran migrations 027–029. Two small commits followed — `0fd670a` re-words the
  engine notice, and `healthbackup` (`2ba45aa`) puts the newest backup on `/api/health`
  (`backup: { newest, taken_at, age_hours, kept }`) — and went live together at 17:33 UTC
  as Worker version `438ca888-1c5a-4c03-81c3-a487bfc1fa5e`. That deploy ran from a tree
  whose only uncommitted changes were documents, so the deployed code is exactly
  `2ba45aa`'s; its build stamp is the build time rather than the commit, which only
  matters for matching source maps, and no tracker is configured.
- **The first backup.** The hourly cron wrote the first production dump at 17:00:06 UTC
  on 2026-12-05, while the previous version was still serving; the new version reports
  it: `backup: { newest: "backups/storemap-2026-12-05T17:00:06.877Z.sql.gz", taken_at:
  "2026-12-05T17:00:06.877Z", age_hours: 0.6, kept: 1 }`. After that deploy the three
  example stores are byte-identical to before the round's first deploy, the home page
  serves the new build, and a cross-site POST answers 403.
- **Not verified** (§1 has what was): nothing against a real Sentry or GlitchTip project;
  a restore from the real bucket — the first dump is in it, and the drill has only ever
  run on local dumps; the
  Customer Portal and the dashboard switches against real Stripe; the frame guard and the
  rotate screen on a real phone; "Show more products" on item.place, where no store is big
  enough to page (the 120,000-item figures come from a local test harness); which
  Cloudflare plans offer the Rate Limiting binding; a CSV import whose later batch fails,
  which has no test.
- **Risks.** R19–R25 added; R16 and R17 updated for the portal and the guard.

**2026-12-04 — live since that evening: safety nets, eleven fixes, the refactoring**

- **Safety nets.** The CI job that runs the e2e suite could not build the SPA — it never
  installed the frontend's dependencies — and does now; lint runs in both packages before
  the tests. ESLint was added to the frontend and the Worker (a flat config;
  `react-hooks/exhaustive-deps` is an error), and both `tsconfig`s turn on
  `noUnusedLocals` and `noUnusedParameters`, so a declared-but-unused value fails the build.
- **Eleven bugs**, each with a test that fails on the old code:
  1. **Export and Import did nothing in the signed-in editor.** Both called the sandbox
     alone; a signed-in owner now downloads through the API and imports as a new draft.
  2. **A transfer bundle lost a pin's shelf.** A pin now travels with its shelf as the
     bundle's own index and with the rest of its meta, on the server and in the sandbox
     alike (which follow the same rules for a hand-edited bundle).
  3. **The CI e2e job** (above).
  4. **The migration runner** abandoned the rest of a migration when one of its statements
     had already been applied by another cold start — and recorded it as done. The guard is
     per statement now.
  5. **Deleting a store** left its products' cropped photos in R2.
  6. **Duplicating a store** read it with one query per floor and per product; three bulk
     queries, however large the store.
  7. **Shopify webhooks** were deduplicated by look-then-insert; one
     `INSERT … ON CONFLICT DO NOTHING` decides, so two overlapping deliveries cannot both
     get through.
  8. **A token signed with a key the cached JWKS had not seen** was checked against the
     first key in the set. The provider is asked again, past the cache (at most once every
     30 s), and a named key that is still missing is a miss.
  9. **The public search had no rate limit.** 120 a minute per address.
  10. **The sandbox and the server moved a pin differently:** a re-placed pin stayed on the
     map as a second one until reload.
  11. **No error boundary:** a page that threw while rendering blanked the whole app. Every
     route now sits behind one.
- **Two more, found while reviewing the Worker's diff:** duplicating a store copied each
  pin's `shelfId` as it was, so every pin in the clone named a shelf of the *original* —
  no shelf of the clone showed anything on it — and the clone lost the store's `kind`.
- **Three more, found by writing the editor hooks' tests first:** "Add copy" stacked a
  copy on its original whenever the original was alone on its row; creating an item group
  lost the shelf's label and planogram length; an edit made while an autosave write was in
  flight was lost under "saved". Each is fixed and covered.
- **The refactoring.** `EditorPage.tsx` went from 4,097 lines to 1,494: its panels and six
  hooks — pins, autosave, side panel, product placement, planogram edits, tour steps — live
  in `components/editor/`, the hooks written tests-first (71 tests). The 1,768-line
  `render3d.ts` is eight modules behind a 25-line barrel. Element and pin meta is read
  through one typed parser (`metaOf`), and the parsed element is a union on its shape, so
  69 geometry casts are gone. Dead code removed: the route flight, the viewer's directory
  panel, the draft-preview pipeline, `shelfBounds`, `pathSampler`, `camFromEyeLook`,
  `aisleMidpoint`, unused exports and their styles. Every page but the landing and the
  shopper view is lazy-loaded, which took the main bundle from 652 kB to 450 kB. In the
  Worker: Hono's own conventions replace hand-rolled ones (a typed environment, loaders
  that throw the 404, one `onError`, `hono/cookie` — the old cookies module is gone), and the three
  example plans live in one file, `worker/scripts/demo-specs.mjs`, with `seed.ts` down
  from 1,862 lines to 420.
- **Tests.** Worker 193 in 19 files (20 on the real runtime), frontend 485 in 37 files,
  e2e 9 — all green, with lint at 0 errors and the Worker bundling in a deploy dry-run.
- **CI, on GitHub.** The e2e job had never got as far as running the suite (it lacked the
  frontend's dependencies); it runs it now. Its first run failed on the editor journey,
  which clicked "empty floor" at a fixed fraction of the canvas — with CI's font loading
  the floor letterboxes differently from one run to the next, and on that run the point
  was a shelf, so the new item joined the shelf's group instead of standing as a free
  pin. The journey now reads its click points off the map itself (the middle of the aisle
  between the two shelves), and returns to the Select tool before clicking to deselect,
  since drawing leaves the shelf tool active and a canvas click with it draws a shelf.
  Green since `534d865`. Found on the way, and left as B11 in IMPROVEMENTS.md: on windows
  about 1024 px wide and under, the side panel's handle covers the restore dialog's button.
- **Committed** as `8eefe55`, with the four shopper-view fixes below; **deployed** as
  Worker version `420174cc`. The three example stores' public data was identical before
  and after.

**2026-12-04 — live since that evening: four shopper-view fixes**

- **Search results always show photos.** The 🖼 toggle in the store view's search box is
  gone, with the setting behind it: a result shows the product's photo, or its category
  dot when it has none.
- **Top bar on phones.** The site's top bar — brand, "Find a store", Account — no longer
  wraps at phone widths: it stays one line down to 320 px, and under 340 px the Account
  button keeps its icon and drop-down arrow without the word.
- **Aisle names in 3D.** The 3D view named no aisle at the default view of a big store;
  the 2D map names them all. Now each aisle's name lies along its strip in capitals, the
  number alone where the strip is too short, on both engines (it is the shared overlay
  that writes them) and at any distance. Home Depot's default view names 41 of 43 aisles,
  Walmart's all 16, on desktop and on a phone. Three causes are fixed in
  `drawOverlay` (`frontend/src/lib/overlay.ts`; it was still in `render3d.ts` when this
  was written): the 200 m cull on the far half of a
  large floor, names measured in the font of the previous label, and collision tested on
  axis-aligned boxes. Names also no longer print over a marker or its label.
- **Rotated planogram photos.** A photo turned upright in a planogram lost its top and
  bottom: the rounded clip turned with the photo. The clip now sits on a frame that is
  never turned.
- **Tests.** Frontend 416 (new: 12 for the 3D names and their helpers, 1 for the clip;
  the search box's toggle tests became "there is no toggle").
- **Committed** with the next round, as `8eefe55`, and deployed with it.

**2026-12-04 — deployed; Rotate on the homepage planogram; two demo photos re-picked**

- **Deployed.** `df58c7c` is live on item.place (Worker version `72dbf495`), closing the
  live deletion bug (R1). On the first request the live database ran migrations 024–026;
  its six stores and 1,965 products were unchanged. The demo photos were loaded into it:
  20 written, none removed. Everyone signs in again once (R14), and product photos are
  metered from now on (R15).
- **Homepage planogram card.** Its edit mode has a Rotate button, next to the photo-width
  slider: a quarter-turn at a time for the item's whole run, back to upright on the fourth.
  A long shelf name used to push the "Edit planogram" button onto a line of its own; it now
  wraps beside it.
- **Screwdrivers & Plier Sets.** The demo photo for "Screwdriver Set 12pc" was a single
  screwdriver lying flat, 440×97 pixels — on every planogram it shrank to a sliver, and it
  was the second card on the homepage. It is now a cased screwdriver set (CC BY-SA 4.0,
  Dnyaneshwari Dalvi); the hex keys, a pale landscape shot, are now a fanned set on white
  (public domain, Scott Ehardt). Both were picked through the photo pipeline's own rules
  and are credited in `worker/demo-products/ATTRIBUTION-CC.md`. The fetcher now searches
  "screwdriver set" for that item.
- **Tests.** Frontend 403 (new: the homepage card, and the editor's Rotate), Worker 134,
  e2e 9.
- **Risks.** R1 and R9 closed; R14 happened as expected; R15 is live. Still open: Stripe
  (R16) and the two real-phone checks (R5, R17).
- **Committed** as `df58c7c`, with the documentation pass for one engine.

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
  R14–R18 added. R1 stayed live until the deploy later the same day.
- **Committed** as `d6c9321` (one engine) and `a406dd9` (the rest); deployed, with
  `df58c7c`, on 2026-12-04.

**2026-12-03 — previous review.** Found the live deletion bug (R1), the billing
contradiction (R2) and the slow 3D drag (R13).
