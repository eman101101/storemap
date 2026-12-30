/**
 * The wording of the site map in site-graph.html: what a reader cannot learn
 * by counting. What each part is called and what it is for; the lines the code
 * does not draw by itself (what a page opens, what ships what, what lies
 * outside the app); and the notes of a read of the code.
 *
 * build-site-graph.mjs reads this and counts the rest — every import, every
 * call through the API client, every table named in SQL, which tests reach
 * each part — and refuses to write while the two disagree: a file with no part
 * here, a route or a table not listed, a part whose file is gone.
 *
 * A part's id is its path in the repository. A few are names the map gives
 * instead (g: a group, pipe: a step of the build, tests: a suite, d1: a table,
 * r2:, ext:, plat:, browser:); one of those takes `file` when it stands for
 * a file. A page takes `route`; a Worker route file takes `endpoints`, one
 * row per address it answers: method, path, who may call, and a note.
 *
 * In a summary, {name} is filled in by the counting, so that a number written
 * here cannot go stale: {calls} the API client's functions, {ed} the calls the
 * editor may make, {feTests} {feFiles} {wkTests} {wkFiles} {e2e} the suites,
 * {top5} {bigShare} the biggest files of the browser's code.
 *
 * The wording is read as the app itself reads: one or two sentences for a
 * part, saying what it is for before what it holds.
 */

/** The files drawn as parts that lie outside the folders the counting walks. */
export const beside = ['frontend/index.html', 'frontend/public/sw.js', 'frontend/vite.config.ts', 'wrangler.jsonc', '.github/workflows/ci.yml'];

/** A part. `extra`: label, file, route, endpoints. */
const part = (id, summary, extra = {}) => ({ id, summary, ...extra });
/** A group, drawn as one grey box in the overview; `open` draws it instead as a band behind its parts. */
const group = (id, label, summary, members, extra = {}) => ({ id, label, summary, members, ...extra });

/** The eight columns of the map, left to right. */
export const layers = [
  { id: 'shell', label: 'Entry', summary: 'What loads first, and what ships it' },
  { id: 'pages', label: 'Pages', summary: 'The screens a route opens' },
  { id: 'components', label: 'Components', summary: 'The pieces pages are built from' },
  { id: 'libs', label: 'Libraries', summary: "The browser's know-how, and the little both sides share" },
  { id: 'routes', label: 'Worker routes', summary: 'What answers each kind of request' },
  { id: 'modules', label: 'Worker modules', summary: 'What the routes lean on' },
  { id: 'data', label: 'Storage', summary: 'Where everything is kept' },
  { id: 'outside', label: 'Outside the app', summary: 'Services, platform and device' },
];

/** Every part, in the order it is read in its column. */
export const layout = {
  /* ---------- Entry ---------- */
  shell: [
    group('g:pipe-build', 'Build & deploy', "From a push to the live site: config, deploy script, Cloudflare's build hook.", [
      part('frontend/vite.config.ts', 'Builds the single-page app, splitting heavy screens into their own chunks; stamps each build with its id, and writes source maps only when asked. In development it hands API calls to the local Worker, and may serve shared/.'),
      part('pipe:wrangler', 'One Worker, one database, one file bucket, five rate limiters, the hourly cron.', { file: 'wrangler.jsonc', label: 'wrangler.jsonc' }),
      part('pipe:deploy', "Names the release, builds the SPA, uploads its source maps when the tracker's token is at hand, then deploys the Worker with its assets.", { file: 'worker/scripts/deploy.mjs', label: 'deploy.mjs' }),
      part('pipe:ci', 'On every push: lint, typecheck, tests, build, end-to-end. It never deploys.', { file: '.github/workflows/ci.yml', label: 'ci.yml' }),
      part('pipe:workersbuilds', "Cloudflare's own build hook for item.place: install, then run the deploy script.", { label: 'Workers Builds' }),
      part('pipe:uploadmaps', 'Sends release source maps to Sentry so stack traces read.', { file: 'worker/scripts/upload-sourcemaps.mjs', label: 'upload-sourcemaps.mjs' }),
      part('pipe:restoredrill', 'Loads a backup into a throwaway database and checks the row counts.', { file: 'worker/scripts/restore-drill.mjs', label: 'restore-drill.mjs' }),
    ]),
    group('g:pipe-test', 'Tests', 'Three suites: browser units, Worker units and integration, and {e2e} end-to-end journeys.', [
      part('tests:frontend', 'Vitest in a simulated browser, over frontend/src: {feTests} tests in {feFiles} files.', { label: 'Frontend tests' }),
      part('tests:worker', 'Vitest over an in-memory copy of D1, plus the real runtime under Wrangler (worker/test): {wkTests} tests in {wkFiles} files.', { label: 'Worker tests' }),
      part('tests:e2e', 'Playwright: {e2e} journeys through a real Worker with local D1 and R2.', { label: 'End-to-end journeys' }),
    ]),
    part('frontend/index.html', 'The one HTML page. It sets light or dark before anything is painted, then loads the app.'),
    part('frontend/src/main.tsx', 'Starts the app: error reporter, fonts, the service worker (built version only), the router; and clears the saved choices of earlier builds that nothing reads now.'),
    part('frontend/src/App.tsx', 'The routes, who is signed in, the sign-in and plan dialogs, the top bar — the brand and the Account menu over an editor, the site\'s one way on elsewhere — and the return from Stripe.'),
    part('frontend/src/contexts.ts', 'Three small shared states: who is signed in, which dialog is open.'),
    part('frontend/src/theme.tsx', 'Light, dark, or follow the system; remembered on the device.'),
    part('frontend/public/sw.js', 'The service worker, registered by a built version only. It keeps the app shell, the photos and each public map: a map is asked of the server first, and the saved copy is shown only when the server cannot be reached, or has not answered within four seconds.'),
    part('frontend/src/styles.css', "The whole look: colour tokens for light and dark, and every screen's styles."),
  ],

  /* ---------- Pages ---------- */
  pages: [
    part('frontend/src/components/Landing.tsx', 'The storefront page: the animated wordmark; a first screen that holds the tagline, the hero\'s showcase of the example stores, and the actions — "Create a Map" above the fold on every screen; then two example planograms, and the way to the store directory. It makes no case for a map: no title, no paragraph (A25).', { label: 'Landing', route: '/' }),
    part('frontend/src/components/ViewerPage.tsx', "The shopper's map: search — or a barcode scanned on the pack — the route, a list trip, 2D and 3D, shelf planograms; on a phone, the item picked and the list of stops each open as one row. The trip is useTrip's, and a shelf's planogram useShelfWindow's. A search the server answers changes its list once for a query: the last answer stays on show until the next one lands (A22). Its 3D map shows the ways in alone among the floating icons (A24).", { label: 'ViewerPage', route: '/s/:slug' }),
    part('frontend/src/components/EditorPage.tsx', "The owner's map editor: draw the floor — or trace it over a photo of the floor plan — stock the shelves, photos, history, store settings — built from its bar, rail, cards, panels and hooks.", { label: 'EditorPage', route: '/dashboard/stores/:storeId' }),
    part('frontend/src/components/TryEditor.tsx', 'The editor without an account: the map never leaves the browser. A new map starts blank, from the shelf template, or from a photo of the floor plan.', { label: 'TryEditor', route: '/try/:slug' }),
    part('frontend/src/components/Dashboard.tsx', "The owner's list of maps: create, import, duplicate, delete, QR code, team.", { label: 'Dashboard', route: '/dashboard' }),
    part('frontend/src/components/StockPage.tsx', 'The Stock page, in four: Levels (counts, CSV in and out, API keys, the movement log), Count, Orders and Connections. Off for now, with the stock features: its address leads to the map.', { label: 'StockPage', route: '/dashboard/stores/:storeId/stock' }),
    part('frontend/src/components/PrintPage.tsx', 'The QR printouts, laid out on A4 and sent to the printer from the browser: a sign for the door, a label for each category, a label for each item. Free, on every plan.', { label: 'PrintPage', route: '/dashboard/stores/:storeId/prints' }),
    part('frontend/src/components/StoreDirectory.tsx', 'The public list of verified stores near a place.', { label: 'StoreDirectory', route: '/stores' }),
    part('frontend/src/components/Team.tsx', 'Accept an invitation; and the roster, roles and activity log opened from the dashboard.', { label: 'Team', route: '/invite/:token' }),
    part('frontend/src/components/PricingModal.tsx', 'The plans: the free plan for good, and the membership — 10 GB of photos and the analytics insights, $20 a year after 30 free days with no card; cancelling, resuming, managing payment.', { label: 'PricingModal', route: 'dialog' }),
    part('frontend/src/components/Login.tsx', 'The sign-in dialog: Hanko\'s form where a tenant is configured, the email-and-password form where the instance keeps its own sign-in — and the question of which, where it offers both.', { label: 'Login', route: 'dialog' }),
    part('frontend/src/components/HankoAuth.tsx', "Puts Hanko's sign-in form on the page and swaps its session for the app's.", { label: 'HankoAuth', route: 'dialog' }),
    part('frontend/src/components/EmailAuth.tsx', 'The email-and-password form, where the instance keeps its own sign-in: sign in, sign up by a mailed link, ask for the link again or for a forgotten password.', { label: 'EmailAuth', route: 'dialog' }),
    part('frontend/src/components/EmailLinkPage.tsx', 'The two pages a mailed link opens: /verify confirms an address and signs the browser in; /reset sets a password. A spent link says so, and points back.', { label: 'EmailLinkPage', route: '/verify, /reset' }),
    part('frontend/src/components/AccountMenu.tsx', 'The account dropdown: theme, sign in or out, maps, plan, FAQ, settings.', { label: 'AccountMenu', route: 'top bar' }),
    part('frontend/src/components/Help.tsx', 'The FAQ; and device settings: appearance, map view, sign out everywhere.', { label: 'Help', route: 'dialog' }),
  ],

  /* ---------- Components ---------- */
  components: [
    group('g:comp-shell', 'App shell', 'Dialogs, shared controls, the crash screen.', [
      part('frontend/src/components/ErrorBoundary.tsx', 'Catches a crashed screen, reports it, offers a reload.'),
      part('frontend/src/components/ui.tsx', 'Shared pieces: dialog, form field, copy, camera capture, pan and zoom pads.'),
      part('frontend/src/components/ThemeSettings.tsx', "Light/dark switch for the viewer's top bar."),
      part('frontend/src/components/PlanBanner.tsx', 'One line at the top of the owner\'s pages: how the free trial is going, or how full the free plan is — and the way to the plans. A member sees nothing here.'),
      part('frontend/src/components/ReportModal.tsx', 'The shopper\'s "this item is not where the map says" form.'),
    ]),
    group('g:comp-map', 'Map, trip & shelves', "The 2D map, the 3D map, search, the shopper's trip and the shelf planogram.", [
      part('frontend/src/components/MapCanvas.tsx', "The 2D top-down map, drawn as SVG; also the editor's drawing surface: its places as icons in a circle, its labels as the words they are — an aisle signed with what it holds, where its strip has room — and the selection's handles. Which names have room where they stand is settled first (lib/labelRoom), and one that would cross another is not written; a group's title is settled from every group pin of the floor, drawn or not (A21). Its gestures are useMapGestures'; a box drawn to take several fixtures in hand is its drawing preview in the selection's colour (B17)."),
      part('frontend/src/components/useMapGestures.ts', "The pointer gestures on the 2D map: what a press, a drag and a release do — selecting, dragging fixtures and pins, panning, the editor's tools placing shelves, walls, aisles, points of interest and labels — and taking several fixtures in hand: a Shift press lets one in or out, a Shift-drag draws a box over them, and the Select-multiple switch does both for a finger (B17)."),
      part('frontend/src/components/Map3D.tsx', 'The 3D map: two canvases, the wiring between its seven hooks (components/map3d), and the hover card it shares with the 2D map. As the 2D map does, it keeps the selected item group\'s shelf outlined.'),
      part('frontend/src/components/LabelZoomKey.tsx', 'The labels-by-zoom key (A16): a button above the zoom buttons whose card lists the sections a floor has, marks the one open, and zooms to any of them — in the shopper’s view and in the editor.'),
      part('frontend/src/components/SearchBox.tsx', 'The search field, its dropdown of matches, the Scan button, the switch for the map\'s labels, and the line that says the search is looking (A22).'),
      part('frontend/src/components/BarcodeScanner.tsx', 'The camera reading the barcode on the pack in a shopper\'s hand — for the search, and for counting stock. The decoder is loaded only when someone presses Scan; where there is no camera, the digits can be typed.'),
      part('frontend/src/components/useTrip.ts', "The shopper's trip: the stops as they were added, and what it comes to once routed — the order that walks least, and each leg in words for the panel."),
      part('frontend/src/components/ShelfDetail.tsx', 'A shelf seen from the front: the planogram, its facings and photos; in the editor, its Length and Row height sliders.'),
      part('frontend/src/components/useShelfWindow.ts', 'The planogram of a shelf in a store with a loaded catalogue, fetched a stretch at a time as the shopper scrolls it.'),
    ]),
    group('g:comp-3d', "The 3D map's hooks", 'The work Map3D.tsx hands out: the scene on WebGL, its layers and photos, the camera and its commands, the pointer, the frame.', [
      part('frontend/src/components/map3d/useGlScene.ts', "The 3D map's engine, from first paint to last: three.js on a canvas of its own, both canvases kept to the map's size, and the word that WebGL cannot be had."),
      part('frontend/src/components/map3d/useSceneLayers.ts', 'What the raster is drawn from: the stocking, the floor, the fixtures and the route, worked out as faces when their data changes — never for a camera move.'),
      part('frontend/src/components/map3d/useScenePhotos.ts', "The product photos the facings are painted with: each asked for once and kept for the map's life, painted a few to a frame."),
      part('frontend/src/components/map3d/useSceneCamera.ts', 'Where the 3D map is seen from, this instant, and how a frame is asked for — at most one a refresh.'),
      part('frontend/src/components/map3d/useCameraCommands.ts', 'What moves the camera from outside the pointer: a floor change, the Fit button, the zoom pad, a selection — and, in the editor, the keys for the selected fixture.'),
      part('frontend/src/components/map3d/usePointerInteraction.ts', 'The map under the pointer: a drag orbits, a pinch and the wheel zoom, the middle button and two fingers pan; in edit mode a press drags a fixture and a tap selects.'),
      part('frontend/src/components/map3d/useSceneFrame.ts', 'One frame of the 3D map: the raster, then the overlay over it.'),
    ]),
    group('g:comp-home', 'Homepage', 'The wordmark, the examples, and the hero that shows them.', [
      part('frontend/src/components/GridHero.tsx', 'The animated item.place wordmark; the block letters used for labels.'),
      part('frontend/src/components/HeroShowcase.tsx', 'The hero\'s showcase: one example store after another, each the way a shopper uses it — the map, the search as it is typed, the walk to the item, the shelf it is on — then the other. Its map shows the ways in alone among the floating icons (A24), is judged by its own zoom (A19), so its labels open as the camera flies in, and the planogram fills its sheet. Rests off the screen, and while the visitor has the camera.'),
      part('frontend/src/components/ExamplesPage.tsx', 'The examples: a card for each of the two stores — its plan drawn from its map — and the way into the map itself.'),
      part('frontend/src/lib/examples.ts', 'The two example stores on item.place, and the item the hero looks for in each.'),
      part('frontend/src/components/useExamplePayloads.ts', "Loads the homepage's two example maps, with retries."),
    ]),
    group('g:comp-manage', 'Store add-ons', 'Analytics, reports, Shopify, Google\'s feeds, website verification, list links.', [
      part('frontend/src/components/AnalyticsPanel.tsx', 'Search analytics: top searches, misses, clicks, a daily chart.'),
      part('frontend/src/components/ReportsPanel.tsx', "The owner's list of misplaced-item reports."),
      part('frontend/src/components/ShopifyPanel.tsx', 'Connect, sync and disconnect a Shopify shop. Shown only while stock and price are on: it keeps both in step.'),
      part('frontend/src/components/GooglePanel.tsx', 'Google\'s local inventory: the store code and pickup choices, the two addresses Merchant Center fetches — the items, and what the shop holds — and how ready the items are for it. Shown only while stock and price are on: its feeds carry both.'),
      part('frontend/src/components/DirectorySection.tsx', "Proves the store's website for the public directory."),
      part('frontend/src/components/ListBuilder.tsx', 'Builds a shopping-list link and QR code for shoppers.'),
    ]),
    group('g:comp-stock', 'Stock pages', "The three pages behind the Stock page's tabs.", [
      part('frontend/src/components/stock/StockCount.tsx', 'Count stock: the shelf against the book. What is typed — or scanned — for each item, and only what differs is written when the count is applied.'),
      part('frontend/src/components/stock/StockOrders.tsx', 'Suppliers, and the orders raised to them from what is low: sent, received as the goods arrive, and printed as a sheet for the supplier.'),
      part('frontend/src/components/stock/StockConnections.tsx', 'Connections to other stock systems: a stock file read from its address, and an address told of every change — its secret shown once.'),
    ]),
    group('g:comp-editor', "Editor's panels & tools", "The editor's side panels and its hooks — saving, pins, placement, history — and the bar, the rail and the cards around its map.", [
      part('frontend/src/components/editor/EditorTopBar.tsx', "The editor's bar: the store and its floors, undo and redo, the way back and on, the map tools, the import and export, the help — and, for a signed-in store, how the saving stands. On a phone it lays out in two rows, the first one line at any width, and carries the 2D / 3D switch."),
      part('frontend/src/components/editor/ToolRail.tsx', 'The rail of map tools beside the canvas: the tools — shelves, walls, aisles, a door, a point of interest, a label, an item group — delete, the lock toggle, and, under Select, what a click picks up: the structures and labels, or the items — and, in 2D, the Select-multiple switch that lets a finger take several in hand (B17).'),
      part('frontend/src/components/editor/ControlsCard.tsx', 'The ⌨ Controls card: what the mouse and the keys do in the view that is open.'),
      part('frontend/src/components/editor/Transform3DCard.tsx', 'The card that turns and resizes the fixture selected in the 3D view — a drag of its slider, or a number typed in, is one change in the history.'),
      part('frontend/src/components/CropModal.tsx', 'Drag-crops a product photo.'),
      part('frontend/src/components/editor/PlanPhotoModal.tsx', "Trace a photo: a floor plan's four corners are put where they belong, the plan is straightened to them, and it goes under the floor."),
      part('frontend/src/components/editor/PlanTraceBar.tsx', 'Over the map while a floor plan photo lies under the floor: how much of it shows, hiding it, taking it off.'),
      part('frontend/src/components/editor/EmptyFloorCard.tsx', 'What an empty floor says: trace a photo of the floor plan, or start drawing.'),
      part('frontend/src/components/CsvImportModal.tsx', 'CSV import: preview, batches, a row-by-row report.'),
      part('frontend/src/components/GroupCreatorModal.tsx', 'The "Add item group" dialog.'),
      part('frontend/src/components/ShelfItemPicker.tsx', 'Picks an existing product to put on a shelf.'),
      part('frontend/src/components/EditorHelp.tsx', 'The first-use tour of the editor, and the glossary.'),
      part('frontend/src/components/editor/shared.tsx', "What the editor may ask for (the API, or the browser's stand-in), the tools, the save badge."),
      part('frontend/src/components/editor/icons.tsx', "The editor's SVG icons."),
      part('frontend/src/components/editor/tourSteps.tsx', 'The steps of the first-use tour.'),
      part('frontend/src/components/editor/useAutosave.ts', 'Saves the floor 0.7 s after the last change; warns before leaving with unsaved work.'),
      part('frontend/src/components/editor/useSidePanel.ts', 'Which side panel is open.'),
      part('frontend/src/components/useMediaQuery.ts', "Whether a media query holds — a phone's layout asked of the window, kept current as it changes."),
      part('frontend/src/components/editor/usePinStore.ts', 'Pins and the shelf each belongs to; saves them in order.'),
      part('frontend/src/components/editor/usePlanogramEditor.ts', 'Moves, copies and removes a facing on a shelf, and sets the planogram\'s own options — its length, its rows, how tall each is drawn, the view it opens in.'),
      part('frontend/src/components/editor/useProductPlacement.ts', 'The "add item" tool: place a product, start an item group — and put one of the store\'s own items on a shelf, which a group\'s panel asks for too (B18).'),
      part('frontend/src/components/editor/useEditHistory.ts', "The editor's undo history for one floor: the elements and pins as they stood before each change. Going back and going on are the one move."),
      part('frontend/src/components/editor/useElementEdits.ts', "How the editor changes its floor's elements — the one door the map, the panels, the 3D view and the planogram file through. A gesture moves the shelf alone; its pins follow once, when it ends."),
      part('frontend/src/components/editor/useFieldEdit.ts', "A slider's drag, a number typed into a field, or a held nudge arrow, as one change in the history — begun on the first of them, filed when the gesture ends."),
      part('frontend/src/components/editor/pinFollow.ts', 'Where a pin goes when its shelf is moved: worked out once, when the gesture ends, from where the shelf stood when it began.'),
      part('frontend/src/components/editor/ElementOutline.tsx', 'A searchable list of everything on the floor — its labels apart from its markers — with lock toggles.'),
      part('frontend/src/components/editor/ElementPanel.tsx', 'Properties of the selected wall, shelf, aisle, zone, place or label. A point of interest can be made a label, and a label a marker again.'),
      part('frontend/src/components/editor/FloorPanel.tsx', 'Floor settings: size, the floor plan photo, opening hours, delete.'),
      part('frontend/src/components/editor/HistoryPanel.tsx', 'Autosave snapshots, with a diff and restore.'),
      part('frontend/src/components/editor/PinPanel.tsx', "A group's card on the map: its name, colour and label, its size, its planogram — and the items the shelf holds, each to be edited as the item it is, taken off the shelf, or joined by one the store already has (B18)."),
      part('frontend/src/components/editor/ProductsPanel.tsx', 'The catalogue: products, photos, placement, CSV — and an item\'s own form, opened from its row or handed over by a group\'s panel (B18).'),
      part('frontend/src/components/editor/StorePanel.tsx', 'Store settings: details, publish, QR code, delete, the team add-ons.'),
    ]),
  ],

  /* ---------- Libraries ---------- */
  libs: [
    group('g:lib-client', 'API client', 'The {calls} functions the browser calls, and the shapes of what comes back.', [
      part('frontend/src/types.ts', "The shapes of the data the browser and the server exchange, and the readers every part goes through for a fixture's metadata — a number is a number, stored as one or as digits."),
      part('frontend/src/api.ts', 'The API client: {calls} functions, one for each thing the browser asks the server for.'),
    ]),
    group('g:lib-map2d', 'The 2D map', 'What the 2D map runs on, apart from the canvas: its gestures, what a click picks up, its labels and badges, its palette.', [
      part('frontend/src/lib/mapGestures.ts', 'The maths of a gesture on the 2D map — a pan, a pinch, a fixture dragged or turned, a rectangle drawn, the fixtures a box crosses — each a plain function of where the pointer began and where it is now. Also how far a selection\'s handle can be reached from, which is further under a finger.'),
      part('frontend/src/lib/mapPicking.ts', 'What a point on the 2D map takes hold of: the product pin a press grabs, the fixture a click hits — a text label by its letters — and, once a shelf is being dragged, the shelves it lines up with.'),
      part('frontend/src/lib/labelZoom.ts', 'Labels by zoom (A16): the sections a floor is read in as it is zoomed — departments, aisles, shelf titles, items — and the zoom each opens at, in pixels to a metre of floor at a label’s own place: one rule for the 2D and the 3D map.'),
      part('frontend/src/lib/labelRoom.ts', 'Room for a name in 2D (A20): which names have room where they stand, settled before anything is drawn — text labels, then areas, then aisles (carried along their strips), then places, with the markers before them all — and a name gives way where it would cross one written before it. Measures a name in the font’s own letter widths.'),
      part('frontend/src/lib/mapLabels.ts', "How the 2D map writes a name: a shelf's title along it once the zoom has let it in, a group pin's title over it, and the patch of map a line of text covers."),
      part('frontend/src/lib/deptBadges.ts', "Where the 2D map writes each shelf's department: the badges a floor shows in place of group titles while it is zoomed out — on the face of a gondola, in the aisle a face looks onto when the face is too thin for a line, and nowhere beside an aisle whose sign already names it. Each steps round every name the map writes, or is not written (A20)."),
      part('frontend/src/lib/mapColors.ts', 'The palette both maps paint with: a colour for each kind of fixture, for light and dark.'),
    ]),
    group('g:lib-3d', 'The 3D map', 'One map on WebGL: the camera, the scene, the faces, the overlay — and the raster itself, loaded when a 3D map first opens.', [
      part('frontend/src/lib/render3d.ts', 'The one import for the 3D map: it passes the other modules through, and loads the WebGL raster when a 3D view first opens.'),
      part('frontend/src/lib/camera3d.ts', 'The orbit camera: projecting, picking, zoom limits, the steps of the on-screen camera pad, and a view shifted to keep a point above a panel.'),
      part('frontend/src/lib/sceneBuild.ts', 'The floor and its 1 m grid, and what each fixture is drawn as — a shelf with its boards — in lists of faces that go to the GPU one by one.'),
      part('frontend/src/lib/faces.ts', 'The flat quads a floor is built from — shelves, walls, the route ribbon, stocked items — and their shading.'),
      part('frontend/src/lib/threeScene.ts', "The 3D map's raster on WebGL, through three.js: the faces as merged meshes, one layer each for the floor, the fixtures, the stocking and the route, built again only when its own data changes. Loaded when a 3D map first opens."),
      part('frontend/src/lib/overlay.ts', 'The map\'s labels in 3D — settled by the floor and the view\'s zoom, hidden only where a shelf stands before them — with place markers (a place\'s name written from its marker\'s edge, where it crosses nothing drawn before it — A20), aisle discs, trip stops and the searched item\'s name on a ground of its own, drawn in screen space over the raster — every floating icon, or on a shopper\'s map the ways in alone (A24).'),
      part('frontend/src/lib/labels.ts', 'How a 3D label is laid along the floor, how a sign is written in two parts (its number bold, what follows it), the test that keeps two names clear of each other, and a name on a pill of its own.'),
      part('frontend/src/lib/pickFixture.ts', 'Which fixture was tapped in 3D — and, of the same prisms, whether one stands between the eye and a label.'),
      part('frontend/src/lib/stocking.ts', 'Which pinned products stand on the 3D shelves — on a big store, only round what was searched — and whether any do at all (off for now: SHELF_STOCKING).'),
      part('frontend/src/lib/photoStore.ts', 'Loads the photos that stand on the 3D shelves.'),
    ]),
    group('g:lib-wayfind', 'Wayfinding', 'Where a shopper can walk, routes, trips, sections and group pins.', [
      part('frontend/src/lib/navgrid.ts', 'Where a shopper can walk; A* routes; multi-stop trips.'),
      part('frontend/src/lib/geometry.ts', "2D viewport and geometry helpers; a fixture's turn, as the one turn 0–359."),
      part('frontend/src/lib/sections.ts', "The store's sections, and searching them."),
      part('frontend/src/lib/departments.ts', 'Shelf-to-department labels.'),
      part('frontend/src/lib/aisleInfo.ts', "An aisle's icon, the shelves that line it and what stands in it — and what its sign says."),
      part('frontend/src/lib/placeSymbols.ts', 'The symbol for each kind of place: the emoji an aisle writes in front of its name, and the drawn icon a place\'s marker shows in its circle.'),
      part('frontend/src/lib/markerIcons.ts', "The place markers' icons — SVG path strings the 2D map draws as they are, read once into lines and arcs for the 3D overlay's canvas."),
      part('frontend/src/lib/itemGroups.ts', 'Group pins: several products shown as one titled pin.'),
      part('frontend/src/lib/productPage.ts', 'Helpers for a catalogue too large to ship in one payload.'),
      part('frontend/src/lib/shopList.ts', 'Turns a shopping list into a link.'),
    ]),
    group('g:lib-shelf', 'Shelf planograms', 'The planogram model, and catalogue shelves fetched a stretch at a time.', [
      part('frontend/src/lib/shelfLayout.ts', 'The planogram model: bays, boards, where each facing goes.'),
      part('frontend/src/lib/shelfWindow.ts', 'Catalogue shelves fetched a stretch at a time as the shopper scrolls.'),
    ]),
    group('g:lib-media', 'Images', 'Shrinking, encoding, tracing and cropping photos in the browser — and straightening a photographed floor plan.', [
      part('frontend/src/lib/image.ts', 'Shrinks an upload; picks the smallest of AVIF, SVG and WebP.'),
      part('frontend/src/lib/imageFormats.ts', 'Which image formats are accepted, and how they are judged.'),
      part('frontend/src/lib/avifEncode.ts', 'AVIF encoding in the browser (wasm).'),
      part('frontend/src/lib/vtracer.ts', 'Turns line art into an SVG (wasm).'),
      part('frontend/src/lib/imageBg.ts', "Removes a photo's background, in the browser."),
      part('frontend/src/lib/productPhoto.ts', "A product's photo address, crop first."),
      part('frontend/src/lib/planPhoto.ts', 'A floor plan as a photo: the floor its shape makes, and straightening it to its four corners — plain maths over pixels.'),
    ]),
    group('g:lib-state', 'State & device', 'Per-device choices, the no-account sandbox, error reporting.', [
      part('frontend/src/lib/prefs.ts', 'Per-device choices kept in the browser: 2D or 3D, photos on shelves.'),
      part('frontend/src/lib/features.ts', 'What the store shows, for now: stock and price, each off until its line here says otherwise — and the one place a price is put into words.'),
      part('frontend/src/localStore.ts', "The no-account sandbox's stand-in for the server: {ed} calls answered from the browser."),
      part('frontend/src/lib/hankoSession.ts', 'Keeps the Hanko instance, for signing out.'),
      part('frontend/src/lib/reporter.ts', 'Sends browser errors to Sentry, redacted; no SDK. What may be sent, and the envelope it travels in, are shared with the Worker.'),
    ]),
    group('g:lib-text', 'Vocabulary', 'The vocabulary of each kind of place, opening hours, starter fixtures, CSV preview, the QR printouts.', [
      part('frontend/src/lib/vocab.ts', 'The words for each kind of place: store, warehouse, library, office…'),
      part('frontend/src/lib/storeHours.ts', 'Opening hours: read, save, format.'),
      part('frontend/src/lib/buildingTemplates.ts', 'Starter fixtures for each kind of place.'),
      part('frontend/src/lib/csvPreview.ts', 'Reads a CSV for the import preview, with the parser the server imports it with (shared/csv.ts), and split a file too big for one request.'),
      part('frontend/src/lib/prints.ts', 'What there is to print for a shop, and how it lies on A4: a sign for the door, a label for each category, a label for each item — each code opening the map where the shopper needs it.'),
    ]),
    group('g:lib-shared', 'Shared by browser and Worker', 'The three files both packages compile: written once, reaching both sides at once.', [
      part('shared/report.ts', 'The core of an error report in the Sentry event format — what may be sent, how much of it, and the envelope it travels in. Written by hand; no SDK on either side.', { label: 'shared/report.ts' }),
      part('shared/csv.ts', 'The CSV parser the product import reads with: RFC 4180, give or take. One parser for the Worker’s import and the page’s preview.', { label: 'shared/csv.ts' }),
      part('shared/auditActions.ts', 'Every action the activity log records, and what each keeps: the Worker writes them, the page shows them.', { label: 'shared/auditActions.ts' }),
    ]),
  ],

  /* ---------- Worker routes ---------- */
  routes: [
    group('g:routes-owner', 'Signed-in routes', '', [
      part('worker/src/routes/auth.ts', 'Sign-in by Hanko, the session\'s "who am I", and the membership\'s Stripe routes.', {
    endpoints: [
          ["POST","/api/auth/hanko","public","60/min"],
          ["GET","/api/auth/me","public",""],
          ["POST","/api/auth/plan/checkout","signed in","20/min"],
          ["POST","/api/auth/plan/confirm","signed in","20/min"],
          ["POST","/api/auth/plan/cancel","signed in","20/min"],
          ["POST","/api/auth/plan/resume","signed in","20/min"],
          ["POST","/api/auth/plan/portal","signed in","20/min"],
          ["POST","/api/auth/logout","public",""],
    ],
  }),
      part('worker/src/routes/email-auth.ts', 'The email-and-password sign-in: sign up, sign in, and the links that confirm an address or set a password. Nothing here answers — every path is 404 — unless SIGNIN_PROVIDER names it.', {
    endpoints: [
          ["POST","/api/auth/email/signup","public","20/min"],
          ["POST","/api/auth/email/signin","public","60/min"],
          ["POST","/api/auth/email/link","public","20/min"],
          ["POST","/api/auth/email/verify","public","20/min"],
          ["POST","/api/auth/email/reset","public","20/min"],
    ],
  }),
      part('worker/src/routes/catalog.ts', 'Owner-side catalogue: categories, products, product photos and pins.', {
    endpoints: [
          ["POST","/api/stores/:storeId/categories","catalogue role",""],
          ["PATCH","/api/categories/:id","catalogue role",""],
          ["DELETE","/api/categories/:id","catalogue role",""],
          ["POST","/api/stores/:storeId/products","catalogue role",""],
          ["POST","/api/products/:id/image","catalogue role","30/min"],
          ["DELETE","/api/products/:id/image","catalogue role",""],
          ["POST","/api/products/:id/image-crop","catalogue role","30/min"],
          ["DELETE","/api/products/:id/image-crop","catalogue role",""],
          ["PATCH","/api/products/:id","catalogue role",""],
          ["DELETE","/api/products/:id","catalogue role",""],
          ["POST","/api/products/:id/locations","catalogue role","add or move a pin · marks the store changed"],
          ["DELETE","/api/locations/:id","catalogue role","take a facing off · marks the store changed"],
    ],
  }),
      part('worker/src/routes/stores.ts', "A store's life: create, edit, duplicate, delete, whole-store load, export and import.", {
    endpoints: [
          ["GET","/api/stores/mine","signed in",""],
          ["GET","/api/stores/:id/export","manager",""],
          ["POST","/api/stores/import","signed in",""],
          ["POST","/api/stores","signed in",""],
          ["GET","/api/stores/:id/full","any member","everything, unpaged"],
          ["PATCH","/api/stores/:id","manager",""],
          ["DELETE","/api/stores/:id","owner",""],
          ["POST","/api/stores/:id/floors","manager",""],
          ["POST","/api/stores/:id/duplicate","manager",""],
    ],
  }),
      part('worker/src/routes/floors.ts', 'Floors and their fixtures: rename, resize, save every element, autosave snapshots.', {
    endpoints: [
          ["PATCH","/api/floors/:floorId","layout role or above",""],
          ["DELETE","/api/floors/:floorId","layout role or above",""],
          ["PUT","/api/floors/:floorId/elements","layout role or above","up to 2,000"],
          ["GET","/api/floors/:floorId/snapshots","any member",""],
          ["GET","/api/floors/:floorId/snapshots/:snapId","any member",""],
    ],
  }),
      part('worker/src/routes/members.ts', "Team: invitations, member roles, and the store's activity log.", {
    endpoints: [
          ["GET","/api/stores/:id/members","any member",""],
          ["POST","/api/stores/:id/members/invite","manager",""],
          ["PATCH","/api/stores/:id/members/:userId","owner",""],
          ["DELETE","/api/stores/:id/members/:userId","manager",""],
          ["GET","/api/stores/:id/audit","manager","a member below manager is answered 403"],
          ["GET","/api/invitations/:token","public",""],
          ["POST","/api/invitations/:token/accept","signed in","invited email only"],
    ],
  }),
      part('worker/src/routes/stock.ts', 'Stock levels and movements, the low-stock list, and the API keys the StockTrack v1 API is called with.', {
    endpoints: [
          ["GET","/api/stores/:storeId/stock","catalogue role",""],
          ["POST","/api/stores/:storeId/stock/adjust","catalogue role",""],
          ["GET","/api/stores/:storeId/stock/low","catalogue role","at or under the minimum"],
          ["POST","/api/stores/:storeId/stock/minimum","catalogue role",""],
          ["POST","/api/stores/:storeId/stock/set","catalogue role",""],
          ["GET","/api/stores/:storeId/keys","catalogue role",""],
          ["POST","/api/stores/:storeId/keys","catalogue role","at most 20"],
          ["DELETE","/api/stores/keys/:keyId","owner",""],
    ],
  }),
      part('worker/src/routes/features.ts', 'Add-ons for managers: search analytics, Shopify, Google\'s feeds, the stock connectors, website verification, item reports.', {
    endpoints: [
          ["GET","/api/stores/:storeId/analytics/search","manager","member's plan"],
          ["GET","/api/stores/:storeId/integrations/shopify","manager",""],
          ["POST","/api/stores/:storeId/integrations/shopify","manager",""],
          ["POST","/api/stores/:storeId/integrations/shopify/sync","manager",""],
          ["DELETE","/api/stores/:storeId/integrations/shopify","manager",""],
          ["GET","/api/stores/:storeId/integrations/google","manager",""],
          ["POST","/api/stores/:storeId/integrations/google","manager",""],
          ["POST","/api/stores/:storeId/integrations/google/rotate","manager","a new address"],
          ["DELETE","/api/stores/:storeId/integrations/google","manager",""],
          ["GET","/api/stores/:storeId/integrations/stock-source","manager",""],
          ["POST","/api/stores/:storeId/integrations/stock-source","manager",""],
          ["POST","/api/stores/:storeId/integrations/stock-source/sync","manager","read the file now"],
          ["DELETE","/api/stores/:storeId/integrations/stock-source","manager",""],
          ["GET","/api/stores/:storeId/integrations/webhook","manager",""],
          ["POST","/api/stores/:storeId/integrations/webhook","manager","the secret comes back once"],
          ["POST","/api/stores/:storeId/integrations/webhook/send","manager","send what waits now"],
          ["DELETE","/api/stores/:storeId/integrations/webhook","manager",""],
          ["POST","/api/stores/:storeId/verify/token","manager",""],
          ["POST","/api/stores/:storeId/verify","manager",""],
          ["DELETE","/api/stores/:storeId/directory","manager",""],
          ["GET","/api/stores/:storeId/reports","manager",""],
          ["PATCH","/api/reports/:reportId","manager","signed in, then manager"],
    ],
  }),
      part('worker/src/routes/uploads.ts', 'Receives images from the editor: product photos, floor backgrounds, logos.', {
    endpoints: [
          ["POST","/api/uploads","signed in","catalogue role; 20/min"],
    ],
  }),
      part('worker/src/routes/data.ts', 'CSV import and export for stock, and the key-based v1 API for tills and online shops.', {
    endpoints: [
          ["POST","/api/stores/:storeId/integrations/csv","stock role or above","at most 5,000 rows"],
          ["GET","/api/stores/:storeId/catalog.csv","stock role or above","streamed"],
          ["GET","/api/v1/store","API key","300/min"],
          ["GET","/api/v1/products","API key","pages of 2,000"],
          ["GET","/api/v1/stock","API key",""],
          ["POST","/api/v1/products","API key","upsert by SKU or barcode"],
          ["POST","/api/v1/stock/adjust","API key",""],
          ["POST","/api/v1/stock/set","API key",""],
          ["POST","/api/v1/stock/minimum","API key",""],
          ["GET","/api/v1/map","API key",""],
        ],
  }),
      part('worker/src/routes/orders.ts', 'Stock control: the suppliers, the purchase orders raised to them, and the physical count — mounted beside the stock routes.', {
    endpoints: [
          ["GET","/api/stores/:storeId/suppliers","catalogue role",""],
          ["POST","/api/stores/:storeId/suppliers","catalogue role",""],
          ["PATCH","/api/stores/:storeId/suppliers/:supplierId","catalogue role",""],
          ["DELETE","/api/stores/:storeId/suppliers/:supplierId","catalogue role",""],
          ["GET","/api/stores/:storeId/orders","catalogue role",""],
          ["GET","/api/stores/:storeId/orders/:orderId","catalogue role",""],
          ["POST","/api/stores/:storeId/orders","catalogue role",""],
          ["POST","/api/stores/:storeId/orders/:orderId/order","catalogue role",""],
          ["POST","/api/stores/:storeId/orders/:orderId/receive","catalogue role",""],
          ["POST","/api/stores/:storeId/orders/:orderId/cancel","catalogue role",""],
          ["POST","/api/stores/:storeId/stock/count","catalogue role","only what differs is written"],
    ],
  }),
    ], { open: true }),
    group('g:routes-shopper', 'Public routes', '', [
      part('worker/src/routes/public.ts', "What a shopper's browser asks for: the public map, search, the item behind a barcode, shelf windows, the store directory.", {
    endpoints: [
          ["GET","/api/public/stores","public","directory: by name or radius"],
          ["GET","/api/public/stores/:slug","public","edge-cached 300 s"],
          ["GET","/api/public/stores/:slug/products","public","pages of 200; cached 60 s"],
          ["GET","/api/public/stores/:slug/search","public","120/min"],
          ["POST","/api/public/stores/:slug/search/events","public","120/min"],
          ["GET","/api/public/stores/:slug/shelves/:shelfId/window","public","a stretch of one shelf"],
          ["GET","/api/public/stores/:slug/products/:id","public",""],
          ["GET","/api/public/stores/:slug/lookup","public","the item behind a barcode or SKU"],
          ["POST","/api/public/stores/:slug/reports","signed-in shopper","20/min"],
          ["GET","/api/public/geocode","public","30/min"],
    ],
  }),
      part('worker/src/routes/feeds.ts', 'The two addresses Google Merchant Center fetches for a store — its items, and what the shop holds — in Google\'s own format. Open to whoever holds the address: the token in it is the lock.', {
    endpoints: [
          ["GET","/api/feeds/google/:token/:file","whoever holds the address","products.tsv or inventory.tsv; 300/min"],
    ],
  }),
      part('worker/src/routes/webhooks.ts', 'Where Shopify and Stripe call in; each request is checked against its signature first.', {
    endpoints: [
          ["POST","/api/webhooks/shopify","verified signature","HMAC of the raw body"],
          ["POST","/api/webhooks/stripe","verified signature","Stripe-Signature"],
    ],
  }),
    ], { open: true }),
    part('worker/src/index.ts', "The Worker's front door: middleware, mounts, static files, the hourly cron.", {
    endpoints: [
        ["GET","/api/health","public","ok + backup status"],
        ["ALL","/api/*","public","404 for unknown endpoints"],
        ["GET","/uploads/:name","public","image from R2"],
        ["GET","/media/:name","public","demo photo from D1"],
        ["GET","/media/gen/:name","public","demo photo from D1"],
        ["GET","/sitemap.xml","public",""],
        ["GET","/robots.txt","public",""],
        ["GET","/s/*","public","the SPA, with share tags filled in"],
    ],
  }),
  ],

  /* ---------- Worker modules ---------- */
  modules: [
    group('g:mod-core', 'Core', 'Reading the environment and request bodies; roles; the schema.', [
      part('worker/src/db.ts', 'Thin helpers over the D1 binding: first, all, run, count.'),
      part('worker/src/config.ts', "Reads the environment once per request into one config object; the membership's terms; which sign-ins this instance offers."),
      part('worker/src/validate.ts', 'Checks and cleans what routes read out of request bodies.'),
      part('worker/src/util.ts', 'Encoding and hashing helpers, ids, timing-safe compare.'),
      part('worker/src/ownership.ts', "Finds the store behind a route and checks the caller's role; marks a store changed."),
      part('worker/src/members.ts', 'Roles and their powers; invitations; which stores a user belongs to.'),
      part('worker/src/migrate.ts', 'The whole schema: 33 migrations, applied on first request; the session secret.'),
    ]),
    group('g:mod-auth', 'Sign-in & session', 'The session cookie, JWT checks, the staff-only second way in — and a sign-in of the app\'s own, behind a switch.', [
      part('worker/src/session.ts', 'Issues and checks the session cookie; who the caller is; sign-out everywhere.'),
      part('worker/src/emailauth.ts', "The sign-in the app can keep in place of Hanko: passwords hashed with PBKDF2, one-use links sent by mail through Resend. Nothing calls it until SIGNIN_PROVIDER names it."),
      part('worker/src/crypto.ts', "Signs and verifies JWTs: the app's own sessions and Hanko's sign-in token."),
      part('worker/src/access.ts', 'Optional second way in for staff: a Cloudflare Access token.'),
    ]),
    group('g:mod-web', 'Web plumbing', 'Replies, errors, the edge cache, share tags, geocoding, website checks.', [
      part('worker/src/http.ts', 'JSON replies, errors of one shape and status, the cross-site request guard, and rate limiting.'),
      part('worker/src/errors.ts', "The Worker's half of error reporting: the Sentry event, what may be sent and how much, shared with the page (shared/report.ts). Sends it, and answers an unhandled error with a 500."),
      part('worker/src/cache.ts', "Keeps public answers in Cloudflare's edge cache for a few minutes; clears them on edit."),
      part('worker/src/seo.ts', 'Sitemap, robots, and the share tags put into the SPA for a store link.'),
      part('worker/src/geocode.ts', "Turns a store's address into a map position, in the background."),
      part('worker/src/verify.ts', 'Checks that a store really owns the website it claims, by meta tag or DNS record.'),
    ]),
    group('g:mod-data', 'Search & reports', 'Search index, search analytics, item reports, the activity log.', [
      part('worker/src/search.ts', "The full-text search expression and rebuilding a store's search index."),
      part('worker/src/analytics.ts', 'Records what shoppers searched for and summarises it for the owner.'),
      part('worker/src/reports.ts', 'Shoppers\' "this item is not where the map says" reports.'),
      part('worker/src/audit.ts', 'The activity log: who changed what, in which store. Its actions are listed once for both packages (shared/auditActions.ts).'),
    ]),
    group('g:mod-integrations', 'Stock & integrations', 'Stock levels and movements, Shopify sync, CSV, stock control, the connectors, Google\'s feeds.', [
      part('worker/src/shopify.ts', "Pulls products and stock levels from a shop; checks Shopify's webhook signatures."),
      part('worker/src/stock.ts', 'Stock levels and the movement log; API keys; upserting products in bulk.'),
      part('worker/src/csv.ts', "The Worker's CSV: the rows-to-products mapping and the per-row problem report, on a parser shared with the page's preview."),
      part('worker/src/orders.ts', 'Suppliers, the purchase orders raised to them and what came of each, and the physical count that writes only what differs from the book.'),
      part('worker/src/connectors.ts', 'A stock file another system keeps, read on the hour; and a webhook told of every change to the counts — signed, and retried until taken.'),
      part('worker/src/feeds.ts', "Google's two feeds for a store, in Google's own column names: the items, and what the shop holds. The token each address is locked by."),
    ]),
    group('g:mod-billing', 'Membership & photos', 'The membership and the free plan, the storage meter, secrets sealed at rest.', [
      part('worker/src/stripe.ts', 'The membership on Stripe, as a Managed Payments sale: the product and its Price, Checkout (the trial asks for no card), the Customer Portal, webhook signatures — each call recorded before it is made and sent under its record\'s id; each event read back from Stripe before anything is stored of it.'),
      part('worker/src/membership.ts', "What is the member's, besides photo room: the analytics insights, met as a 402 that offers the plans — and withheld only where memberships are sold."),
      part('worker/src/photos.ts', "The photo storage meter: charge, refund, and the membership's 10 GB."),
      part('worker/src/sealed.ts', "Encrypts secrets at rest — a shop's access token, a feed's token, a connector's secret — with AES-GCM."),
    ]),
    group('g:mod-files', 'Files', 'Uploads, demo photos, moving a store, backups.', [
      part('worker/src/storage.ts', 'Saves, checks and serves uploaded images from R2, within a daily budget.'),
      part('worker/src/media.ts', 'Serves the demo product photos kept in the database.'),
      part('worker/src/transfer.ts', 'Bundles a whole store for moving it to another account, and unpacks it.'),
      part('worker/src/backup.ts', 'A dump of the database to R2 about once a day — the hourly cron writes one when the last is 20 hours old — the last 14 kept, and the restore check.'),
    ]),
  ],

  /* ---------- Storage ---------- */
  data: [
    group('g:data-accounts', 'Accounts & team', 'Who has an account, who is signed in, who belongs to which store.', [
      part('d1:users', 'An account: email, sign-in provider, photo meter, and its membership — the trial, one given by hand, and the subscription\'s state as Stripe last said it. For the app\'s own email sign-in, where it is named: a password hash, and when its address was confirmed.', { label: 'users' }),
      part('d1:membership_checkouts', 'One row per checkout, written before Stripe is asked for it: the record an event finds by its own reference, and what came of the checkout.', { label: 'membership_checkouts' }),
      part('d1:billing_operations', 'Every other call that changes something at Stripe — a product made, a cancellation, a portal link — with its parameters as sent and its answer once it came.', { label: 'billing_operations' }),
      part('d1:sessions', 'One row per sign-in; a session cookie is only valid while its row exists.', { label: 'sessions' }),
      part('d1:email_tokens', 'The links the email sign-in mails — kept as hashes, each good once for a while.', { label: 'email_tokens' }),
      part('d1:store_members', 'Who belongs to a store and with which role (the owner is not listed here).', { label: 'store_members' }),
      part('d1:invitations', 'Invitations waiting to be accepted; they expire after 48 hours.', { label: 'invitations' }),
      part('d1:audit_log', 'The activity log; kept even after the store is gone.', { label: 'audit_log' }),
      part('d1:login_tokens', 'Magic-code sign-in from an earlier design. Nothing reads or writes it now.', { label: 'login_tokens' }),
    ]),
    group('g:data-map', 'The map', 'Stores, floors, fixtures, products, pins, search index, autosave history.', [
      part('d1:stores', 'A map: its kind, public link, settings, position. Its "updated" time is also the data version.', { label: 'stores' }),
      part('d1:floors', 'One floor of a store and its size in metres.', { label: 'floors' }),
      part('d1:map_elements', 'What stands on a floor: walls, shelves, aisles, zones, entrances, points of interest.', { label: 'map_elements' }),
      part('d1:floor_snapshots', 'Autosave history for the editor: the last 20 versions of each floor.', { label: 'floor_snapshots' }),
      part('d1:categories', 'Product categories with a colour.', { label: 'categories' }),
      part('d1:products', 'Catalogue items, with price, brand, SKU, barcode and photo; their supplier, cost and pack size.', { label: 'products' }),
      part('d1:product_locations', 'Pins: where a product stands, and on which shelf and board.', { label: 'product_locations' }),
      part('d1:products_fts', 'The search index over product names, brands, SKUs and barcodes; kept current by triggers.', { label: 'products_fts' }),
    ]),
    group('g:data-stock', 'Stock & connections', 'Stock levels and movements, suppliers and orders, the outside connections, webhook bookkeeping.', [
      part('d1:stock_levels', 'How many of a product are in stock, and when to reorder.', { label: 'stock_levels' }),
      part('d1:stock_movements', 'Every stock change and what caused it.', { label: 'stock_movements' }),
      part('d1:store_api_keys', 'Keys for the v1 API; only a hash of each is stored.', { label: 'store_api_keys' }),
      part('d1:suppliers', 'Who the shop buys from.', { label: 'suppliers' }),
      part('d1:purchase_orders', 'An order raised to a supplier — its number, unique to the store — and whether it is a draft, ordered, received or cancelled.', { label: 'purchase_orders' }),
      part('d1:purchase_order_lines', 'What an order asks for, and how much of it has come in.', { label: 'purchase_order_lines' }),
      part('d1:stock_events', 'The way out to other systems: one row per movement of a store with a webhook, until it has been delivered.', { label: 'stock_events' }),
      part('d1:integrations', "A store's outside connections — Shopify, Google's feeds, the stock connectors — with the token or secret encrypted.", { label: 'integrations' }),
      part('d1:webhook_events', 'Webhook ids already handled, so a repeated delivery changes nothing.', { label: 'webhook_events' }),
    ]),
    group('g:data-shoppers', 'Shoppers', 'What they searched for and what they reported.', [
      part('d1:search_events', 'What shoppers searched for, how many hits, and what they clicked.', { label: 'search_events' }),
      part('d1:item_reports', "Shoppers' reports of an item that is not where the map says.", { label: 'item_reports' }),
    ]),
    group('g:data-system', 'Housekeeping', 'Migrations, settings, the file budget, demo photos.', [
      part('d1:migrations', 'Which schema migrations have run.', { label: 'migrations' }),
      part('d1:app_settings', 'A few key/value rows: the session and encryption keys, the catalogue markers.', { label: 'app_settings' }),
      part('d1:r2_budget', 'How many file operations were used today; a circuit breaker for the file store.', { label: 'r2_budget' }),
      part('d1:media', 'The demo product photos, as file bytes; left out of backups.', { label: 'media' }),
    ]),
    group('g:r2', 'File bucket', '', [
      part('r2:uploads', 'Product photos, floor backgrounds and logos. No second copy of these.', { label: 'R2 · uploads/' }),
      part('r2:backups', 'Database dumps, gzip SQL; 14 are kept.', { label: 'R2 · backups/' }),
    ], { open: true }),
  ],

  /* ---------- Outside the app ---------- */
  outside: [
    group('g:out-services', 'Services', '', [
      part('ext:hanko', 'Sign-in service — today the only way for a person to get an account.', { label: 'Hanko' }),
      part('ext:resend', 'Sends the mail of the email-and-password sign-in: the link that confirms an address, the one that sets a password. Called only where SIGNIN_PROVIDER names that sign-in.', { label: 'Resend' }),
      part('ext:access', 'Optional staff sign-in, switched on by two settings.', { label: 'Cloudflare Access' }),
      part('ext:stripe', 'Merchant of record for the membership: takes the payment, works out and remits its tax, and tells the app when a checkout completes or a subscription changes.', { label: 'Stripe' }),
      part('ext:shopify', 'Source of products and stock levels for shops that connect one.', { label: 'Shopify' }),
      part('ext:google', "Fetches a store's two feeds on a schedule, to list its items and say what the shop holds.", { label: 'Google Merchant Center' }),
      part('ext:stock', 'Another stock system: the file it keeps, read on the hour, and the address it listens on for every change.', { label: 'Other stock systems' }),
      part('ext:sentry', 'Error tracking, switched on by one setting on each side.', { label: 'Sentry / GlitchTip' }),
      part('ext:nominatim', 'Looks up the coordinates of an address.', { label: 'OSM Nominatim' }),
      part('ext:dns', 'Read to prove a store owns a website: a DNS record or a meta tag.', { label: 'DNS and the website' }),
    ], { open: true }),
    group('g:out-platform', 'Cloudflare platform', '', [
      part('plat:assets', 'The built single-page app, served by the same Worker.', { label: 'Static assets' }),
      part('plat:ratelimit', 'Cloudflare counters: 300, 120, 60, 30 and 20 requests a minute, by route.', { label: 'Rate limiters' }),
      part('plat:cache', "Cloudflare's cache at the edge: the public map for 5 minutes, item pages for 1.", { label: 'Edge cache' }),
      part('plat:cron', 'Runs once an hour: Shopify sync, the stock connectors, old sessions out, a backup if none is fresh.', { label: 'Hourly cron' }),
      part('plat:logs', 'Invocation logs, switched on in the Wrangler config.', { label: 'Workers Logs' }),
    ], { open: true }),
    group('g:out-browser', 'This device', '', [
      part('browser:storage', "Kept on this device: theme, map view, whether the editor's side panel is open and its tour was seen, the no-account sandbox's maps.", { label: 'Browser storage' }),
      part('browser:location', 'Asked for once, to list the stores near the shopper.', { label: 'Device location' }),
      part('browser:camera', 'Product photos straight from the camera; the barcode on a pack read; share links copied.', { label: 'Camera & clipboard' }),
      part('browser:webgl', 'Drawing the 3D map on the graphics card. Where it is missing, the 2D map stands in and the reason is said.', { label: 'WebGL 2' }),
    ], { open: true }),
  ],
};

/** The lines the code alone does not draw: what a page opens (route), what loads or ships what (build), what lies outside the app (external). */
export const edges = [
  /* ---------- route ---------- */
  { f: 'frontend/src/App.tsx', t: 'frontend/src/components/Landing.tsx', k: 'route', l: '/' },
  { f: 'frontend/src/App.tsx', t: 'frontend/src/components/ViewerPage.tsx', k: 'route', l: '/s/:slug' },
  { f: 'frontend/src/App.tsx', t: 'frontend/src/components/EditorPage.tsx', k: 'route', l: '/dashboard/stores/:storeId' },
  { f: 'frontend/src/App.tsx', t: 'frontend/src/components/TryEditor.tsx', k: 'route', l: '/try/:slug' },
  { f: 'frontend/src/App.tsx', t: 'frontend/src/components/Dashboard.tsx', k: 'route', l: '/dashboard' },
  { f: 'frontend/src/App.tsx', t: 'frontend/src/components/StockPage.tsx', k: 'route', l: '/dashboard/stores/:storeId/stock' },
  { f: 'frontend/src/App.tsx', t: 'frontend/src/components/StoreDirectory.tsx', k: 'route', l: '/stores' },
  { f: 'frontend/src/App.tsx', t: 'frontend/src/components/Team.tsx', k: 'route', l: '/invite/:token' },
  { f: 'frontend/src/App.tsx', t: 'frontend/src/components/ExamplesPage.tsx', k: 'route', l: '/examples' },
  { f: 'frontend/src/App.tsx', t: 'frontend/src/components/EmailLinkPage.tsx', k: 'route', l: '/verify, /reset' },
  { f: 'frontend/src/App.tsx', t: 'frontend/src/components/Landing.tsx', k: 'route', l: '/why → /' },
  { f: 'frontend/src/App.tsx', t: 'frontend/src/components/PrintPage.tsx', k: 'route', l: '/dashboard/stores/:storeId/prints' },

  /* ---------- build ---------- */
  { f: 'frontend/index.html', t: 'frontend/src/main.tsx', k: 'build', l: 'loads' },
  { f: 'frontend/src/main.tsx', t: 'frontend/public/sw.js', k: 'build', l: 'registers' },
  { f: 'frontend/src/main.tsx', t: 'frontend/src/styles.css', k: 'build', l: 'loads' },
  { f: 'pipe:wrangler', t: 'plat:logs', k: 'build', l: 'switches on' },
  { f: 'pipe:ci', t: 'tests:frontend', k: 'build', l: 'runs' },
  { f: 'pipe:ci', t: 'tests:worker', k: 'build', l: 'runs' },
  { f: 'pipe:ci', t: 'tests:e2e', k: 'build', l: 'runs' },
  { f: 'pipe:workersbuilds', t: 'pipe:deploy', k: 'build', l: 'runs' },
  { f: 'pipe:deploy', t: 'pipe:uploadmaps', k: 'build', l: 'runs first' },
  { f: 'pipe:deploy', t: 'plat:assets', k: 'build', l: 'uploads the built app' },
  { f: 'pipe:deploy', t: 'worker/src/index.ts', k: 'build', l: 'deploys' },
  { f: 'pipe:wrangler', t: 'worker/src/index.ts', k: 'build', l: 'bindings, cron, assets' },
  { f: 'frontend/vite.config.ts', t: 'plat:assets', k: 'build', l: 'builds' },
  { f: 'tests:frontend', t: 'frontend/src/main.tsx', k: 'build', l: 'exercises' },
  { f: 'tests:worker', t: 'worker/src/index.ts', k: 'build', l: 'exercises' },
  { f: 'tests:e2e', t: 'worker/src/index.ts', k: 'build', l: 'boots the real Worker' },
  { f: 'tests:e2e', t: 'plat:assets', k: 'build', l: 'serves the built app' },

  /* ---------- external ---------- */
  { f: 'worker/src/storage.ts', t: 'r2:uploads', k: 'external', l: 'saves and serves' },
  { f: 'worker/src/transfer.ts', t: 'r2:uploads', k: 'external', l: 'copies with a store' },
  { f: 'worker/src/backup.ts', t: 'r2:backups', k: 'external', l: 'writes the hourly dump' },
  { f: 'pipe:restoredrill', t: 'r2:backups', k: 'external', l: 'restores a dump into a scratch database' },
  { f: 'worker/src/http.ts', t: 'plat:ratelimit', k: 'external', l: 'rateLimit()' },
  { f: 'worker/src/cache.ts', t: 'plat:cache', k: 'external', l: 'cachedJson()' },
  { f: 'worker/src/index.ts', t: 'plat:assets', k: 'external', l: 'serves' },
  { f: 'worker/src/seo.ts', t: 'plat:assets', k: 'external', l: 'reads index.html' },
  { f: 'plat:cron', t: 'worker/src/index.ts', k: 'external', l: 'hourlyJobs()' },
  { f: 'frontend/public/sw.js', t: 'worker/src/routes/public.ts', k: 'external', l: 'asks for the public map first, and keeps it' },
  { f: 'worker/src/stripe.ts', t: 'ext:stripe', k: 'external', l: 'products, Checkout, subscriptions, Portal' },
  { f: 'ext:stripe', t: 'worker/src/routes/webhooks.ts', k: 'external', l: 'checkout and subscription events' },
  { f: 'frontend/src/components/PricingModal.tsx', t: 'ext:stripe', k: 'external', l: 'the browser is sent to Checkout' },
  { f: 'worker/src/shopify.ts', t: 'ext:shopify', k: 'external', l: 'Admin API' },
  { f: 'ext:google', t: 'worker/src/routes/feeds.ts', k: 'external', l: 'fetches the two feeds' },
  { f: 'worker/src/connectors.ts', t: 'ext:stock', k: 'external', l: 'reads the file hourly; POSTs each change, signed' },
  { f: 'frontend/src/components/BarcodeScanner.tsx', t: 'browser:camera', k: 'external', l: 'reads the barcode on a pack' },
  { f: 'ext:shopify', t: 'worker/src/routes/webhooks.ts', k: 'external', l: 'orders and stock events' },
  { f: 'worker/src/errors.ts', t: 'ext:sentry', k: 'external', l: 'error envelopes' },
  { f: 'frontend/src/lib/reporter.ts', t: 'ext:sentry', k: 'external', l: 'error envelopes' },
  { f: 'pipe:uploadmaps', t: 'ext:sentry', k: 'external', l: 'source maps' },
  { f: 'worker/src/geocode.ts', t: 'ext:nominatim', k: 'external', l: 'address to position' },
  { f: 'worker/src/verify.ts', t: 'ext:dns', k: 'external', l: 'TXT record, then the page' },
  { f: 'frontend/src/components/HankoAuth.tsx', t: 'ext:hanko', k: 'external', l: 'sign-in form' },
  { f: 'worker/src/routes/auth.ts', t: 'ext:hanko', k: 'external', l: 'checks the sign-in token' },
  { f: 'worker/src/emailauth.ts', t: 'ext:resend', k: 'external', l: 'each mailed link' },
  { f: 'worker/src/access.ts', t: 'ext:access', k: 'external', l: 'signing keys' },
  { f: 'frontend/index.html', t: 'browser:storage', k: 'external', l: 'theme before first paint' },
  { f: 'frontend/src/theme.tsx', t: 'browser:storage', k: 'external', l: 'storemap.mode' },
  { f: 'frontend/src/lib/prefs.ts', t: 'browser:storage', k: 'external', l: 'storemap.view, .stocking' },
  { f: 'frontend/src/localStore.ts', t: 'browser:storage', k: 'external', l: 'storemap.try.*' },
  { f: 'frontend/src/components/EditorPage.tsx', t: 'browser:storage', k: 'external', l: 'storemap.tour.seen' },
  { f: 'frontend/src/components/StoreDirectory.tsx', t: 'browser:location', k: 'external', l: 'position' },
  { f: 'frontend/src/components/ui.tsx', t: 'browser:camera', k: 'external', l: 'camera capture, clipboard' },
  { f: 'frontend/src/components/editor/StorePanel.tsx', t: 'browser:camera', k: 'external', l: 'clipboard' },
  { f: 'frontend/src/components/map3d/useGlScene.ts', t: 'browser:webgl', k: 'external', l: 'asks for a context' },
  { f: 'frontend/src/lib/threeScene.ts', t: 'browser:webgl', k: 'external', l: 'draws' },
  { f: 'frontend/src/components/editor/useSidePanel.ts', t: 'browser:storage', k: 'external', l: 'storemap.side' },
];

/** What a read of the whole codebase turned up. `parts` are the parts a note concerns, or the name of a list the counting makes. */
export const notes = [
  {
    id: 'n1',
    title: 'One way in',
    text: 'Sign-in has a single door: Hanko. The Worker checks Hanko\'s token against the tenant\'s keys, then issues its own cookie; the cookie only works while its row exists, so "sign out everywhere" is one delete. Cloudflare Access is an optional second door for staff. A door of the app\'s own — email and password, its mail through Resend — is built and tested, and is nothing at all until SIGNIN_PROVIDER names it: its routes answer 404, and the browser is not told of it.',
    parts: [
      'frontend/src/components/HankoAuth.tsx',
      'frontend/src/components/EmailAuth.tsx',
      'worker/src/routes/auth.ts',
      'worker/src/routes/email-auth.ts',
      'worker/src/session.ts',
      'worker/src/emailauth.ts',
      'ext:hanko',
      'ext:resend',
    ],
  },
  {
    id: 'n2',
    title: 'No page-wide security policy',
    text: 'HTML pages go out with four careful headers (nosniff, frame deny, referrer policy, permissions policy) but no Content-Security-Policy. Uploaded SVGs do get a strict one.',
    parts: [
      'worker/src/index.ts',
      'worker/src/storage.ts',
    ],
  },
  {
    id: 'n3',
    title: 'The shelf window is the odd one out',
    text: "The public map, item pages, search and search events are cached or rate-limited. The shelf-window route is neither, and it counts a shelf's facings before slicing.",
    parts: [
      'worker/src/routes/public.ts',
      'frontend/src/lib/shelfWindow.ts',
    ],
  },
  {
    id: 'n4',
    title: 'Some edits do not mark the store changed',
    text: 'Most hand edits call touchStore, which clears the public map cache and bumps the data version. Some do not: a category added, a CSV import, a product sent through the v1 API, and the Shopify sync. A pin placed, moved or taken off does mark it (it did not before 19 Dec 2026). For those the public map can lag behind the catalogue until something else is edited or the five-minute cache expires.',
    parts: [
      'worker/src/ownership.ts',
      'worker/src/routes/catalog.ts',
      'worker/src/routes/data.ts',
      'worker/src/shopify.ts',
      'worker/src/cache.ts',
    ],
  },
  {
    id: 'n5',
    title: 'The hourly sync drops the last summary',
    text: "A sync by hand stores its summary in the connection's settings and the Shopify panel shows it. The hourly sync rewrites those settings without it, so the summary disappears within the hour.",
    parts: [
      'worker/src/shopify.ts',
      'worker/src/routes/features.ts',
    ],
  },
  {
    id: 'n6',
    title: 'One store load, no pages',
    text: 'The editor loads a whole store in one request. It answers 304 when nothing changed, but the answer has no upper bound; the import it sits next to stops at 20,000 products.',
    parts: [
      'worker/src/routes/stores.ts',
      'frontend/src/components/EditorPage.tsx',
    ],
  },
  {
    id: 'n7',
    title: 'Uploaded images have one copy',
    text: 'Backups dump the database to the file bucket about once a day, but never copy uploads/ and skip the demo photos. The bucket keeps no older versions.',
    parts: [
      'r2:uploads',
      'worker/src/backup.ts',
    ],
  },
  {
    id: 'n8',
    title: 'Leftovers from earlier designs',
    text: 'Nothing reads or writes the login_tokens table, users.photo_credits or products.inventory_item_id. stores.plan is only echoed back as "free".',
    parts: [
      'd1:login_tokens',
      'd1:users',
      'd1:products',
      'd1:stores',
    ],
  },
  {
    id: 'n9',
    title: 'The editor asks through one door',
    text: "In an account the editor's panels and hooks call api.ts. In the no-account sandbox the same {ed} calls go to localStore.ts and never leave the browser.",
    parts: [
      'frontend/src/components/editor/shared.tsx',
      'frontend/src/localStore.ts',
      'frontend/src/api.ts',
    ],
  },
  {
    id: 'n10',
    title: 'One 3D map, seven hooks',
    text: 'There is one 3D raster — three.js on WebGL, in lib/threeScene.ts, downloaded when a 3D view first opens — and one overlay drawn over it. Map3D.tsx is little more than the two canvases: the work is in seven hooks under components/map3d (the scene, its layers and its photos, the camera and its commands, the pointer, the frame), each with its own tests. Where WebGL cannot be had, the 2D map stands in and the reason is said.',
    parts: [
      'frontend/src/components/Map3D.tsx',
      'frontend/src/components/map3d/useGlScene.ts',
      'frontend/src/components/map3d/useSceneFrame.ts',
      'frontend/src/lib/threeScene.ts',
      'frontend/src/lib/overlay.ts',
    ],
  },
  {
    id: 'n11',
    title: 'Five files are {bigShare} of the browser code',
    text: '{top5}. Each is a screen that grew — the shopper view, the 2D map, the editor, the 3D raster, the planogram — and what could stand apart has been stood apart: the trip and the shelf window, the map’s gestures, the editor’s history and tool cards, the whole of the 3D map but its wiring.',
    parts: 'top5Files',
  },
  {
    id: 'n13',
    title: 'Three files both sides compile',
    text: 'shared/ holds the only code the browser and the Worker both compile: the core of the error reporter, the activity log’s list of actions, and the CSV parser. Each used to be kept alike by hand in two places. A change to one reaches both packages at once, and no build step says so — the page’s dev server is let serve outside its own folder for it, the Worker bundles it from a relative import — so the tests are what catch a change that suits only one side.',
    parts: [
      'shared/report.ts',
      'shared/csv.ts',
      'shared/auditActions.ts',
      'frontend/vite.config.ts',
      'worker/src/errors.ts',
      'frontend/src/lib/reporter.ts',
    ],
  },
  {
    id: 'n14',
    title: 'The offline map is the current one',
    text: 'The service worker asks the server for a public map first and keeps the answer; the saved copy is shown only when the server cannot be reached, or has not answered within four seconds. A shopper coming back sees the store as it is now, and one with no signal still gets the map they had. The saved copy is filed under the address of the build that saved it, so a deploy never shows an earlier layout offline — and the first visit on a new build has to be online.',
    parts: [
      'frontend/public/sw.js',
      'frontend/src/api.ts',
      'frontend/vite.config.ts',
      'worker/src/routes/public.ts',
    ],
  },
  {
    id: 'n15',
    title: 'The membership is two things',
    text: 'The membership adds room for photos, 10 GB against the free plan\'s 200 MB, and the store\'s analytics insights — and nothing else: every store, every product, the team and the stock systems are the free plan\'s. Its limits stop an owner adding past them, and that is all they do. Nothing already there is hidden, deleted or switched off; a shopper never meets one, because the public map is never limited; and what is connected keeps running. The limits are in force only where memberships are sold: an instance without Stripe\'s key cannot ask anyone to pay, so there everything is as free as it was before the membership existed.',
    parts: [
      'worker/src/membership.ts',
      'worker/src/photos.ts',
      'worker/src/config.ts',
      'frontend/src/components/PlanBanner.tsx',
    ],
  },
  {
    id: 'n16',
    title: 'A trigger tells the other system',
    text: 'Every change to a count is one row in stock_movements, wherever it came from: a hand edit, a CSV import, Shopify, the API, an order received, a count, a file read from another system. A trigger on that table writes a row of stock_events for each movement of a store with a webhook, so no write path has to remember to announce itself. The request that made the change sends what it can behind its response (announceStock), and the hourly cron delivers the rest.',
    parts: [
      'worker/src/connectors.ts',
      'worker/src/migrate.ts',
      'd1:stock_movements',
      'd1:stock_events',
    ],
  },
];

/** Names that follow FROM, JOIN, INTO, UPDATE or TABLE in the Worker's SQL, but are not tables of the app. */
export const notTables = {
  sqlite_master: "SQLite's own list of what the database holds",
  pragma_table_list: 'a table-valued pragma, asked for each table',
  pragma_table_info: 'a table-valued pragma, asked for each table',
  pragma_foreign_key_list: 'a table-valued pragma, asked for each table',
  json_each: 'a table-valued function that walks a JSON list',
  users_rebuild: 'a table a migration builds only to rename over the old one',
  store_members_rebuild: 'a table a migration builds only to rename over the old one',
  invitations_rebuild: 'a table a migration builds only to rename over the old one',
};
