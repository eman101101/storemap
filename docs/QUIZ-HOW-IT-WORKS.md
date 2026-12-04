# How StoreMap works — a quiz for the owner

**Companion to** [PROJECT-REVIEW.md](PROJECT-REVIEW.md) · reflects the code on 2026-12-04:
commit `95d6cec` plus the removal of the dev login and Turnstile

Forty-seven questions in eight parts, covering the whole project: how it is built, how a
sign-in becomes a session, how a map and a planogram are stored, how a shopper gets a
route, where photos and money flow, and how the demo maps are kept up to date.

**How to use it.** Answer each question before looking. The answer key is at the end, and
every answer explains *why* and points to the file where you can see it for yourself. The
questions are multiple choice; the explanations are the real content. If a part goes badly,
the review's §3 covers the same system in more depth.

| Part | Topic | Questions |
|---|---|---|
| A | The big picture — engines, data, deploys | A1–A6 |
| B | Sign-in, sessions and roles | B1–B6 |
| C | Stores, maps and the editor | C1–C7 |
| D | Products, pins, groups and planograms | D1–D5 |
| E | The shopper's view — search, routes, 3D | E1–E6 |
| F | Photos, storage and billing | F1–F6 |
| G | Integrations and trust features | G1–G6 |
| H | Demo maps and day-to-day running | H1–H5 |

---

## Part A — The big picture

**A1.** How many server implementations does StoreMap have?

- A. One: a Node server that is also deployed to Cloudflare
- B. Two: an Express + SQLite server and a Cloudflare Worker (Hono + D1) that mirror each other
- C. Three: one each for the editor, the shopper view and the API
- D. None: everything runs in the browser

**A2.** Which one serves item.place?

- A. The Node server, running in a container
- B. Both, split by traffic
- C. The Cloudflare Worker
- D. A static file host with no server

**A3.** You add a new field to product pins on the server. What else must you do?

- A. Add it to both engines, each with its own test
- B. Add it to the Node server only; the Worker follows on the next deploy
- C. Add it to the Worker only, because that is what is live
- D. Nothing — the Worker reads the Node code

**A4.** Where are database changes recorded, and what differs between the engines?

- A. In one shared file; nothing differs
- B. Only in the Worker; Node is rebuilt from scratch each time
- C. In SQL files that are run by hand before each deploy
- D. In `backend/src/db.js` and `worker/src/migrate.ts`; the Worker has two more numbered steps, but both end at the same schema

**A5.** A fresh copy of the Worker starts (a "cold start"). What happens before it answers its first request?

- A. Nothing, until a user signs in
- B. It rebuilds the whole database from the demo specs
- C. It runs pending migrations, makes sure a session-signing secret exists, and — in self-hosted mode — brings the demo stores up to date
- D. It downloads the frontend from the Node server

**A6.** You commit a fix and push it. Is it live on item.place?

- A. Yes, a push deploys automatically
- B. Only if the tests pass
- C. Only when the hourly cron runs
- D. No — committing and deploying are separate; it goes live when `npx wrangler deploy` is run from the repo root

## Part B — Sign-in, sessions and roles

**B1.** An owner signs in with Hanko. How does the app know who they are afterwards?

- A. The app reads the Hanko cookie on every request
- B. Hanko calls the app's server with the user's details
- C. The browser sends the Hanko token to `/api/auth/hanko`; the server verifies it against Hanko's published keys and sets its own `st_session` cookie
- D. The email address is stored in the browser and sent with each request

**B2.** What is inside the `st_session` cookie?

- A. A server-side session id that points to a row in a `sessions` table
- B. The user's email and name, readable by page scripts
- C. An encrypted copy of the user's profile
- D. A signed token holding the user id and an expiry, valid 30 days; HttpOnly, so page scripts cannot read it

**B3.** What happens when a user signs out?

- A. All of the user's devices are signed out
- B. The server deletes their session row
- C. The cookie is cleared in the browser; the token itself would still work until it expires if someone had copied it
- D. The server forgets its signing secret

**B4.** Which role lets an employee edit products and stock, but not move shelves?

- A. owner
- B. manager
- C. layout
- D. stock

**B5.** Someone opens an invitation link to join a store's team. What must happen before they can accept?

- A. Nothing — the link adds them straight away
- B. They must be signed in as the invited email address
- C. An owner must click approve
- D. They must enter a code from an email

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

**C4.** What does the Lock button do in the editor?

- A. Stops items being selected or moved, so a drag pans the map instead
- B. Saves the map so nobody else can edit it
- C. Locks the store's public link
- D. Freezes the 3D camera

**C5.** An owner draws a shelf, then wants yesterday's layout back. How?

- A. Pressing Undo always reaches back days
- B. The History tab keeps snapshots (at most one a minute, twenty kept) and restores one after a confirmation
- C. The server keeps every version forever
- D. Export the store and re-import it

**C6.** A visitor has no account and clicks "Create a Map" on the homepage. Where do they land?

- A. On the sign-in page
- B. In a read-only demo
- C. In a sandbox at `/try/…` that runs the whole editor in the browser, saves nothing, and lets them export their work
- D. On a waiting list

**C7.** On a phone the user taps "Rotate screen". What does the app do?

- A. Asks the operating system to turn the page
- B. Re-draws only the map sideways
- C. Scrolls to a landscape layout
- D. Turns the whole app 90° with a CSS transform and translates every pointer position and element box back into the app's own coordinates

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

**D5.** An owner selects a photo on the planogram and taps Rotate twice. What happens?

- A. The photo turns 180°, and that is saved with the pin, so it survives moving the pin
- B. The photo file itself is rewritten on disk
- C. It turns 90° only for this session
- D. Every photo on the shelf turns

## Part E — The shopper's view: search, routes and 3D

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

**E3.** A pin sits in the middle of a shelf. How can a route end there?

- A. It can't; the route stops at the store entrance
- B. The goal snaps to the nearest walkable cell, so the route ends in the aisle in front of the shelf
- C. The shelf counts as walkable for the last metre
- D. The route ends on top of the shelf

**E4.** A shopper adds five items to a trip. In what order are they visited?

- A. The order they were added
- B. Alphabetically
- C. The shortest possible order, guaranteed
- D. Nearest-next from the entrance, with each leg routed in full so the legs join into one line

**E5.** What is under the 3D view?

- A. A game engine such as three.js on WebGL
- B. A pre-rendered video
- C. A software renderer written for this project that draws polygons onto a 2D canvas and sorts them once per data change with a BSP tree
- D. A third-party 3D library

**E6.** On a phone in 3D, a shopper spreads two fingers apart. What should happen?

- A. Zoom in
- B. Zoom out
- C. Rotate the camera
- D. Nothing — pinch only works in 2D

## Part F — Photos, storage and billing

**F1.** Roughly how much photo storage does a free account include?

- A. 20 MB
- B. 2 GB
- C. 200 MB, about 1,000 photos
- D. Unlimited

**F2.** Where do the example stores' product photos live?

- A. In R2, uploaded one by one
- B. On the owner's device
- C. Loaded from the shops' own websites
- D. Inside the database, served from `/media/…`

**F3.** Why is the Stripe price 50 cents per 200 MB, when Cloudflare's storage for 200 MB costs about $0.003 a month?

- A. To pay for the servers
- B. Because R2 bills in 50-cent steps
- C. It is a mistake in the code
- D. Because Stripe refuses card charges under $0.50, so a smaller price would be rejected

**F4.** A shopper pays. Stripe sends the webhook, and the shopper also returns to the site, which triggers the confirmation. How many times is the storage added?

- A. Twice — once per signal
- B. Once: both paths record the Stripe session id in a dedupe table first, so the second one does nothing
- C. Zero — the two cancel out
- D. It depends on which arrives first

**F5.** On item.place today, what happens when an account passes 200 MB of photos?

- A. Nothing: the instance is in self-hosted mode, so photos are not metered at all
- B. Uploads stop until a pack is bought
- C. The oldest photos are deleted
- D. The owner is emailed

**F6.** How does the server know that a webhook really came from Stripe?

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

**G3.** Most searches never reach the server. So how does search analytics know what people typed?

- A. It can't
- B. Cloudflare logs the keystrokes
- C. The owner imports a log file
- D. The browser sends a small report after a search settles and when a result is clicked

**G4.** In search analytics, which list is the most useful for deciding what products to add?

- A. Searches with zero hits — things people looked for that the store does not have
- B. The longest queries
- C. Searches with the most hits
- D. Misspelled words

**G5.** A shopper says a product is in the wrong place. What has to be true for them to report it?

- A. They must be signed in; a repeat report for the same product is ignored, and each person is capped at 20 a day
- B. Anyone can, anonymously
- C. They must pass a bot check
- D. They must be a team member of the store

**G6.** How does a store prove it owns its website to get into the public directory?

- A. It adds a link to item.place
- B. It emails support
- C. It publishes a token on its own site — a `<meta name="storemap-verify">` tag or a DNS TXT record — and StoreMap fetches the site to check
- D. It pays a listing fee

## Part H — Demo maps and day-to-day running

**H1.** When does the demo seeder run on the Worker?

- A. Only once, on the very first boot
- B. Every hour, with the Shopify cron
- C. Whenever a shopper opens a demo store
- D. On every cold start, while the instance is self-hosted

**H2.** Which stores may the seeder rebuild or delete?

- A. Any store whose name matches a demo
- B. Any store that has not been edited for a month
- C. Only stores owned by a built-in demo account (`@storemap.demo` address); a customer's store is never touched
- D. Only the three current example stores

**H3.** A customer names their store "Grand Mart". On the build that is live at the time of this quiz, what happens?

- A. The name is rejected
- B. The store becomes a demo
- C. Nothing special
- D. The store is deleted the next time the Worker cold-starts, because `grand-mart` is on the seeder's retired list and the live code deletes by slug without checking the owner

**H4.** Which test suite opens a real browser and clicks through the shopper and editor journeys?

- A. backend (`node:test`)
- B. e2e (Playwright)
- C. frontend (Vitest)
- D. The CI dependency audit

**H5.** On a Node self-host, the browser console shows a blocked inline script on every page. Why?

- A. Node's Content-Security-Policy only allows scripts from the site itself, and the page's small inline theme script is caught by it
- B. The frontend failed to build
- C. Hanko is blocked
- D. The service worker is out of date

---

## Answer key

### Part A — The big picture

**A1 — B.** There are two servers with the same API and the same schema: `backend/`
(Express, with SQLite built into Node) and `worker/` (Hono, with Cloudflare's D1 database
and R2 file storage). They are mirrored by hand, not generated from one source.
*See:* `backend/src/app.js`, `worker/src/index.ts`.

**A2 — C.** The Worker. `https://item.place/api/health` answers with
`"runtime":"cloudflare-workers"`. The Node server exists so the same product can be
self-hosted on any machine — the repo carries a Dockerfile and Fly and Railway configs.
*See:* `wrangler.jsonc`.

**A3 — A.** Because the engines are mirrored by hand, a change made in one does not reach
the other. The rule is: every server change lands in both, with a test in each. The photo
rotation field `imgRot` is an example: it is in both catalogue routes, with a test in each
suite. *See:* `backend/src/routes/catalog.js`, `worker/src/routes/catalog.ts`.

**A4 — D.** Each engine keeps its own numbered list of migrations. Node has 21, the Worker
23 — its two extra steps cover a storage spending budget and unique product SKUs. The
numbers differ; the end state is the same schema. They run automatically at boot — nobody
applies them by hand. *See:* `backend/src/db.js`, `worker/src/migrate.ts`.

**A5 — C.** Before the first request is answered, the Worker runs any pending migrations,
generates a session-signing secret if there is none and stores it in the database, and —
when the instance is in self-hosted mode, as item.place is — runs the demo seeder so the
example stores follow their specs. *See:* `bootstrap()` in `worker/src/migrate.ts`, called
from `worker/src/index.ts`.

**A6 — D.** Committing records the code; deploying publishes it. Continuous integration
only runs the tests, and nothing deploys on a push. Deploying is
`npx wrangler deploy` from the repo root, which builds the site first and then ships code
and site together. This is why the live site can be a commit behind. *See:*
`.github/workflows/ci.yml`, `wrangler.jsonc`.

### Part B — Sign-in, sessions and roles

**B1 — C.** The Hanko widget signs the user in and leaves its token in a cookie. The
browser then posts that token to `/api/auth/hanko`. The server checks the token's signature
against the keys Hanko publishes, requires a verified email, creates or updates the `users`
row, and replies with its own cookie. From then on the app never talks to Hanko again.
*See:* `backend/src/auth/hanko.js`, `backend/src/routes/auth.js`.

**B2 — D.** The cookie is a token signed with the server's secret, holding the user id and
an expiry 30 days out. There is no session table — the signature is the proof. It is marked
`HttpOnly` (page scripts cannot read it), `SameSite=Lax`, and `Secure` in production.
*See:* `backend/src/auth/session.js`, `setCookie` in `backend/src/lib/http.js`.

**B3 — C.** Because nothing is stored server-side, signing out can only clear the cookie in
that browser. A token copied before then keeps working until it expires. Fixing this means
keeping a session list on the server — it was deferred earlier, and is listed in the
review as R10. *See:* `backend/src/auth/session.js`.

**B4 — D.** There are five roles. Owner and manager may change the map and the catalogue;
layout may change only the map; stock may change only the catalogue; viewer is read only.
The server checks the role on every route, not just in the buttons.
*See:* `backend/src/lib/members.js`, `MemberRole` in `frontend/src/types.ts`.

**B5 — B.** An invitation link works for 48 hours and only for the email that was invited.
Opening it shows the invitation; accepting requires being signed in as that address.
*See:* `frontend/src/components/Team.tsx`, `backend/src/routes/members.js`.

**B6 — A.** Hanko is the only way in; on the Worker, Cloudflare Access is the one
alternative. There is no local login route on either server. Earlier builds had a
passwordless "dev login" that accepted any email — it has been removed from the code. The
no-account sandbox (`/try/…`) still lets anyone try the editor, but nothing is published
from it. The tests never see a login page: they create a user and sign the same cookie the
server would set. *See:* `frontend/src/components/Login.tsx`, `backend/test/helpers.mjs`.

### Part C — Stores, maps and the editor

**C1 — A.** A store has floors. Each floor holds map elements: shelves, walls, zones,
entrances. A pin says that a product is at a spot on a floor — usually on a shelf, which
the pin records in its `meta` as `shelfId`. *See:* the tables in `backend/src/db.js` and
`frontend/src/types.ts`.

**C2 — C.** Every coordinate in the project is in metres, measured from the floor's
top-left corner, with y growing downward (the screen convention). `w` and `h` are the
shelf's width and depth in metres; `rot` is degrees clockwise around its centre. This
shelf is 3 m long and 0.6 m deep, turned sideways.
*See:* ARCHITECTURE.md §1 and §3.

**C3 — B.** Only walls and shelves block walking. The router keeps a 0.3 m clearance
around them — about half a shopper's shoulder width. Zones and aisles are labels on the
floor and are walkable. *See:* `buildNavGrid` in `frontend/src/lib/navgrid.ts`.

**C4 — A.** Lock is a working mode, not a security feature. While it is on, items cannot be
selected or moved, so dragging anywhere just pans the map — useful on a phone. It is
separate from the per-item lock, which keeps one fixture from being selected.
*See:* `locked` in `frontend/src/components/MapCanvas.tsx`.

**C5 — B.** Autosave replaces a floor's elements in one go, and History keeps snapshots of
the map — no more than one a minute, twenty kept. Restoring one asks for confirmation
first. Undo is for the last few moves; History is for bigger mistakes.
*See:* the History tab in `frontend/src/components/EditorPage.tsx`.

**C6 — C.** "Try it out" runs the real editor without an account. The whole store lives in
memory in the browser, nothing is saved to a server, and the visitor can export their work
as a bundle and import it later. *See:* `frontend/src/localStore.ts`,
`frontend/src/components/TryEditor.tsx`.

**C7 — D.** A web page cannot make the phone rotate, so the app rotates itself: the whole
page is turned 90° with a CSS transform. The browser then reports touch positions and
element boxes in screen coordinates, so every one of them is translated back into the
app's own coordinates (app x = screen y; app y = screen width − screen x).
*See:* `frontend/src/lib/screenRotation.ts`, and `html.rotate-90` in
`frontend/src/styles.css`.

### Part D — Products, pins, groups and planograms

**D1 — A.** A pin is one row in `product_locations`: which product, which floor, x, y, a
rotation, and a `meta` block. The `meta` holds what the planogram needs — the shelf, the
row, the facing width, the size on the map, the group.
*See:* `ProductLocation` in `frontend/src/types.ts`.

**D2 — B.** They are two unrelated rotations. `rot` is a column that turns the pin itself
on the map. `imgRot` lives in `meta` and turns the product photo on the planogram in
quarter turns (0, 90, 180, 270). 180 is upside down.
*See:* the pin `meta` handling in `backend/src/routes/catalog.js`.

**D3 — D.** Item groups keep the map readable. The run of facings shares one visible, titled
pin (`groupPin`), and each facing is marked `groupOnly`: it shows on the planogram, not as
a pin. *See:* `frontend/src/lib/itemGroups.ts`.

**D4 — A.** A planogram is not drawn by hand. It is computed from the shelf's pins: the row
is `meta.shelf_level`, the position along the shelf is where the pin sits on the shelf run,
and the width is `meta.w`. Move the pin, and the facing moves.
*See:* `computeShelfLayout` in `frontend/src/lib/shelfLayout.ts`.

**D5 — A.** Each tap adds a quarter turn, so two taps give 180°. The angle is saved in the
pin's `meta` as `imgRot`, on both engines, so it survives dragging the pin elsewhere. The
photo file itself is never changed. *See:* the Rotate button in
`frontend/src/components/ShelfDetail.tsx`.

### Part E — The shopper's view

**E1 — B.** The shopper's browser already holds the store's products, so for most stores it
matches the search itself with no request. Very large "catalogue" stores ship without their
full product list; for them the server searches a SQLite full-text index that matches word
prefixes. *See:* `localHits` and `isRemote` in `frontend/src/components/ViewerPage.tsx`.

**E2 — C.** The router treats the floor as a grid of 0.25 m cells. Cells within 0.3 m of a
wall or shelf are blocked. It starts from the entrance nearest the goal, searches with A*
in eight directions, then "string-pulls" the path to drop every waypoint that can be
skipped in a straight line — typically leaving 3 to 7 points.
*See:* `frontend/src/lib/navgrid.ts`.

**E3 — B.** A pin is usually inside the shelf's footprint, where nobody can stand. So the
goal snaps to the nearest walkable cell — up to 6 m away — and the route ends in the aisle
in front of the shelf. *See:* `nearestOpen` in `frontend/src/lib/navgrid.ts`.

**E4 — D.** A trip visits stops nearest-first: from where it is, go to the closest unvisited
stop. It is a good rule of thumb, not a guarantee of the shortest tour. Each leg is routed
in full and ends in the aisle in front of its stop, so the legs join into one line that
never crosses a shelf. Trips are single-floor. *See:* `computeTrip` in
`frontend/src/lib/navgrid.ts`.

**E5 — C.** About 1,700 lines of TypeScript written for this project, drawing onto an
ordinary 2D canvas. There is no WebGL and no 3D library. Once per data change it sorts the
faces into a BSP tree; each frame then only projects, clips and draws them. That was chosen
over the usual per-pixel depth buffer because rasterising every pixel in JavaScript would
cost about ten times more per frame. *See:* `frontend/src/lib/render3d.ts`.

**E6 — A.** Spreading your fingers zooms in, as in every map app. In 3D this was inverted
until `95d6cec`: camera distance now follows `start distance × start spread ÷ current
spread`, so a wider spread means a shorter distance. *See:* `pinchCameraDistance` in
`frontend/src/lib/render3d.ts`.

### Part F — Photos, storage and billing

**F1 — C.** Each account starts with a quota of 209,715,200 bytes — 200 MB — which at about
200 KB a photo is roughly 1,000 photos. The quota belongs to the account, not to one
store. *See:* migrations 010 and 011 in `backend/src/db.js`.

**F2 — D.** Ordinary uploads go to R2 (or to disk on Node) under random file names. The
example stores are different: their photos are copied into the database by the seeder and
served from `/media/…`. *See:* `worker/src/media.ts`, `backend/src/lib/media.js`.

**F3 — D.** Storage itself is almost free: 200 MB on Cloudflare R2 is about three tenths of
a cent a month. But Stripe will not accept a card charge below $0.50, so the lowest price
that can actually be collected is 50 cents. The rate is a setting.
*See:* `storagePriceCents` in `backend/src/lib/stripe.js`.

**F4 — B.** Both the webhook and the return to the site end in the same function, which
first records the Stripe session id in a dedupe table and only then adds the quota.
Whichever arrives second finds the id already there and does nothing. The server also
refuses to confirm a session that belongs to a different account.
*See:* `creditStorageSession` in `backend/src/lib/stripe.js`.

**F5 — A.** Nothing. item.place runs in self-hosted mode, and in that mode the meter is
skipped: photos are free and unlimited for everyone. The quota is only counted and enforced
on a hosted instance. This is why the review says the pricing model has to be settled
before Stripe is switched on. *See:* `chargePhotoBytes` in `backend/src/routes/catalog.js`.

**F6 — B.** Stripe signs the exact bytes of the request with a shared secret and sends the
signature in a header, together with a timestamp. The server recomputes the signature over
the raw body and compares; a timestamp more than five minutes from now is rejected to stop
replayed requests. This is why the webhook must receive the raw body, not a re-encoded
copy. *See:* `verifyStripeSignature` in `backend/src/lib/stripe.js`.

### Part G — Integrations and trust features

**G1 — A.** The token is sealed with AES-GCM before it is stored. The key comes from
`CREDENTIALS_KEY` if set, otherwise it is generated once and kept in the database.
*See:* `backend/src/lib/sealed.js`, `worker/src/sealed.ts`.

**G2 — C.** The webhook is authenticated by an HMAC signature over the raw body. Its event
id is recorded so a repeated delivery changes nothing. An order reduces stock for the items
ordered; an inventory update sets the stock level. Connected stores also re-sync every
hour on the Worker. *See:* `backend/src/routes/webhooks.js`,
`backend/src/lib/shopify.js`.

**G3 — D.** Since the server never sees most searches, the browser reports them itself: a
small message after the shopper stops typing, and another when a result is clicked. The
server stores the query text, the hit count and the clicked product — no IP address and no
user. *See:* `searchEvent` in `frontend/src/components/ViewerPage.tsx`,
`backend/src/lib/analytics.js`.

**G4 — A.** Zero-hit searches are demand the store is missing: people looked for something
and did not find it. The analytics panel lists them with an "Add as product" action.
*See:* `frontend/src/components/AnalyticsPanel.tsx`.

**G5 — A.** A signed-in account is the only gate — there is no bot check; Turnstile support
was removed from the code. One open report per product per person, at most 20 a day each,
and the owner can resolve or dismiss. *See:* `backend/src/lib/reports.js`.

**G6 — C.** The owner asks for a token and publishes it on the website they claim: a
`<meta name="storemap-verify">` tag on the home page, or a DNS TXT record
`storemap-verify=TOKEN`. StoreMap fetches the site and looks for it; the fetch refuses
private and loopback addresses. Once verified, the store appears in the directory and in
"stores near me". *See:* `backend/src/lib/verify.js`.

### Part H — Demo maps and day-to-day running

**H1 — D.** In self-hosted mode the seeder runs on every cold start, not only the first
one. That is how the example stores keep following their specs when those change — and
also why a mistake in the seeder can act at any time. A cold start happens whenever
Cloudflare starts a fresh copy of the Worker. *See:* `seedDemoMaps` in
`worker/src/seed.ts`, called from `bootstrap()`.

**H2 — C.** The seeder acts only on stores owned by a demo account — one the seeder itself
created, with an `@storemap.demo` address. Nobody can sign in as those accounts (there is
no local login), so a demo store is edited through its spec, or after its owner is pointed
at a real user. A customer's store is never rebuilt or deleted, even if it sits on a slug
the seeder used to use. *See:* `deleteDemoStore` in `worker/src/seed.ts`.

**H3 — D.** Slugs are made from store names, and `grand-mart` is one of seven slugs the
seeder retires on each run. On the live build at the time of this quiz, retirement deletes
by slug without checking the owner, so that store would be deleted at the next cold start.
The fix is committed (`95d6cec`) and goes live when it is deployed. This question describes
the live build as of 2026-12-03. *See:* risk R1 in
[PROJECT-REVIEW.md](PROJECT-REVIEW.md).

**H4 — B.** Four suites run: backend (`node:test`, the real server on a throwaway
database), worker (Vitest), frontend (Vitest in a simulated browser), and e2e — Playwright
driving a real browser through a real server. *See:* `e2e/journeys.spec.ts`.

**H5 — A.** Node sends a Content-Security-Policy that allows scripts only from the site
itself. The page has one small inline script that sets the theme before the app loads, so
it is blocked and logs an error. The Worker sends no policy at all for exactly this reason.
*See:* `backend/src/app.js`, `frontend/index.html`.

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
server: `cd frontend && npm run build`, then `cd ../backend && node src/index.js`, and open
`http://localhost:8787`. Signing in needs a Hanko project (`HANKO_API_URL`); without one
the login page says so, and the no-account sandbox — a demo map on the homepage, **Edit a
copy — free** — is the way to try the editor.

1. **Watch one request.** Open a demo store with the browser's developer tools on the
   Network tab. Find `/api/public/stores/…` and look inside: the floors, the elements, the
   products, the pins with their `meta`.
2. **Read the flags.** Run `curl https://item.place/api/auth/me`. It says which sign-ins
   are on and whether the instance is self-hosted. After the next deploy it will also say
   whether Stripe is on.
3. **Find your session.** Sign in — on item.place, or locally with Hanko configured — then
   look under Application → Cookies for `st_session`.
   Type `document.cookie` in the console: the cookie is not there, because it is
   `HttpOnly`.
4. **Watch the router work.** Open the Convenience Store example, search for an item,
   switch between 2D and 3D. The route appears with no new network request — it was
   computed in the browser.
5. **Read a planogram.** Click a shelf and open its planogram. Switch the view modes. Select
   a facing and note its row and its width; those came from the pin.
6. **Bring a list.** Open `/s/convenience-store-example?list=` followed by two exact
   product names separated by a comma. Both join one trip.
7. **Turn the screen.** In the developer tools, switch to a phone-sized window and open a
   demo store. Tap the rotate button under the zoom controls, then drag the map. This works
   on the current code locally, and on item.place once `95d6cec` is deployed.
8. **Run the tests.** `cd backend && npm test` · `cd worker && npx vitest run` ·
   `cd frontend && npx vitest run`. Reading the names of the tests alone is a tour of what
   the system promises to do.
9. **Read the one rule that matters most right now.** Open
   `backend/src/lib/entitlements.js`. It is eighteen lines, and it decides who may upload
   photos.
