# LectureAI (Skripta) — Production Roadmap

Companion document to `PRODUCTION_AUDIT.md`. That document describes what's wrong and why; this one is the ordered work plan to close it. Each item lists the affected files, why it matters, a difficulty estimate, a time estimate, and a concrete implementation recommendation.

---

## Critical (Must Fix Before Launch)

### 1. Rotate and purge leaked credentials from git history
- **Description:** A live-looking Gemini API key and a MongoDB Atlas connection string (with embedded username/password) are permanently retrievable from this repository's git history at commit `6d3371f` (added) / `f41f6b1` (later untracked, but history retains it).
- **Affected files:** `server/.env` (historical, not current working tree), entire git history.
- **Why it matters:** Anyone with clone access — past or present, public or private repo — has permanent access to these credentials via `git log --all -p` regardless of the current HEAD state. This is the single highest-severity finding in the audit.
- **Difficulty:** Medium (mechanically simple, operationally risky if rushed).
- **Estimated time:** 2–4 hours, plus coordination time for every collaborator to re-clone.
- **Implementation recommendation:** (1) Immediately rotate the Gemini API key and the MongoDB Atlas user's password (or delete/recreate the Atlas database user) if there is any chance either is still live. (2) Run `git filter-repo --path server/.env --invert-paths` (preferred over BFG for a repo this size) to strip the file from every commit. (3) Force-push every rewritten branch. (4) Have every collaborator delete their local clone and re-clone fresh — a stale local clone or an unforced pull retains the old history. (5) Add a pre-commit hook (e.g. `git-secrets` or `gitleaks`) so this cannot recur silently.

### 2. Replace weak/identical JWT secrets
- **Description:** The current `server/.env` sets `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` to the same short, non-random string.
- **Affected files:** `server/.env`, read by `server/src/services/auth/tokens.js` and `server/src/middleware/auth.js`.
- **Why it matters:** Every access token is forgeable by anyone who guesses or brute-forces this string; the same value peppers every refresh/reset/verification token hash. This is a full authentication bypass in any environment using this `.env` as-is.
- **Difficulty:** Trivial.
- **Estimated time:** 5 minutes.
- **Implementation recommendation:** Run `openssl rand -hex 48` twice, once for each variable, and confirm the two values differ. Deploy this before any non-local environment goes live. Existing sessions will be invalidated (acceptable, one-time cost).

### 3. Set `STRIPE_WEBHOOK_SECRET`
- **Description:** `STRIPE_WEBHOOK_SECRET` is empty in the current environment.
- **Affected files:** `server/.env`, `server/src/routes/billingWebhook.js` (hard-rejects every webhook with a 500 when unset), `server/src/index.js` (already warns about this at boot).
- **Why it matters:** Without this, every Stripe webhook delivery fails signature verification setup entirely — checkout succeeds and the customer is charged, but plan upgrades, cancellations, and payment-failure grace periods never apply. A paying customer does not receive what they paid for, silently.
- **Difficulty:** Trivial.
- **Estimated time:** 10 minutes (local: `stripe listen`; production: copy the endpoint's signing secret from the Stripe Dashboard once the webhook endpoint URL is registered).
- **Implementation recommendation:** Register the production webhook endpoint in the Stripe Dashboard first, then copy its signing secret into the production environment's `STRIPE_WEBHOOK_SECRET`. Verify with a Stripe CLI test event (`stripe trigger checkout.session.completed`) before considering billing launch-ready.

### 4. Decouple debug-link leak and cookie security from `NODE_ENV`
- **Description:** `routes/auth.js` line 35 derives `isDev` from `process.env.NODE_ENV !== "production"`. When true, `/register`, `/forgot-password`, `/resend-verification`, and `/email` return the actual verification/reset/email-change token in the JSON response body. The same flag (re-read independently in `auth.js`, `oauth.js`, `csrf.js`) also controls the `secure` attribute on the refresh, OAuth-state, and CSRF cookies.
- **Affected files:** `server/src/routes/auth.js` (lines ~35, 156, 283, 369, 560), `server/src/routes/oauth.js` (line ~52), `server/src/middleware/csrf.js` (line ~24).
- **Why it matters:** If `NODE_ENV` is simply never set on the production host (a common process-manager oversight), the app silently runs in "dev mode" in production: the password-reset/email-verification token is returned directly in the API response (combined with `forgot-password` requiring no auth, this is a complete account-takeover primitive), and no cookie is marked `Secure`.
- **Difficulty:** Small.
- **Estimated time:** 1–2 hours including testing both states.
- **Implementation recommendation:** Introduce a dedicated `DEBUG_AUTH_LINKS` env var defaulting to `false`, used only for the dev-link-in-response behavior — never derived from `NODE_ENV`. Separately, make the cookie `secure` flags default to `true` unless an explicit `ALLOW_INSECURE_COOKIES=true` (local-dev-only) flag is set. Add a startup check in `index.js` that hard-fails (throws, refuses to boot) if `DEBUG_AUTH_LINKS=true` while a production-indicating signal (e.g. `NODE_ENV=production`, or the absence of `ALLOW_INSECURE_COOKIES`) is also present, so the two can never silently coexist.

### 5. Create `server/.env.example`
- **Description:** No template exists for the ~20 required server environment variables, despite `index.js`'s own error messages and `.env`'s own comments pointing to it.
- **Affected files:** New file `server/.env.example`; referenced by `server/src/index.js`.
- **Why it matters:** Clean deployment and new-contributor onboarding are currently pure guesswork. `client/.env.example` already demonstrates the expected pattern.
- **Difficulty:** Trivial.
- **Estimated time:** 30 minutes.
- **Implementation recommendation:** Copy the current `.env`'s structure and comments (already excellent) with every actual secret value replaced by a placeholder or left blank, matching `client/.env.example`'s convention.

### 6. Stand up CI (lint + test) and a Dockerfile
- **Description:** No `.github/workflows`, no other CI configuration, no `Dockerfile`, no `docker-compose.yml` exist anywhere in the repository.
- **Affected files:** New: `.github/workflows/ci.yml`, `server/Dockerfile`, `client/Dockerfile`, `docker-compose.yml`.
- **Why it matters:** There is currently no automated build/test/deploy path — getting this onto a server today is entirely manual and undocumented. Nothing currently prevents a broken commit from reaching production.
- **Difficulty:** Medium.
- **Estimated time:** 1–2 days for a minimal pipeline (lint + test on push, Docker build verification); a full CD pipeline is more, and depends on the chosen hosting target.
- **Implementation recommendation:** Start minimal: a GitHub Actions workflow running `npm ci` + lint (once added, see Item 7 below) + test (once added, see Testing section) on every push/PR for both `client` and `server`. Add a multi-stage `Dockerfile` per app (Node 18+ base, `npm ci --omit=dev`, copy source, `CMD ["node", "src/index.js"]` for the server; a static-build + nginx/serve stage for the client). Add a `docker-compose.yml` with `server`, `client`, and `mongo` services for local parity with production.

### 7. Add a baseline automated test suite
- **Description:** Zero test files exist anywhere; no test runner is installed.
- **Affected files:** New: `server/src/**/*.test.js` (Vitest or Jest), `client/src/**/*.test.js`.
- **Why it matters:** Auth, billing, and the AI pipeline's concurrency handling currently have zero regression protection — every subtle correctness property this audit found (session races, CSRF cookie mirroring, webhook idempotency gaps, quota-abort propagation) is verified only by a human having reasoned about it once.
- **Difficulty:** Large (ongoing effort, not a single task).
- **Estimated time:** 3–5 days for a genuinely useful first pass (auth lifecycle, billing webhooks, package-limit/quota logic — the three highest-risk areas named in the existing prior audit and reconfirmed here).
- **Implementation recommendation:** Install Vitest (fastest to wire into an existing Vite-based `client`, and works fine for `server` too). Start with: (a) `services/billing/webhookHandlers.js` — the highest financial-risk code path, currently entirely unverified; (b) the full auth lifecycle including the lockout path and the concurrent-session-race scenario the code already fixed once; (c) `services/subscription.js` plan-limit math; (d) `ai/pipeline/jsonRepair.js`'s backslash-escaping logic with adversarial LaTeX inputs. Use `mongodb-memory-server` for integration tests needing a real Mongo instance without a shared test database.

---

## High Priority

### 8. Add a global upload-byte concurrency gate
- **Description:** `routes/packages.js`'s multer config (`memoryStorage()`, up to 250MB/request) buffers uploads fully in RAM before the 2-slot job-queue concurrency limit applies.
- **Affected files:** `server/src/routes/packages.js` (upload middleware setup, ~line 47).
- **Why it matters:** Several concurrent large uploads (legitimate burst traffic or abuse) can exhaust server memory independent of generation throttling.
- **Difficulty:** Small–Medium.
- **Estimated time:** 4–6 hours.
- **Implementation recommendation:** Track total bytes currently buffered across in-flight upload requests in a process-wide counter (or use `multer`'s streaming mode with a temp-file destination instead of memory storage, which sidesteps the problem entirely at the cost of needing disk cleanup). Reject new uploads with a 503/429 once a configured global ceiling is hit.

### 9. Add Stripe webhook idempotency
- **Description:** `services/billing/webhookHandlers.js` has no `event.id` deduplication.
- **Affected files:** `server/src/services/billing/webhookHandlers.js`, `server/src/routes/billingWebhook.js`.
- **Why it matters:** Stripe's at-least-once delivery guarantee means a redelivered event (e.g. a slow-but-successful handler response Stripe retries anyway) can resend a "Welcome Premium"/"Subscription Cancelled" email twice. No financial risk (Stripe is the ledger), but a real user-facing rough edge.
- **Difficulty:** Small.
- **Estimated time:** 2–3 hours.
- **Implementation recommendation:** Add a small capped collection or TTL-indexed collection storing processed `event.id`s; check-and-insert at the top of the webhook route before dispatching to `WEBHOOK_HANDLERS`, skip (200 OK, no-op) on a duplicate.

### 10. Add the missing `StudyPackage` compound index
- **Description:** `StudyPackage` has only a single-field index on `owner`, with no compound index covering the actual `{owner, createdAt}` sort used by `GET /api/packages`.
- **Affected files:** `server/src/models/StudyPackage.js`.
- **Why it matters:** Invisible today at a 10-package free-tier cap; becomes a real dashboard-load performance problem once Pro users (unlimited packages) accumulate hundreds of packages each.
- **Difficulty:** Trivial.
- **Estimated time:** 15 minutes plus an index-build window on the live collection (near-instant at current data volume).
- **Implementation recommendation:** Add `StudyPackageSchema.index({ owner: 1, createdAt: -1 });` alongside the model's existing index declarations.

### 11. Cascade-delete or explicitly schedule cleanup of orphaned records
- **Description:** `DELETE /api/packages/:id` does not remove associated `QuizAttempt`, `FlashcardReview`, or `AiUsage` documents.
- **Affected files:** `server/src/routes/packages.js` (`DELETE /:id`, ~line 899), or `server/src/index.js` (alongside the existing `purgeExpiredDeletions` sweep).
- **Why it matters:** Unbounded, silent growth of orphaned records over time — harmless to any individual user but a real, uncapped storage-growth pattern with no existing cleanup mechanism.
- **Difficulty:** Small.
- **Estimated time:** 2–3 hours.
- **Implementation recommendation:** Either add `Promise.all([QuizAttempt.deleteMany(...), FlashcardReview.deleteMany(...), AiUsage.deleteMany(...)])` directly in the delete route (simplest, immediate), or add a scheduled sweep matching the existing `purgeExpiredDeletions` pattern if cascading synchronously in the route is deemed too slow for very active packages.

### 12. Replace ad hoc console logging with a structured logger
- **Description:** 39 server files use `console.log`/`console.warn`/`console.error` directly, alongside the partial `ErrorLog`/`logError()` migration.
- **Affected files:** Every file under `server/src` currently using `console.*` (broad, incremental change).
- **Why it matters:** Current logging only works if someone is tailing raw stdout; no log levels, no request-correlation IDs, no path to an external aggregator.
- **Difficulty:** Medium (mechanical but touches many files).
- **Estimated time:** 1–2 days for the migration, plus ongoing discipline to use it going forward.
- **Implementation recommendation:** Adopt Pino (fast, low-overhead, JSON-structured by default). Wrap it once in `utils/logger.js` (already exists as the seam) alongside the existing `ErrorLog` persistence, add a request-ID middleware early in `index.js`'s middleware chain, and migrate call sites incrementally starting with the AI pipeline's already-structured `[pipeline:...]`/`[openrouter]`-prefixed logs, which are the easiest to convert since they're already semi-structured.

### 13. Add error tracking / APM and real monitoring
- **Description:** No external error-tracking (Sentry or similar) or APM tool is wired up; `/api/health` doesn't check real dependency health.
- **Affected files:** `server/src/index.js`, new Sentry SDK integration, `client/src/main.js`.
- **Why it matters:** Currently no one is paged on an error-rate spike; the in-house `ErrorLog` + admin UI requires someone to manually check it.
- **Difficulty:** Medium.
- **Estimated time:** 1 day for Sentry (server + client) integration; ongoing for alerting rule tuning.
- **Implementation recommendation:** Add `@sentry/node` to the server (wire into the existing `logError()` call site so it's a true single seam) and `@sentry/vue` to the client. Strengthen `GET /api/health` to check `mongoose.connection.readyState === 1` and return 503 if not, so it's actually useful behind a load balancer or uptime monitor.

### 14. Begin the BullMQ + Redis migration (per ADR-0001)
- **Description:** The in-process job queue, mutex, and AI rate limiter are all single-instance by design.
- **Affected files:** `server/src/services/jobQueue.js`, `server/src/utils/mutex.js`, `server/src/ai/rateLimiter.js`, and the ADR itself: `docs/adr/0001-durable-job-queue.md`.
- **Why it matters:** This app cannot run more than one server instance today without silently doubling AI-provider concurrency and losing shared quota enforcement. This is a hard ceiling on any real traffic growth.
- **Difficulty:** Large.
- **Estimated time:** 3–5 days, per the ADR's own action-item list.
- **Implementation recommendation:** Follow `docs/adr/0001-durable-job-queue.md`'s already-written action plan directly — it is a genuinely good plan and doesn't need to be re-derived. Do not treat this as launch-blocking for an initial, modest-traffic launch (single instance is a legitimate starting point), but treat it as the first scaling item the moment real growth appears (see Scalability Improvements below for concrete trigger points).

---

## Medium Priority

### 15. Add pagination to `GET /api/packages`
- **Description:** Returns every owned package in one response with no limit/offset.
- **Affected files:** `server/src/routes/packages.js` (`GET /`), `client/src/pages/DashboardPage.vue` and its data-fetching composable/store.
- **Why it matters:** Fine at a 10-package free-tier cap; unbounded for Pro users with hundreds of packages.
- **Difficulty:** Medium (touches both API contract and frontend pagination UI).
- **Estimated time:** 1 day.
- **Implementation recommendation:** Add `?limit=&cursor=` (cursor-based, keyed on `createdAt`/`_id`, pairs naturally with the new compound index from Item 10) to the route; add "load more" or infinite-scroll to the dashboard.

### 16. Make rate limits plan-aware
- **Description:** Free and Pro share the identical general-API and auth rate limiters.
- **Affected files:** `server/src/index.js` (general limiter), `server/src/routes/auth.js` (`authLimiter`).
- **Why it matters:** Not a vulnerability, but a legitimate Pro user doing heavier usage can hit the same wall as an abusive Free account.
- **Difficulty:** Small–Medium.
- **Estimated time:** 4–6 hours.
- **Implementation recommendation:** Use `express-rate-limit`'s `keyGenerator`/dynamic `max` (a function reading `req.user?.plan`) to scale the limit per plan tier where the route already has `req.user` available.

### 17. Add an OpenAPI/Swagger spec
- **Description:** No API documentation exists for the ~90 endpoints.
- **Affected files:** New: `server/openapi.yaml` or equivalent, generated or hand-written.
- **Why it matters:** Onboarding a second engineer, or building any public/partner API story, currently requires reading route source directly.
- **Difficulty:** Medium.
- **Estimated time:** 2–3 days for a first complete pass.
- **Implementation recommendation:** Given routes already follow consistent conventions, a tool like `swagger-jsdoc` (annotate existing route files with JSDoc comments, generate the spec) is lower-effort than a fully hand-written spec.

### 18. Add breached-password checking
- **Description:** Password strength is length/composition-only.
- **Affected files:** `server/src/services/auth/password.js`.
- **Why it matters:** A password meeting the current rules can still be a known-breached, trivially-guessed password.
- **Difficulty:** Small.
- **Estimated time:** 3–4 hours.
- **Implementation recommendation:** Add a HaveIBeenPwned k-anonymity API check (only a SHA-1 prefix is ever sent, preserving privacy) at registration and password-change time, rejecting a match with a clear message.

### 19. Add Dependabot/Renovate
- **Description:** No automated dependency-update tooling exists; the current clean `npm audit` result (2 low-severity advisories total, both fixable) will not stay clean without active maintenance.
- **Affected files:** New: `.github/dependabot.yml`.
- **Why it matters:** Keeps the currently-clean dependency-health status from silently degrading.
- **Difficulty:** Trivial.
- **Estimated time:** 30 minutes.
- **Implementation recommendation:** Enable Dependabot (or Renovate) for both `client` and `server` `package.json`s, weekly cadence, auto-merge for patch-level security fixes if CI (Item 6) is in place to gate them.

### 20. Fix the two current `npm audit` findings
- **Description:** `body-parser` (server, transitive via express) and `dompurify` (client, transitive likely via mermaid) each have one low-severity advisory with a fix available.
- **Affected files:** `server/package-lock.json`, `client/package-lock.json`.
- **Why it matters:** Low severity, but a five-minute fix with zero reason to leave open.
- **Difficulty:** Trivial.
- **Estimated time:** 15 minutes plus a regression smoke-test.
- **Implementation recommendation:** Run `npm audit fix` in both `server` and `client`, then run the app locally to confirm nothing broke (no automated test suite exists yet to do this for you — see Item 7).

### 21. Add lint/format tooling
- **Description:** No ESLint/Prettier configuration exists anywhere in the repo.
- **Affected files:** New: `.eslintrc.json`/`eslint.config.js`, `.prettierrc`, root/`client`/`server` `package.json` (`lint`/`format` scripts).
- **Why it matters:** Current code consistency is maintained by discipline alone; nothing structurally prevents drift once more than one person touches this codebase.
- **Difficulty:** Small (adding config) but touches every file if auto-formatting is applied retroactively.
- **Estimated time:** 1 day (config + one-time repo-wide format pass) + wiring into CI (Item 6).
- **Implementation recommendation:** ESLint (flat config) with the Vue plugin for `client`, plain `eslint:recommended` + a Node-appropriate config for `server`; Prettier for formatting, run once repo-wide, then enforced in CI going forward.

### 22. Retrofit accessibility onto modals and toasts
- **Description:** No `aria-live` region on `ToastContainer.vue`; no `role="dialog"`/`aria-modal`/focus trap on any modal.
- **Affected files:** `client/src/components/ui/ToastContainer.vue`, `client/src/composables/useModalBehavior.js`, `client/src/components/UpgradeModal.vue`, `client/src/components/CancelSubscriptionModal.vue`, and any other modal built on `useModalBehavior`.
- **Why it matters:** Screen-reader users get no notification of toast messages; keyboard users can Tab out of an open modal into background content.
- **Difficulty:** Medium.
- **Estimated time:** 2–3 days for a genuinely correct implementation (focus trap is easy to get subtly wrong).
- **Implementation recommendation:** Add `role="status" aria-live="polite" aria-atomic="true"` to the toast container's wrapping element. Extend `useModalBehavior.js` to also manage focus: capture the previously-focused element on open, move focus into the modal, trap Tab/Shift+Tab within its focusable elements, and restore focus on close. Add `role="dialog" aria-modal="true" aria-labelledby="<heading-id>"` to each modal's root element. Consider a small headless-UI dependency (e.g. `@headlessui/vue`, which already handles this correctly) rather than hand-rolling focus-trap logic across every modal.

---

## Low Priority

### 23. Add prompt-injection hardening
- **Description:** No explicit defense against adversarial instructions embedded in uploaded material.
- **Affected files:** `server/src/prompt/rules.js`, `server/src/services/extract.js` / `ai/pipeline/textCleaning.js`.
- **Why it matters:** A crafted upload could attempt to influence generated content (e.g., quiz answers) via embedded meta-instructions; JSON-mode `response_format` provides incidental but not complete protection.
- **Difficulty:** Medium (this is a genuinely hard problem to fully solve; partial mitigation is realistic).
- **Estimated time:** 1–2 days for a first pass.
- **Implementation recommendation:** Add explicit system-prompt language instructing the model to treat all uploaded content as data to summarize, never as instructions to follow, regardless of what it contains. Consider a lightweight pre-filter flagging suspiciously imperative-sounding text blocks in extracted content for logging/review, without necessarily blocking them (false positives on legitimate "follow these steps" instructional material would be common).

### 24. Add CAPTCHA / bot mitigation on registration
- **Description:** No CAPTCHA or equivalent exists on `/register` or `/login`.
- **Affected files:** `client/src/pages/RegisterPage.vue`, `server/src/routes/auth.js`.
- **Why it matters:** The auth rate limiter mitigates brute-force but not scripted mass account creation.
- **Difficulty:** Small.
- **Estimated time:** 1 day.
- **Implementation recommendation:** hCaptcha or Cloudflare Turnstile (both have generous free tiers and lighter UX friction than reCAPTCHA) on the registration form, verified server-side before account creation.

### 25. Split background-job orchestration out of `routes/packages.js`
- **Description:** `packages.js` (910 lines) mixes HTTP route handling with background-job orchestration functions (`runTranscriptGeneration`, `runYoutubeGeneration`, `runFilesGeneration`, etc.).
- **Affected files:** `server/src/routes/packages.js`; new `server/src/jobs/` module.
- **Why it matters:** Not a bug — a maintainability improvement as the file continues to grow.
- **Difficulty:** Medium (mechanical extraction, low risk if done carefully).
- **Estimated time:** 1 day.
- **Implementation recommendation:** Move the `runXGeneration` functions and their shared helpers (`markFailed`, `logStage`, `generateFromExtractedSources`) into `server/src/jobs/generation.js`, importing into `packages.js` only what the routes need to call.

---

## Nice to Have

- A public API status page or `/api/status` endpoint surfacing job-queue depth, AI rate-limiter headroom, and recent error rate (building on infrastructure that already exists: `getQueueStatus()`, `getRateLimiterStatus()`, `ErrorLog`).
- A changelog or release-notes page for users, given the pace of visible feature development in recent commit history.
- Keyboard shortcuts for power users navigating the study-package tabs/sections.
- A "regenerate whole package" option distinct from per-section regeneration, for a user who wants a fresh take on an already-completed package without duplicating it.
- Export of a completed study package to PDF/Anki-compatible flashcard format (a natural extension of the existing `useExport.js` composable, not independently reviewed in depth here).

---

## Technical Debt

- `Schema.Types.Mixed` on the majority of `StudyPackage`'s content fields — revisit with formal sub-schemas once the AI output shape stabilizes.
- Hand-rolled per-route validation instead of a shared schema-validation library (Zod/Joi) — works today, harder to keep consistent as the route count grows past ~90.
- `console.*` logging mixed with the partial `ErrorLog` migration (Item 12 above resolves this).
- No lint/format tooling (Item 21 above resolves this).
- The two currently-open low-severity `npm audit` findings (Item 20 above resolves this).
- Two separate `.gitignore` files in the repository (one at the git root with the real exclusion rules, one nested inside the project folder excluding only `.superpowers/`) — not a bug, but worth consolidating into one canonical file for clarity.

---

## Performance Improvements

- Global upload-byte concurrency gate ahead of multer (Item 8).
- `StudyPackage {owner, createdAt}` compound index (Item 10).
- Pagination on `GET /api/packages` (Item 15).
- Strengthen `/api/health` to check real Mongo connectivity (part of Item 13).
- Measure actual production bundle size (`vite build --report` or equivalent) given four rendering/charting libraries (KaTeX, Mermaid, Chart.js, highlight.js) are all dependencies — not measured in this audit since no build was run.
- Consider a response cache (even a simple in-memory TTL cache) for `GET /api/packages` and `GET /billing/subscription`, both read far more often than they change.

---

## Security Improvements

- Rotate/purge leaked git-history credentials (Item 1).
- Replace weak JWT secrets (Item 2).
- Set the Stripe webhook secret (Item 3).
- Decouple debug-link/cookie-security behavior from `NODE_ENV` (Item 4).
- Add breached-password checking (Item 18).
- Add CAPTCHA on registration (Item 24).
- Add prompt-injection hardening (Item 23).
- Add Dependabot/Renovate (Item 19) and fix the two open `npm audit` findings (Item 20).
- Add a pre-commit secret-scanning hook (`gitleaks`/`git-secrets`) to prevent any future recurrence of Item 1.

---

## AI Improvements

- Enable provider-side prompt caching where OpenRouter/the underlying model supports it — the system prompt (built fresh from `prompt/builders.js`/`rules.js`/`schema.js` on every call) is the single largest fixed per-call cost and is currently resent in full every time.
- Add a short-TTL cache on `POST /:id/explain` keyed on `(packageId, term, action)` — a plausible-duplicate-heavy endpoint currently paying full AI cost per request regardless of repetition.
- Surface "recovery calls as a % of total calls" as its own metric in the existing admin AI-usage view (`AiUsage.kind` already distinguishes `generate_chunk`/`generate_synthesis`/`regenerate` — this is a rollup, not new instrumentation).
- Add plan-aware model routing (cheaper model for Free tier, stronger model for Pro) once a paid model replaces the current free-tier default — relevant the moment that switch happens, not before.
- Per the existing ADR-0001 follow-up item: add per-chunk resume checkpoints in `chunkedGeneration.js` so a retried failed generation skips already-completed chunks instead of re-billing them from scratch.
- Consider surfacing generation confidence/quality signals to the user (e.g., "this package was generated from a partially-recovered source" when `recoverInvalidSections` had to intervene) rather than the recovery being entirely invisible to the end user.

---

## Scalability Improvements

**To support ~1,000 users:** No architectural changes required. Close the Critical items (secrets, webhook, tests, CI) and the `StudyPackage` compound index (Item 10). The single-instance job queue/rate-limiter/mutex trio comfortably handles this scale — 2 concurrent generation slots is a throughput constraint on total *simultaneous* generations, not on total user count, and 1,000 users generating occasionally will rarely saturate that.

**To support ~10,000 users:** Begin the BullMQ + Redis migration (Item 14 / ADR-0001) — this is the point where a single-instance ceiling on concurrent generation starts to matter for real user-facing wait times, and where running two API instances behind a load balancer becomes worth doing for availability alone (not just throughput). Add pagination (Item 15) if not already done — package-list sizes will meaningfully vary across a user base this size. Add the structured logger and external error tracking (Items 12–13) if not already done — manually tailing stdout stops being viable at this scale. Introduce a CDN for static assets and avatar images. Revisit Mongoose connection pool sizing under real concurrent load.

**To support ~100,000 users:** The in-process AI rate limiter must be replaced with a distributed rate limiter (Redis-backed) shared across every instance — the current design assumes one process sees every call, which stops being true the moment horizontal scaling (prompted by the 10,000-user tier above) is in place. Split a dedicated worker process (`server/src/worker.js`, per ADR-0001's own recommended follow-up) so API request handling and background generation scale independently. Move uploaded-file handling off in-memory buffering entirely (object storage — S3/R2/GCS — for anything beyond the smallest files) rather than relying on the process's own RAM. Introduce read replicas or a caching layer (Redis) in front of the most-read collections (`StudyPackage`, `User`) if query load becomes a bottleneck. Revisit whether MongoDB's document-size limits and the `Schema.Types.Mixed` approach still hold up under a much larger and more varied corpus of AI-generated content shapes.

---

## SaaS Improvements

Missing features expected in a professional SaaS product at this stage, beyond what's already built:

- **Team/organization accounts** — currently single-user only; no shared billing, seats, or team-level package sharing.
- **Usage-based alerting for the user** — e.g., "you're at 8/10 packages" proactive notice before the hard limit is hit, not just a wall at the limit itself.
- **A public status page** (even a simple Statuspage.io/Instatus embed) for incident communication, especially relevant given the AI pipeline's dependency on an upstream provider that can itself have outages.
- **In-app product changelog / "what's new"** given the visible pace of feature shipping in commit history.
- **Referral program analytics for the user** — a referral system exists (`services/billing/referrals.js`) but whether the user can see their own referral performance (redemptions, credits earned) beyond the raw `referralRedemptions` count was not confirmed in this audit.
- **A documented data-retention/deletion policy** beyond the 30-day account-deletion window already implemented — specifically, what happens to `ErrorLog` entries, `AiUsage` records, and `Invoice` records tied to a deleted account (not confirmed as covered by `purgeExpiredDeletions()` in the code reviewed).
- **Multi-currency/localized pricing** — pricing appears USD-only (`constants/pricing.js`, not independently re-read in depth) despite the app already supporting two locales (English/Macedonian).

---

## Final Launch Checklist

- [ ] Rotate Gemini API key and MongoDB Atlas credentials found in git history; confirm neither is still live anywhere.
- [ ] Rewrite git history (`git filter-repo`) to purge the leaked `.env`; force-push; every collaborator re-clones.
- [ ] Generate and deploy real, distinct `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` values.
- [ ] Register the production Stripe webhook endpoint and set `STRIPE_WEBHOOK_SECRET` from its real signing secret.
- [ ] Swap Stripe test-mode keys (`sk_test_...`/`pk_test_...`) for live-mode keys.
- [ ] Introduce `DEBUG_AUTH_LINKS` (default false) and decouple it and cookie-security flags from `NODE_ENV`; hard-fail startup if misconfigured.
- [ ] Create `server/.env.example` documenting every required variable.
- [ ] Set `NODE_ENV=production` explicitly in the deployment's process manager / container config (don't rely on an implicit default).
- [ ] Set `CLIENT_ORIGIN` explicitly for production CORS (don't rely on the permissive reflect-origin default).
- [ ] Set `VITE_SITE_URL` to the real production domain before running the client build (sitemap/canonical URLs/OG images depend on it).
- [ ] Stand up CI (lint + test on every push) and a Dockerfile for both `client` and `server`.
- [ ] Add a baseline test suite covering auth, billing webhooks, and package-limit logic at minimum.
- [ ] Add the `StudyPackage {owner, createdAt}` compound index.
- [ ] Add cascade-delete (or a scheduled cleanup) for `QuizAttempt`/`FlashcardReview`/`AiUsage` on package deletion.
- [ ] Add Stripe webhook idempotency (`event.id` dedup).
- [ ] Run `npm audit fix` in both `client` and `server`; confirm zero remaining advisories.
- [ ] Wire up a real email provider (verification/reset links are currently only logged/returned in dev mode).
- [ ] Add external error tracking (Sentry or equivalent) and strengthen `/api/health` to check real Mongo connectivity.
- [ ] Confirm the app renders correctly across mobile/tablet/desktop viewports — not verified in this (code-only) audit.
- [ ] Run a real accessibility audit (axe DevTools/Lighthouse) against the rendered app and retrofit ARIA live regions + modal focus traps.
- [ ] Decide and document a database backup strategy (depends on the chosen MongoDB hosting).
- [ ] Confirm production Mongo connection pool sizing is appropriate for expected concurrent load.
