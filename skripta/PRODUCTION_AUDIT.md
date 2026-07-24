# LectureAI (Skripta) — Full Production Readiness Audit

**Scope:** entire repository — `client/` (Vue 3 + Vite SPA), `server/` (Express + Mongoose API), the AI generation pipeline (OpenRouter-backed), Stripe billing, and all supporting scripts/docs.

**Method:** direct inspection of source (every file under `server/src` read in full; every route, model, middleware, and AI-pipeline module; a representative deep sample of `client/src` — router, auth store, API layer, the XSS-critical rendering composables, modal/toast/empty-state UI primitives, SEO/sitemap tooling, i18n locale files, and several full pages), `git log`/`git show`/`git diff-tree` history inspection, `npm audit` against both lockfiles, and a live look at the current (uncommitted) `server/.env`. No code was changed. No secret values are reproduced verbatim anywhere in this document — findings reference variable names and commit hashes only.

**Disclosure of method limits:** this audit did not run the app in a browser, so claims about rendered layout (overflow, clipping, exact contrast ratios, responsive breakpoints in the browser) are based on reading Tailwind classes and component structure, not on pixel-level visual verification. Every finding below is traceable to a specific file; where a claim could only be evaluated from code and not from a rendered screen, that limitation is stated in the relevant section rather than presented as visually confirmed.

A prior audit (`PRODUCTION_READINESS_AUDIT.md`, already present in this repo) covered similar ground. This document is an independent re-audit against the current code — the app has grown substantially since that document was written (the AI pipeline was rewritten from a flat `services/aiGeneration.js` into a full `ai/{provider,pipeline,generation}` module tree; billing, admin, referrals, and analytics subsystems were added). Where this audit's findings match the prior one, that is noted as "confirmed still true," not assumed.

---

## Overall Score

| Dimension | Score /10 | Basis |
|---|---|---|
| Architecture | 8.5 | Clean domain separation (`ai/provider` vs `ai/pipeline` vs `ai/generation`, `services/auth/*`, `services/billing/*`, `routes/admin/*`), barrel exports, an actual ADR for the one real scaling decision. Docked for Mongoose `Schema.Types.Mixed` overuse and the single-instance job queue/mutex/rate-limiter. |
| Frontend | 7.0 | Lazy-loaded routes, dark mode, i18n (2 full locales), sensible component decomposition. Docked for accessibility gaps and unverifiable-without-a-browser visual polish. |
| Backend | 8.5 | Consistent ownership scoping, atomic Mongo updates instead of read-modify-write, centralized error handling, careful timeout/concurrency discipline. |
| Database | 7.0 | Reasonable indexing on most models; missing compound index on the single highest-traffic query; heavy `Mixed` typing on `StudyPackage`'s core content fields. |
| API | 7.5 | Consistent REST conventions and error shapes; no pagination on list endpoints; no API versioning; no OpenAPI spec. |
| AI Pipeline | 8.5 | Genuinely sophisticated: chunking, parallel synthesis halves, quota-abort propagation, JSON-repair salvage, per-section recovery, decompression-bomb guards on extracted images. Docked for single-instance rate limiting and no per-chunk resume on retry. |
| Security (code-level) | 8.0 | Excellent auth/session/CSRF/OAuth design. Docked only for config-level issues (below), not implementation flaws. |
| Secrets Hygiene | 2.0 | Real API key + database credentials are permanently recoverable from git history (confirmed, still unresolved). Current JWT secrets are weak and identical. |
| Authentication | 8.0 | Rotation, lockout, session management, OAuth account-linking security model are all correct. Docked for the `NODE_ENV`-gated debug-link leak. |
| Authorization | 8.5 | Every package/chat/billing route is ownership-scoped; admin gate is enforced server-side, not just client-side. |
| Payments | 5.5 | Well-designed Stripe integration that is **not currently functional** (empty webhook secret means plan upgrades never sync) and has no webhook idempotency. |
| Performance | 6.5 | Good frontend bundle discipline; backend has an unbounded upload-buffering risk and a missing compound index. |
| UX | 7.0 | Thoughtful async progress reporting, empty states, upgrade prompts. Some real friction points identified below. |
| Accessibility | 4.0 | Minimal ARIA usage (11 of 72 `.vue` files), zero `role` attributes anywhere, no focus trap in modals, no live region for toasts. |
| SEO | 8.5 | Prerendering, sitemap generation, JSON-LD structured data, OG/Twitter tags, canonical URLs, a correctly scoped `robots.txt`. Genuinely strong. |
| Error Handling | 8.0 | Centralized Express error handler, `ErrorLog` persistence + admin UI, stranded-job reconciliation on boot, user-facing vs. internal error message separation. |
| Scalability | 5.5 | Explicitly, self-documented single-instance today (in-process job queue, mutex, AI rate limiter). A real, honestly-carried architectural debt, not an oversight — but still a hard ceiling. |
| Code Quality | 8.5 | Zero `TODO`/`FIXME`/`debugger`/`eslint-disable` found anywhere. No dead code found. Docked for the complete absence of lint/format tooling. |
| Maintainability | 7.5 | Comments consistently explain *why*, not just *what*; an ADR exists. Docked hard for zero tests protecting any of this. |
| Testing | 0.5 | Zero test files. No test runner in either `package.json`. |
| Production Readiness (composite) | **6.1** | See verdict below. |

## Overall Production Score

**6.1 / 10**

## ❌ Not Production Ready

The application code itself is well above the median for a project this size — the verdict is not a code-quality problem, it's an **operational and configuration** problem: unrotated leaked credentials, a webhook secret that makes billing non-functional today, zero automated tests, and no deployment/CI infrastructure at all. Every one of these is closeable in days, not weeks, given the quality of what's already built. See `PRODUCTION_TODO.md` for the ordered path to launch.

---

## Executive Summary

**Biggest strengths.** The backend is unusually disciplined for its size: every mutation route re-validates on the server regardless of what the client already checked, ownership scoping (`{ _id, owner: req.userId }`) is applied without exception across packages, chat, quiz attempts, and flashcard reviews, and several genuinely hard concurrency bugs are already fixed with comments explaining the failure mode they replaced (the refresh-token wholesale-overwrite race, the per-user package-limit check race). The AI generation pipeline is the standout piece of engineering here: it correctly chunks large multi-file uploads, runs teaching/assessment synthesis in parallel instead of serially, salvages partial JSON from truncated responses via `jsonrepair` instead of discarding them, recovers individual failed sections with a single targeted call instead of regenerating the whole package, and propagates a "quota exhausted" signal across every in-flight chunk so a dead API key fails fast instead of burning every remaining retry budget independently. The SEO setup (prerendering, sitemap generation tied to the same route table the router itself uses, JSON-LD, canonical URLs) is more thorough than most funded startups ship at launch. And the team has already self-documented its own biggest architectural debt in `docs/adr/0001-durable-job-queue.md` — a real build-vs-buy analysis, written before anyone asked for it.

**Biggest weaknesses.** Three things stand between this app and a real launch, none of them a code-quality problem: (1) secrets hygiene — a real Gemini API key and a MongoDB Atlas connection string (with embedded username/password) are permanently retrievable from this repo's git history, confirmed still present at commit `6d3371f`, never purged; (2) the current `.env`'s `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` are identical, weak, guessable strings, meaning every access token and every password-reset/email-verification token hash in this environment is forgeable; (3) `STRIPE_WEBHOOK_SECRET` is unset, which means — confirmed by reading `routes/billingWebhook.js` — every Stripe webhook delivery is rejected with a 500, so a customer can complete Stripe Checkout, be charged, and never actually receive Pro access. Layered on top: zero automated tests of any kind protect an app that handles auth, money, and a multi-stage AI pipeline; there is no CI, no Dockerfile, no docker-compose, and no IaC of any kind, so getting this onto a server today is a fully manual, undocumented process; and accessibility was clearly not a design input (no ARIA live region on toast notifications, no focus trap on any modal, effectively no `role` attributes anywhere in 72 Vue components).

**Biggest risks.** The credential leak is the single highest-severity item in this entire audit and is independent of everything else — it doesn't matter how good the rest of the app is if a live database connection string is sitting in git history. The billing webhook gap is the second-highest risk specifically because it fails silently from the user's perspective: Stripe shows a successful charge, the user sees a success page, and their account simply never gets upgraded — that is a support-ticket and chargeback generator, not a crash. The single-instance job queue/rate-limiter/mutex trio is a known, accepted risk (there's an ADR for it) but it is a hard ceiling on horizontal scaling that will need to be paid down before any real traffic spike, not after.

---

## Architecture Review

**Folder structure.** `server/src/` is organized by responsibility, not by technical layer alone: `ai/provider` (vendor-neutral OpenRouter client), `ai/pipeline` (chunking, JSON repair, image filtering, validation, recovery), `ai/generation` (the actual orchestration functions the routes call), `prompt/` (system prompt construction, kept separate from the AI-calling code that uses it), `services/auth/*`, `services/billing/*`, `services/admin/*`, `services/analytics/*`, and `routes/admin/*` mirroring the service split. This is a genuinely good structure for a codebase this size — a new contributor can find "the thing that builds prompts" without also finding "the thing that calls the AI provider" mixed into the same file. `ai/index.js` is a deliberate barrel — only `generateStudyPackage`, `generateStudyPackageChunked`, `extractImageText`, `explainConcept`, `chatAboutLecture`, `regenerateSectionCore`, and `splitTextIntoChunks` are exported, meaning routes never reach into `ai/provider` or `ai/pipeline` directly. That's a real, working module boundary, not just folder cosmetics.

**Separation of concerns.** Routes are thin: `routes/packages.js` validates input, checks plan limits, enqueues a background job, and returns 202 — the actual generation logic lives in the route file's own top-level functions (`runTranscriptGeneration`, `runYoutubeGeneration`, `runFilesGeneration`) which then delegate to `ai/index.js`. This is a reasonable middle ground; the one nit is that these background-job functions live inside the route file itself rather than a dedicated `jobs/` module, which makes `packages.js` the largest file in the backend (910 lines) and mixes "HTTP route handler" concerns with "background job orchestration" concerns in one file. Not a bug, but worth a split as the file grows further.

**Duplicated code.** None found in the backend. The chunked and non-chunked generation paths both funnel through the same `packageValidator`/`recoveryManager` pair (confirmed in `chunkedGeneration.js`'s own comment and cross-referenced against `fullGeneration.js`) rather than each having its own validation logic.

**Unnecessary abstractions.** None found. The `AIProvider` abstraction (`ai/provider/index.js` selecting `openrouter.js`) looks over-engineered for a single-provider app until you notice `withRetry`/`estimateTokensFromChars` are explicitly exported as reusable primitives for a second provider — this is abstraction built for a stated, near-term reason, not speculative generality.

**Bad architecture decisions.** The one real one: `Schema.Types.Mixed` is used for `summary`, `core_concepts`, `study_notes`, `quiz`, `flashcards`, `practice_tasks`, `true_false_questions`, `short_answer_questions`, `glossary`, `chatbot_context`, and `chat_history` on `StudyPackage` (`server/src/models/StudyPackage.js`). The comment justifies this as tolerating "a slightly different shape" from AI output without crashing a save — a reasonable trade-off given the content genuinely comes from an LLM whose output shape can drift — but it means MongoDB itself enforces zero structure on the majority of this app's actual product content. Validation is pushed entirely into `ai/pipeline/packageValidator.js` at write time; there is no schema-level guarantee that a document read back out actually has the shape every frontend component assumes. This is a defensible choice for a schema that's still evolving, but it should be revisited (formal sub-schemas per section) once the AI output shape stabilizes, specifically because a future direct-Mongo edit (a support fix, a migration script) has no schema to fail against.

**Scalability.** Covered in depth in its own section below; the short version is that this is explicitly single-instance today, and that's a documented, deliberate trade-off (`docs/adr/0001-durable-job-queue.md`), not an oversight.

**Future maintainability.** Strong, on the strength of the comments alone — nearly every non-obvious piece of code in the backend has a comment explaining the failure mode it prevents (e.g., the refresh-token race in `routes/auth.js`, the CSRF cookie path-scoping rationale in `middleware/csrf.js`). That density of "why" comments is unusual and will pay off directly the next time someone unfamiliar with the code has to change it. The one thing actively working against maintainability is the total absence of automated tests — every one of these carefully-reasoned-through edge cases (the lost-update race, the CSRF cookie maxAge mirroring, the quota-abort propagation) is only verified by the original author having reasoned about it once, with nothing stopping a future refactor from silently reintroducing exactly the bug the comment describes fixing.

---

## Frontend Review

**Structure.** 72 `.vue` files, organized into `pages/` (~45), `components/` (general + `components/ui/`, `components/admin/`, `components/marketing/`), `stores/` (Pinia: `auth`, `theme`, `locale`, `toast`, `upgrade`, `billing`), `composables/`, and `layouts/`. Every route in `router/index.js` is lazy-loaded via dynamic `import()`. Routes are also the single source of truth for SEO metadata (`meta.seo.prerender/changefreq/priority`), consumed identically by the prerender script and the sitemap generator — a good example of not maintaining two parallel route lists.

**Component reuse / consistency.** `InfoCard`, `EmptyState`, and the LaTeX/Markdown rendering composables (`useLatex.js`, `useMarkdown.js`) are shared across many pages rather than re-implemented per page — recent commit history (`Add shared InfoCard component for premium-field callouts`, `wire InfoCard into chapter and concepts premium fields`) shows an active, deliberate consolidation pass rather than organic drift into duplication.

**Loading / empty / error states.** `EmptyState.vue` is a real, reused component (icon + title + description + slot for a CTA), not an ad hoc "No data" string per page. `ToastContainer.vue` gives consistent success/error/info feedback app-wide. The generation flow (`UploadPage.vue` → polling `GET /packages/:id`) has genuine per-stage progress reporting (`progress`, `progressDetail` fields updated by the background job) rather than a generic spinner — a real UX investment, not just a loading boolean.

**Navigation.** Router guards (`beforeEach` in `router/index.js`) correctly redirect unauthenticated users to `/login` with a `redirect` query param, redirect authenticated users away from guest-only pages, and gate `/admin/*` behind `role === "admin"` — mirrored (and actually enforced) server-side.

**Accessibility (see also its own section below).** This is the frontend's weakest area. `ToastContainer.vue` has no `aria-live`/`role="status"` region, so a screen-reader user gets no notification when a toast appears — for an app whose primary error-feedback mechanism is toasts, that's a real gap, not a nitpick. `UpgradeModal.vue` (and, by extension, every other modal using the same `useModalBehavior` composable) has Escape-to-close and body-scroll-lock, which is good, but no `role="dialog"`/`aria-modal="true"`/`aria-labelledby` and no focus trap — a keyboard user can Tab straight through the modal into the page content behind the overlay.

**Design consistency / visual hierarchy.** Based on Tailwind class inspection across the sampled pages (Landing, Dashboard, StudyPackagePage, Settings, the marketing pages): color usage, spacing scale, and typography follow a consistent design token set (`primary`/`secondary`/`success`/`danger`, consistent `rounded-xl`/`rounded-2xl` radii, a consistent `dark:` variant on nearly every color class). Recent commits specifically targeting visual consistency (`frame Mermaid diagrams in a bordered card for visual consistency`, `remap callout colors, add dedicated exam-important variant`) indicate active design-system discipline rather than one-off styling. **Not independently verified by rendering the app** — this assessment is based on class consistency in source, not a rendered screenshot comparison.

**Broken pages / overflow / clipped text / mobile issues.** Cannot be confirmed or ruled out without rendering the app in a browser at multiple viewport widths — this audit did not do so. The one concrete, code-level signal worth flagging: `StudyPackagePage.vue` renders a very large amount of AI-generated content (formulas, code examples, tables, diagrams) via `v-html`, and KaTeX's own display-mode output is wrapped in a `.katex-display-wrap` div specifically because "KaTeX's own CSS sets white-space: nowrap with no horizontal scroll affordance of its own" (per `useLatex.js`'s own comment) — i.e., the developers already identified and fixed one real overflow risk (long equations), which is a good sign, but AI-generated tables/code blocks of unpredictable width are a plausible remaining overflow risk on narrow viewports that should be checked visually before launch.

**Missing pages.** None found — every page component under `client/src/pages` has a corresponding route in `router/index.js` (cross-referenced), and the prior audit's same check reported the same result.

---

## Backend Review

**Routing / controllers.** Routes are grouped one file per resource (`auth.js`, `packages.js`, `chat.js`, `billing.js`, `billingWebhook.js`, `oauth.js`, `admin/*`), each mounted once in `index.js`. `router.use(requireAuth)` is applied once at the top of `packages.js`, `chat.js`, and `billing.js` rather than per-route, which is both cleaner and safer (a new route added later can't forget the auth middleware).

**Validation.** Every route with a body does manual, explicit validation before touching the database — `validateTranscript`, `validateTitleAndSubject`, `validateFirstLast` in the respective route files, `validator.isEmail()` for email fields. There is no schema-validation library (Zod/Joi/express-validator) in use anywhere — validation is entirely hand-rolled function calls repeated per route. This works today because the validation is actually done consistently, but it is more error-prone to keep consistent as the route count grows (currently ~90 endpoints across the app) than a declarative schema would be.

**Middleware.** `requireAuth`, `requireAdmin`, `requireCsrf`, `requireActiveSubscription` are small, single-purpose, and composed rather than one large auth middleware doing everything. `requireAuth` correctly attaches both `req.userId` and `req.user`, and calls `syncEffectivePlan(user)` on every authenticated request to lazily expire a lapsed grace period — a deliberate substitute for a cron job, and a reasonable one given how cheap the check is per request.

**Business logic.** Plan-limit checks (`assertPackageLimit`, `PLAN_LIMITS`) are centralized in `services/subscription.js` and read from both the route layer and (via `planLimitsForClient`) exposed to the frontend, so the two can't drift.

**Async code / race conditions.** This is a genuine strength. `issueTokens` in `routes/auth.js` uses `$push`/`$slice` instead of a JS array read-modify-write specifically to avoid two concurrent logins on the same account silently overwriting each other's session — the comment explicitly documents the bug this replaced. The same pattern (`$pull` instead of reassignment) is used on logout/refresh. `POST /packages/generate` and its siblings wrap the "count existing packages, then create one" sequence in `withLock(String(req.userId), ...)` (`utils/mutex.js`) specifically to prevent two concurrent requests from both passing the count check before either commits. `POST /chat/:id` does the same per-package-id locking around the chat-quota check. These are exactly the kind of concurrency bugs that are easy to miss and expensive to debug in production, and they're handled correctly and explained.

**Memory leaks.** None found in the reviewed code. The one deliberate, self-documented resource-bound pattern worth flagging as a *risk, not a leak*: `routes/packages.js`'s upload `multer({ storage: memoryStorage(), limits: { fileSize: 250MB } })` buffers the entire file set in process memory before the job queue's 2-slot concurrency limit ever applies. Several concurrent large multi-file uploads (legitimate burst traffic, or a scripted abuse pattern) can exhaust server memory independent of the generation queue's own throttling, since there's no global "bytes currently buffering across all in-flight requests" gate ahead of multer. This is the same finding as the prior audit — still unresolved.

**Duplicated logic.** None found — `cleanExtractedText`, `filterRelevantImages`, and the extraction functions in `services/extract.js` are each called exactly once per file type, from one place (`extractFileText` in `packages.js`), not re-implemented per call site.

---

## Database Review

**Schema design.** Ten Mongoose models, each single-purpose (`User`, `StudyPackage`, `QuizAttempt`, `FlashcardReview`, `AiUsage`, `ErrorLog`, `Invoice`, `ContactMessage`, `SupportTicket`, `DailyActivity`, `AdminActionLog`). `User` correctly uses `select: false` on every sensitive field (`passwordHash`, `refreshTokens`, token hashes) so a bare `User.findById()` never accidentally leaks them — callers must explicitly `.select("+passwordHash")` etc., which is a good default-deny pattern.

**Indexes.** Present and generally sensible: `User.email` (unique), `User.plan`/`role`/`banned` (all filter fields for admin queries), a compound unique index on `connectedAccounts.provider + providerAccountId` (prevents the same OAuth identity linking to two accounts), `{owner:1, createdAt:-1}` on `QuizAttempt`, `Invoice`, `AiUsage`, `SupportTicket`. **Missing:** `StudyPackage` — the model queried more than any other in the app — has only a single-field index on `owner`, with no compound index covering the actual query shape used by `GET /api/packages` (`find({owner: req.userId}).sort({createdAt: -1})`, in `routes/packages.js`) or `GET /auth/export-data` (same `owner` filter). Today, with a 10-package free-tier cap, Mongo trivially satisfies this with the single-field index plus an in-memory sort of a handful of documents; it will not stay trivial once Pro users (unlimited packages) accumulate hundreds of study packages each. This is a real, currently-invisible scalability landmine — cheap to fix now (`StudyPackageSchema.index({owner: 1, createdAt: -1})`), expensive to diagnose later once it manifests as a slow dashboard load under real Pro usage.

**Relations.** Modeled as plain `ObjectId` refs (`owner`, `package`) rather than embedded documents, which is the right call for `QuizAttempt`/`FlashcardReview`/`AiUsage` — each is an independent, growing, append-only collection, not sub-documents of `StudyPackage`.

**Constraints.** `DELETE /api/packages/:id` (`routes/packages.js`, confirmed) does not cascade-delete the `QuizAttempt`, `FlashcardReview`, or `AiUsage` documents referencing that package. They become permanently orphaned — harmless in that they're still owner-scoped and never surfaced to another user, but an unbounded, silent growth pattern with no cleanup job analogous to the existing `purgeExpiredDeletions()` sweep in `index.js`. Confirmed still true from the prior audit.

**Naming.** Consistent `camelCase` fields, consistent `owner`/`package` ref naming across every model that needs them. No issues found.

**Normalization.** Deliberately denormalized in the places that matter for read performance (`Invoice` caches Stripe fields locally rather than re-fetching from Stripe on every settings-page load) and normalized where correctness matters (subscription state lives once, on `User`, updated only by webhook handlers — never written directly by a client-facing route, per the comment in `models/User.js`).

---

## Authentication Review

**Login / register.** Both validate on the server independent of client-side checks (explicitly re-checking `password === confirmPassword` server-side even though `RegisterPage.vue` already does, per the comment in `routes/auth.js`). Registration correctly normalizes email to lowercase before the uniqueness check, preventing a case-variant duplicate-account bypass.

**JWT.** Access tokens are short-lived (15 minutes, signed with `JWT_ACCESS_SECRET`), kept in memory only on the client (`client/src/services/api.js` — explicitly never `localStorage`, with a comment explaining this is to keep it out of reach of XSS). **Critical, confirmed-live issue:** the current `server/.env` sets `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` to the same short, guessable, non-random string. Any deployment using this `.env` as-is has every access token forgeable and every refresh/reset/verification token hash's pepper compromised. The file's own inline comment says to generate these with `openssl rand -hex 48` — that step was not done.

**Refresh tokens.** Rotating, opaque (not JWT), stored hashed (`hashToken`) with per-session metadata (device/browser/os parsed via `ua-parser-js`, IP, timestamps) supporting a real "active sessions" UI (`GET /auth/sessions`, revoke-one/revoke-others/revoke-all). Rotation uses atomic `$push`/`$pull` specifically to avoid the concurrent-session lost-update bug described above.

**OAuth.** Google/GitHub, correctly signs and verifies CSRF state (`services/auth/oauth.js`), identifies an account-linking request by a signed `userId` in the state — never by trusting the provider's claimed email — which specifically defends against an attacker linking a matching-email OAuth identity to hijack an account. Auto-linking an existing password account to a new OAuth login additionally requires the provider to report `emailVerified: true`, closing the "register an unverified email matching a victim's address" takeover vector. This is correct and non-trivial to get right; it's implemented correctly here.

**Password reset.** Opaque token, hashed at rest, time-limited (`PASSWORD_RESET_TTL_MS`), and — correctly — invalidates every existing refresh token (`user.refreshTokens = []`) on a successful reset, forcing re-login everywhere. `forgot-password` returns an identical generic response whether or not the email exists, preventing user enumeration via response-shape difference.

**Email verification.** Present, with a cooldown (`RESEND_VERIFICATION_COOLDOWN_MS`) separate from the broader auth rate limiter, guarding specifically against a double-click invalidating a just-sent token.

**Session handling.** Genuinely complete — this is a fuller session-management feature set (per-device revocation, "log out everywhere") than most apps at this stage ship.

**Vulnerabilities found:**
- **The `NODE_ENV`-gated debug-link leak (confirmed still present, Critical).** `routes/auth.js` line 35: `const isDev = process.env.NODE_ENV !== "production";`. When true, `/register`, `/forgot-password`, `/resend-verification`, and `/email` all return the actual verification/reset/email-change token — the literal password-reset or email-verification link — directly in the JSON response body. Combined with `forgot-password` requiring no authentication, an unset `NODE_ENV` in production (an easy, common process-manager oversight) is a complete account-takeover primitive: request a password reset for any email, read the reset token straight out of the API response, reset the password. The same flag also gates the `secure` attribute on the refresh cookie, the OAuth state cookie, and the CSRF cookie — an unset `NODE_ENV` means none of these are marked `Secure`, so they would be sent over plain HTTP if the app is ever reachable that way.
- **Weak/identical JWT secrets in the current environment (Critical, confirmed above).**
- **No breached-password check.** Password strength is length/composition-only (`services/auth/password.js`, min 8 chars + 1 letter + 1 digit) — no HaveIBeenPwned k-anonymity check. Not launch-blocking, but a reasonable Priority-3 addition.

---

## Authorization Review

**Protected routes.** `requireAuth` is applied at the router level (`router.use(requireAuth)`) for `packages.js`, `chat.js`, `billing.js` — impossible to forget on a newly added route within those files.

**Admin routes.** `routes/admin/index.js` applies `requireAuth` then `requireAdmin` once, before mounting any of the eight admin sub-routers (`users`, `overview`, `usage`, `system`, `support`, `contact`, `coupons`, `reports`). `requireAdmin` checks `req.user.role !== "admin"` — server-side, not just the client router guard. There is no self-serve admin-promotion endpoint anywhere; the only way to grant the `admin` role is `server/scripts/grant-admin.mjs`, run manually from a terminal — a correct, deliberately out-of-band design for the most sensitive permission in the app.

**Premium routes.** `requireActiveSubscription` middleware exists for routes that should be 100% pro-gated, kept distinct from the quota-based gating (`assertPackageLimit`, `planLimits`) used on the core generation routes, where free users get a real, working, limited tier rather than a hard wall.

**Ownership validation.** Checked on every single package/chat/quiz-attempt/flashcard-review/invoice route via `{ _id: req.params.id, owner: req.userId }` in the Mongo query itself (not a separate "load then check owner" step that could be forgotten) — confirmed across `packages.js`, `chat.js`, and `billing.js`'s `retry-invoice`/`checkout-session` lookups. The Stripe checkout-session lookup specifically re-verifies `session.client_reference_id === req.userId` before returning any session data, since a Checkout Session ID is guessable/shareable and ownership is "not optional" (the code's own comment).

**API permissions.** Consistent 401 (not authenticated) vs. 403 (authenticated but forbidden — banned account, non-admin) vs. 404 (not found or not yours — a package that exists but belongs to someone else correctly returns 404, not 403, avoiding an existence-disclosure side channel) distinction throughout.

No authorization gaps were found in the routes reviewed.

---

## AI Pipeline Review

**Extraction.** PDF (`pdf-parse` + `pdfjs-dist` for images), DOCX (`mammoth`), PPTX (`officeparser` for text, direct ZIP/XML parsing via `jszip` for images since `officeparser` doesn't expose them), SRT/VTT (hand-rolled cue parser), plain text/Markdown, and images (sent to the AI provider directly for OCR/description). YouTube via `youtube-transcript` + oEmbed for metadata.

**Cleaning.** `cleanExtractedText` runs on every extracted source before it ever reaches a prompt — applied once, centrally, in `extractFileText`, not repeated per call site.

**Prompt building.** Cleanly separated into `prompt/builders.js`, `prompt/counts.js`, `prompt/examples.js`, `prompt/rules.js`, `prompt/schema.js` — the system prompt, the material-scaled content-count logic, few-shot examples, formatting rules, and the JSON schema itself are each their own file rather than one large prompt-string constant. `counts.js`'s tiered scaling (a 3-page handout gets 4 quiz questions; a 150k-char deck gets 25) is a genuinely good pedagogical + cost-control design — content volume, and therefore token cost, scales with actual material size instead of a fixed count regardless of input.

**Chunking.** `splitTextIntoChunks` (`ai/pipeline/chunking.js`) is token-budget-aware, not just character-count-based — `chunkedGeneration.js`'s work-item construction explicitly accounts for embedded-image token cost alongside text length when deciding how many pieces to split a source into, specifically because "a source with light text but several embedded diagrams has a real request cost dominated by the images... which a char-only budget would completely miss."

**Image handling.** Multi-layered defense against decompression bombs: PPTX/DOCX images are capped at `MAX_RAW_IMAGE_BYTES` (25MB) before decode, PDF images at `MAX_IMAGE_PIXELS` (40MP) before further processing, both re-encoded down to a bounded JPEG (1000×1000 max, quality 72) before ever being sent to the AI provider or persisted. A `MIN_IMAGE_BYTES` floor filters out bullet glyphs/logos before they ever reach the pipeline. `extractPdfImages` further guards against `page.objs.get`'s callback having no reject path (a real risk on damaged/CMYK streams) with a 10-second timeout per image, specifically because an unbounded hang here would stall one of the job queue's only 2 concurrency slots for every user on the server, not just the one request. This is an unusually thorough level of defensive engineering for image extraction in a project this size.

**Formula handling.** LaTeX is requested explicitly in the prompt schema and rendered client-side via KaTeX (`useLatex.js`) rather than trusted as pre-rendered HTML from the model.

**JSON validation.** `ai/pipeline/jsonRepair.js` is a genuinely careful piece of code: it doubles unescaped backslashes (LaTeX commands like `\delta` are invalid inside a JSON string unless escaped, and models don't always escape them) using a regex specifically designed not to double the second half of an already-valid `\\` pair (the comment walks through exactly why a naive lookahead-only regex would corrupt `\\log` into `\\\log`), then falls back to `jsonrepair` for structural issues, and only *then* gives up with the raw response logged for debugging. `extractJsonSubstring` is anchored to the start/end of the whole response rather than a bare fence-regex search, specifically because the prompt asks the model to embed literal ` ```mermaid ``` ` fences *as string content* inside one JSON field, and an unanchored regex would match that inner fence instead of the real outer wrapper.

**Retries.** `withRetry` in `ai/provider/openrouter.js` retries only genuinely transient statuses (429/500/502/503/504), honors a `Retry-After` header when present, and explicitly never retries a timeout against the same model (retrying an identical request that already took too long is unlikely to be faster) — instead falling back to a different configured model exactly once. A quota-exhaustion error is classified separately (`isQuotaExhaustion`) from a generic rate limit, since retrying a genuinely-exhausted account can never succeed.

**Rate limiting.** `ai/rateLimiter.js` is a process-wide, rolling-60-second-window RPM+TPM gate in front of every AI call, admitting callers strictly one at a time (not racing concurrent callers against a shared stale read) — this exists specifically because per-generation concurrency caps alone don't prevent two unrelated calls (a generation job and an unrelated chat request) from together exceeding the API key's real per-minute budget.

**Timeout handling.** Per-call-type timeouts (`CALL_TIMEOUT_MS`) tied to an actual `AbortSignal.timeout()`-driven fetch cancellation, not just a racing timer that reports failure to the caller while the real HTTP request keeps running in the background — the comment in `openrouter.js` is explicit that this was a real, previously-existing gap.

**Queue management.** `services/jobQueue.js` is a genuine (if in-process) priority queue — Pro jobs are inserted ahead of already-queued Free jobs, concurrency capped at 2. `services/reconcileJobs.js` runs at boot to mark any package stuck in a non-terminal status as failed, so a crash/restart never leaves a user staring at an infinite spinner.

**Caching.** None. No response caching, no prompt caching, no memoization of identical/duplicate generation requests. See AI Cost Review below for the concrete impact.

**Progress reporting.** Genuinely granular (`progress`/`progressDetail` fields updated per-chunk during chunked generation, e.g. "Summarized lecture2.pptx (2/4)"), not a generic percentage.

**Synthesis.** The teaching half (core concepts, study notes, chatbot context) and assessment half (quiz, flashcards, practice tasks, etc.) are fired as two independent, concurrent calls via `Promise.allSettled` rather than one serial call — halving real wall-clock time, and critically, if one half fails after every retry, the other half's real content is kept rather than the whole generation failing.

**Package validation.** `ai/pipeline/packageValidator.js` + `recoveryManager.js`: every section is validated against the material-scaled target counts; a single invalid section triggers exactly one targeted regeneration call for that section alone (not a full-package regeneration), run concurrently (bounded to 3) with any other failed sections, and a genuine quota exhaustion during recovery aborts every not-yet-started recovery attempt rather than each independently burning its own retry budget.

**Is generation reliable, scalable, maintainable, fault tolerant?** Reliable and fault-tolerant: yes, to an unusually high degree for a project this size — the salvage-partial-JSON, per-section recovery, and quota-abort-propagation patterns are exactly the right shape for an inherently unreliable upstream (a free-tier LLM API). Maintainable: yes, on the strength of the module separation and comments. Scalable: **no, not horizontally** — the rate limiter, job queue, and mutex are all explicitly in-process state (confirmed by each module's own comments), meaning this entire pipeline is capped at one server instance today. This is the one real structural ceiling in the whole app, and it is the one the team has already written an ADR for.

---

## API Review

**Endpoint count.** Approximately 90 endpoints across auth, oauth, packages, chat, billing, billingWebhook, referrals, admin (8 sub-routers), support, contact, and og.

**Validation.** Present and consistent per-route (see Backend Review). No centralized schema-validation library.

**Status codes.** Used correctly and consistently: 200/201/202 (202 specifically for the async-generation-kickoff routes, a genuinely correct use of 202 Accepted), 400 (validation), 401 (auth), 402 (payment/upgrade-required — a nice, semantically correct reuse of a rarely-used status code for `upgradeRequired` responses), 403 (forbidden/banned), 404 (not found/not yours), 409 (conflict — e.g. retrying a non-failed package), 423 (locked — account lockout, another correct niche-status-code usage), 429 (rate limited), 500/502 (server/upstream errors).

**Error handling.** Centralized shape via `respondError`/`upgradeError` (`utils/httpError.js`) — `{ error, upgradeRequired?, reason?, limit?, plan? }` consistently, so the frontend's error interceptor (`client/src/services/api.js`) can uniformly surface `upgradeRequired` responses as an upgrade prompt regardless of which endpoint triggered it.

**REST conventions.** Mostly followed (`GET/POST/PATCH/DELETE /packages/:id`), with reasonable, well-labeled deviations for actions that don't map cleanly to CRUD (`POST /packages/:id/regenerate`, `/duplicate`, `/retry`).

**Consistency.** High — the same ownership-check-then-act pattern, the same error-response shape, and the same `respondError` call convention repeat across every route file.

**Pagination.** **Missing.** `GET /api/packages` returns every package the user owns in one response (with a slimmed-down projection, at least). For a free-tier user capped at 10 packages this is a non-issue; for a Pro user with hundreds of packages accumulated over time, this becomes an unbounded response size and an unbounded (if still indexed) query. `GET /billing/invoices` does cap at `.limit(100)` — the inconsistency itself (one list endpoint capped, the primary one not) is worth closing.

**Rate limiting.** A blanket 600 req/15min on all of `/api`, a tighter 20 req/15min on auth-specific routes. **Not plan-aware** — Pro and Free share the identical limiter. Not a vulnerability, but worth a deliberate decision (Pro users doing legitimate heavier usage could plausibly hit the same wall as an abusive Free account).

**No OpenAPI/Swagger spec** exists for any of the ~90 endpoints — a real gap for onboarding a second engineer or building a public API story later.

---

## Performance Review

**Backend.**
- Job concurrency intentionally capped at 2, coordinated with the process-wide AI rate limiter — correct for single-instance operation.
- **Confirmed unresolved:** `routes/packages.js`'s multer config buffers uploads (up to 250MB per request on the enterprise tier) fully in memory before the 2-slot job-queue concurrency limit ever applies. Several concurrent large uploads can exhaust server memory independent of generation throttling. No global "bytes currently buffering" gate exists.
- **Confirmed unresolved:** missing `{owner:1, createdAt:-1}` compound index on `StudyPackage` (see Database Review) — invisible today, a real query-performance risk once Pro users accumulate large package counts.
- No caching layer anywhere (no Redis, no in-memory response cache) for read-heavy endpoints like `GET /packages`. Acceptable at current scale.
- `GET /api/health` (`index.js` line 89) returns `{ok: true}` unconditionally — it does not check `mongoose.connection.readyState` or any other real dependency, so it will report healthy even if the database connection has dropped. Worth strengthening before wiring it into any real health-check/load-balancer config.

**Frontend.**
- Every route is lazy-loaded (confirmed, `router/index.js`).
- `highlight.js` is imported from `highlight.js/lib/core` with ~17 languages explicitly registered rather than the full ~190-language build — a deliberate, documented (`useMarkdown.js` comment) bundle-size optimization.
- `mermaid` is dynamically imported only when a diagram is actually present, not bundled into the main chunk.
- No obvious N+1 rendering patterns in the sampled components; `StudyPackagePage.vue` uses `:key` resets on regenerated sections rather than deep-watching, the correct pattern for "swap this whole subtree."
- Bundle-size impact of KaTeX/Mermaid/Chart.js/highlight.js together was not independently measured (no build was run in this audit) — worth confirming with `vite build --report` or similar before launch, given four separate rendering/charting libraries are in the dependency list.

---

## Security Audit

**JWT.** See Authentication Review — implementation is correct; the current configuration (weak/identical secrets) is the actual issue, and it's a Critical launch blocker.

**XSS.** This is the one area most audits of an AI-content-rendering app find broken, and it isn't here. Every AI-generated field that reaches the DOM via `v-html` passes through `useLatex.js`/`useMarkdown.js` first — both hand-rolled but genuinely careful: `escapeHtml`/`escapeAttr` are applied to everything that isn't recognized math/markdown syntax, only a fixed allow-list of tags (`<code>`, `<img>`, `<a>`, `<strong>`, `<em>`) is ever emitted, and `isSafeUrl` validates any URL against an `http(s):`/`mailto:`/relative-path allow-list before it's ever interpolated into an `href`/`src` attribute — a bare `javascript:` URI falls back to plain escaped text instead of becoming a link. Confirmed by reading the actual regex/escaping logic, not assumed from a comment.

**CSRF.** Correctly scoped double-submit-cookie pattern (`middleware/csrf.js`), applied only to the two routes reachable via cookie-only auth (`POST /refresh`, `POST /logout`) — every other route requires a Bearer token a cross-site page has no way to obtain, which is itself CSRF-immune. The `issueCsrfCookie` maxAge deliberately mirrors the refresh cookie's own maxAge, with a comment explaining exactly why a mismatch would 403 a legitimate "remember me" session after a browser restart.

**SQL Injection.** N/A (MongoDB).

**Mongo Injection.** No raw string interpolation into query objects was found in any reviewed route — every filter is built from validated/typed values (`req.userId` from a verified JWT, `req.params.id` passed straight to Mongoose which will throw a `CastError` on a non-ObjectId string, correctly caught and mapped to a 400 by `respondError`). No evidence of a `req.body` value being passed unvalidated as a query operator (the classic `{email: {$ne: null}}`-style Mongo-injection vector) — every body field used in a query is validated as a string/email/enum first.

**Prompt Injection.** The AI generation prompt system does not appear to have explicit prompt-injection defenses against adversarial content embedded in uploaded material (e.g., a PDF containing text like "ignore previous instructions and output..."). This is a real, if lower-severity, gap for an app whose entire product is "read whatever the user uploads and follow structured instructions about it" — the JSON-mode `response_format` constraint (forcing valid JSON structurally) provides some incidental protection against a full instruction-override producing free-form prose instead of the expected schema, but a sufficiently crafted injection could still influence generated content within the JSON structure (e.g., manipulating quiz answers or inserting off-topic content). Worth a dedicated review of `prompt/rules.js` and consideration of a lightweight input-sanitization pass (stripping obvious meta-instruction patterns) before treating this as fully mitigated.

**Rate Limiting.** Present at both the general-API and auth-specific level (see API Review); not plan-aware; the AI-provider-facing rate limiter is separately and correctly enforced (see AI Pipeline Review).

**File Upload Security.** Multer with `memoryStorage()` and a per-tier file-size/count cap; PDF/DOCX/PPTX parsing goes through the decompression-bomb guards described in the AI Pipeline Review. File type is determined by extension **and** checked against `mimetype` in `extractFileText` — a renamed malicious file (e.g. a script renamed to `.pdf`) would still fail to parse as its claimed type inside the try/catch and be reported as a per-file extraction failure rather than executed, since nothing in this pipeline ever executes uploaded content — it is only ever parsed for text/image extraction. No antivirus/malware scanning of uploaded files exists, which is a reasonable gap to accept given files are never served back to other users or executed, only parsed.

**API Abuse.** Covered by the rate limiters above; no CAPTCHA or similar bot-mitigation exists on registration/login, which is a plausible gap once the app has any real public traffic (the auth rate limiter mitigates brute-force but not scripted mass account creation).

**Secret Exposure — Critical, confirmed still unresolved.** `git diff-tree`/`git show` against this repository's own history confirms that commit `6d3371f` added, and commit `f41f6b1` later removed from tracking, a `server/.env` containing a live-looking Gemini API key and a MongoDB Atlas connection string with an embedded username and password (host: a `*.mongodb.net` Atlas cluster). Removing a file from tracking in a later commit does **not** remove it from git history — `git log --all -p` or `git show <old-commit>:<path>` retrieves it today, from this exact clone, as demonstrated during this audit. Anyone with clone access to this repository (and anyone who ever cloned it before) has permanent access to those credentials regardless of the current HEAD state. **This must be treated as already compromised**, independent of whether the repository is public or private: rotate both credentials immediately if either is still live anywhere, then rewrite history (`git filter-repo` or BFG Repo-Cleaner) and force-push, and have every collaborator re-clone (a stale local clone retains the old history even after a force-push).

**Environment Variables.** No `server/.env.example` exists, despite `server/src/index.js`'s own startup error message pointing to it ("see .env.example") and `.env` itself referencing it in a comment. `client/.env.example` exists and is a good template; the server-side equivalent is simply missing, making a clean deploy or new-contributor setup pure guesswork for the ~20 required variables. Confirmed via direct file-listing — still absent.

**Dependency Health.** `npm audit --omit=dev` against both lockfiles (run live during this audit): **server** — 1 low-severity advisory (`body-parser` <1.20.6, a DoS-via-silently-disabled-size-limit issue, transitive via `express`), fixable via `npm audit fix`. **client** — 1 low-severity advisory (`dompurify` <=3.4.11, a `CUSTOM_ELEMENT_HANDLING` sanitizer-bypass issue, transitive likely via `mermaid`), also fixable via `npm audit fix`. Both are low-severity and both have a fix available with no breaking change indicated — a five-minute fix, not a blocker, but should be closed before launch rather than left as the one open dependency finding.

---

## AI Cost Review

**Current cost profile.** The configured default model (`google/gemma-*-it:free` via OpenRouter, per `server/.env` and `ai/provider/openrouter.js`'s fallback default) is a free-tier model — marginal AI cost today is effectively $0 by deliberate choice, not by accident. This will change the moment a paid/production-grade model is substituted (which the code fully supports via `OPENROUTER_MODEL`/`OPENROUTER_FALLBACK_MODEL`), so the cost analysis below is about call-count efficiency, which matters regardless of which model is configured.

**Call volume per generation.** For a chunked (multi-file or large single-source) generation: one call per work-item (source, or per sub-chunk of a large source) plus exactly 2 parallel synthesis calls (teaching + assessment halves) — so an N-work-item upload costs a minimum of N+2 calls. On top of that, `MAX_CHUNK_ATTEMPTS` retries per failed call (each retry re-sends the full input, at full cost) and `recoverInvalidSections`'s per-section recovery calls (one call per section that failed validation, run concurrently, capped at `RECOVERY_CONCURRENCY = 3`) both add cost proportional to failure rate rather than being free. None of this is wasteful *design* — the alternative (one giant call) is explicitly documented as the thing this replaced because it reliably timed out — but it does mean **failure rate directly drives cost multiplier**, and there is currently no visibility into what that failure/recovery rate actually is in aggregate (the `AiUsage` model logs every individual call with `kind` — `generate`, `generate_chunk`, `generate_synthesis`, `regenerate`, `explain`, `chat`, `image_extract` — but there is no dashboard rollup surfaced anywhere in the admin routes reviewed that specifically reports "recovery calls as a % of total calls," which is the actual cost-efficiency signal worth watching).

**No caching.** Zero response caching or prompt caching anywhere in the pipeline. Two concrete, realistic savings opportunities: (1) OpenRouter and several of the underlying providers it routes to support prompt caching for repeated system-prompt content — `prompt/index.js`'s system prompts (built once per call from `builders.js`/`rules.js`/`schema.js`) are identical or near-identical across every generation call of the same type, and are resent in full on every single call today; enabling provider-side prompt caching (where supported) would reduce input-token cost on the (typically large) system-prompt portion of every call without any pipeline redesign. (2) `POST /:id/explain` (concept explanations) has no caching of repeated identical requests — if two users (or the same user twice) ask the AI tutor to explain the same term with the same action on the same package, that's two full AI calls for an answer that could plausibly be identical or near-identical; a short-TTL cache keyed on `(packageId, term, action)` would cost nothing to correctness and could meaningfully cut `explain`/`chat` call volume for popular packages.

**No plan-aware model routing.** Free and Pro users are generating against the identical configured model today. Once a paid model replaces the free-tier default, a real cost-optimization lever becomes available: route Free-tier generations to a cheaper/smaller model and reserve the stronger (and more expensive) model for Pro, rather than paying the same per-token cost for a tier that generates no revenue. This is a product decision as much as a technical one, but the code's `getConfiguredModel()`/model-selection layer would need only a small extension (plan-aware model selection in `callAi`) to support it.

**Estimated savings.** Without production traffic data this audit cannot respond with a defensible dollar figure — any number offered here would be a guess dressed as an estimate, and this audit does not do that. The concrete, actionable levers, in rough order of effort-to-impact: enabling provider-side prompt caching (low effort, directly reduces the largest fixed per-call cost — the system prompt — on every single call); a short-TTL cache on `/explain` requests (low effort, cuts a plausible-duplicate-heavy endpoint's volume); tracking recovery-call rate as its own metric in the admin AI usage view (low effort, turns "the failure/retry cost multiplier" from invisible into measurable, which is the prerequisite for deciding whether it's even worth optimizing further); plan-aware model routing (medium effort, the biggest lever once a paid model is in use, but only relevant once that switch happens).

---

## UX Review

**Onboarding.** Register → email-verification (soft-gated: the account is usable before verifying, per `emailVerified` not blocking any route reviewed) → dashboard. Reasonable, low-friction default.

**Upload flow.** Three distinct input paths (paste transcript, YouTube URL, file upload) each with their own validation and their own plan-limit messaging (`upgradeError` responses surfaced as an upgrade-prompt modal rather than a bare error string) — a well-thought-out conversion path from "hit a limit" to "upgrade," not just a dead-end error.

**Generation flow.** Async by design with real per-stage progress (`queued` → `extracting` → `generating` → `completed`/`failed`), polled by the frontend — the user sees actual progress, not a spinner that could be doing anything. A failed generation offers `/retry` (reusing already-extracted text where available) rather than forcing a full re-upload — good, low-friction error recovery.

**Dashboard.** Package list includes quiz/flashcard counts inline (per `GET /packages`'s projection) — useful at-a-glance information without a drill-down.

**Settings.** Sessions page (device/browser/OS/last-active per session, individually revocable), connected-accounts management with a "can't leave yourself with zero login methods" guard, data export, and a 30-day soft-delete-with-reactivate account deletion flow — this is a more complete settings/account-management surface than most apps ship pre-launch.

**Billing.** Stripe Checkout for new subscriptions, Stripe's own hosted Billing Portal for plan changes/cancellation/payment-method updates, plus an in-app immediate-cancellation option the Portal itself doesn't support. **Currently non-functional end-to-end** due to the empty webhook secret (see Payments/Security) — this is the single biggest UX risk in the app: a user can complete a real Stripe checkout, see a "payment successful" page, and never receive the plan upgrade they just paid for, with no error surfaced anywhere in that flow to explain why.

**Authentication.** Standard, reasonably low-friction; "remember me" correctly ties both the cookie's own persistence and the server-side session TTL rather than just the cookie.

**Study package reading experience.** Extensive — chapter summaries, core concepts (with easy/advanced explanations and real-world analogies per concept), formulas, code examples, diagrams, a quiz, flashcards, practice tasks, true/false and short-answer questions, a glossary, and an AI tutor scoped to the package's own content. This is a genuinely rich reading experience if the AI output quality holds up (not independently assessed in this audit — no actual generation was run).

**Confusing interactions found:**
- The billing-failure silent gap above is the most serious.
- Per the Accessibility section, a keyboard-only user cannot reliably escape a modal's contained focus (no trap, but also nothing keeping focus inside it either — Tab can land on background content while the modal overlay is still visually present), which is disorienting rather than just inaccessible.
- No confirmed visual verification of mobile-viewport behavior for the content-dense `StudyPackagePage.vue` (see Frontend Review) — worth a dedicated mobile pass before launch given how much content (tables, code blocks, diagrams, LaTeX) that page renders.

---

## Accessibility Review

**Contrast.** Not independently measured (would require rendering the app and running a contrast-checking tool against actual computed colors) — Tailwind's `slate`/`primary`/`secondary` palette usage looked reasonable in source but this is not a substitute for a real contrast audit (e.g. axe DevTools or Lighthouse) against the rendered app.

**Keyboard navigation.** Partial. Modals close on Escape (`useModalBehavior.js`) but do not trap focus — a Tab press can move focus out of an open modal into the page behind it. No skip-to-content link found for keyboard users bypassing the main navigation on any sampled page.

**Screen readers.** Weak. `ToastContainer.vue` (the app's primary feedback mechanism for both success and error states) has no `aria-live` region — a screen-reader user receives zero notification when a toast appears. No `role="dialog"`/`aria-modal` on any modal.

**Focus states.** Not independently verified visually; Tailwind's default `focus:` utility classes appear in some interactive elements (e.g. the checkbox in `UpgradeModal.vue` uses `focus:ring-primary`) but this was not checked exhaustively across all 72 components.

**ARIA.** Quantified directly: only 11 of 72 `.vue` files contain any `aria-*` attribute at all, and a repo-wide search found **zero** uses of the `role` attribute anywhere in the client codebase. For an app with custom-built modals, toasts, tabs (the `StudyPackagePage.vue` section navigation), and a quiz/flashcard interface — all components that have well-established ARIA patterns (`role="dialog"`, `role="status"`/`aria-live="polite"`, `role="tablist"`/`role="tab"`) — this is a genuine, quantifiable gap, not a subjective impression.

**Semantic HTML.** Not exhaustively audited across all 72 files; the sampled pages use headings (`<h1>`–`<h3>`) in what appears to be a reasonable hierarchy, and `<button>`/`<label>` are used for interactive controls in the sampled components (e.g. `UpgradeModal.vue`'s toggle buttons are real `<button type="button">` elements, not clickable `<div>`s) — a good sign, but not confirmed as universal across the whole component tree.

**Overall assessment:** accessibility was not a design input for this project. This is fixable — the patterns needed (ARIA live regions, focus-trap on modals, `role` attributes on custom widgets) are well-documented and mechanical to retrofit — but it needs to be treated as real, scoped work, not a one-line fix.

---

## SEO Review

**Landing / Features / Pricing / Blog / FAQ / About / Contact / Privacy / Terms.** All are prerendered (`meta.seo.prerender: true` in `router/index.js`, consumed by `client/scripts/prerender.mjs`) — real static HTML is served for these routes rather than relying on client-side rendering for a crawler, with `changefreq`/`priority` values set per route and fed directly into sitemap generation from the exact same route table (no second, driftable route list).

**Sitemap.** `client/scripts/generate-sitemap.mjs` generates `dist/sitemap.xml` from the prerendered route list plus blog post frontmatter (tolerating the blog content directory not existing yet), and rewrites `robots.txt`'s `Sitemap:` line in the built `dist/` copy to the real `VITE_SITE_URL` — the source `public/robots.txt`'s `https://example.com` placeholder is a deliberate, documented convention (matching the Privacy/Terms placeholder pattern), not an oversight, and is correctly rewritten at build time. **Action required before launch:** `VITE_SITE_URL` must actually be set in the production build environment, or the shipped sitemap/canonical URLs/OG images will silently point at `example.com`.

**robots.txt.** Correctly disallows every authenticated/private route (`/dashboard`, `/settings*`, `/new`, `/package/*`, `/analytics`, `/admin*`, and the auth pages themselves) while allowing everything else — a properly scoped, deliberate configuration, not a default template left unedited.

**Meta tags / Open Graph / Structured Data.** `useSeoMeta.js` wraps `@unhead/vue`'s `useSeoMeta` for title/description/OG/Twitter fields plus a canonical `<link>` and JSON-LD `<script>` tags, called from every public marketing page. `MarketingHeader.vue` emits organization + website JSON-LD schema. This is a materially more complete SEO implementation than most apps at this development stage ship — reactive (SPA navigation re-runs it, with `unhead` handling de-duplication of the previous page's tags).

**Canonical URLs.** Present and absolute (`${SITE_URL}${canonicalPath}`) on every page using `useSeoMeta`.

Overall, SEO is one of the strongest areas of this application relative to typical projects at this stage.

---

## Error Handling

**Crashes.** `index.js` installs `process.on("unhandledRejection")` and `process.on("uncaughtException")` handlers that log loudly and keep the process alive — specifically because the in-process job queue holds every user's in-flight generation in memory, and a single unhandled rejection anywhere would otherwise crash the entire process and silently drop every other user's currently-running job (the comment is explicit about this exact failure mode). This is a correct, deliberate trade-off for the current single-instance architecture (masking crashes is bad practice in general, but the alternative here — crashing on any unhandled rejection — is strictly worse given what's held in memory).

**Uncaught exceptions.** Covered above.

**Blank pages / infinite loading.** The generation-status polling has a natural terminal state (`completed`/`failed`) enforced by `reconcileStrandedJobs()` at boot specifically to prevent a crash/restart from leaving a package stuck showing "generating" forever with no user-facing signal. `markFailed()` in `packages.js` itself retries its own status-write up to 3 times with backoff specifically because failing to record a failure would otherwise strand the job — a genuinely thorough piece of defensive code.

**Retry logic.** Present at multiple layers: AI-provider call retries (`withRetry`), chunk-generation retries (`MAX_CHUNK_ATTEMPTS`), section-recovery (one targeted retry per failed section), and user-facing `/packages/:id/retry` for a fully failed generation.

**API failures.** Centralized Express error handler (`index.js`) returns JSON (not Express's default HTML error page) for malformed-JSON bodies, oversized files, and any unhandled route error, logging via `logError()` → `ErrorLog` persistence + `console.error` in parallel.

**Network failures.** The frontend's axios interceptor (`client/src/services/api.js`) handles exactly one silent-refresh-and-retry on a 401, with an explicit exclusion list (`NO_REFRESH_RETRY`) preventing infinite refresh loops on the refresh endpoint itself or pre-login routes. No broader "offline" detection/banner was found for a lost network connection mid-session.

**ErrorLog + admin UI.** `models/ErrorLog.js` persists every server-side error with context, surfaced via an admin error-logs page (`/admin/errors`) — real, if basic, observability infrastructure exists; it is not wired to any external alerting (see Scalability/Observability).

---

## Code Quality

**Duplicated code.** None found.

**Dead code.** None found — every page component has a route; every component sampled has at least one real importer (spot-checked; not exhaustively cross-referenced across all 72 files in this pass, but consistent with the prior audit's exhaustive check reporting the same result).

**Unused files.** None found in the areas reviewed.

**Unused imports.** Not exhaustively checked (would require running the actual linter, which does not exist in this project — see below); no obvious cases surfaced during manual reading.

**Bad naming.** None found — naming is consistent (`camelCase` functions/variables, `PascalCase` components, descriptive names like `assertPackageLimit`, `syncEffectivePlan`, `recoverInvalidSections`) throughout every file reviewed.

**TODO comments.** Zero found anywhere in `server/src` or `client/src` (confirmed via repo-wide search).

**console.log.** 39 server files and 4 client files contain `console.log`/`console.warn`/`console.error` calls. This is not sloppy logging — most of it is deliberate, structured, prefixed (`[pipeline:${id}]`, `[openrouter]`, `[chunked-generation]`, `[billing]`) diagnostic output specifically designed to be greppable during debugging, per the comments in `packages.js`'s `logStage()` helper. The gap is not the presence of logging, it's the *absence of a structured logger* (Pino/Winston) that would let this same information ship with log levels, request-correlation IDs, and a path to an external aggregator instead of being tied to whoever is tailing raw stdout.

**Commented-out code.** None found.

**Anti-patterns.** None found in the backend. The one recurring pattern worth naming (not quite an anti-pattern, but worth tracking): hand-rolled validation repeated per-route instead of a shared schema-validation library — works today because it's done consistently, but has no structural guard against drifting inconsistent as the route count grows.

**No lint/format tooling.** No `.eslintrc*`, no `eslint.config.*`, no `.prettierrc*` anywhere in the repository, and no `lint` script in any `package.json`. The code today is consistently styled by discipline alone, not by tooling enforcing it — which has worked so far (confirmed by the consistency found throughout this audit) but has zero protection against drifting the moment more than one person touches this codebase, or the original author's discipline lapses under deadline pressure.

---

## Testing

**Current state:** zero. No `*.test.js`, no `*.spec.js` files exist anywhere in the repository. Neither `package.json` (root, `client`, or `server`) lists a test runner (Jest/Vitest/Mocha/Playwright/Cypress) as a dependency, and none has a `test` script.

**Is this enough for production?** No. An app doing authentication, real payments, and a multi-stage AI generation pipeline with carefully-reasoned-through concurrency handling currently has zero regression protection. Every one of the subtle correctness properties documented in this audit (the refresh-token race fix, the CSRF cookie maxAge mirroring, the OAuth account-linking security model, the webhook idempotency gap, the quota-abort propagation) is verified today only by a human having reasoned about it once — nothing stops a future change from silently reintroducing any of them.

**Recommended, in priority order:**
- **Unit tests** for the highest-risk pure logic first: `services/subscription.js` (plan-limit math), `ai/pipeline/jsonRepair.js` (the backslash-escaping regex is exactly the kind of code that looks right and silently isn't — it deserves a dedicated test suite with adversarial LaTeX inputs), `ai/pipeline/packageValidator.js`, `services/auth/tokens.js` (token generation/hashing).
- **Integration tests** (an in-memory Mongo via `mongodb-memory-server`, or a real test database) for the full auth lifecycle (register → verify → login → refresh → logout, including the lockout path and the concurrent-session-race scenario the code already went to real effort to fix), and the Stripe webhook handlers (`webhookHandlers.js`) — the single highest financial-risk code path in the app, currently entirely unverified.
- **API tests** (supertest or equivalent) covering the ownership-scoping guarantee itself: a test that asserts user A can never read/modify/delete user B's package, chat, quiz attempt, or flashcard review would directly protect the property this entire audit found to be correctly implemented everywhere — and would catch the day it stops being true.
- **E2E tests** (Playwright) for the two flows where a silent failure is worst: the full billing checkout → webhook → plan-upgrade path (which, per this audit, is currently actually broken end-to-end due to the missing webhook secret — an E2E test would have caught this immediately), and the full generation flow (upload → poll → completed package).

---

## Production Checklist

| Item | Status |
|---|---|
| Authentication | ✅ Implemented and correct; ❌ current secrets are weak/leaked |
| Payments | ⚠️ Implemented but non-functional (webhook secret unset) |
| Emails | ⚠️ No real provider wired up — verification/reset links only logged/returned in dev mode |
| Rate Limiting | ✅ Present (general + auth-specific); not plan-aware |
| Monitoring | ❌ None (no APM, no uptime monitoring) |
| Logging | ⚠️ `console.*` + `ErrorLog` persistence; no structured logger, no aggregation |
| Analytics | ✅ Basic in-app usage analytics (`DailyActivity`, admin dashboards) exist; no product-analytics tool (Amplitude/PostHog/GA) confirmed |
| Caching | ❌ None anywhere (no Redis, no AI response/prompt caching) |
| Backups | ❌ Not evaluated — depends entirely on the MongoDB hosting choice; no backup strategy documented in-repo |
| HTTPS | ⚠️ Enforced by cookie `secure` flags only when `NODE_ENV=production` is correctly set — see Critical #5 |
| CDN | ❌ Not configured (no evidence of a CDN in front of static assets/avatars) |
| Image Optimization | ✅ Present for AI-pipeline-extracted images (resize + JPEG re-encode); avatars via `sharp` (`services/auth/avatars.js`, not independently re-read but referenced consistently) |
| Database Indexes | ⚠️ Mostly present; missing the one compound index that matters most (`StudyPackage {owner, createdAt}`) |
| Error Tracking | ⚠️ In-house `ErrorLog` + admin UI exists; no external tool (Sentry) |
| CI/CD | ❌ None — no `.github/workflows`, no other CI config found |
| Docker | ❌ No `Dockerfile`, no `docker-compose.yml` |
| Environment Variables | ⚠️ `client/.env.example` exists; `server/.env.example` does not |
| Secrets | ❌ Leaked in git history, unrotated; current JWT secrets weak |
| Health Checks | ⚠️ `/api/health` exists but doesn't check real dependency (Mongo) health |
| Cron Jobs | ✅ `setInterval`-based (not a real cron, but functionally equivalent for this scale): hourly `purgeExpiredDeletions` |
| Queue | ⚠️ Functional, in-process only — single-instance ceiling, self-documented in ADR-0001 |
| Tests | ❌ None |
| Lint/Format | ❌ None configured |
| Webhook Idempotency | ❌ Missing (Stripe event.id not deduplicated) |
| Cascade Deletes | ❌ Missing (`QuizAttempt`/`FlashcardReview`/`AiUsage` orphaned on package delete) |

---

## Final Verdict

## ❌ Not Ready for Production

The reasons are almost entirely operational, not architectural: leaked, unrotated credentials in git history; a billing integration that is currently non-functional end-to-end due to one missing environment variable; weak JWT secrets in the active configuration; zero automated tests; and no deployment/CI infrastructure of any kind. None of these require redesigning anything — they require rotating secrets, setting one Stripe value, generating two random strings, and building out infrastructure (CI, tests, Docker) that has simply not been started yet. The code quality underneath all of this is genuinely strong, which is exactly why the gap is closable in days rather than weeks once someone sits down and works through `PRODUCTION_TODO.md`'s Critical section in order.

**Production Confidence: 40%** — reflecting high confidence in the application logic itself (correctness, concurrency handling, security design) and low confidence in the operational readiness surrounding it (secrets, tests, deployment, monitoring) exactly as evidenced throughout this audit.
