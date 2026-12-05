# Deploy the online StoreMap on Cloudflare — ordered runbook

Every step in order, from zero to a production instance on the Workers free
tier (D1 database + R2 media + edge assets + edge caching). ~15 minutes,
about five of it in the Hanko console; selling the Photo plan (step 4b) is a
few minutes more.

The app deploys from this repo's `main`: `worker/` (the only engine) +
`wrangler.jsonc` at the root. The SPA in `frontend/` is built into
`frontend/dist` and served by the Worker.

---

## 1 · Push this repo to GitHub

The deploy command in step 2 runs from a clone of this repository on `main`,
and needs nothing else. Connecting the repository to Workers Builds (a deploy
on every push) is optional; if you want that, GitHub needs the repo first:

```bash
git remote add origin https://github.com/<you>/storemap.git
git push -u origin main
```

## 2 · Deploy

```bash
cd worker && npm run deploy   # builds the SPA (frontend/dist), then `wrangler deploy`
```

One deployment: the Worker `storemap` serving the built SPA from the edge, the
API, media and the SEO routes. First time only, the two resources it binds
have to exist (item.place's already do — their names and id are in
`wrangler.jsonc`):

```bash
npx wrangler d1 create storemap              # put the returned id into wrangler.jsonc
npx wrangler r2 bucket create storemap-media
```

The **Deploy to Cloudflare** button is not wired in this repository. A
one-click deploy for people who want their own copy belongs to a separate
project; the SPA's build command lives with it, not here.

You get `https://storemap.<your-subdomain>.workers.dev`.
Open it: the homepage hero cycles the demo maps — **View live** opens one
in the shopper viewer (`/s/:slug`), and **Edit a copy — free** drops it
into the no-account sandbox editor (`/try/:slug`; changes persist on the
device only). To publish your own maps, sign in via the modal (Hanko,
once configured per step 4 — there is no built-in local login).

The first request applies the schema migrations and seeds the three example
stores (walmart-example, home-depot-example, convenience-store-example); their
big-box catalogues are loaded in step 2a below.

## 2a · Load the example stores' catalogues

The example stores carry big-box assortments — **Walmart 120,000 · Home Depot
40,000 · Convenience Store 8,000 SKUs** — made by `worker/scripts/demo-catalog.mjs`:
real brands, no photos, every SKU stocked on the shelf of its department that
holds its sort of product, with the board it stands on and its place along
the shelf. Far too many rows for a Worker to write on a request, so the
Worker seeds only each store's floor plan and its own demo items (the ones
with photos), and the catalogue is loaded from your machine **after every
deploy that changed the layout or the catalogue**:

```bash
curl -s https://storemap.<you>.workers.dev/api/health   # first hit: migrates + lays out the example stores
node worker/scripts/load-demo-catalog.mjs --remote      # needs `wrangler login`
```

- A store reports `as sent` when its catalogue is complete. The script is
  idempotent — an up-to-date catalogue is skipped, a changed one replaced
  whole — so run it again whenever in doubt: it writes only what is missing.
- A run that stops part-way (a lost connection, the day's write allowance)
  leaves the store working and light: from its first file on, the store is
  served without its catalogue inline. The next run looks up what the earlier
  one wrote and sends only the rest.
- A shopper's map is cached at the edge for 5 minutes. For up to that long
  after a load, the map may still be the one from before it (search already
  answers from the new catalogue).
- What a load writes: the three catalogues are 360,000 rows, which D1 counts
  as about **1.8 million rows written** (every index and the search index
  adds to it — roughly 5 per catalogue row: Walmart ≈ 1.3 million, Home Depot
  ≈ 440,000, the Convenience Store ≈ 90,000). **Workers Paid** has no daily cap, so
  one run loads everything in a few minutes. **Workers Free** allows 100,000
  rows written a day and nothing can write once past that until 00:00 UTC —
  on it, load with a budget once a day per store
  (`--store walmart-example --max-rows 20000`) until it reports `as sent`,
  which is about two months for Walmart; Workers Paid is the practical option
  for catalogues this size.
- To change what the stores stock: edit the catalogue tables, bump
  `CATALOG_VERSION` in `demo-catalog.mjs`, deploy, run the loader. A changed
  floor plan makes the Worker rebuild that store on its next start — load the
  catalogue after that first hit. The layout version is each example's own
  (`layoutVersion` in its spec, in `worker/scripts/demo-specs.mjs` — the one
  source, which the seeder imports): bump the one whose plan changed and the
  other two keep their catalogues.
- Team roles are `owner / manager (Editor) / layout / stock / viewer`: Layout
  draws the map but cannot touch the catalogue, Stock is the reverse, Viewer
  reads. Migration 017 widens the role CHECKs — it applies on boot like the
  rest.
- An example's listing — its name, address, description and hours — follows
  its spec on every boot (and every run of the seed script), for the demo's
  own store only: a renamed example reaches the databases that seeded it under
  the old name, and nothing is written while they agree. The **Convenience
  Store Example** was the Corner Store Example until its plan was redrawn; it
  is still `convenience-store-example`, so links to it keep working.
- A store being rebuilt is held off rather than served half-built. Until
  2026-11 the first requests after a deploy could read one between its old
  rows going and its new ones landing — an empty store, which the edge cache
  then served for five minutes ("0 items", no map). The seeder now flags a
  store for the whole of its rebuild (`seed:building:<slug>`); the public API
  waits on that flag, up to 8 s, and otherwise answers **503 — try again**,
  a status no cache keeps, and the store view simply asks again.

## 3 · Lock it down (before sharing the URL publicly)

In the Cloudflare dashboard → Workers & Pages → **storemap** →
Settings → **Variables and Secrets**:

1. `PUBLIC_BASE_URL` → `https://storemap.<you>.workers.dev` — canonical
   origin for share links and printed QR codes (update it again if you add a
   custom domain in step 5).

(It has a working default: `PUBLIC_BASE_URL` falls back to the request origin.)
There is nothing else to switch off: the Worker has no built-in local login, so
nobody can sign in until Hanko (step 4) or Cloudflare Access is configured.

## 4 · Real sign-in

**Hanko** (~5 min): create a free project at [cloud.hanko.io](https://cloud.hanko.io)
("Authentication and user management") and set its **App URL** to
`https://<your-host>` — exactly, no trailing slash. Copy the project's **API
URL** (`https://<tenant>.hanko.io`) and set it (dashboard → Variables →
**Add variable**, type Secret, or `npx wrangler secret put NAME`):

- `HANKO_API_URL` — the tenant URL above

The sign-in widget appears on `/login` immediately: passkeys and email
passcodes work with nothing else to configure. To offer Google / GitHub /
Microsoft sign-in too, add them as providers *inside* the Hanko console — no
change here. The token's audience is the App URL; it defaults to
`PUBLIC_BASE_URL` (or the request origin), so `HANKO_APP_URL` is only needed
if the App URL registered in Hanko differs from where the site is served.

**Cloudflare Access** (zero OAuth console, free ≤ 50 users): in Zero Trust →
Access → Applications, add an application for your domain (the type for an
app you host yourself) covering
`/dashboard*` and the owner API paths (`/api/stores*`, `/api/floors*`,
`/api/products*`, `/api/uploads*`, `/api/locations*`,
`/api/categories*`) — leave `/s/*` and `/api/public*` outside so shoppers
need no login. Set vars `ACCESS_TEAM_DOMAIN` = `yourteam.cloudflareaccess.com`
and `ACCESS_AUD` = the app's AUD tag. Full walkthrough in
[worker/README.md](../worker/README.md).

## 4a · Optional extras

**Shopify sync** — each store connects itself in the editor (**Store →
Shopify**): shop domain, a custom app's Admin API access token and its client
secret. Nothing to set here except, optionally, `npx wrangler secret put
CREDENTIALS_KEY` (32 random bytes, base64) — the key that seals stored tokens.
When unset the Worker generates one and keeps it in D1, which is all a single
deployment needs. The hourly re-sync is already in `wrangler.jsonc`
(`triggers.crons`) and runs only for stores that are connected.

In Shopify admin, the webhook subscription for a connected store should point
at `https://<your-host>/api/webhooks/shopify` for the topics `orders/create`
and `inventory_levels/update`.

**Store directory** — owners list a store themselves: **Store → Appear in the
directory** issues a token they publish on their own website (a meta tag or a
DNS TXT record); the Worker fetches the site and verifies it. No operator
action.

## 4b · Selling the Photo plan (optional)

Every account comes with 200 MB of photo storage (about 1,000 product photos).
The **Photo plan** — **$2.00 a month for 10 GB**, the only paid plan — is a
Stripe subscription. Without the three secrets below the plan is *explained
but not sold*: the **Plans & photo storage** dialog describes it, but
`providers.photoPlan.available` is false, so there is no **Subscribe** button
and `POST /api/auth/plan/checkout` answers 400.

1. **Create the Price in Stripe** (Stripe Dashboard → Product catalog → add a
   product): a **recurring** price of **$2.00 USD, billed every month**. Copy
   its Price ID (`price_…`). The terms are `PHOTO_PLAN` in
   `worker/src/config.ts`, and the Worker compares the Price it is given
   against them before the first checkout (`verifyPlanPrice` in
   `worker/src/stripe.ts`): it must be active, $2.00, USD and monthly, or
   checkout refuses and logs the reason — a mistyped id can never sell the
   wrong thing. The Price is read once per isolate, so fixing it in Stripe
   takes effect without a redeploy.
2. **Set the secrets** (dashboard → Variables and Secrets → Add, type Secret,
   or `npx wrangler secret put NAME`):
   - `STRIPE_SECRET_KEY` — your `sk_live_...` or `sk_test_...` key
   - `STRIPE_PHOTO_PRICE_ID` — the `price_...` from step 1
   - `STRIPE_WEBHOOK_SECRET` — the `whsec_...` from step 3
3. **Point a webhook at the Worker**: Stripe Dashboard → Developers → Webhooks
   → add an endpoint for `https://<your-host>/api/webhooks/stripe` (POST),
   listening to **`invoice.paid`**, **`customer.subscription.created`**,
   **`customer.subscription.updated`** and **`customer.subscription.deleted`**.
   Copy the endpoint's signing secret into `STRIPE_WEBHOOK_SECRET`. Every
   request is checked against its `Stripe-Signature` header (5-minute
   window); without the secret the endpoint answers 503 — the plan could
   still be bought, but renewals and cancellations at Stripe would never
   reach the account.

How it then works: **Subscribe** opens Stripe Checkout
(`POST /api/auth/plan/checkout`); when the browser returns,
`POST /api/auth/plan/confirm` checks the session with Stripe and turns the
plan on at once — the account's quota becomes 10 GB (`GET /api/auth/me`
reports `photo_bytes_quota` and `photo_plan`). Webhooks keep it in step
afterwards: `invoice.paid` activates or renews it, and the three subscription
events follow Stripe's status. **Cancel plan** sets *cancel at period end*, so
the plan runs to the date paid for and the account then returns to 200 MB —
nothing is deleted. Every write is idempotent, so a replayed webhook changes
nothing.

Rehearse it in Stripe's test mode first (`sk_test_` key and a test-mode
webhook endpoint). Locally and in the tests Stripe's API is stood in for by a
local server selected with `STRIPE_API_BASE` — tests only, never in
production.

## 5 · Custom domain + free rate limiting (recommended at launch)

1. Add the domain's DNS zone to Cloudflare (free plan is fine).
2. Worker → Settings → **Domains & Routes** → Add → Custom domain, e.g.
   `map.yourshop.com`. TLS is automatic.
3. Update `PUBLIC_BASE_URL` to `https://map.yourshop.com`.
4. Security → **WAF Rate limiting rules** → Create: match `/api/*`, count by
   IP, e.g. block > 30 requests / 10 s. This runs *before* the worker, so
   blocked bots never touch your daily quotas.

## 6 · Verify the deployment

The example maps' product photos are stored in the database, and a Worker can't
bundle them — load them once (per database):

```bash
cd worker && npm run photos -- --remote      # needs `wrangler login`
```

Every photo on the site answering **404** means this step was skipped on that
database — the Worker logs `[media] no stored photos …` once per isolate to
say so. The command is idempotent: re-run it after the photo set changes, it
rewrites only what differs.

```bash
curl https://<your-host>/api/health           # {"ok":true,...}
curl -sI https://<your-host>/api/public/stores/home-depot-example | grep -i x-cache
# 1st request: x-cache: MISS · repeat: x-cache: HIT (edge cache working)
curl -sI https://<your-host>/media/osb-sheet-11mm.jpg | head -1   # HTTP/2 200
```

In the browser: **View live** on a hero example → search "milk" → the route
appears; **Edit a copy — free** opens the sandbox editor (`/try/:slug`, no
account) — draw a shelf, watch autosave. Once signed in (step 4): upload a
product photo (auto-compressed client-side; its bytes count against the
account's 200 MB) and, with step 4b done, open **Photo plan** in the account
menu and buy it; invite an employee from the dashboard **👥 Team** button;
export a QR from a store card.

## 7 · Operations

- **Backups**: D1 has built-in point-in-time recovery (Time Travel); for file
  copies run `npx wrangler d1 export storemap --remote --output backup.sql`
  on a schedule.
- **Runaway protection**: `R2_DAILY_BUDGET` (default 25,000 ops/day) hard-stops
  image serving past the budget — no surprise R2 charges, map keeps working.
- **Usage**: dashboard → Workers & Pages → storemap → Metrics; D1 and R2
  have their own usage tabs. Set a billing notification as an alarm bell.
- **Updates**: pushes to `main` redeploy automatically if the repository is
  connected to Workers Builds (step 1); otherwise `cd worker && npm run deploy`.
- **Cron**: one trigger, `0 * * * *` — re-syncs Shopify-connected stores and
  drops expired sign-in sessions. With no store connected the job itself is
  one D1 read and one delete. Migrations apply on the first request after a
  deploy — most recently 024–026 (the photo ledger, the Photo plan, sessions).

**One-time effects of the deploy that brought sessions and photo metering.**
Migrations run on the first request after a deploy, and three of them change
how data already on the site behaves:

- **Everyone signs in again.** Sign-in tokens issued before the `sessions`
  table existed carry no session id, so the first deploy that includes
  migration `026-sessions` ends every existing sign-in at once. From then on a
  sign-in is a row in that table: Account → **Sign out** ends this device's
  session, Settings → **Sign out on every device** ends them all.
- **Photos become metered from that deploy.** Migrations `024-product-photo-ledger`
  and `025-user-photo-plan` add the photo ledger and the plan to rows that
  already exist. A photo already stored starts at 0 on the ledger: nothing is
  charged for it retroactively, and removing it refunds nothing. Only photos
  uploaded, replaced or imported from then on are charged.

## 8 · Prod vs testing — one site is enough

**No, you don't need a second site.** One Worker (`storemap`), one D1
(`storemap`), one R2 (`storemap-media`) — test locally, preview on the same
Worker, roll back if a deploy misbehaves:

1. **Test locally (the default).** `cd worker && npm run dev` boots the whole
   engine on a throwaway D1 + R2 under `.wrangler/state`, hot-reloading
   `worker/src`. Nothing touches production.
2. **Preview a change before it goes live.** `npx wrangler versions upload`
   builds + uploads the new code as a non-production version and prints a
   one-off preview URL on the *same* Worker. Poke around, then promote with
   `npx wrangler versions deploy` or discard it in the dashboard — live
   traffic stays on the current deployment throughout. One caveat: a preview
   shares the production D1, so schema-changing migrations deserve a
   rehearsal (last bullet below).
3. **Roll back when needed.** Dashboard → storemap → Deployments →
   **Rollback** restores the previous code instantly. Data rolls back
   separately with D1 Time Travel:
   `npx wrangler d1 time-travel restore storemap --timestamp "<ISO>"`.

**Optional: a fully separate hosted test copy.** Only worth it for
rehearsing schema migrations against real data shapes, or demoing a private
build. It's still not a second *site* — a second Worker name plus its own
D1/R2 on the same account. Add an `env.test` block to `wrangler.jsonc`
(named environments do NOT inherit the top-level `vars`/bindings —
redeclare them, keeping the `DB`/`MEDIA` binding names so no code changes):

```jsonc
"env": {
  "test": {
    "name": "storemap-test",
    "d1_databases": [{ "binding": "DB", "database_name": "storemap-test", "database_id": "<paste id>" }],
    "r2_buckets":   [{ "binding": "MEDIA", "bucket_name": "storemap-media-test" }],
    "vars": {
      "R2_DAILY_BUDGET": "5000"     // small: a test copy should never cost anything
    }
  }
}
```

```bash
npx wrangler d1 create storemap-test                # paste the id into the block above
npx wrangler r2 bucket create storemap-media-test
npx wrangler deploy --env test
curl https://storemap-test.<you>.workers.dev/api/health   # first hit migrates + seeds the demos
```

Secrets are per environment (`npx wrangler secret put … --env test`). The
one rule: **never let the test Worker bind to the live database** — the
separate `d1_databases` entry above is what prevents that. To rehearse a
migration on realistic shapes, copy production data in (scrub
`users.email` first — real addresses):

```bash
npx wrangler d1 export storemap --remote --output prod.sql
npx wrangler d1 execute storemap-test --remote --file prod.sql
```

Copied rows reference `/uploads/…` keys that live in the *production* R2
bucket, so photos 404 on the test copy unless you also copy the objects;
maps, routes and search are unaffected.

## 9 · What's intentionally not wired yet

- **Invite emails**: invitation links are copy/paste (shown once in the Team
  modal) until Cloudflare Queues + an email provider land.
- **Sharding**: one D1 is fine to ~8–10K stores; shard by store when
  approaching it (INFRASTRUCTURE.md §5, Phase B).
