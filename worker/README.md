# StoreMap on Cloudflare Workers

**StoreMap's only engine.** Hono routes, **D1** (SQLite) for data, an **R2**
bucket for uploaded images, WebCrypto for sessions and token verification, the
**Photo plan** on Stripe, and the built SPA served from the assets CDN — one
deployment, one origin. `frontend/` is the React SPA that talks to it, `e2e/`
the Playwright suite, and the deploy config is the repo-root
[`wrangler.jsonc`](../wrangler.jsonc).

## Deploy

The ordered steps are below; the longer runbook (lock-down, sign-in, the
Photo plan, custom domain) is kept outside this repository. From a checkout:

```bash
npm install --prefix worker && npm install --prefix frontend
cd worker && npm run deploy     # the whole chain, below — then the Worker is live
```

`npm run deploy` is `node scripts/deploy.mjs`, and deploys one release — the
commit in the working tree:

1. **The release** is the full commit sha; a tree with uncommitted changes is
   stamped with the build time instead.
2. **The SPA is built** with the release baked in (`VITE_RELEASE`) and with
   hidden source maps (`VITE_SOURCEMAPS=1`) — a plain `npm run build`, the
   test harness and CI's test jobs emit none.
3. **Source maps are uploaded** when `SENTRY_AUTH_TOKEN` is set: the Worker
   bundle is built locally (`wrangler deploy --dry-run --outdir`) and
   `scripts/upload-sourcemaps.mjs` sends its map and the SPA's to the tracker.
   A failure there warns and goes on. Without the token the step is skipped
   (CI uploads them for `main`).
4. **The maps leave `frontend/dist`**, so the source is never published.
5. **`wrangler deploy`** runs, with the same release defined as
   `__RELEASE__` for `src/errors.ts`.

`npm run deploy -- --dry-run` runs everything above but the deploy itself.
The `ratelimits` bindings need a Wrangler that knows them — `package.json`
pins `^4.40.0`, the version `scripts/deploy.mjs` runs.

**From the dashboard (Workers Builds).** A push to the connected branch is
built from a fresh clone — nothing installed, no `frontend/dist` — by two
commands of the Worker's own (Settings → Build). The default deploy command, a
bare `npx wrangler deploy`, stops on that missing `assets.directory`: nothing
built it. Give the build the same two steps:

| Setting | Value |
|---|---|
| Root directory | *(empty — the repository root, where `wrangler.jsonc` is)* |
| Build command | `npm ci --prefix frontend && npm ci --prefix worker` |
| Deploy command | `cd worker && npm run deploy` |

The deploy command is the chain above, which builds the SPA itself; the build
command only installs. The tracker's variables, to upload its source maps from
here too, go under Build variables and secrets.

**The tracker's variables.** The deploy and CI's "Source maps" step read
`SENTRY_AUTH_TOKEN` (a token allowed to create releases and upload their files:
the `project:releases` scope, or `org:ci`, with `org:read` and `project:read`),
`SENTRY_ORG`, `SENTRY_PROJECT` and `SENTRY_DSN` (only its host is read, to find
the API). `VITE_SENTRY_DSN` is the DSN the SPA reports to: it is baked into
the bundle at build time, so it goes to the build — the environment of
`npm run deploy`, or an env file for the production build committed under
`frontend/` — not to the Worker. CI must be given the very same value, or the
maps it uploaded will not fit the build: with a DSN, without one, and with an
empty one are three different bundles. Deploy from a clean tree: a tree with
uncommitted changes is stamped with the build time, and maps uploaded from CI
do not fit it either.

`wrangler.jsonc` names everything the deployment needs:

- **Worker** `storemap` + the built SPA served from the edge (`frontend/dist`)
  — only `/api/*`, `/uploads/*`, `/media/*`, `/s/*` and the SEO paths invoke
  the Worker; every other path is answered straight from the assets.
- **D1 database** `storemap` — schema migrations apply automatically on first
  request. No manual migration step. `MIGRATIONS` runs to `029`; on item.place
  all 29 are applied. Nothing is seeded: the three example stores (Walmart,
  Home Depot, Convenience Store) are ordinary stores owned by an account.
- **R2 bucket** `storemap-media` — floor-plan images, logos, product photos
  uploaded by owners, and `backups/` (below).
- **Five Rate Limiting bindings** (`ratelimits`) — `RL_API` 300, `RL_SIGNIN`
  60, `RL_SEARCH` 120, `RL_IMAGE` 30, `RL_STRICT` 20 requests a minute per
  address, one binding per budget. Cloudflare keeps the count, so a limit
  holds across the isolates serving a location — it is per location and
  approximate, and the limiters on one binding share its budget. `limit` and
  `period` must equal the `max` and `windowMs` of the limiters using the
  binding (`test/rate-limit.test.ts` checks that they agree); without a
  binding `rateLimit` counts in memory, per isolate.
- **An hourly cron** (`0 * * * *`) — three jobs: re-sync every store connected
  to Shopify, drop expired sign-in sessions, and take a backup when the newest
  is over 20 hours old.

With the CLI the database and the bucket are created once
(`npx wrangler d1 create storemap`, `npx wrangler r2 bucket create
storemap-media`; the database id goes into `wrangler.jsonc`). A one-click
deploy button for other people's own copies is a separate project's business,
and is not wired in this repository.

After the deploy you get a `https://storemap.<your-subdomain>.workers.dev`
URL — open it. On item.place the homepage hero cycles the three example
stores (**View live** opens the shopper viewer, **Edit a copy — free** the
no-account sandbox editor); they are not seeded into a new deployment. To
sign in and publish your own maps, use the sign-in modal (Hanko,
once `HANKO_API_URL` is set). There is no built-in local login.

## The example stores and their photos

The three example stores (`walmart-example`, `home-depot-example`,
`convenience-store-example`) are ordinary stores owned by an account. Nothing
is seeded — a first request only migrates — and neither the stores' specs nor
the scripts that once loaded them are in this repository.

Their product photos are stored **in the database** (the `media` table), not
shipped with the frontend — a Worker can't bundle several MB of images. The
photo files are not in this repository either, and the Worker only serves the
table (`src/media.ts`): `NOT_DUMPED` in `src/backup.ts` says where the one
offline copy is and how it is loaded into a database again. The photos'
credits stay with the project — `credits/ATTRIBUTION.md` and
`credits/ATTRIBUTION-CC.md` (ODbL, CC BY, CC BY-SA).

## Configuration

Everything has a working default; no setup is required to try it:

| Setting | Default | Notes |
|---|---|---|
| `PUBLIC_BASE_URL` | *(unset → request origin)* | canonical origin for share links + printed QR codes; set it to your custom domain when you attach one (a plain var in `wrangler.jsonc`) |
| `SESSION_SECRET` | *(unset → generated + stored in D1)* | used only for a database that has no stored secret yet: one is generated on first boot so sessions survive across isolates; override with `npx wrangler secret put SESSION_SECRET` for strict control |
| `HANKO_API_URL` | *(unset)* | Hanko sign-in (passkeys, email passcodes, social) — the tenant URL from the Hanko console; the token audience is the App URL (= `PUBLIC_BASE_URL` or the request origin), override with `HANKO_APP_URL`. The only built-in way to sign in — there is no local login |
| `STRIPE_SECRET_KEY` / `STRIPE_PHOTO_PRICE_ID` | *(unset)* | the Photo plan, sold as a Stripe subscription. The Price must be $2.00 USD billed monthly — `src/stripe.ts` checks it before the first checkout. Unset → the plan is explained but not sold (`providers.photoPlan.available` is false) |
| `STRIPE_WEBHOOK_SECRET` | *(unset)* | signing secret of the endpoint at `/api/webhooks/stripe`, listening to `invoice.paid` and `customer.subscription.created`, `.updated`, `.deleted`; without it webhook events are refused |
| `CREDENTIALS_KEY` | *(unset → generated in D1)* | seals Shopify access tokens at rest (32 bytes, base64); set it to share one key across deployments |
| `SENTRY_DSN` | *(unset)* | error tracking (`src/errors.ts`): a Sentry or GlitchTip project's DSN. With none, errors are only logged. Nothing in production is sent until the project exists |
| `VITE_SENTRY_DSN` | *(unset)* | the same project's DSN for the SPA (`frontend/src/lib/reporter.ts`) — a build variable, not a Worker secret: it is baked into the bundle when `npm run deploy` builds the site, and CI must build with the same value |
| `SENTRY_AUTH_TOKEN` · `SENTRY_ORG` · `SENTRY_PROJECT` | *(unset)* | source maps for a release: set in the environment of `npm run deploy` and among the repository's variables and secrets for CI. Without the token no maps are uploaded and errors show bundled frame names |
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

`POST /api/auth/plan/portal` (signed in, 20/min) opens Stripe's **Customer
Portal** — change card, see an invoice — for an account on the plan
(`createPortalSession` in `src/stripe.ts`): one Stripe call makes a
short-lived link, and the dialog's **Manage payment** sends the browser there.
It answers 400 when the plan is not for sale, 409 for an account with no
billing history (never through Checkout), and 502 when Stripe refuses — which
it does until the portal is activated in its dashboard (test mode and live
mode are separate; no redeploy is needed). One more switch lives in Stripe's
dashboard too: "Send emails when card payments fail" decides whether Stripe
mails the owner when a renewal fails. As far as this pass knows neither has
been switched for item.place, and the portal link has never run against real
Stripe.

`/plan/confirm` answers by what went wrong when the browser comes back
([how a request is refused](#how-a-request-is-refused)): 400 when the plan is
not for sale or the session id cannot be one, **403** for another account's
checkout, **409** when the payment has not completed yet, and **502** when the
call to Stripe failed — the person gets one plain sentence and Stripe's
wording goes to the log (`PlanError` in `src/stripe.ts` says which is which).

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

## The activity log

`src/audit.ts` keeps `audit_log` (migration `027-audit`): one row per recorded
action — who did what to which store — written only after the action has
succeeded, and best-effort (a log that cannot be written is reported, and the
request goes on). Twelve actions, `AUDIT_ACTIONS`: `member.invite`,
`member.role`, `member.remove`, `member.join`, `store.delete`,
`store.duplicate`, `store.import`, `shopify.connect`, `shopify.disconnect`,
`shopify.sync` (a sync started by hand, never the hourly one), `apikey.create`
and `apikey.revoke` — an API key's entry names its label and prefix, never the
key. The table has no foreign key to `stores`, so a deleted store's history
outlives it. Migration 027 also adds `invited_by` to invitations and members.

`GET /api/stores/:id/audit?limit=&before=` lists a store's log newest first —
`{ entries, more }`, `limit` 1..200 (default 50), `before` the id of the last
entry listed. Managers and owners only: a member below manager gets 403, a
stranger the 404 of a store that does not exist, an anonymous caller 401. The
Team modal in the dashboard shows it ("recent activity", the latest 30) and
who invited each member.

## Circuit breaker

Every R2 read/write passes a daily budget counter in D1
(`R2_DAILY_BUDGET` var, default 25,000 ops/day). Past the budget,
`serveImage` returns a labeled placeholder SVG and uploads return 503 until
the next UTC day — the map itself (D1-backed) keeps working. D1 write cost:
one counter write per R2 op while under budget; once tripped, the isolate
stops re-checking for the rest of the day.

## Backups

`src/backup.ts`. The hourly cron takes a backup when the newest one is over 20
hours old (`BACKUP_EVERY_MS`), so a missed run catches up the next hour.

- **What is written:** one gzipped SQLite script per dump, streamed (gzipped
  as it is read, in 5 MiB parts) to `backups/storemap-<UTC timestamp>.sql.gz`
  in the MEDIA bucket, with a manifest — `takenAt`, each table's row count and
  what was left out — in the object's custom metadata and on the dump's last
  line.
- **What a dump holds:** every table except `media` (the example stores'
  photos — a static set that is not in the dump; `NOT_DUMPED` in `src/backup.ts`
  says where its one offline copy is and how it is loaded again), with indexes,
  triggers and views. `products_fts` is created empty and rebuilt from
  `products`. It REPLACES every table it names,
  so it applies to an empty, a migrated or a populated database. **Treat a dump
  like the database**: it holds `app_settings`, the session secret and the
  Shopify credential key included.
- **Fitting one invocation:** the dump is planned before a row is read, then
  read in at most 40 batches (`DUMP_LIMITS.readBudget`), none heavier than
  8 MiB or 20,000 rows — 3 queries for the schema and the plan, 43 at the
  most, inside the Free plan's 50. A table that does not fit is left out whole
  and named in the manifest; a referenced table is never dumped in part.
- **Retention:** the 14 newest are kept (`KEEP_BACKUPS`), about two weeks.
  Nothing older is deleted unless the new dump was stored whole — any failure
  aborts the upload, so no half-written object is ever listed. A failed backup
  is logged and reported through `src/errors.ts`, and never stops the hour's
  other jobs (it runs last).
- **To see from outside that they run:** `GET /api/health` carries
  `backup: { newest, taken_at, age_hours, kept }` (`backupStatus` in
  `src/backup.ts`) — `newest` is the object's key, `age_hours` its age to a
  tenth of an hour, `kept` how many the bucket holds. It is `null` while the
  bucket holds none, and left out when the bucket cannot be asked.
- **To restore** (operator, by hand — the dump's header says the same):

  ```bash
  npx wrangler r2 object get storemap-media/backups/<key>.sql.gz --remote --file dump.sql.gz
  gunzip dump.sql.gz
  npx wrangler d1 execute storemap --remote --file=dump.sql     # replaces every table it names
  ```

  The key is in the line the Worker logs when it writes a backup
  (`[backup] backups/storemap-….sql.gz — …`).
- **The drill** — a backup nobody has restored is a hope. From `worker/`:
  `node scripts/restore-drill.mjs --file dump.sql.gz`, or
  `--remote --key backups/<key>.sql.gz` for one still in the bucket (one read;
  `--key` is needed because Wrangler cannot list a bucket). The dump goes into
  a throwaway local D1 in a temporary directory; the exit is 0 only if every
  table is at its manifest count and no foreign key dangles. Nothing else is
  touched.
- **Still to do once:** run the drill once on a dump read from the real bucket.
  The dumps hold the database only: uploaded images live in R2 alone, and R2 has
  no bucket versioning, so an image that is deleted has no second copy.

## How a request is refused

Every error answer is `{ error: what happened }`, and every one is made by
`src/http.ts`: a handler returns `badRequest`, `notFound` or `fail`; a guard
throws an `HTTPException`, which `handleError` renders through `fail` too. One
status to a meaning:

| Status | Meaning |
| --- | --- |
| 400 | The request itself is wrong — a field missing or malformed. |
| 401 | Not signed in, or no valid key. |
| 402 | Payment needed (the photo storage is full). |
| 403 | Signed in, and not allowed. |
| 404 | The thing named is not there for this caller — a stranger's is as good as missing, so its existence is not given away. |
| 409 | Refused by a state it is in (already on the plan; not paid yet; a map changed under a cursor). |
| 429 | Too many. |
| 5xx | This side, or a service it depends on, failed: the caller is told to try again, never how it broke. |

So a product a route cannot find is a 404 everywhere — the catalogue, the
stock routes (`/api/stores/:id/stock/adjust|set`) and the key-authenticated
API alike (`/api/v1/stock/*`: a call that names no product at all is a 400 and
is told what to pass).

## Error tracking

`src/errors.ts` reports an error to Sentry or GlitchTip, in
Sentry's event format and with no SDK (what may be sent, and the envelope it
travels in, are the page's too: `shared/report.ts`). Opt-in: with no `SENTRY_DSN` nothing is
sent, and errors are only logged as before. `reportError` never throws and
never holds a request up (`waitUntil`, a 10 s timeout), and sends at most 20
reports a minute per isolate. It is called from `handleError` (the 500
branch — a deliberate `HTTPException` is not news), from both webhook routes
when an event fails mid-processing, and from `scheduled()` before the error
is re-thrown. What is sent: the error, its stack, the request's path and
method and the signed-in account's opaque id — never a body, a cookie, a
query string, an email or an IP address (all stripped wherever they hide in a
string). The release is the commit `npm run deploy` defines as
`__RELEASE__`. The SPA has its twin in `frontend/src/lib/reporter.ts`
(`VITE_SENTRY_DSN`). Source maps: `scripts/upload-sourcemaps.mjs`.

## Verify locally

The local run in full — what a fresh checkout gives you, hot reload, the
`.dev.vars` file and where the local database lives — is in
[DEVELOPMENT.md](../DEVELOPMENT.md) at the repository root.

```bash
# from the repo root (the wrangler.jsonc lives there)
npm install --prefix worker && npm install --prefix frontend
npm run build --prefix frontend                                  # the Worker serves frontend/dist
npm run typecheck --prefix worker && npm run lint --prefix worker && npm test --prefix worker   # 626 tests — see Tests
cd worker && npm run dev            # = wrangler dev --config ../wrangler.jsonc
# first request migrates: open http://localhost:8787
```

## Tests

`npm test` in this directory runs **626 tests in 52 files** (Vitest):

- **561 unit tests in 42 files**, over a D1 double backed by a real in-memory
  SQLite (`test/helpers/d1.ts`) — the Worker's SQL runs exactly as written.
  Crypto and sessions, Hanko and Access token verification, element
  validation, CSV, the photo meter, the Photo plan against a stand-in for
  Stripe's API, Shopify sync and webhooks, bootstrap, the stored demo photos,
  backups (a dump round-trips a database and
  the restore drill), the audit log, error reports, the deploy chain and the
  source-map upload; the search index and the public search, analytics,
  geocoding, store ownership and verification, misplaced-item reports, the
  response cache, and a transfer bundle's export and import, one database into
  another. The routes are tested in process through the real Hono
  app (`test/helpers/api.ts`): who may do what, what each field accepts,
  deleting and duplicating a store, the public search and its limit, the
  public pager and its cursor, the CSV import's report, the cross-site check,
  the transfer bundle.
- **65 integration tests in 10 files** (`test/integration/`) through the
  **real Worker runtime**: `test/harness.ts` (`startServer()`) boots Wrangler's
  test harness with the deployed `wrangler.jsonc` — a local D1, a local R2,
  the built SPA, real HTTP and the declared rate-limit bindings — and a local
  stand-in for Stripe's API, selected by `STRIPE_API_BASE`. They need
  `frontend/dist` built first.

The same harness drives the Playwright suite in `e2e/` (11 journeys).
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
- **First boot** (`src/migrate.ts`) — migrations and a generated-and-persisted
  session secret run once per fresh database, guarded against concurrent cold
  starts. `splitStatements` (exported — the backup and the restore use
  it) splits SQL on `;` with string literals and comments blanked out, so a
  trigger is never cut in two and a `;` inside a value stays data.
- **The edge cache instead of a purge API.** Public store payloads are served
  through `caches.default` for 5 minutes (`src/cache.ts`); a public-data
  mutation calls `touchStore`, which drops that store's cached payload — most
  of them do: adding, moving or deleting a pin, the CSV import, the v1 API
  and the transfer import do not yet, so a shopper can see those up to 5
  minutes late. A store too big for one payload pages its items
  (`GET /api/public/stores/:slug/products?cursor=&limit=`,
  `INLINE_PRODUCT_CAP` 2000 in `src/routes/public.ts`), and those pages are
  cached apart from the map, for 60 s — a Worker can only delete from the
  cache by exact address, and each cursor is an address of its own. So a
  cursor carries the store's `updated_at`: a page asked for after an edit
  answers 409 (`stale: true`, `no-store`) and the viewer reloads the map.
- **Bulk writes.** `importCsvRows` (`src/stock.ts`) plays a whole CSV import
  out in a handful of D1 batches instead of six round trips a row
  (`IMPORT_BATCH_STATEMENTS` 560), and `GET /api/stores/:id/catalog.csv`
  streams 5,000 rows a page. The v1 API's two lists page too
  (`limit` up to 2000, `cursor`).
- **Address geocoding** goes through OSM Nominatim over `fetch`
  (`src/geocode.ts`) — best-effort, after the store is saved.
- **Rate limiting** is on Cloudflare's Rate Limiting bindings (`ratelimits`
  in `wrangler.jsonc`, one per budget): the count is the platform's, kept per
  location, so a limit holds across isolates — approximate, and shared by
  every limiter on the same binding. Without a binding it falls back to a
  per-isolate counter (`rateLimit` in `src/http.ts`).
- **Cross-site requests are refused.** `csrfGuard` (`src/http.ts`) stands in
  front of every mutating `/api` route that can carry the session cookie:
  `Sec-Fetch-Site: cross-site` is a 403 whatever else the request says, and
  so is an `Origin` that is neither the request's own origin nor
  `PUBLIC_BASE_URL` — unless the browser says `same-origin` (a proxy in
  front). `/api/webhooks/*` (verified by signature) and `/api/v1/*` (an API
  key) are exempt. A request carrying neither header is not a browser and
  passes.
- **D1's limits shape the code.** 50 queries per invocation on the Free plan
  (1,000 on Paid) and a batch is one of them; 30 s for a batch; 100 KB per
  statement; 50 MB per result; five terms in a compound `SELECT`; 100 bound
  values a statement (hence `json_each`). Every paged, batched and streamed
  path above is sized by them.
- **Backups are the cron's own job** (`src/backup.ts`, above); D1's Time
  Travel remains the point-in-time restore.

## Limits

| Where | Limit | What the code does about it |
|---|---|---|
| D1 queries | 50 an invocation (Free), 1,000 (Paid); a batch counts as one | the backup plan (3 + at most 40), the CSV import (batches of 560 statements), the streamed export (pages of 5,000 rows) |
| D1 statement | 100 KB; 100 bound values; 2 MB to one bound string | oversized values are written in pieces (`CHUNK_BYTES` 48,000; `INSERT_BYTES` 96,000); lookups go through `json_each` |
| D1 result | 50 MB | no read brings back a whole catalogue: a backup batch is ≤ 8 MiB, a page ≤ 200 items |
| Worker | 128 MB of memory | the backup is streamed through `CompressionStream` to a multipart upload, a page at a time in memory |
| R2 | a multipart part from 5 MiB; custom metadata ≤ 8,192 bytes | parts are cut to exactly 5 MiB; the manifest is about 400 bytes today and is not checked against the cap |
| Edge cache | a page per address; 60 s for item pages, 300 s for the map | the cursor's version rule (409 on a stale one) |

## Run the SPA against it during development

`npm run dev` serves the built `frontend/dist` at `http://localhost:8787`.
For hot-reloading UI work: `cd frontend && npm run dev` and point the Vite
proxy at the worker port (5173 config proxies `/api`, `/uploads` and `/media`
to `:8787`) — and work on :5173, where the offline service worker does not
run. The whole setup is in [DEVELOPMENT.md](../DEVELOPMENT.md).
