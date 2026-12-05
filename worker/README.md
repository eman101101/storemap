# StoreMap on Cloudflare Workers

**StoreMap's only engine.** Hono routes, **D1** (SQLite) for data, an **R2**
bucket for uploaded images, WebCrypto for sessions and token verification, the
**Photo plan** on Stripe, and the built SPA served from the assets CDN — one
deployment, one origin. `frontend/` is the React SPA that talks to it, `e2e/`
the Playwright suite, and the deploy config is the repo-root
[`wrangler.jsonc`](../wrangler.jsonc).

## Deploy

The ordered runbook (deploy, lock-down, sign-in, the Photo plan, custom
domain) is [docs/DEPLOY-CLOUDFLARE.md](../docs/DEPLOY-CLOUDFLARE.md). From a
checkout:

```bash
npm install --prefix worker && npm install --prefix frontend
cd worker && npm run deploy     # builds the SPA (frontend/dist), then `wrangler deploy`
```

`wrangler.jsonc` names everything the deployment needs:

- **Worker** `storemap` + the built SPA served from the edge (`frontend/dist`)
  — only `/api/*`, `/uploads/*`, `/media/*`, `/s/*` and the SEO paths invoke
  the Worker; every other path is answered straight from the assets.
- **D1 database** `storemap` — schema migrations + the three example stores
  (Walmart, Home Depot, Convenience Store) apply automatically on first request.
  No manual migration step.
- **R2 bucket** `storemap-media` — floor-plan images, logos, product photos
  uploaded by owners.
- **An hourly cron** (`0 * * * *`) — re-syncs every store connected to Shopify
  and drops expired sign-in sessions.

With the CLI the database and the bucket are created once
(`npx wrangler d1 create storemap`, `npx wrangler r2 bucket create
storemap-media`; the database id goes into `wrangler.jsonc`). A one-click
deploy button for other people's own copies is a separate project's business,
and is not wired in this repository.

After the deploy you get a `https://storemap.<your-subdomain>.workers.dev`
URL — open it: the homepage hero cycles the demo maps (**View live** opens
the shopper viewer, **Edit a copy — free** the no-account sandbox editor).
To sign in and publish your own maps, use the sign-in modal (Hanko,
once `HANKO_API_URL` is set). There is no built-in local login.

## Load the demo photos (once per database)

The example maps' product photos are stored **in the database** (the `media`
table), not shipped with the frontend — and a Worker can't bundle several MB
of images. So they are loaded from `demo-products/`:

```bash
cd worker
npm run photos                  # the local D1 of `wrangler dev`
npm run photos -- --remote      # the deployed D1 (after `wrangler login`)
```

Until that's done the example maps work but show no photos. The command is
idempotent (only new or changed files are written) and verifies every stored
image against its file.

The example stores' big-box catalogues (Walmart 120,000 · Home Depot 40,000 ·
Convenience Store 8,000 SKUs) are loaded the same way, from your machine after
every deploy that changed a layout or the catalogue:
`node scripts/load-demo-catalog.mjs --remote` — step 2a of the runbook.

## Configuration

Everything has a working default; no setup is required to try it:

| Setting | Default | Notes |
|---|---|---|
| `PUBLIC_BASE_URL` | *(unset → request origin)* | canonical origin for share links + printed QR codes; set it to your custom domain when you attach one (a plain var in `wrangler.jsonc`) |
| `SEED_DEMO` | *(on)* | the example stores are seeded on every cold start, demo-owned stores only; `"false"` turns it off |
| `SESSION_SECRET` | *(unset → generated + stored in D1)* | used only for a database that has no stored secret yet: one is generated on first boot so sessions survive across isolates; override with `npx wrangler secret put SESSION_SECRET` for strict control |
| `HANKO_API_URL` | *(unset)* | Hanko sign-in (passkeys, email passcodes, social) — the tenant URL from the Hanko console; the token audience is the App URL (= `PUBLIC_BASE_URL` or the request origin), override with `HANKO_APP_URL`. The only built-in way to sign in — there is no local login |
| `STRIPE_SECRET_KEY` / `STRIPE_PHOTO_PRICE_ID` | *(unset)* | the Photo plan, sold as a Stripe subscription. The Price must be $2.00 USD billed monthly — `src/stripe.ts` checks it before the first checkout. Unset → the plan is explained but not sold (`providers.photoPlan.available` is false) |
| `STRIPE_WEBHOOK_SECRET` | *(unset)* | signing secret of the endpoint at `/api/webhooks/stripe`, listening to `invoice.paid` and `customer.subscription.created`, `.updated`, `.deleted`; without it webhook events are refused |
| `CREDENTIALS_KEY` | *(unset → generated in D1)* | seals Shopify access tokens at rest (32 bytes, base64); set it to share one key across deployments |
| `ACCESS_TEAM_DOMAIN` | *(unset)* | Cloudflare Access sign-in — see below |
| `ACCESS_AUD` | *(unset)* | the Access application's AUD tag (recommended) |
| `R2_DAILY_BUDGET` | `25000` | max R2 operations per UTC day — a plain var, see Circuit breaker |
| `MAX_UPLOAD_BYTES` | *(10 MB)* | upload cap in bytes |

## Sign-in with Cloudflare Access (Zero Trust) — the built-in option

Access authenticates visitors at Cloudflare's edge before your worker runs —
free for up to 50 users, with email OTP, Google, GitHub etc. as login methods.

1. In the Zero Trust dashboard → **Access → Applications → Add an
   application**, pick the type for an application you host yourself, and add
   an application for your `workers.dev` (or custom) domain covering the
   owner paths: `/dashboard*` and `/api/stores*`, `/api/floors*`,
   `/api/products*`, `/api/uploads*`, `/api/categories*`,
   `/api/locations*`. Leave `/s/*` and `/api/public*` outside Access so shoppers
   stay login-free.
2. Note the application's **AUD tag** and your team domain
   (`yourteam.cloudflareaccess.com`).
3. Set the two vars (dashboard → Settings → Variables, or edit
   `wrangler.jsonc`): `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`.
4. Add a policy allowing your email (or a group). Done — visiting
   `/dashboard` bounces through the Access login, and the worker verifies the
   signed `Cf-Access-Jwt-Assertion` the edge injects, maps the verified email
   to an owner account, and the editor just works. No OAuth console, no
   passwords.

Under the hood (`src/access.ts`): the assertion is checked against your team's
public certs (`https://<team>/cdn-cgi/access/certs`), with issuer and (when
set) audience validation — a token from a different team or application is
rejected. Visitors without an Access token on unprotected paths behave
exactly as before (session cookie or Hanko sign-in).

## The Photo plan and photo metering

Every account starts with **200 MB** of photo storage (about 1,000 product
photos). The **Photo plan** — $2.00 a month for 10 GB — is a Stripe
subscription: `POST /api/auth/plan/checkout` sends the browser to Checkout,
`/plan/confirm` turns the plan on when it returns, `/plan/cancel` and
`/plan/resume` set or clear *cancel at period end*, and webhooks keep the
account in step with Stripe (`src/stripe.ts`; the terms are `PHOTO_PLAN` in
`src/config.ts`). Cancelling runs to the end of the month paid for; when a
plan ends the account goes back to 200 MB and **nothing is deleted**.

What is metered (`src/photos.ts`): a product's **original** photo only, charged
to the uploading account at upload, by the stored bytes. Crops (`image-crop`)
are free but need an original; floor backgrounds and store logos are not
metered; the photos inside an imported store bundle are metered to the
importer. Replacing a photo swaps the charge; removing a photo, a product or a
whole store gives the space back. Over quota the server answers **402** with
`{ error, upgrade, photo_bytes_used, photo_bytes_quota }`. The charge is one
conditional UPDATE (`chargePhotoIfWithinQuota`), so two uploads racing at the
last free megabytes cannot both fit.

## Sign-in sessions

One sign-in = one row in `sessions` (`src/session.ts`, migration `026-sessions`).
The `st_session` cookie is an HS256 JWT carrying `{ sub, sid, iat, exp }`; a
request is signed in only while a row with that `sid` exists for that user and
has not expired (30 days). So **logging out ends the session on the server**:
`POST /api/auth/logout` deletes this session's row, and with the body
`{ "everywhere": true }` every session of the account. The hourly cron prunes
expired rows (`pruneSessions`). Tokens issued before the `sessions` table
existed carry no `sid` and stop working — after the deploy that introduced it,
everyone signs in again.

## Circuit breaker

Every R2 read/write passes a daily budget counter in D1
(`R2_DAILY_BUDGET` var, default 25,000 ops/day). Past the budget,
`serveImage` returns a labeled placeholder SVG and uploads return 503 until
the next UTC day — the map itself (D1-backed) keeps working. D1 write cost:
one counter write per R2 op while under budget; once tripped, the isolate
stops re-checking for the rest of the day.

## Verify locally

```bash
# from the repo root (the wrangler.jsonc lives there)
npm install --prefix worker && npm install --prefix frontend
npm run build --prefix frontend                                  # the Worker serves frontend/dist
npm run typecheck --prefix worker && npm run lint --prefix worker && npm test --prefix worker   # 193 tests — see Tests
cd worker && npm run dev            # = wrangler dev --config ../wrangler.jsonc
# first request migrates + seeds: open http://localhost:8787
```

## Tests

`npm test` in this directory runs **193 tests in 19 files** (Vitest):

- **173 unit tests in 18 files**, over a D1 double backed by a real in-memory
  SQLite (`test/helpers/d1.ts`) — the Worker's SQL runs exactly as written.
  Crypto and sessions, Hanko and Access token verification, element
  validation, CSV, the photo meter, the Photo plan against a stand-in for
  Stripe's API, Shopify sync and webhooks, the example specs (and that they
  describe the same maps as `scripts/demo-specs.mjs`), bootstrap and example
  rebuilds, the stored demo photos. The routes are tested in process through
  the real Hono app (`test/helpers/api.ts`): who may do what, what each field
  accepts, deleting and duplicating a store, the public search and its limit,
  the transfer bundle.
- **20 integration tests** (`test/integration/worker.test.ts`) through the
  **real Worker runtime**: `test/harness.ts` (`startServer()`) boots Wrangler's
  test harness with the deployed `wrangler.jsonc` — a local D1, a local R2,
  the built SPA and real HTTP — and a local stand-in for Stripe's API, selected
  by `STRIPE_API_BASE`. They need `frontend/dist` built first.

The same harness drives the Playwright suite in `e2e/` (9 journeys).
`npm run typecheck` (`tsc --noEmit`) is clean, and `npm run lint` (ESLint, flat
config) reports no errors.

## How it runs on the Worker

- **D1 (async SQLite) everywhere.** Every query goes through the helpers in
  `src/db.ts` (`first`, `all`, `run`, `count`, `stmt`). Statements that must
  land together go in one `env.DB.batch([...])` — a batch is atomic — and a
  large write (element autosave, store duplication, a bundle import) is sent as
  consecutive 50-statement batches: each is atomic on its own, and the
  editor's next autosave re-sends the whole floor. Stock adjustments compute
  `resulting_quantity` from the row inside the batch.
- **WebCrypto.** Session HS256 and JWT verification against the Hanko JWKS
  (RS256) and Cloudflare Access (ES256) all run on `crypto.subtle`
  (`src/crypto.ts`).
- **R2 only for media.** `src/storage.ts` puts and gets objects through the
  `MEDIA` binding; magic-byte validation (`detectImage`) and immutable caching
  are preserved, and every operation passes the daily budget counter.
- **First boot** (`src/migrate.ts`) — migrations, a generated-and-persisted
  session secret, and demo seeding run once per fresh database, guarded
  against concurrent cold starts (unique slugs make a racing seed fail
  harmlessly).
- **The edge cache instead of a purge API.** Public store payloads are served
  through `caches.default` for 5 minutes (`src/cache.ts`); every public-data
  mutation calls `touchStore`, which drops that store's cached payload.
- **Address geocoding** goes through OSM Nominatim over `fetch`
  (`src/geocode.ts`) — best-effort, after the store is saved.
- **Rate limiting** is per-isolate (best-effort burst control), not global.
- **Point-in-time recovery is built in.** D1 has Time Travel;
  `wrangler d1 export` gives scheduled dumps if you want file backups.

## Run the SPA against it during development

`npm run dev` serves the built `frontend/dist` at `http://localhost:8787`.
For hot-reloading UI work: `cd frontend && npm run dev` and point the Vite
proxy at the worker port (5173 config proxies `/api`, `/uploads` and `/media`
to `:8787`).
