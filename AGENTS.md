# Dominique Hygglo Demo

Independent interview/demo rental marketplace; not affiliated with Hygglo. Next.js website and Expo native iOS/Android client share the API.

## Architecture
- npm workspaces, Node.js 24, TypeScript.
- apps/web: Next.js App Router; renders API-backed demo listings. Server-side API_BASE_URL, never expose DATABASE_URL.
- apps/api: Express REST API and PostgreSQL via parameterized node-postgres queries. The Expo client calls this API independently of Next.js.
- apps/mobile: Expo native screens for catalogue, account, listings and bookings. Native simulator/device results must be distinguished from supplemental React Native Web checks.
- packages/contracts: shared Zod schemas and TypeScript types; no browser or server dependencies.
- Fly.io: separate frontend and API apps, with PostgreSQL. No secrets in Git or Docker build arguments.

## API contract
- GET /healthz: process liveness, {status:"ok",service:"api"}.
- GET /readyz: database readiness; 200 when usable, 503 when unavailable.
- GET /v1/listings?q=<text>&category=<slug>: {items: Listing[], total: number}. q max 100 characters. Unknown categories return an empty list; invalid query shapes return 400.
- GET /v1/categories: {items: Category[]}.
- Category: {slug:string,name:string}; Listing: {id:UUID,title:string,description:string,category:string,city:string,dailyPriceSek:positive integer}.
- Errors: {error:{code:string,message:string}}; do not return internals.
- Catalogue browsing stays public. Fictional demo accounts may create demo bookings and wanted requests, authenticated and persisted in PostgreSQL. Favourites and chat entry points are retired; historical data remains stored. Never treat a confirmed reservation as paid. Shared test accounts must not receive personal information. The Swish feature may create TEST-ONLY transactions against the official Merchant Swish Simulator. No production Swish endpoints, real payments, real recipient inputs, or locally faked success states. All data is fictional and labeled as demo content.
- Swish contract: GET /v1/swish/config returns SwishConfig; POST /v1/swish/transactions accepts SwishCreate and returns SwishTransaction; GET /v1/swish/transactions/:id returns SwishTransaction. Transaction routes require the server-only X-Demo-Api-Key header. See packages/contracts/src/swish.ts.
- The Next.js server proxies these routes at /api/swish/config, /api/swish/transactions, /api/swish/transactions/:id. Never expose DEMO_API_KEY or certificates to the browser.
- Swish callbacks are notifications only; final status must be retrieved from Swish with mTLS. Creation is idempotent by requestId, with a persisted record before calling Swish. Unknown network outcomes must remain UNKNOWN, not be reported as paid or blindly resubmitted.

## Working rules
- Read this file before editing. Make only scoped changes; agents own their assigned app directories, parent owns root and shared files. Give each parallel editing agent its own Git branch and worktree outside the main checkout. The parent reviews and merges each branch into main, runs integration checks, and owns deployment; agents never merge into main.
- Do not edit root lockfile from subagent worktrees. Parent regenerates it after merges.
- No destructive commands, Git config changes, or resource provisioning by subagents.
- Build shared contracts before applications. Unit tests must not require a live database; explicit integration tests may require TEST_DATABASE_URL pointing at an isolated database.
- Verify changes with typecheck and tests. Root scripts: npm run typecheck, npm test, npm run build.
- Maintain `TODO.md` as the user-requested task ledger. Read it when resuming; add every new user request with status, owner, dependencies and next verification. Distinguish coded, tested and deployed; a web feature is not done until its deployment is checked. Record unclear requests as awaiting a user decision instead of silently dropping or guessing them. The parent owns this file during parallel work.
- While actively working, keep a five-minute review timer (the installed `timer` runnable when available). On each wake, review open tasks, reconcile agent results and tests, update `TODO.md`, and re-arm only while active work remains. Stop re-arming when finished or waiting solely on the user. Never poll background jobs or create an endless timer loop.
- Keep the About page and the onboarding "Test steps" tour current. Every change that adds, changes or removes a user-facing feature (UI, flow, copy that a step quotes, a selector a step targets) updates, in the same change: the About page (apps/web/app/about/page.tsx: walkthrough, feature list, checklist) and the tour steps (apps/web/lib/demo-tour.ts: titles, bodies, hrefs, targets) plus the tour QA (apps/web/qa/demo-tour.cjs). Remove steps for removed features and add steps for new ones. A feature is not done until both are updated and the tour QA passes. The tour's start control reads "Test steps".
