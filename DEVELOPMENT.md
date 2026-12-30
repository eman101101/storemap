# Developing locally

The whole site runs on one machine: the Cloudflare Worker (the API, media and
the SEO routes) serving the built SPA, over local stand-ins for the database,
the file storage and the rate limits. Nothing is deployed, and no Cloudflare
login is needed — Wrangler simulates D1, R2 and the rate limits itself, as it
does for CI, which runs the test suites with no Cloudflare credentials at all.

Every step below was run on a fresh checkout with no settings file. The one
part described from the Worker's configuration rather than from a local run is
connecting a Hanko tenant (see *Settings*).

## What you need

- **Node 24** and npm — the version CI runs on.
- Nothing installed globally: Wrangler is a dependency of `worker/`.

## Set up once

```bash
# from the repository root
npm ci --prefix worker && npm ci --prefix frontend   # dependencies, as CI and the dashboard build install them
npm run build --prefix frontend                      # the Worker serves frontend/dist
```

## Run it

```bash
cd worker && npm run dev                             # = wrangler dev --config ../wrangler.jsonc
```

Open http://localhost:8787. The first request migrates the local database.

- The SPA — `frontend/dist`, as last built — and the Worker both answer on
  port 8787. The Worker takes `/api/*`, `/uploads/*`, `/media/*`, `/s/*`,
  `/sitemap.xml` and `/robots.txt`; every other path is a file of the SPA.
- The database (D1), the media bucket (R2) and the five rate limits are local
  stand-ins: the table Wrangler prints at startup marks each one `local`.
- The Worker reloads when a file under `worker/src` changes — `Reloading
  local server…` in its log.

## What a fresh checkout gives you

A new local database is empty, and nothing seeds it:

- `/api/public/stores` answers `{"stores":[]}`, and the homepage's hero says
  "The examples didn't load." The example stores, their photos and the loader
  that once wrote them are not in the repository (*The example stores and
  their photos* in `worker/README.md`).
- Sign-in is off. The Account menu's sign-in dialog says "Sign-in isn't
  configured on this instance yet. The site operator needs to connect a Hanko
  project, or switch on email sign-in." — so `/dashboard` and the
  account-backed editor are out of reach until a Hanko tenant is connected,
  or the email sign-in is named and given Resend's key (see *Settings*).
- Nothing is for sale and nothing is withheld: without Stripe's key,
  `providers.membership.available` is false and every account is a member —
  the analytics insights are everyone's.

What works from the start:

- **The sandbox editor at `/try/blank`** — the homepage's **Create a Map**.
  The full editor, with no account; the map is saved in the browser's storage
  only. A browser with no sandbox yet offers a blank floor or a starter
  skeleton of shelf rows. **Preview** opens the real shopper view of the
  sandbox map — search, routes, the 2D and 3D map — and **Import** opens a
  transfer bundle (`.json`) exported from an account.
- Every public route, on whatever the local database holds.

## Changing the frontend

Port 8787 serves the SPA as built: a change under `frontend/src` shows up
there only after `npm run build --prefix frontend`. For hot reload, run Vite
as well:

```bash
cd worker && npm run dev                             # first terminal: the Worker on :8787
cd frontend && npm run dev                           # second: Vite on :5173
```

…and work at http://localhost:5173. Vite forwards `/api`, `/uploads` and
`/media` to `:8787` — fixed, in `frontend/vite.config.ts` — so the Worker's
server has to be running too.

One difference between the two ports: only a production build registers the
offline service worker (`frontend/public/sw.js`), so on :5173 it never runs.
On :8787 it does. It asks the server for a public map first and keeps the
answer; the copy it saved is shown only when the server cannot be reached, or
has not answered within four seconds. A map opened there is the store's current
one, and it still opens with no signal after a first visit.

## Tags in the code

Comments in the frontend's source mark a behaviour with a tag — `// A6:
/s/:slug?p=<productId> …`. No other document lists them, so this does. As the
code uses them, `A` is the shopper's view, `B` the editor, `D` the owner's
pages off the dashboard (stock, plans, printing), `E` how something is
computed and `G` a screen-reader announcement.

| Tag | What it marks | Where it lives |
|---|---|---|
| A1 | The multi-stop trip: a numbered marker at each stop on the 2D and 3D maps, the trip panel, and adding an item as the next stop. | `components/ViewerPage.tsx`, `MapCanvas.tsx`, `Map3D.tsx`, `lib/overlay.ts` |
| A2 | The "Not in this store" note under the trip panel: the items of a shared or pasted list that this store does not have. | `components/ViewerPage.tsx` |
| A3 | The route and each leg of a trip put into words — "12 m north-east past Aisle 1". | `components/ViewerPage.tsx`, `components/useTrip.ts` |
| A4 | The selected-item sheet: photo, name, where to look and a close button, then the actions. | `components/ViewerPage.tsx` |
| A5 | A floor change keeps the shopper's angle and zoom; only the centre the camera looks at moves. | `components/map3d/useCameraCommands.ts` |
| A6 | `/s/:slug?p=<productId>` opens the map on that item's route. | `components/ViewerPage.tsx` |
| A8 | The viewer's keys, when not typing: `/` focuses the search, `2` and `3` choose the map, `Esc` clears the route or the trip. | `components/ViewerPage.tsx` |
| A9 | **Scan** by the search: the phone's camera reads the barcode on the pack, and the map goes to the item as if it had been searched for. The digits can be typed where there is no camera; an item the store does not carry is said so under the search, and nothing else moves. | `components/BarcodeScanner.tsx`, `components/ViewerPage.tsx`, `components/SearchBox.tsx` |
| A10 | `/s/:slug?q=<words>` opens the map with a search waiting in the box and its answers under it — what a printed category label leaves there. | `components/ViewerPage.tsx`, `lib/prints.ts` |
| A11 | **Place markers**: the way in, the way out, the service desk, the tills, the lift… are drawn icons in a circle, one size on screen at every zoom. A place named for a department keeps the aisle's emoji; anything else gets the star, with its name beside it. | `lib/markerIcons.ts`, `lib/placeSymbols.ts`, `components/MapCanvas.tsx`, `lib/overlay.ts` |
| A12 | **Shelf photos, off for now**: no products stand on a 3D map's shelves, in any store, and a big store has no **Photos** switch. One switch — `SHELF_STOCKING` in `lib/stocking.ts` — brings both back. | `lib/stocking.ts`, `components/Map3D.tsx`, `components/ViewerPage.tsx` |
| A13 | **Aisle signs**: an aisle's text depends on the zoom alone, never on how the map is turned. Far away it is `AISLE 4`; from 7 px to the metre it is the sign over the aisle — its number in bold, then up to three of the departments of the shelves along it (`4 · Pantry · Drinks`). The zooms are A16's. A sign with no room on its strip, as the strip stands, is hung whole over the aisle — never shortened, and never hung at one turn of the camera and lying at another (A17). | `lib/aisleInfo.ts`, `lib/labels.ts`, `lib/overlay.ts`, `components/Map3D.tsx`, `components/MapCanvas.tsx` |
| A14 | **Stock and price, off for now**: no price anywhere an item is named, no Stock page or low-stock badge, no Shopify or Google panel; an item that is not on the map is not called out of stock. Two lines — `FEATURES` in `lib/features.ts` — bring them back; the data and the API are untouched. | `lib/features.ts`, `lib/prints.ts`, `App.tsx`, `components/Dashboard.tsx`, `components/SearchBox.tsx`, `components/ShelfDetail.tsx`, `components/editor/StorePanel.tsx` |
| A15 | **The shopper's view on a phone** (up to 760 px wide): the item looked up, a group or section, and the list are each one row — the name, **＋**, and a turn that opens the rest; the edit button is its pencil alone; the search's placeholder is the short one; a route's stop keeps its name on screen. | `components/ViewerPage.tsx`, `lib/overlay.ts`, `styles.css` |
| A16 | **Labels by zoom**: a floor is read in sections as it is zoomed, and each opens at a zoom measured in screen pixels to a metre of floor — in 2D at the label's own place, in 3D where the camera looks (A17) — one rule (`lib/labelZoom.ts`) for both maps. Departments at any zoom (an area's name, and in 2D a shelf's department in place of its title); an aisle's number from 3 px/m, what it holds from 7; a shelf's title from 14; a group's name from 24 (in 3D an item is named when it is searched for). A section only opens the *kind* of label: whether one is written where it stands is still its own to settle — it has to fit its shelf or strip, and to clear what is written already (in 3D by A17's rules). In 2D a shelf beside an aisle whose sign names its department goes without its badge. An **Aa** key above the zoom buttons (`LabelZoomKey`) lists the sections a floor has, marks the one open, and zooms to any of them, in the shopper's view and in the editor; the 3D map reports its zoom as it draws, a zoom command may name the zoom to land at (`to`), and a map drawn small — the homepage's hero — is judged by the zoom it really has (A19). | `lib/labelZoom.ts`, `lib/mapLabels.ts`, `lib/deptBadges.ts`, `lib/aisleInfo.ts`, `lib/overlay.ts`, `components/MapCanvas.tsx`, `components/Map3D.tsx`, `components/map3d/useSceneFrame.ts`, `components/map3d/useCameraCommands.ts`, `components/LabelZoomKey.tsx`, `components/ViewerPage.tsx`, `components/EditorPage.tsx`, `components/EditorHelp.tsx`, `components/HeroShowcase.tsx`, `styles.css` |
| A17 | **The 3D map's labels are the floor's, not the camera's.** Which labels are on is settled by the view's zoom (read where the camera looks) and by what stands where on the floor, before anything is drawn — so a turn or a pan of the camera changes none of it. A shelf's title shrinks to lie along its shelf, asked of the shelf seen broadside; a label gives way to an earlier one only where the two cross on the floor, in metres; no label is dropped for distance. The one thing that hides a label and turns with the camera is a shelf cutting the sight line to the middle of a shelf's own body — the far face of a gondola, behind the gondola. Walls cover nothing, and an aisle's name and an area's are not asked. **The names that are the point of the map carry their ground**: the item searched for and a list's stops are written last, as pills, read over any label they land on, and move none. **The search's switch**: an eye button left of Scan (`Labels`, `Hidden` while off) takes the map's own labels off both maps — aisle names and signs, titles, badges, group titles, areas' and places' names — and leaves what the search puts there; this visit's choice only. | `lib/overlay.ts`, `lib/labels.ts`, `lib/pickFixture.ts`, `components/MapCanvas.tsx`, `components/Map3D.tsx`, `components/map3d/useSceneFrame.ts`, `components/SearchBox.tsx`, `components/ViewerPage.tsx`, `styles.css` |
| A18 | **A gondola face lying across the floor carries its badge on the face.** In 2D a department badge is written where the shelf's own title will be. An upright run has it along the face; a face lying back to back with another along the floor — a corner shop's gondolas — now has it across the face, over the stretch of the row its department holds, at 7.5 to 11 px. Too thin on screen for a line (under 7 px), or with a name too long for its stretch, the face is named in the aisle it looks onto, the side nothing stands back to back with it: 10 px from the face, or as little as 6 where the aisle is narrow, never past the shelves across. Where the rest of the row is the department's own and shows its titles, it takes no second name. Before, every such face had its badge under its run: one face's fell in the aisle behind the row, the other's over the first face or pushed into the next row. Any other shelf — a wall run, a table — has it under its run, as before. | `lib/deptBadges.ts` |
| A19 | **The homepage's hero is judged by its own zoom, and its planogram fills the sheet.** The hero's 3D map is a small one — about 560 × 430 on a desktop, 342 × 290 on a phone — and its zoom was judged as an 800-pixel-tall map's (`zoomHeight`): at 4 px to the metre every label was on, so a supermarket's first view wrote its areas, every aisle's number and what each aisle holds. The map is now judged as the map it is (A16, A17), and its labels open as the camera flies in: a supermarket's areas alone where it is under 3 px/m (Home Depot's first view), its aisles' numbers from 3, what an aisle holds from 7, a shelf's titles from 14; the corner shop, a small floor, keeps its titles throughout. The planogram is larger: its sheet takes 76% of the hero's height (78% on a phone; it was 58% and 60%), and the board holds as many facings to a row as fit across the sheet at about 62 px each (`facingsPerRow`: 8 on a desktop's frame, 5 on a phone's, never under 4 or over 10) — 521 × 266 on a desktop and 304 × 158 on a phone, where it was 521 × 188 and 300 × 99. The item is aimed into the strip of map left above the sheet. `zoomHeight` is gone from `SceneInput`, `Map3D` and `useSceneFrame`. | `components/HeroShowcase.tsx`, `lib/overlay.ts`, `components/Map3D.tsx`, `components/map3d/useSceneFrame.ts`, `styles.css` |
| A20 | **A name gives way where it would cross one written before it — on both maps.** In 2D (`lib/labelRoom.ts`) which names have room is settled before anything is drawn, as the 3D map settles its labels (A17), in this order: the markers, each drawn over whatever lies under it, so no name is written under one; the owner's text labels, the topmost first, each where it was put; the floor's areas, the larger keeping its name, a box's carried along its own length to clear what is written; the aisles' names and signs, carried along the strip to the nearest clear stretch — a straight line's to a point of it, a box's along its length — and giving way where nothing clears (a supermarket's aisles lie closer together than their names are tall at a phone's full view: every other one stands, and the rest come in as the floor is zoomed); the places' names, beside their markers. A department badge steps round every name written and every badge placed before it, or is not written, and is written only over a run at least half as long on screen as its name (`BADGE_SHARE`). A name's width is the font's own, letter by letter (`textPx`: the page's font's widths, measured in the browser, within a couple of pixels of what it draws), and each name keeps 2 px of clear floor either side. What gives way comes back on zooming in — and in the editor the element in hand keeps its name, whatever it would cross. In 3D (`lib/overlay.ts`) a marker's name starts at its head's edge — it was centred a little to the right of the head, over its own icon — and is written only where it crosses no name on the map, no other marker's head and no other's name, to the right of the head or its left; a sign hung over an aisle steps past a marker's head, and past a name already written where it would hang, as it does past another hung sign. Zoomed out far, a supermarket's full view on a phone was a pile of text — every area's name and every badge at once, over the aisles' names and each other: Walmart's wrote 92 names and Home Depot's 85, where they now write 31 and 19, and no two cross. | `lib/labelRoom.ts`, `lib/deptBadges.ts`, `components/MapCanvas.tsx`, `lib/overlay.ts` |
| A21 | **The 2D map's group titles are the floor's, not the viewport's.** Which of two group names that would lie over each other gives way is settled from every group pin of the floor, drawn or not. A heavy floor (more than 600 pins) culls its pins to what is in view before drawing them, and asked of those, a title gave way to one that was off the map and took its name back the moment that one was panned in. The cull now says what is drawn and nothing else — as the 3D map keeps the claim of a label that is off its picture (A17). Shelves', areas', aisles' and places' names were already the zoom's alone (A16, A20). | `components/MapCanvas.tsx` |
| A22 | **The search changes once for a query.** On a store whose search goes to the server (a catalogue store, one too big for its map) the store's own items went up the moment a letter was typed, and the server's answer replaced them a fraction of a second later — another list, in another order — so the rows shifted under the shopper's thumb with every letter. The last answer now stays on show until the next one lands, and the list says it is looking (`Searching…` above rows that wait a little dimmed; never "nothing found" in between). The store's places are read from the same query as its items, so the dropdown changes together. One letter, a cleared box, an offline map and a server that cannot answer are the payload's own, as before; a store searched in the browser changes with each letter, as it always did. | `components/ViewerPage.tsx`, `components/SearchBox.tsx`, `styles.css` |
| A23 | **A tapped shelf keeps its way in on a phone.** The sheets were folded for a phone (A15): an item's and a place's open as one row, the rest behind a turn. A tapped shelf's sheet has no turn — its one action is the way into the planogram — and the rule that hides a folded sheet's actions hid that too, from the day of the folding until 2026-12-20: a shopper on a phone saw the shelf's name and its ✕, and could not open the planogram of a shelf tapped on the map (only an item found in the search led there, through its own turn). The rule now stops short of that sheet, and the button stays on the row, as the stylesheet's own note says it should. Found at the gate of the example stores' restock, on a phone-sized capture of the corner shop. | `styles.css` |
| A24 | **The first screen says less, and a shopper's 3D map shows the way in alone.** The homepage's paragraph under the title is gone — the demo beside it shows what it said — and the column of the tagline, the title and the actions sits whole beside the demo. The Convenience Store left the examples, which are two. On the 3D maps a shopper sees — the homepage's hero and a store's 3D view — no aisle mark and no place's marker is drawn but the ways in: a marker stays if it is drawn as an entrance, whatever its type. The editor keeps every one, since there they are what is being edited, and the 2D map is as it was. With no aisle mark to hover, the 3D hint says only how to see a route. | `components/Landing.tsx`, `lib/examples.ts`, `lib/overlay.ts`, `components/Map3D.tsx`, `components/ViewerPage.tsx`, `components/HeroShowcase.tsx`, `styles.css` |
| A25 | **The homepage makes no case for a map.** "Why map a store?" — the one paragraph under the first screen since 2026-12-18 — is gone, and so is the title under the tagline (A24 had taken the line under the title): the first screen is the wordmark, the tagline (the page's heading now), the demo and the two actions. An old link to `/why`, or to the paragraph's anchor, lands at the top of the homepage. | `components/Landing.tsx`, `App.tsx`, `styles.css` |
| B1 | The element outline in the editor's Map tab. | `components/editor/ElementOutline.tsx` |
| B2 | Shift-click adds an element to the multi-selection, or takes it off — as B17 made it reachable: until then an earlier rule took every Shift press as a pan. | `components/useMapGestures.ts` |
| B3 | Align and distribute the multi-selection, as one undo step. | `components/EditorPage.tsx` |
| B4 | A locked fixture cannot be selected on the map. | `lib/mapPicking.ts` |
| B6 | The element panel's geometry warnings: shown, never blocking. | `components/editor/ElementPanel.tsx` |
| B7 | The floor-plan tracing image's opacity. | `components/MapCanvas.tsx`, `components/editor/PlanTraceBar.tsx` |
| B9 | Placing from a queue goes on to the next queued item until the queue is empty. | `components/editor/useProductPlacement.ts` |
| B10 | What restoring a snapshot would change, shown before it is confirmed. | `components/editor/HistoryPanel.tsx` |
| B11 | A floor plan as a photo: straightened to the plan's four corners, put under the map to draw over — and an empty floor takes the plan's shape. | `lib/planPhoto.ts`, `components/editor/PlanPhotoModal.tsx`, `PlanTraceBar.tsx`, `EmptyFloorCard.tsx`, `components/EditorPage.tsx`, `components/TryEditor.tsx` |
| B12 | **Auto arrange**: a shelf's facings put in order (by E4), written to the pins with the queue the drags use; adding a whole category to a shelf arranges it as it goes, and the shelf's rows grow where the arrangement needs more. | `components/editor/usePlanogramEditor.ts`, `components/ShelfDetail.tsx`, `components/ShelfItemPicker.tsx`, `components/EditorPage.tsx` |
| B13 | **Labels**: the Add label tool places a point of interest that is its name alone (`meta.textOnly` — no table change made it one). It lands selected with its text field ready, is taken hold of by its letters along with the structures, is listed apart in the outline, and may be turned back into a marker — or a point of interest into one. | `types.ts`, `components/useMapGestures.ts`, `MapCanvas.tsx`, `lib/mapPicking.ts`, `lib/overlay.ts`, `lib/pickFixture.ts`, `components/editor/ElementPanel.tsx`, `ElementOutline.tsx`, `components/EditorPage.tsx` |
| B14 | **One gesture, one undo step**: a slider's drag, a number typed into a field and a held nudge arrow are each filed once, when they end (`useFieldEdit`) — each used to leave an entry a tick, and a few drags filled the history. ⌘/Ctrl+Z is the editor's own while a slider still holds the focus. | `components/editor/useFieldEdit.ts`, `usePlanogramEditor.ts`, `components/ShelfDetail.tsx`, `components/editor/Transform3DCard.tsx`, `ElementPanel.tsx`, `components/EditorPage.tsx` |
| B15 | The shelf of the selected item group keeps the outline a hover gives it, in 2D and in 3D — under a finger there is no hover, and a press puts one away. | `components/EditorPage.tsx`, `Map3D.tsx`, `MapCanvas.tsx` |
| B16 | **The editor on a phone**: the bar in two rows, its first line staying one line at any width — the store's and the open floor's names give way first, and several floors scroll sideways; carrying the 2D / 3D switch out of the map; the controls card in the map tools menu; the fitted floor between the tool rail and the panel's handle; and, under a finger, larger handles with invisible targets that never reach one another, so the middle of a shelf still moves it. | `components/editor/EditorTopBar.tsx`, `components/EditorPage.tsx`, `components/MapCanvas.tsx`, `lib/mapGestures.ts`, `styles.css` |
| B17 | **Several things taken in hand** (2D). A press with Shift — or Ctrl, or ⌘ — on a fixture lets it into the selection or out of it (B2, which no press reached while any Shift press panned: the middle button alone pans now, and Shift in the items filter); a Shift-drag on the open floor draws a box, and what the box crosses is the selection as it goes — added to what was in hand, and a box that crosses nothing, or a click on the open floor, lets it go. For a finger the rail's **Select multiple** switch (⬚, under Select) does the same with no key: a press lets a fixture in or out, a drag on the open floor draws the box; it goes off when another tool is taken up. A locked fixture is left out of the box, as a press leaves it (B4), and a label is taken by its letters (B13). The box is the drawing tools' preview in the selection's colour. The card for several in hand gains **Delete** (the whole group in one step, so one Undo brings it back) and **Select all**; the rail's Delete lights for a group too. 3D keeps one selection. | `lib/mapGestures.ts`, `components/useMapGestures.ts`, `components/MapCanvas.tsx`, `components/EditorPage.tsx`, `components/editor/ToolRail.tsx`, `components/editor/ControlsCard.tsx`, `components/EditorHelp.tsx` |
| B18 | **The group panel deals with its items.** Each item the shelf's group lists — one row a product, copies counted — can be dealt with where it stands: **✎** opens the item's own form in the Items tab (the one the list's ✎ opens: name, brand, price, photo; `ProductsPanel` takes it as it takes a name from Analytics), and **✕** takes it off this shelf: every facing of it there goes, it stays among the store's items, and the group's one map pin goes on to another member of the group when this item carried it (the panel stays on the group, by that one) — with the last item the group goes too. "Add another item" is two ways now: **＋ Item already in this store** opens the planogram's own picker (`ShelfItemPicker`: a search, a category added whole, what the shelf holds left out) and puts what it picks on the shelf through the same placing; the group stays in hand, the item now among those it lists. **＋ New item** creates one straight into the group, as before. The take-off asks `DELETE /api/locations/:id` — which, until this was tried in a real browser (19 Dec 2026), answered 404 to everyone: its lookup brought back no store for `ownedRow` to check the caller against, and the sandbox the unit tests run on never asks the server. A facing the server keeps stays on the shelf rather than vanish until the next load. | `components/editor/PinPanel.tsx`, `components/editor/ProductsPanel.tsx`, `components/editor/useProductPlacement.ts`, `components/EditorPage.tsx`, `styles.css` |
| B19 | **The editor finds a facing's item by a map, not by a search.** The pins pair every facing with its item; on a store with a generated catalogue that is a hundred thousand facings against as many items, and a search for each of them was minutes of an editor that had drawn its map and then answered nothing. The sandbox was never slowed by it — it is handed the store's own items only — and the corner shop is too small to show it; the owner's editor of the two big-box examples was. The same map answers for the picker's facings and the shelf panel's items. | `components/EditorPage.tsx` |
| D1 | The plans: the free plan for good, and the membership — 10 GB of photos and the analytics insights. The insights asked for by an account that is not a member are answered with 402, and the plans dialog opens with the reason. The trial's days, a card payment Stripe is still retrying, and how much free photo storage is left are a banner on the owner's pages and a line in the Account menu; the dialog says that tax is worked out at checkout, and why a payment that did not complete did not. | `api.ts`, `App.tsx`, `components/PricingModal.tsx`, `components/PlanBanner.tsx`, `components/AccountMenu.tsx` |
| D2 | Low stock: a minimum per item, the list of what is at or under it — with what is on order said first — and the badge on the dashboard. | `components/StockPage.tsx`, `components/Dashboard.tsx` |
| D3 | Count stock: what is typed is held against the book; only what differs is applied, as movements saying so. **Scan** takes the counter to an item's row. | `components/stock/StockCount.tsx` |
| D4 | Orders: raised from what is low, to the pack; sent; received as the goods come in; printed as a sheet for the supplier. Suppliers kept beside them. | `components/stock/StockOrders.tsx` |
| D5 | Connections: a stock file at an address (read now, and on the hour) and a webhook told of every change — its secret shown once. | `components/stock/StockConnections.tsx` |
| D6 | Google's feeds: turned on by the store code, the two addresses for Merchant Center, what is not ready in the catalogue, and when Google last came. | `components/GooglePanel.tsx` |
| D7 | QR printouts: a door sign, category labels and item labels, on A4 sheets. | `components/PrintPage.tsx`, `components/editor/StorePanel.tsx` |
| D8 | The store health checklist on the dashboard: what "done" looks like for a store. | `components/Dashboard.tsx` |
| E3 | The nav grid is built once per change of the floor's fixtures, and reused for every route computed on it. | `components/ViewerPage.tsx` |
| E4 | How a shelf is arranged for you: categories as blocks in alphabetical order (none last), by brand then name, flowed from the bottom row up; an overfull shelf is filled evenly across its rows. | `lib/shelfLayout.ts` |
| E5 | What a QR code opens — the map, a category's search (A10), an item (A6) — and how the sheets are laid out. | `lib/prints.ts` |
| E6 | Each attempt to start a checkout is named, and the name goes with the request: one that never got its answer is asked once more under the same name, and is answered with the checkout already made. | `components/PricingModal.tsx` |
| G1 | A route or trip change announced to screen readers, through A3's text. | `components/ViewerPage.tsx` |

A7, B5 and B8 are not in the code.

## Settings: `.dev.vars`

Secrets and optional settings for the local run go in a file named `.dev.vars`
**at the repository root, beside `wrangler.jsonc`** (it is gitignored):

```
HANKO_API_URL="https://<tenant>.hanko.io"
```

Wrangler reads it when the dev server starts and says so — `Using secrets
defined in ../.dev.vars`. A file added or changed later is ignored until the
server is restarted.

| Setting | Locally |
|---|---|
| `HANKO_API_URL` | Turns sign-in on: `/api/auth/me` then reports `providers.hanko: true`, and the SPA loads Hanko's sign-in widget from this, the tenant's URL. |
| `HANKO_APP_URL` | What the sign-in token has to be issued for. Defaults to `PUBLIC_BASE_URL`, else the origin of the request — locally `http://localhost:8787`; the token's `aud` may also be its bare host, `localhost`. |
| `SIGNIN_PROVIDER` | Which sign-ins the instance offers, comma-separated: `hanko` (the default when unset), `email`, or `hanko,email`. `email` is the app's own email-and-password sign-in — not there at all until named (`/api/auth/email/*` answers 404, and `/api/auth/me` does not report it) — and it needs `RESEND_API_KEY` as well: named without it, its routes answer 503 and it is still not offered. |
| `RESEND_API_KEY` | The key Resend (resend.com) gives for sending its mail — the link that confirms an address, the one that sets a password. With it, and `SIGNIN_PROVIDER` naming `email`, `/api/auth/me` reports `providers.email: true` and the sign-in dialog shows the email form. |
| `EMAIL_FROM` | Who that mail is from, as `StoreMap <no-reply@item.place>` — an address on a domain verified in Resend. Unset: `StoreMap <no-reply@<the site's host>>`. |
| `STRIPE_SECRET_KEY` | The membership is sold — and the analytics insights become the member's for every account — once it is set, as a Managed Payments checkout (Stripe is the merchant of record). The first checkout makes the membership's product in Stripe; `STRIPE_YEAR_PRICE_ID` names a Price made by hand to sell by instead. `STRIPE_WEBHOOK_SECRET` is needed for Stripe's webhooks; `STRIPE_API_VERSION` is the version every call names (the one Managed Payments was released in, by default); `STRIPE_MANAGED_PAYMENTS=off` sells without Managed Payments; `STRIPE_API_BASE` points the Worker at a stand-in instead of Stripe, as the tests do. |
| `SENTRY_DSN` | Error reports from the Worker. The SPA's twin, `VITE_SENTRY_DSN`, is a build variable, not a `.dev.vars` one. |
| `MAX_UPLOAD_BYTES` | The upload cap; 10 MB by default. |
| `CREDENTIALS_KEY` | Seals Shopify tokens; unset, one is generated and kept in the local database. |

The full table, with production notes, is *Configuration* in
`worker/README.md`. Connecting a Hanko tenant is the one step here taken from
the Worker's code (`worker/src/config.ts`, `worker/src/routes/auth.ts`) rather
than from a local run: the tenant has to issue tokens for the audience above.

Trying the email sign-in is a local run like any other, with one thing to
know: it needs a real Resend key, and its mail goes to real addresses.
`RESEND_API_BASE` (another address for Resend's API) and `PASSWORD_ITERATIONS`
(less work per password hash than the 600,000 iterations asked of a live site)
are the tests' way of running it against a stand-in
(`worker/test/helpers/resend.ts`) — not a live site's settings.

## The local database and files

Whatever the local run writes stays under `.wrangler/state/` at the repository
root (gitignored): the database in `v3/d1`, uploaded files in `v3/r2`.

To look inside — from the repository root, where Wrangler is reached through
`worker/`:

```bash
npx --prefix worker wrangler d1 execute storemap --local --command="select slug from stores"
```

`--json` prints JSON. Leave out `--remote`: that runs the command on the live
database.

To start over, stop the dev server and delete `.wrangler/state`; the next
start finds a fresh database and migrates it. For a throwaway run that leaves
that folder alone:

```bash
cd worker && npx wrangler dev --config ../wrangler.jsonc --persist-to /tmp/storemap-scratch
```

## The hourly cron

The cron in `wrangler.jsonc` does not fire on its own locally. Run it by hand:

```bash
curl "http://localhost:8787/cdn-cgi/local/scheduled"
```

## Tests

The three suites, and what each one covers, are under *Tests* in the root
`README.md`:

```bash
cd worker && npm run typecheck && npm run lint && npm test
cd frontend && npm run lint && npm test && npm run build
cd e2e && npm ci && npx playwright install chromium && npm test
```

## Troubleshooting

| You see | Why, and what to do |
|---|---|
| `✘ [ERROR] The directory specified by the "assets.directory" field in your configuration file does not exist: …/frontend/dist` | The SPA has not been built: `npm run build --prefix frontend`. |
| `✘ [ERROR] Address already in use (localhost:8787). Please check that you are not already running a server on this address or specify a different port with --port.` | Another server holds the port. Find it with `lsof -nP -iTCP:8787 -sTCP:LISTEN` and stop it. Another `--port` serves the Worker, but Vite forwards to 8787. |
| `wrangler: command not found` | Run Wrangler from `worker/` — `npm run dev`, or `npx wrangler … --config ../wrangler.jsonc` — where the project's own copy is installed. |
| "Sign-in isn't configured on this instance yet." | Put `HANKO_API_URL` in `.dev.vars` at the repository root and restart the dev server — or, for the app's own sign-in, `SIGNIN_PROVIDER="email"` and `RESEND_API_KEY`. |
| A setting in `.dev.vars` has no effect | The file has to be at the repository root, and the dev server must have been started after it was written. |
| "The examples didn't load." on the homepage | An empty local database — expected on a fresh checkout. |
