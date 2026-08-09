# Production Readiness Audit

**Project:** LectureAI / Skripta — AI study-package generator
**Stack:** Vue 3 + Vite SPA (`client/`), Express 4 + Mongoose 8 API (`server/`), MongoDB, Stripe, Resend, provider-abstracted AI (Gemini default, OpenRouter fallback).
**Audit date:** 2026-08-09
**Auditor:** Senior engineering review (static + flow tracing, evidence-based)

> **Scope & method.** Every finding below cites concrete files/lines traced during the review. I read the full request/generation/recovery flow end-to-end (`routes/packages.js` → `services/jobQueue.js` → `ai/**` → providers → checkpoints → recovery sweep), the complete auth surface (`routes/auth.js`, middleware, token services), the Stripe webhook path, all Mongoose models, and the frontend rendering/polling layer. **What I did *not* do:** run the app or perform live visual QA of every page in a browser. Frontend/UX findings are therefore code-derived; items that genuinely require a running browser (pixel overflow, real device breakpoints) are flagged as *potential* and listed as a required manual pass, not asserted as confirmed defects. I distinguish **Confirmed** (provable from code) from **Risk/Potential** (plausible but not proven) throughout, per the audit rules.
>
> **Headline:** this is a genuinely mature, well-engineered codebase — provider abstraction, checkpointed/resumable generation, idempotent Stripe webhooks, hashed opaque refresh tokens, soft-validated AI output with per-section recovery, TTL indexes, a 44-file backend test suite, and CI with secret scanning. The blockers are **operational and economic**, not correctness of the happy path: (1) the whole runtime is **single-instance-only** by construction, (2) there is **no per-user AI cost ceiling**, and (3) a few real state-machine gaps (stranded assessment jobs) and one orphaned parallel codebase (`engine/`).

---

## 1. Executive Summary

**Overall production readiness score: 7.0 / 10**

Strong enough to launch to real paying users **on a single instance with a cost guardrail added**; not yet safe to scale horizontally, and carrying a small number of real reliability/cost defects that should be fixed first.

**Critical blockers (P0) — 3**

- **C1 — Single-instance architecture.** Job queue, AI rate limiter, per-user mutex, boot reconciliation, and the recovery sweep all live in process memory; avatars persist to local disk. Running 2+ instances causes **duplicate generation, double AI billing, cross-instance job corruption, and lost sessions**. (Confirmed; also documented in `docs/adr/0001`, `docs/adr/0002`.)
- **C2 — No per-user AI spend ceiling.** `explain`, `regenerate`, and `generate-assessment` fire real AI calls with **no quota accounting**; `AiUsage` is logged but never enforced. A single authenticated user can drive unbounded provider cost. (Confirmed.)
- **C3 — Stranded assessment generation.** If the process restarts/crashes while `assessmentStatus === "generating"`, nothing ever resumes it and the client polls forever; re-calling the endpoint is a no-op. **Permanent stuck state, no user recovery path.** (Confirmed.)

**High-risk issues (P1) — 6:** orphaned Python `engine/` parallel codebase; cross-provider model-id misconfiguration bug; recovery-sweep duplicate-enqueue window; rate-limiter defaults far below real provider capacity; client has effectively no automated test coverage; `uncaughtException`/`unhandledRejection` kept-alive policy can leave the process in an undefined state.

**Medium-risk issues — 9** (see §14). **Low-risk issues — 8** (see §14).

**Confirmed bugs:** 5 · **High-risk architectural/operational:** 6 · **Medium:** 9 · **Low:** 8.

**Is this production ready: NO** — but narrowly. Fix C2 and C3, formally constrain deployment to one instance (or start the durable-queue work), and this becomes a **YES** for a single-instance launch. See §14 for the ordered path and §15 for the go-live checklist.

---

## 2. Critical Bugs

Format: ID · Severity · File · Location · Problem · Why it matters · Reproduction · Recommended fix.

---

### BUG-01 — Stranded assessment generation never recovers
- **Severity:** High (Confirmed)
- **File:** `server/src/routes/packages.js`
- **Location:** `runAssessmentGeneration` (~L696) and `POST /:id/generate-assessment` (~L1111); recovery services `services/reconcileJobs.js`, `services/recoverySweep.js`.
- **Problem:** `generate-assessment` sets `assessmentStatus = "generating"` then enqueues an in-process job. If the server restarts/crashes before that job finishes, the job is lost (in-memory queue). `reconcileStrandedJobs()` only looks at the main `status` field (`queued/extracting/generating/saving`); `sweepPendingRecovery()` only handles main `status`, `waiting_for_ai`, and `teachingSynthesisStatus === "degraded"`. **Neither touches `assessmentStatus`.** On re-open the client keeps polling (`isAwaitingDeferredWork` treats `assessmentStatus === "generating"` as active), and re-POSTing returns `202 {assessmentStatus:"generating"}` without re-enqueuing (the `doc.assessmentStatus === "generating"` guard).
- **Why it matters:** Any deploy/restart during assessment generation permanently bricks the quiz/flashcards/practice tabs for affected packages, with no user-facing recovery. Deploys are routine; this will happen.
- **Reproduction:** Open a completed package → open the Quiz tab (triggers assessment) → restart the server within the generation window → reopen the package. Assessment tab spins forever; retry is a no-op.
- **Fix:** (a) In `reconcileStrandedJobs()` add a pass: `assessmentStatus:"generating"` → reset to `pending` (or re-enqueue `runAssessmentGeneration`). (b) Add a stale-guard in the route: if `assessmentStatus==="generating"` but no active job and last-updated older than N minutes, allow re-enqueue. Track an `assessmentStartedAt` timestamp to detect staleness.

---

### BUG-02 — Unbounded per-user AI cost (no quota on explain/regenerate/assessment)
- **Severity:** High (Confirmed) — economic/abuse
- **File:** `server/src/routes/packages.js`, `server/src/models/AiUsage.js`, `server/src/services/subscription.js`
- **Location:** `POST /:id/explain` (~L1143), `POST /:id/regenerate` (~L1068), `POST /:id/generate-assessment` (~L1111). Quota logic in `assertPackageLimit` only.
- **Problem:** The only enforced quota is **package count** (`assertPackageLimit`). `explain`, `regenerate`, and repeat `generate-assessment` all make real, billed AI calls with no accounting. `AiUsage` records every call (good) but is consumed **only** by admin reporting/analytics (`routes/admin/reports.js`, `routes/analytics.js`, `services/admin/*`), never as an enforcement gate. The global `rateLimiter.js` throttles *throughput* process-wide but does not cap *per-user cost*, and `planAwareLimiter` caps request rate, not tokens.
- **Why it matters:** A single free-tier user (or a stolen token) can loop `explain`/`regenerate` and run up arbitrary provider spend. With a metered provider this is a direct financial-loss and denial-of-wallet vector.
- **Reproduction:** Authenticate as any user; script repeated `POST /packages/:id/explain`. Nothing stops it beyond global throttling shared across *all* users (which itself becomes a DoS on other users' generation).
- **Fix:** Introduce a per-user rolling AI budget (calls and/or tokens per day, per plan) enforced *before* the call — a middleware or a check in `callAi.js`/route layer that reads recent `AiUsage` (`AiUsage.index({owner:1, createdAt:-1})` already exists) or a counter on `User`. Return `429`/`402` with an upgrade hint when exceeded. Tie limits into `PLAN_LIMITS`.

---

### BUG-03 — Cross-provider fallback uses a non-prefixed model id (OpenRouter breaks)
- **Severity:** Medium–High (Confirmed, config-dependent)
- **File:** `server/src/ai/provider/openrouter.js`
- **Location:** L~56 `const MODEL = process.env.GEMINI_MODEL || process.env.OPENROUTER_MODEL;` and `FALLBACK_MODEL` likewise.
- **Problem:** The OpenRouter client reads `GEMINI_MODEL` *first*. In the default configuration (`AI_PROVIDER=gemini`, `GEMINI_MODEL=gemini-2.5-flash`), if OpenRouter is configured as the cross-provider fallback (`getFallbackProvider()`), it will attempt to call OpenRouter with model id `gemini-2.5-flash` — a **bare, non-provider-prefixed id** that OpenRouter rejects with `400 "not a valid model ID"` (this exact failure is documented in the file's own header comment for a prior incident). So the *last-resort* cross-provider fallback — the thing meant to save a generation when Gemini's quota is exhausted — silently fails on every call.
- **Why it matters:** Defeats the cross-provider resilience the pipeline advertises, precisely when it's needed (quota exhaustion).
- **Reproduction:** Set `AI_PROVIDER=gemini`, `GEMINI_MODEL=gemini-2.5-flash`, configure `OPENROUTER_API_KEY`. Exhaust Gemini quota → `callAi` falls to OpenRouter → 400 on a bare gemini id.
- **Fix:** Make each provider read only its own model env vars: OpenRouter should use `OPENROUTER_MODEL`/`OPENROUTER_FALLBACK_MODEL` only (drop the `GEMINI_MODEL ||` prefix). Add a boot-time validation that an OpenRouter model id contains a `/`.

---

### BUG-04 — Recovery sweep can double-enqueue the same package
- **Severity:** Medium (Risk, Confirmed window)
- **File:** `server/src/services/recoverySweep.js`
- **Location:** `sweepPendingRecovery()` (~L100) and `resumeWaitingForAi()` (~L70).
- **Problem:** The sweep queries for `status:"waiting_for_ai"` / pending-checkpoint packages and enqueues a resume job. The status is only flipped to `"queued"` *inside the job when it runs*, not at enqueue time. If a sweep tick fires again before a queued resume job starts executing (queue busy with other work), the same package is selected and enqueued **again** → duplicate generation + duplicate AI billing for the same sources. The 10-minute interval makes this unlikely single-instance but not impossible under load; it is **guaranteed** with multiple instances (see C1).
- **Why it matters:** Duplicate paid AI work; concurrent writes to the same document's checkpoints.
- **Reproduction:** Saturate the 2-slot queue with long jobs, put a package into `waiting_for_ai`, let two sweep ticks elapse before the resume job starts.
- **Fix:** Atomically claim before enqueue: `updateOne({_id, status:"waiting_for_ai"}, {status:"queued"})` and only enqueue if `modifiedCount===1`. Same guard for the pending-section path (e.g. a `recoveryClaimedAt` marker).

---

### BUG-05 — `uncaughtException` keeps the process alive in a possibly-corrupt state
- **Severity:** Medium (Confirmed, deliberate but risky)
- **File:** `server/src/index.js`
- **Location:** L24–29.
- **Problem:** Both `unhandledRejection` and `uncaughtException` are logged and swallowed to "keep serving." Swallowing `unhandledRejection` is defensible (protects other users' in-flight jobs). Swallowing **`uncaughtException`** is explicitly discouraged by Node: after an uncaught exception the process may hold corrupted/undefined state (half-released locks, leaked handles), and continuing can produce silent data issues rather than a clean crash-and-restart.
- **Why it matters:** Trades a visible, recoverable crash for potential silent corruption.
- **Reproduction:** N/A (design review).
- **Fix:** For `uncaughtException`, log then perform a graceful shutdown + exit (let the orchestrator restart), rather than continuing. Keep the `unhandledRejection` keep-alive but consider draining. Pair with a real process supervisor (see §13). This is only safe to "keep alive" once the queue is durable (C1).

---

## 3. AI Pipeline Audit

The AI pipeline is the strongest part of the system. Full flow: **upload (`routes/packages.js`, multer memory) → extract (`services/extract.js`) → clean (`ai/pipeline/textCleaning.js`) → dedup/structure (`services/structuredLecture.js`, `ai/pipeline/buildStructuredLecture.js`) → chunk (`ai/pipeline/chunking.js`) → prompt (`prompt/*`) → generate (`ai/generation/*`) → validate (`packageValidator.js`) → repair (`recoveryManager.js`) → store (`StudyPackage`) → poll/render (client).**

**Reliability — strengths (confirmed):**
- **Two-tier retry with a single source of truth.** HTTP-transport retry (`provider/openrouter.js` `withRetry`, reused by `gemini.js`) and app-level JSON-validity retry (`pipeline/retryLoop.js`) both pull from `retryPolicy.js` (2s/5s/10s + ±20% jitter). Timeouts use real `AbortSignal.timeout()` (connection actually torn down, not just a race).
- **Correct 402/429/5xx handling.** `isQuotaExhaustion()` distinguishes transient 429 (retry) from genuine credit/quota exhaustion (`quotaExhausted`, non-retryable) for both providers; honors `Retry-After`. `content_filter`/`length` finish reasons are surfaced explicitly (`callAi.js` `assertNotTruncated`).
- **Model + provider fallback.** Per-provider primary→fallback model swap on timeout/incompatibility/quota; then cross-provider fallback in `callAi.js` (subject to BUG-03).
- **Concurrency bounded everywhere.** `runWithConcurrency` for chunk + recovery fan-out; global `rateLimiter.js` (RPM/TPM rolling window, serialized admission) in front of every call. No unbounded `Promise.all` over user-controlled sizes.
- **Checkpointing + resumability (excellent).** Per-source checkpoints (`services/generationCheckpoints.js`) persist the moment a source settles; `MAX_CHECKPOINT_ATTEMPTS=5` ceiling; boot reconciliation (`reconcileJobs.js`) and a recurring recovery sweep (`recoverySweep.js`) resume `pending`/`waiting_for_ai`/`degraded` work without re-billing completed sources. **Completed sections/chunks are preserved across failure** — a core requirement, met.
- **Malformed-response handling (excellent).** `jsonRepair.js` fixes under-escaped LaTeX backslashes with a carefully-reasoned macro heuristic, brace-balances truncated output, and salvages partial arrays; chunk generation salvages usable chapters even from truncated responses.
- **Cost controls present.** Content-addressed cross-user response cache (`responseCache.js` + `AiResponseCache`, 30-day TTL) with a cache hit costing zero rate-limit budget; upload-time dedup clones an identical prior package instead of regenerating; deferred ASSESSMENT (only TEACHING runs at upload; quiz/flashcards on demand) is a real, deliberate cost/latency lever.

**Reliability/scale/cost issues (see also §2):**
1. **Quota exhaustion under many concurrent users (C1 core).** `rateLimiter.js` is per-process. Two instances = two independent RPM/TPM windows → combined request rate can exceed the key's real limit → provider-side 429/quota. The limiter cannot protect a shared provider key across instances.
2. **Rate-limiter defaults are unrealistic (P1).** `OPENROUTER_RPM_LIMIT` defaults to **10 rpm**, TPM 250k. If envs aren't tuned to the real key, throughput is throttled to a crawl (queued waits) under even modest concurrency. Must be set per environment; there's no validation that they were.
3. **No per-user AI ceiling (BUG-02).**
4. **Stranded assessment (BUG-01).**
5. **Cross-provider fallback broken by config (BUG-03).**
6. **Recovery double-enqueue window (BUG-04).**
7. **Unnecessary AI calls — minor.** `regenerate` and `explain` re-derive from `raw_transcript`; assessment already correctly derives from the distilled summary. No obvious redundant call in the happy path. The main *avoidable* spend is unbounded user-triggered regen/explain (BUG-02), not pipeline waste.

**Study Notes content fidelity (upload → stored → rendered):**
- Extraction preserves text, embedded images (manifest with global `IMG<n>` ids, capped at 30), PDF page cap (60), image byte/pixel caps (decompression-bomb safe). Subtitle/PDF/DOCX/PPTX all covered.
- Structure-aware chunking uses **real detected headings/sections** as chunk boundaries for single-file layout-detected uploads (`flattenStructuredSections`) — boundaries never land mid-topic; the model is instructed to preserve titles/order.
- Formulas/math/code/tables/diagrams: the renderer (`useMarkdown.js` + `useLatex.js` + `MermaidDiagram.vue`) supports KaTeX ($…$/$$…$$), GFM pipe tables, fenced code with hljs highlighting, callout boxes, Mermaid, and safe inline formatting. `jsonRepair` specifically protects LaTeX backslashes end-to-end. Special characters handled via escape-first rendering.
- **Content-completeness risk (Potential, inherent to LLMs):** the system is summary-first ("distilled summary" feeds synthesis/assessment). This is the right cost design, but it means ASSESSMENT and recovered sections derive from the *summary*, not the raw source — acceptable and documented, but worth a quality spot-check that worked examples/terminology aren't thinned on very dense technical material. Hallucination/omission are mitigated by soft validation + recovery but not eliminated; there is no automated fidelity check comparing output coverage against source (a possible future guardrail, not a blocker).

---

## 4. Frontend Audit

Vue 3 SPA, Pinia, Vue Router, SSR/prerender pipeline, Tailwind v4. Component inventory is broad and well-organized (`ui/`, `admin/`, `marketing/`, `generation/`, `dashboard/`). Code-derived findings:

| Page / component | Problem | Impact | Recommended fix |
|---|---|---|---|
| `services/api.js` (interceptor) | `useI18n().t(...)` is called inside the axios **error interceptor** (outside a component `setup()`). If `useI18n` relies on Vue `inject`, this can return a fallback or warn outside an active component instance. (Risk) | Error messages may not localize / console warnings | Resolve the translator via the store/singleton, not a composable, in non-setup contexts. |
| `StudyPackagePage.vue` | Polling state machine is thorough (handles `waiting_for_ai`, pending sections, degraded synthesis, 404, backoff, reconnect). But it will **poll forever** on stranded `assessmentStatus:"generating"` (BUG-01 root cause on server). | Infinite spinner on the assessment tab after a restart | Fix server-side (BUG-01); optionally add a client timeout → "retry" affordance. |
| `client/_probe.mjs` | 0-byte stray file committed at client root. | Dead file / confusion | Delete. |
| Client test coverage | Only `e2e/upload-generate.spec.js` (1 spec) + `_probe`. No unit/component tests for the hand-rolled markdown/LaTeX renderer, quiz scoring, or stores. | Regressions in the renderer (the highest-risk client code) ship undetected | Add Vitest + Vue Test Utils for `useMarkdown`/`useLatex`/`useAnswerChecking` at minimum. |
| Whole UI | **No live visual QA performed in this audit.** Overflow/truncation/`…`/broken-image/mobile-breakpoint/contrast issues cannot be confirmed from code. | Unknown polish gaps | Run the manual UI pass in §15 (desktop + mobile + tablet) before launch. |
| States coverage (positive) | `ui/EmptyState.vue`, loading branches, `failed`/`waiting_for_ai`/`degraded` states, toast system, cookie consent, and `NotFoundPage` all exist. | — | — |
| Accessibility | Not verified (no axe/lighthouse run in this audit). KaTeX/Mermaid output and `v-html` blocks need an a11y pass (headings order, alt text, focus states, color-only signals in callouts). | Potential a11y gaps | Run Lighthouse/axe; verify callouts aren't color-only (they use an uppercase label too — good sign). |

**XSS surface (important, Confirmed acceptable):** study content and chat replies are injected via `v-html` after passing through `renderMarkdown`/`renderInline`. The renderer escapes-first (`renderLatexSegments` HTML-escapes all non-math text), gates URLs with `isSafeUrl` (blocks `javascript:`), and attribute-escapes `src`/`href`/`alt`. This is careful and appears correct, but it is a **hand-rolled sanitizer**, so its safety depends entirely on regex correctness. **Recommendation (defense-in-depth):** run the final HTML through DOMPurify before `v-html`. Not a confirmed hole; a hardening step.

---

## 5. Backend Audit

Express 4 ESM, layered `routes/ → services/ → models/`, centralized error handler, structured pino logging with per-request ids.

**Strengths (confirmed):**
- **Middleware order is correct and deliberate:** `helmet` (explicit CSP), `compression`, request logger, credentialed `cors`, `cookieParser`, **raw-body Stripe webhook mounted before `express.json`**, global `planAwareLimiter` on `/api`, static `/uploads`, real DB-connectivity `/api/health`.
- **Validation at the boundary:** file **magic-byte** verification (`verifyFileSignature` via `file-type`) before any parser touches the buffer; transcript length bounds; title/subject bounds; email via `validator`; password strength; per-file/per-package plan limits enforced server-side (not trusted from client).
- **Upload memory safety:** `uploadConcurrencyGate` rejects new uploads past a process-wide in-flight-bytes ceiling before multer buffers; multer hard caps (50 files / 250MB); extraction runs one-at-a-time with per-file `withTimeout`.
- **Race safety within a process:** `withLock(userId)` wraps count-then-create so quota checks can't be raced; refresh-token writes use atomic `$push/$slice` and `$pull` (no read-modify-write lost updates).
- **Error hygiene:** `httpError.respondError` never leaks internals; `userFacing` flag controls message exposure; CastError → 400.
- **Graceful shutdown** on SIGTERM/SIGINT (drains HTTP, closes Mongo, 15s force-exit).

**Issues:**
- **B1 (Confirmed).** In-process job queue / mutex / rate limiter = single-instance only (C1).
- **B2 (Confirmed).** `console.log`/`console.error` (29 occurrences in `server/src`) coexist with the structured pino logger — inconsistent, and pipeline stage logs bypass log levels/redaction. Route to the logger for uniformity and prod log control.
- **B3 (Risk).** `explain` (and `regenerate`) are **synchronous** AI calls in the request/response cycle (30s/90s timeouts). They don't consume a queue slot, so many concurrent explains can spike provider load and event-loop pressure independent of the 2-slot generation cap. Combined with BUG-02, this is the main synchronous-cost surface. Consider the queue or a tighter dedicated limiter.
- **B4 (Low).** `verify-email` / `verify-email-change` lack the tighter `authLimiter` (they rely on the global limiter + 256-bit opaque tokens). Brute force is infeasible; adding the limiter is cheap defense-in-depth.
- **B5 (Low).** `og.js`, `contact.js`, `support.js` not individually deep-read here; contact/support accept public input — confirm rate-limiting and length caps (contact has a 2-year TTL model, suggesting spam is anticipated).

---

## 6. Database Audit

MongoDB via Mongoose 8. **Schema/index coverage is genuinely good.**

**Indexes (confirmed present):**
- `StudyPackage`: `{owner, deletedAt, createdAt:-1}` compound (drives the cursor-paginated list + `deletedAt` filter), plus `deletedAt`, `metadata.video_title/subject/material_category`, status. Cursor pagination (not offset) is correct for stability.
- `User`: unique `email`; `plan/role/banned/stripeCustomerId/stripeSubscriptionId/deletionScheduledAt`; unique-sparse `referralCode`; unique-sparse compound on `connectedAccounts.provider+providerAccountId`; indexed token hashes.
- `AiResponseCache`: unique `promptHash` + **TTL 30d** on `createdAt`.
- `ErrorLog`: **TTL 90d**. `ContactMessage`/`SupportTicket`: **TTL 2y**. `ProcessedWebhookEvent`: **TTL 30d** (Stripe idempotency). `DailyActivity`: unique `{owner,date}`. `FlashcardReview`: unique `{owner,package,cardIndex}`. `StructuredLecture`: unique `{owner,contentHash}`.

**Relationships/consistency:**
- Soft-delete (`deletedAt`) with a 30-day trash window + `purgeDeletedPackages` cascade; account deletion scheduled + `purgeExpiredDeletions`. Both run on an hourly `setInterval` in-process (C1: won't run if that one instance is down; fine single-instance).
- **D1 (Medium, acknowledged in code).** Deleting a package does **not** cascade-clean `QuizAttempt`/`FlashcardReview`/`AiUsage` until the 30-day purge; a restore intentionally doesn't restore progress. Documented tradeoff, but orphan analytics rows accumulate for 30 days and restore is lossy. Acceptable; note for product.
- **D2 (Medium).** `StudyPackage` uses `Schema.Types.Mixed` for AI-shaped content — flexible and intentional, but Mixed fields aren't change-tracked unless `markModified` is used. The code mostly writes via `updateOne({...pkg})` (safe), but any future `doc.set()`/`doc.save()` on nested Mixed content risks silent no-writes. Keep the "spread into updateOne" pattern.
- **D3 (Low).** No transactions anywhere (single-document updates only, so mostly fine). The one multi-doc invariant — quota-count-then-create — is guarded by the in-process mutex, which is **not** cross-instance safe (C1). A unique/atomic approach would be needed at scale.
- **Query efficiency:** list endpoints project narrowly and paginate; `/stats` and `/me` use aggregation instead of over-fetching. No obvious N+1 in the hot paths reviewed.

---

## 7. Security Audit

**Authentication (excellent, confirmed):** bcrypt (12 rounds); short-lived JWT access token (plan claim) + **opaque, hashed** refresh token in httpOnly cookie; max 10 sessions (atomic `$slice`); per-account lockout + IP `authLimiter` (20/15min); generic responses to prevent user enumeration (`forgot-password`, `login`); OAuth-only accounts handled; email-change requires verify-before-swap; password reset/change revokes all sessions; banned check at login *and* on every request (`requireAuth` + `syncEffectivePlan`). The removed self-serve `/upgrade` stub is noted (good).

**Authorization (confirmed):** admin surface gated by `requireAuth` → `requireAdmin` at the router level (`routes/admin/index.js`); plan-gating via `requireActiveSubscription`/`PLAN_LIMITS`, kept distinct from admin. `ownershipScoping.test.js` exists — user-isolation is tested.

**IDOR / user isolation (confirmed strong):** every package/quiz/flashcard/analytics query is scoped by `owner: req.userId` (verified in `packages.js`, `analytics.js`). Soft-deleted docs 404 for normal access.

**CSRF (confirmed correct):** double-submit cookie scoped to the two cookie-only routes (`/refresh`, `/logout`); Bearer routes are inherently CSRF-immune (in-memory token). Cookie path/maxAge reasoning is sound.

**XSS:** access token in memory only (not localStorage); explicit CSP in `helmet`. `v-html` renderer is escape-first but hand-rolled — add DOMPurify (see §4). CSP allows `'unsafe-inline'` for scripts (needed for JSON-LD via SSR) — a known, documented narrowing tradeoff; tighten with nonces later.

**Injection:** Mongoose (no string-concatenated queries seen); file parsers fed verified buffers; no `eval`/child_process in the reviewed paths.

**File uploads (confirmed safe):** magic-byte verification, MIME allow-list, size/pixel/page caps, memory-only + in-flight ceiling, avatars re-encoded to 256×256 webp.

**Secrets (confirmed):** `server/.env` is **git-ignored** (`git check-ignore` passes) and there's a `pre-commit` secret scan (`scan-staged-secrets.mjs`) *and* CI gitleaks (full history). Server hard-fails at boot without JWT secrets and refuses `DEBUG_AUTH_LINKS`/`ALLOW_INSECURE_COOKIES` under `NODE_ENV=production`. Strong posture.

**API abuse / rate limiting:** global `/api` limiter + tighter auth limiter. **Gap:** no per-user AI-cost limiter (BUG-02) — the most impactful security/cost gap.

**Admin permissions:** correctly layered; admin actions logged (`AdminActionLog`, `auditLogging.test.js`).

**Net:** security is a strength. The one material gap is economic abuse (BUG-02), plus the DOMPurify hardening.

---

## 8. Performance & Scalability

**100 users:** Fine on a single instance. 2-slot generation concurrency + deferred assessment + response cache + dedup keep provider pressure and latency reasonable, provided `OPENROUTER_RPM/TPM` (or Gemini) limits are tuned to the real key (default 10 rpm is too low — P1). Mongo indexes are adequate.

**1,000 users:** Single instance becomes the bottleneck. Generation throughput is capped at 2 concurrent jobs + the per-process rate limiter; queue depth and wait times grow. Still *workable* with vertical scaling and tuned limits, but no headroom and a single point of failure. Synchronous `explain` calls (B3) add uncapped request-path load.

**10,000 users:** **Not achievable on the current architecture.** Horizontal scaling is blocked by:
- In-process job queue (`jobQueue.js`) — jobs not visible across instances; a restart drops them; boot reconciliation would fight other live instances (`reconcileJobs.js` own caveat).
- In-process rate limiter — can't protect a shared provider key across instances → quota blowout.
- In-process mutex (`utils/mutex.js`) — quota race protection fails cross-instance.
- Recovery sweep runs on every instance → duplicate recovery/generation (BUG-04 amplified).
- Avatars on local disk (`docs/adr/0002`) — breaks with >1 instance or ephemeral filesystems.
- Hourly purges via `setInterval` — would run redundantly per instance.

**What must change to scale (aligns with the repo's own ADRs):**
1. **Durable, distributed job queue** (BullMQ + Redis) — ADR-0001. Move generation, recovery sweep, reconciliation, and assessment jobs onto it; add a distributed lock for claims (fixes BUG-04 and the C1 corruption).
2. **Distributed rate limiting** (Redis token bucket) shared across instances for the provider key.
3. **Object storage for avatars/uploads** (S3-compatible) — ADR-0002.
4. **Externalize scheduled maintenance** (a single leader/cron, not per-instance `setInterval`).
5. **Per-user AI budget in shared store** (BUG-02).

**Other perf notes:** `compression()` is on (good, given large package payloads). `/me` runs two aggregations per call (a `$strLenCP` sum over `raw_transcript` for storage usage) on every authenticated app load — acceptable now, but cache or precompute if it shows up hot.

---

## 9. AI Cost Optimization

**Already implemented (keep):** deferred ASSESSMENT; cross-user content-addressed response cache (30d TTL, zero-budget hits); upload-time dedup/clone of identical content; distilled-summary-driven synthesis/assessment (never re-sends raw transcript); salvaging partial/truncated responses instead of re-calling; checkpointed resume that never re-bills completed sources; chunk sizing by combined text+image token budget.

**Opportunities (without sacrificing study-notes quality):**
1. **Cap user-triggered spend (BUG-02)** — the single biggest lever; today spend is unbounded per user.
2. **Fix the `10 rpm` default risk** — mistuned limits cause *retries* (waste) or throttling; set real values and validate at boot.
3. **De-duplicate near-identical prompts** — cache keys are exact-match. Optionally normalize whitespace/ordering further to raise hit rate (low effort, `responseCache.hashPrompt`).
4. **Batch/short-circuit `explain`** — cache explain results per `(packageId, term, action)`; identical explain requests currently re-call.
5. **Consider a cheaper model tier for `explain`/`regenerate`** (they already use smaller `MAX_OUTPUT_TOKENS`; a cheaper model would cut cost with negligible quality impact for single-concept explanations).
6. **Avoid duplicate recovery generations (BUG-04)** — each duplicate is a full re-bill.

**Do not** reduce tokens by trimming source preservation, worked examples, or the summary-first structure — those are the quality backbone.

---

## 10. UX / Product Quality

Code-level signals are strong: rich in-page generation experience (`components/generation/*`), honest degraded/waiting/failed states, retry affordances, trash/restore, sessions management, referral/upgrade flows, i18n (en/mk), SEO/prerender, cookie consent, blog/legal content.

**Concerns:**
- **Stranded assessment (BUG-01)** is the worst UX failure: a permanent spinner with no recovery. Fix before launch.
- **Rate-limiter throttling UX:** if limits are mistuned low, users see long "generating" waits with no explanation of queueing. Consider surfacing queue position/ETA (queue metadata already exists in `getQueueStatus`).
- **`explain`/`regenerate` have no per-user feedback when globally throttled** — they can appear to hang. Surface a "busy, retrying" state.
- **Manual polish pass required** (not verified here): overflow/truncation on long titles, code blocks on mobile, KaTeX horizontal scroll (a wrap exists — good), Mermaid on small screens, empty-state copy, broken-image fallbacks for OAuth avatar CDNs.

---

## 11. Code Quality

**Strengths:** small composable units; single-source-of-truth refactors (retry policy, retry loop, concurrency runner, prompt fragments) explicitly consolidating prior duplication; exceptionally thorough "why" comments; 44 backend test files including integration (auth lifecycle, webhooks, ownership scoping, pagination); consistent naming; ESM throughout; only **1** TODO-ish comment (a false positive).

**Debt / issues:**
- **Q1 (High) — Orphaned parallel codebase.** `engine/` is a complete Python FastAPI reimplementation of the pipeline (extraction, generation, Gemini provider, jobs, prompts, validators) with its own tests and `.venv`. It is **committed (56 tracked files)** but **not wired into anything**: `server/src/engine/client.js` (the only bridge) is imported nowhere except its own test, and `docker-compose.yml` doesn't run it. It is dead code representing an unfinished migration. **Decide: complete the migration or delete `engine/` + `server/src/engine/client.js`.** Leaving it rots, confuses onboarding, and doubles the surface to reason about. (`CLAUDE.md` doesn't even mention it.)
- **Q2 (Low)** — mixed `console.*` vs pino (B2).
- **Q3 (Low)** — stray `client/_probe.mjs` (0 bytes).
- **Q4 (Low)** — multiple overlapping planning/audit docs at repo root (`PRODUCTION_AUDIT.md`, `PRODUCTION_READINESS_AUDIT.md`, `PRODUCTION_TODO.md`, `production_tasks.md` (208KB), `UX_AI_OPTIMIZATION_PLAN.md`). Consolidate to avoid drift; `CLAUDE.md` is already the reliable one (but is stale re: CI/Docker — see §13).

---

## 12. Missing Production Features

- **Per-user AI cost quota/metering enforcement** (BUG-02) — the top gap.
- **Durable/distributed job queue, distributed rate limit, object storage** — required for multi-instance (§8; ADR-0001/0002).
- **Assessment job reconciliation** (BUG-01).
- **Error reporting/APM** — `ErrorLog` model + admin views exist, but no external error tracker (Sentry) or metrics/APM/tracing. Health endpoints exist; no `/metrics`.
- **Client test suite** — effectively absent.
- **Automated study-notes fidelity checks** — no coverage guard against omission/hallucination (nice-to-have).
- **Backups/DR** — `docs/database-backup-strategy.md` referenced; verify it's implemented (Atlas backups / mongodump schedule).
- **DOMPurify** on rendered AI HTML (hardening).
- **Load/soak testing** for the generation pipeline under concurrency (not evidenced).

---

## 13. Environment & Deployment

**Present (better than `CLAUDE.md` claims — that doc is stale here):**
- **CI exists:** `.github/workflows/ci.yml` — gitleaks full-history secret scan + server `npm test` (with CI JWT secrets) + client build (incl. SSR prerender). Solid.
- **Containerization exists:** `server/Dockerfile`, `client/Dockerfile` + `client/nginx.conf`, `docker-compose.yml` (mongo + server + client, named volumes). Explicitly *local/staging parity, not a production manifest* (no replica set, no TLS, no secrets manager) — accurate self-description.
- **Config hard-fails** at boot for missing JWT secrets, and for dangerous dev flags under production; **CORS requires `CLIENT_ORIGIN` under production**; cookies `Secure` unless explicitly opted out (`cookieSecurity.js`); `trust proxy` set.
- **`.env` git-ignored + pre-commit secret scan.** `.env.example` files present for both sides.
- Migrations via `migrate-mongo` (one migration present).

**Gaps / actions:**
- **E1 (Medium).** No production orchestration/IaC (k8s manifests, PaaS config) and no process supervisor story beyond SIGTERM handling. `docker-compose` is not production-grade (single Mongo, no TLS). Define the real deploy target and **document the single-instance constraint explicitly** until C1 is resolved.
- **E2 (Medium).** No external error tracking / metrics (see §12).
- **E3 (Low).** `CLAUDE.md` states "no CI/Dockerfile" — now false; update to prevent bad decisions based on stale docs.
- **E4 (Low).** Validate `OPENROUTER_RPM_LIMIT/TPM` (and Gemini limits) are set to real values per environment (add a boot warning if left at defaults).
- **E5 (Low).** Confirm log destination/rotation in production (pino to stdout is fine if the platform captures it).
- **E6 (Low).** `robots.txt`, `security.txt`, `manifest.webmanifest`, favicons, sitemap generator, OG image generation all present — good.

---

## 14. Recommended Fix Order

Each: problem · files · change · dependencies · risk · complexity.

### P0 — Critical / blocks (a safe, honest) production launch

**P0-1 · Add a per-user AI cost ceiling (BUG-02)**
- *Files:* `server/src/services/subscription.js` (limits), a new middleware or check in `routes/packages.js` for `explain`/`regenerate`/`generate-assessment`, read from `AiUsage` (existing `{owner,createdAt}` index) or a `User` counter.
- *Change:* enforce per-plan daily call/token budget before each user-triggered AI call; return 429/402 with upgrade hint.
- *Deps:* none. *Risk:* low (additive). *Complexity:* M.

**P0-2 · Recover stranded assessment jobs (BUG-01)**
- *Files:* `services/reconcileJobs.js`, `routes/packages.js` (`runAssessmentGeneration`, `generate-assessment`), `models/StudyPackage.js` (add `assessmentStartedAt`).
- *Change:* on boot, reset/re-enqueue `assessmentStatus:"generating"`; add staleness guard so the endpoint re-enqueues a dead job.
- *Deps:* none. *Risk:* low. *Complexity:* S–M.

**P0-3 · Decide the deployment topology and constrain it**
- *Files:* `DEPLOYMENT.md`, `CLAUDE.md`.
- *Change:* Until the durable-queue work lands, **deploy exactly one app instance** and document it as a hard constraint (health-checked, auto-restart). This makes C1's in-process assumptions valid rather than latent corruption.
- *Deps:* none. *Risk:* low. *Complexity:* S.

### P1 — High priority

**P1-1 · Fix cross-provider model id (BUG-03)** — `ai/provider/openrouter.js`: read only `OPENROUTER_MODEL*`; validate id contains `/` at boot. Deps: none. Risk: low. Complexity: S.

**P1-2 · Atomic claim before recovery enqueue (BUG-04)** — `services/recoverySweep.js`: conditional `updateOne` claim; enqueue only if `modifiedCount===1`. Deps: none. Risk: low. Complexity: S.

**P1-3 · Harden process crash policy (BUG-05)** — `index.js`: graceful-exit on `uncaughtException`; rely on supervisor restart. Deps: P0-3 (supervisor) / ideally C1. Risk: medium (behavior change). Complexity: S.

**P1-4 · Tune + validate provider rate limits** — set real `RPM/TPM`; boot warning at defaults. Deps: none. Risk: low. Complexity: S.

**P1-5 · Resolve `engine/` (Q1)** — delete it and `server/src/engine/client.js`, *or* schedule the migration. Deps: product decision. Risk: low (if delete). Complexity: S–L.

**P1-6 · Add external error tracking + minimal client tests** — Sentry (server+client); Vitest for `useMarkdown`/`useLatex`/quiz scoring. Deps: none. Risk: low. Complexity: M.

### P2 — Important

- **P2-1** Durable/distributed job queue (BullMQ+Redis) — foundation for scale; also fixes C1 corruption + BUG-04 structurally. *Files:* `services/jobQueue.js`, `reconcileJobs.js`, `recoverySweep.js`, route enqueues. Risk: high. Complexity: L.
- **P2-2** Distributed rate limiter (Redis) sharing the provider key across instances. Deps: P2-1. Complexity: M–L.
- **P2-3** Object storage for avatars/uploads (ADR-0002). Complexity: M.
- **P2-4** DOMPurify on rendered AI HTML. Complexity: S.
- **P2-5** Route `console.*` → pino (B2); add log rotation/destination check. Complexity: S.
- **P2-6** Cache `explain` results per `(packageId,term,action)`. Complexity: S.
- **P2-7** Cascade-clean or TTL orphaned `QuizAttempt`/`FlashcardReview`/`AiUsage` on delete (D1). Complexity: M.
- **P2-8** `authLimiter` on verify-email routes (B4); confirm contact/support rate limits (B5). Complexity: S.
- **P2-9** Externalize hourly purges to a single leader/cron once multi-instance. Deps: P2-1. Complexity: S.

### P3 — Nice to have

- **P3-1** DOMPurify already listed; add a11y pass (axe/Lighthouse) + fixes.
- **P3-2** Consolidate root planning docs (Q4); update stale `CLAUDE.md` CI/Docker claims (E3).
- **P3-3** Delete `client/_probe.mjs` (Q3).
- **P3-4** Automated study-notes fidelity/coverage check.
- **P3-5** Surface queue position/ETA to users during generation.
- **P3-6** Load/soak test the pipeline; add `/metrics`/APM.
- **P3-7** Nonce-based CSP to drop `'unsafe-inline'`.
- **P3-8** Normalize prompt-cache keys to raise hit rate.

---

## 15. Final Production Checklist

**Blockers (must be true before launch)**
- [ ] Per-user AI cost ceiling enforced on generate/explain/regenerate/assessment (P0-1).
- [ ] Stranded `assessmentStatus:"generating"` is reconciled on boot and re-triggerable (P0-2).
- [ ] Deployment is exactly one instance, health-checked with auto-restart, and documented as a hard constraint (P0-3).
- [ ] Cross-provider fallback verified to actually work (BUG-03 fixed) — tested by forcing primary quota exhaustion.

**Reliability**
- [ ] `uncaughtException` policy reviewed; process supervisor in place (P1-3).
- [ ] Recovery sweep can't double-enqueue (P1-2).
- [ ] Provider RPM/TPM set to the real key's limits; boot warns on defaults (P1-4).
- [ ] Restart mid-generation resumes from checkpoints (verify against `reconcileJobs`).
- [ ] Restart mid-`waiting_for_ai` auto-resumes (verify recovery sweep).

**Security**
- [ ] `.env` not committed (verified: git-ignored + pre-commit scan + CI gitleaks).
- [ ] Production boot rejects `DEBUG_AUTH_LINKS`/`ALLOW_INSECURE_COOKIES`; `CLIENT_ORIGIN` set; cookies `Secure`.
- [ ] JWT secrets set (boot hard-fails otherwise).
- [ ] Stripe webhook secret set; signature verification + idempotency confirmed.
- [ ] DOMPurify (or verified renderer) on all `v-html` AI content (P2-4).
- [ ] Admin routes require admin; ownership scoping test passing.

**Data**
- [ ] Mongo backups/DR implemented and restore-tested (`docs/database-backup-strategy.md`).
- [ ] TTL indexes live in prod (AiResponseCache 30d, ErrorLog 90d, ProcessedWebhookEvent 30d, etc.).
- [ ] Migrations applied (`migrate-mongo`).

**Cost**
- [ ] Response cache + dedup verified working (cache-hit logs).
- [ ] Per-user budget alerts + provider spend dashboard/alarms configured.

**Observability**
- [ ] External error tracking (Sentry) wired server + client (P1-6).
- [ ] Logs shipped/rotated; `/api/health` monitored; alerting on 5xx and queue depth.

**Frontend / UX**
- [ ] Manual QA pass: desktop + tablet + mobile — overflow, truncation, code/KaTeX/Mermaid on small screens, broken images, empty/loading/error states.
- [ ] a11y pass (axe/Lighthouse): heading order, alt text, focus, contrast, non-color-only signals.
- [ ] Minimal client tests for the renderer + quiz scoring (P1-6).

**Hygiene**
- [ ] `engine/` migrated or deleted (P1-5); `client/_probe.mjs` removed.
- [ ] `CLAUDE.md` updated (CI/Docker now exist); root planning docs consolidated.

---

## Final Verdict

- **Production readiness score:** **7.0 / 10**
- **Critical issues:** **3** (single-instance architecture; no per-user AI cost ceiling; stranded assessment recovery)
- **High issues:** **6**
- **Medium issues:** **9**
- **Low issues:** **8**

**Top 10 fixes to implement first**
1. Enforce a per-user AI cost/quota ceiling (BUG-02 / P0-1).
2. Reconcile & allow re-trigger of stranded assessment jobs (BUG-01 / P0-2).
3. Lock deployment to a single, supervised instance and document it (P0-3).
4. Fix the cross-provider model-id bug so fallback actually works (BUG-03 / P1-1).
5. Make recovery-sweep enqueue atomically to stop duplicate generation/billing (BUG-04 / P1-2).
6. Tune and validate provider RPM/TPM limits at boot (P1-4).
7. Change `uncaughtException` to graceful-exit-and-restart (BUG-05 / P1-3).
8. Add external error tracking (Sentry) + minimal client tests for the renderer/quiz (P1-6).
9. Resolve the orphaned `engine/` codebase — migrate or delete (Q1 / P1-5).
10. Add DOMPurify over rendered AI HTML and route `console.*` to the structured logger (P2-4 / P2-5).

**Is this production ready: NO** — but it is close and unusually well-built. It becomes a confident **YES for a single-instance, cost-guarded launch** once P0-1, P0-2, P0-3 (and ideally P1-1, P1-2) are done. It is **not ready for horizontal scale** until the durable-queue / distributed-rate-limit / object-storage work (P2-1…P2-3, already scoped in the repo's own ADRs) is complete.
