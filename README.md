# item.place

**An in-store product mapping web app.** Shoppers search a product and see exactly where
it is. Store owners draw and edit their maps with a built-in browser editor and sign in
with **Hanko** (or, where the site has switched it on, with an email and password of the site's own)
```
┌────────────────────────────────────────────────────────────────┐
│  Shopper (any device)            Store owner                   │
│  /s/harbor-market                /dashboard                    │
│  search "milk" → pin on map      draw shelves, pin products    │
└───────────────┬──────────────────────────┬─────────────────────┘
                │        one origin        │
        ┌───────▼──────────────────────────▼───────┐
        │  Cloudflare Worker (Hono).               │
        │  · Sign-in: Hanko, or an email of its own│
        │  · REST API  · Membership (Stripe)     │
        │  · D1 (SQLite)  · R2 media  · static SPA │
        └──────────────────────────────────────────┘
```

---

## Run it locally

The whole site runs on one machine, with no Cloudflare login — see
[DEVELOPMENT.md](DEVELOPMENT.md): install, build the SPA, `cd worker && npm run dev`,
then open http://localhost:8787.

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
- **Scan a barcode** — **Scan** by the search opens the phone's camera on the
  pack's barcode, and the map goes to the item as if it had been searched
  for. The digits can be typed where there is no camera. The decoder is
  loaded only when someone presses Scan (about 130 KB compressed), so a
  shopper who never does never downloads it.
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
  stays on screen in both 3D and the 2D SVG view.
- **One 3D map, drawn on the GPU** — the shopper's 3D map, the editor's and
  the homepage hero are all drawn with **WebGL** (three.js on the GPU):
  flat-shaded faces, with the depth buffer settling what lies in front of
  what. Labels, markers and taps are a screen-space overlay on a transparent
  canvas above the raster. three.js is loaded on demand — only when a 3D map
  opens — so visitors who never open one never download it. A device without
  WebGL2 (or whose GPU takes its context back) is shown the 2D plan instead,
  and told why. Only what changed is rebuilt: a dragged shelf costs that
  shelf, a hover the one shelf it lifts a facing on. (While shelf photos are
  on, the photos share a few texture pages instead of a texture each.)
- **Shelf photos — off for now.** Each pinned product's photo can stand on its
  shelf in 3D, where the product is — a store with more than 500 pinned
  products only around a searched item, with a **Photos** switch above the
  zoom buttons to stock every shelf instead. One switch brings the photos and
  the switch back: `SHELF_STOCKING` in `frontend/src/lib/stocking.ts`.
- **Stock and price — off for now.** Nothing of either is shown while they are
  being refined: no price on an item's sheet, in the search, on a planogram or
  on a printout; no Stock page, low-stock badge, Shopify or Google panel on the
  owner's side; and an item that is not on the map is said so, not called out
  of stock. The data stays where it is and the API is untouched. One line each
  brings them back: `FEATURES` in `frontend/src/lib/features.ts`.
- **Big catalogues** — a store with more than 2,000 items opens with its first
  2,000 and fetches the rest a page at a time ("Show more products").
- **Themes** — light/dark/system appearance for the whole app via the
  **Account** menu in the top bar (which also holds sign-in, FAQ and Settings),
  saved per device. Dark mode restyles the whole UI **and the 3D map**
  (dim fixtures, dark backdrop, light labels).
- Multi-floor support, entrance/exit markers, tap a shelf (2D) to see its layout
- Aisle labels on the map (2D and 3D); hover an aisle's `≡` symbol for what's
  stocked along it
- **Labels by zoom** — a floor is read in sections as it is zoomed: its
  departments first, then its aisles (`AISLE 4`, and nearer, the sign over
  it, `4 · Pantry · Drinks`), then the shelf titles (the sections), then what
  is on them. One rule for the 2D and the 3D map — so many screen pixels to a
  metre of floor at each label's own place — and a phone, whose map is
  smaller, opens each section a few steps later than a desktop does. What an
  aisle says depends on the zoom alone, never on how the map is turned, and a
  sign with no room on its strip is hung whole over the aisle, never cut down.
  A shelf's department is written where its own title will be: along a
  gondola's face, and across the face of a gondola lying along the floor — a
  face too thin on screen for a line is named in the aisle it looks onto.
  An **Aa** key above the zoom buttons shows which section is open and zooms
  to any of them, in the shopper's view and in the editor.
- **Room for a name** — opening a section is one thing; whether a name is
  written where it stands is another. A name gives way where it would cross
  one written before it: in 2D every name on the map, the department badges
  included — an aisle's keeps its place by moving along its strip, and where
  its neighbours lie closer together than their names are tall every other
  one stands — and in 3D a place's name beside its marker. What gives way
  comes back as the floor is zoomed, so a supermarket seen whole on a phone is
  a map, not a pile of text. The homepage's hero is judged by its own zoom,
  and its labels open as its camera flies in.
- **The 3D map's labels are the floor's** — turning or panning the camera
  changes none of them: which are on is settled by the view's zoom and by what
  stands where on the floor. The one thing that hides a label is a shelf in
  front of it — the name on the far side of a gondola, behind the gondola.
  The item you searched for and a list's stops are written on a ground of
  their own, over the labels, and move none of them; and an eye button in the
  search box (**Labels**) takes the map's own labels off while you search.
- **Names that stay put in 2D** — where you pan to changes no name there
  either: on a big floor a group's title gives way to another by the floor
  alone, never by what is on screen at the moment; the zoom alone changes it.
- **A search that changes once** — in a store whose search goes to the
  server, the list keeps its last answer while the next one is looked up and
  changes when it lands: never first the store's own few items, then the
  server's in another order. A line above the rows says it is looking.
- **On a phone** — the item looked up is one row: its name, **＋** to add it
  to the list, and a turn that opens the rest (photo, where it is, the
  actions). The list is one row too, opened the same way, so the map keeps
  the screen.
- Touch-first: one-finger pan, pinch zoom, two-finger drag to pan the 3D
  camera sideways; fully responsive

**For store owners & their teams** — sign-in (Hanko; or an email and password, where the site offers it)
- **Plans** — a **free plan for good**: every store, every product, the whole
  team, Shopify, API keys, Google's feeds, suppliers and orders, the
  connectors, planograms, low-stock alerts, QR printouts and counting stock —
  and 200 MB of photos. The **membership** — $20 a year, after 30 free days
  with no card asked for — adds two things and nothing else: **10 GB of
  photos** and the **store's analytics insights** (what shoppers searched for,
  and what they couldn't find). **The photo allowance stops adding and never
  hides or deletes anything**: shoppers never see it, and what an account
  already has stays whole and editable when a membership ends. A membership
  can also be given by hand.
- **Why map a store?** — the case in one paragraph on the homepage, under the
  hero. (An old link to `/why` lands on it.)
- **Homepage** — the animated wordmark; then a first screen that holds the
  tagline, the title, the hero's **showcase** and the actions — **Create a
  Map** is above the fold on every screen. The showcase takes the example
  stores one after another, each the way a shopper uses it: its map, a search
  typed out, the walk to the item, and the shelf it is on — its planogram with
  the item lit — then the other. It rests while the hero is off the screen, and
  while the visitor has the camera. Below: the paragraph, two example
  planograms, and the way to the store directory.
- **The examples** — `/examples`, where the hero's **See the examples** goes: a
  card for each of the two stores, its plan drawn from its own map, and the
  way into the map as its shoppers see it.
- **Automatic planograms** — **✨ Auto arrange** orders a shelf's facings by
  category, then brand, then name, from the bottom row up; adding a whole
  category to a shelf arranges it as it goes.
- **Take several in hand** — Shift-click shelves, walls or labels to add them
  or take them off (⌘/Ctrl-click too), or Shift-drag a box on open floor over
  them; on a phone the **Select multiple** switch (⬚) in the tool rail lets a
  finger do both. What is in hand moves, lines up or deletes together, one
  Undo for the lot — and **Select all** takes the whole floor.
- **Deal with a shelf's items where they stand** — the group's panel lists
  what the shelf holds: **✎** opens an item's own form, **✕** takes it off
  this shelf (it stays among the store's items), and an item already in the
  store goes on the shelf from the planogram's picker — or a new one is made
  straight into the group.
- **Stock and price are off for now** in the interface — the alerts, feeds,
  orders, connectors and the Shopify sync below are all built and tested, and
  come back with their switch (`FEATURES` in `frontend/src/lib/features.ts`).
- **Low-stock alerts** — a minimum per item (by hand, in a file, or through
  the API); what is at or under it is listed on the Stock page and badged on
  the dashboard, with what is already on order said first.
- **QR printouts** — a door sign, a label per category and a label per item,
  each with its QR code, on A4 sheets.
- **Google local inventory** — two files in Google Merchant Center's own
  format, fetched from addresses the owner copies into Merchant Center: the
  items, and what the shop holds under its store code.
- **Stock control** — suppliers, purchase orders raised from what is low (to
  the pack), sent, and received as the goods come in; a physical count that
  writes only what differs from the book.
- **Connectors to other stock systems** — a stock file at an address (CSV,
  tab-separated or JSON), read on the hour; and a webhook told of every change
  to the counts, signed with a secret and retried until taken.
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
- **Activity log** — who invited, removed or changed the role of a member,
  connected Shopify or Google's feeds, raised, sent, received or cancelled an
  order, counted stock, created an API key or deleted a store, in the Team
  modal (managers and owners).
- **Move a store** — export it as one file (floors, map, catalogue, pins,
  stock and its images) and import it into another account. Every embedded
  image is verified before anything is written, and the photos it brings
  count against the importer's storage.

**For store owners** — sign-in (Hanko; or an email and password, where the site offers it)
- Guided map editor with a **pick filter** — *Structures + Labels* selects shelves, walls,
  zones and text labels; *Products* selects and drags product pins without ever grabbing
  the floor or walls. The shelf of a selected item group stays outlined on the map
- **Autosave history** — every minute of editing keeps a snapshot (max 20 per floor,
  auto-pruned); the History tab lists them as a changelog and restores any of them
  with one click
- Guided map editor: walls, shelves, aisles, zones, points of interest and **labels**
  - rectangles, polygons, polylines, points on a meter grid with snapping
  - move / resize / rotate (rotation handle, `R` key, or the panel's ° field),
    duplicate, undo–redo, keyboard shortcuts (`R`, `Del`, `Esc`)
  - **One gesture, one undo step** — a drag of the planogram's Length or Row height
    slider, the 3D view's Rotate slider, a number typed in or a held nudge arrow is
    filed once, when it ends; `⌘/Ctrl+Z` works while a slider still has the focus
  - **Labels** — words on the map (the rail's T): click where they stand, type what
    they say; they are picked up with the structures and listed apart in the outline
  - **Place markers** are drawn icons in a circle — the way in, the way out, the
    service desk, the tills, the lift — one size on screen at every zoom; a place
    named for a department keeps the aisle's emoji
  - **On a phone** the map gets the room: the bar lays out in two rows — its first
    line stays one line whatever the store and its floors are called, and several
    floors scroll sideways — and carries the 2D / 3D switch, the controls card
    sits in the map tools menu, the fitted floor keeps clear of the tool rail
    and the panel's handle, and the resize handles have finger-sized targets
  - **Shelf tool + starter template** — drag shelf rows on the grid, or start a new
    map from the blank-shelves template (walls, entrance, labelled aisle rows)
  - **Trace a photo of your floor plan** — a drawing on paper, a plan on a screen:
    put the plan's four corners where they belong and it is straightened, set
    under the map, and drawn over. An empty floor takes the plan's shape; the
    photo's strength, hiding it and removing it sit on the map
  - debounced autosave — draw and it's saved
- Product catalogue with categories, brands, SKUs — and a price on each item, kept but not shown while prices are off
- Pin products to shelves; move them anytime
- **Shelf layout view** — tap a shelf on the public map (or “View shelf layout” in the
  editor) to see the actual front of the shelf: bays, levels, and each product's facing
  exactly where its map pin places it. On a store with a loaded catalogue the shelf is
  one long planogram you scroll along: it is fetched section by section as it comes
  into view, and only the photos in view are loaded.
- **Planograms that follow the theme** — a shelf is drawn as the fixture it is on the
  map (tan boards, a back panel lit from above), in light and dark mode alike. In the
  image view the photo is the facing: it stands on its board in its own proportions,
  with no frame of its own until you point at it or pick it. A planogram rises in
  when it opens — the facings onto their boards, left to right, a photo fading up as
  it arrives — the once only; nothing moves under “reduce motion”.
- Publish toggle, public link, printable QR code
- Store profile: hours, address, phone, website, logo

**Product photos** — metered storage, and the membership's 10 GB
- Attach a photo to any product from the editor; shoppers see thumbnails in
  search results and the item sheet.
- Every account starts with **200 MB** of photo storage (about 1,000 product
  photos). The **membership** — $20 a year, after 30 free days with no card —
  holds **10 GB** (about 50,000); when it ends the account goes
  back to 200 MB, and nothing is deleted.
- Storage is metered by the bytes a product's original photo takes. Replacing
  a photo swaps the charge; removing a photo, a product or a whole store gives
  the space back.
- The membership is sold through Stripe Checkout as a **Managed Payments**
  sale: Stripe is the merchant of record, and calculates and remits the sales
  tax, VAT and GST. The membership's product is made in Stripe by the first
  checkout — and made anew, never moved, if its terms or its wording change. Every call that changes anything there is recorded before it is
  made and sent under that record's id as its idempotency key, so a retried
  request is answered with what the first one made; a webhook only says which
  object changed — the object is read back from Stripe before anything is
  stored of it, and the event is marked processed in the same transaction that
  applies it.
- **Manage payment** — from the plan dialog, a subscriber opens Stripe's
  Customer Portal to change card or see an invoice.

**Stock**
*Off for now in the interface, while stock and price are being refined — the pages, the API and the data are all still there, behind `FEATURES` in `frontend/src/lib/features.ts`.*
- Built-in stock tracking: per-product levels, adjust/set counts, full movement log
- **Four pages** on the Stock page: Levels, **Count** (the shelf against the
  book — type what is there, or **Scan** an item's barcode to be taken to its
  row; only what differs is written), **Orders** (suppliers; an order raised
  from what is low, sent, received as goods arrive, printed for the supplier)
  and **Connections** (a stock file read from an address; a webhook told of
  every change, its secret shown once)
- Every count change — by hand, a delivery, a count, a file, Shopify, the API —
  is a movement in one ledger, and is what the webhook is told of
- **CSV import** — under Products in the editor (and on the Stock page): drop or
  paste a file, check which column feeds what, and get a row-by-row report of
  what was saved; export `catalog.csv` any time
- **StockTrack API** — an independent, key-based tracking API (`/api/v1`) any third party
  (POS, e-commerce, scripts, even another StoreMap store) can use to read and update stock

**Under the hood**
- **Backups** — the hourly cron writes a compressed database dump to the media
  bucket when the newest is over 20 hours old, keeps the last 14, and
  `/api/health` says whether one exists
- **Error tracking** — Worker and app errors can be reported to Sentry or GlitchTip once a
  DSN is set; nothing is sent without one

## Tests

Three suites guard the mapping functionality so it won't break. Each runs
from its own folder once that package's dependencies are installed:

**Worker** (Vitest — the server):

```bash
cd worker
npm run typecheck     # tsc --noEmit
npm run lint          # ESLint (flat config)
npm test              # 721 tests in 59 files
```

648 unit tests in 48 files run over a SQLite-backed D1 double
(`worker/test/helpers/d1.ts`), so the real SQL runs: crypto and sessions,
Hanko and Access token verification, the email sign-in against a stand-in for
Resend (hashed passwords, one-use links, who is not told to have an account,
and that none of it is there until named), element validation, CSV, the photo meter,
the membership against a stand-in for Stripe, Shopify, Google's feeds, stock
control, the connectors, low stock,
backups, the audit log, error reports, the deploy chain, the search index and
the public search, analytics, geocoding, store ownership and verification,
misplaced-item reports, the response cache, the transfer bundle — and the
routes themselves, called in process through the real Hono app
(`worker/test/helpers/api.ts`): who may do what, what each field accepts,
deleting and duplicating a store, the public search and its limit, the public
pager, the cross-site check, the transfer bundle. The
other 72, in 11 files under `worker/test/integration/`, run the **real Worker
runtime** through Wrangler's test harness (`worker/test/harness.ts`) — a local
D1, a local R2, the built SPA, real HTTP and the declared rate-limit
bindings — so they need the SPA built first
(`npm --prefix frontend run build`).

**Frontend** (Vitest + Testing Library, jsdom):

```bash
cd frontend
npm run lint           # ESLint (flat config); react-hooks/exhaustive-deps is an error
npm test               # 1306 tests in 99 files: coordinate transforms, hit-testing, resize/translate,
                       # the pointer gestures of the 2D map and what it picks up, its place
                       # markers' icons and their reading for the 3D overlay, text labels,
                       # shelf planogram computation, element parse/serialise,
                       # ShelfDetail component (bays, levels, facings, interactions),
                       # wayfinding (nav grid, A* around shelves, unreachable goals,
                       # routes ending in the aisle at the full clearance, trips),
                       # 3D projection, box/route mesh building, the shared overlay,
                       # the WebGL camera, its buffers and its pages of photos,
                       # what stands on a 3D map's shelves and the shelf photos,
                       # the Photos switch, aisle signs and what an aisle holds,
                       # labels by zoom and the key that shows them,
                       # the shopper's view on a phone, stock and price switched off,
                       # the paged viewer, the CSV import, the error reporter,
                       # the Account menu, the plans dialog and its banner,
                       # the email sign-in's form and the pages its links open,
                       # the barcode scanner, the hero's showcase and the examples page,
                       # automatic planograms, QR printouts, low stock, the
                       # stock pages (count, orders, connections), Google's panel,
                       # the 3D map's hooks (scene, camera, layers, photos,
                       # frames, pointer), drawn over a stand-in for WebGL,
                       # the editor hooks (pins, autosave, side panel, product
                       # placement, planogram edits, the undo history, element
                       # edits — a slider's drag, a typed number and a held nudge
                       # as one gesture in the history), the editor's bar and
                       # rail, the site's top bar, the element panel, the editor
                       # page, the shopper's trip and shelf windows, the editor
                       # tour, types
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
# 17 journeys: shopper search→route→2D/3D, multi-stop trips, OG meta,
# Hanko-only sign-in, signing out ends the session on the server, the 3D
# map on WebGL, the email sign-in on an instance that names it (an account
# made by a mailed link, opened by its password, set again by a link when
# lost; a link works once), the membership against a Stripe stand-in (a first checkout
# starts 30 free days with no card, and the trial can be cancelled; the trial
# skipped to pay at once, then cancel and resume; a checkout whose answer is
# lost on the way, asked for again under the same name; the plans without
# Stripe),
# the homepage's one paragraph and its examples page, editor draw→autosave→history snapshots, an upload
# (a logo traced to SVG and a photo as AVIF, served back), a floor plan
# photographed on a desk traced onto a new floor, and the offline
# service worker (a returning shopper gets the current map; with no signal,
# the saved one)
```

`npm test` there builds the SPA first; the suite needs the Worker's
dependencies too (`npm ci --prefix ../worker`). CI runs all three suites on
every push (`.github/workflows/ci.yml`): `frontend`, `worker` (builds the SPA
first, then typecheck + tests) and `e2e`.

## Security notes

- Sessions: one row per sign-in. The `st_session` cookie is an HMAC-signed
  (HS256) JWT carrying that row's id — `httpOnly`, `SameSite=Lax`, `Secure`,
  30-day expiry — and a request counts as signed in only while the row exists
  and has not expired, so logging out ends the session on the server
- Hanko sign-in: the widget's session JWT is verified server-side against the tenant's
  JWKS — RS256 signature, issuer (the tenant URL), audience (the App URL) and expiry —
  and only then exchanged for an app session. Unverified-email tokens are refused
- A sign-in of the app's own — email and password, its mail through Resend — is
  built and tested behind `SIGNIN_PROVIDER`, and is nothing at all until the
  instance names it: every `/api/auth/email/*` route answers 404, and
  `/api/auth/me` does not report it. Named, an address is an account's only
  once a link sent to it has been opened (a sign-up with an address that
  already has an account stores no password — it sends that account the way
  to set one); passwords are PBKDF2-HMAC-SHA256 with a salt of their own at
  600,000 iterations, and a lower work factor is raised at the next sign-in;
  a link is 32 random bytes, of which the database keeps only its hash, good
  once for 24 hours (confirm) or 30 minutes (set a password); ten wrong
  passwords in a quarter of an hour lock the password for the rest of that
  while, and the answer is the wrong-password one, so that a lock is not
  news; sign-up, a request for a link and a wrong password answer the same
  whether or not the address is known, and a sign-in for an unknown address
  does the work of a real one. Setting a password ends every session the
  account had. The Resend key is read from the server's configuration — in no
  answer, log line or page
- Item reports need a signed-in account, are capped per reporter per day,
  one open report per item per reporter, and the route is rate-limited
- Store-directory verification fetches an owner-supplied URL: http(s) only, the
  host resolved first and refused if it is private/loopback/link-local, every
  redirect hop re-checked, the body size-capped
- Shopify webhooks are verified by an HMAC over the raw request body
  (timing-safe); a re-serialised body can never verify. Access tokens are
  sealed with AES-256-GCM before they are stored
- Stripe webhooks are verified the same way (HMAC-SHA256 over the raw body,
  5-minute replay window); an event is read back from Stripe, applied and
  marked processed in one transaction, and an older event cannot overwrite a
  newer one. The membership's Prices are checked against the advertised terms
  before anything is sold, and the Stripe key and webhook secret are read from
  the server's configuration — in no answer, log line or page
- Every nested resource is ownership- and role-checked server-side
- Cross-site requests: a mutating `/api` route that can carry the session
  cookie is refused with 403 when the browser says `Sec-Fetch-Site: cross-site`,
  or when `Origin` names another site — unless the browser says `same-origin`
  (a proxy in front). Webhooks (verified by signature) and `/api/v1/*`
  (opened with an API key) are exempt
- Google's feeds and the stock connectors are open to whoever holds their
  address (or token): the feed address is long and can be changed, the other
  two's secrets are sealed at rest, and each webhook delivery is signed with
  an HMAC of the body
- The store view asks for the camera (`Permissions-Policy: camera=(self)`) for
  the barcode scanner; the browser still asks the shopper's leave. Microphones
  stay off
- Parameterized SQL only; uploads limited to 10 MB, and to PNG, JPEG, WebP, AVIF
  or SVG line art — each checked by what its bytes say, not its name
  with magic-byte validation (the same gate applies to every image inside an
  imported store bundle); the open and expensive routes rate-limited on five
  shared Rate Limiting bindings (in memory where a binding is absent); standard hardening headers
- A failed request, a failed webhook and a failed cron are reported to Sentry
  or GlitchTip when `SENTRY_DSN` is set — no request body, and emails, IP
  addresses and query strings stripped out first
- No built-in local login by default: the ways in are Hanko and Cloudflare
  Access — the email-and-password sign-in is not there at all until the
  instance names it (`SIGNIN_PROVIDER`), and then Resend's key is needed too

## Project layout

```
wrangler.jsonc     the Worker's deploy config: D1 binding DB, R2 binding MEDIA,
                   the SPA's assets, vars, five Rate Limiting bindings, the hourly cron
worker/            the only engine — a Cloudflare Worker (Hono + D1 + R2)
  src/index.ts     entry point: middleware, route mounting, the hourly cron
  src/routes/      auth, stores, floors, catalog, public, uploads, stock,
                   data (CSV + StockTrack v1), features, members, webhooks,
                   orders (suppliers, purchase orders, a count), feeds (Google's),
                   email-auth (the email sign-in — 404 unless SIGNIN_PROVIDER names it)
  src/photos.ts    the photo meter  ·  src/stripe.ts  the membership on Stripe
                   (Managed Payments: products, Checkout, webhooks, the records of each)
  src/membership.ts what is the member's  ·  src/feeds.ts  Google's two feeds
  src/orders.ts    suppliers, orders, a count  ·  src/connectors.ts  a stock
                   file read from an address; a webhook told of every change
  src/session.ts   one row per sign-in  ·  src/transfer.ts  store export/import
  src/emailauth.ts  the email sign-in's passwords (PBKDF2), its one-use links, its mail by Resend
  src/ownership.ts a store's people and their roles  ·  src/members.ts  roles, invitations
  src/shopify.ts   the Shopify sync  ·  src/stock.ts  counts, movements, API keys
  src/cache.ts     the public map at the edge  ·  src/geocode.ts  an address to a position
  src/backup.ts    the hourly backup  ·  src/audit.ts  the activity log
  src/errors.ts    error reports to Sentry or GlitchTip
  src/migrate.ts   migrations + first-boot bootstrap
  test/            648 unit tests + 72 integration tests over the real runtime
                   (helpers/stripe.ts, helpers/resend.ts — the stand-ins for
                   Stripe's and Resend's APIs, shared with e2e/)
  scripts/         deploy.mjs — the deploy chain  ·  restore-drill.mjs — restore a backup
                   upload-sourcemaps.mjs — give a release its source maps
  credits/         the example stores' photo credits (ODbL, CC BY, CC BY-SA; the
                   catalogue lines' photos among them — ATTRIBUTION-CAT.md)
frontend/           React + TypeScript + Vite SPA
  src/App.tsx       routes, each page lazy-loaded behind an ErrorBoundary
  src/contexts.ts   the shared React contexts  ·  src/types.ts  rows, elements, meta
  src/components/   MapCanvas (the 2D SVG map) with useMapGestures (its
                    pointer gestures), Map3D (the 3D map) with map3d/ (its
                    hooks: scene, camera, camera commands, pointer, layers,
                    photos, frames), EditorPage (the editor's route) with its
                    tool rail, top bar and cards, EmptyFloorCard (how an empty
                    floor says to begin), ViewerPage (the shopper's view) with
                    useTrip and useShelfWindow, Dashboard, StockPage with
                    stock/ (its count, orders and connections pages),
                    BarcodeScanner (the camera on a pack), PrintPage (QR
                    sheets), GooglePanel (Merchant Center's two addresses),
                    PricingModal and PlanBanner (the plans), HeroShowcase
                    (the hero's tour of the examples), ExamplesPage, EmailAuth
                    (the email sign-in's form) and EmailLinkPage (the pages
                    its mailed links open)…
  src/components/editor/
                    the editor's panels (element, floor, history, pins,
                    products, store) and its hooks (pins, autosave, side panel,
                    product placement, planogram edits, the undo history,
                    element edits and field edits (a slider's drag as one
                    change), tour steps) · the floor plan as a photo: its
                    dialog and the bar over the map
  src/lib/          geometry (2D transforms) · navgrid (A* wayfinding)
                    mapGestures, mapPicking, mapLabels, deptBadges (what the
                    2D map's gestures run on) · labelZoom (the sections a
                    floor's labels open at, one rule for both maps) ·
                    markerIcons (the drawn icons
                    of the map's place markers, for the 2D SVG and the 3D
                    canvas alike) · camera3d (the 3D camera)
                    render3d — the 3D map, one module per concern (camera3d,
                    sceneBuild, faces, pickFixture, overlay, labels) behind a
                    short barrel
                    threeScene (the WebGL raster: three.js, loaded on demand)
                    stocking (what stands on a 3D map's shelves) ·
                    photoStore (their photos, loaded once)
                    planPhoto (a floor plan as a photo: its four corners,
                    the floor it makes, and straightening it)
                    prefs (the per-device 2D/3D and shelf-photos choices) ·
                    prints (what there is to print, and how it lies on A4) ·
                    reporter (error reports)
shared/             read by both: the error reporter, the audit-action list,
                    the CSV parser (see shared/README.md)
e2e/                Playwright journeys against the real Worker
```

The example stores (`walmart-example` and `home-depot-example`, and
`convenience-store-example`, which the site stopped offering as an example on
2026-12-29) are ordinary stores owned by an account: nothing is seeded. Their
photos are rows of the database's `media` table — the stores' own items'
photos and, since 2026-12-19, a photo for every generated item whose product
line an open source has one — and the photo files are not in the repository,
only their credits are.

The longer documents — the architecture and code references, the deploy
runbook, the infrastructure plan, the review and the improvement backlog —
are kept outside this repository.

## API overview

| Area | Endpoints |
|---|---|
| Auth | `POST /api/auth/hanko` (exchange the Hanko session) · `GET /api/auth/me` (the user with their photo meter and plan, plus `providers`) · `POST /api/auth/logout` (the body `{ "everywhere": true }` ends every session of the account) |
| Email sign-in | `POST /api/auth/email/{signup,signin,link,verify,reset}` — **404, all of them, unless `SIGNIN_PROVIDER` names `email`**; then sign-up confirms the address by a mailed link, `link` sends one again (or the one that sets a forgotten password), and both links sign the browser in |
| Membership | `POST /api/auth/plan/{checkout,confirm,cancel,resume,portal}` (the last opens Stripe's Customer Portal) · webhook `POST /api/webhooks/stripe` — HMAC-verified; each event's object is read back from Stripe, applied and marked processed in one transaction. Met, a free plan's limit answers 402 with `upgrade` |
| Stock control (owner) | `GET/POST /api/stores/:id/suppliers` · `PATCH/DELETE /api/stores/:id/suppliers/:supplierId` · `GET/POST /api/stores/:id/orders` · `POST /api/stores/:id/orders/:orderId/{order,receive,cancel}` · `POST /api/stores/:id/stock/count` (a physical count) · `GET /api/stores/:id/stock/low` · `POST /api/stores/:id/stock/minimum` |
| Connectors (owner) | `GET/POST/DELETE /api/stores/:id/integrations/stock-source` · `POST …/stock-source/sync` · `GET/POST/DELETE /api/stores/:id/integrations/webhook` · `POST …/webhook/send` |
| Google (owner) | `GET/POST/DELETE /api/stores/:id/integrations/google` · `POST …/google/rotate` — and for Merchant Center, open to the address: `GET /api/feeds/google/<token>/{products,inventory}.tsv` |
| Stores | `GET /api/stores/mine` · `POST /api/stores` · `PATCH/DELETE /api/stores/:id` · `GET /api/stores/:id/full` · `POST /api/stores/:id/duplicate` |
| Store transfer (owner) | `GET /api/stores/:id/export` (a bundle with its images embedded) · `POST /api/stores/import` (restores one as a new draft store) |
| Floors & map | `POST /api/stores/:id/floors` · `PATCH/DELETE /api/floors/:id` · `PUT /api/floors/:id/elements` (bulk autosave) · `GET /api/floors/:id/snapshots[/:id]` (autosave history) |
| Catalog | `POST /api/stores/:id/{categories,products}` · `PATCH/DELETE /api/{categories,products}/:id` · `POST /api/products/:id/locations` · `DELETE /api/locations/:id` |
| Product images (owner) | `POST/DELETE /api/products/:id/image` (raw bytes; metered against the account's photo storage — 402 when it is full) · `POST/DELETE /api/products/:id/image-crop` (free, but needs an original) |
| Team (owner) | `GET /api/stores/:id/members` · `POST /api/stores/:id/members/invite` · `PATCH/DELETE /api/stores/:id/members/:userId` · `GET /api/invitations/:token` · `POST /api/invitations/:token/accept` · `GET /api/stores/:id/audit` (the activity log; managers and owners) |
| Public | `GET /api/public/stores?q=` or `?lat=&lng=&radius=` · `GET /api/public/geocode?q=` · `GET /api/public/stores/:slug` · `GET /api/public/stores/:slug/products?cursor=&limit=` (a page of a big store's items) · `GET /api/public/stores/:slug/lookup?code=` (the item behind a barcode or SKU) · `GET /api/public/stores/:slug/shelves/:shelfId/window` (a stretch of one shelf's planogram, for a big store) · `GET /api/public/stores/:slug/search?q=` · `POST /api/public/stores/:slug/search/events` (analytics beacon) · `POST /api/public/stores/:slug/reports` (signed in) |
| Analytics (owner) | `GET /api/stores/:id/analytics/search?days=` |
| Item reports (owner) | `GET /api/stores/:id/reports` · `PATCH /api/reports/:id` |
| Directory (owner) | `POST /api/stores/:id/verify/token` · `POST /api/stores/:id/verify` · `DELETE /api/stores/:id/directory` |
| Shopify (owner) | `GET/POST/DELETE /api/stores/:id/integrations/shopify` · `POST /api/stores/:id/integrations/shopify/sync` |
| Shopify (webhook) | `POST /api/webhooks/shopify` — HMAC-verified |
| Media | `POST /api/uploads?store=<id>` (raw image bytes) · served at `/uploads/*` |
| Demo photos | `GET /media/<file>` — the example maps' product photos, kept in the database |
| Stock (owner) | `GET /api/stores/:id/stock` · `POST /api/stores/:id/stock/{adjust,set}` · `GET/POST /api/stores/:id/keys` · `DELETE /api/stores/keys/:keyId` |
| CSV (owner) | `POST /api/stores/:id/integrations/csv` (answers `{ imported, total, errors, errors_more }`) · `GET /api/stores/:id/catalog.csv` (streamed) |
| StockTrack v1 (API key) | `GET /api/v1/store` · `GET /api/v1/products` · `GET /api/v1/stock` (both paged: `limit`, `cursor`) · `POST /api/v1/products` · `POST /api/v1/stock/{adjust,set}` · `GET /api/v1/map` |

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

