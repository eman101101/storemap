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
| B8 | **Bulk product import UX.** CSV import lives under Stock → integrations; owners expect it under Products. Move/duplicate the dropzone there with column preview + row-error report. | H | S |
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
| D1 | **Team accounts.** Members, five roles and email invites are in. What remains: an audit log (who changed a role, deleted a store, connected Shopify), `invited_by` on members, and per-role session lengths. | M | M |
| D2 | **Store health checklist.** A per-store checklist card (map drawn · products pinned · entrance placed · published · QR printed) with completion %. | H | S |
| D3 | **Chains (multi-store accounts).** Optional `organizations` for shared product catalogs across stores. Model first, UI second. | M | L |
| D4 | **Usage analytics for owners.** View counts per store (aggregate only, no shopper PII). Chart on the dashboard. | M | S |
| D5 | **Duplicate-store-as-template.** "Duplicate store" on the card menu. | M | S |
| D6 | **Low-stock digest email.** A daily/weekly opt-in email (owner-set threshold summary). Needs an email provider. | M | M |

## E. Performance & scale

| # | Improvement | Impact | Effort |
|---|---|---|---|
| E1 | **Public payload shape.** Catalogue stores split the map payload from the product list, but nothing pages. As real catalogues grow: cursor-paged product endpoint, cached separately from the map. | M | M |
| E2 | **BSP build cost.** The classic engine still builds its depth ordering synchronously in a memo on data change; WebGL needs none (the depth buffer does it) and skips the build. If classic stays the fallback for big floors, build in idle time past 3 K faces. | L | M |
| E3 | **Route caching per selection.** Cache `(floorVersion, elementsHash) → NavGrid` in a ref. | M | S |
| E4 | **Image pipeline.** Client-side compress before POST, keeping the server pure. | H | S |
| E5 | **HTTP caching for `/full`.** `ETag` on the editor's big boot request → 304. | M | S |
| E6 | **Phase B trigger automation.** A timing beacon for autosave/save latency, logged where it can be read. | M | S |

## F. Security & hardening

| # | Improvement | Impact | Effort |
|---|---|---|---|
| F1 | **Session revocation.** Done December 2026: a `sessions` table, a request is signed in only while its row exists, logout deletes the row, "Sign out on every device" deletes them all. Remainder: per-role session lengths. | H | S |
| F2 | **CSRF posture.** SameSite=Lax + JSON-only APIs cover the classics; formalize with an origin check (`Origin` / `Sec-Fetch-Site`) on every mutating route — a documented decision either way. | M | S |
| F3 | **Upload parity for imports.** Done December 2026: bundle import validates every embedded image's bytes and meters product photos like an upload. | H | S |
| F4 | **Secrets hygiene.** Integration credentials are sealed at rest (AES-GCM, key in D1). | H | S |
| F5 | **Rate-limit scope.** The in-memory limiter is per Worker isolate, so each isolate counts on its own and the limits are advisory. Move to a store the platform shares (a rate-limiting binding, or D1 for the few expensive routes). | M | S |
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
| J1 | **Backups and a restore drill.** With one engine, D1 is the only copy of every map, catalogue and account, and nothing proves a restore works. See K5. | H | S |
| J2 | **Error tracking.** `console.error` only; add Sentry (or self-hosted GlitchTip) to the Worker and the SPA — source maps upload in CI. | H | S |
| J3 | **Playwright E2E suite.** Nine journeys run against the real Worker on every push and pull request. | H | M |
| J4 | **Visual regression on the 3D engines.** Render canonical cameras of the demo stores to PNGs and hash-compare — now for the WebGL engine as well as the classic one. | M | M |
| J5 | **CI pipeline.** Three jobs (frontend, worker, e2e) run on GitHub Actions. Not done: a deploy job gated on tags. | H | S |
| J6 | **API OpenAPI spec.** Generate or hand-write an OpenAPI document for the v1 API. | M | M |
| J7 | **Seed variations.** Superseded: three example stores (grocery, big-box, hardware) are seeded. | L | S |

## K. Opened by the December 2026 round

| # | Improvement | Impact | Effort |
|---|---|---|---|
| K1 | **Measure the WebGL engine on real devices, then choose the default.** The engine shipped as a test; its numbers so far come from software GL in headless Chromium. Profile a drag on a low-end Android phone, an iPhone and a desktop GPU. If a class of devices janks, start those on the classic engine. | M | S |
| K2 | **WebGL edge quality.** Where facings abut, the hairline gaps between them show as crisper one-pixel seams than on the canvas renderer. Overlap abutting facings by a few millimetres in the stocking layer, or supersample on capable devices. | L | S |
| K3 | **Stripe Customer Portal.** Subscribers can cancel and resume in the app but cannot change card or see an invoice — and an expired card silently ends the plan at the period's end. One Stripe call creates a portal link; add "Manage payment" to the plan modal, and switch on Stripe's failed-payment emails. | H | S |
| K4 | **See photo space before an upload fails.** The editor learns the quota is full only from the 402. Show "183 MB of 200 MB" by the photo control. | L | S |
| K5 | **Backups that run, and a restore that is tested** (replaces J1's Litestream drill). A scheduled `wrangler d1 export` into R2, a job that restores the latest into a scratch database and asserts row counts, and R2 object versioning on the media bucket. | H | S |

---

## Status (December 2026)

**Done this round.** One engine: the Cloudflare Worker is the only server, and
the hand-mirrored Node one is gone, with its Docker/Fly/Railway kit and the
in-app self-host page. The Photo plan ($2 a month for 10 GB) replaced the
pay-as-you-go storage packs and the per-store photo gate; product photos are
metered with refunds (F3 included: imported bundles are validated and metered).
Sign-in sessions are rows that logout deletes (F1), with "sign out on every
device". The 3D map gained a WebGL engine beside the classic one, behind a
per-device switch; risk R13 (every camera move rebuilt the scene and re-derived
each pin's anchor) is fixed for both.

**Done before, confirmed in place:** A1 A3 A6 · B1 B2 B3 B4 B5 B9 · C1 C2 C3 C5
C6 · D2 D5 · E3 E4 · F4 · H1 · I6 · J3 J5.

**First cut in place, short of the whole item** (none urgent; re-read the item
against the code when one is picked up): B6 B7 B8 B10 · D4 · E1 E2 E5 E6 ·
F5 F6 F7 · G1 G2 G3 G4 · H3 · I1 · J5. The route flight has been removed (its
code is gone from `ViewerPage.tsx` and `Map3D.tsx`), so the parts of A2 A4 A5
A8 that hung on it are moot.

**Not started:** A7 · C4 · D1's remainder · D3 · D6 · F2 · H2 · H4 · I2 I3 I4
I5 · J1 (as K5) · J2 · J4 · J6 · K1 K2 K3 K4.

Three things are not backlog items but belong with the next deploy: set the
Stripe secrets or the plan is explained but not sold; every existing sign-in
ends when the sessions migration lands (old tokens carry no session id); and
check that the example stores on the live site are owned by an account you can
sign into.

## What is not built yet, most important first

Ranked by what it protects or earns, then by cost. The first six are each a
day or less.

1. **K5 — Backups that run, and a restore that is tested** (H · S). D1 is now
   the only copy of every account, map and catalogue. The deploy guide shows a
   hand-run export; nothing schedules one and no restore has ever been proved.
   A lost database is the one failure here that cannot be fixed by a deploy.
2. **J2 — Error tracking** (H · S). The Worker now carries sign-in, photos and
   Stripe webhooks, and the map has a new renderer. When a webhook signature
   fails or a confirm throws, the only trace is a log line in a live tail.
   Without this, everything below gets built blind.
3. **K3 — Stripe Customer Portal** (H · S). An expired card means Stripe fails
   the renewal, the plan ends on its date, and the owner finds out from a 402.
   A portal link lets them fix the card in a minute; Stripe's dunning emails do
   the reminding.
4. **F2 — CSRF posture, decided and enforced** (M · S). The session cookie now
   authorises billing actions. SameSite=Lax plus JSON bodies is sound in
   practice; make it a rule — reject mutating requests whose origin is not the
   site — with a test on the harness.
5. **F5 — Rate limits that hold** (M · S). Uploads, the plan endpoints and the
   search beacon are limited by a counter that each Worker isolate keeps on its
   own. Move to a store the platform shares.
6. **K1 — Measure WebGL on real devices, then choose the default** (M · S).
   The engine is on by default wherever WebGL2 exists, on the strength of
   software-rendered numbers. Confirm on real phones before calling it; if
   low-end Android struggles, start those devices on the classic engine.
7. **D1's remainder — audit log and `invited_by`** (M · M). Members and roles
   work; nothing records who changed what. Cheaper to add before teams grow.
8. **B8 — Product import where products are** (H · S). Owners look for CSV
   import under Products and find it under Stock.
9. **J5's remainder and F7 — deploy gating and a licence check** (M · S). CI
   tests; it does not deploy, and it does not check licences.
10. **A7 — Shopper UI in more languages** (M · M). Every shopper-facing string
    is English. A reach feature; worth more as non-English stores appear.
11. **E1 — Paging for catalogue stores** (M · M). No public endpoint pages. It
    matters when a real catalogue reaches tens of thousands of products.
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

Estimated: items 1–9 are about a week and a half of focused work.
