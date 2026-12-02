# StoreMap on Cloudflare Workers

A full port of the StoreMap backend to a **Cloudflare Worker**: Hono routes,
**D1** (SQLite) for data, an **R2** bucket for uploaded images, WebCrypto for
sessions/JWT, and the built SPA served from the assets CDN — one deployment,
one origin, same API the frontend already speaks.

The Express backend in `backend/` is untouched; this worker is a parallel
deployment target living in `worker/`.

## One-click deploy

This repo is the Cloudflare-ready build. Use the **Deploy to Cloudflare** button on the
`/self-host` page (or open
`https://deploy.workers.cloudflare.com/?url=https://github.com/eman101101/storemaplocal`).

The button reads [`wrangler.jsonc`](wrangler.jsonc) and provisions everything:

- **D1 database** `storemap` — schema migrations + the three example stores
  (Walmart, Home Depot, Convenience Store) apply automatically on first request.
  No manual migration step.
- **R2 bucket** `storemap-media` — floor-plan images, logos, product photos
  uploaded by owners.
- **Worker + assets** — the SPA from `frontend/dist` is served from the edge;
  only `/api/*`, `/uploads/*`, `/media/*`, `/s/*` and SEO paths invoke the worker.

After the deploy you get a `https://storemap.<your-subdomain>.workers.dev`
URL — open it: the homepage hero cycles the demo maps (**View live** opens
the shopper viewer, **Edit a copy — free** the no-account sandbox editor).
To sign in and publish your own maps, use the sign-in modal (Hanko,
once `HANKO_API_URL` is set — or the passwordless dev login after setting
`ENABLE_DEV_LOGIN="true"`; it ships disabled by default).

## Load the demo photos (once per database)

The example maps' product photos are stored **in the database** (the `media`
table), not shipped with the frontend — and a Worker can't bundle several MB
of images. So they are loaded from `backend/demo-products/`:

```bash
cd worker
npm run photos                  # the local D1 of `wrangler dev`
npm run photos -- --remote      # the deployed D1 (after `wrangler login`)
```

Until that's done the example maps work but show no photos. The command is
idempotent (only new or changed files are written) and verifies every stored
image against its file.

## Configuration

Everything has a working default; no setup is required to try it:

| Setting | Default | Notes |
|---|---|---|
| `SELF_HOSTED` | *(local mode by default)* | product photos included, demo seeds on first boot; `SELF_HOSTED=false` opts out |
| `ENABLE_DEV_LOGIN` | `false` | passwordless demo login — accepts any email, so enable deliberately (`npx wrangler deploy` after editing, or via the dashboard) and only on private URLs; use Hanko or Access for anything public |
| `PUBLIC_BASE_URL` | *(unset → request origin)* | canonical origin for share links + printed QR codes; set it to your custom domain when you attach one |
| `SESSION_SECRET` | *(unset → generated + stored in D1)* | auto-generated on first boot so sessions survive across isolates; override with `npx wrangler secret put SESSION_SECRET` for strict control |
| `HANKO_API_URL` | *(unset)* | Hanko sign-in (passkeys, email passcodes, social) — the tenant URL from the Hanko console; the token audience is the App URL (= `PUBLIC_BASE_URL` or the request origin), override with `HANKO_APP_URL` |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | *(unset)* | Cloudflare Turnstile on shopper-filed item reports; unset → reports need a signed-in account only (the secret as a secret, the site key as a plain var) |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | *(unset)* | Stripe Checkout for pay-as-you-go 200 MB photo storage packs (`npx wrangler secret put`); unset → direct free top-ups. Optional plain var `STRIPE_STORAGE_CENTS_PER_200MB` (default `50` = $0.50, Stripe's minimum charge). Point webhook to `/api/webhooks/stripe`. |
| `CREDENTIALS_KEY` | *(unset → generated in D1)* | seals Shopify access tokens at rest (32 bytes, base64); set it to share one key across deployments |
| `ACCESS_TEAM_DOMAIN` | *(unset)* | Cloudflare Access sign-in — see below |
| `ACCESS_AUD` | *(unset)* | the Access application's AUD tag (recommended) |

## Sign-in with Cloudflare Access (Zero Trust) — the built-in option

Access authenticates visitors at Cloudflare's edge before your worker runs —
free for up to 50 users, with email OTP, Google, GitHub etc. as login methods.

1. In the Zero Trust dashboard → **Access → Applications → Self-hosted**, add
   an application for your `workers.dev` (or custom) domain covering the
   owner paths: `/dashboard*` and `/api/stores*`, `/api/floors*`,
   `/api/products*`, `/api/uploads*`, `/api/categories*`, `/api/locations*`,
   `/api/keys*`. Leave `/s/*` and `/api/public*` outside Access so shoppers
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
exactly as before (session cookie or demo login).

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
npm run typecheck --prefix worker && npm test --prefix worker   # unit tests (crypto, validation, CSV, slugs)
npx wrangler dev               # local D1 + R2 simulation
# first request migrates + seeds: open http://localhost:8787
```

## What changed vs the Node backend

The API surface and SQL are the same; the port is mechanical:

- **`node:sqlite` (sync) → D1 (async).** Every `db.prepare(...).get/all/run`
  became an awaited D1 call (`src/db.ts` helpers). Multi-statement
  transactions (`BEGIN/COMMIT`) became atomic `env.DB.batch([...])` calls —
  element autosave, store duplication and stock adjustments are still
  all-or-nothing (`resulting_quantity` is computed in SQL inside the batch).
- **`node:crypto` → WebCrypto.** Session HS256 and JWT verification against
  the Hanko JWKS (RS256) and Cloudflare Access (ES256) all run on
  `crypto.subtle` (`src/crypto.ts`). Slug generation is byte-identical to the
  Node version (pinned by test).
- **Disk uploads → R2 binding.** `src/lib/storage.js`'s two backends collapse
  into one (`MEDIA.put/get`); magic-byte validation and immutable caching are
  preserved.
- **First boot** (`src/migrate.ts`) — migrations, a generated-and-persisted
  session secret, and demo seeding run once per fresh database, guarded
  against concurrent cold starts (unique slugs make a racing seed fail
  harmlessly).
- **Rate limiting** is per-isolate (best-effort burst control), not global.
- **No Litestream** — D1 has built-in point-in-time recovery (Time Travel);
  `wrangler d1 export` gives scheduled dumps if you want file backups.
- **Not ported:** address geocoding on store creation (optional in Node,
  env-gated) and the Cloudflare-zone CDN purge helper (workers.dev responses
  aren't edge-cached by default; a custom domain can add Cache Rules instead).

## Run the SPA against it during development

`npm run dev` serves the built `frontend/dist` at `http://localhost:8787`.
For hot-reloading UI work: `cd frontend && npm run dev` and point the Vite
proxy at the worker port (5173 config proxies `/api` to `:8787`).
