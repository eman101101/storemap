# StoreMap — Improvement Review

A full review of the site (every page exercised, every subsystem read) turned
into concrete, prioritized improvement lists. Each item: **what's wrong today →
what to build → impact (H/M/L) → effort (S/M/L)**. Items already specced in
other docs link there instead of repeating; this file is the master backlog.

Legend: **Impact** = user-visible value × reach. **Effort** = S ≤ ½ day, M ≤ 3 d,
L > 3 d. Status of every item, and the ranked list of what is still to build,
are at the end: [Status](#status-december-2026) ·
[What is not built yet, most important first](#what-is-not-built-yet-most-important-first).

---

## A. Shopper experience (the map viewer)

| # | Improvement | Impact | Effort |
|---|---|---|---|
| A1 | **Multi-stop trips.** Keep an ordered trip list, compute a nearest-neighbor tour over stops with the existing A*, draw it as one ribbon with numbered dots. | H | M |
| A2 | **Aisle-level wayfinding text.** The badge shows meters; add human directions ("Head north past Aisles 2–3, item is on your right") generated from the route polyline crossing shelf-label zones. Great for screen-reader users too. | M | M |
| A3 | **Accessibility of the 3D canvas.** The canvas is a black box to assistive tech. Add an `aria-live` route summary ("Route to Chocolate Ice Cream, 21 meters, about 1 minute") and a text-mode stops list beside the map. | H | M |
| A4 | **Search result detail sheet.** A small product sheet (price, brand, category, image when present, "on Aisle 4 · Main floor") before routing. Also show stock level when the store tracks it (needs a public "in stock / low" flag, default off per store). | M | S |
| A5 | **Floor-change continuity.** Carry yaw/pitch across floor switches and draw an "escalator/stairs" hint marker between floors. | M | M |
| A6 | **Share/deep-link a product.** `/s/:slug?p=<productId>` auto-selects the item and shows the route. Pairs with the OG tags (add product name to the injected title). | M | S |
| A7 | **Multi-language UI.** Store names/labels are user data, but the chrome ("Search an item…", "Add to list") is English-only. A tiny i18n dictionary (nav, viewer, badge) + `Accept-Language` default covers shopper-facing strings. | M | M |
| A8 | **Keyboard shortcuts on the map**: `/` focuses search, `Esc` clears route, `2`/`3` switch views. Cheap, discoverable via the hint line. | L | S |

## B. Editor experience

| # | Improvement | Impact | Effort |
|---|---|---|---|
| B1 | **Element list / outline panel.** Long stores (150+ fixtures) make clicking the map the only way to select. A searchable outline (label · type · floor) that selects + pans to the element. | H | M |
| B2 | **Multi-select + group move.** Shift-click / rubber-band to select N elements, drag them together (one history step). | H | M |
| B3 | **Alignment & distribute.** With multi-select: align edges/centers, distribute spacing. | M | S |
| B4 | **Element locking.** Per-element `locked` meta: selection skips locked elements (unlock via the outline). | M | S |
| B5 | **Undo granularity indicator.** Show "Undo: move Aisle 3" labels by recording a tiny op tag with each push. | L | S |
| B6 | **Live validation hints.** Surface the server's `validateElement` rules client-side pre-save (overlapping walls, zero-size rects, out-of-floor geometry) with inline warnings. | M | M |
| B7 | **Floor-plan image georeferencing wizard.** A 2-click "set scale" (drag a known 5 m line) + opacity slider instead of raw width/height math. | M | M |
| B8 | **Bulk product import UX.** Done December 2026: the import lives under Products in the editor (the Stock page's button opens the same dialog), with a column-mapping preview before anything is sent and a row-by-row report after. Remainder: the Worker's cap message says "5,000 rows" where 4,999 is the most a file can carry; and an import whose later batch fails leaves the earlier batches in place, which no test covers. | H | S |
| B9 | **Pin many products at once.** A pin-mode where the Products tab shows checkboxes → click shelf positions in sequence. | H | M |
| B10 | **History diff view.** Show a diff (added/removed/moved elements between the selected snapshot and now) before confirming a restore. | M | M |
| B11 | **The side panel's handle covers a dialog on narrow windows.** At about 1024 px wide and under (a tablet in landscape), the drawer's `close »` handle paints above the Restore button of the History tab's "Restore this snapshot?" dialog, so part of that button cannot be clicked. Found by running the editor's end-to-end journey at 1024×600. | M | S |

## C. Discovery, landing & SEO

| # | Improvement | Impact | Effort |
|---|---|---|---|
| C1 | **Store pages for crawlers.** Server-rendered `<noscript>` content (store name, hours, top categories, product count) inside the injected `/s/:slug` HTML. | H | S |
| C2 | **Geolocation "stores near me"** on the landing directory (browser location → haversine sort). | M | M |
| C3 | **Address → coordinates.** Geocoding at save time (Nominatim, server-side, cached). | H | S |
| C4 | **Category QR.** A QR per category (`?c=<id>`) that opens the store with that filter applied. Print at the shelf. Needs a category browse UI in the viewer first. | M | S |
| C5 | **Sitemap + robots.** `sitemap.xml` generated from public stores, plus a robots.txt. | M | S |
| C6 | **Structured data.** JSON-LD `Organization`/`Store` (name, address, hours, geo) in the injected head. | M | S |

## D. Owner dashboard & accounts

| # | Improvement | Impact | Effort |
|---|---|---|---|
| D1 | **Team accounts.** Members, five roles and email invites are in. Done December 2026: an activity log per store (twelve actions, among them a changed role, a deleted store, Shopify connected), shown as "recent activity" in the Team modal, and `invited_by` on members. What remains: per-role session lengths, and a decision on keys — a **stock**-role member can create API keys for the store, and only the owner can revoke one. | M | M |
| D2 | **Store health checklist.** A per-store checklist card (map drawn · products pinned · entrance placed · published · QR printed) with completion %. | H | S |
| D3 | **Chains (multi-store accounts).** Optional `organizations` for shared product catalogs across stores. Model first, UI second. | M | L |
| D4 | **Usage analytics for owners.** View counts per store (aggregate only, no shopper PII). Chart on the dashboard. | M | S |
| D5 | **Duplicate-store-as-template.** "Duplicate store" on the card menu. | M | S |
| D6 | **Low-stock digest email.** A daily/weekly opt-in email (owner-set threshold summary). Needs an email provider. | M | M |

## E. Performance & scale

| # | Improvement | Impact | Effort |
|---|---|---|---|
| E1 | **Public payload shape.** Done December 2026: a store's payload carries its first 2,000 items and says where the rest is; a cursor-paged endpoint serves the rest 200 at a time, cached apart from the map, and a page asked with a stale cursor gets 409. The `v1` lists page too. Not done: the owner's side — see K6. | M | M |
| E2 | **BSP build cost.** Done December 2026: the classic engine builds its trees in idle slices, one tree per layer of the scene, whenever 3,000 faces or more are still to order; under that, and always in the editor, it builds at once. WebGL needs none of it. | L | M |
| E3 | **Route caching per selection.** Cache `(floorVersion, elementsHash) → NavGrid` in a ref. | M | S |
| E4 | **Image pipeline.** Client-side compress before POST, keeping the server pure. | H | S |
| E5 | **HTTP caching for `/full`.** `ETag` on the editor's big boot request → 304. | M | S |
| E6 | **Phase B trigger automation.** A timing beacon for autosave/save latency, logged where it can be read. | M | S |

## F. Security & hardening

| # | Improvement | Impact | Effort |
|---|---|---|---|
| F1 | **Session revocation.** Done December 2026: a `sessions` table, a request is signed in only while its row exists, logout deletes the row, "Sign out on every device" deletes them all. Remainder: per-role session lengths. | H | S |
| F2 | **CSRF posture.** Done December 2026: every route under `/api` that changes something refuses a request the browser marks `Sec-Fetch-Site: cross-site`, and one whose `Origin` is another site's, with 403 — before anything touches the database. Webhooks (checked by signature) and the `v1` API (opened with a key) are exempt. Tested in process and on the real runtime. Accepted remainder: a request that carries neither header is not a browser and passes. | M | S |
| F3 | **Upload parity for imports.** Done December 2026: bundle import validates every embedded image's bytes and meters product photos like an upload. | H | S |
| F4 | **Secrets hygiene.** Integration credentials are sealed at rest (AES-GCM, key in D1). | H | S |
| F5 | **Rate-limit scope.** Done December 2026: five Rate Limiting bindings in `wrangler.jsonc` count per address across all the Worker's instances; a count is kept in memory only where no binding is declared. What the platform does not give: each Cloudflare location counts for itself, the figures are approximate, and the limiters on one binding share one budget. | M | S |
| F6 | **Content-Security-Policy.** The Worker sends none, by design: the SPA is served by Cloudflare's asset layer, so a policy would be a static `_headers` file, not a Worker header. | M | S |
| F7 | **Dependency audit in CI** — `npm audit --audit-level=high` runs on the Worker; no licence check yet. | M | S |

## G. Accessibility (cross-cutting)

| # | Improvement | Impact | Effort |
|---|---|---|---|
| G1 | **Screen-reader map summaries** — folds into A3: every map interaction announces state. | H | M |
| G2 | **Contrast audit.** Run an automated pass (axe) and adjust tokens. | M | S |
| G3 | **Reduced-motion.** The hero honors `prefers-reduced-motion`; the route flight this was about has been removed, and nothing on the map now moves on its own. | M | S |
| G4 | **Touch target sizes.** Lift icon buttons to ≥ 40 px on coarse pointers. | M | S |

## H. Mobile / offline

| # | Improvement | Impact | Effort |
|---|---|---|---|
| H1 | **PWA install + offline** — service worker, cached payloads, offline banner. | H | S |
| H2 | **App shells** — Capacitor wrappers, scanner, push, employee mode. Not specced yet. | H | M |
| H3 | **QR code with logo.** The dashboard's QR carries the store logo at high error correction; the editor's QR modal and the list builder's are still plain. | L | S |
| H4 | **Offline edit queue** — IndexedDB outbox + snapshot-based conflict handling. | M | M |

## I. Data model & integrations

| # | Improvement | Impact | Effort |
|---|---|---|---|
| I1 | **Barcode everywhere.** Barcodes are matched in search and typed in the product form; a `?q=` prefill for USB scanners is not wired. | M | S |
| I2 | **Product variants.** Optional `parent_product_id` + variant label (search groups children). | M | M |
| I3 | **Price history / promotions.** `price_history` (timestamped) so sales are visible. | L | S |
| I4 | **Webhook out of StockTrack.** Optional `POST` to a store-configured webhook on stock movements. | M | M |
| I5 | **Adapter test fixtures library.** Move each integration's fake response to `test/fixtures/`. | L | S |
| I6 | **Full-text search.** Done: SQLite FTS5 behind the server-side search for catalogue stores. | M | M |

## J. Ops, testing & DX

| # | Improvement | Impact | Effort |
|---|---|---|---|
| J1 | **Backups and a restore drill.** Done December 2026 — see K5. | H | S |
| J2 | **Error tracking.** Done December 2026, in the code: a failed request, webhook and cron run is reported from the Worker in Sentry's format, and a page that throws from the browser — with request bodies, cookies, query strings, email addresses and IP addresses kept out. The deploy and CI upload source maps when a token is set. Not done: no project exists and no DSN is set, so nothing is sent, and nothing has been checked against the real service. | H | S |
| J3 | **Playwright E2E suite.** Nine journeys run against the real Worker on every push and pull request. | H | M |
| J4 | **Visual regression on the 3D engines.** Render canonical cameras of the demo stores to PNGs and hash-compare — now for the WebGL engine as well as the classic one. | M | M |
| J5 | **CI pipeline.** Three jobs (frontend, worker, e2e) run on GitHub Actions; the Worker job uploads source maps when a Sentry token is set among the repository's secrets. Not done: a deploy job gated on tags. | H | S |
| J6 | **API OpenAPI spec.** Generate or hand-write an OpenAPI document for the v1 API. | M | M |
| J7 | **Seed variations.** Superseded: three example stores (grocery, big-box, hardware) are seeded. | L | S |

## K. Opened by the December 2026 round

| # | Improvement | Impact | Effort |
|---|---|---|---|
| K1 | **Measure the WebGL engine on real devices, then settle the default and the guard.** The engine is on by default wherever WebGL2 exists. Since December 2026 a frame guard switches a device to the classic engine when its WebGL frames are slow during a drag, and Settings shows the figure it measured. But both the engine's numbers and the guard's line (a frame over 40 ms) come from software GL in headless Chromium. Profile a drag on a low-end Android phone, an iPhone and a desktop GPU. | M | S |
| K2 | **WebGL edge quality.** Where facings abut, the hairline gaps between them show as crisper one-pixel seams than on the canvas renderer. Overlap abutting facings by a few millimetres in the stocking layer, or supersample on capable devices. | L | S |
| K3 | **Stripe Customer Portal.** Done in the code, December 2026: "Manage payment" in the plan dialog opens Stripe's portal for a subscriber and brings them back to the page. Not done: the Customer Portal has to be activated in Stripe's dashboard, and Stripe's failed-payment emails switched on there. The link has never run against real Stripe. | H | S |
| K4 | **See photo space before an upload fails.** The editor learns the quota is full only from the 402. Show "183 MB of 200 MB" by the photo control. | L | S |
| K5 | **Backups that run, and a restore that is tested** (replaces J1). Done December 2026: the hourly cron dumps D1 to R2 when the newest dump is over 20 hours old and keeps the last 14; a drill script restores a dump into a scratch database and checks every count; the health route reports the newest backup. The first production dump was written on 2026-12-05 at 17:00 UTC. Not done: the drill has only run on local dumps, never on one read back from the real bucket, and R2 object versioning is still off on the media bucket. | H | S |
| K6 | **The editor at catalogue scale** (started, then paused). The public side pages now; the owner's side does not. Measured on a local harness at 120,000 products: the editor's boot request (`GET /api/stores/:id/full`) is 62.7 MB and the Stock page 20.6 MB. A store past 20,000 products exports a bundle that the import refuses. A search on such a store still orders every match by name, so a broad one reads them all, and the home page's card would count only the items the payload carries. Page the editor's lists the way the public payload pages, and make the export, the import and the bundle agree on one size. | H | L |
| K7 | **The Shopify sync rewritten for big shops** (started, then paused; none of it is in the repository). A sync writes one product at a time — up to six database calls each — and asks Shopify for at most 40 pages of 250. Variants that share a SKU land on one product and set its count in turn. Migration 029 holds the inventory-item column the rewrite needs; nothing writes it. Worth resuming once a real shop is connected and its size is known. | M | M |
| K8 | **Purge the cached map on every write.** Adding or removing a pin, a CSV import and the `v1` API's writes change the database without purging the store's public payload, so a shopper can see a map up to five minutes old. The map, catalogue, photo, floor and plan routes do purge it. Call the same purge after the others, with a test each. | M | S |

---

## Status (December 2026)

**Done this round (2026-12-05, live: safety and scale).** F2 — every route under
`/api` that changes something refuses a cross-site request. F5 — rate limits on
five Rate Limiting bindings. J1 and K5 — a database dump on the hourly cron, a
restore drill, and the newest backup on the health route; the first production
dump is in the bucket. J2 — error reporting from the Worker and the
browser, sending nothing until a project and a DSN exist. D1 — an activity log
per store and `invited_by` on the roster. B8 — CSV import under Products, with
bulk database writes behind it. E1 — the public payload pages past 2,000 items,
the `v1` lists page, the CSV export streams. E2 — the classic 3D engine builds
its trees in idle slices, one per layer. K3 — the Stripe Customer Portal, in the
code. With K1, a frame guard that switches a slow device to the classic engine.
And a deploy that stamps the Worker and the site with one release.

**Done in the round before (2026-12-04).** One engine: the Cloudflare Worker is
the only server, and the hand-mirrored Node one is gone, with its Docker/Fly/Railway
kit and the in-app page that described running it elsewhere. The Photo plan
($2 a month for 10 GB) replaced the pay-as-you-go storage packs and the
per-store photo gate; product photos are metered with refunds (F3 included:
imported bundles are validated and metered). Sign-in sessions are rows that
logout deletes (F1), with "sign out on every device". The 3D map gained a WebGL
engine beside the classic one, behind a per-device switch; risk R13 (every camera
move rebuilt the scene and re-derived each pin's anchor) is fixed for both.

**Done before, confirmed in place:** A1 A3 A6 · B1 B2 B3 B4 B5 B9 · C1 C2 C3 C5
C6 · D2 D5 · E3 E4 · F4 · H1 · I6 · J3 J5.

**First cut in place, short of the whole item** (none urgent; re-read the item
against the code when one is picked up): B6 B7 B10 · D1 D4 · E5 E6 · F5 F6 F7 ·
G1 G2 G3 G4 · H3 · I1 · J2 J5 · K1 K3 K5. The route flight has been removed (its
code is gone from `ViewerPage.tsx` and `Map3D.tsx`), so the parts of A2 A4 A5
A8 that hung on it are moot.

**Not started:** A7 · C4 · D1's remainder (per-role session lengths) · D3 · D6 ·
H2 · H4 · I2 I3 I4 I5 · J4 · J6 · K2 K4 · K8. **Paused after a first cut:** K6
(the editor at catalogue scale) and K7 (the Shopify sync rewrite).

Four things are not backlog items but belong with the next deploy. Set the Stripe
secrets, the webhook endpoint and two switches in Stripe's dashboard (the Customer
Portal, failed-payment emails), or the plan is explained but not sold. Create a
tracking project and set its DSNs, or nothing is reported. Switch on R2
versioning for the media bucket. And run the restore drill once on the first
dump, which has been in the bucket since 2026-12-05. Nobody was signed out by
this round's migrations.

## What is not built yet, most important first

Ranked by what it protects or earns, then by cost. The first two are the work
that was paused this round, each with what was measured before it stopped. Items
3–10 are each a day or less.

1. **K6 — The editor at catalogue scale** (H · L; paused). Measured at 120,000
   products: the editor's boot request is 62.7 MB and the Stock page 20.6 MB. The
   public side pages now; an owner with a catalogue that size still loads all of
   it. A store past 20,000 products exports a bundle the import refuses.
2. **K7 — The Shopify sync rewritten for big shops** (M · M; paused). A sync is
   one product at a time, up to six database calls each, and no real shop has
   ever been connected, so its size is unknown.
3. **K5's remainder — drill the first dump, switch on versioning** (H · S).
   The code is live, and the first production dump has been in the bucket since
   2026-12-05. Until one has been read back from the bucket and restored by the
   drill, "backed up" is a claim. R2 versioning is one command.
4. **J2's remainder — a tracking project and its DSNs** (H · S). Both sides
   report and neither sends. Without it, everything below gets built blind.
5. **K3's remainder, with the Stripe setup** (H · S). Three secrets, a webhook
   endpoint, and in Stripe's dashboard the Customer Portal and failed-payment
   emails. An expired card otherwise ends the plan in silence.
6. **K8 — Purge the cached map on every write** (M · S). Pins, CSV imports and
   the `v1` API leave a shopper with a map up to five minutes old.
7. **K1 — Measure WebGL on real devices, then settle the default and the guard**
   (M · S). The guard now makes a slow device's worst case a few slow drags; its
   line is still a guess from software GL.
8. **D1's remainder — per-role session lengths; who may create API keys** (M · S).
9. **B8's remainder — the cap's message, and a test for a failed batch** (L · S).
10. **J5's remainder and F7 — deploy gating and a licence check** (M · S). CI
    tests; it does not deploy, and it does not check licences.
11. **A7 — Shopper UI in more languages** (M · M). Every shopper-facing string
    is English. A reach feature; worth more as non-English stores appear.
12. **C4 — Category QR** (M · S). A shelf-edge sign that opens the store
    filtered to that category; needs a category browse UI first.
13. **K4 — See photo space before an upload fails** (L · S).
14. **K2 — WebGL edge quality** (L · S).
15. **J4 — Visual regression on both 3D engines** (M · M).
16. **J6, I5, I1 — API spec, adapter fixtures, scanner prefill** (M · M together).
17. **H3's remainder, and the polish items** — the plain QRs in the editor and
    list builder, then whatever remains of B6 B7 B10 D4 E5 E6 G1–G4.
18. **Larger bets, when there is a reason:** D3 chains, I2 variants, I3 price
    history, I4 outbound webhooks, D6 email digests, H2 app shells, H4 offline
    edit queue.

Estimated: items 3–10 are about a week of focused work.
