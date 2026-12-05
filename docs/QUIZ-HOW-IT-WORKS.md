# How StoreMap works — a quiz for the owner

**Companion to** [PROJECT-REVIEW.md](PROJECT-REVIEW.md) · reflects the code on 2026-12-04:
commit `a406dd9`, which holds this round's work (not live on item.place yet)

Forty-seven questions in eight parts, covering the whole project: how it is built, how a
sign-in becomes a session, how a map and a planogram are stored, how a shopper gets a
route, where photos and money flow, and how the demo maps are kept up to date.

**How to use it.** Answer each question before looking. The answer key is at the end, and
every answer explains *why* and points to the file where you can see it for yourself. The
questions are multiple choice; the explanations are the real content. If a part goes badly,
the review's §3 covers the same system in more depth.

| Part | Topic | Questions |
|---|---|---|
| A | The big picture — one server, data, deploys | A1–A6 |
| B | Sign-in, sessions and roles | B1–B6 |
| C | Stores, maps and the editor | C1–C5 |
| D | Products, pins, groups and planograms | D1–D4 |
| E | The shopper's view — search, routes and the two 3D engines | E1–E7 |
| F | Photos, the meter and the Photo plan | F1–F9 |
| G | Integrations and trust features | G1–G5 |
| H | Demo maps and day-to-day running | H1–H5 |

---

## Part A — The big picture

**A1.** How many servers does StoreMap have — and what is it?

- A. One: a Cloudflare Worker (Hono) with a D1 database, an R2 bucket and the built site. It is the only server, and the only one production runs
- B. Two: one for the editor and dashboard, one for shoppers
- C. One Node process that you install on a machine of your own
- D. None: everything runs in the browser

**A2.** You add a new field to product pins on the server. What else has to happen?

- A. The same change must be made in a second server, with a second test
- B. Nothing beyond the Worker: the field is written in one place, and the same code runs in the tests and in production
- C. The database has to be rebuilt from the demo specs
- D. The field is added again by hand on the production server

**A3.** Where are database changes recorded, and how do they reach production?

- A. In SQL files that someone runs by hand before each deploy
- B. In the browser's local storage, the first time the editor opens
- C. In one numbered list in the Worker; each step is applied automatically when a fresh Worker starts, and is written to be safe if two start at once
- D. In a migration tool that has to be installed on the server

**A4.** A fresh copy of the Worker starts (a "cold start"). What happens before it answers its first request?

- A. Nothing, until a user signs in
- B. It rebuilds the whole database from the demo specs
- C. It runs pending migrations, makes sure a session-signing secret exists, and brings the example stores up to date — unless `SEED_DEMO` is `"false"`
- D. It downloads the frontend from a separate server

**A5.** You commit a fix and push it. Is it live on item.place?

- A. Yes, a push deploys automatically
- B. No — committing and deploying are separate; it goes live when `npm run deploy` is run in `worker/`
- C. Only if the tests pass
- D. Only when the hourly cron runs

**A6.** A shopper opens a store and never leaves the 2D map. How much of three.js do they download?

- A. All of it — it is part of the main bundle
- B. About half — the camera code sits in the main bundle
- C. It depends on the phone's memory
- D. None — it is a lazy chunk, fetched only when a 3D view opens with the WebGL engine chosen

## Part B — Sign-in, sessions and roles

**B1.** An owner signs in with Hanko. How does the app know who they are afterwards?

- A. The app reads the Hanko cookie on every request
- B. Hanko calls the app's server with the user's details
- C. The browser sends the Hanko token to `/api/auth/hanko`; the server verifies it against Hanko's published keys and sets its own `st_session` cookie
- D. The email address is stored in the browser and sent with each request

**B2.** What is inside the `st_session` cookie?

- A. The user's email and name, readable by page scripts
- B. An encrypted copy of the user's profile
- C. Only a random session id, unsigned — the row in the database is the whole proof
- D. A signed token holding the user id, the id of a row in the `sessions` table, an issue time and an expiry 30 days out

**B3.** What happens when a user signs out?

- A. The server deletes this session's row, so the cookie stops working at once — even a copy of it
- B. The cookie is cleared in the browser; a copied token would still work until it expires
- C. All of the user's devices are signed out
- D. The server forgets its signing secret

**B4.** Which role lets an employee edit products and stock, but not move shelves?

- A. owner
- B. manager
- C. layout
- D. stock

**B5.** The deploy with the sessions change has just landed. A browser still holds a token from before it. What happens to that browser?

- A. It is signed in as before — the signature is still valid
- B. It is signed out: the old token carries no `sid`, so no session row can match it, and the user signs in again
- C. The Worker creates a session row for it on the fly
- D. It stays signed in, but cannot edit anything

**B6.** A fresh install has no Hanko project connected. What does the login page do?

- A. It says sign-in isn't configured — there is no built-in local login, so nobody can sign in until Hanko is set up
- B. It falls back to a built-in email login that needs no password
- C. It lets anyone open the editor, and publish from it
- D. The server refuses to start

## Part C — Stores, maps and the editor

**C1.** Put these in order from largest to smallest: pin, store, floor, shelf.

- A. store → floor → shelf → pin
- B. floor → store → shelf → pin
- C. store → shelf → floor → pin
- D. shelf → store → floor → pin

**C2.** A shelf is stored as `{ x: 12, y: 4, w: 3, h: 0.6, rot: 90 }`. What do the numbers mean?

- A. Pixels from the top-left of the screen
- B. Feet, with y growing upward
- C. Metres from the floor's top-left corner (y grows downward), width and height in metres, rotation in degrees clockwise
- D. Percentages of the floor

**C3.** Which of these stops a shopper from walking through it when a route is calculated?

- A. Walls, shelves and zones
- B. Walls and shelves
- C. Aisles and zones
- D. Only walls

**C4.** An owner draws a shelf, then wants yesterday's layout back. How?

- A. Pressing Undo always reaches back days
- B. The History tab keeps snapshots (at most one a minute, twenty kept) and restores one after a confirmation
- C. The server keeps every version forever
- D. Export the store and re-import it

**C5.** A visitor has no account and clicks "Create a Map" on the homepage. Where do they land?

- A. On the sign-in page
- B. In a read-only demo
- C. On a waiting list
- D. In a sandbox at `/try/…` that runs the whole editor in the browser, saves nothing, and lets them export their work

## Part D — Products, pins, groups and planograms

**D1.** What is a "pin"?

- A. A row that says a product is at a certain spot on a floor, plus a `meta` block with planogram details
- B. A comment left by a shopper
- C. A bookmark on the map
- D. A type of shelf

**D2.** A pin's `rot` is 90 and its `imgRot` is 180. What does the shopper see?

- A. Nothing — the two cancel out
- B. The pin is turned 90° on the map, and the product photo is upside down on the planogram
- C. The photo is turned 90° and the pin 180°
- D. Both are map rotations; the photo is unaffected

**D3.** A shelf holds 40 bottles of the same drink. How many pins appear on the shopper's map?

- A. 40, one per bottle
- B. One per shelf row
- C. None; groups can't be pinned
- D. One, for the group; the individual facings exist only on the planogram

**D4.** How does the planogram know which row a product sits on?

- A. From the pin's `meta.shelf_level`; its place along the shelf comes from where the pin sits on the shelf run, and its width from `meta.w`
- B. It counts the products from the top
- C. The owner types a row number into the shelf
- D. Rows are alphabetical

## Part E — The shopper's view: search, routes and the two 3D engines

**E1.** A shopper types "mil" into search. Where is that search matched?

- A. Always on the server, using a full-text index
- B. In the browser for most stores; on the server (with a full-text index) only for large "catalogue" stores that don't ship their whole product list
- C. By a third-party search service
- D. Nowhere — search only matches full names

**E2.** How does the router find a path from the entrance to a product?

- A. It draws a straight line and ignores shelves
- B. It follows the aisles drawn by the owner
- C. It divides the floor into 0.25 m cells, blocks cells within 0.3 m of walls and shelves, runs A* from the nearest entrance, then removes waypoints that can be skipped
- D. It asks Cloudflare for directions

**E3.** What draws the 3D map a shopper sees?

- A. One renderer: a software renderer written for this project, drawing polygons onto a 2D canvas
- B. One renderer: three.js on WebGL, downloaded with the main bundle
- C. A pre-rendered image for each store
- D. Two engines that draw the same picture — the classic Canvas2D renderer and a WebGL one built on three.js; the shopper's 3D view follows a per-device choice, and the editor and the homepage always use the classic one

**E4.** With the WebGL engine, the 3D map has two canvases, one above the other. Why?

- A. One is a spare, in case the other fails
- B. The lower one carries the WebGL raster; the upper, transparent one carries the labels, markers and hit positions, drawn by the same `drawOverlay` the classic engine uses
- C. The upper one is a screenshot kept for printing
- D. The lower one draws the even frames and the upper one the odd frames

**E5.** `frontend/src/lib/threeScene.ts` mirrors every point of the map to (x, −y, z) before three.js sees it. Why?

- A. The map's world has y pointing down — a left-handed frame — and WebGL does not; mirroring the scene and the camera together leaves the picture unchanged
- B. To flip the map horizontally, the way a mirror image is drawn
- C. To move the origin to the centre of the floor
- D. To convert metres into pixels

**E6.** A shopper's phone has no WebGL2. They open a store's 3D map. What do they see?

- A. A blank map with an error message
- B. The 2D map only — 3D is switched off
- C. The classic engine draws the map, and this device stays on classic from then on
- D. A message asking them to update their browser

**E7.** Dragging the 3D view used to be slow on the largest example stores. What was the cause?

- A. The route was recalculated on every move
- B. The WebGL shader had to be recompiled on every move
- C. Photos were downloaded again on every move
- D. Each camera move re-ran React, and the shopper page passed a fresh `elements.filter(...)` to the map on every render — so the whole scene, its BSP and every pin's anchor were rebuilt on each move

## Part F — Photos, the meter and the Photo plan

**F1.** Roughly how much photo storage does a free account include?

- A. 20 MB
- B. 2 GB
- C. 200 MB, about 1,000 photos
- D. Unlimited

**F2.** Which of these never counts against an account's photo storage?

- A. A product's original photo, uploaded from the editor
- B. A product photo that arrives inside an imported store bundle
- C. A floor-plan background, a store logo, and a product's cropped photo
- D. A replacement photo uploaded for a product that already had one

**F3.** An account has 1 MB of photo storage left, and two 800 KB uploads arrive at the same moment. What stops both from being accepted?

- A. A lock on the account's row
- B. A queue that uploads wait in
- C. Nothing: both are accepted and the account is rounded up
- D. The check and the charge are one conditional `UPDATE` — the bytes are added only if the total still fits, and the statement reports whether it changed anything

**F4.** An owner removes a product's photo, then deletes the product itself. How many times is the photo's space given back?

- A. Twice — once for each action
- B. Once: `releaseProductPhoto` first zeroes the product's ledger entry and refunds only if that zeroing changed a row, so a photo already released gives nothing back again
- C. Never — removing a photo does not free space
- D. Only when the whole store is deleted

**F5.** You paste a Price id into `STRIPE_PHOTO_PRICE_ID`, but it points at a $20 yearly Price. What happens when someone tries to subscribe?

- A. They are charged $20 for a year
- B. They are charged $2 for the plan anyway
- C. Checkout refuses to start: the Worker reads the Price from Stripe and insists it is active, $2.00, USD and billed monthly; the shopper sees "try again in a moment", and the reason is in the Worker's log
- D. The plan is sold as a one-time payment

**F6.** Stripe delivers the same `invoice.paid` webhook three times. What happens to the account?

- A. Nothing after the first: every write sets the same end state, and the renew date only ever moves forward
- B. It is renewed three times — three months are added
- C. The plan is cancelled, because three identical events look like an attack
- D. The second and third are dropped by a dedupe table

**F7.** A subscriber cancels the Photo plan on the 5th of a month paid through the 31st. What happens?

- A. The plan ends at once, and the account drops back to 200 MB that day
- B. The plan runs to the 31st; then the allowance goes back to 200 MB — and nothing stored is deleted
- C. Photos above 200 MB are deleted on the 31st
- D. The unused days are refunded

**F8.** Someone imports a store bundle in which one "photo" is an executable with a `.png` name. What happens?

- A. It is stored, because the bundle comes from an export
- B. The whole import is refused
- C. It is stored but never shown
- D. It is skipped: every embedded image is decoded and checked before anything is written, and a file's extension comes from its bytes — never from what the bundle claims

**F9.** How does the server know that a webhook really came from Stripe?

- A. The request comes from a Stripe IP address
- B. Stripe signs the raw request body; the server checks the signature with the shared secret and rejects anything older than five minutes
- C. It contains the account's password
- D. It is sent over HTTPS, so it must be genuine

## Part G — Integrations and trust features

**G1.** How is a store's Shopify access token kept safe?

- A. It is sealed with AES-GCM using a key that is not stored beside it
- B. It is base64-encoded
- C. It isn't stored; the owner re-enters it each time
- D. It is kept in the browser

**G2.** A new Shopify order arrives by webhook. What does StoreMap do?

- A. Creates a new product
- B. Emails the owner
- C. Checks the HMAC signature over the raw body, ignores the event if its id was seen before, and reduces stock for the ordered items
- D. Republishes the store

**G3.** In search analytics, which list is the most useful for deciding what products to add?

- A. The longest queries
- B. Searches with the most hits
- C. Misspelled words
- D. Searches with zero hits — things people looked for that the store does not have

**G4.** A shopper says a product is in the wrong place. What has to be true for them to report it?

- A. They must be signed in; a repeat report for the same product is ignored, and each person is capped at 20 a day
- B. Anyone can, anonymously
- C. They must pass a bot check
- D. They must be a team member of the store

**G5.** How does a store prove it owns its website to get into the public directory?

- A. It adds a link to item.place
- B. It emails support
- C. It publishes a token on its own site — a `<meta name="storemap-verify">` tag or a DNS TXT record — and StoreMap fetches the site to check
- D. It pays a listing fee

## Part H — Demo maps and day-to-day running

**H1.** When does the demo seeder run on the Worker?

- A. Only once, on the very first boot
- B. Every hour, with the Shopify cron
- C. Whenever a shopper opens a demo store
- D. On every cold start, unless `SEED_DEMO` is `"false"`

**H2.** Which stores may the seeder rebuild or delete?

- A. Any store whose name matches a demo
- B. Any store that has not been edited for a month
- C. Only stores owned by a built-in demo account (`@storemap.demo` address); a customer's store is never touched
- D. Only the three current example stores

**H3.** A customer names their store "Grand Mart" — a slug the seeder used to use. On the code in this repo, what happens at the next cold start?

- A. The store is deleted, because the slug is on the seeder's retired list
- B. Nothing to that store: retirement matches the slug *and* a demo owner, so a store held by anyone else is left alone
- C. The store is rebuilt with the demo layout
- D. The store is renamed

**H4.** The Worker's integration tests and the Playwright suite both need "the real Worker, locally". How do they get it?

- A. `startServer()` in `worker/test/harness.ts` boots Wrangler's test harness with this repo's `wrangler.jsonc`: a local D1, a local R2 and the built SPA, reachable over real HTTP
- B. They call the Worker's functions directly, with a hand-written fake database
- C. They deploy a test copy to Cloudflare for each run
- D. They mock every network call

**H5.** The Worker's unit tests run in about a second with no harness. Where does their SQL run?

- A. Against the production database, inside a transaction that is rolled back
- B. Nowhere — the database calls are stubbed with canned answers
- C. Against a remote D1
- D. Against a real in-memory SQLite that stands in for D1, with the real migrations applied — so `CASE`, `MAX()`, `GROUP BY` and foreign keys behave as they do in production

---

## Answer key

### Part A — The big picture

**A1 — A.** There is one engine. `worker/` is a Cloudflare Worker: Hono routes, D1 (a
SQLite database) for data, R2 for uploaded images, and the built SPA served from
Cloudflare's edge. The hand-mirrored second server was removed this round, so a server
change is made once and tested once. *See:* `fetch` and `scheduled` in
`worker/src/index.ts`, and the bindings `DB`, `MEDIA` and `ASSETS` in `wrangler.jsonc`.

**A2 — B.** Because there is only one server, the change exists once and its test runs
against the code production runs. A pin's `meta` is written by a single function,
`pinMetaJson`, which also clamps the values (pin length to 40 m, height to 3 m) and snaps
`imgRot` to quarter turns. *See:* `pinMetaJson` in `worker/src/routes/catalog.ts`, and the
tests named after it in `worker/test/unit.test.ts`.

**A3 — C.** `MIGRATIONS` in `worker/src/migrate.ts` is one numbered list of steps — 26 at
the time of this quiz, the last three being the photo ledger, the Photo plan and sessions.
`migrate()` applies the steps not yet recorded in a `migrations` table, automatically,
during the first-boot `bootstrap()`. Every statement is an `IF NOT EXISTS`, a tolerated
duplicate or a re-runnable backfill, so two cold starts racing cannot corrupt anything.
*See:* `MIGRATIONS`, `migrate()` and `bootstrap()` in `worker/src/migrate.ts`.

**A4 — C.** Before the first request is answered, `bootstrap()` runs any pending
migrations, makes sure a session-signing secret exists (a fresh database gets one, stored
in D1, that every later Worker instance reuses), and runs the demo seeder so the example
stores follow their specs. Setting `SEED_DEMO` to `"false"` turns the seeding off — the
tests do exactly that. Requests that arrive while the bootstrap is running share the one
run. *See:* `bootstrap()` in `worker/src/migrate.ts`, `seedDemo` in `makeConfig` in
`worker/src/config.ts`, and the middleware that calls `bootstrap` in
`worker/src/index.ts`.

**A5 — B.** Committing records the code; deploying publishes it. Continuous integration
only runs the tests (`frontend`, `worker` and `e2e` jobs), and nothing deploys on a push.
`npm run deploy` in `worker/` builds the site first and then runs `wrangler deploy`, so
code and site ship together. This is why the live site can be commits behind. *See:*
`.github/workflows/ci.yml`, and the `deploy` script in `worker/package.json`.

**A6 — D.** three.js is large — its chunk is about 530 KB, 134 KB gzipped — so it is not
in the main bundle. `Map3D` imports it on demand, and only when a 3D view opens with the
WebGL engine chosen; the editor and the home-page carousel never ask for it. A visitor who
stays in 2D never downloads it. *See:* the engine effect in
`frontend/src/components/Map3D.tsx` (the one that imports `../lib/threeScene`), and
`frontend/src/lib/threeScene.ts`.

### Part B — Sign-in, sessions and roles

**B1 — C.** The Hanko widget signs the user in and leaves its token in a cookie. The
browser then posts that token to `/api/auth/hanko`. The server checks the token's signature
against the keys Hanko publishes, requires a verified email, creates or updates the `users`
row, and replies with its own cookie. From then on the app never talks to Hanko again.
*See:* the `/hanko` route in `worker/src/routes/auth.ts`, `verifyOidcToken` in
`worker/src/crypto.ts`, and `upsertUser` in `worker/src/session.ts`.

**B2 — D.** `issueSessionToken` first inserts a row in `sessions`, then signs
`{ sub, sid, iat, exp }` with HS256: `sub` is the user id and `sid` is that row's id. The
cookie is `HttpOnly` (page scripts cannot read it), `SameSite=Lax`, and `Secure`. Option C
is the tempting half-truth: there is a row, but the token is signed as well — and the
signature alone is not enough, as B3 shows. *See:* `issueSessionToken` in
`worker/src/session.ts`, where `setCookie` (from `hono/cookie`) writes it.

**B3 — A.** A request counts as signed in only if `currentUser` finds a `sessions` row with
the cookie's `sid`, for that user, and not expired. `endSession` deletes that row, so the
token is dead from then on, wherever it was copied. Option C is close but not the default:
"Sign out" in the Account menu ends this device only; Settings → "Sign out on every
device" sends `{ "everywhere": true }` and deletes all of the account's rows. The hourly
cron later drops rows that have expired on their own (`pruneSessions`). *See:* `endSession`,
`currentUser` and `pruneSessions` in `worker/src/session.ts`, the `/logout` route in
`worker/src/routes/auth.ts`, and `logoutEverywhere` in `frontend/src/api.ts`.

**B4 — D.** There are five roles. Owner and manager may change the map and the catalogue;
layout may change only the map; stock may change only the catalogue; viewer is read only.
The server checks the role on every route, not just in the buttons. *See:* `ROLES` and
`canEditCatalog` in `worker/src/members.ts`, `MemberRole` in `frontend/src/types.ts`.

**B5 — B.** A token from before the change holds only the user id, an issue time and an
expiry. The signing secret did not change, so the signature still verifies — but
`currentUser` insists on a `sid` claim and joins it to a `sessions` row, and an old token
has none to join. No row, no user. So that one deploy signs everybody out once; from then
on every sign-in has a row of its own. *See:* `currentUser` in `worker/src/session.ts`, and
the test "refuses a token from before sessions existed" in `worker/test/session.test.ts`.

**B6 — A.** Hanko is the only way in; on the Worker, Cloudflare Access is the one
alternative. There is no local login route. The no-account sandbox (`/try/…`) still lets
anyone try the editor, but nothing is published from it. The tests never see a login page:
`signIn()` creates a user and a session row, and signs the same cookie the Worker would
set. *See:* `frontend/src/components/Login.tsx`, and `signIn` in
`worker/test/harness.ts`.

### Part C — Stores, maps and the editor

**C1 — A.** A store has floors. Each floor holds map elements: shelves, walls, zones,
entrances. A pin says that a product is at a spot on a floor — usually on a shelf, which
the pin records in its `meta` as `shelfId`. *See:* the tables `stores`, `floors`,
`map_elements` and `product_locations` in the `001_initial_schema` migration in
`worker/src/migrate.ts`, and `frontend/src/types.ts`.

**C2 — C.** Every coordinate in the project is in metres, measured from the floor's
top-left corner, with y growing downward (the screen convention). `w` and `h` are the
shelf's width and depth in metres; `rot` is degrees clockwise around its centre. This
shelf is 3 m long and 0.6 m deep, turned sideways.
*See:* `RectGeom` in `frontend/src/types.ts`, and ARCHITECTURE.md §1 and §3.

**C3 — B.** Only walls and shelves block walking. The router keeps a 0.3 m clearance
around them — about half a shopper's shoulder width. Zones and aisles are labels on the
floor and are walkable. *See:* `buildNavGrid` in `frontend/src/lib/navgrid.ts`.

**C4 — B.** Autosave replaces a floor's elements wholesale, and History keeps snapshots of
the map — no more than one a minute, twenty kept. Restoring one asks for confirmation
first. Undo is for the last few moves; History is for bigger mistakes. *See:*
`HistoryPanel.tsx` in `frontend/src/components/editor/` (the editor's History tab), and `maybeSnapshot` (with
`SNAP_MIN_INTERVAL_MS` and `SNAP_MAX_PER_FLOOR`) in `worker/src/routes/floors.ts`.

**C5 — D.** "Try it out" runs the real editor without an account. The whole store lives in
memory in the browser, nothing is saved to a server, and the visitor can export their work
as a bundle and import it later. A signed-in visitor who clicks the same button goes to
the dashboard instead. *See:* `LocalSession` in `frontend/src/localStore.ts`, and
`frontend/src/components/TryEditor.tsx`.

### Part D — Products, pins, groups and planograms

**D1 — A.** A pin is one row in `product_locations`: which product, which floor, x, y, a
rotation, and a `meta` block. The `meta` holds what the planogram needs — the shelf, the
row, the facing width, the size on the map, the group.
*See:* `ProductLocation` in `frontend/src/types.ts`, and the `product_locations` table in
`worker/src/migrate.ts`.

**D2 — B.** They are two unrelated rotations. `rot` is a column that turns the pin itself
on the map. `imgRot` lives in `meta` and turns the product photo on the planogram in
quarter turns (0, 90, 180, 270). 180 is upside down.
*See:* the `/products/:id/locations` route and `pinMetaJson` in
`worker/src/routes/catalog.ts`.

**D3 — D.** Item groups keep the map readable. The run of facings shares one visible, titled
pin (`groupPin`), and each facing is marked `groupOnly`: it shows on the planogram, not as
a pin. *See:* `buildGroupPins` in `frontend/src/lib/itemGroups.ts`, and `locationFlags` in
`frontend/src/types.ts`.

**D4 — A.** A planogram is not drawn by hand. It is computed from the shelf's pins: the row
is `meta.shelf_level`, the position along the shelf is where the pin sits on the shelf run,
and the width is `meta.w`. Move the pin, and the facing moves.
*See:* `computeShelfLayout` in `frontend/src/lib/shelfLayout.ts`.

### Part E — The shopper's view

**E1 — B.** The shopper's browser already holds the store's products, so for most stores it
matches the search itself with no request. Very large "catalogue" stores ship without their
full product list; for them the server searches a SQLite full-text index that matches word
prefixes. *See:* `localHits` and `isRemote` in `frontend/src/components/ViewerPage.tsx`,
and the `/stores/:slug/search` route in `worker/src/routes/public.ts`.

**E2 — C.** The router treats the floor as a grid of 0.25 m cells. Cells within 0.3 m of a
wall or shelf are blocked. It starts from the entrance nearest the goal, searches with A*
in eight directions, then "string-pulls" the path to drop every waypoint that can be
skipped in a straight line — typically leaving 3 to 7 points. Because pins sit inside the
shelf's footprint, the goal first snaps to the nearest walkable cell (`nearestOpen`), so
the route ends in the aisle in front of the shelf. A multi-stop trip (`computeTrip`) visits
stops nearest-next and routes each leg in full. Trips are single-floor.
*See:* `buildNavGrid`, `astar` and `simplifyPath` in `frontend/src/lib/navgrid.ts`.

**E3 — D.** The classic engine (`frontend/src/lib/render3d.ts`) is about 1,700 lines
written for this project, with no WebGL and no 3D library: it sorts the faces into a BSP
tree once per data change, and each frame then projects, clips and draws them. The WebGL
engine (`frontend/src/lib/threeScene.ts`) hands the very same faces to three.js as merged
meshes, and lets the depth buffer do the sorting. `getEnginePref` reads the per-device
choice — WebGL unless this device chose classic. The editor and the home-page carousel
never pass `engine`, so they stay classic. *See:* `renderScene` in
`frontend/src/lib/render3d.ts`, `GlScene` in `frontend/src/lib/threeScene.ts`, and
`getEnginePref` in `frontend/src/lib/prefs.ts`.

**E4 — B.** The overlay pass — labels, markers, hit positions — was lifted out of
`renderScene` into `drawOverlay`. The classic engine paints it straight over its own
raster; the WebGL engine paints it on a transparent Canvas2D that sits above the WebGL
canvas. That is why labels, hover cards and taps behave the same whichever engine drew the
shelves. *See:* `drawOverlay` in `frontend/src/lib/render3d.ts`, and `drawRef` (one WebGL
frame) in `frontend/src/components/Map3D.tsx`.

**E5 — A.** The 2D map is drawn with y growing downward and z up, which makes a
left-handed frame; three.js expects a right-handed one. `buildMesh` writes every vertex as
(x, −y, z), and `aimCamera` puts the camera at the mirrored eye, looking at the mirrored
target. Mirroring both leaves the picture untouched: `aimCamera` lands every point on the
same pixel the classic `project()` computes, across the whole orbit — and the test file
holds it to that. *See:* `buildMesh` and `aimCamera` in `frontend/src/lib/threeScene.ts`,
`cameraEye` and `project` in `frontend/src/lib/render3d.ts`, and
`frontend/src/lib/threeScene.test.ts`.

**E6 — C.** WebGL is an option, not a requirement. `Map3D` asks for it only when the caller
chose it, and keeps the classic engine until the module is in and a context was had. If
`webglAvailable()` says no, or the GPU later takes the context back (a tab restored after a
long sleep), `onEngineUnavailable` fires and `ViewerPage` sets this device's preference to
classic — the same fallback on any device. *See:* `webglAvailable` in
`frontend/src/lib/threeScene.ts`, the `engine` and `onEngineUnavailable` props of `Map3D`
in `frontend/src/components/Map3D.tsx`, and the `onEngineUnavailable` handler in
`frontend/src/components/ViewerPage.tsx`, which calls `setEnginePref`.

**E7 — D.** None of that work depends on the camera, but a new array identity made
`Map3D`'s memoisation miss on every move. The fix: `ViewerPage` passes a memoised
`floorEls`; pin anchors are memoised (`pins3d`); the stocking is its own layer
(`stockFacesList`), so a hover rebuilds only that layer; and camera moves go through
`moveCam`, which notes the new position at once and draws on the next frame — at most one
WebGL frame per screen refresh (`requestDraw`). Measured with a 6× CPU slowdown, a pointer
move on the Walmart and Home Depot examples went from about 200–300 ms to 2–3 ms on WebGL
and 25–34 ms on the classic engine. *See:* `floorEls` in
`frontend/src/components/ViewerPage.tsx`, and `moveCam`, `requestDraw` and `pins3d` in
`frontend/src/components/Map3D.tsx`.

### Part F — Photos, the meter and the Photo plan

**F1 — C.** Each account starts with a quota of 209,715,200 bytes — 200 MB
(`FREE_PHOTO_BYTES`) — which at about 200 KB a photo is roughly 1,000 photos. The quota
belongs to the account, not to one store, and the Photo plan raises it to 10 GB
(`PLAN_PHOTO_BYTES`). *See:* `FREE_PHOTO_BYTES` and `PLAN_PHOTO_BYTES` in
`worker/src/photos.ts`.

**F2 — C.** Only a product's original photo is metered, by the bytes actually stored, and
it is charged to the account that uploaded it. Imported photos are metered to the
importer. Replacing a photo swaps the charge rather than adding one — but the new photo is
charged, so D does count, once. Floor backgrounds, logos and the example stores' own
photos are not metered. A crop (`image-crop`) is cut from the original and is free — which
is why it needs an original: otherwise it would be a way around the meter.
*See:* `chargePhotoIfWithinQuota` in `worker/src/photos.ts`, and the `image-crop` route in
`worker/src/routes/catalog.ts`.

**F3 — D.** `chargePhotoIfWithinQuota` runs a single statement: add the bytes where
`photo_bytes_used` plus the new bytes is still within the quota. The database applies the
two statements one after the other, so the second one's condition is false and nothing is
charged. Reading the usage and then writing it in two steps could let both through. When
the charge fails, the upload is not kept and the server answers 402 with an explanation,
an `upgrade` flag and the used and total bytes. *See:*
`chargePhotoIfWithinQuota` in `worker/src/photos.ts`, and `outOfStorage` in
`worker/src/routes/catalog.ts`.

**F4 — B.** The meter is a ledger. Each product records how big its original photo is
(`image_bytes`) and which account paid for it (`image_paid_by`). `releaseProductPhoto`
clears that entry with a conditional `UPDATE` (only where `image_bytes` is above zero) and
refunds only when a row changed, so the second call finds nothing on the ledger. Removing
the photo, replacing it, deleting the product and deleting the whole store
(`releaseStorePhotos`) all work this way, and `refundPhoto` never takes usage below zero.
*See:* `releaseProductPhoto`, `releaseStorePhotos` and `refundPhoto` in
`worker/src/photos.ts`.

**F5 — C.** `verifyPlanPrice` fetches the configured Price before the first checkout and
compares it with `PHOTO_PLAN` — the same constant the pricing dialog shows. A mismatch
throws, the `/plan/checkout` route answers 502 with a neutral message, and the detail is
logged for the operator. The check is read once per Worker instance, and a failed one is
not remembered, so fixing the Price in Stripe takes effect without a redeploy.
*See:* `verifyPlanPrice` in `worker/src/stripe.ts`, and `PHOTO_PLAN` in
`worker/src/config.ts`.

**F6 — A.** The plan's writes are idempotent by design: `activatePlan` sets the plan active
and its renew date, and its SQL replaces the date only when the new one is later. A
replayed or concurrent webhook therefore needs no dedupe table at all. Each event is
matched to an account by subscription, then by customer, then by the user id attached at
checkout. Signatures are checked first (F9). *See:* `handleStripeWebhookEvent` and
`activatePlan` in `worker/src/stripe.ts`.

**F7 — B.** `/plan/cancel` sets cancel-at-period-end in Stripe (`setPlanCancellation`) and
records the end date here; `/plan/resume` takes it back before that date. When the
subscription ends — a webhook says so — `deactivatePlan` switches the plan off and
`setPlanQuota` returns the allowance to the free 200 MB. Nothing is ever deleted: an
account over the allowance keeps every photo and simply cannot add new ones.
*See:* `setPlanCancellation` and `deactivatePlan` in `worker/src/stripe.ts`, `setPlanQuota`
in `worker/src/photos.ts`, and the `/plan/cancel` and `/plan/resume` routes in
`worker/src/routes/auth.ts`.

**F8 — D.** `importBundle` decodes every embedded image and runs it through `detectImage`
— the same gate uploads pass — before a single row is written. Real PNG, JPEG or WebP
bytes are kept under a new name, with the extension the bytes imply; anything else is
dropped. The product photos the bundle does bring are then metered to the importer, and a
bundle that does not fit is refused with 402 up front. *See:* `importBundle` in
`worker/src/transfer.ts`, and `detectImage` in `worker/src/storage.ts`.

**F9 — B.** Stripe signs the exact bytes of the request with a shared secret and sends the
signature in a header, together with a timestamp. The server recomputes the signature over
the raw body and compares; a timestamp more than five minutes from now is rejected to stop
replayed requests. This is why the webhook must receive the raw body, not a re-encoded
copy. *See:* `verifyStripeSignature` in `worker/src/stripe.ts`, and the `/stripe` webhook
route in `worker/src/routes/webhooks.ts`.

### Part G — Integrations and trust features

**G1 — A.** The token is sealed with AES-GCM before it is stored. The key comes from
`CREDENTIALS_KEY` if set, otherwise it is generated once and kept in the database.
*See:* `seal` in `worker/src/sealed.ts`.

**G2 — C.** The webhook is authenticated by an HMAC signature over the raw body. Its event
id is recorded so a repeated delivery changes nothing. An order reduces stock for the items
ordered; an inventory update sets the stock level. Connected stores also re-sync every
hour on the Worker. *See:* `webhookHmacValid` and `handleWebhook` in
`worker/src/shopify.ts`, the `/shopify` webhook route in `worker/src/routes/webhooks.ts`,
and `hourlyJobs` in `worker/src/index.ts`.

**G3 — D.** Zero-hit searches are demand the store is missing: people looked for something
and did not find it. The analytics panel lists them with an "Add as item" button. Since the
server never sees most searches, the browser reports them itself: a small message after the
shopper stops typing, and another when a result is clicked. The server stores the query
text, the hit count and the clicked product — no IP address and no user. *See:*
`AnalyticsPanel` in `frontend/src/components/AnalyticsPanel.tsx`, `searchEvent` in
`frontend/src/components/ViewerPage.tsx`, and `recordSearch` in `worker/src/analytics.ts`.

**G4 — A.** A signed-in account is the only gate — there is no bot check. One open report
per product per person, at most 20 a day each (`DAILY_REPORT_CAP`), and the owner can
resolve or dismiss. *See:* `fileReport` in `worker/src/reports.ts`.

**G5 — C.** The owner asks for a token and publishes it on the website they claim: a
`<meta name="storemap-verify">` tag on the home page, or a DNS TXT record
`storemap-verify=TOKEN`. StoreMap fetches the site and looks for it; the fetch refuses
private and loopback addresses. Once verified, the store appears in the directory and in
"stores near me". *See:* `verifyWebsite` and `verifyDns` in `worker/src/verify.ts`.

### Part H — Demo maps and day-to-day running

**H1 — D.** The seeder runs on every cold start, not only the first one. That is how the
example stores keep following their specs when those change — and also why a mistake in the
seeder can act at any time. A cold start happens whenever Cloudflare starts a fresh copy
of the Worker; each run is cheap, because a store that is already up to date is only
checked, not rebuilt. Setting `SEED_DEMO` to `"false"` turns it off. *See:* `seedDemoMaps`
in `worker/src/seed.ts`, called from `bootstrap()` in `worker/src/migrate.ts`.

**H2 — C.** The seeder acts only on stores owned by a demo account — one the seeder itself
created, with an `@storemap.demo` address. Nobody can sign in as those accounts, so a demo
store is edited through its spec, or after its owner is pointed at a real user. A
customer's store is never rebuilt or deleted, even if it sits on a slug the seeder used to
use. *See:* `deleteDemoStore` and `seedExample` in `worker/src/seed.ts`.

**H3 — B.** `deleteDemoStore` joins the store to its owner and deletes only when the owner
is a demo account (`provider = 'dev'`, an `@storemap.demo` address). The same guard
protects a current example store that someone claimed: it is neither rebuilt nor filled
in. Seven slugs are retired on each run; a customer's store on one of them survives. Mind
the date: when this quiz was written the fix was committed but not yet live, and the build
on item.place still deleted by slug alone (risk R1 in the review). *See:*
`deleteDemoStore` in `worker/src/seed.ts`, and the tests in
`worker/test/rebuild.test.ts`.

**H4 — A.** The harness boots the runtime the Worker actually deploys to, so real SQL,
real R2 objects and real HTTP are exercised. Its `signIn()` creates an account and a
session row and signs the cookie the Worker would set — no login page is needed.
Playwright points a real browser at the same server; its journeys include buying the Photo
plan against a stand-in for Stripe's API. Build the SPA first: the Worker serves
`frontend/dist`. *See:* `startServer` in `worker/test/harness.ts`, and
`e2e/journeys.spec.ts`.

**H5 — D.** `sqliteEnv()` in `worker/test/helpers/d1.ts` wraps Node's built-in `node:sqlite`
in the small shape the Worker's code expects of D1 (`prepare().bind().run()`, `first()`,
`all()`, `batch()`), with the real migrations applied. Because real SQL runs, a
conditional `UPDATE` such as the photo meter's (F3) is tested for what it really does; a
hand-written fake could not imitate it. `insertUser()` then adds a test account. *See:*
`sqliteEnv` and `insertUser` in `worker/test/helpers/d1.ts`.

---

## Score guide

| Right | What it suggests |
|---|---|
| 40–47 | You know the systems well enough to change them |
| 30–39 | Solid. Re-read the parts you missed in §3 of the review |
| 20–29 | The foundations are there. Read the answer key in full, then ARCHITECTURE.md §1–3 |
| Under 20 | Start with ARCHITECTURE.md §1–3, §7 and §8, then come back |

---

## Labs — see it for yourself

All read-only except where noted. To run things locally, build the site and start the
Worker: `npm run build` in `frontend/`, then `npm run dev` in `worker/`, and open
`http://localhost:8787`. Signing in needs a Hanko project (`HANKO_API_URL`); without one
the login page says so, and the no-account sandbox — a demo map on the homepage, **Edit a
copy — free** — is the way to try the editor.

1. **Watch one request.** Open a demo store with the browser's developer tools on the
   Network tab. Find `/api/public/stores/…` and look inside: the floors, the elements, the
   products, the pins with their `meta`.
2. **Read the flags.** Run `curl https://item.place/api/auth/me`. It says which sign-in
   is on. After this round is deployed it also says whether the Photo plan is on sale
   here — `photoPlan` under `providers` — and at what price.
3. **Find your session.** Sign in — on item.place, or locally with Hanko configured — then
   look under Application → Cookies for `st_session`.
   Type `document.cookie` in the console: the cookie is not there, because it is
   `HttpOnly`. Since this round, the cookie is only half of it: the Worker's `sessions`
   table holds a row for it, and deleting that row is what signing out does.
4. **Watch the router work.** Open the Convenience Store example, search for an item,
   switch between 2D and 3D. The route appears with no new network request — it was
   computed in the browser.
5. **Read a planogram.** Click a shelf and open its planogram. Switch the view modes. Select
   a facing and note its row and its width; those came from the pin.
6. **Bring a list.** Open `/s/convenience-store-example?list=` followed by two exact
   product names separated by a comma. Both join one trip.
7. **Turn the screen.** In the developer tools, switch to a phone-sized window and open a
   demo store. Tap the rotate button under the zoom controls, then drag the map. This works
   on the current code, and on item.place once this round is deployed.
8. **Run the tests.** `cd worker && npm test` · `cd frontend && npm test` ·
   `cd e2e && npm test` (that one builds the site first and opens a real browser). The
   Worker's integration tests serve `frontend/dist`, so build the site before them too.
   Reading the names of the tests alone is a tour of what the system promises to do.
9. **Switch the 3D engine.** Open a demo store in 3D with the Network tab open: the first
   3D view fetches the `threeScene` chunk, which is three.js. The button above the zoom
   controls names the engine drawing the map — click it and watch the canvas swap, with
   the labels and taps unchanged.
10. **Read the two functions that guard the money.** In `worker/src/photos.ts`, read
    `chargePhotoIfWithinQuota`: one conditional `UPDATE` decides whether a photo is kept.
    Then, in `worker/src/stripe.ts`, read `verifyPlanPrice`: it decides whether the plan
    may be sold at all.
