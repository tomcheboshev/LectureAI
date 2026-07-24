# Skripta (LectureAI) — Production Readiness Audit

Scope: full repo at `skripta/` — Vue 3 + Vite SPA (`client/`), Express + Mongoose API (`server/`), Stripe billing, OpenRouter-backed AI generation pipeline. Audited by direct inspection of source, `git log`/`git show` history, `npm audit` against both lockfiles, and manual tracing of every auth, billing, and generation code path. No code was changed.

**Headline finding:** the application code itself is unusually well engineered for its size — deliberate session/CSRF/lockout design, race-condition-aware Mongo updates, zip-bomb/decompression-bomb guards on file extraction, a self-authored ADR (`docs/adr/0001-durable-job-queue.md`) that already identifies and prices out its own scaling ceiling. That is the opposite of what this audit usually finds. What blocks production launch is almost entirely **configuration, secrets hygiene, and missing operational scaffolding** (tests, CI, deployment, monitoring) — not application logic bugs.

---

# Production Readiness Score

**60 / 100 — not ready to launch with real users or real payments today.** Ready within days, not weeks, once the Critical items below are closed.

| Dimension | Score | Why |
|---|---|---|
| Application security (code-level) | 80/100 | Excellent auth/session/CSRF/OAuth/webhook design (see Security Audit). Docked for the `NODE_ENV` debug-link leak risk and weak dev JWT secrets. |
| Secrets hygiene | 15/100 | Real credentials committed to git history and never rotated as far as this audit can confirm (see Critical #1). This alone should block any public repo or new hire onboarding today. |
| Code quality / architecture | 85/100 | Consistent patterns, thoughtful comments explaining *why*, atomic Mongo updates instead of read-modify-write, no dead code found. |
| Testing | 0/100 | Zero test files, no test runner in either `package.json`. |
| CI/CD & deployment | 10/100 | No `.github/`, no Dockerfile, no docker-compose, no IaC. Nothing here is deployable by anything other than a human typing commands. |
| Observability | 30/100 | `ErrorLog` Mongo model + admin UI exists; no log aggregation, no APM, no alerting, inconsistent `console.*` usage instead of a structured logger. |
| Scalability | 55/100 | Explicitly single-instance by design today (in-process job queue, mutex, AI rate limiter) — self-documented in an ADR with a concrete migration plan, not an oversight, but still a hard ceiling. |
| Dependency health | 90/100 | `npm audit` reports 0 known vulnerabilities in both `client` and `server` lockfiles as of this audit. No abandoned/unmaintained packages spotted. |

---

# Critical Problems Blocking Launch

**1. Real credentials are committed to git history.** Commit `f41f6b1` ("Stop tracking secrets and node_modules...") *removed* `server/.env` from tracking, but its own message admits "History still contains the old .env — rotate the exposed credentials." Confirmed via `git show f41f6b1 -- server/.env`: a live-looking Gemini API key (`AQ.Ab8RN6IQtRLPtzBFC8sGwLOmK_mpwggmn6PM7SwVy2QQi6ELNQ`) and a MongoDB Atlas connection string with username/password (`bosevtomce_db_user:hLrTKR31wn42pWp6@study.hzgtghp.mongodb.net`) are permanently retrievable by anyone with clone access to this repo (`git log --all -p`), regardless of what HEAD looks like now. The remote is `tomcheboshev/LectureAI` on GitHub. **Action: rotate both credentials immediately if they are still live anywhere, then rewrite history with `git filter-repo` (or BFG) and force-push, and treat every credential that ever touched this repo as compromised.** This is independent of whether the repo is public or private — it's already too wide a blast radius to trust.

2. **The current `server/.env` JWT secrets are trivially weak.** `JWT_ACCESS_SECRET=tomceABCABC` and `JWT_REFRESH_SECRET=tomceABCABC` (identical, and guessable) sign every access token and pepper every refresh/reset/verification token hash (`services/auth/tokens.js`). The file's own comment says to generate these with `openssl rand -hex 48` — that step wasn't done. As configured today, anyone who can guess or brute-force this secret can forge a valid access token for any user ID. **Must be replaced with real random secrets before any non-local deployment**, and must never again be the same value for both.

3. **`STRIPE_WEBHOOK_SECRET` is empty.** `routes/billingWebhook.js` (lines 16-19) hard-rejects with a 500 on every Stripe webhook when this is unset, and `server/src/index.js` already warns about it at boot ("subscription status will never sync from Stripe"). In this configuration, checkout succeeds but plan upgrades, cancellations, and payment-failure grace periods never apply — a paying customer would not actually receive Pro access. **Must be set from `stripe listen` (dev) or the Dashboard's endpoint signing secret (prod) before billing is trustworthy.**

4. **No `server/.env.example` exists**, despite being referenced by `server/src/index.js`'s own error message ("see .env.example") and by comments inside `.env` itself. There is no template for the ~20 required variables (`JWT_ACCESS_SECRET`, `OAUTH_STATE_SECRET`, five Stripe price IDs, etc.), which makes a clean deploy or new-contributor setup guesswork. `client/.env.example` exists; the server-side equivalent does not.

5. **`NODE_ENV` is a silent, unenforced security switch.** `routes/auth.js:35` sets `isDev = process.env.NODE_ENV !== "production"`. If `NODE_ENV` is simply never set on the production host (an easy, common oversight with process managers like PM2/systemd unless explicitly configured), the app runs in "dev mode" in production:
   - `POST /api/auth/register`, `/forgot-password`, `/resend-verification`, and `/email` all return `devVerificationLink` / `devResetLink` / `devEmailChangeLink` **directly in the JSON response body** (`routes/auth.js` lines 156, 283, 369, 560) — i.e., the password-reset token and email-verification token, in plaintext, to whoever calls the endpoint. Combined with `forgot-password` not requiring authentication, this is a full account-takeover primitive: request a reset for any email, read the reset link straight out of the API response.
   - The same flag (independently re-read as `process.env.NODE_ENV === "production"`) also controls the `secure` flag on the refresh cookie (`auth.js:39`), the OAuth state cookie (`oauth.js:52`), and the CSRF cookie (`csrf.js:24`) — an unset `NODE_ENV` means none of these cookies are marked `Secure`, so they'd be sent over plain HTTP if it's ever reachable.
   - **Fix:** make `index.js`'s startup checks hard-fail (not just warn) if `NODE_ENV !== "production"` when, say, a `FORCE_PRODUCTION_CHECKS=true` flag or a detected production hostname is present — or simpler, stop deriving security-relevant behavior from `NODE_ENV` at all and use a dedicated `DEBUG_AUTH_LINKS=true` opt-in flag that defaults to `false`. Relying on ops to remember to set `NODE_ENV=production` for this much blast radius is fragile.

6. **Zero automated tests.** No `*.test.js`, no `*.spec.js`, no test runner (Jest/Vitest/Mocha) in either `package.json`. For an app doing authentication, billing, and a multi-stage AI generation pipeline with careful concurrency handling, there is currently no regression safety net — every future change to `routes/auth.js`, `webhookHandlers.js`, or `jobQueue.js` is unverified except by hand.

7. **No CI/CD, no containerization, no IaC.** No `.github/workflows`, no `Dockerfile`, no `docker-compose.yml`, nothing under any infra-as-code tool. There is no automated build/test/deploy path — getting this onto a server today is entirely manual.

---

# Bugs Found

The codebase is notably light on outright logic bugs — most historical bugs are visible in comments as *already fixed* (e.g., the refresh-token wholesale-overwrite race documented in `routes/auth.js` around `issueTokens`/`login`, fixed with atomic `$push`/`$pull`). Remaining issues found:

- **`server/src/index.js` / `routes/auth.js` — Severity: Critical.** Covered above as Critical #5 (dev-mode debug links + cookie `secure` flag both silently gated on an easily-omitted env var). Recommended fix: decouple from `NODE_ENV`, add an explicit opt-in flag, and hard-fail startup if that flag is accidentally on outside local dev.
- **`server/src/services/billing/webhookHandlers.js` — Severity: Low.** Webhook handlers aren't idempotent against Stripe's at-least-once delivery guarantee — no `event.id` dedup is stored, so a redelivered event (e.g., a slow-but-successful response Stripe retries anyway) can resend a "Subscription Cancelled"/"Welcome Premium" email twice. No financial risk (Stripe itself is the ledger), just a double email. Fix: store processed `event.id`s (a small capped collection or a TTL index) and skip duplicates.
- **`server/src/routes/packages.js` `DELETE /:id` (line 899) — Severity: Low.** Deleting a `StudyPackage` doesn't cascade-delete its `QuizAttempt`, `FlashcardReview`, or `AiUsage` rows — they become permanently orphaned (harmless, owner-scoped, but unbounded growth). Fix: either cascade-delete in the route or add a scheduled cleanup alongside the existing `purgeExpiredDeletions` sweep in `index.js`.
- **`server/uploads/avatars/*.webp` — Severity: Low.** Two of the three files under version control tracking here are stray uploaded avatars accidentally left in the repo path shown by `git status` as untracked/modified — not a code bug, but confirms local avatar storage isn't gitignored as thoroughly as it should be; verify `.gitignore` excludes `server/uploads/`.

---

# Security Issues

What's genuinely solid (verified by reading the actual implementation, not assuming):

- Access tokens are short-lived (15 min), kept in memory only on the client (`client/src/services/api.js`) — never `localStorage` — with the refresh token as a separate `httpOnly`, `sameSite=lax` cookie scoped to `/api/auth`.
- CSRF is handled correctly via double-submit cookie, scoped only to the two routes that need it (`/refresh`, `/logout` — the only state-changing routes reachable via cookie-only auth); every other route requires a Bearer token a cross-site page can't obtain (`middleware/csrf.js`).
- Per-account lockout (5 attempts / 15 min, `services/auth/lockout.js`) layered under IP-based rate limiting (`routes/auth.js`'s `authLimiter`) — checked *before* the bcrypt comparison, so a locked-out account doesn't even pay the CPU cost or get a lucky-guess reset.
- OAuth (`routes/oauth.js`) correctly signs and verifies CSRF state, identifies "link this provider to my account" by a signed userId in the state (never by trusting the provider's email — this specifically prevents an attacker from hijacking an account by linking a matching-email OAuth identity), and requires `emailVerified` from the provider before auto-linking an existing account by email.
- Passwords: bcrypt with 12 salt rounds, minimum 8 chars + 1 letter + 1 digit. Reasonable floor; no complexity beyond that and no breached-password check (e.g., HaveIBeenPwned k-anonymity API) — worth adding as a Priority 3 item, not launch-blocking.
- Stripe webhook signature verification is correctly wired with `express.raw()` mounted *before* the global JSON parser (`server/src/index.js` lines 62-69) — a common mistake this app avoids.
- Admin routes are gated server-side at the router level (`routes/admin/index.js`: `requireAuth` then `requireAdmin` before any sub-router), not just hidden client-side — the client-side route guard (`router/index.js`) is UX only, and the real enforcement is correctly also present on the server.
- File-upload safety: PPTX/DOCX/PDF image extraction (`services/extract.js`) caps raw decoded size (25MB), pixel count (40MP), and page count (60) specifically to defend against decompression-bomb-style embedded images — a genuinely uncommon level of care for a solo project.
- XSS: nearly every AI-generated field rendered into the DOM goes through a hand-rolled but genuinely careful pipeline (`composables/useLatex.js`, `useMarkdown.js`) that escapes all non-whitelisted content before any `v-html`, only allow-lists `<code>/<img>/<a>/<strong>/<em>`, and validates URLs against a scheme allow-list before ever inserting `href`/`src`. Mermaid is initialized with `securityLevel: "strict"` specifically to prevent diagram-embedded script execution. This is the one area most audits of AI-content-rendering apps find broken, and it isn't here.

What needs attention (beyond the Critical items already listed above):

- **Weak JWT secrets and empty webhook secret in the current `.env`** — Critical #2 and #3 above.
- **Git history credential leak** — Critical #1 above; this is the single highest-severity item in this whole audit.
- **CORS default (`server/src/index.js:56`)**: `origin: process.env.CLIENT_ORIGIN || true` reflects the request's own origin when unset. Safe *only* because it's paired with `credentials: true` and the actual auth mechanism (Bearer token) isn't cookie-based for cross-origin reads — but confirm `CLIENT_ORIGIN` is explicitly set in production rather than relying on the permissive default holding up under audit later.
- **Rate limiting is flat, not plan-aware**: Pro and Free users share the same blanket 600 req/15min `/api` limiter and the same `authLimiter`. Not a vulnerability, but worth a deliberate decision rather than an accident.

---

# Performance Issues

**Backend:**
- Job concurrency is intentionally capped at 2 (`services/jobQueue.js`) and coordinated with a process-wide AI rate limiter (`ai/rateLimiter.js`) — correct for a single instance, but see Scalability note below.
- `routes/packages.js`'s `upload = multer({ storage: memoryStorage(), limits: { fileSize: 250MB } })` (line 47) buffers uploads fully in RAM **before** the job queue's 2-slot concurrency limit ever applies. Several concurrent large multi-file uploads (legitimate traffic or a deliberate burst) can exhaust server memory independent of the generation queue's own throttling. Recommend either streaming to a temp file/object storage or adding a global "bytes currently buffering" gate ahead of multer.
- The in-process job queue, mutex (`utils/mutex.js`), and AI rate limiter are all explicitly single-instance by design — correctly documented in `docs/adr/0001-durable-job-queue.md`, which already proposes the BullMQ + Redis fix. This is the right way to carry known debt, but it means **this app cannot run more than one server instance today** without silently doubling AI-provider concurrency and losing quota enforcement across instances.
- No caching layer anywhere (no Redis, no in-memory response cache for read-heavy endpoints like `GET /api/packages`). Fine at current scale; worth revisiting if package lists grow large per user.

**Frontend:**
- Every route is lazy-loaded via dynanic `import()` in `router/index.js` — good default, no action needed.
- `highlight.js` is imported from `highlight.js/lib/core` with only ~17 languages explicitly registered instead of the full ~190-language build — a deliberate, documented bundle-size optimization (`useMarkdown.js` comment cites the ~1MB savings).
- `mermaid` is dynamically imported only when a diagram is actually present (`useMermaid.js`) rather than bundled into the main chunk.
- No obvious N+1 rendering patterns found in the Vue components reviewed; `StudyPackagePage.vue` (the heaviest page) uses `:key` resets on regenerated sections rather than deep-watching, which is the correct pattern for "swap this whole subtree" semantics.

---

# Unused Code To Remove

This audit specifically checked for orphaned components/pages (cross-referencing every file under `client/src/pages` and `client/src/components` against the router and every importer), leftover `TODO`/`FIXME`/`HACK` markers, `debugger` statements, and `eslint-disable` escapes.

**Result: none of the above were found.** Every page is wired into `router/index.js`; every component has at least one real importer; there are no `TODO`/`FIXME`/`debugger`/`eslint-disable` markers anywhere in `client/src` or `server/src`. This is unusually clean — most audits at this point produce a real list here. The only remove-candidates are operational, not code:

- `server/uploads/avatars/*.webp` files that appear to be stray local uploads picked up by `git status` as untracked — confirm these aren't meant to be committed, and that `server/uploads/` is gitignored.

---

# Refactoring Needed

- **Logging**: replace the `console.log`/`console.warn`/`console.error` mix (15+ files) plus the ad hoc `logError()` → `ErrorLog` Mongo writes with a real structured logger (Pino/Winston) that supports log levels, request-correlation IDs, and can ship to an external aggregator. The current approach only works if someone is tailing the process's stdout.
- **`NODE_ENV`-driven security behavior** (Critical #5): extract into an explicit, separately-controlled flag rather than overloading `NODE_ENV`.
- **Webhook idempotency**: add an `event.id` dedup table/TTL index in `webhookHandlers.js` before this app has real paying customers generating real webhook volume.
- **Cascading deletes**: `StudyPackage` deletion should clean up its `QuizAttempt`/`FlashcardReview`/`AiUsage` rows, or accept the orphan growth explicitly with a documented cleanup job (matching the existing `purgeExpiredDeletions` pattern already in `index.js`).
- **Upload memory ceiling**: add a global concurrent-upload-bytes gate ahead of the per-request 250MB multer cap.

---

# Good Architecture Decisions (Keep)

- Refresh-token rotation via atomic `$push`/`$pull` Mongo operations instead of read-modify-write — specifically prevents the multi-tab/concurrent-login lost-update bug the code's own comments describe having previously hit.
- Per-key in-process mutex (`utils/mutex.js`) used correctly and narrowly (per-package chat, per-user package-limit checks) with an honest comment about its single-instance limitation.
- The ADR at `docs/adr/0001-durable-job-queue.md` — a genuine, well-reasoned build-vs-buy analysis of the app's one real scaling ceiling, written *before* being asked to. This is the right way to carry architectural debt.
- OAuth account-linking security model (state-signed userId, provider-email-verification gate on auto-link) — correctly defends against a real account-takeover vector that's easy to get wrong.
- AI pipeline safety: per-call token/timeout ceilings (`ai/generation/callAi.js`), decompression-bomb guards on extracted images (`services/extract.js`), unhandled-rejection/uncaught-exception handlers that keep the process alive rather than dropping every other user's in-flight job (`index.js` lines 39-44, with a comment explaining exactly why this matters given the in-memory job queue).
- XSS-safe rendering pipeline for AI-generated content (`useLatex.js`/`useMarkdown.js`) — allow-list based, escapes everything else, validates URL schemes.
- Zero known dependency vulnerabilities (`npm audit` clean on both lockfiles) and no unused/dead code across either app.

---

# Exact Fix Plan (ordered by priority)

**Priority 1 — Must fix before production:**
1. Rotate the Gemini API key and MongoDB Atlas credentials found in git history (commit `f41f6b1`); rewrite git history to purge them (`git filter-repo`); force-push and have every collaborator re-clone.
2. Generate real random values for `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` (`openssl rand -hex 48` each, must differ) in the deployed `.env`.
3. Set `STRIPE_WEBHOOK_SECRET` from the real Stripe endpoint (Dashboard signing secret in prod, `stripe listen` locally) before trusting any subscription state.
4. Decouple the dev-only debug-link leak and cookie `secure` flag from `NODE_ENV`; introduce an explicit `DEBUG_AUTH_LINKS` flag defaulting to false, and hard-fail startup if it's ever true outside a detected local/dev environment.
5. Create `server/.env.example` documenting every required variable (mirroring `client/.env.example`'s existing pattern).
6. Stand up a minimal CI pipeline (lint + whatever test suite gets added next) and at least a Dockerfile so deployment isn't a manual, undocumented process.
7. Add a baseline automated test suite — at minimum: auth (register/login/refresh/lockout), billing webhook handlers (the highest financial-risk code path), and the package-limit/quota logic.

**Priority 2 — Should fix before launch:**
1. Add a global concurrent-upload-bytes gate ahead of the per-request 250MB multer buffer.
2. Replace ad hoc `console.*` logging with a structured logger and, ideally, an external error-tracking/APM integration (Sentry or similar) wired to page someone on error-rate spikes.
3. Add `event.id` idempotency to Stripe webhook handlers.
4. Cascade-delete (or explicitly schedule cleanup of) `QuizAttempt`/`FlashcardReview`/`AiUsage` rows on package deletion.
5. Begin the BullMQ + Redis migration already scoped in `docs/adr/0001-durable-job-queue.md` before running more than one server instance.

**Priority 3 — Future improvements:**
1. Add an OpenAPI/Swagger spec for the ~90 API endpoints.
2. Add breached-password checking (HaveIBeenPwned k-anonymity API) to registration/password-change.
3. Make rate limits plan-aware instead of a flat blanket cap.
4. Add Dependabot/Renovate so the currently-clean `npm audit` result stays true over time.
5. Revisit Mongoose connection pool sizing and write concern under real production load.
