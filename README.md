# Dominique Hygglo Demo

An independent rental-marketplace demo for interview preparation. Not affiliated with Hygglo. All catalogue entries are fictional. The Swish lab uses the official Merchant Swish Simulator only: no real payments or personal information. Fictional demo accounts can list items, request bookings and approve them; all money is simulated.

## Stack

- `apps/web`: Next.js App Router, React, TypeScript and Tamagui; server-rendered catalogue with search and category filters.
- `apps/api`: Express and TypeScript; catalogue REST API and test-only Swish payments/payouts.
- PostgreSQL 17 with parameterized SQL, versioned migrations and repeatable demo seed data.
- `apps/mobile`: Expo, React Native and Tamagui; native catalogue, account, listing creation and booking/payment screens using the same API. Shared Zod schemas and TypeScript types live in `packages/contracts`.
- Fly.io: separate web and API applications, plus Managed Postgres in Amsterdam (`ams`).

## Local development

Requires Node.js 24 and Docker Compose, or an existing PostgreSQL 17 server.

```sh
# Only on a fresh checkout; never overwrite an existing private .env.
cp -n .env.example .env
npm ci
npm run db:up
npm run build --workspace @demo/contracts
npm run db:migrate
npm run db:seed
npm run dev
```

The web app runs at http://localhost:3000 and the API at http://localhost:4000. `npm run db:up` uses `docker-compose`; if your installation only provides `docker compose`, run `docker compose up -d --wait postgres` instead. PostgreSQL is exposed on loopback port 55432, not to the network. `npm run db:stop` stops the Docker database without deleting its volume.

The API loads the root `.env` in development. The web server defaults to `http://127.0.0.1:4000`; to change it, copy `apps/web/.env.example` to `apps/web/.env.local`. `API_BASE_URL` stays on the server and is never a `NEXT_PUBLIC_` variable. Restart the web app after changing it. Rebuild `@demo/contracts` after editing shared schemas.

On the original Mac, native PostgreSQL was initialized under `.local/postgres` with a private random password in `.env`, instead of starting Docker. Do not run both databases on port 55432. From the project root, start that existing database with:

```sh
/opt/homebrew/opt/postgresql@17/bin/pg_ctl -D .local/postgres -l .local/postgres.log -o "-h 127.0.0.1 -p 55432 -k $PWD/.local/run" -w start
```

Stop it with `/opt/homebrew/opt/postgresql@17/bin/pg_ctl -D .local/postgres -m fast -w stop`. Neither command deletes data. These native commands only apply to that already-initialized checkout.

## Tests

```sh
npm run typecheck
npm test
npm run test:integration
npm run build
npm audit
```

Unit tests do not need PostgreSQL. Integration tests require `TEST_DATABASE_URL` in `.env` pointing to a dedicated test database (the original Mac has `dominique_demo_test`). Each run creates and removes its own isolated schema. On a fresh Docker database, create the test database with `docker-compose exec postgres createdb -U demo dominique_demo_test` first. Without `TEST_DATABASE_URL`, the integration suite reports skipped tests; that is not a database verification.

## API

| Endpoint | Purpose |
| --- | --- |
| `GET /healthz` | Process liveness; no database dependency |
| `GET /readyz` | Database connectivity; returns 503 when unavailable |
| `GET /v1/categories` | `{items: [{slug, name}]}` |
| `GET /v1/listings?q=...&category=...` | `{items: [...], total: number}`; simple public search |
| `GET /v1/catalogue` | The website's paged, filtered and sorted catalogue (12 per page by default, 24 at most; viewer-aware ranking) |

Other routes (accounts and sessions, bookings, wallet, notifications, wanted requests, listing creation and editing, profile city, local demand, recommendations) are served from `apps/api/src`; they need a demo-account session cookie.

Search is case-insensitive and matches titles, descriptions and cities. The website catalogue gives each listing its best matching tier: the exact phrase, all meaningful words, word-prefix matches (every typed word must begin a word), at most one typo in a word of 5–24 characters, and finally a literal substring, with the earlier tiers ranked first in Recommended; no synonyms, translation or paid AI. Price is an integer in SEK per day. `/v1/listings` is capped at 100 results with no pagination; the website uses the paged catalogue route instead. Invalid query parameters return 400, missing routes return 404, and internal errors are not sent to clients. Public catalogue reads need no account; creating, booking and payment need a fictional demo account. Swish test transactions are separate.

### Recommendation outcomes (private demo, descriptive)

`POST /v1/recommendation-impressions` `{rankingSource, listingIds[1..24]}` is sent best-effort by the catalogue only for signed-in users on the Recommended sort, and only for cards at least 50% visible (IntersectionObserver). Prefetched or off-screen cards are not sent. The server requires a session cookie, a JSON body of at most 4 KB, and an allowed Origin. It stores only `user_id, listing_id, shown_hour, shown_at, ranking_source, algorithm_version`, never query text or filters. Each id must be an active listing that the user does not own; other ids are ignored. Duplicates of the same user, listing and UTC hour are ignored, so retries are idempotent, and each user is capped at 600 rows per rolling 24 hours. A tracking failure never affects search, booking or payment.

`GET /v1/recommendation-stats` returns the caller's own counts, read only from existing bookings. A booking counts when it is a qualified completed rental: confirmed, paid or credited, not a self-rental, and either ended (Stockholm date) or owner earnings available. Pending, unknown, cancelled and refunded bookings do not count. A booking is attributed at most once, to the user's last impression of that listing that strictly precedes the booking's `created_at` and lies within 7 days of it. `conversionRate = attributedListings / shownListings` is the share of distinct shown listings later rented. Rentals can repeat, so `attributedRentals` is not bounded by impressions. Counts cover all time since tracking began, with server UTC timestamps. This is a descriptive correlation, not proof that the recommendation caused the rental. Impressions are client-reported, so a user can only inflate their own private numbers; nothing feeds ranking, payments or other users.

## Fly.io deployment

Configured app names:

- Web: `dominique-hygglo-demo` — https://dominique-hygglo-demo.fly.dev
- API: `dominique-hygglo-demo-api` — https://dominique-hygglo-demo-api.fly.dev
- Database: `dominique-hygglo-demo-db`, Managed Postgres Developer plan, PostgreSQL 17.

Both app configurations are under `apps/*/fly.toml`. Build from the repository root so Docker can access all workspace manifests and the lockfile. After the apps exist and Managed Postgres is attached to the API, deploy with:

```sh
flyctl deploy . --config apps/api/fly.toml --dockerfile "$PWD/apps/api/Dockerfile" --remote-only --depot=false --ha=false
flyctl deploy . --config apps/web/fly.toml --dockerfile "$PWD/apps/web/Dockerfile" --remote-only --depot=false --ha=false
```

Deploy the API first. Its release command applies migrations and runs the seed before switching traffic. The seed upserts the six original demo listings (it only fills a missing owner and does not overwrite edits) and adds the 100-listing fixture batch once, recorded in `demo_seed_batches`, so deleted fixtures are not restored. Seeded listings are marked as mock. Remove the release seeding step before adding real user data. Each Docker image runs as a non-root user. Fly injects `DATABASE_URL` as a secret; it is not committed or baked into images. Do not copy the local `.env` to Fly.

The web server calls the API's HTTPS URL. Both apps force HTTPS, expose `/healthz` and keep one 512MB shared-CPU Machine running in Amsterdam (`auto_stop_machines = "off"`, `min_machines_running = 1`). This avoids sequential web/API cold starts when someone opens the demo; the always-on budget below applies. `--ha=false` prevents an extra standby Machine on first deploy.

The [Managed Postgres Developer plan](https://docs.fly.io/postgres/developer-plan.md) costs US$4 per 30 days including storage (up to 5GB), has a 20-connection limit, and retains one day of backups. The API pool is limited to five connections. Budget roughly US$12–15/month for the database and two small always-on app Machines, before taxes, traffic and any account allowances; actual regional charges and stopped time vary. This is a demo-sized deployment, not production capacity or a production recovery policy. Deleting an application does not delete its separately billed database.

## Swish test lab

Open `/swish` for the standalone test lab. Incoming payments and outgoing payouts use the official Merchant Swish Simulator (MSS), with fixed fictional test identities. Choose success or error and a test amount. The former 1,000 SEK payment cap is removed. The simulator's documented amount range is 0.01–999,999,999,999.99 SEK; this application's integer storage supports at most 21,474,836.47 SEK per Swish instruction (21,474,836 SEK per whole-SEK rental). Those are numeric safety bounds, not Swish bank limits. Wallet withdrawals keep their separate 1,000 SEK demo policy. No money moves; the ordinary lab needs no Swish phone app or BankID approval.

Booking checkout uses a separate camera-QR flow. Select dates and request to rent; guests must sign in before seeing payment choices. Login returns to the same listing with the dates preserved for review, never automatic payment. Choose Swish and press Pay. Only phone browsers show the Swedish-format **demo** mobile-number field, which stays visible above the keyboard; desktop checkout needs no number. The number is validated only in the client; it is not stored, transmitted, or used for SMS. The generated QR opens `/pay` with a short-lived capability in the URL fragment. On that page, choose a successful or failed outcome, then press **Simulate verification** on our clearly labelled **BankID simulator** screen. This web-only presentation checks no identity, calls no BankID API, asks for no PIN or personal number and never changes the signed-in account. Fail verification opens a small retry/cancel popup; retry only returns to the identity step. Failing, cancelling or reloading before confirmation sends no payment. Normal verification updates automatically; Check again is shown only for a recoverable status-check problem or an unknown result. The server defers MSS submission until the explicit simulation action and only a verified provider result can fund the request. Reloads and unknown outcomes reuse the existing operation, not a second payment. On a single device, use the equivalent link instead of scanning its own screen. Wallet is offered with a positive balance: it pays the full total when sufficient, otherwise the reviewed remainder uses Swish and the QR shows only that remainder. Balance changes require a fresh review, never an automatic extra charge. Failed mixed payments restore the reserved wallet contribution and return to review before a new attempt.

The API requires the optional `SWISH_*` settings in `.env.example`, the official MSS test certificate/key bundle, and independent random `DEMO_API_KEY` / `SWISH_CALLBACK_SECRET` values of at least 32 characters. Configure the same `DEMO_API_KEY` on the Next.js server. Keep every key server-side; never commit values. Fly secrets are configured separately from local `.env` files. The default is disabled when configuration is missing or invalid.

**Optional BankID test (setup needed, not yet verified end to end).** Ordinary simulator checkout uses only our web-only simulation above; it never requires genuine BankID. The web option *Verify with BankID (test)* is off by default and appears only when the API is configured with the documented BankID test settings in `.env.example` (BankID's published test certificate/PFX and test CA, plus a private HMAC secret for renter mapping) and your demo account is linked to a test identity; missing configuration disables it. It uses BankID's free [test environment](https://developers.bankid.com/getting-started/environments), never production, and proves only a test sign-in: not Swish signing, payment authorisation or production compliance. You need a spare phone you operate, set up for [BankID test](https://developers.bankid.com/test-portal/bankid-for-test) (CUST) with an issued test BankID; do not reconfigure your everyday BankID. The BankID shared test certificate is public: keep it away from production credentials, and never log real personal numbers or PINs. Production BankID needs a bank agreement and bank-issued certificate. Automated tests cannot enter the PIN, so the genuine app step is manual.

`GET /v1/swish/config` reports availability. `POST /v1/swish/transactions` and `GET /v1/swish/transactions/:id` require `X-Demo-Api-Key`; the browser calls the corresponding server-side `/api/swish/*` proxy. Requests are persisted before contacting Swish and deduplicated by UUID. Callbacks record receipt only; final status is fetched over verified mTLS. Booking checkout performs that status GET immediately after submission. Pending payments can be checked again after two seconds; unknown results back off for twelve seconds. Durable in-flight leases remain longer than the provider transport deadlines, and only the exact lease owner can release them. Phone status checks recover the same explicitly submitted operation even without a laptop or background sweep; they never choose an outcome or create a new payment. Ambiguous outcomes remain UNKNOWN. New creations are limited globally to ten per minute. The documented payout error scenario currently returns simulator code TA01 rather than ACMT03; the actual code is displayed.

## Mobile

`npm run mobile:start` starts the Expo client; `npm run mobile:build` exports iOS, Android and optional web bundles. Native screens cover the catalogue and galleries, demo sign-in, account/wallet, listing creation and editing, bookings and request replacement, local demand, About, recorded test results and a local manual checklist/Test steps guide. The app calls the same API directly; it is not a WebView. See `apps/mobile/README.md` for emulator/device configuration and testing limits. Expo web is a separate convenience target, not the deployed Next.js website.

All native and web payments are simulated. Durable, account-bound operation IDs preserve unknown outcomes across retries; a receipt requires authoritative server status. The standalone Swish lab remains website-only, while booking checkout is native. Favourites and chat remain retired. Real payments are not implemented anywhere.
