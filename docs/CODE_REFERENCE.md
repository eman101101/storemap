# StoreMap — Code Reference

**Function-level documentation of the Worker, file by file, and of the
frontend's core files.** Companion to
[ARCHITECTURE.md](ARCHITECTURE.md) (concepts & design) — this file is the map of
what each module exports, exactly what it does, and the invariants it maintains.
Read this alongside the source; every claim here is grounded in the code.

```
worker/              the only engine — a Cloudflare Worker (Hono + D1 + R2)
frontend/            React 19 + TypeScript + Vite
e2e/                 Playwright journeys over the real Worker
```

Part I paths are relative to `worker/`, Part II paths to `frontend/`.

---

# Part I — The Worker (`worker/`)

## `src/index.ts` — entry point

| export | behavior |
|---|---|
| `default.fetch` | sends `/api`, `/uploads`, `/media`, `/sitemap.xml` and `/robots.txt` through the Hono app — and `/s/*` too, because the share pages need the app's context helpers; everything else goes to `env.ASSETS` (the same split as `run_worker_first` in the root `wrangler.jsonc`) |
| `default.scheduled` | the hourly cron: the same first-boot bootstrap a request gets (with no demo seeding), then `hourlyJobs`; an error that escapes is reported to the tracker and re-thrown |
| `hourlyJobs` (internal) | three jobs, in order: re-syncs every Shopify-connected store — one store failing is written to that store's `last_error` and does not stop the others — then `pruneSessions`, then a backup when the newest is over 20 hours old or there is none (`newestBackup`, `writeBackup`). The backup runs last and never throws: a failure is logged and reported, and the next hour tries again |

Middleware, in order: (1) `makeConfig(c.env, origin)` + `bootstrap()` set
`c.set('config')` for every request; (2) security headers on the way out
(`nosniff`, strict referrer policy, `X-Frame-Options: DENY`, a
Permissions-Policy that allows only geolocation) and `Cache-Control: no-store`
for `/api` responses that set none of their own; (3) `csrfGuard` for all of
`/api/*` — ahead of any database round trip; (4) `attachUser` for all of
`/api/*`; (5) `GET /api/health` — `{ ok, service, runtime, time }` and, when
the bucket can be asked, `backup: { newest, taken_at, age_hours, kept }`
(`backupStatus`, `src/backup.ts`): `null` while the bucket holds no backup,
and left out when the bucket cannot be asked. Then the routers — `/api/auth`,
`/api/stores` (stores, then stock, CSV and the store features on the same
prefix), `/api/floors`, `/api/public`, `/api/v1`, `/api/webhooks`, the
catalogue and the team routers at `/api` (the team router holds the audit
route), `/api/uploads` — and a JSON 404 for the rest of `/api`. Last come
`/uploads/:name` (R2), `/media/:name` and `/media/gen/:name` (the stored demo
photos), `/sitemap.xml`, `/robots.txt` and `/s/*`.
`keepAlive(c, pending)` hands a side-effect to `ctx.waitUntil` and tolerates
having no execution context (the unit tests).

Conventions the handlers follow (Hono's own, not hand-rolled): the app is
`new Hono<AppEnv>()`, so `c.env` is typed. A loader — `ownedStore`,
`ownedFloor`, `ownedRow`, `floorOf(rank)`, `featureStore`, `storeOf`,
`memberOf(rank)`, `productOf` — **throws** the 401 / 403 / 404 as an
`HTTPException` and returns the row; no handler unwraps a `Response`.
`app.onError(handleError)` makes those JSON. The loaders sit on individual
routes, never on a router-wide `use`. Cookies go through `hono/cookie`. Every
open or expensive route carries a limiter made by `rateLimit` (`src/http.ts`),
backed by one of the five Rate Limiting bindings of `wrangler.jsonc`.

## `src/config.ts`

| export | behavior |
|---|---|
| `Env` | the bindings (`DB`, `MEDIA`, `ASSETS`), the five optional Rate Limiting bindings (`RL_API`, `RL_SIGNIN`, `RL_SEARCH`, `RL_IMAGE`, `RL_STRICT` — optional so the unit tests can build an `Env` by hand), and every var the Worker reads: `PUBLIC_BASE_URL`, `SESSION_SECRET`, `HANKO_API_URL`, `HANKO_APP_URL`, `SEED_DEMO`, `STRIPE_SECRET_KEY`, `STRIPE_PHOTO_PRICE_ID`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_API_BASE` (tests only), `CREDENTIALS_KEY`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `R2_DAILY_BUDGET`, `MAX_UPLOAD_BYTES`, `SENTRY_DSN` |
| `Config` / `AppEnv` / `AuthedEnv` / `StoreEnv` | the per-request config, and the Hono generics that type it: `AppEnv` (`Bindings: Env`; `Variables: config, user…`), `AuthedEnv` (a request that passed `requireAuth`, so `c.get('user')` is set) and `StoreEnv` (one that passed a store loader) |
| `makeConfig(env, origin)` | `sessionDays` 30; `publicBaseUrl` = the var or the request origin, trailing slashes stripped; `maxUploadBytes` (10 MB); `seedDemo` = `SEED_DEMO` is not `"false"`; `hanko.{apiUrl, appUrl}` (`appUrl` falls back to `PUBLIC_BASE_URL`, then the origin); `stripe.enabled` = the secret key **and** the Price id are both set |
| `providersConfigured(config)` | what the browser needs to know: `{ hanko, hankoApiUrl, photoPlan: { available, priceCents, gb } }` |
| `PHOTO_PLAN` | the plan as advertised — `StoreMap Photos`, 200 cents, USD, 10 GB, every month. The Stripe Price it is sold by must match it (see `verifyPlanPrice`) |

`isProd` is always true: Workers run production always, and dev gates are
explicit.

## `src/db.ts`

| export | behavior |
|---|---|
| `D1Row` | the loose row type every query returns |
| `first(env, sql, ...params)` | one row, or null |
| `all(env, sql, ...params)` | every row |
| `run(env, sql, ...params)` | a statement with no result set |
| `runMeta(env, sql, ...params)` | the same, returning D1's `meta` (`changes`, `duration`) — what tells an `INSERT … ON CONFLICT DO NOTHING` whether it wrote a row |
| `count(env, sql, ...params)` | the first numeric column of the first row |
| `stmt(env, sql, ...params)` | a prepared, bound statement — what goes into `env.DB.batch([...])` |

## `src/migrate.ts`

| export | behavior |
|---|---|
| `migrate(env)` | creates the `migrations` ledger if needed and applies every `MIGRATIONS` entry not yet recorded. A plain entry runs statement by statement, and the guard is per statement: one that another cold start already applied (`duplicate column` / `already exists` / `unique constraint`) is skipped and the statements after it still run — left inside one try, they would have been abandoned for good, since the migration is recorded as applied below. Any other error fails the run and leaves that migration unrecorded, to run again. An entry flagged `batch` (011, 017, 018 — table rebuilds that need `PRAGMA foreign_keys=OFF` to hold across statements) runs as one D1 batch: whole, or not at all. The ledger insert is `INSERT OR IGNORE` |
| `bootstrap(env, seedDemo, keepAlive?)` | once per isolate: `migrate`, the session secret, then — if `seedDemo` — `seedDemoMaps`. Resolves with the session secret. Requests that arrive while it runs share the one run: the request that started it hands the promise to `keepAlive`, a waiter gives up on an abandoned run after 10 s (`FOLLOW_MS`) and starts its own, and a failure is never memoised — the isolate heals instead of failing every request for the rest of its life |

`MIGRATIONS` (name → what it adds): `001_initial_schema` (users, stores,
floors, map_elements, categories, products, product_locations),
`002_stock_tracking_and_integrations` (store_api_keys, stock_levels,
stock_movements), `003-floor-snapshots` (`floor_snapshots` +
`idx_snapshots_floor`), `004-store-geo-views` (lat, lng, views),
`005-store-plan`, `006-app-settings`, `007-r2-budget`,
`008-product-search-fts` (`products_fts` + rowid triggers),
`009-store-members` (`store_members`, `invitations`), `010-unique-store-sku`
(partial unique index on store + sku), `011-auth-email-facebook` (the provider
CHECK widened; `login_tokens`), `012-product-image-crop`,
`013-user-photo-credits`, `014-user-photo-storage` (`photo_bytes_used`,
`photo_bytes_quota`), `015-media-table`, `016-bulk-catalog-index`,
`017-layout-role` (the Layout role), `018-hanko-provider`, `019-search-events`,
`020-item-reports`, `021-store-directory`, `022-store-kind`, `023-shopify`
(`integrations`, `products.external_id`, `webhook_events`),
`024-product-photo-ledger` (`image_bytes`, `image_paid_by`),
`025-user-photo-plan`, `026-sessions`, `027-audit` (`audit_log` with two
indexes, and `invited_by` on `store_members` and `invitations`),
`028-catalog-order` (`idx_products_store_name` on store, name ignoring case,
id), `029-shopify-inventory-item` (`products.inventory_item_id` and its index
— reserved for the resumable Shopify sync; no code writes it yet).

`splitStatements(sql)` splits SQL into statements on `;`, while its `BEGIN` /
`END` keywords are unbalanced, so triggers are never cut in two. It is exported
— the backup's restore and the restore drill split a dump with it — and it
reads those decisions off a copy of the text with string literals and comments
blanked out: a dump carries user text, and a `;`, a quote or the word `BEGIN`
inside a value is data, not syntax. A piece that holds nothing but comments is
not a statement (D1 refuses to run one).
`resolveSessionSecret` (internal) returns the stored `app_settings.session_secret`
when there is one, else `SESSION_SECRET`, else a fresh `randomToken(48)` stored
once.

## `src/http.ts`

| export | behavior |
|---|---|
| `json(c, status, body)` | the single JSON egress |
| `jsonBody(c)` | the request body as an object — the empty object for anything that is not one |
| `badRequest` / `notFound` | 400 / 404 helpers (`{ error: message }`) |
| `handleError(err, c)` | what `app.onError` is given: an `HTTPException` keeps its status and message, any other error is a logged 500 — both as JSON `{ error }`, never a text stack. The 500 branch also calls `reportError` (`src/errors.ts`): a fault is news, a refusal is not |
| `csrfGuard` | Hono middleware for `/api/*`, mounted ahead of `attachUser`: a POST, PUT, PATCH or DELETE under `/api/` that a browser says is cross-site (`Sec-Fetch-Site: cross-site`) is refused whatever else it says; an `Origin` that is neither the request's own origin nor `PUBLIC_BASE_URL` is refused unless the browser says `same-origin` (a proxy in front). 403 `{ error: 'Cross-site request refused' }`. `/api/webhooks/*` and `/api/v1/*` are exempt; a request with neither header is not a browser and passes; GET is never checked |
| `slugify(text)` | lowercase, NFKD, non-letter/number runs to `-`, trimmed, ≤ 48 chars, fallback `store` |
| `rateLimit({ binding, max, windowMs = 60_000 })` | Hono middleware: a limiter by client address (`cf-connecting-ip`, then the first `x-forwarded-for`, then `unknown`). With the binding named — a Rate Limiting binding of `wrangler.jsonc`, read off the env at request time — the count is Cloudflare's (`limiter.limit({ key })`): 429 + `Retry-After` when it refuses, and a binding that throws is a 500, not a free pass. Without one (the unit tests, an older config) a fixed window in a Map **per isolate** — best-effort burst control, not a global quota. `max` and `windowMs` are what that fallback counts by, so they must equal the binding's own `limit` and `period` (`test/rate-limit.test.ts` checks that they agree) |

The limiters, each with its binding: `RL_API` 300 a minute (the v1 API),
`RL_SIGNIN` 60 (`POST /api/auth/hanko`), `RL_SEARCH` 120 (the public search and
the search beacon), `RL_IMAGE` 30 (product image and crop uploads, the
geocoder), `RL_STRICT` 20 (the Photo plan routes, uploads, reports). Limiters on
one binding share its budget.

There is no cookies.ts any more: `getCookie`, `setCookie` and `deleteCookie`
from `hono/cookie` do it, with the same attributes the hand-rolled helpers set
(`Path=/; SameSite=Lax; HttpOnly; Secure`).

## `src/util.ts`

| export | behavior |
|---|---|
| `utf8` / `fromUtf8` / `toB64Url` / `fromB64Url` / `toHex` | byte and string helpers shared by the crypto and route layers |
| `sha256Hex(input)` | SHA-256 hex over a string or bytes — API keys and invitation tokens are stored as this |
| `randomToken(bytes=24)` | base64url CSPRNG string |
| `newId()` | `crypto.randomUUID()` — every row id |
| `timingSafeEqual(a, b)` | constant-time comparison; false on a length mismatch |

## `src/crypto.ts`

| export | behavior |
|---|---|
| `decodeJwt(token)` | splits/decodes header.payload.signature; throws on malformed |
| `signHs256(payload, secret)` / `verifyHs256(token, secret)` | sessions: HMAC-SHA256 over WebCrypto; verification re-signs and compares in constant time |
| `Jwk` | one of a provider's published keys: a `JsonWebKey` with its `kid` |
| `fetchJwks(jwksUrl)` | JWKS fetch with a 1 h per-isolate cache and a 10 s timeout |
| `verifyEs256WithKeys(token, keys, {issuer, audience, nonce})` | an ES256 JWT against a concrete key set — what Cloudflare Access tokens go through. The key is the one the header's `kid` names; only a header with no `kid` at all falls back to the set's first key |
| `verifyEs256(token, {jwksUrl, …})` | the same against a JWKS endpoint: a token naming a `kid` the cached set has not seen asks the provider again, past the cache — at most once every 30 s per endpoint (`JWKS_REFETCH_MIN_INTERVAL_MS`), so a made-up `kid` cannot drive fetches — which is how a key rotation gets through without an hour of failed sign-ins |
| `verifyOidcToken(token, {jwksUrl, issuer, audience, nonce, issuerOptional})` | the external-token gate: ES256 or RS256 (the token's own `alg` picks the check), signature via JWKS, issuer (a value or a list; with `issuerOptional` a token with no `iss` passes — Hanko Cloud omits it unless configured), audience (any of a list — the App URL and its bare host: Hanko puts the WebAuthn RP ID in `aud`), `exp` (60 s clock skew), optional `nonce` |

## `src/session.ts`

| export | behavior |
|---|---|
| `issueSessionToken(env, secret, userId, days=30)` | one sign-in = one row: inserts `sessions(id, user_id, created_at, expires_at)` with a fresh `sid`, then returns an HS256 JWT `{ sub, sid, iat, exp }` |
| `issueSession(c, env, userId)` | the same, plus the `st_session` cookie (Max-Age = the session's life) |
| `endSession(c, env, everywhere=false)` | deletes the row behind this request's cookie — or every row of the user with `everywhere` |
| `pruneSessions(env)` | the hourly job: `DELETE FROM sessions WHERE expires_at < now` |
| `clearSession(c)` | expires the cookie (logout always does this too) |
| `currentUser(c, env)` | verifies the cookie, then **joins `sessions` to `users` on the `sid`**: no row, or an expired one, means anonymous. Falls through to Cloudflare Access (`userFromAccess`) |
| `attachUser` / `requireAuth` | the auth middleware: `attachUser` sets `c.get('user')` for every `/api` request; `requireAuth` **throws** a 401 `HTTPException` when there is none (the app's `onError` answers it) and otherwise narrows the context to `AuthedEnv` |
| `upsertUser({provider, sub, email, name, avatarUrl})` | identity merge policy: the same `(provider, provider_sub)` updates the profile; **the same email via a new provider links into the existing user** (one human, one account); otherwise insert |

`UserRow` carries the photo meter (`photo_bytes_used`, `photo_bytes_quota`) and
the plan (`photo_plan_active`, `photo_plan_renews_at`, `photo_plan_cancel_at`,
`stripe_customer_id`, `stripe_subscription_id`).

## `src/access.ts` — Cloudflare Access (optional)

| export | behavior |
|---|---|
| `accessConfigured(env)` | `ACCESS_TEAM_DOMAIN` is set |
| `verifyAccessToken(c, env)` | the `Cf-Access-Jwt-Assertion` header, verified (ES256) against the team's public certs (`https://<team>/cdn-cgi/access/certs`) with issuer and — when `ACCESS_AUD` is set — audience validation; null without a token |
| `userFromAccess(c, env)` | maps the verified email to a user (lazily through `upsertUser`, provider `dev`); null without a token |

## `src/ownership.ts` — the role gates

| export | behavior |
|---|---|
| `ownedStore(c, env, storeId, min='stock')` | loads the store, resolves the caller's role (`roleForStore`), and returns the row — or **throws the 404 itself** (an `HTTPException`; the app's `onError` answers it) — not 403, no existence leak — when the role falls short. `min` is a rank (`roleAtLeast`) or a capability function |
| `ownedFloor(c, env, floorId, min='stock')` | floor → store → the same check; returns the floor row |
| `ownedRow(c, env, sql, id, what)` | a row that belongs to a store — a category, a product, a pin — for a caller with edit access on that store: `sql` selects it by id together with its `store_id`; no row, or no right on its store, throws the 404 (`<what> not found`) |
| `catalogCap` | the catalogue's gate as a power, not a rank: everyone but Layout (owner, manager, stock) |
| `touchStore(c, env, storeId)` | bumps `stores.updated_at` **and drops the store's edge-cached public payload** (`purgeStoreCache`) — the choke-point most public-data mutations call. Not all: the pin routes (`POST /products/:id/locations`, `DELETE /locations/:id`), the CSV import, the v1 API and the transfer import do not, so a shopper can see those up to 5 minutes late |

## `src/errors.ts` — error reports

Sentry's envelope format, written by hand; `SENTRY_DSN` names the project
(Sentry or GlitchTip). Opt-in: with no DSN nothing is sent. The release is the
commit `npm run deploy` defines as `__RELEASE__` (`dev` where nothing does).

| export | behavior |
|---|---|
| `reportError(err, context, env, ctx?)` | never throws and never holds a request up: the report goes to `ctx.waitUntil` with a 10 s timeout, and a failure to send is one line in the log. At most 20 reports a minute per isolate (the 21st is dropped, with one line saying so). `context` is `{ request?, tags?, transaction? }` — a Hono context (its path, method, content type and route are all that is read), or a transaction name where there is no request (the cron) |
| `executionCtxOf(c)` | the context's `executionCtx`, or undefined where the getter throws (the unit tests) |
| `__resetReportBudgetForTests()` | a fresh flood budget |

What an event holds: the error's type, message (cut at a word boundary past
8,192 characters) and up to 100 parsed frames, oldest first; the request's path
and method; short tags; the signed-in account's opaque id; the release. What it
never holds: a body, a cookie, a session token, a query string, or any header
but content-type. `redacted` strips emails (`[email]`), IPv4 and IPv6
addresses (`[ip]`) and query strings from every string in the event, and the
path's invitation token becomes `[token]`. Called from `handleError`, the two
webhook routes and `scheduled()`.

## `src/members.ts` — teams

| export | behavior |
|---|---|
| `ROLES` / `INVITE_ROLES` | the ladder `viewer 0 · stock 1 · layout 2 · manager 3 · owner 4`; the roles an invitation can carry (`manager`, `layout`, `stock`, `viewer`) |
| `roleAtLeast(role, min)` / `canEditMap` / `canEditCatalog` | the rank comparison, and the two write powers checked by name (Layout has the map, Stock the catalogue, Manager and Owner both) |
| `roleForStore(env, userId, storeId)` | a `store_members` row, else `owner` through `stores.owner_id`, else null |
| `memberStore(c, env, storeId, min)` | the membership-aware gate: `{ store, role }`, or a thrown 404 |
| `storesForUser(env, userId)` | every store the user owns or is a member of |
| `listMembers(env, storeId)` | the implicit owner plus the explicit rows, with user info — and each member's `invited_by` and `invited_by_name` (the owner and a member from before the log existed carry none) |
| `createInvitation(env, storeId, email, role, invitedBy = '', ttlHours=48)` | a `randomToken(24)`; only its SHA-256 is stored; `invited_by` records who sent it |
| `findInvitation(env, token)` | a live invitation by raw token; null when missing, expired or used |
| `acceptInvitation(env, token, user)` | the signed-in email must be the invited one; an owner cannot join their own store as a member; upserts the membership (the invitation's `invited_by` is copied onto the member, and an inviter a member already has is never swapped for an empty one) and burns the token. Returns a result, not a Response: `{ storeId, role }`, or `{ error, status }` for the route to answer with |

## `src/audit.ts` — the activity log

`AUDIT_ACTIONS` is the closed list of twelve: `member.invite`, `member.role`,
`member.remove`, `member.join`, `store.delete`, `store.duplicate`,
`store.import`, `shopify.connect`, `shopify.disconnect`, `shopify.sync`,
`apikey.create`, `apikey.revoke` — the frontend's list (`frontend/src/types.ts`)
knows the same names. The table has no foreign key to `stores`, so a deleted
store's entries outlive it.

| export | behavior |
|---|---|
| `storeLabel(store)` | `Name (slug)` — how the `store.*` entries name a store |
| `recordAudit(env, { storeId, actorId, action, target?, detail? })` | one row into `audit_log`. Called only after the action has succeeded. Never throws: a write that fails is one line in the log, and the request goes on. `target` is cut at 200 characters, `detail` at 500 |
| `REMOVED_ACCOUNT` | `a removed account` — the name an actor keeps once their user row is gone |
| `listAudit(env, storeId, { limit = 50, before? })` | one page, newest first, as `{ entries, more }` — `limit` 1..200, one row past the page saying whether another waits. Ordered by `(created_at, rowid)`, since `created_at` is whole seconds; `before` is the id of the last entry already listed, and a cursor naming no entry of the store has nothing after it. Each entry: `id, action, actor_id, actor_name, actor_email, target, target_name, detail, created_at` — `target_name` only for the three member actions |

## `src/backup.ts` — the hourly backup

The Worker dumps its own database to R2 on the hourly cron (ARCHITECTURE §4.11).
Constants: `DUMP_LIMITS` (`readBudget` 40 read batches, `batchBytes` 8 MiB),
`BACKUP_EVERY_MS` (20 hours), `KEEP_BACKUPS` (14); internally, at most 20,000
rows or 30 statements to a read batch, `INSERT` statements packed under 96,000
bytes, a value split in pieces of 48,000, and R2 parts of exactly 5 MiB.

| export | behavior |
|---|---|
| `BackupManifest` | `{ takenAt, counts, skipped }` — when the dump began, the rows it recreates per table, and the rows per table it does not hold and why |
| `planBackup(env, limits = DUMP_LIMITS)` | reads the schema (one query, then each table's columns and foreign keys side by side) and counts every table in one batch — so the dump is planned before a row is read. A rowid table is read as pages of a stretch of about `batchBytes`; a table other tables point at gets all of its pages or none; what does not fit the budget is left out and named in `skipped` |
| `dumpChunks(env, plan?)` | the dump as an async generator of text: a header saying what it replaces, `DROP TABLE IF EXISTS` in reverse dependency order, the `CREATE`s, the rows as packed `INSERT`s (rowids included), then indexes, triggers and views, a rebuilt `products_fts`, and the manifest as the last line (`-- storemap-backup {…}`). Throws, and nothing is written, if a table changed under the read |
| `exportDatabase(env, limits?)` | the whole dump as one string — for a small database, a test, a file to restore by hand |
| `applyDump(env, sql)` | applies a dump to a database (a test's or the drill's — never the cron's): `splitStatements`, then batches of up to 100 statements / 1 MB, each one transaction and each opened with `PRAGMA defer_foreign_keys = true`. It replaces what the dump names |
| `verifyRestore(env, manifest)` | the tables whose row count is not the manifest's — empty is exact |
| `gzip(sql)` | a string gzipped in memory (a test's; the cron streams instead) |
| `writeBackup(env)` | dump, gzip and store as **one** object — `backups/storemap-<ISO timestamp>.sql.gz` in `MEDIA`, the manifest in its custom metadata — streamed through `CompressionStream` into a multipart upload. Then `pruneBackups`. Nothing older is deleted unless this dump was stored whole: any failure aborts the upload. Returns `{ key, manifest, bytes, parts, ms, pruned }` |
| `newestBackup(env)` | the newest backup by the stamp in its key, or null — what the cron asks |
| `backupStatus(env)` | what `/api/health` says: `{ newest, taken_at, age_hours, kept }` (`age_hours` to a tenth), or `null` when the bucket holds none |
| `pruneBackups(env, keep = KEEP_BACKUPS)` | deletes all but the newest `keep`; only keys the backup itself names are touched. Returns what it deleted |

## `src/photos.ts` — the photo meter

Constants: `MB_BYTES`, `FREE_PHOTO_BYTES` (200 MB), `PLAN_PHOTO_BYTES` (10 GB).
Type `PhotoMeter` = `{ used, quota, remaining, planActive }`.

| export | behavior |
|---|---|
| `photoMeter(env, userId)` | reads the account's two counters |
| `chargePhoto(env, userId, bytes)` | `photo_bytes_used += bytes` (unconditional — used to put a charge back) |
| `chargePhotoIfWithinQuota(env, userId, bytes)` | **one conditional UPDATE** — `… WHERE photo_bytes_used + ? <= photo_bytes_quota`; true when charged, false when it would not fit. Two uploads racing at the limit cannot both get past it |
| `refundPhoto(env, userId, bytes)` | `photo_bytes_used = MAX(0, used − bytes)` |
| `releaseProductPhoto(env, product)` | gives a product's original its space back **and clears its ledger entry in one step** (`image_bytes = 0, image_paid_by = ''`), so a photo can be released twice without being refunded twice |
| `releaseStorePhotos(env, storeId)` | the same for every product of a store being deleted, each to the account that paid |
| `setPlanQuota(env, userId, planActive)` | on: `MAX(quota, 10 GB)` — never lowers a quota; off: back to 200 MB. Nothing is deleted either way |

## `src/stripe.ts` — the Photo plan

No SDK: plain `fetch` against `STRIPE_API_BASE` (default `https://api.stripe.com/v1`)
and WebCrypto HMAC-SHA256.

| export | behavior |
|---|---|
| `safeReturnPath(raw)` | the path Stripe sends the browser back to: must start with `/` (never `//`), query and hash dropped, else `/dashboard` — no open redirects |
| `verifyStripeSignature(rawBody, header, secret, nowSec?)` | the `Stripe-Signature` scheme: `t=` timestamp within 300 s, `v1=` HMAC-SHA256 over `t.raw_body`, any matching signature (rotation), compared in constant time |
| `verifyPlanPrice(env, fetchImpl?)` | reads the Price `STRIPE_PHOTO_PRICE_ID` from Stripe **once per isolate** and throws unless it is active, `unit_amount` 200, `currency` `usd` and `recurring.interval` `month` — a mistyped id can never sell the wrong thing. A failed check is not cached, so fixing the Price takes effect without a redeploy |
| `planStatus(user)` | `{ active, renews_at, cancel_at, gb, price_cents }` as the API reports it |
| `activatePlan(env, {userId, customerId?, subscriptionId?, renewsAt?, cancelAt?})` | sets the plan on: the customer and subscription ids when given, the paid-through date (**only forward** — `renewsAt` must be later than the stored one, or the plan was off), the cancellation date when given, and the 10 GB quota |
| `deactivatePlan(env, userId)` | the plan off, the subscription id and both dates cleared, the quota back to 200 MB |
| `createPlanCheckout(env, publicBaseUrl, {user, returnPath, fetchImpl?})` | a Checkout Session in `mode=subscription` for the plan's Price, the account's id in `client_reference_id` and the metadata, the Stripe customer reused when the account has one (else its email), success/cancel URLs on `safeReturnPath(returnPath)` |
| `confirmPlanCheckout(env, userId, sessionId, fetchImpl?)` | re-reads the session with Stripe: it must belong to this account (`metadata.user_id` or `client_reference_id`), be a subscription, and be paid (`payment_status` paid or no_payment_required); then reads the subscription for its dates and calls `activatePlan`. Safe to call more than once |
| `setPlanCancellation(env, user, cancel, fetchImpl?)` | flips `cancel_at_period_end` on the subscription in Stripe and records the returned `cancel_at` |
| `createPortalSession(env, publicBaseUrl, {user, returnPath, fetchImpl?})` | a Stripe Customer Portal session for the account's customer: `POST /v1/billing_portal/sessions` with the customer and a `return_url` on `safeReturnPath`. Refuses an account with no `stripe_customer_id`, and a link that is not `https` |
| `handleStripeWebhookEvent(env, event)` | `invoice.paid` → `activatePlan` (renews, moving the date forward); `customer.subscription.created` and `.updated` → activate while Stripe's status is `active`, `trialing` or `past_due` (it is still retrying), deactivate on `canceled`; `customer.subscription.deleted` → deactivate. An event for a subscription of nobody is `{ handled: false }`; anything else is ignored |

Every write is idempotent — it sets the same end state however many times it
runs — so a replayed or concurrent webhook needs no dedupe.

## `src/storage.ts` — media on R2 and the daily budget

| export | behavior |
|---|---|
| `detectImage(buf)` | what a buffer really is, read from its first bytes: `{ type, ext }` for a real PNG, JPEG or WebP, else null. **The one gate every stored image passes** — product uploads and bundle imports both go through it |
| `defaultR2Budget()` / `budgetExceeded(used, budget)` | 25,000 operations; `used > budget` |
| `r2BudgetOk(env)` | counts one R2 op against today's `r2_budget` row (one atomic `INSERT … ON CONFLICT … RETURNING`), prunes old rows on the first op of a day, and once tripped remembers the day in-isolate so a flood stops burning D1 writes |
| `mediaPlaceholder()` | the labelled "Image paused" SVG served in place of images while the breaker is tripped |
| `saveImage(env, buf, ext)` | through `r2BudgetOk`, then `MEDIA.put('uploads/<uuid><ext>')`; throws `R2_DAILY_BUDGET_REACHED` past the budget. Returns `/uploads/<name>` |
| `deleteImage(env, url)` | best-effort delete of a replaced or orphaned object; only `/uploads/…` URLs this app stored itself, name gauntleted, never throws |
| `serveImage(env, name)` | name gauntleted (`[A-Za-z0-9._-]+`), budget-checked, `Cache-Control: public, max-age=31536000, immutable`; null on a miss (the caller sends 404) |

## `src/media.ts` — the demo photos, stored in D1

| export | behavior |
|---|---|
| `MEDIA_URL` / `isMediaFile(file)` | `/media/`; whether a name is one of the stored set (lowercase letters, digits, hyphens, an image extension, optional `gen/`) |
| `demoPhotoUrl(url)` | a url of the demo photo set — `/media/…` or the older `/demo-products/…` — or null |
| `serveMedia(env, file, ifNoneMatch?)` | the row's bytes with `Cache-Control: public, max-age=86400` and an ETag (304 on a match); logs `[media] no stored photos …` once per isolate when the table is empty. Served straight from D1, so demo photos never touch the media budget |
| `mimeOf(file)` | content type by extension |

## `src/cache.ts` — the edge cache

| export | behavior |
|---|---|
| `cachedJson(c, path, build, ttlSeconds = 300)` | serves a public payload through `caches.default`: a hit answers with `X-Cache: HIT` and never runs `build`; a miss is built, stored for `ttlSeconds` (`public, max-age=0, s-maxage=<ttl>`) and returned with `X-Cache: MISS`. Only 200s are cached. The map uses the default of 300; the item pages pass 60 under an address of their own (ARCHITECTURE §4.2) |
| `purgeStoreCache(c, env, storeId)` | looks the slug up and calls `purgeStoreSlug`; best-effort |
| `purgeStoreSlug(c, slug)` | `caches.default.delete` of `/api/public/stores/<slug>` under the request origin **and** `PUBLIC_BASE_URL` (cache keys are exact URLs); usable after the store row is gone. It is the map's address alone — a Worker deletes by exact address, so the item pages cannot be purged |

## `src/transfer.ts` — store bundles

| export | behavior |
|---|---|
| `EXPORT_FORMAT` | `storemap.export/1` |
| `TransferError` | a bundle the account cannot import; `status` 400, or 402 when it needs more photo storage |
| `buildExportBundle(env, store, withMedia=true)` | one JSON document: the store's profile (with its `kind`), floors, categories, products, elements, pins and stock levels — each row referred to by index — with every internal image read from R2 (`uploads/<name>`) and embedded base64. A pin travels as `{ product, floor, x, y, rot, shelf, meta }`: `shelf` is the **index** of its element in `elements` (or `null` — open floor, or a shelf the bundle does not carry), and `meta` (`pinInBundle`) is everything else it had, without the `shelfId` |
| `importBundle(env, userId, bundle, uniqueSlug)` | see the order of operations below |

`importBundle`, in order: (1) the format tag and the `LIMITS` caps (30 floors,
500 categories, 20,000 elements, 20,000 products, 40,000 pins, 2,000 media
files, 60 MB of embedded media) → `TransferError`; (2) **decode and validate
every embedded image before anything is written** — `detectImage` on the
bytes, the extension taken from the bytes; (3) total the originals and charge
them to the importer with `chargePhotoIfWithinQuota` — a bundle that does not
fit is a 402 before a single row is written; (4) re-save the images to R2
under new names (one that cannot be stored has its charge returned), run the
elements through `validateElement`, and insert in consecutive 50-statement
D1 batches — on a failure the charge goes back; (5) re-point each pin
(`restoredPinMeta`): its `shelf` index becomes the id the element was given in
*this* import, a `shelfId` arriving inside the carried meta is ignored, meta
that is not an object or is over 2,000 characters (`PIN_META_MAX`) keeps
nothing, and an older bundle — no `shelf`, no `meta` — restores its pins on
open floor. The frontend sandbox (`localStore.ts`) reads and writes the same
bundle with the same rules. The result is always a **private draft** owned by
the importer.

## `src/stock.ts`

| export | behavior |
|---|---|
| `adjustStock(env, storeId, productId, delta, {reason, source})` | one atomic D1 batch: lazily `INSERT OR IGNORE` a level row at 0, `quantity += delta`, append a `stock_movements` row whose `resulting_quantity` is read from the updated row **inside the batch**, read the level back. Returns the level row; `null` if the product isn't in that store |
| `setStock(...)` | the same batch with the delta computed as `target − quantity` inside it, so two concurrent sets cannot both derive from a stale baseline. A movement is written **only when the count changes** (`… WHERE product_id = ? AND quantity <> ?`): a set to the count the product already has logs nothing, which is what keeps the hourly Shopify sync and a re-imported CSV from filling the log with rows of delta 0. The response is unchanged |
| `stockForStore(env, storeId)` | levels LEFT-JOINed with products + categories |
| `movementsForStore(env, storeId, limit=50)` | newest-first movement log, clamped 1..200 |
| `upsertProduct(env, storeId, input, {source})` | the upsert core for Shopify and the v1 API: with a SKU, one atomic `INSERT … ON CONFLICT (store_id, sku)` (the partial unique index — the old check-then-insert let concurrent imports duplicate a SKU); without one, match by barcode, then name-with-empty-SKU. Update fills only non-empty fields; insert requires a name; an optional `quantity` seeds or sets through the movement-logged paths. Returns `{ product, created, level }` |
| `importCsvRows(env, storeId, rows, {source})` | the bulk import for a whole CSV file — what `upsertProduct` would do for each row, in a handful of D1 round trips instead of six a row. The products the file could match are read first (SKUs through `json_each` in one indexed lookup; barcodes and names in one pass over the store), then the rows are played out in file order as statements on rows already known, at most 560 statements to a batch. Returns, per row, whether it was written. `test/csv-import.test.ts` imports one file both ways and compares every row |
| `hashKey` / `generateApiKey` | keys are `skm_<48 chars>`; **only the SHA-256 is stored** with a display prefix |
| `storeForApiKey(env, rawKey)` | lookup by hash against non-revoked keys; stamps `last_used_at`; returns the store row |
| `keyFromHeaders(authHeader, apiKeyHeader)` | `Authorization: Bearer …` or `X-API-Key` |

## `src/csv.ts`

`frontend/src/lib/csvPreview.ts` mirrors this file's parser and header aliases
for its preview — the two packages cannot share code, so a change to one must
be made in the other.

| export | behavior |
|---|---|
| `MAX_CSV_ROWS` | 5000 — a runaway paste must not hammer D1. **Lines, the header among them**: a request carries at most 4,999 rows of data (the error message says "rows") |
| `parseCsv(text)` | RFC-4180-ish: quoted fields, embedded commas, doubled quotes and newlines; a line with nothing but spaces between its commas is dropped as a blank one; `trim()` on each header also takes off Excel's UTF-8 byte-order mark; header names lower-cased with runs of whitespace to `_`. Throws past `MAX_CSV_ROWS`; a header with nothing under it is `[]` |
| `toCsv(rows)` | the union of keys, first row's order first, through `csvCell` |
| `csvCell(v)` | one cell as CSV writes it: a leading `=`, `+`, `-` or `@` is prefixed with `'` (CSV formula injection), and a cell with a quote, comma or newline is quoted. Shared by `toCsv` and the streamed export |
| `rowsFromCsv(text)` | tolerant headers onto the common product shape: `item_code` → sku, `upc` / `ean` → barcode, `product_name` / `title` → name, `manufacturer` → brand, `rrp` → price, `stock` → quantity. An empty price or quantity cell means none (never 0 — a re-import used to zero every count the file left blank); a value that is not a number arrives as `NaN` for the route to report |
| `MAX_CSV_ERRORS` | 500 — the most rows an import's report lists; beyond that the route says how many more |
| `csvRowProblem(row, written)` | why an imported row needs the owner — `''` when it does not. A row not saved: nothing to save it against, a SKU or barcode with no name for a new product, or "not imported". A row saved can still be reported: a price or a quantity that is not a number was left out of the save. An empty cell is never a problem |

## `src/validate.ts`

| export | behavior |
|---|---|
| `str(v, {max, allowEmpty})` / `num(v)` | trims/bounds/coerces or returns `undefined` (routes treat `undefined` as invalid) |
| `STORE_FIELDS` / `PRODUCT_FIELDS` / `CATEGORY_FIELDS` / `FLOOR_FIELDS` | one field schema per resource, read by its POST **and** its PATCH, so the two cannot drift: text is trimmed then capped (`{ text: { max } }`), a number is bounded (`{ number: { min, max } }`) and may be clearable (`nullable`) |
| `readFields(schema, body)` | the fields the request sent, as they will be stored; a field it did not send is absent, and `undefined` marks one it got wrong |
| `invalidField(fields)` | the first of those wrong fields, or null — the route's cue for a 400 |
| `STORE_KINDS` | the kinds of place a map can be (`store`, `warehouse`, `library`, `office`, `pharmacy`, `facility`); mirrored in `frontend/src/lib/vocab.ts` |
| `validateElement(input)` | the server-side geometry gate: type ∈ `ELEMENT_TYPES` (7); shape legal **for that type** (`TYPE_TO_SHAPE`); geometry accepted as object or JSON string; rect needs finite `x, y, w, h` with `w, h > 0` and normalizes `rot` into `[0,360)`; point needs finite `x, y`; polys are 2..200 `[x,y]` pairs rounded to 3 decimals; `color` must be `#rrggbb` else `''`; `meta` object or string, serialized ≤ 2000 chars; `label` ≤ 80; `z_index` truncated int. Returns the normalized row shape or `null` (route → 400) |

## `src/analytics.ts` (search analytics)

`normalizeQuery(raw)` — trimmed, lower-cased, runs of whitespace collapsed,
≤ 100 chars; a non-string is **not** a search. `recordSearch(env, storeId,
{q, hits, clicked})` — one row per settled search (and one per result click) in
`search_events`; returns the row id or null. `searchAnalytics(env, storeId,
days)` — the top queries, the zero-hit "not in store" list, daily counts and
the click rate. Written by the public beacon (`POST /api/public/stores/:slug/search/events`)
and by the server-side search — most stores search in the browser, so the
beacon is what reaches them.

## `src/reports.ts` (item reports)

`DAILY_REPORT_CAP` = 20. `fileReport(env, store, user, {productId, note})` is
the abuse policy in one place, in the order a request meets it: the route's
signed-in check and rate limit, one OPEN report per product per reporter (a
repeat refreshes the note), and the daily cap per reporter counted from the
table (`reportsToday`). The note is capped at 300 chars. `reportsForStore` is
the owner's list (open first, newest first, ≤ 200); `setReportStatus`
resolves or dismisses.

## `src/verify.ts` (store-directory ownership)

`verifyWebsite(website, token)` fetches the owner's site and matches
`<meta name="storemap-verify" content="TOKEN">`; `verifyDns` matches a TXT
record `storemap-verify=TOKEN`. Both go through DNS-over-HTTPS
(`https://cloudflare-dns.com/dns-query`) — the Worker has no `dns` module. The
URL is hostile input: `normalizeWebsite` allows http(s) only (no credentials,
no other scheme), `isPrivateIp` refuses IPv6 outright and any private,
loopback, link-local or reserved IPv4 — checked on every hop, so a redirect to
`https://10.0.0.1/` is caught. Redirects are followed by hand (≤ 3), the body
is capped at 512 KB, and every failure is a plain `{ verified: false, detail }`.
`newVerifyToken()` is a `randomToken(16)`; `setVerifyFetch` is the test seam.

## `src/sealed.ts` + `src/shopify.ts` (Shopify)

`seal(env, plain)` / `open(env, sealed)` — AES-256-GCM over WebCrypto; the key
is `CREDENTIALS_KEY` (32 bytes, base64) or generated once into
`app_settings` (`credentials_key`), so every isolate opens the same box. A
sealed value is `v1:<iv>:<ct>`.

`normalizeShop(raw)` — a shop domain as typed → `shop.myshopify.com`.
`probeShopify(shop, token)` — the credentials are tested before they are kept.
`saveIntegration` / `removeIntegration` / `integrationFor` / `storeIdForShop` /
`credentialsFor` — the `integrations` row (provider `shopify`). `syncStore(env,
storeId)` pages the GraphQL Admin API (`products(first:250)`, API version
pinned in the file, `status:active`) and maps each **variant** through
`upsertProduct` by SKU (then barcode), sets stock absolutely from
`inventoryQuantity`, stores the variant gid in `products.external_id`, and
records item→product ids in the integration's config for the inventory
webhooks. Idempotent; Shopify is the source of truth. `connectedStoreIds` is
what the hourly cron syncs. `webhookHmacValid(rawBody, header, secret)`
compares the canonical base64 **strings** timing-safely — decoded bytes would
forgive a character appended to a valid signature. `handleWebhook` dedupes on
`X-Shopify-Webhook-Id` with one statement — `INSERT INTO webhook_events … ON
CONFLICT(id) DO NOTHING`, and a delivery whose insert changes no row is a
duplicate and stops there (a look-then-insert let two overlapping deliveries
both through) — adjusts stock on `orders/create`
(by SKU, barcode, variant gid or bare variant id) and sets it on
`inventory_levels/update`. `setShopifyFetch` is the test seam; `adminUrl`
targets the pinned API version.

## `src/geocode.ts` · `src/search.ts` · `src/seo.ts`

- `geocode(address)` — OSM Nominatim (1 req/s polite tier, 5 s timeout),
  cached per isolate; `maybeGeocode(env, storeId, address)` resolves and stores
  `stores.lat` / `lng`, swallowing every failure — a lookup that fails never
  blocks a store save.
- `ftsExpression(input)` — up to 6 tokens as an FTS5 MATCH expression
  (`"tok"*`-quoted), null when nothing is searchable;
  `reindexStoreFts(env, storeId)` rebuilds a store's rows in `products_fts`
  after a category rename or delete (FK `SET NULL` bypasses the triggers).
- `sitemap(c)` / `robots(c)` — generated from the public stores and
  `PUBLIC_BASE_URL`; `serveSpa(c)` reads `index.html` from the assets binding
  and, for `GET /s/<slug>` of a public store, injects the Open Graph / Twitter
  meta tags, a JSON-LD `Store` block (with `<`, `>` and `&` neutralised so a
  store name cannot break out of the inline script) and the per-store
  `<title>`.

## `src/seed.ts` — the example stores

| export | behavior |
|---|---|
| `walmartSpec()` / `homeDepotSpec()` / `cornerStoreSpec()` | the three examples as pure specs (floor plan, catalogue, stocking) — `scripts/demo-specs.mjs` is their one source, imported by this file (so the Worker bundles it) along with `stockEverything` below; `test/seed.test.ts` pins each spec as shipped |
| `stockEverything(spec)` | every catalogue item must face somewhere: anything the grouping left out becomes a planogram-only facing on the nearest group (its own department's, else the first shelf). Returns how many were added |
| `seedDemoMaps(env)` | called by `bootstrap` on every cold start: retires the examples earlier databases seeded, then `seedExample` for each spec — idempotent (a present, current store is left alone and only its photos and listing are synced), only while a demo account still owns the store |
| `storeIsBuilding(env, slug)` / `waitForBuild(env, slug, waitMs=8000)` | the build flag (`seed:building:<slug>`) and the wait on it (250 ms polls); a caller that gets `false` must answer "try again", with a status nothing caches |
| `REBUILD_WAIT_MS` | 8 s |

`seedExample` (internal) rebuilds a store when its floor size, its pin count or
its `layoutVersion` (`seed:layout:<slug>`) says the layout is stale — under a
build lock that a later boot takes over after 5 minutes — and `repointPhotos`
updates a present store's photo urls in place, so a changed photo never costs a
product its id.

## Route files (`src/routes/`)

Every router requires a signed-in user (the owner routers mounted with a
`requireAuth`-style middleware or per-route `requireAuth`), and every owner
route resolves the caller's role through a loader — `ownedStore` / `ownedFloor`
/ `ownedRow` / `memberStore` directly, or the per-route middleware built from
them (`floorOf(rank)` in `floors.ts`, `storeOf` in `stock.ts`, `memberOf(rank)`
in `members.ts`, `productOf` in `catalog.ts`, `featureStore` in `features.ts`).
Each loads the row into the context (`c.set('store')` and the like) or throws
the 404, so the handler below it starts from a row it is allowed to touch. The
loaders are put on individual routes with `app.get(path, loader, handler)`,
never with a router-wide `use` that would catch more than they should.
Every route that is open to anyone or expensive carries a limiter made by
`rateLimit`, backed by a Rate Limiting binding; in front of all of them stands
`csrfGuard`. The limits below are per address, a minute.

**`routes/auth.ts`** (mounted at `/api/auth`) — `POST /hanko` (60/min on
`RL_SIGNIN`; the exchange: the token from the `hanko` cookie or the body,
`verifyOidcToken`, `upsertUser`, `issueSession`; 403 when Hanko is not
configured) — the only way in; there is no local login route. `GET /me` — the
user with the meter and the plan, plus `providers`. `POST /plan/checkout`
(20/min on `RL_STRICT`, as every plan route; 400 when the plan is not for
sale, 409 when the account is already on it, 502 when Stripe or the Price
check fails — the detail goes to the log). `POST /plan/confirm`.
`POST /plan/cancel` and `/plan/resume` (409 when the account is not on the
plan). `POST /plan/portal` (signed in; 400 when the plan is not for sale, 409
when the account has no billing history, 502 when Stripe refuses — the log
then says the Customer Portal has to be activated in the Stripe dashboard, in
the mode this key is for). `POST /logout` — `endSession`, with
`{ everywhere: true }` ending every session of the account.

**`routes/stores.ts`** — `GET /mine` (owned or member). `GET /:id/export`
(manager; `?media=0` for metadata only). `POST /import` (a `TransferError`
with status 402 is answered `{ error, upgrade: true }`; a bundle that is
restored is recorded in the activity log as `store.import`).
`POST /` (creates the store with its first floor; geocodes the address in the
background). `GET /:id/full` (viewer; ETag from `updated_at` + row counts →
304; returns floors, elements, categories, products, locations and the
caller's `role` — the whole catalogue, however large). `PATCH /:id` (manager;
**slug intentionally immutable**; writes, then `touchStore`; a replaced logo is
deleted). `DELETE /:id` (owner; releases the store's photos, deletes, purges
by slug, cleans up images — the products' originals **and their crops**, the
floors' backgrounds and the logo, all collected before the rows cascade away;
`store.delete` is recorded once the row is gone). `POST /:id/floors`. `POST
/:id/duplicate` (manager; clones start as drafts; the original is read in a
constant number of bulk queries — one per table, not one per floor or product —
and written in atomic batches of 50 statements). The clone keeps the store's `kind`,
and each pin's `meta.shelfId` is re-pointed at its shelf's copy (`repointedPinMeta`) —
the clone's shelves have ids of their own, so copied as it was, no shelf of the clone
had anything on it. `store.duplicate` is recorded on the original, with the
copy's id.

**`routes/floors.ts`** — `PATCH /:floorId` (Layout role; name, `width_m` /
`height_m` 1..500, level, background URL), `DELETE /:floorId` (never the last
floor; cascades elements + pins; the background image goes with it).
`PUT /:floorId/elements` — the autosave endpoint: array ≤ 2000, every entry
through `validateElement`, ids deduped (unknown ids regenerated), then
`DELETE FROM map_elements WHERE floor_id=?` + re-INSERT as consecutive
50-statement batches (bulk replace: the client always sends the floor's
complete element list; a failure mid-way leaves earlier chunks applied and the
next autosave heals the gap). After it: `touchStore` and `maybeSnapshot` —
one snapshot row per floor per 60 s, pruned beyond 20 per floor.
`GET /:floorId/snapshots` and `GET /:floorId/snapshots/:snapId` (viewer) power
the History tab; restore is client-side.

**`routes/catalog.ts`** — the catalogue router (mounted at `/api`): categories
CRUD and products CRUD (each product route loads its row through `productOf` —
the caller needs the `stock` role on the product's store, and a stranger gets
the same 404 as a missing product; `PATCH` fills only provided fields; a
category rename re-indexes FTS).
Product images: `POST /products/:id/image` (30/min on `RL_IMAGE`; the original
— metered to the uploader: the old photo's bytes go back first, the new charge
is conditional, and over quota the old charge is put back, the new image
deleted and a 402 returned with
`{ error, upgrade, photo_bytes_used, photo_bytes_quota }`);
`DELETE /products/:id/image` (frees the space);
`POST /products/:id/image-crop` (30/min; free, but 400 without an original) and
its `DELETE` (the two deletes carry no limiter). Pins: `POST
/products/:id/locations` — with a `locationId` the
call **moves** that pin (merging the sent fields over its stored meta), without
one it adds a facing; `DELETE /locations/:id`. Neither pin route calls
`touchStore`, so the shopper's cached map is not refreshed by them.
`PATCH /products/:id` with a new `image_url` releases the old photo's charge
(a URL is not an upload). `DELETE /products/:id` gives its photo back. Exports
`locationJson` (the pin row with `meta.shelfId` as a top-level `shelfId`) and
`pinMetaJson` (one place for the persisted meta fields: shelf, level, facing
width, pin size, photo turn, group flags).

**`routes/public.ts`** — no auth. `GET /stores` is the directory: by name
(`?q=`, a LIKE across name / address / description, ≤ 30), or by location
(`?lat=&lng=&radius=`, haversine in SQL, verified stores only — `directory =
1` — nearest first, radius 1..500 km, ≤ 100). `GET /geocode` (30/min on
`RL_IMAGE`; the typed-place lookup, so the browser never calls the geocoder
itself). `GET /stores/:slug` → `publicStorePayload` (store minus owner fields;
floors; elements; categories; the demo's own products when a generated
catalogue is loaded, else **the first `INLINE_PRODUCT_CAP` (2,000) by name**
with their own pins — and, when there are more, `products_page: { total,
page_size, next }`; a store that fits is exactly what it always was, down to
the order of same-named items) through `cachedJson`, with `waitForBuild` in
front — a store being rebuilt answers 503 + `Retry-After` with `Cache-Control:
no-store`. `GET /stores/:slug/products?cursor=&limit=` — the rest, a page at a
time (`PAGE_MAX` 200; the default too): `limit` 1..200, `cursor` opaque (a
base64url `{ v, name, id }` whose `v` is the store's `updated_at`); a missing
or bad cursor is 400 `Bad cursor`, before the cache is asked; a stale one —
the store changed since the map was loaded — is 409 `{ error, stale: true }`
with `no-store`; otherwise `{ products, locations, next }`, the items read as
a range the catalogue index seeks to (`PRODUCT_ORDER`: name ignoring case,
then id), `next` null on the last page. Cached apart from the map for
`PAGE_TTL_SECONDS` (60), under an address that carries the cursor and limit.
`GET /stores/:slug/search` (120/min on `RL_SEARCH`; 429 + `Retry-After` past
it) — the FTS5 index when the query is searchable (else a LIKE fallback),
ordered by relevance on a loaded catalogue, by name otherwise, ≤ 40 results,
each hit with where it faces and its shelf's title; records the search, and a
record that cannot be written does not fail it.
`GET /stores/:slug/shelves/:shelfId/window` — the planogram window of one
shelf. `GET /stores/:slug/products/:id` — a product with everywhere it faces,
for an item the payload did not carry.
`POST /stores/:slug/search/events` (120/min on `RL_SEARCH`; 204 for
`sendBeacon`). `POST /stores/:slug/reports` (20/min on `RL_STRICT`; signed in;
through `fileReport`).

**`routes/uploads.ts`** — `POST /api/uploads`: store-scoped (`?store=<id>`, or
a `store` field in a multipart body), `catalogCap` role, 20/min on `RL_STRICT`;
content-type must be png / jpeg / webp with a matching **magic-byte check** —
the declared type is never trusted; 10 MB cap; `saveImage` (503 once the daily
media budget is spent). Floor plans and logos — not metered.

**`routes/stock.ts`** — owner stock dashboard: `GET /:storeId/stock` (levels
+ the 50 most recent movements), `POST /:storeId/stock/adjust` and `/set` →
the movement-logged core. API-key lifecycle: `GET /:storeId/keys`,
`POST /:storeId/keys` (the raw key is returned exactly once; at most 20
unrevoked per store; recorded as `apikey.create` with the label and prefix,
never the key), `DELETE /keys/:keyId` (the owner only; recorded as
`apikey.revoke` unless it was revoked already). All three sit behind
`catalogCap`, so a stock-role member may create a key.

**`routes/data.ts`** — two routers. `csv` (owner): `POST
/:storeId/integrations/csv` — `rowsFromCsv`, then `importCsvRows`, then the
report `{ imported, total, errors, errors_more }`: up to `MAX_CSV_ERRORS` (500)
entries `{ row, name, sku, error, imported }` in file order, the row numbered
as a spreadsheet numbers it (the header is row 1, blank lines not counted, so
a file with blank lines reports rows a little lower than the spreadsheet shows
them);
`imported: false` is a row skipped, `true` one saved with a value left blank;
`errors_more` counts the flagged rows beyond the 500. `GET
/:storeId/catalog.csv` — a `ReadableStream`: the header at once, then keyset
pages of `EXPORT_PAGE` (5,000) rows in the catalogue's order, each cell
through `csvCell`; a store with no products gives the header alone. `v1`
(StockTrack v1, the key-auth surface for third parties): the API-key
middleware (401 + `WWW-Authenticate` on a bad key), a 300/min limiter on
`RL_API`, then `GET /store`, `GET /products` and `GET /stock`
(`include_products=1` for joined rows) — both paged: `limit` a whole number
1..2000 (the default, and the most a larger one gets; anything else is 400),
`cursor` one this API issued (400 otherwise), one row more than the limit read
so `next` is null exactly on the last page — `POST /products` upsert
(`upsertProduct`), `POST /stock/adjust` and `/set` (by `product_id`, `sku` or
`barcode`), `GET /map` (store + floors + elements).

**`routes/features.ts`** — the owner-facing store features (manager role):
search analytics (`GET /:storeId/analytics/search`), Shopify — `GET`, `POST`
(connect; the credentials are probed first, and `shopify.connect` is recorded
with the shop domain alone), `DELETE` on `/:storeId/integrations/shopify`
(`shopify.disconnect`, when something was connected) and `POST
…/integrations/shopify/sync` (a sync by hand, recorded as `shopify.sync` with
"N created, M updated" — the hourly one never comes through here) — the
public directory (`POST /:storeId/verify/token`, `POST /:storeId/verify` with
`method: 'dns'` for the TXT record, `DELETE /:storeId/directory`), and
`GET /:storeId/reports`. Also exports `reportStatus` (`PATCH /api/reports/:id`
— resolve or dismiss; the gate reads the report's own store).

**`routes/webhooks.ts`** — `POST /api/webhooks/shopify`: HMAC over the **raw**
body (`arrayBuffer()` before any parsing), 200 always for a known shop (Shopify
retries anything else), an unknown shop answered 200 and ignored. An event that
throws mid-processing is still a 200 (`{ ok: false }`), and is reported with
its topic and store. `POST /api/webhooks/stripe`: 503 without
`STRIPE_WEBHOOK_SECRET`, 401 on a bad `Stripe-Signature`, 400 on malformed
JSON, else `handleStripeWebhookEvent`; an event that throws is a 500, reported
with its type and id. Neither route is behind `csrfGuard`.

**`routes/members.ts`** — the team router (mounted at `/api`): `GET
/stores/:id/members` (viewer; each member with `invited_by` and
`invited_by_name`), `POST /stores/:id/members/invite` (manager; only the owner
may invite managers; the owner cannot be invited to their own store;
`member.invite` is recorded with the email and role), `PATCH
/stores/:id/members/:userId` (owner; change a role — `member.role` with
"from → to"), `DELETE /stores/:id/members/:userId` (manager; only the owner
removes managers — `member.remove` with the role they had), `GET
/invitations/:token` (what an invite link shows; no auth), `POST
/invitations/:token/accept` (signed in; through `acceptInvitation`; then
`member.join`, and `touchStore`). `GET /stores/:id/audit?limit=&before=` — the
activity log (signed in, with a role on the store): a manager or owner gets
`{ entries, more }`, a member below manager a 403 ("Only managers and owners
can see the activity log"), and a stranger the 404 from the guard.

## `scripts/` — the example stores' data, the deploy and the backup

- `scripts/demo-specs.mjs` — the three example stores as plain specs: their
  one source. `worker/src/seed.ts` imports this file (so the Worker bundles
  it) and so does the catalogue loader; `test/seed.test.ts` pins each spec as
  shipped, so a change to one is made deliberately.
- `scripts/demo-catalog.mjs` — makes the big-box catalogues (Walmart 120,000,
  Home Depot 40,000, Convenience Store 8,000 SKUs); `CATALOG_VERSION` /
  `CATALOG_VERSIONS` say which version of a store's catalogue is current.
- `scripts/load-demo-catalog.mjs` — loads them into a Worker database, with a
  daily rows-written budget (`--max-rows`) and per-store runs (`--store`),
  resumable; records `seed:catalog:<slug>`.
- `scripts/load-demo-photos.mjs` — copies `demo-products/` into the `media`
  table (`npm run photos`, `-- --remote` for the deployed database); chunks
  each image to fit D1's per-statement limit and is idempotent.
- `scripts/fetch-demo-photos.mjs`, `scripts/fetch-demo-photos-cc.mjs` — the
  Open Food Facts and openly-licensed look-ups that fill
  `scripts/demo-photos.json`.
- `scripts/deploy.mjs` — `npm run deploy`: one release, the commit in the
  working tree. In order: name the release (the full sha; `dev` outside a git
  checkout; a tree with uncommitted changes is warned about); build the SPA
  with `VITE_RELEASE` and `VITE_SOURCEMAPS=1`, and on a clean tree
  `VITE_BUILD_ID` = the release; with `SENTRY_AUTH_TOKEN` set, build the
  Worker bundle locally (`wrangler deploy --dry-run --outdir`) and upload the
  maps (`upload-sourcemaps.mjs`) — a failure warns and goes on; delete every
  `*.map` from `frontend/dist`; `wrangler deploy --define __RELEASE__:"<sha>"`.
  `--dry-run` runs everything but the last command; any other argument runs
  nothing. Types in `scripts/deploy.d.mts` (hand-written, so a test can drive
  the chain with recorded commands).
- `scripts/upload-sourcemaps.mjs` — gives a release its source maps:
  `--release <commit>` and paths (every `*.map` below a directory), with
  `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` and `SENTRY_DSN` (or
  `--dsn`) in the environment. The API's base comes from the DSN's host
  (`apiBase`: `*.ingest.sentry.io`, `.us` and `.de` mean the regional
  `sentry.io`; any other host — GlitchTip, a Sentry of one's own — is its own
  origin; `SENTRY_URL` overrides). A map is filed under the name a stack frame
  is looked up by (`artifactName`): `~/assets/<file>.map` for the SPA,
  `~/index.js.map` for the bundled Worker. Exports `uploadSourceMaps` and
  `main`; types in `scripts/upload-sourcemaps.d.mts`. Verified only against a
  local stand-in (`test/upload-sourcemaps.test.ts`).
- `scripts/restore-drill.mjs` — puts a backup into a throwaway local D1 and
  proves every table came back to its manifest count. `--file dump.sql.gz` for
  a dump in hand; `--remote --key backups/<key>.sql.gz` for one in the real
  bucket (one read — Wrangler cannot list a bucket, so the key is required;
  `--bucket` names another); `--keep` leaves the temporary directory. The
  restore itself is the operator's own command, `wrangler d1 execute … --local
  --file`, on a config written for the occasion; then one statement counts
  every table beside the manifest and runs `PRAGMA foreign_key_check`. Exit 0
  only if all agree and nothing dangles. Exports `restoreDrill`; types in
  `scripts/restore-drill.d.mts`.

## Tests (`test/`, Vitest)

**Unit tests, 422 in 34 files**, over a D1 double backed by a real in-memory
SQLite: `test/helpers/d1.ts` (`sqliteEnv` builds the real schema on
`:memory:` with `migrate(env)`; `insertUser` makes a test account), and
`test/helpers/api.ts` for the routes — `startApi(vars?)` boots the real Hono
app over that same double, in process and with no network (`noNetwork()`
answers every `fetch` with a 503), and returns callers that sign in as
different accounts, `makeStore`, `addMember`, `rows(env, sql)` and a
`fakeBucket()` that records what is written to and deleted from it.
`test/helpers/tracker.ts` is the stand-in for the error tracker's envelope
endpoint.

- `stores.test.ts`, `catalog.test.ts`, `access-control.test.ts`,
  `public-search.test.ts`, `transfer.test.ts` — the routes through that
  driver: a request with no session is a JSON 401 on every route, a stranger
  gets the same 404 as a store that does not exist, a fault is a JSON 500;
  each text field is trimmed then capped, and one that is not text is refused
  instead of storing a null; each role sees what its rank allows (Layout the
  map but not the catalogue, Stock the reverse); deleting a store takes its
  cropped photos from the bucket too; duplicating reads a store in a constant
  number of queries however many floors and products it has, and re-points each
  pin at its shelf's copy; a search is
  answered even when its analytics row cannot be written, and the 121st in a
  minute from one address is refused; a bundle carries each pin with its
  shelf, by position, and puts it back there.
- `unit.test.ts` — base64url, HS256, `timingSafeEqual`, `randomToken`,
  `validateElement` (rotation wrap, bad payloads, string and object meta),
  CSV (quoted fields, `toCsv` round-trip, tolerant headers, the
  formula-injection guard, the 5000-row cap), `locationJson`, `pinMetaJson`,
  `slugify`, the R2 circuit breaker, team-role capabilities.
- `session.test.ts` — one row per sign-in: a row signs its user in and nobody
  else; logout ends that session only; a token from before sessions existed, a
  tampered one and one signed with another key are refused; an expired or
  deleted session is not signed in and the hourly prune clears expired rows;
  deleting a user takes their sessions with them; the cookie goes out with
  the same attributes it comes back with.
- `auth.test.ts` — no local login: the removed routes answer 404 whatever the
  env says; `/me` reports the providers and whether the Photo plan is for sale.
- `hanko.test.ts`, `access.test.ts` — RS256 (Hanko) and ES256 (Access) token
  verification: a well-formed token, another key, the wrong issuer, the wrong
  audience, expiry, an unexpected `alg`, a non-200 from the tenant; a token
  signed with a key the cached set has not seen is verified after a second,
  uncached fetch, and a header with no `kid` still takes the first key.
- `photos.test.ts` — charges, refunds, never below zero; a photo only fits
  whole; the plan raises the allowance and never lowers a bigger one, ending it
  returns to the free allowance; a product's photo (and a whole store's) gets
  its space back.
- `stripe.test.ts` — the Price must be the advertised one and is read once;
  checkout is a subscription on that Price for the asking account; it never
  starts when the Price is wrong; confirm turns the plan on (10 GB, paid
  through the period) and refuses another account's session or an unpaid one;
  cancel runs to the date paid for and can be taken back; `invoice.paid`
  renews and a replay changes nothing; a subscription that ends takes the
  storage back but touches nothing stored; signatures, and `safeReturnPath`;
  the Customer Portal session is made for the account's customer, with a safe
  return path, and an account with no billing history gets none.
- `csrf.test.ts` — `csrfGuard`: another site, a sibling subdomain (same-site,
  another `Origin`) and `Origin: null` are refused and the store is not
  created; every mutating method; the site's own origin and the configured
  public origin pass; the browser's `same-origin` wins over a mismatching URL;
  webhooks and the v1 API are exempt.
- `rate-limit.test.ts` — every `rateLimit` in the sources agrees with a binding
  of `wrangler.jsonc` (`max`/`windowMs` = `limit`/`period`), every binding has
  a limiter and a namespace of its own; a limiter asks its binding first with
  the caller's address and nothing counts beside it; 429 before the route
  runs; the in-memory fallback when a binding is missing; a binding that
  throws is a fault.
- `audit.test.ts` — migration 027 on a fresh database, a database at 026 and
  one a cold start left half-migrated; `AUDIT_ACTIONS` are exactly what the
  routes record; `recordAudit` writes one row (and swallows a failure);
  `listAudit` pages on `before` without an entry twice; `storeLabel`.
  `audit-routes.test.ts` — every route records its action with its target and
  detail; the roster says who invited whom; the audit route is for managers
  and owners (403 below, 404 for a stranger, 401 anonymous).
- `catalog-order.test.ts` — migrations 028 and 029 on the same three kinds of
  database; a page read through the new index.
- `backup.test.ts` — the plan (within its query budget; a table that does not
  fit is left out whole), the dump (rowids kept, rows packed, oversized values
  in pieces, `products_fts` rebuilt, the manifest last), `applyDump` and
  `verifyRestore`, `writeBackup` (one object, the manifest in its metadata,
  parts of 5 MiB, nothing stored when the database shifted under the read),
  retention of 14, `newestBackup`, `backupStatus`, the cron taking one when
  the newest is over 20 hours old, `splitStatements` on a dump's literals and
  comments, and the restore drill with recorded commands.
- `errors.test.ts` — the envelope (endpoint, content type, auth header, three
  parts, the event's fields and frames) as it arrives at a local stand-in for
  the tracker; what must never leave the Worker (no body, cookie, session
  token, query string or header but content-type; emails, IPv4/IPv6 and
  invitation tokens stripped); nothing sent without a DSN or past 20 a minute;
  a tracker that cannot be reached; `handleError` reporting a fault and still
  answering 500. `webhook-reports.test.ts` — a Shopify event that throws is
  still a 200 and a Stripe one still a 500, both reported with nothing of the
  event; an ignored event is not news. `scheduled-report.test.ts` — a cron
  that throws is reported and still thrown.
- `csv.test.ts` — the parser (quotes, doubled quotes, either line ending, the
  byte-order mark, blank rows), the tolerant headers and the empty `Stock`
  cell, a non-number handed on for the route to report, `csvCell`,
  `csvRowProblem`. `csv-import.test.ts` — `setStock` records a movement only
  when the count changes; `importCsvRows` leaves the database exactly as
  `upsertProduct` row by row; the route's report. `catalog-export.test.ts` —
  the streamed `catalog.csv` is byte for byte the one-shot builder's, read
  5,000 rows a page; an empty store gives the header alone.
  `v1-paging.test.ts` — `/api/v1/products` and `/api/v1/stock` page with
  `limit` and `cursor` to `next: null`; a larger `limit` is the maximum and a
  foreign cursor is refused.
- `public-page.test.ts` — a store that fits is served exactly as before; one
  that does not carries its first 2,000 by name and `products_page`; the pages
  continue the map with no gap and no overlap; a bad cursor is 400 and a stale
  one 409, neither cached.
- `deploy.test.ts` — the deploy chain with recorded commands: with nothing
  configured it is the two commands it always were plus the release; a clean
  tree's stamp is the release and a dirty one's the build time; the maps are
  taken out of the site; with the token the bundle is built and the maps
  uploaded before the deploy, and a failed upload does not stop it;
  `--dry-run` deploys nothing. `upload-sourcemaps.test.ts` — `apiBase` behind
  each kind of DSN host, `artifactName`, the release made and the files
  posted, a release that already exists — against a local stand-in.
- `migrate.test.ts` — `bootstrap` once per isolate, its `keepAlive` promise
  never rejecting, taking over an abandoned run, forgetting a failed run;
  `migrate` leaves a recorded migration alone, skips a statement another cold
  start already applied and runs the rest, and fails the run on any other
  error, leaving that migration unrecorded.
- `rebuild.test.ts` — an example's rebuild flag, the build lock, a listing
  following its spec, retired slugs, a slug held by another account, and the
  API's wait on a build.
- `seed.test.ts` — every example stocks its whole catalogue; every item
  references a stored photo that is a file in `demo-products`; parity with
  `scripts/demo-specs.mjs`.
- `media.test.ts` — serving a stored image (type, cache headers, bytes, 304),
  the one-time "no stored photos" warning, which names count.
- `seo.test.ts` — share-page JSON-LD injection, including the stored-XSS
  escape. `shopify.test.ts` — sealed credentials, the webhook HMAC (byte-identical
  to Node's own `crypto` for the same inputs), shop-domain normalisation,
  `handleWebhook`'s dedupe.

**Integration tests, 64 in 10 files** (`test/integration/`) — the **real
Worker runtime** through Wrangler's test harness (`test/harness.ts`):
`startServer(vars?)` boots `wrangler.jsonc` with a local D1, a local R2, the
built SPA (`frontend/dist` must exist — build it first) and the rate-limit
bindings, sets a known `SESSION_SECRET` and `SEED_DEMO=false`, and offers
`fetch`, `json`, `env` (the bindings), `worker.scheduled(...)` (the cron) and
`signIn(email)` — `upsertUser` + `issueSessionToken`, no sign-in route
needed.

- `worker.test.ts` (20): health and hardening headers, the built SPA and
  deep links, Hanko-only sign-in, sessions (logout ends one, the hourly job
  prunes), ownership (a stranger gets 404 and never sees the store), element
  bulk replace and invalid geometry, photo metering end to end (charged on
  upload, swapped on replace, returned on remove, a 402 that charges nothing,
  a crop needing an original), a bundle import that stores only real images, a
  Shopify event delivered twice processed once — on real D1 — and the Photo
  plan against a local stand-in for Stripe (advertised, subscribe → confirm,
  cancel → resume, signed vs unsigned webhooks, a wrong Price).
- `csrf.test.ts` (2) — a cross-site POST through the runtime is a 403 and
  creates nothing; the site's own goes through.
- `rate-limit.test.ts` (3) — the limiters run on the bindings
  `wrangler.jsonc` declares; an address is cut off at its limit while another
  is left alone; a budget used up from outside the Worker is refused at once —
  the count is not in the Worker's memory.
- `audit.test.ts` (6) — migration 027 applied on a real database; a member
  followed from invitation to a new role in three entries; the inviter on the
  member in the database and on the roster; paging on `before`; managers and
  owners only.
- `backup.test.ts` (10) — a backup end to end: the cron writes one object
  with the manifest in its metadata and keeps 14; it is on `/api/health`; a
  SQLite script with no statement past D1's 100,000 bytes; it restores into a
  second Worker's fresh database to the last row, which then serves the map
  and the rebuilt search; applied again it replaces what is there; the drill
  script does the same through Wrangler; and a 120,000-product store.
- `portal.test.ts` (4) — a subscriber is sent to Stripe's portal and brought
  back to the page they left; nothing to manage for an account that never
  subscribed; signed in only; a 502 with a plain sentence when Stripe refuses.
- `error-report.test.ts` (2) — on the real runtime a fault answers 500 as
  before and is reported afterwards, kept alive past the response; a refusal
  (an unknown API route) is not news.
- `public-page.test.ts` (6) — the item pages are cached at the edge on an
  address of their own and keep their copy through a change that makes the map
  miss again; a stale cursor's 409 is answered by the origin and not kept; the
  search still finds an item the map did not carry.
- `public-scale.test.ts` (6) — a store of 120,000 items without a catalogue:
  its map no bigger than its first 2,000 items, its pages walked with no gap
  and no overlap, and its last item found by a search.
- `catalog-scale.test.ts` (5) — the CSV import on D1 (the largest request
  imports in one go, and again moves no stock), `setStock` over HTTP,
  `catalog.csv` and the v1 lists at that size.

The same harness drives `e2e/` (Part III).

# Part II — Frontend (`frontend/`)

## `src/main.tsx` → `src/App.tsx`

`main.tsx` mounts `<App/>` in a `BrowserRouter`, registers the service worker
in production builds (`public/sw.js` — the offline shell and cached map
payloads), installs the error reporter (`installGlobalReporter`, so a fault at
start-up is heard of) and initialises screen-rotation handling.

`contexts.ts` — the three React contexts, and the hooks that read them:
- `AuthContext` (`useAuth()`): `{user, providers, loading, refresh}` from
  `GET /api/auth/me`, refreshed after login/logout.
- `LoginModalContext` (`useLoginModal()`): `openLogin(next, error)` opens the
  sign-in dialog from wherever an account is needed.
- `PlanModalContext` (`usePlanModal()`): `openPlan(error)` opens the Photo plan
  dialog (`PricingModal`, rendered by `App`) from wherever the server answered
  402.

`App.tsx` provides them and renders the routes: `/` Landing · `/login` ·
`/invite/:token` (accept a team invitation) · `/stores` (the public directory)
· `/dashboard` · `/dashboard/stores/:storeId` (editor) · `…/stock` ·
`/try/:slug` (the no-account sandbox editor) · `/s/:slug` viewer. The landing
and the shopper viewer load with the main bundle; every other page is
`lazy()`-loaded on its own chunk (`EditorPage`, `TryEditor`, `Dashboard`,
`StockPage`, `StoreDirectory`, the invitation page in `Team`) behind one
`Suspense`. The whole tree sits in `ErrorBoundary` (`components/ErrorBoundary.tsx`
— the one class component: React offers this hook to classes only), so a page
that throws while rendering shows "Something went wrong on this page" with
**Reload** and **Back to the home page** instead of unmounting the app to a
blank screen — and reports the error once (`componentDidCatch` →
`reportClientError`, naming the component that was rendering). The **top nav
is not rendered on `/s/:slug`** (full-bleed shopper mode). `NotFound` is the
"off the map 🧭" empty state.
- The Photo plan's Checkout return: `?plan=success&session_id=…` is confirmed
  with `api.planConfirm` (once per session id), the account refreshed, the
  query stripped and the plan dialog opened with the outcome;
  `?plan=cancel` only reports that nothing was charged.
- `TopNav` — the brand, **Find a store**, the screen-rotation button and the
  `AccountMenu` (the site chrome; hidden on `/s/:slug`).

## `src/api.ts`

Single `request()` wrapper: fetch with `credentials: 'same-origin'`,
`Content-Type: application/json` (unless the body is a `File`), JSON parse, and
a thrown `ApiError` carrying the status and the server's `error` message on
non-2xx (so a caller can tell a 402 — photo storage full — from any other
failure). Methods mirror the REST surface 1:1 (`me`, `hankoExchange`,
`logout`, `logoutEverywhere`, `planCheckout` / `planConfirm` / `planCancel` /
`planResume` / `planPortal`, `publicStores`, `publicStore`,
`publicProductsPage(slug, cursor)` (an item page; `ProductsPage`), `publicProduct`,
`myStores`, `storeFull`, floor/element saves incl. `floorSnapshots` /
`floorSnapshot`, catalog, pins, stock, keys, team and invitations,
`storeAudit(storeId, { limit, before })`, `importCsv(storeId, csv)` (a
`CsvImportResult`), `duplicateStore`, `exportStore` — which downloads the
bundle as a file — and `importStore`, which sends one).
Uploads are separate raw-bytes fetches (`uploadImage`, `productImage`,
`productImageCrop`), shrunk client-side first by `compressImage` (from
`lib/image.ts`). Basenames mirror route paths — finding the server code for
any call is a grep away.

## `src/types.ts`

Row interfaces mirroring DB columns (`MapElementRow` carries `shape` and a
JSON `geometry` string), and the parsed element as a **discriminated union**:
`parseElement(row) → MapElement` gives a `RectElement` (`shape: 'rect'`, `geom:
RectGeom`), a `PointElement` or a `PolyElement` (a polyline or a polygon, `geom`
a point list), so a check of `shape` narrows `geom` with no cast;
`elementToRow` is the inverse. The builders are `makeElement(base, shape,
geom)` and `withGeom(el, geom)` (a copy with new geometry of the same shape);
the guards are `isRectElement`, `isPointElement`, `isPolyElement` and
`isShelfRect` (a rectangular shelf — the kind that holds pins; a filtered list
narrows only through a named guard like this one). The older geometry-only
guards `isRect` / `isPoint` / `isPoly` remain for unparsed values.

`metaOf(row)` reads the free-form `meta` JSON of an element or a pin, typed
`ElementMeta` or `LocationMeta` (both keep unknown keys): it returns `{}` for
missing, empty, unparsable or non-object meta, and is the only place that JSON
is parsed. `locationFlags` (the `groupPin` / `groupOnly` role of a facing, read
from a `1` or a `true` alike), `groupDisplayName` (a group's own name, else its
shelf's label) and `labelHidden` sit on top of it. Also `User` (with the photo
meter and `PhotoPlan`), `AuthInfo` (the user plus `providers`), the member role
type with its `canEditMap` / `canEditCatalog` / `canManageSettings` powers, the
public payload types (`ProductsPageInfo` — `total`, `page_size`, `next` — on a
payload that pages, and `ProductsPage`), and what the newer routes answer:
`AuditEntry` (with `AUDIT_ACTIONS`' names, the list the Team modal words),
`CsvRowError` and `CsvImportResult`.

## `src/lib/geometry.ts`

2D math core (all pure, all tested):
`screenToWorld`/`worldToScreen`/`fitViewport` (fit-to-container with padding);
`snap/snapPt`; `rectCorners` (rotated corners CW from top-left);
`elementPoints`; `bboxOf`; `elementContains` — exact hit-testing: points by
radius, rects by inverse-rotation + AABB (plus edge tolerance), polygons by
ray-cast + edge distance, polylines by segment distance;
`translateElement`; `resizeRect` — 8-handle resize computed in the rect's
local frame (rotation-safe, min size 0.3 m); `rotateRectTo`; and
**`shelfAnchor(p, elements)`** → `{x, y, nx, ny, el}`: nearest point on the nearest
shelf outline plus the **outward edge normal** — the shared primitive that
puts item dots on shelf lines in 2D, on wall faces in 3D, and orients stocking
blocks. `focusZoom` and `sectionMinFrame` are the "read relative to the floor's
own fit" rules the viewer frames with.

## `src/lib/mapColors.ts`

`TYPE_COLOR`/`TYPE_STROKE` palettes shared by both renderers (one source of
truth) + `shade(hex, amt)` lighten/darken and `inkOn(hex)` (the text colour a
fill reads with), `scaleColor`; and the 3D theme — `MapTheme`, with
`MODERN_THEME` and `DARK_THEME` (sky, ground, label and route colours), which
both 3D engines take from here.

## `src/lib/navgrid.ts`

The wayfinder: `buildNavGrid(floor, elements, opts?)` — 0.25 m cells over the padded
floor; blocked = off-slab or within 0.3 m clearance of a wall/shelf (exact for
rotated rects); `nearestOpen` (spiral rescue for pins
inside fixtures, ≤ 6 m); `astar` — 8-directional, octile heuristic, binary
min-heap over packed indices, **no corner cutting** (diagonal needs both
orthogonal neighbors open), endpoints pinned to the exact request points;
`simplifyPath` — greedy string-pulling, each kept pair clear of every fixture
(`blockingObstacle` at the full clearance, with an optional
`firstHopBlocked` for a start inside its own wall's buffer);
`computeRoute` — assembly clamping the goal into the floor, returns
`{points, distanceM, start, goal}` or null (sealed room);
`computeTrip` — the multi-stop tour; `pickStartPoint` — nearest entrance ▸ exit ▸
bottom-edge midpoint; `WALK_M_PER_MIN = 80`.

## `src/lib/render3d.ts` — the classic 3D engine

A Canvas2D software renderer with no render loop, one module per concern
(ARCHITECTURE §8 covers the concepts). `render3d.ts` itself is a 25-line
**barrel**: the one import the components use, re-exporting the names below.
The tests import the modules directly.

**`camera3d.ts`** — the camera model both engines share:
- `Camera3D` (`yaw, pitch, dist, tx, ty, tz`), `toCamera` (world → camera
  space; the eye is `cameraEye(cam)`), `project` (null inside `NEAR = 0.25 m`),
  `camToScreen` (the perspective divide), `clipPolygonNear`
  (Sutherland–Hodgman vs the near plane — geometry straddling the camera
  renders its visible part, never disappears), `screenToWorldFloor` /
  `screenRay` (a tap back into the world), `fitCamera` (the framing a floor
  opens with), `distMaxFor`, `pinchCameraDistance`.

**`faces.ts`** — the `Face` type and the mesh builders: `boxFaces` (extrude +
flat-shade by `|n·L|`), `subdivideFaces` (≤ 4 m tiles; horizontal solid faces
get 0.6 m depth rows), `shelfFaces` (the board lines — plinth and shadow
strips — on all four sides of a shelf, so each line goes right round it),
`stockFaces` (product facing blocks on shelf-wall anchors — never
camera-culled), `routeFaces` (0.45 m ribbon at z 0.07 + corner joint patches,
layer 1), and `affineFor` / `quadSkew` (the affine transform that paints a
product photo into a facing's quad).

**`sceneBuild.ts`** — elements → faces: `buildSceneFaces` (floor slab, 1 m grid
lines at layer 0.25, decals at 0.5, solids at layer 2, walls 3.2 m / shelves
1.5 m), `elementHeight`, and the shelf's level of detail by distance
(`ShelfDetail`, `shelfDetailForDist`, `SHELF_LOD`: a far shelf is a solid box).

**`bsp.ts`** — the ordering, now a resumable build with a per-layer cache.
`buildFaceBSPSteps(faces, depth)` is a generator that pauses (`yield`) every
2,000 faces of work — a tally shared by every level of the recursion — and
`buildFaceBSP` drains it, so a tree built in slices and one built at once are
the same in every node. The splitter is each node's largest face's own plane,
at any angle (a line falls back to its thinnest axis); straddling faces are
split; a subtree that cannot subdivide within `MAX_BSP_DEPTH` (64) becomes a
leaf whose faces `traverseFaceBSP` sorts by centroid depth. Traversal from the
eye is an exact back-to-front order at any angle. `buildSceneBSPSteps` /
`buildSceneBSP` build one tree per draw layer from a flat list. The map uses
the layered form: `sceneLayers(base, over)` is the scene's faces as one list
per draw layer (the stocking `over` follows the fixtures `base` inside its
layer), and gives back the very same lists for faces that have not changed;
`unbuiltFaces(layers)` is how many faces still have no tree;
`buildLayeredBSPSteps` / `buildLayeredBSP` build only those, each layer's tree
cached by its list's identity (`treeCache`, `sceneCache`). `IDLE_BSP_FACES`
(3,000) is the line past which `Map3D` builds in idle time.
`frontend/src/lib/bsp.test.ts` keeps the recursive builder this replaced as its
oracle.

**`idleWork.ts`** — running a generator a little at a time in the browser's
idle time: `sliceGenerator(gen, budgetMs)` advances it until the budget is
spent or it runs out (never an empty slice, so repeated calls always finish);
`runWhenIdle(gen, onDone)` schedules slices on `requestIdleCallback` (a
zero-delay timer where it is missing), each at most `IDLE_SLICE_MS` (8) and
never waiting longer than `IDLE_TIMEOUT_MS` (200) for idle time; returns the
function that withdraws the pending slice.

**`frameGuard.ts`** — the WebGL frame guard. `FrameGuard.observe(dtMs, atMs,
visible, interacting)` counts a frame only while the tab is visible and
within `INTERACTION_MS` (1.5 s) of an interaction, ignores an interval over
`MAX_GAP_MS` (250) or of no length, calls a frame slow over `SLOW_FRAME_MS`
(40), and gives its verdict once `MIN_FRAMES` (60) frames were counted across
`MIN_BURSTS` (3) interactions: tripped when the slow ones are `SLOW_SHARE`
(0.3) of them or their mean is over 40 ms — then it stops observing.
`stats()` is `{ avgMs, frames, bursts, tripped }` (the mean over the latest
120 frames). The module keeps the app's one guard: `noteWebGLFrame` feeds it
(only while `engineGuardEnabled()`), `onFrameGuardTrip` tells `Map3D` when it
trips, and `getFrameStats` / `subscribeFrameStats` are Settings' way in.

**`classicRenderer.ts`** — `renderScene(ctx, w, h, cam, elements, input)`: walk
each tree from the eye for the draw order (there is no other path — the frame
needs the BSP), project + clip every face, backdrop gradient, stroke/fill in
order, paint the route's overlay faces (`input.overlayFaces`, always visible
across shelf blocks) — and then **end in `drawOverlay`**, returning its
`SceneHits` for tap targeting. It reads the arrays it is given and writes to
none of them. `ClassicFrameInput` (in `overlay.ts`) is what it takes: the
trees, the overlay faces, the photo images and the shared `SceneInput`.

**`overlay.ts`** — `drawOverlay`, the screen-space pass **both 3D engines
share** — marker billboards, product pin dots (on-wall or pole fallback), trip
stops, the route's ends, labels (depth-scaled, identical text within 140 px
deduped). The classic engine paints it straight over its raster; the WebGL one
over a transparent canvas above it. It returns the `PinHit[]` / `AisleHit[]` a
tap is resolved against, and holds `SceneInput` / `ClassicFrameInput`.

**`labels.ts`** — what `drawOverlay` writes a label with: `drawLabel`,
`labelWidth`, `labelSpan` (the stretch of a shelf a title lies along) and
`floorLine` (the line on the floor it follows), `aisleNumber` ("AISLE 12" →
"12", for the upright aisle names between the runs), and `spotOf` /
`spotClears` — a label's box on screen, and whether it keeps clear of another —
the test that keeps labels from writing over each other. Areas come first in
the elements and keep their names; on a floor of narrow shelves (the two runs
of one gondola, titles longer than their shelf) the rest come in on zooming
instead of writing over each other.

**`pickFixture.ts`** — `elementFootprint` (an element's corners and extrusion
height, for its selection outline) and `pickFixture`: the ray from the camera
through a tap against every element's extruded body, the nearest hit winning —
correct occlusion, unlike a hull or centroid test, which lets the
building-spanning outer wall swallow every click.

## `src/lib/threeScene.ts`

The WebGL engine — the same faces as three.js meshes (ARCHITECTURE §8.3.1):

| export | behavior |
|---|---|
| `webglAvailable()` | whether this device can give a WebGL2 context at all (the probe releases its context again) |
| `aimCamera(camera, cam, w, h)` | puts the three.js camera where `cameraEye(cam)` is — same eye, same vertical field of view, same up — so a world point lands on the pixel `project()` computes |
| `triangulate(pts)` | triangles of a flat polygon: a fan for a convex quad, ear-clipping (`THREE.ShapeUtils`) for anything else, none when it has no area |
| `buildMesh(faces)` → `MeshData` | positions mirrored to (x, −y, z), a linear colour per vertex, an index buffer |
| `buildPhotoMesh(faces)` | the quads of photo facings, plus the texture coordinates that put each image on its quad |
| `buildLines(faces)` | the grid as endpoint pairs, lifted 5 mm off the slab, one buffer per stroke colour |
| `GlScene` | one floor's WebGL view: three layers (fixtures, stocking, route) under one camera. `setGeometry({fixtures, stock, route}, images)` swaps a layer wholesale when its data changes; `render(cam, w, h, dpr)` aims the camera and draws; `dispose()` frees geometry, materials, textures and the context. Throws when no WebGL2 context can be had; `onContextLost` is called when the device takes it back |

## `src/lib/prefs.ts`

Per-device preferences in localStorage — no account, no server round-trip.
`getViewPref` / `setViewPref` (key `storemap.view`: 3D unless this device
chose 2D) and `getEnginePref` / `setEnginePref` (key `storemap.engine`:
`'webgl'` — three.js — unless this device chose `'classic'`). `setEnginePref`
dispatches `ENGINE_EVENT` on `window`, so a 3D map that is open switches at
once when the preference changes elsewhere (the Settings dialog), and it also
retires the frame guard for good. A third key decides whether the guard may
switch this device: `getEngineGuard()` reads `storemap.engine.guard` — `'on'`
(a first visit), `'auto'` (the guard switched it: `autoDowngradeEngine`, which
sets classic and announces it with `detail.auto` so the viewer can say why) or
`'off'` (a person chose an engine); `engineGuardEnabled()` is simply `'on'`,
and `isAutoEngineEvent(e)` tells the guard's event from a choice's.

## `src/lib/productPage.ts`

A store whose items do not all fit its map payload (ARCHITECTURE §9), as pure
functions: `searchesOnServer(data)` — true for a loaded catalogue or a paged
payload, and it stays true once the last page is in; `mergePage(data, page)` /
`mergePages` — a page's items and pins follow the ones already there, nothing
already held is added twice, a pin of an unknown item is dropped, and neither
input is touched; `BROWSE_ROWS` (40) and `browseHits(data, groupPins, count)` —
the first `count` loaded items as the results list shows them;
`moreToSee(data, shown)` — `'reveal'` (more of what is loaded is to come),
`'fetch'` (everything loaded is on show and a page is waiting) or `null`.

## `src/lib/csvPreview.ts`

The CSV import's preview and batching — a **mirror of the server's**
`worker/src/csv.ts`, which the two packages cannot share: `MAX_CSV_ROWS`,
`parseCsv` (returns rows of cells, the header first; drops the same blank rows
the server does, so the row numbers agree), `toCsvText`, `mapColumns(header)`
(every header and the field it feeds, `CsvField`; a second header for a field
is a `backup`), `previewCsv(records)` (`columns`, `ignored`, `missingKey` —
neither a name nor an SKU column — `rows`, the first five as `sample`, and
`batches`), and `chunkCsv(records, size = CHUNK_ROWS)` — a file too big for one
request as requests of `CHUNK_ROWS` (2,000) data rows, the header on each.

## `src/lib/reporter.ts`

The browser's error reporter, the twin of `worker/src/errors.ts` (the two are
aligned by hand). `reportClientError(err, { component?, componentStack?,
tags? })` — never throws; opt-in by `VITE_SENTRY_DSN` (baked in at build time,
read from the shell or a `.env` file alike); at most 20 reports a minute per
page load; the same privacy rules (emails, IPs and query strings stripped, an
invitation's token masked in the path) and the same envelope, with
`sentry_client=storemap-spa/1.0`; sends the page's path alone, the `User-Agent`,
and the release (`VITE_RELEASE`). `installGlobalReporter()` listens for a
window `error` and an unhandled rejection and returns the remover; what an
`ErrorBoundary` catches is reported there instead, so nothing is reported
twice.

## `src/lib/shelfLayout.ts`

The planogram engine (pure): `worldToShelfLocal` (inverse-rotate a pin into the
shelf rect's frame), `pinInShelf` (tolerance 0.35 m), `computeShelfLayout` —
the planogram's length and depth are its own (`meta.planWidth` /
`meta.planDepth`) or the shelf's footprint, the auto length capped at 2 m;
bays = `meta.bays` or `width/1.25`; levels = `shelfLevels` (`meta.levels`,
else 4); each inside pin's local x → `u` (0..1) and bay index, its persisted
`shelf_level` decides its row (else the bottom board); a row wider than the
shelf is scaled to fit. `facingWidth` from the pin's `meta.w` or the shelf
default. Output `{width, depth, levels, bays[{from,to,slots}], outside[]}`
drives ShelfDetail so the planogram is exactly the map's truth. Also the
board geometry both 3D engines and the planogram share (`boardGeometry`,
`shelfBoardZs`), the extrusion and item-size helpers (`shelfHeight`,
`shelfItemSize`), `facingFootprints` — where each of a shelf's facings sits, as
`{u, w, level}` — and `findFreeFacingU`, the first gap beside a facing that
fits a new one: together they are how "Add copy" places a copy side by side
instead of on top of its original.

## Components

**`ViewerPage.tsx`** — the shopper surface (ARCHITECTURE §9): full-bleed map +
floating bar (store pill, ✎ Edit, search, 2D/3D). Owns the 3D camera
(`cam3d`, so toggling views never resets the angle; selecting a new item resets
to `fitCamera`), the route (`computeRoute` on selection; badge with m + minutes),
pin visibility (none until searched;
only the selected item after), document title, and 2D/3D persistence in
localStorage. It is also the one view that asks for WebGL: it reads the
per-device engine preference (`getEnginePref`), passes `engine` to `Map3D`,
renders the `.engine-toggle` switch above the zoom buttons, and tells the
preference to fall back when WebGL cannot be had (`onEngineUnavailable` →
`setEnginePref('classic')`). Dropdown: keyboard nav (↑/↓/Enter/Esc), `<mark>` match
highlighting, click-outside close. **Sections in the search** (`lib/sections.ts`):
beside its items, the dropdown lists the store's own places — aisles,
departments, areas and shelf groups (`buildSections`, queried by
`searchSections`) — and picking one (`focusSection`) lights up and outlines its
shelves, frames it in 2D, draws the walk to its nearest shelf and lists its
shelf groups in a card.
**A store too big for its map** (`lib/productPage.ts`): the search is the
server's, an empty query lists the loaded items under **Show more products**
(the `SearchBox`'s `footer` slot) — 40 at a time, a page fetched only when all
that is loaded is on show — and a 409 loads the map again and starts the list
from the top; `?p=`, `?list=` and the report modal ask `publicProduct` for an
item the payload did not carry. **The engine notice**: an `ENGINE_EVENT` with
`detail.auto` (the frame guard's doing) shows, once, a dismissible line —
"Switched to the classic 3D engine — WebGL ran slowly on this device. The
WebGL button on the map switches it back." — kept in page state only, so it
does not survive a reload, and never shown in the editor's preview.

**`MapCanvas.tsx`** — the 2D SVG engine + all editor interactions
(ARCHITECTURE §6): viewport transforms, pinch/wheel zoom, the interaction state
machine (`pan | move | move-many | move-pin | move-vertex | resize | rotate |
rotate-poly | draw-rect`), grid snapping,
keyboard shortcuts (`R` rotate, Delete, **arrows nudge** by grid, Shift = 1 m),
a draft preview while a rectangle is drawn, the **pick filter** (`products` mode: clicks
grab the nearest pin — never fixtures; click selects + flashes the Products
row, drag moves and upserts on release), `ProductPin` rendering anchored to
`shelfAnchor` (dot on the shelf line), route overlay polylines.
**Names by zoom** (`shelfTitle`, the `deptBadges` memo, `groupPinTitle`): a
shelf's title runs along it, in the ink its fill reads with (`inkOn`),
shrinking with the shelf's depth on screen and not written below 8 px; a
display table's goes across its middle. Every turned line on the map — a
title, an aisle's name, a badge — reads by one rule (`readingAngle`): left to
right or bottom to top, never upside down, and never top to bottom once it is
steeper than 60°. While a shelf's title is hidden, a department badge stands
in: on an upright run (a gondola face) it is written along the face, set just
beside it when another stands back to back with it — so each side of an aisle
reads its own department, at any zoom; any other shelf has it under its run,
clear of titled shelves, area names and the other badges. A group pin's title
follows the same size rule.
**Focusing** (`focusZoom`, `sectionMinFrame` in `geometry.ts`): a picked pin
or section is read relative to the floor's own fit, not in absolute metres. A
section is framed whole, never closer in than 14 × 10 m or half the floor,
whichever is smaller, and at 30 px/m or two and a half times the floor's fit,
whichever is further; a picked pin never shows the floor smaller than twice
its fit. On a big-box floor that is what it always was; on a corner shop's it
zooms in on the shelf instead of shrinking the whole shop.
`setPointerCapture` is guarded (synthetic-pointer safety).

**`Map3D.tsx`** — Canvas host (ARCHITECTURE §8): owns size/DPR, cached
`buildSceneFaces` and the depth ordering (rebuilt only for a layer whose faces
changed, and not at all while WebGL is drawing — the classic frame draws
nothing until the trees exist), pointer orbit/pinch/tap-to-pin via
the `PinHit`s `drawOverlay` returns, camera passed in from the parent. **The
depth ordering**: `sceneLayers(sceneFaces, stockFacesList)` is one list per
draw layer; fewer than `IDLE_BSP_FACES` (3,000) faces still to order — and
always in the editor — are ordered at once (`buildLayeredBSP`), and at or past
that `runWhenIdle(buildLayeredBSPSteps(...))` does it a slice at a time, with the
work withdrawn when the faces change or the map unmounts; "Preparing the 3D
view…" shows only until the first trees exist, and afterwards the map keeps
drawing from its previous order while a rebuild is pending. **The
frame guard**: each WebGL frame's interval goes to `noteWebGLFrame` (visible,
and within `INTERACTION_MS` of a `pointerdown`, `pointermove` or `wheel` on
the canvas), and `onFrameGuardTrip(autoDowngradeEngine)` carries out the
verdict. **The engine**: the `engine` prop (`'classic'` default, `'webgl'` on
request) and `onEngineUnavailable`; `wantGl` is `engine === 'webgl' && !edit`.
A `useEffect` lazily imports `lib/threeScene` when it is wanted, probes
`webglAvailable()`, and builds a `GlScene` on the `.map3d-gl` canvas under
the overlay canvas — any failure calls `onEngineUnavailable` and the classic
engine keeps drawing. `moveCam` notes a camera move at once and `requestDraw`
coalesces asks into one WebGL frame per refresh (`drawRef.current` draws the
raster, then `drawOverlay` on the transparent canvas above it). Geometry is
memoised in layers (`sceneFaces`, `stockFacesList`, `routeFacesMemo`,
`pins3d`), so a camera move rebuilds nothing.

**`ShelfDetail.tsx`** — planogram modal from `computeShelfLayout`: bays as
columns, levels as rows, product facings positioned by `u`/`level`, "outside"
pins listed below; picking a facing routes the viewer to that product.

**`EditorPage.tsx`** — the owner workspace (ARCHITECTURE §10): the route that
owns the layout, the tool state and the wiring. Top bar (floor tabs + add,
undo/redo — per-floor snapshot stacks, ⧉ Duplicate, ⤢ Re center, ▶ Preview,
⬇ Export, ⬆ Import, 🎓 Tutorial + 📖 Glossary, SaveBadge:
saved/dirty-pulse/saving/error+retry), the tool rail, and the side panel with
its four tabs. It is one file for a signed-in store and the sandbox alike: the
hooks and panels are handed an `EditorApi` — `api` for an account,
`LocalSession` for the sandbox — and never know which.

**`components/editor/`** — the editor's parts, moved out of `EditorPage.tsx`:
- `shared.tsx` — `EditorApiContext` (`useEditorApi()`), the tool table
  (`TOOLS`, `toolsFor(store)` with the store kind's vocabulary) and
  `TOOL_HINTS`, `SideTab`, `SaveState`, the `SaveBadge`, `HISTORY_CAP`.
- `usePinStore.ts` — the floor's pins: `ownerOf` / `stampOwner` /
  `forgetOwner` (which shelf a pin belongs to), `deriveOwners`,
  `shelfHasGroupPin`, `promoteGroupPin` (a group keeps exactly one pin: when
  its pin is removed, the first facing left takes the role), `movePin`,
  `setPinSize`, `persistPinUpdate` / `schedulePinSaves`; `shelfIdAtPoint`.
- `useAutosave.ts` — `markDirty`, `saveNow`, the `saveState`; a revision
  counter, so an edit made while a write is in flight goes out with the next.
- `useSidePanel.ts` — `sideTab` / `switchSide` / `showTab` /
  `autoShowPanel`, and `pullOutFor(tab)` (what a tour step uses: opens the
  panel on a tab and returns the function that puts it back).
- `useProductPlacement.ts` — the product tool: `placeProduct` (group or
  single, with or without a product pre-selected), `createGroupOnShelf`,
  the pin queue, `addMode` (Group / Single).
- `usePlanogramEditor.ts` — `moveFacing`, `addFacingCopy`, `removeFacing`, and
  the planogram options `resizeShelfArea` / `setShelfRowH` / `changeShelfRows`
  / `setPlanogramView` (all kept in the shelf's meta; the footprint on the map
  is never touched).
- `tourSteps.tsx` — `buildTourSteps`, the editor tour's cards, built once.
- `ElementPanel.tsx` (type/label/colour, the **Position** section with nudge
  pad + X/Y fields, shelf bays/levels + preview), `PinPanel.tsx` (a product's
  pins), `ProductsPanel.tsx` (filter, CRUD, categories, 📍 place-pin mode,
  flash-highlight from map pin selection; the product form uploads a photo and,
  on a 402, shows **See the Photo plan**; **⬇ CSV** downloads `catalog.csv`
  and **⇪ Import CSV** beside it opens `CsvImportModal`), `StorePanel.tsx`
  (profile, the
  directory listing, Shopify, search analytics, item reports), `FloorPanel.tsx`
  (the floor's properties — name, size, the tracing image), `PinPanel.tsx`
  (the selected product pin: its group's facings, renaming the group, hiding
  its label), `ElementOutline.tsx` (the floor's elements listed, to pick
  from), `HistoryPanel.tsx` (autosave changelog — snapshot list with element
  counts + relative time, one-click restore as an undoable `push`; in the
  sandbox, the device-save log), `icons.tsx`.

The side tabs they fill: **Map** (`ElementPanel` for a selected element,
`PinPanel` for a selected pin, else `FloorPanel` with the outline) / **Items**
(`ProductsPanel`) / **Store** (`StorePanel`) / **History** (`HistoryPanel`).

**`CsvImportModal.tsx`** — the one CSV import dialog (ARCHITECTURE §10), a
shared component opened from `ProductsPanel` and `StockPage`. Reads a dropped
or chosen file up to `MAX_FILE_BYTES` (32 MB) — refusing a spreadsheet
workbook and UTF-16 text, with the way to save it properly — or pasted text;
previews it through `lib/csvPreview.ts` before anything is sent. `run` sends
the file one `chunkCsv` batch at a time (`api.importCsv`, or the `importer` a
caller passes), counting three failures in a row as a bad moment and halting,
honouring **Stop** after the batch in flight, re-numbering each batch's
reported rows as the file's, and ending in a report: how many rows were
imported, the flagged rows (`SHOWN_ROWS` 500 at most drawn), the batches that
did not go in, and the rows to copy back as CSV — every flagged row and every
row of a batch that did not go in, never one a completed batch took.

**`Dashboard.tsx`** — store cards: per-store accent header (hash-stable color
gradient + logo/initial + Live/Draft pill), publish toggle, copy/QR, action row
(✎ Edit / 📦 / ↗ / 🗑 with confirm), duplicate, import of a transfer bundle (a
402 — the bundle needs more photo storage — opens the Photo plan), CreateStore
modal, QrModal (print-ready).

**`StockPage.tsx`** — three sections: stock levels (quantity vs reorder point,
adjust/count actions, the movement log), spreadsheet interchange (an
**Import CSV** button that opens the shared `CsvImportModal`, and the
`catalog.csv` export), and the StockTrack API keys (create-once display,
revoke). Shopify is connected per store in the editor's Store tab
(`ShopifyPanel.tsx`).

**`PricingModal.tsx`** — the Photo plan dialog ("Plans & photo storage"): the
free allowance, the plan card with the account's meter (`photoSize` formats
bytes), **Subscribe** (only when `providers.photoPlan.available` — else "The
Photo plan isn't on sale on this instance"), and for an account on the plan
the renew/end date with **Cancel plan** / **Resume the plan** and **Manage
payment** — `api.planPortal(window.location.pathname)`, then off to the URL
Stripe returns. Opened from the home page's plan pill, from the account menu,
and through `usePlanModal` from anywhere the server refused a photo for lack
of space.

**`AccountMenu.tsx` + `Help.tsx`** — the Account menu in the top bar (the theme
toggle; sign in, or once signed in the owner's pages, the Photo plan line, FAQ,
Settings and **Sign out**, which ends the Hanko session too — `logoutHanko` in
`lib/hankoSession.ts`); `Help.tsx` holds the two dialogs behind it:
`FaqModal`, and `SettingsModal` — appearance, map view, **3D renderer** (WebGL
or classic, through `setEnginePref`; choosing one retires the frame guard) and
**Sign out on every device** (`api.logoutEverywhere`). Under the renderer
switch a line says what this device's WebGL has shown of itself, kept current
through `subscribeFrameStats`: "WebGL · 11 ms per frame", "WebGL · not
measured yet", or on Classic one of three lines — the figure that tripped the
guard, the reason it switched (`'auto'`), or "Classic · WebGL not measured on
this device".

**`Team.tsx`** — `TeamModal` (roster, invite by email with a copyable link,
role changes, remove) and `InviteAcceptPage` (`/invite/:token`: what the link
shows, and accepting it). The roster says who invited each invited member
(`invited_by_name`, or "a removed account" once that user is gone), and for an
owner or manager a **recent activity** list shows the latest 30 entries of
`api.storeAudit`, each turned into a sentence by `auditLine`.

**`Landing.tsx`** — hero with the **live 3D demo** (`HeroMap`: fetches the
public demo payload, auto-orbits the real Map3D at ~7°/s, pointer-events
disabled, honors `prefers-reduced-motion`, silent fallback when unseeded) +
steps + directory search/grid.

**`Login.tsx`** — the sign-in modal: lazy-loads `HankoAuth.tsx` (its own
~169 kB chunk, only fetched when the modal opens) when `providers.hanko`, and
says sign-in is not configured when it is not; honors `?next=` for
post-login deep links (parked in sessionStorage; only in-app paths, and `App`
finishes the navigation once the user appears). Hanko is the only way in —
there is no built-in local login.
**`HankoAuth.tsx`** — `register(apiUrl)` + `<hanko-auth>`; `onSessionCreated`
(once) → `api.hankoExchange()` → signed in. **`lib/hankoSession.ts`** — the
SDK handle used by logout (`logoutHanko`) so the Hanko session ends with the
app's.
**`ui.tsx`** — `Field`, `Modal`, `copyToClipboard`, the camera capture and
camera pad controls, the screen-rotation button, `ZoomPad`.

## Styles (`src/styles.css`)

CSS custom properties (`--green`, `--ink`, …) as the design system; component
classes documented inline; notable systems: `.viewer-*` full-bleed layout with
mobile re-flow orders, `.tool-rail` / `.tool-btn` / `.tool-hint` (the editor's
tool rail), `.store-card` accent headers,
`.route-*` overlay lines (`vectorEffect` non-scaling), `.engine-toggle` (the
3D renderer switch), `.snapshot-item`
changelog, `:focus-visible` + `prefers-reduced-motion` global guards.

---

## Cross-cutting invariants (the short list)

1. **Meters everywhere** — DB, API, both renderers, wayfinder, planogram.
2. **Geometry is validated at the boundary** — `validateElement` is the only
   way a row reaches `map_elements`, on autosave and on import alike.
3. **Ownership walks the parent chain** — every owner route resolves the
   caller's role through the row it touches; no id-guessing reaches data.
4. **`touchStore` = "public data changed"** — `updated_at` + the edge-cache
   drop together, and always after the write.
5. **Media names are unique and immutable** — UUID names under
   `uploads/<name>`, a year-long cache; a replaced object is deleted.
6. **Movement-logged stock** — every quantity change writes exactly one
   `stock_movements` row, inside the batch that changed the level.
7. **A session is a row** — a cookie signs nothing unless a `sessions` row
   with its `sid` exists and has not expired.
8. **The photo meter is one ledger** — only originals are charged, to the
   uploader; every release goes through `releaseProductPhoto`, so bytes are
   returned exactly once; a charge that would not fit is never made.
9. **Plan writes are idempotent** — the same end state however many times a
   webhook or a confirm runs, and the renew date only moves forward.
10. **A bundle is checked before it is written** — format, size, every image's
    bytes and the photo charge all come before the first row.
11. **Large writes are chunked atomic batches** — 50 statements a batch, each
    atomic on its own; snapshots are throttled (60 s) and capped (20).
12. **Render on demand** — no frame loops in either 3D engine; the only
    continuous animation (landing hero) stops for hidden tabs and
    reduced-motion users.
13. **A mutating `/api` request proves where it came from** — `csrfGuard`
    stands ahead of `attachUser` for all of `/api/*`; only the webhooks and
    the v1 API are exempt, because they open with a signature or a key.
14. **A limit is the platform's** — every open or expensive route has a
    limiter whose `max`/`windowMs` equal its binding's `limit`/`period`, and
    a drift test fails when they disagree.
15. **A cursor carries the store's version** — an item page is only good for
    the store as its map showed it; 409 otherwise, and never cached.
16. **A count that does not change writes no movement** — `setStock` appends
    to `stock_movements` only when `quantity` differs.
17. **A log entry follows the action** — `recordAudit` runs after the action
    has succeeded, never before and never when it was refused, and never fails
    the request.
18. **Nothing that identifies a person reaches the tracker** — no body,
    cookie, query string, email or IP address leaves for Sentry or GlitchTip,
    and nothing leaves at all without a DSN.
19. **A backup is stored whole or not at all** — nothing older is deleted
    unless the new dump was written in one piece, and a dump holds what D1
    holds, secrets included.

# Part III — End-to-end (`e2e/`)

`playwright.config.ts` — `testDir: '.'`, one worker, a port of the harness's
own choosing. `journeys.spec.ts` boots the real Worker with
`worker/test/harness.ts` (`startServer()`), creates its signed-in account and
store over the API, and runs **9 journeys**: shopper search → route badge →
2D → 3D, the multi-stop trip, OG meta injection, Hanko-only sign-in (and no
removed providers), signing out ends the session on the server, the 3D engine
switch (WebGL where the device can, and the hand-back to classic), buying the
Photo plan against a Stripe stand-in, the plan without Stripe, and editor
draw → autosave → history. `npm test` builds the SPA first (`pretest`) and
needs `npm ci --prefix ../worker`.
