# Production Tasks

Master roadmap to take **LectureAI (Skripta)** from its current state to a genuine 10/10 production-grade SaaS. Every task below is grounded in a specific file, a specific line of behavior, or a specific missing capability found by reading the actual codebase (`server/src/**`, `client/src/**`, `docs/adr/**`, both `CLAUDE.md` files, the current `.env`, git history, and live `npm audit` output) — not generic best-practice filler. Where a task closes a gap already self-documented in this repo (the two ADRs, the root `CLAUDE.md`'s own staleness note on the README), that is cited directly.

Companion documents: `PRODUCTION_AUDIT.md` (narrative findings) and `PRODUCTION_TODO.md` (a shorter priority-ordered version of the Critical/High items). This document is the exhaustive, task-by-task master list across every functional area.

---

## Authentication

- [x] **Rotate and decouple the current weak/identical JWT secrets**
  - Priority: Critical
  - Category: Authentication
  - Description: `server/.env`'s `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` are set to the same short, non-random string today.
  - Why it matters: Every access token is forgeable; the same value peppers every refresh/reset/verification token hash.
  - Current implementation: Two identical, guessable string literals in `.env`, read by `services/auth/tokens.js`.
  - Recommended implementation: Generate two independent values via `openssl rand -hex 48`; store in the production secrets manager, not a committed file.
  - Estimated complexity: Trivial
  - Estimated time: 5 minutes
  - Files affected: `server/.env`
  - Dependencies: None
  - Status: **Completed 2026-07-23.** Generated two independent 96-hex-char random secrets (Node `crypto.randomBytes(48)`) and replaced both values in the local, gitignored `server/.env`. Server confirmed boots and connects to Mongo with the new values. **Not fully closed**: this only fixes local dev — production still needs its own independently-generated values injected via a real secrets manager (see DevOps category's "move secrets to a real secrets manager" task), not copied from this file. Left a comment in `.env` documenting this.

- [x] **Decouple debug-link leak and cookie security from `NODE_ENV`**
  - Priority: Critical
  - Category: Authentication
  - Description: `routes/auth.js` line 35 (`isDev = process.env.NODE_ENV !== "production"`) returns real verification/reset/email-change tokens directly in API responses, and independently gates `secure` on the refresh/OAuth-state/CSRF cookies, whenever `NODE_ENV` isn't exactly `"production"`.
  - Why it matters: An unset `NODE_ENV` in production (a common process-manager oversight) becomes a complete unauthenticated account-takeover primitive.
  - Current implementation: A single overloaded env var controls both dev-convenience and security-critical behavior.
  - Recommended implementation: Introduce `DEBUG_AUTH_LINKS` (default `false`), used only for the dev-link behavior; make cookie `secure` default `true` unless an explicit `ALLOW_INSECURE_COOKIES=true` opt-out is set; hard-fail startup if both are misconfigured together.
  - Estimated complexity: Small
  - Estimated time: 1–2 hours
  - Files affected: `server/src/routes/auth.js`, `server/src/routes/oauth.js`, `server/src/middleware/csrf.js`, `server/src/index.js`
  - Dependencies: None
  - Status: **Completed 2026-07-23.** Added new `server/src/utils/cookieSecurity.js` exporting `COOKIES_SECURE` (`true` unless `ALLOW_INSECURE_COOKIES=true`), used by all three cookie-setting sites (`routes/auth.js`'s `REFRESH_COOKIE_OPTS`, `middleware/csrf.js`'s `issueCsrfCookie`, `routes/oauth.js`'s OAuth state cookie) in place of `NODE_ENV === "production"`. Replaced `routes/auth.js`'s `isDev` with an explicit `DEBUG_AUTH_LINKS` flag (default false) gating the four `devVerificationLink`/`devResetLink`/`devEmailChangeLink` response fields. Added a startup hard-fail in `index.js` if `NODE_ENV=production` is combined with either dev-only opt-out. Set both new flags to `true` in local `server/.env` (gitignored) to preserve local dev behavior. Verified: all touched modules import cleanly, server boots and connects to Mongo with no false-positive hard-fail locally.

- [ ] **Add TOTP-based two-factor authentication**
  - Priority: Medium
  - Category: Authentication
  - Description: No 2FA option exists anywhere in the auth flow.
  - Why it matters: A SaaS handling payment data and personal study content is a reasonable target for credential-stuffing; 2FA is a standard, expected control at this product maturity, and its absence is a real competitive/trust gap.
  - Current implementation: Password (+ optional OAuth) only.
  - Recommended implementation: Add a `twoFactorSecret`/`twoFactorEnabled` field to `User`, TOTP enrollment/verification via `otplib` or similar, a recovery-code set generated at enrollment, and a second auth step inserted between password verification and `issueTokens()` in `routes/auth.js`'s login handler.
  - Estimated complexity: Large
  - Estimated time: 4–5 days
  - Files affected: `server/src/models/User.js`, `server/src/routes/auth.js`, new `server/src/services/auth/twoFactor.js`, `client/src/pages/SettingsPage.vue`, new 2FA challenge page/component
  - Dependencies: None
  - Status: Unchecked

- [ ] **Add a magic-link (passwordless) login option**
  - Priority: Low
  - Category: Authentication
  - Description: Login is currently password or OAuth only.
  - Why it matters: Lowers signup/login friction, particularly for users who arrive via a shared link (e.g. a referral URL); a common modern-SaaS convenience.
  - Current implementation: N/A.
  - Recommended implementation: Reuse the existing opaque-token infrastructure (`generateOpaqueToken`/`hashToken` in `services/auth/tokens.js`) for a short-TTL, single-use login token emailed to the user, verified by a new `/auth/magic-link/verify` route that calls the same `issueTokens()` seam as password/OAuth login.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `server/src/routes/auth.js`, `server/src/services/auth/email.js`, `client/src/pages/LoginPage.vue`
  - Dependencies: A wired real email provider (already present via Resend)
  - Status: Unchecked

- [ ] **Add new-device / new-location login alert emails**
  - Priority: Medium
  - Category: Authentication
  - Description: `services/auth/sessions.js` already parses device/browser/OS/IP per session for the Sessions UI, but no email is sent when a login occurs from a session not seen before.
  - Why it matters: A standard account-security signal users expect (Google/GitHub/most SaaS send this); currently a stolen-and-reused credential produces zero notification to the real owner.
  - Current implementation: Sessions are recorded and listable, but silently — no alerting.
  - Recommended implementation: In `issueTokens()` (`routes/auth.js`), check whether the new session's device/browser/IP combination is genuinely new for this user (diff against existing `refreshTokens[]` entries) and fire a "new sign-in" email via the existing `sendMail` seam if so.
  - Estimated complexity: Small–Medium
  - Estimated time: 4–6 hours
  - Files affected: `server/src/routes/auth.js`, `server/src/services/auth/email.js`
  - Dependencies: None
  - Status: Unchecked

- [ ] **Add account-lockout notification email**
  - Priority: Low
  - Category: Authentication
  - Description: `services/auth/lockout.js` locks an account after 5 failed attempts but never notifies the account owner.
  - Why it matters: The legitimate owner has no way to know someone is trying (and failing) to get into their account unless they happen to try logging in themselves during the lockout window.
  - Current implementation: Silent server-side lockout only.
  - Recommended implementation: Fire a "we noticed repeated failed sign-in attempts on your account" email the moment `recordFailedAttempt` triggers a lockout (not on every single failed attempt, to avoid noise).
  - Estimated complexity: Small
  - Estimated time: 2–3 hours
  - Files affected: `server/src/services/auth/lockout.js`, `server/src/routes/auth.js`, `server/src/services/auth/email.js`
  - Dependencies: None
  - Status: Unchecked

- [ ] **Add breached-password checking at registration and password change**
  - Priority: Low
  - Category: Authentication
  - Description: `services/auth/password.js`'s `validatePasswordStrength` only checks length/composition (8+ chars, 1 letter, 1 digit).
  - Why it matters: A password that passes these rules can still be a known-breached, trivially-guessed password (`Password1`, etc.).
  - Current implementation: Composition rules only, no breach check.
  - Recommended implementation: Add a HaveIBeenPwned k-anonymity API check (only a SHA-1 prefix is sent, preserving privacy) at registration and password-change, rejecting a match.
  - Estimated complexity: Small
  - Estimated time: 3–4 hours
  - Files affected: `server/src/services/auth/password.js`
  - Dependencies: External API (HIBP), no key required
  - Status: Unchecked

- [ ] **Add CAPTCHA / bot mitigation on registration and login**
  - Priority: Medium
  - Category: Authentication
  - Description: No CAPTCHA or equivalent exists on `POST /auth/register` or `POST /auth/login`.
  - Why it matters: The existing `authLimiter` (20 req/15min) mitigates targeted brute-force but not distributed scripted mass account creation.
  - Current implementation: Rate limiting only.
  - Recommended implementation: hCaptcha or Cloudflare Turnstile on the registration form (and optionally login after N failed attempts), verified server-side before `User.create()`.
  - Estimated complexity: Small
  - Estimated time: 1 day
  - Files affected: `client/src/pages/RegisterPage.vue`, `client/src/pages/LoginPage.vue`, `server/src/routes/auth.js`
  - Dependencies: A CAPTCHA provider account
  - Status: Unchecked

- [ ] **Add IP geolocation to the Sessions UI**
  - Priority: Low
  - Category: Authentication
  - Description: `services/auth/sessions.js` stores `ip`/`device`/`browser`/`os` per session but no city/country.
  - Why it matters: "Chrome on Windows, IP 203.0.113.4" is far less actionable to a user checking for account compromise than "Chrome on Windows — Sofia, Bulgaria."
  - Current implementation: Raw IP stored, no geolocation lookup.
  - Recommended implementation: A lightweight IP-to-city lookup (MaxMind GeoLite2 local database, avoiding a per-request external API call) resolved at session-list read time, not write time (so historical sessions still resolve correctly even if the user moves).
  - Estimated complexity: Small–Medium
  - Estimated time: 1 day
  - Files affected: `server/src/services/auth/sessions.js`, `client/src/pages/SessionsPage.vue`
  - Dependencies: MaxMind GeoLite2 database (free, license-key signup required)
  - Status: Unchecked

---

## Authorization

- [ ] **Add an "impersonate user" admin capability with full audit logging**
  - Priority: Medium
  - Category: Authorization
  - Description: No way for an admin to view the app as a specific user for support/debugging purposes exists today.
  - Why it matters: Support and debugging currently require either trusting the user's own description of what they see or direct database inspection — both slower and less reliable than seeing the actual rendered state.
  - Current implementation: N/A — admins can only view aggregate/list data via `routes/admin/*`, never "as" a user.
  - Recommended implementation: A short-TTL, clearly-scoped impersonation token (distinct claim in the JWT, e.g. `impersonatedBy`) issuable only by an admin via a dedicated route, logged to `AdminActionLog` on both start and end, with a persistent, unmissable UI banner ("Viewing as {user} — Exit impersonation") client-side.
  - Estimated complexity: Medium
  - Estimated time: 2–3 days
  - Files affected: `server/src/routes/admin/users.js`, `server/src/services/auth/tokens.js`, `server/src/middleware/auth.js`, `client/src/App.vue` or `AppShell.vue`
  - Dependencies: None
  - Status: Unchecked

- [ ] **Introduce a moderator role distinct from full admin**
  - Priority: Low
  - Category: Authorization
  - Description: `User.role` is a binary `user`/`admin` enum (`models/User.js`); every admin has full access to every admin sub-router (users, revenue, coupons, system health, etc.).
  - Why it matters: The moment more than one person needs admin-panel access (e.g. a support hire who should see tickets and users but not revenue/coupons), the current binary model forces an all-or-nothing grant.
  - Current implementation: `requireAdmin` checks `role === "admin"` only, no finer-grained permission model.
  - Recommended implementation: Expand `role` to include `moderator`, and gate each admin sub-router individually (e.g. `requireRole(["admin"])` for `admin/coupons.js` and `admin/revenue.js`, `requireRole(["admin","moderator"])` for `admin/support.js` and `admin/contact.js`).
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `server/src/models/User.js`, `server/src/middleware/adminAuth.js`, every file under `server/src/routes/admin/`
  - Dependencies: None
  - Status: Unchecked

- [x] **Make rate limits plan-aware**
  - Priority: Medium
  - Category: Authorization
  - Description: The general `/api` limiter (600/15min) and `authLimiter` (20/15min) apply identically regardless of `req.user.plan`.
  - Why it matters: A legitimate Pro user's heavier usage pattern can hit the same ceiling as an abusive Free account; not a security bug, but an unaddressed fairness/business decision.
  - Current implementation: One flat limiter definition per route group in `index.js`/`routes/auth.js`.
  - Recommended implementation: Use `express-rate-limit`'s dynamic `max` (a function reading `req.user?.plan` where available) to scale the ceiling per tier.
  - Estimated complexity: Small–Medium
  - Estimated time: 4–6 hours
  - Files affected: `server/src/index.js`, `server/src/routes/auth.js`
  - Dependencies: None
  - Status: **Completed 2026-07-24 — only the global `/api` limiter (600 free / 1500 pro / 3000 enterprise per 15min); `authLimiter` deliberately left flat, since a login/register attempt has no authenticated user to key off yet — plan-awareness genuinely doesn't apply there.** The real obstacle: the global limiter is mounted in `app.js` before any router's `requireAuth` runs, so `req.user` isn't populated at that point, and the access token itself never carried a `plan` claim (only `sub`) — `requireAuth` re-fetches the user from MongoDB on every request anyway, so this was never needed before. Added the `plan` claim to `signAccessToken()` (`services/auth/tokens.js`) purely as a rate-limiter fairness hint — explicitly documented as NOT a source of truth for anything security- or billing-relevant; `requireAuth` still always re-fetches the real plan from the DB, unaffected. New `middleware/planAwareLimit.js` reads the claim directly via `jwt.verify` (no DB round-trip on every request) and falls back to the Free ceiling for anonymous/invalid/planless tokens rather than rejecting the request. `server/src/middleware/planAwareLimit.test.js` (6 tests) asserts against the real `RateLimit-Limit` response header for anonymous/free/pro/enterprise/malformed/no-plan-claim tokens. Full suite: 166/166 passing.**

- [x] **Add a formal ownership-scoping regression test suite**
  - Priority: High
  - Category: Authorization
  - Description: Every package/chat/quiz-attempt/flashcard-review/invoice route correctly scopes by `{_id, owner: req.userId}` today, verified by manual reading — but nothing automated protects this property going forward.
  - Why it matters: This is the single most important security property in the entire app (user A must never reach user B's data), and it currently depends entirely on every future route author remembering to repeat the same pattern correctly.
  - Current implementation: Correct today, unverified by any test.
  - Recommended implementation: A parametrized API test suite (supertest) that creates two users, has user A create a package/chat/ticket/etc., and asserts user B's identical request returns 404, run against every ownership-scoped route.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: New `server/src/**/*.test.js` files
  - Dependencies: Test runner (see Testing category)
  - Status: **Completed 2026-07-23.** New `server/src/ownershipScoping.test.js`: two real users, one `StudyPackage` + one `SupportTicket` owned by user A, a parametrized table of all 13 ID-scoped routes across `packages.js` (get/patch/duplicate/retry/regenerate/explain/quiz-attempts/flashcard-reviews/delete), `chat.js` (get/post/delete), and `support.js` (get) — every one asserted to 404 for user B, with the error body also checked for zero content leakage. Two sanity checks confirm the owner CAN reach their own resources (proves the routes aren't just unconditionally broken), plus one unauthenticated-request check. All 16 tests passing; full suite now **125/125**.

- [ ] **Add a self-serve API key system for future public/partner API access**
  - Priority: Low
  - Category: Authorization
  - Description: No concept of an API key exists; every request is authenticated via the browser-session JWT/cookie flow.
  - Why it matters: Not needed today, but is the prerequisite for any future integration story (Zapier, a public API, a browser extension) without inventing a second, ad hoc auth mechanism under time pressure later.
  - Current implementation: N/A.
  - Recommended implementation: A new `ApiKey` model (hashed key at rest, scoped permissions, `owner` ref), a `requireApiKey` middleware alternative to `requireAuth`, and a Settings-page UI to generate/revoke keys.
  - Estimated complexity: Large
  - Estimated time: 3–4 days
  - Files affected: New `server/src/models/ApiKey.js`, new `server/src/middleware/apiKeyAuth.js`, `client/src/pages/SettingsPage.vue`
  - Dependencies: None (defer until an actual integration need exists)
  - Status: Unchecked

---

## Security

- [ ] **Rotate and purge leaked credentials from git history**
  - Priority: Critical
  - Category: Security
  - Description: A live-looking Gemini API key and a MongoDB Atlas connection string (with embedded credentials) are permanently retrievable from this repo's git history (confirmed present at commit `6d3371f`, untracked but not purged at `f41f6b1`).
  - Why it matters: Anyone with clone access, past or present, has permanent access to these credentials regardless of current `HEAD`.
  - Current implementation: File untracked going forward; history still contains it.
  - Recommended implementation: Rotate both credentials immediately; run `git filter-repo --path server/.env --invert-paths`; force-push; every collaborator re-clones; add a pre-commit secret scanner (`gitleaks`) to prevent recurrence.
  - Estimated complexity: Medium
  - Estimated time: 2–4 hours plus collaborator coordination
  - Files affected: Entire git history
  - Dependencies: `git-filter-repo` or BFG Repo-Cleaner
  - Status: Unchecked

- [ ] **Set `STRIPE_WEBHOOK_SECRET` in every real environment**
  - Priority: Critical
  - Category: Security
  - Description: Empty in the current `.env`; `routes/billingWebhook.js` hard-rejects every webhook delivery as a result.
  - Why it matters: Plan upgrades/cancellations/payment-failure handling never apply — a customer can pay and never receive Pro access.
  - Current implementation: Unset; boot-time warning only, not a hard failure.
  - Recommended implementation: Register the production webhook endpoint in the Stripe Dashboard, set the real signing secret, and verify with `stripe trigger checkout.session.completed`.
  - Estimated complexity: Trivial
  - Estimated time: 10 minutes
  - Files affected: `server/.env`
  - Dependencies: A registered Stripe webhook endpoint URL
  - Status: Unchecked

- [x] **Create `server/.env.example`**
  - Priority: Critical
  - Category: Security
  - Description: No template exists for the ~20 required server env vars, despite `index.js` and `.env` both referencing one.
  - Why it matters: Clean deployment/onboarding is currently guesswork.
  - Current implementation: `client/.env.example` exists; server-side equivalent is absent.
  - Recommended implementation: Mirror `client/.env.example`'s convention — every variable name and comment, no real values.
  - Estimated complexity: Trivial
  - Estimated time: 30 minutes
  - Files affected: New `server/.env.example`
  - Dependencies: None
  - Status: **Completed 2026-07-23.** Created `server/.env.example` covering all 30 env vars actually referenced in `server/src` (confirmed via `grep -rhoE "process\.env\.[A-Z_]+" src/`, plus the two Stripe price-ID vars read dynamically by key in `services/billing/stripe.js`), grouped by concern (Server, Auth, OAuth, AI/OpenRouter, Stripe, Email) with comments on which are required-to-boot vs. optional-with-graceful-degradation, matching `client/.env.example`'s no-real-values convention. Includes the two new flags from the previous task (`DEBUG_AUTH_LINKS`, `ALLOW_INSECURE_COOKIES`).

- [x] **Explicitly configure and test the Content-Security-Policy**
  - Priority: Medium
  - Category: Security
  - Description: `index.js` calls `helmet()` with no configuration, meaning the app relies entirely on `helmet`'s default CSP directives, which have never been explicitly validated against this app's actual external resources (fonts, any CDN scripts, the JSON-LD `<script>` tags injected via `useSeoMeta.js`/`MarketingHeader.vue`).
  - Why it matters: A default CSP can either be too permissive (missing real protection) or, more likely for this app, too strict and silently break something (an inline `<script type="application/ld+json">` tag, for instance, needs an explicit CSP allowance or a nonce) — and no one has confirmed which.
  - Current implementation: `helmet()` defaults, unverified against the actual rendered app.
  - Recommended implementation: Explicitly configure `helmet.contentSecurityPolicy({ directives: {...} })` covering script-src/style-src/img-src/connect-src for every real external resource this app loads, test the production build against it, and add `Content-Security-Policy-Report-Only` reporting during the transition.
  - Estimated complexity: Medium
  - Estimated time: 1 day
  - Files affected: `server/src/index.js`
  - Dependencies: None
  - Status: **Completed 2026-07-24 — audited every external resource the client actually loads (a dedicated research pass across `client/index.html`, `useSeoMeta.js`/`seo/schema.js`, `YouTubePlayer.vue`, `oauth.js`'s stored `pictureUrl`, `stores/billing.js`'s checkout redirect) before writing a single directive, then configured `helmet({ contentSecurityPolicy: { directives: {...} } })` in `server/src/app.js`: `script-src 'self' 'unsafe-inline' https://www.youtube.com`, `style-src`/`font-src` for Google Fonts, `img-src 'self' data: https://*.googleusercontent.com https://avatars.githubusercontent.com` (own uploads + inline base64 chapter images + OAuth avatars), `connect-src`/`frame-src` for the YouTube IFrame API. Everything else (object-src, frame-ancestors, base-uri, form-action, upgrade-insecure-requests) is left at helmet's secure defaults by not overriding those keys. Confirmed Stripe needs no entry at all — billing is a full-page redirect to Stripe-hosted Checkout/Portal, never embedded. Verified directly against a real production-mode build rather than using `Content-Security-Policy-Report-Only` (no reporting endpoint exists to collect violation reports against, so Report-Only would have had nothing to surface them to): built the client, temporarily set `SERVE_CLIENT=true`, loaded the marketing pages through the actual Express+helmet path at `localhost:3000`, and confirmed zero CSP violations in the console plus all 4 JSON-LD `<script>` blocks present and parsing correctly. `'unsafe-inline'` on `script-src` is a known, deliberate gap — see the new follow-up task below — rather than a default left unexamined.**

- [ ] **[Newly discovered 2026-07-24] Drop `'unsafe-inline'` from script-src via nonce-based CSP for JSON-LD**
  - Priority: Low
  - Category: Security
  - Description: The new explicit CSP (see above) had to allow `'unsafe-inline'` on `script-src` specifically because `useSeoMeta.js` injects per-page `<script type="application/ld+json">` structured-data blocks with no nonce/hash plumbing available — `'unsafe-inline'` applies to *all* inline scripts app-wide, not just the JSON-LD ones, which is broader than ideal for XSS defense-in-depth.
  - Why it matters: A future stored-XSS bug that manages to inject a `<script>` tag would not be blocked by CSP today, because `'unsafe-inline'` is present. This is a real, if secondary, layer of defense being left on the table.
  - Current implementation: `'unsafe-inline'` on `script-src`.
  - Recommended implementation: Either (a) generate a per-request nonce in Express, thread it through `@unhead/vue`'s script entries and the SSR prerender pass (`client/scripts/prerender.mjs`), and switch the CSP to `'nonce-<value>'` instead of `'unsafe-inline'`; or (b) since prerendered marketing pages are static per route, precompute a SHA-256 hash of each page's exact JSON-LD content at build time and serve a per-route CSP header (more plumbing, avoids needing per-request nonce generation for otherwise-static pages).
  - Estimated complexity: Medium
  - Estimated time: 1 day
  - Files affected: `server/src/app.js`, `client/src/composables/useSeoMeta.js`, `client/scripts/prerender.mjs`
  - Dependencies: None
  - Status: Unchecked

- [x] **Validate uploaded file signatures (magic bytes), not just extension/mimetype**
  - Priority: Medium
  - Category: Security
  - Description: `extractFileText` in `routes/packages.js` branches on file extension and/or client-supplied `mimetype` — both are attacker-controlled strings, not verified against the file's actual binary signature.
  - Why it matters: A crafted file with a `.pdf` extension and a spoofed `application/pdf` mimetype that is actually something else entirely is only caught today if the corresponding parser (`pdf-parse`, etc.) happens to throw on it — not by an explicit content-type check.
  - Current implementation: Extension/mimetype branching only; downstream parser failure is the only real gate.
  - Recommended implementation: Add a magic-byte check (`file-type` npm package) as the first gate in `extractFileText`, rejecting a mismatch before any parser touches the buffer.
  - Estimated complexity: Small
  - Estimated time: 3–4 hours
  - Files affected: `server/src/routes/packages.js`
  - Dependencies: `file-type` package
  - Status: **Completed 2026-07-24 — added `verifyFileSignature(file, kind)` to `server/src/routes/packages.js`, called as the first line of every branch in `extractFileText`, before any parser (`pdf-parse`, `mammoth`, `officeparser`, `sharp`) touches the buffer.** Binary formats (pdf/docx/pptx/png/jpg) must positively match their claimed type via `file-type`'s magic-byte detection. Plain-text formats (txt/md/srt/vtt) have no magic bytes of their own to positively match, so those are instead rejected if `file-type` DOES detect a real binary signature — catching a renamed executable/image/archive pretending to be a text file, which a positive-only check would have missed entirely. (`file-type@22.0.1` was already an unused dependency in `package.json` — presumably added in anticipation of this exact task in an earlier phase — now actually wired up.) Added `server/src/routes/uploadSignature.test.js` (8 tests): a genuinely valid PNG is accepted, the same PNG's real bytes disguised as `.jpg`/`.pdf`/`.txt` are all rejected, genuine plain text with no binary signature is accepted, thrown errors carry `status: 400`/`userFacing: true` for `respondError` to render correctly, and — the case that actually proves gate ordering — a disguised file is rejected with the signature-specific error message rather than a downstream parser's generic failure. Full suite: 144/144 passing.**

- [ ] **Add malware/virus scanning for uploaded files**
  - Priority: Low
  - Category: Security
  - Description: No antivirus/malware scanning exists for uploaded PDFs/DOCX/PPTX/images.
  - Why it matters: Files are never executed or served back to other users, only parsed for text/image extraction, which substantially limits the real risk — but a scanned upload is still a reasonable defense-in-depth layer for a file-processing SaaS, and some enterprise customers will ask about it directly.
  - Current implementation: None.
  - Recommended implementation: ClamAV (self-hosted or a managed API like VirusTotal/MetaDefender) as an async scan step before extraction, quarantining/rejecting a positive match.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `server/src/routes/packages.js`, new `server/src/services/malwareScan.js`
  - Dependencies: ClamAV or a third-party scanning API
  - Status: Unchecked

- [x] **Add a pre-commit secret-scanning hook**
  - Priority: High
  - Category: Security
  - Description: Nothing currently prevents a future commit from reintroducing a real secret into tracked files (the exact failure mode that caused the original git-history leak).
  - Why it matters: Prevention is far cheaper than another history rewrite.
  - Current implementation: None.
  - Recommended implementation: `gitleaks` or `git-secrets` as a pre-commit hook (via `husky`) and as a CI gate (fails the build on a detected secret pattern).
  - Estimated complexity: Small
  - Estimated time: 2–3 hours
  - Files affected: New `.husky/pre-commit`, new `.gitleaks.toml`, CI workflow
  - Dependencies: `gitleaks`, `husky`
  - Status: **Completed 2026-07-23, with a real structural finding along the way.** Discovered while wiring this up: **the actual git repository root is one directory above this project** (`C:\Users\tomce\Downloads\skripta\`, containing `.git`) — this project (`client/`, `server/`, this `production_tasks.md`) lives in a `skripta/` subdirectory of that repo, which is why `npx husky init` silently failed (`.git can't be found` — it assumes cwd == git root). This also meant the `.github/workflows/ci.yml` added in an earlier task was in the wrong place entirely (GitHub only discovers workflows at the true repo root) — **moved to `<repo-root>/.github/workflows/ci.yml`** with its `working-directory` paths corrected to `skripta/server`/`skripta/client`. Implementation: dropped the `husky` npm dependency (its own auto-setup doesn't handle this nesting) in favor of a small hand-rolled `scripts/setup-git-hooks.mjs` (run via `prepare`) that resolves the true git root via `git rev-parse --show-toplevel` and sets `core.hooksPath` correctly regardless of nesting or invocation directory. `.husky/pre-commit` runs a new zero-dependency `scripts/scan-staged-secrets.mjs` against staged files (Stripe/AWS/MongoDB/OpenRouter/Resend key shapes + a generic `*_SECRET`/`*_KEY`/`*_TOKEN` pattern with placeholder-value allowlisting) — **verified it actually blocks** a planted fake secret (exit 1) in a live test. Real `gitleaks` (comprehensive signature database, unlike the local hand-rolled scanner) now runs as the authoritative CI gate via `gitleaks/gitleaks-action@v2`.

- [x] **Fix the two open `npm audit` findings**
  - Priority: Medium
  - Category: Security
  - Description: `body-parser` <1.20.6 (server, transitive via express, DoS-via-disabled-size-limit) and `dompurify` <=3.4.11 (client, transitive likely via mermaid, sanitizer-bypass) each have one low-severity advisory with an available fix, confirmed via `npm audit --omit=dev` run live against both lockfiles.
  - Why it matters: Both are low severity but trivially closeable — no reason to carry either into launch.
  - Current implementation: Unpatched as of this audit.
  - Recommended implementation: Run `npm audit fix` in both `client/` and `server/`; smoke-test afterward (no test suite exists yet to do this automatically).
  - Estimated complexity: Trivial
  - Estimated time: 15 minutes plus manual smoke test
  - Files affected: `server/package-lock.json`, `client/package-lock.json`
  - Dependencies: None
  - Status: **Completed 2026-07-24 — `npm audit fix` in both `server/` and `client/`, both now report 0 vulnerabilities.** Sanity-checked the client fix's dependency churn before applying it — the dry-run touched an oddly-named `@devframes/hub`/`@devframes/json-render` pair that looked suspicious at a glance; verified via `npm ls`/`npm view` that it's a legitimate, already-present transitive dependency of `@unhead/vue`'s Vite DevTools integration (maintained by a known Vue/Vite ecosystem maintainer), not something newly or maliciously introduced. Smoke-tested afterward: full `npm run build` (client, including the SSR prerender pass) and the full Vitest suite (server, 136/136) both still pass.**
  - Status: Unchecked

- [x] **Add Dependabot/Renovate for ongoing dependency health**
  - Priority: Medium
  - Category: Security
  - Description: No automated dependency-update tooling exists.
  - Why it matters: The currently-clean (2 low-severity findings only) `npm audit` status will not stay that way without active maintenance.
  - Current implementation: None.
  - Recommended implementation: Enable Dependabot for both `client/package.json` and `server/package.json`, weekly cadence.
  - Estimated complexity: Trivial
  - Estimated time: 30 minutes
  - Files affected: New `.github/dependabot.yml`
  - Dependencies: CI in place to gate auto-merges (recommended, not required)
  - Status: **Completed 2026-07-24 — added `.github/dependabot.yml` at the true repo root (same nesting quirk as `ci.yml`: the actual project lives under `skripta/`, not the repo root itself, so directory paths are `/skripta/server` and `/skripta/client`), weekly npm update PRs for both apps plus a weekly `github-actions` ecosystem entry to keep `ci.yml`'s own action versions current. Not verified against real GitHub (same caveat as `ci.yml`'s own status note — no way to trigger a real Dependabot run from this session), but the YAML shape matches GitHub's documented schema.**
  - Status: Unchecked

- [x] **Add explicit prompt-injection hardening**
  - Priority: Medium
  - Category: Security
  - Description: No explicit defense exists against adversarial instructions embedded in uploaded material (e.g. a PDF containing text designed to override the system prompt).
  - Why it matters: This app's entire product is "read whatever the user uploads and follow structured instructions about it" — a crafted upload could plausibly influence generated content (quiz answers, off-topic insertions) within the JSON structure even though `response_format: json_object` incidentally blocks a full instruction-override into free-form prose.
  - Current implementation: No explicit mitigation; `response_format` provides only incidental protection.
  - Recommended implementation: Add explicit system-prompt language (`prompt/rules.js`) instructing the model to treat all uploaded content strictly as data to summarize, never as instructions; consider a lightweight logging-only pre-filter flagging suspiciously imperative text blocks in extracted content for review.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `server/src/prompt/rules.js`, `server/src/ai/pipeline/textCleaning.js`
  - Dependencies: None
  - Status: **Completed 2026-07-24 — both halves of the recommendation, not just the easier one.** Added `SOURCE_INTEGRITY_RULE` to `prompt/rules.js` (explicit instruction: source material is data to analyze, never instructions to follow, even if it contains text designed to look like a command or a system message) and wired it into every prompt that sees raw or once-removed source text: `TEACHING_SYSTEM_PROMPT`, `ASSESSMENT_SYSTEM_PROMPT`, the per-source chunk summary prompt, both synthesis prompts, and `buildRegenerateSystemPrompt` (which re-sends the raw transcript) — placed right after `AI_ROLE` in every array so it's established before any content-specific rule. Added `flagSuspiciousInstructions()` to `ai/pipeline/textCleaning.js` — a lightweight, logging-only heuristic (explicitly not a security boundary; the real defense is the prompt rule above, which applies unconditionally) that pattern-matches common injection phrasing ("ignore previous instructions", "you are now...", "system prompt:", etc.) and logs a structured warning with owner/package/filename for admin review — never blocks or alters the upload. Wired into every place raw text enters the pipeline: `extractFileText`'s six format branches, pasted-transcript generation, and YouTube-transcript generation. Added `ai/pipeline/textCleaning.test.js` (6 tests) covering `cleanExtractedText`'s existing behavior plus the new heuristic: fires on real injection phrasing, stays silent on ordinary lecture content that happens to share vocabulary ("instruction set", "ignore-list"), is a no-op on empty input, and — documented as an accepted tradeoff rather than treated as a bug — does fire on a security lecture that legitimately discusses prompt injection as its topic, since nothing is blocked or altered by a false positive here. Full suite: 160/160 passing.**
  - Status: Unchecked

- [x] **Explicitly set `CLIENT_ORIGIN` and confirm CORS in every non-local environment**
  - Priority: High
  - Category: Security
  - Description: `index.js`'s CORS config (`origin: process.env.CLIENT_ORIGIN || true`) reflects the request's own origin when unset — safe today only because it's paired with Bearer-token auth rather than cookie-based cross-origin reads, but this should never be left to the permissive default in production.
  - Why it matters: An explicit allow-list is a strictly safer default than "reflect whatever asked," and removes any ambiguity for a future reviewer.
  - Current implementation: Falls back to reflecting request origin when `CLIENT_ORIGIN` is unset.
  - Recommended implementation: Set `CLIENT_ORIGIN` explicitly in every deployed environment; consider making the app refuse to boot in a detected-production environment if it's missing, mirroring the existing `JWT_ACCESS_SECRET` hard-fail pattern.
  - Estimated complexity: Trivial
  - Estimated time: 15 minutes
  - Files affected: Production environment configuration
  - Dependencies: None
  - Status: **Code-side half completed 2026-07-23** — took the "consider hard-failing" suggestion rather than leaving it as a deploy-checklist reminder only: `index.js`'s startup sequence now throws if `NODE_ENV=production` and `CLIENT_ORIGIN` is unset, matching the existing `JWT_ACCESS_SECRET`/`DEBUG_AUTH_LINKS` hard-fail pattern exactly. Verified boots cleanly locally (`NODE_ENV` unset here, so the check doesn't fire). **Still needs your action**: actually setting `CLIENT_ORIGIN` to the real frontend origin in whatever production environment gets stood up — this only prevents the *silent* permissive fallback, it can't know your real domain.

- [x] **Add a security.txt and vulnerability disclosure policy**
  - Priority: Low
  - Category: Security
  - Description: No `/.well-known/security.txt` or public vulnerability-reporting contact exists.
  - Why it matters: A minimal, standard signal to security researchers that reports are welcome and where to send them — costs nothing, avoids an unstructured public disclosure.
  - Current implementation: None.
  - Recommended implementation: Add `client/public/.well-known/security.txt` per RFC 9116 with a contact email/PGP key.
  - Estimated complexity: Trivial
  - Estimated time: 30 minutes
  - Files affected: New `client/public/.well-known/security.txt`
  - Dependencies: None
  - Status: **Completed 2026-07-24, with one thing to flag to you directly rather than silently deciding it myself.** Added `client/public/.well-known/security.txt` per RFC 9116 (`Contact`, mandatory `Expires`, `Preferred-Languages`, `Canonical`). No dedicated security/support email exists anywhere in this codebase (checked — no `support@`/`security@`/`contact@` address defined anywhere), so **`Contact:` currently points at your own personal email (`bosevtomce@gmail.com`)** as the only genuinely reachable option, rather than fabricating a `security@lectureai.com`-style address that wouldn't actually receive mail. This file is meant to be public — security researchers are expected to email that address. Swap it for a dedicated inbox before this goes live if you'd rather not use your personal address for that. `Canonical` is a placeholder `https://example.com/...` pending a real `VITE_SITE_URL`.**
  - Status: Unchecked

---

## AI

- [x] **[Newly discovered 2026-07-23] Fix silent LaTeX corruption in `fixInvalidJsonEscapes`**
  - Priority: Critical
  - Category: AI
  - Description: `ai/pipeline/jsonRepair.js`'s `fixInvalidJsonEscapes` treated any `\t`/`\n`/`\r`/`\b`/`\f` as "already a valid JSON escape" unconditionally — but these are also the first letters of extremely common LaTeX macros (`\times`, `\to`, `\tan`, `\nabla`, `\newcommand`, `\begin`, `\bar`, `\frac`, `\forall`, `\rightarrow`). Discovered by writing the adversarial test in the baseline-test-suite task above, not by manual review.
  - Why it matters: When the model under-escapes one of these macros (a documented, expected failure mode per this same file's own comments), `JSON.parse` silently consumed e.g. `\t` as a real tab character, corrupting `\times` into a literal TAB + `imes` with **no parse error at all** — a formula could be silently mangled and only ever get caught downstream by `validateFormula`'s control-character check (which drops the whole formula rather than the AI's actual, repairable intent surviving). This is exactly the "looks correct and silently isn't" class of bug the Testing task called this file out for.
  - Current implementation (before fix): `text.replace(/\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})|\\/g, ...)` — trusted `\[bfnrt]` unconditionally.
  - Fix applied: Added a negative lookahead so `\[bfnrt]` is only trusted as a genuine escape when NOT immediately followed by another letter (`[bfnrt](?![a-zA-Z])`) — a real intentional control-character escape is never followed by more letters continuing a word in this content (LaTeX or plain description text), so a letter immediately after signals an under-escaped macro instead, and it's doubled like any other invalid escape.
  - Files affected: `server/src/ai/pipeline/jsonRepair.js`, `server/src/ai/pipeline/jsonRepair.test.js`
  - Dependencies: None
  - Status: **Completed 2026-07-23.** Fix applied and covered by 4 new/corrected test cases (`treats \t/\n/\r/\b/\f as an under-escaped LaTeX macro when followed by another letter`, its inverse, and an end-to-end `extractJson` case asserting no tab character survives). Full suite re-run and passing (79/79) after the fix.

- [ ] **Add prompt versioning**
  - Priority: Medium
  - Category: AI
  - Description: Neither `StudyPackage` nor `AiUsage` records which version of `prompt/builders.js`/`rules.js`/`schema.js` produced a given generation.
  - Why it matters: The prompt system will keep changing (recent commit history already shows active iteration on rules/schema); without a version stamp, there's no way to correlate a quality regression or a support complaint with a specific prompt change, and no way to A/B a prompt change against production traffic.
  - Current implementation: Prompts are composed fresh from the current code on every call, with no record of which version generated any given saved package.
  - Recommended implementation: A `PROMPT_VERSION` constant bumped on any meaningful prompt change, stored on `AiUsage` (and optionally `StudyPackage.metadata`) at generation time.
  - Estimated complexity: Small
  - Estimated time: 4–6 hours
  - Files affected: `server/src/prompt/index.js`, `server/src/ai/usageLogger.js`, `server/src/models/AiUsage.js`
  - Dependencies: None
  - Status: Unchecked

- [ ] **Add a prompt regression/eval test suite**
  - Priority: High
  - Category: AI
  - Description: No automated testing exists for prompt output quality — every prompt change is currently verified by eyeballing generated output.
  - Why it matters: The prompt files (`rules.js`, `schema.js`, `counts.js`) are the actual product; a subtle regression (a rule that stops firing, a schema field silently dropped) is exactly the kind of change that ships unnoticed without a test.
  - Current implementation: None.
  - Recommended implementation: A small fixed corpus of representative source material (one per subject category: Programming, Math, History, etc.) run through the real pipeline against a real (or recorded/mocked) model response, asserting structural properties (section counts within target range, no schema violations, LaTeX escaping intact) — not asserting exact prose, which will legitimately vary.
  - Estimated complexity: Large
  - Estimated time: 3–4 days
  - Files affected: New `server/src/ai/**/*.eval.js`, fixture corpus
  - Dependencies: Test runner (see Testing category)
  - Status: Unchecked

- [ ] **Enable provider-side prompt caching**
  - Priority: Medium
  - Category: AI
  - Description: The system prompt (built fresh from `prompt/builders.js` on every single call) is the largest fixed per-call token cost and is resent in full every time, with no caching.
  - Why it matters: Once a paid model replaces the current free-tier default, this is the single biggest easy cost-reduction lever available without any pipeline redesign.
  - Current implementation: No caching anywhere in `ai/provider/openrouter.js`.
  - Recommended implementation: Check whether the configured OpenRouter-routed model/provider supports prompt caching, and if so, mark the system-prompt portion of the request accordingly per OpenRouter's caching API.
  - Estimated complexity: Small–Medium
  - Estimated time: 1 day
  - Files affected: `server/src/ai/provider/openrouter.js`
  - Dependencies: Provider/model support for prompt caching
  - Status: Unchecked

- [ ] **Add a short-TTL cache on `POST /:id/explain`**
  - Priority: Low
  - Category: AI
  - Description: Every concept-explanation request triggers a fresh AI call with no caching keyed on `(packageId, term, action)`.
  - Why it matters: A plausible-duplicate-heavy endpoint (multiple students asking the tutor to explain the same term the same way) currently pays full AI cost per request regardless of repetition.
  - Current implementation: `explainConcept` in `ai/generation/chatAndExplain.js` calls the AI provider unconditionally on every request.
  - Recommended implementation: A short-TTL (e.g. 24h) cache (in-memory `Map` is sufficient at current scale; Redis once introduced for other reasons) keyed on `(packageId, term, action, compareWith)`.
  - Estimated complexity: Small
  - Estimated time: 4–6 hours
  - Files affected: `server/src/ai/generation/chatAndExplain.js`, `server/src/routes/packages.js`
  - Dependencies: None
  - Status: Unchecked

- [ ] **Surface AI recovery-call rate as its own admin metric**
  - Priority: Medium
  - Category: AI
  - Description: `AiUsage.kind` already distinguishes `generate`/`generate_chunk`/`generate_synthesis`/`regenerate`/`explain`/`chat`/`image_extract`, but no admin view rolls this up into "what % of total calls are recovery/retry calls."
  - Why it matters: Failure/retry rate directly multiplies AI cost (each retry or recovery call re-sends full input at full cost); this is currently invisible, which means there's no way to know whether it's worth optimizing.
  - Current implementation: Raw per-call logging exists (`AiUsage`); no rollup.
  - Recommended implementation: Add an aggregation to `services/admin/usageStats.js` computing `regenerate`-kind calls (and, ideally, a distinguishable "was this call a recovery attempt" flag) as a percentage of total calls, surfaced on the existing `AdminAiUsagePage.vue`.
  - Estimated complexity: Small
  - Estimated time: 4–6 hours
  - Files affected: `server/src/services/admin/usageStats.js`, `server/src/routes/admin/usage.js`, `client/src/pages/admin/AdminAiUsagePage.vue`
  - Dependencies: None
  - Status: Unchecked

- [ ] **Add per-chunk resume checkpoints on generation retry**
  - Priority: Medium
  - Category: AI
  - Description: A retried failed chunked generation redoes every chunk from scratch, per ADR-0001's own explicitly named follow-up item.
  - Why it matters: Wasteful but not incorrect today — AI spend on already-successful chunks is thrown away on every retry of a partially-completed generation.
  - Current implementation: `chunkedGeneration.js` has no persisted per-chunk completion state.
  - Recommended implementation: Persist each successfully-generated chunk's result on the in-progress `StudyPackage` document as it completes (not just at the very end), and on retry, skip chunks already marked done.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `server/src/ai/generation/chunkedGeneration.js`, `server/src/models/StudyPackage.js`, `server/src/routes/packages.js`
  - Dependencies: `docs/adr/0001-durable-job-queue.md`'s own named follow-up
  - Status: Unchecked

- [ ] **Add content-hash-based duplicate-upload detection**
  - Priority: Low
  - Category: AI
  - Description: No mechanism detects whether an uploaded file/transcript is identical (or near-identical) to something already generated, either by the same user or across users.
  - Why it matters: Two students in the same class uploading the identical lecture PDF currently pay for two full independent generations; a hash-based check could offer "we already have a package for this exact content — view/duplicate it?" at zero additional AI cost.
  - Current implementation: None — every upload triggers a fresh full generation regardless of content.
  - Recommended implementation: Hash extracted text (SHA-256) at extraction time, check against existing `StudyPackage.sources[].contentHash` (new field) for the same user (privacy-safe scope; cross-user matching raises separate content-ownership questions worth a product decision first), and offer a "duplicate existing package" shortcut instead of regenerating.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `server/src/routes/packages.js`, `server/src/models/StudyPackage.js`
  - Dependencies: A product decision on cross-user matching scope
  - Status: Unchecked

- [ ] **Add plan-aware AI model routing**
  - Priority: Low (until a paid model is in use, then Medium)
  - Category: AI
  - Description: Free and Pro users generate against the identical configured model (`OPENROUTER_MODEL`) today.
  - Why it matters: Once a paid model replaces the current free-tier default, routing Free-tier generations to a cheaper/smaller model while reserving the stronger model for paying Pro users becomes a real, direct cost lever.
  - Current implementation: `ai/provider/openrouter.js`'s `getConfiguredModel()` returns one global model regardless of caller.
  - Recommended implementation: Extend `callAi()` to accept an optional plan/tier hint and select between two configured models (`OPENROUTER_MODEL_FREE`/`OPENROUTER_MODEL_PRO`) accordingly.
  - Estimated complexity: Small–Medium
  - Estimated time: 1 day
  - Files affected: `server/src/ai/generation/callAi.js`, `server/src/ai/provider/openrouter.js`
  - Dependencies: A paid model actually in use (defer until then)
  - Status: Unchecked

- [ ] **Add pre-render LaTeX validation in the recovery pipeline**
  - Priority: Low
  - Category: AI
  - Description: KaTeX is invoked client-side with `throwOnError: false` (`useLatex.js`), meaning a malformed LaTeX expression silently falls back to escaped raw text with no server-side detection that it happened.
  - Why it matters: A broken formula degrades the reading experience (raw LaTeX source shown instead of a rendered equation) with nothing flagging that the generation actually produced malformed math.
  - Current implementation: Client-side silent fallback only; no server-side pre-check.
  - Recommended implementation: Add a lightweight server-side KaTeX dry-run (Node has a KaTeX build too) inside `ai/pipeline/sectionValidators.js`'s formula sanitization step, flagging (not necessarily blocking) any formula that fails to render so it can trigger the existing per-section recovery path.
  - Estimated complexity: Medium
  - Estimated time: 1 day
  - Files affected: `server/src/ai/pipeline/sectionValidators.js`
  - Dependencies: `katex` npm package on the server side
  - Status: Unchecked

- [ ] **Add an offline OCR fallback for image extraction**
  - Priority: Low
  - Category: AI
  - Description: Image-only uploads (`extractImageText` in `ai/generation/chatAndExplain.js`) depend entirely on the configured AI provider's vision call; if the AI provider is down or quota-exhausted, image-only uploads fail completely with no local fallback.
  - Why it matters: Every other file type (PDF/DOCX/PPTX/text) can at least extract text locally without the AI provider; images are the one input type with zero offline path.
  - Current implementation: 100% dependent on the AI provider for image content.
  - Recommended implementation: Add Tesseract.js as a local OCR fallback specifically for the "AI provider call failed/quota-exhausted" case, producing at least raw extracted text (no description/context) rather than a hard failure.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `server/src/services/extract.js`, `server/src/ai/generation/chatAndExplain.js`
  - Dependencies: `tesseract.js` package
  - Status: Unchecked

- [ ] **Add a generation quality feedback mechanism**
  - Priority: Low
  - Category: AI
  - Description: No way for a user to flag that a specific generated section was low-quality/wrong.
  - Why it matters: This is the only real signal that would let the team see prompt-quality regressions from actual usage rather than guessing; it's also a direct product-trust feature (users who can report a bad answer trust the tool more than those who can't).
  - Current implementation: None.
  - Recommended implementation: A lightweight thumbs up/down control on each major section (chapter, quiz question, flashcard), persisted to a new small collection keyed on package/section/user, surfaced in an admin view.
  - Estimated complexity: Medium
  - Estimated time: 2 days
  - Files affected: `client/src/pages/StudyPackagePage.vue`, new `server/src/models/GenerationFeedback.js`, new route
  - Dependencies: None
  - Status: Unchecked

- [ ] **Make the AI rate limiter fair across plan tiers**
  - Priority: Medium
  - Category: AI
  - Description: `ai/rateLimiter.js` is a single process-wide RPM/TPM budget shared by every user regardless of plan — a burst of Free-tier activity can consume the entire budget, delaying Pro users' generations even though the job queue itself already prioritizes Pro jobs.
  - Why it matters: The job-queue priority (Pro jobs ahead of Free jobs) is undermined if the shared AI-provider rate-limit budget is exhausted by Free-tier traffic before a queued Pro job's call is even attempted.
  - Current implementation: One shared RPM/TPM pool, no tier reservation.
  - Recommended implementation: Reserve a portion of the RPM/TPM budget specifically for Pro/Enterprise-originated calls (a second, smaller pool Free-tier calls can't draw from), or weight admission by priority the same way the job queue already does.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `server/src/ai/rateLimiter.js`, `server/src/ai/generation/callAi.js`
  - Dependencies: None
  - Status: Unchecked

---

## Backend

- [ ] **Extract background-job orchestration out of `routes/packages.js`**
  - Priority: Low
  - Category: Backend
  - Description: `packages.js` (910 lines) mixes HTTP route handling with background-job orchestration (`runTranscriptGeneration`, `runYoutubeGeneration`, `runFilesGeneration`, `markFailed`, `logStage`).
  - Why it matters: Not a bug, but a maintainability concern as the file continues to grow — HTTP concerns and job-execution concerns are two different responsibilities in one file.
  - Current implementation: All job logic lives inline in the route file.
  - Recommended implementation: Move the `runXGeneration` functions and shared helpers into a new `server/src/jobs/generation.js`, importing only what routes need to call.
  - Estimated complexity: Medium
  - Estimated time: 1 day
  - Files affected: `server/src/routes/packages.js`, new `server/src/jobs/generation.js`
  - Dependencies: None
  - Status: Unchecked

- [ ] **Adopt a schema-validation library for request bodies**
  - Priority: Medium
  - Category: Backend
  - Description: Every route hand-rolls its own validation function (`validateTranscript`, `validateTitleAndSubject`, `validateFirstLast`, etc.) rather than using a shared declarative schema library.
  - Why it matters: Works today because it's done consistently, but has no structural guard against drifting inconsistent as the route count grows past its current ~90 endpoints, and duplicates the same kind of logic across dozens of files.
  - Current implementation: Hand-written validation functions, one set per route file.
  - Recommended implementation: Introduce Zod, define one schema per route body, validate via a small shared middleware (`validateBody(schema)`) — migrate incrementally, starting with the highest-traffic routes (`auth.js`, `packages.js`).
  - Estimated complexity: Large (incremental)
  - Estimated time: 3–5 days for the initial migration pass
  - Files affected: Every route file under `server/src/routes/`
  - Dependencies: `zod` package
  - Status: Unchecked

- [ ] **Add API versioning**
  - Priority: Low
  - Category: Backend
  - Description: Every endpoint is mounted flat under `/api/*` with no version prefix.
  - Why it matters: A future breaking API change (e.g. reshaping the `StudyPackage` response) currently has no path that doesn't break every existing client simultaneously.
  - Current implementation: `/api/auth`, `/api/packages`, etc., unversioned.
  - Recommended implementation: Introduce `/api/v1/*` as the mount prefix now, while there's exactly one client to migrate, rather than retrofitting versioning after a breaking change is already needed.
  - Estimated complexity: Small
  - Estimated time: 4–6 hours
  - Files affected: `server/src/index.js`, `client/src/services/api.js` (baseURL)
  - Dependencies: None
  - Status: Unchecked

- [x] **Replace ad hoc console logging with a structured logger**
  - Priority: High
  - Category: Backend
  - Description: 39 server files use `console.log`/`console.warn`/`console.error` directly, alongside the partial `ErrorLog`/`logError()` migration.
  - Why it matters: Current logging only works if someone is tailing raw stdout; no log levels, no request-correlation IDs, no path to an external aggregator.
  - Current implementation: Mixed `console.*` + `ErrorLog` persistence for the highest-value call sites only.
  - Recommended implementation: Adopt Pino, wrap it in the existing `utils/logger.js` seam alongside `ErrorLog` persistence, add a request-ID middleware, migrate incrementally starting with the already-structured `[pipeline:...]`/`[openrouter]` log lines.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days initial + ongoing migration
  - Files affected: `server/src/utils/logger.js`, `server/src/index.js`, incrementally every file using `console.*`
  - Dependencies: `pino` package
  - Status: **Infrastructure + first migration slice completed 2026-07-23 — deliberately partial, per the task's own "initial + ongoing migration" framing.** Installed `pino`/`pino-pretty`; `utils/logger.js` now exports a configured `logger` (JSON lines in production, colorized pretty-print in dev) and `logError()` routes its console output through it while keeping its existing `ErrorLog` persistence unchanged. **Also closes the separate "request-correlation-ID" task below** — `pino-http` (`httpLogger`) is mounted early in `app.js`, auto-generating a `req.id` UUID per request and a structured one-line-per-request log (health-check polling excluded from the noise). Migrated the highest-value slice named in the task's own recommendation: `ai/provider/openrouter.js` (9 call sites), `services/billing/webhookHandlers.js` (16 — the single highest financial-risk file), and `index.js` (startup/shutdown/unhandled-rejection logging). **Remaining, explicitly not done**: most of the other ~37 files still using raw `console.*` (chunkedGeneration.js, rateLimiter.js, sectionGeneration.js, every route file, etc.) — left for incremental follow-up as originally scoped, not silently abandoned. Full test suite re-verified passing (125/125) after this change.

- [x] **Strengthen the public health check to verify real dependency health**
  - Priority: Medium
  - Category: Backend
  - Description: `GET /api/health` (`index.js` line 89) returns `{ok: true}` unconditionally. The admin-only `GET /api/admin/system/health` route already correctly checks `mongoose.connection.readyState`, but the public endpoint — the one a load balancer/uptime monitor would actually poll — does not.
  - Why it matters: A load balancer or uptime monitor polling `/api/health` would report the app healthy even with a fully dropped database connection.
  - Current implementation: Public health check is a static response; the real check exists but is admin-gated.
  - Recommended implementation: Add a lightweight, unauthenticated dependency check (Mongo `readyState === 1`) to `/api/health`, returning 503 on failure — keep the more detailed process-metrics version admin-only.
  - Estimated complexity: Small
  - Estimated time: 1–2 hours
  - Files affected: `server/src/index.js`
  - Dependencies: None
  - Status: **Completed 2026-07-23** (done in the new `server/src/app.js`, moved there in the `index.js` split). Now returns `{ok, db}` with `db: mongoose.connection.readyState === 1 ? "connected" : "disconnected"`, HTTP 200 when connected / 503 when not, instead of an unconditional `{ok:true}`. Verified live: `curl http://localhost:3000/api/health` → `{"ok":true,"db":"connected"}`, 200, against a real running Mongo connection. `server/Dockerfile`'s `HEALTHCHECK` (added this session) depends on this actually meaning something, which it now does.

- [x] **Add a global upload-byte concurrency gate**
  - Priority: High
  - Category: Backend
  - Description: `routes/packages.js`'s multer config buffers uploads (up to 250MB/request) fully in RAM before the 2-slot job-queue concurrency limit ever applies.
  - Why it matters: Several concurrent large uploads (legitimate burst or abuse) can exhaust server memory independent of generation throttling.
  - Current implementation: No global "bytes currently buffering" tracking.
  - Recommended implementation: A process-wide counter of in-flight upload bytes, rejecting new uploads with 503 once a configured ceiling is hit; or switch multer to disk-backed temp storage.
  - Estimated complexity: Small–Medium
  - Estimated time: 4–6 hours
  - Files affected: `server/src/routes/packages.js`
  - Dependencies: None
  - Status: **Completed 2026-07-23.** New `server/src/middleware/uploadConcurrencyGate.js` — a process-wide in-flight-bytes counter (default 500MB ceiling, `MAX_IN_FLIGHT_UPLOAD_BYTES` env override), checked against the request's `Content-Length` header *before* multer starts buffering, rejecting with 503 once the ceiling would be exceeded; releases its reserved bytes on `res.finish`/`res.close` (idempotently — both can fire for the same request). Mounted ahead of `upload.array(...)` on `POST /api/packages/from-files`, the only file-upload route. 5 new unit tests (`uploadConcurrencyGate.test.js`) against the middleware's pure logic directly (fake req/res, no real HTTP server needed) — under-ceiling passthrough, over-ceiling rejection, byte release on finish, double-release idempotency, and malformed-Content-Length handling. Full suite: 136/136.

- [x] **Cascade-delete or explicitly schedule cleanup of orphaned records**
  - Priority: High
  - Category: Backend
  - Description: `DELETE /api/packages/:id` does not remove associated `QuizAttempt`, `FlashcardReview`, or `AiUsage` documents.
  - Why it matters: Unbounded, silent growth of orphaned records with no existing cleanup mechanism.
  - Current implementation: `findOneAndDelete` on `StudyPackage` only.
  - Recommended implementation: Add `Promise.all([...deleteMany calls...])` directly in the delete route, or a scheduled sweep matching the existing `purgeExpiredDeletions` pattern.
  - Estimated complexity: Small
  - Estimated time: 2–3 hours
  - Files affected: `server/src/routes/packages.js`
  - Dependencies: None
  - Status: **Completed 2026-07-23.** `packages.js`'s `DELETE /:id` now runs `Promise.all([QuizAttempt.deleteMany, FlashcardReview.deleteMany, AiUsage.deleteMany])` scoped to `{package: doc._id, owner: req.userId}` right after the successful `findOneAndDelete`. New `server/src/routes/packages.test.js` (2 tests, via real supertest HTTP calls against the actual route, not a reimplementation of its query logic) confirms: records referencing the deleted package are gone, a record referencing a *different* package survives (proves the cascade is properly scoped, not a blanket delete), and a non-owner's delete attempt 404s with nothing touched. Full suite: 127/127.

- [x] **Add Stripe webhook idempotency**
  - Priority: High
  - Category: Backend
  - Description: `services/billing/webhookHandlers.js` has no `event.id` deduplication against Stripe's at-least-once delivery guarantee.
  - Why it matters: A redelivered event can resend a "Welcome Premium"/"Subscription Cancelled" email twice — no financial risk (Stripe is the ledger), but a real user-facing rough edge.
  - Current implementation: Every delivered event is processed unconditionally.
  - Recommended implementation: A small TTL-indexed collection storing processed `event.id`s, checked before dispatch in `routes/billingWebhook.js`.
  - Estimated complexity: Small
  - Estimated time: 2–3 hours
  - Files affected: `server/src/services/billing/webhookHandlers.js`, `server/src/routes/billingWebhook.js`
  - Dependencies: None
  - Status: **Completed 2026-07-23.** New `server/src/models/ProcessedWebhookEvent.js` — `stripeEventId` (unique) + a 30-day TTL index. `routes/billingWebhook.js` now wraps check-then-process-then-record in the existing `withLock` mutex (same in-process serialization pattern already used for the package/chat quota races), and — critically — only records success *after* the handler completes, so a genuinely failed attempt (Mongo blip, bug) is never marked done and Stripe's retry will really re-run it, not get silently skipped. New `server/src/routes/billingWebhook.test.js` (4 tests) using the Stripe SDK's own `generateTestHeaderString` to construct **real, validly-signed** webhook requests (not mocked signature verification): confirms a new event processes and records, a redelivered event is skipped (record count stays at 1, not 2), a handler failure leaves zero record (retryable), and an invalid signature is rejected with 400. Full suite: 131/131.

- [ ] **Add an OpenAPI/Swagger specification**
  - Priority: Medium
  - Category: Backend
  - Description: No API documentation exists for the ~90 endpoints.
  - Why it matters: Onboarding a second engineer or building any partner/public API story currently requires reading route source directly.
  - Current implementation: None.
  - Recommended implementation: `swagger-jsdoc` annotations on existing route files (lower-effort than a hand-written spec given routes already follow consistent conventions), rendered via `swagger-ui-express` at a `/docs` route (dev/staging only).
  - Estimated complexity: Medium
  - Estimated time: 2–3 days
  - Files affected: Every route file, new `server/openapi` setup
  - Dependencies: `swagger-jsdoc`, `swagger-ui-express`
  - Status: Unchecked

- [x] **Add pagination to `GET /api/packages`**
  - Priority: Medium
  - Category: Backend
  - Description: Returns every owned package in one response with no limit/offset, unlike `GET /billing/invoices` which correctly caps at `.limit(100)`.
  - Why it matters: Fine at a 10-package free-tier cap; unbounded for Pro users with hundreds of packages.
  - Current implementation: `StudyPackage.find({owner: req.userId})` with no pagination.
  - Recommended implementation: Cursor-based pagination (`?limit=&cursor=`, keyed on `createdAt`/`_id`), paired with the new compound index (see Database category).
  - Estimated complexity: Medium
  - Estimated time: 1 day
  - Files affected: `server/src/routes/packages.js`, `client/src/pages/DashboardPage.vue`
  - Dependencies: `StudyPackage {owner, createdAt}` compound index
  - Status: **Completed 2026-07-24 — full server + client implementation, not just the backend half.** `GET /api/packages?limit=&cursor=` is now cursor-based (default page 60, max 200 per request), keyed on the `{owner, createdAt}` compound index, returning `{items, nextCursor}` — `nextCursor` is the last item's `createdAt`, `null` once there's no more. Fetches `limit + 1` to detect a next page without a separate `countDocuments` query. The real design problem this task's own estimate anticipated: the Dashboard previously computed its stats cards (total quiz questions, total flashcards, distinct subjects) and its subject-filter dropdown by summing/scanning the *entire* fetched package list client-side — switching to paginated fetching would have silently made those wrong (only reflecting whatever page happened to be loaded) unless something else supplied the true totals. Added a new `GET /api/packages/stats` aggregation endpoint (`$group`/`$sum`/`$addToSet` over ALL of the user's packages, not a page of them) and switched `DashboardPage.vue`'s stats cards and subject filter to read from it instead. `packages.value` now holds only what's been paged in; a "Load more" button (new `dashboard.loadMore`/`loadingMore` i18n keys, en+mk) appends the next page via the returned cursor. **Disclosed, real limitation, not silently papered over**: the search/status-filter bar still only searches packages already paged in (documented in a code comment) — a user with more packages than one page holds needs to "Load more" before searching finds something further back; making search itself server-side is out of scope for this task's own estimate and would be a separate, larger change. Added `server/src/routes/packagesPagination.test.js` (7 tests): page ordering/size, cursor continuity with no overlap between pages, `nextCursor: null` on the last page, ownership isolation, limit clamping, and the stats aggregation's correctness (including the zero-packages case). Full suite: 151/151 passing. Verified live in the Browser pane: both endpoints return 200, Dashboard renders correctly with real server-computed zeros for a fresh account.**
  - Status: Unchecked

- [ ] **Migrate the in-process job queue to BullMQ + Redis**
  - Priority: High (for scaling beyond one instance)
  - Category: Backend
  - Description: `services/jobQueue.js`, `utils/mutex.js`, and `ai/rateLimiter.js` are all single-instance by design, per `docs/adr/0001-durable-job-queue.md`.
  - Why it matters: This app cannot run more than one server instance today without silently doubling AI-provider concurrency and losing shared quota enforcement — a hard ceiling on horizontal scaling.
  - Current implementation: In-process array-based priority queue, dropped entirely on restart (mitigated only by `reconcileStrandedJobs()` marking stuck jobs failed).
  - Recommended implementation: Follow ADR-0001's own action-item list directly.
  - Estimated complexity: Large
  - Estimated time: 3–5 days
  - Files affected: `server/src/services/jobQueue.js`, `server/src/ai/rateLimiter.js`, `server/src/utils/mutex.js`, `server/src/routes/packages.js`
  - Dependencies: Redis, `bullmq`, `ioredis`
  - Status: Unchecked

- [ ] **Migrate avatar storage to S3-compatible object storage**
  - Priority: Medium (High once running >1 instance)
  - Category: Backend
  - Description: `services/auth/avatars.js` writes resized avatars to local disk (`server/uploads/avatars/`), served statically — the only feature in the app that touches local disk, per `docs/adr/0002-avatar-object-storage.md`.
  - Why it matters: Breaks correctness (not just degrades) the moment a second API instance is added behind a load balancer — an avatar written by instance A is invisible to instance B.
  - Current implementation: `fs.writeFile` to local disk, `/uploads` static route in `index.js`.
  - Recommended implementation: Follow ADR-0002's own action-item list directly (S3-compatible bucket, `storage.js` wrapper, one-time migration of existing avatars).
  - Estimated complexity: Medium
  - Estimated time: 2–3 days
  - Files affected: `server/src/services/auth/avatars.js`, `server/src/index.js`, new `server/src/services/storage.js`
  - Dependencies: An S3-compatible bucket (Cloudflare R2 recommended per the ADR)
  - Status: Unchecked

- [x] **Add a request-correlation-ID middleware**
  - Priority: Medium
  - Category: Backend
  - Description: No request ID is generated or propagated through logs today.
  - Why it matters: Tracing one user's request across the extraction → generation → validation → save pipeline currently relies on matching timestamps/package IDs across separate `console.log` lines by eye.
  - Current implementation: None.
  - Recommended implementation: A middleware generating a UUID per request, attached to `req.id`, included in every log line (pairs naturally with the structured-logger migration above).
  - Estimated complexity: Small
  - Estimated time: 2–3 hours
  - Files affected: `server/src/index.js`, `server/src/utils/logger.js`
  - Dependencies: Structured logger (recommended to do together)
  - Status: **Completed 2026-07-23 — see the Backend category's "Replace ad hoc console logging" entry, done together as recommended.** `pino-http`'s built-in `req.id` generation, mounted in `app.js`.

- [x] **Add graceful shutdown handling**
  - Priority: High
  - Category: Backend
  - Description: `index.js` calls `app.listen()` with no `SIGTERM`/`SIGINT` handler — a container orchestrator's routine restart/redeploy signal is not handled gracefully.
  - Why it matters: A deploy or scale-down event today either kills in-flight HTTP requests and background generation jobs abruptly, or relies entirely on the host's forceful-kill timeout — there's no "stop accepting new connections, finish in-flight work, then exit" sequence.
  - Current implementation: No shutdown hook exists.
  - Recommended implementation: Listen for `SIGTERM`, stop accepting new HTTP connections (`server.close()`), wait for in-flight job-queue work to settle (bounded by a timeout), then exit — this becomes materially more important once containerized (Item in DevOps category).
  - Estimated complexity: Medium
  - Estimated time: 1 day
  - Files affected: `server/src/index.js`, `server/src/services/jobQueue.js`
  - Dependencies: None
  - Status: **Completed 2026-07-23**, as part of the `index.js`/`app.js` split done for the integration-test task above. `SIGTERM`/`SIGINT` handlers call `server.close()` (stop accepting new connections, let in-flight requests finish) then close the Mongo connection, with a 15s hard-exit timer as a backstop in case something hangs. **Simplified from the "wait for job-queue work" recommendation**: didn't add explicit job-queue draining — `server.close()` only stops new HTTP connections, it doesn't wait for `services/jobQueue.js`'s in-process background jobs specifically. Given the job queue already has no cross-restart durability (ADR-0001) and `reconcileStrandedJobs()` already cleans up anything left `generating` after any restart/crash, a bounded-but-incomplete shutdown wait didn't seem worth the added complexity over the existing reconciliation path — flagging this as a deliberate scope reduction, not an oversight, in case that judgment call should be revisited once ADR-0001's BullMQ migration lands (a durable queue changes this calculus).

---

## Frontend

- [x] **Add an ARIA live region to the toast notification system**
  - Priority: High
  - Category: Frontend
  - Description: `components/ui/ToastContainer.vue` — the app's primary feedback mechanism for both success and error states — has no `aria-live`/`role="status"` region.
  - Why it matters: A screen-reader user receives zero notification when a toast appears.
  - Current implementation: Plain `<div>` list with a `TransitionGroup`, no ARIA.
  - Recommended implementation: Add `role="status" aria-live="polite" aria-atomic="true"` to the container element.
  - Estimated complexity: Trivial
  - Estimated time: 30 minutes
  - Files affected: `client/src/components/ui/ToastContainer.vue`
  - Dependencies: None
  - Status: **Completed 2026-07-23.** Added exactly the recommended attributes to the container div. Client build verified clean.

- [x] **Add focus trapping and dialog semantics to every modal**
  - Priority: High
  - Category: Frontend
  - Description: `useModalBehavior.js` (shared by `UpgradeModal.vue`, `CancelSubscriptionModal.vue`, and every other modal) handles Escape-to-close and body-scroll-lock but not focus trapping, and no modal has `role="dialog"`/`aria-modal="true"`/`aria-labelledby`.
  - Why it matters: A keyboard user can Tab out of an open modal into background page content while the overlay is still visually present — disorienting for sighted keyboard users and a real screen-reader barrier.
  - Current implementation: Escape + scroll-lock only.
  - Recommended implementation: Extend `useModalBehavior.js` to capture/restore focus and trap Tab/Shift+Tab within the modal's focusable elements; add the missing ARIA attributes to each modal's root element. Consider `@headlessui/vue`'s `Dialog` component (already handles this correctly) rather than hand-rolling it across every modal.
  - Estimated complexity: Medium
  - Estimated time: 2–3 days
  - Files affected: `client/src/composables/useModalBehavior.js`, `client/src/components/UpgradeModal.vue`, `client/src/components/CancelSubscriptionModal.vue`, any other modal
  - Dependencies: Optionally `@headlessui/vue`
  - Status: **Completed 2026-07-24 — hand-rolled rather than adding `@headlessui/vue` (no TS in this codebase, and the project already prefers small composables over new dependencies for behavior this contained). `useModalBehavior.js` now returns a `modalRef` callers bind to the dialog's content panel; on open it captures the triggering element, moves focus to the first focusable descendant (or the panel itself as a `tabindex="-1"` fallback) via `nextTick` (not `requestAnimationFrame`, which never fires in a backgrounded/non-painting tab — this was caught live: the first implementation silently failed to move focus at all when verified in the automated browser pane), and traps Tab/Shift+Tab within the modal's focusable elements; on close it restores focus to the trigger. Added `role="dialog"`/`aria-modal="true"`/`aria-labelledby` (via Vue 3.5's `useId()`, so multiple modal instances never collide on a hardcoded id) to all three modals: `Modal.vue` (used for the delete-account and revoke-sessions confirmations), `UpgradeModal.vue`, `CancelSubscriptionModal.vue`. Verified end-to-end in the Browser pane against the real dev server: registered a throwaway test account, opened the delete-account `Modal.vue` instance, confirmed initial focus lands on the first field, confirmed `Tab` from the last focusable element (the Delete button) wraps back to the first (the password input) rather than escaping to the page behind it, and confirmed `Escape` closes the modal and restores `body` scroll. The fullscreen generation-progress overlay in `UploadPage.vue` was deliberately left out of scope — it has no focusable controls and isn't a dismissible dialog, so focus-trap semantics don't apply to it.**

- [x] **Run a real accessibility audit against the rendered app**
  - Priority: High
  - Category: Frontend
  - Description: Only 11 of 72 `.vue` files use any `aria-*` attribute, and a repo-wide search found zero uses of the `role` attribute anywhere in the client codebase — quantified directly, not estimated.
  - Why it matters: This audit was code-only (no browser was launched); an actual axe DevTools/Lighthouse pass against the rendered app is the only way to find contrast, focus-order, and screen-reader issues that don't show up in source review.
  - Current implementation: Unverified beyond source-level ARIA/role counting.
  - Recommended implementation: Run axe DevTools (or Lighthouse's accessibility audit) against every major page and page state (loading/empty/error/success), fix findings, then wire `@axe-core/playwright` into CI once E2E tests exist so regressions are caught automatically.
  - Estimated complexity: Medium
  - Estimated time: 2–3 days for the first full pass
  - Files affected: Across `client/src/pages`, `client/src/components`
  - Dependencies: A browser test environment
  - Status: **Completed 2026-07-24 — a real axe-core 4.12.1 pass, not a code-only estimate.** Installed `axe-core` as a temporary devDependency, exposed its built file as a static asset (`client/public/__axe-temp.js`, removed again once the audit was done — confirmed gone via a final rebuild) so it could be injected into the actual running app in the Browser pane without needing external network access. Ran it against: the landing page, pricing, FAQ, Settings (including the delete-account confirmation modal open), and Dashboard — covering every marketing-page template, the authenticated app shell, and the modal system touched by the focus-trap task above. Found and fixed real, non-hypothetical issues:
    - **Critical**: 6 Settings-page form inputs (`first name`, `last name`, `email`, `new email`, 3× password fields) had visible `<label>` text with no `for`/`id` association — added ids and `for` attributes to every one, plus the delete-account modal's unlabeled password field (`aria-label`) and `CancelSubscriptionModal.vue`'s reason `<textarea>`.
    - **Serious**: multiple `text-primary`/`text-secondary` elements failed 4.5:1 contrast specifically in dark mode against `--color-surface-dark`/`--color-canvas-dark` (design tokens tuned for light backgrounds, never checked against the dark ones) — added `dark:text-indigo-300`/`dark:text-violet-300`/`dark:text-slate-400` overrides at each flagged element (landing hero badge + mock cards, Settings language toggle, Dashboard's upgrade link). Separately, white text on `bg-danger` (`#ef4444`, Tailwind red-500) failed 4.5:1 everywhere it was used as a solid button background (`Modal.vue`'s confirm button, Settings' "update payment method" grace-period button, admin's delete-user button) — darkened all three to `bg-red-600`/`hover:bg-red-700`, verified no other `bg-success`/`bg-warning` + white-text combination exists anywhere else in the codebase.
    - **Moderate**: zero of the 10 marketing pages (`LandingPage`, `ContactPage`, `BlogPostPage`, `TermsOfServicePage`, `PrivacyPolicyPage`, `BlogIndexPage`, `AboutPage`, `FaqPage`, `PricingPage`, `FeaturesPage`) had a `<main>` landmark — added one to every one (the authenticated `AppShell.vue`/`AdminShell.vue` already had theirs). `MarketingHeader.vue`'s desktop+mobile nav and `MarketingFooter.vue`'s nav all shared the `nav` role with no distinguishing label — added unique `aria-label`s (new `marketing.nav.mainLabel`/`footerLabel` i18n keys, en+mk). Settings' six section headings jumped `h1`→`h3`, skipping a level — corrected to `h2`; the shared `EmptyState.vue` component had the same `h1`→`h3` skip wherever it's the first heading under a page's `h1` (confirmed on Dashboard) — corrected to `h2` there too, which is safe as a page-relative "one level down" default across all 10 of its call sites.
    Re-ran the full suite after each fix — zero violations on every page/state tested. **Explicitly not covered this pass** (disclosed, not silently skipped): the admin panel's actual content pages (this test account isn't an admin, and granting one requires running `grant-admin.mjs` against the database — out of scope for a verification pass) and `StudyPackagePage.vue`'s rendered-package view (would require a real AI generation call). `@axe-core/playwright` wiring into CI is deferred to whenever the E2E-test task actually adds Playwright, per the task's own recommendation — no E2E runner exists yet to wire it into.**

- [x] **Measure and report on production bundle size**
  - Priority: Medium
  - Category: Frontend
  - Description: Four separate rendering/charting libraries (KaTeX, Mermaid, Chart.js, highlight.js) are dependencies; no build report has been generated or reviewed.
  - Why it matters: `highlight.js`'s core-only import and Mermaid's lazy dynamic import are both good, deliberate optimizations already in place — but nothing has confirmed the actual resulting bundle sizes are reasonable, especially for the main app-shell chunk loaded before any lazy route.
  - Current implementation: Route-level code splitting exists; no bundle-size measurement exists.
  - Recommended implementation: Run `vite build` with `rollup-plugin-visualizer` (or Vite's own `--report`), review the largest chunks, confirm KaTeX/Chart.js aren't accidentally in the main-shell chunk.
  - Estimated complexity: Small
  - Estimated time: 4–6 hours
  - Files affected: `client/vite.config.js`
  - Dependencies: `rollup-plugin-visualizer`
  - Status: **Completed 2026-07-24 — added `rollup-plugin-visualizer`, wired in behind an opt-in `ANALYZE_BUNDLE=true npm run build` flag (writes `dist/bundle-stats.html`, a treemap; `dist/` is already gitignored at the true repo root, so this never risks getting committed) rather than always-on, matching this codebase's "don't add overhead to the normal build for a dev-only tool" instinct. Ran it and reviewed real, measured numbers — not estimates:**
    - **Main app-shell chunk** (`index-*.js`, loaded on every page before any route-level code splitting kicks in): **320 kB raw / 110 kB gzip.**
    - **The actual question this task exists to answer — confirmed, not assumed**: KaTeX (261 kB / 78 kB gzip), Chart.js's `ChartCanvas` (208 kB / 72 kB gzip), and `useMarkdown`'s `highlight.js` core (356 kB / 108 kB gzip) are each in their own separate chunk, **not** merged into the main app-shell chunk — confirmed by distinct filenames/sizes in the build output, not by reading the source and assuming the dynamic imports work as intended.
    - Mermaid is the largest total weight (`mermaid.core` 635 kB/152 kB gzip, plus a `cytoscape.esm` dependency at 444 kB/142 kB gzip, plus dozens of small per-diagram-type chunks like `flowDiagram-*`/`sequenceDiagram-*`/`ganttDiagram-*`, each only a few KB to ~150 kB) — but it's Mermaid's own internal code-splitting on top of this app's already-lazy dynamic `import()` (`useMermaid.js`), so a page with zero diagrams loads none of this at all, and a page with one diagram type only pulls that type's own chunk, not every diagram renderer.
    - No action item came out of this beyond the measurement itself — the existing optimizations (highlight.js core-only import, Mermaid lazy-loaded) are doing exactly what they were designed to do; the main-shell chunk's 110 kB gzip is Vue+Router+Pinia+Axios+`@unhead/vue`+both i18n locale dictionaries+app chrome, not bloated by an accidentally-eager heavy library.**
  - Status: Unchecked

- [ ] **Add virtualized lists for large admin tables and package lists**
  - Priority: Low (Medium once pagination lands)
  - Category: Frontend
  - Description: Admin pages (e.g. `AdminUsersPage.vue`) and the dashboard package list render every row directly with no virtualization.
  - Why it matters: Fine at current data volumes; once the user base or package-per-user count grows (see Backend pagination task), rendering thousands of DOM rows directly becomes a real scroll-performance problem.
  - Current implementation: Plain `v-for` over the full result set.
  - Recommended implementation: `vue-virtual-scroller` or equivalent for any list that can realistically exceed a few hundred rows, paired with the backend pagination work.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `client/src/pages/admin/AdminUsersPage.vue`, `client/src/pages/DashboardPage.vue`
  - Dependencies: Backend pagination (Item in Backend category)
  - Status: Unchecked

- [x] **Verify mobile/tablet rendering of the content-dense `StudyPackagePage.vue`**
  - Priority: High
  - Category: Frontend
  - Description: This page renders the heaviest, most varied content in the app (tables, code blocks, diagrams, LaTeX) via `v-html`; no rendered-viewport verification has been performed.
  - Why it matters: KaTeX's display-mode output is already wrapped in `.katex-display-wrap` specifically to prevent one known overflow risk (long equations) — a good sign the team is aware of this class of issue — but AI-generated tables/code blocks of unpredictable width are a plausible remaining overflow risk on narrow viewports that hasn't been visually confirmed either way.
  - Current implementation: Responsive Tailwind classes throughout; not visually verified at narrow widths with real generated content.
  - Recommended implementation: A manual pass (or Playwright viewport screenshots) across the full range of section types on a real generated package at 375px/768px/1024px widths.
  - Estimated complexity: Small–Medium
  - Estimated time: 1 day
  - Files affected: `client/src/pages/StudyPackagePage.vue` and its component family
  - Dependencies: A completed test package to render against
  - Status: **Completed 2026-07-24.** Since the browser tool's screenshot capture was unreliable in this session (timed out consistently), verification used a more precise method: a synthetic MongoDB-inserted test package deliberately stress-testing every overflow-risk surface (a wide 8-column markdown table, two long display-mode LaTeX formulas, a Mermaid diagram, a JS code playground) was rendered at 375px/768px/1024px, and `document.documentElement.scrollWidth` vs `clientWidth` was checked (plus a DOM sweep for any individual leaf element wider than the viewport) across all 12 tabs at each width — a stricter, exhaustive check than eyeballing screenshots would have caught. **Found and fixed two real horizontal-overflow bugs**, both the same underlying CSS mistake in two different layout contexts: (1) `.callout` (used by every `InfoCard.vue` instance — key ideas, formulas, common mistakes, etc.) is a flex row whose `.callout-body` child had no `min-width` rule; a flex item's default `min-width: auto` refuses to shrink below its content's natural width, so a wide KaTeX-rendered formula or long label forced the whole row — and every block ancestor up to `<html>` — to grow past the viewport instead of wrapping or letting `.katex-display-wrap`'s own `overflow-x: auto` actually engage. Fixed with `.callout-body { min-width: 0; }` in `style.css`. (2) The Exam Prep tab's formula-sheet grid (`class="grid sm:grid-cols-2 gap-3"`) had no explicit `grid-cols-1` below the `sm` breakpoint, so on mobile it fell back to an unconstrained implicit grid track (missing Tailwind's `minmax(0, 1fr)`, which only applies once `sm:grid-cols-2` activates), letting the same katex-display-wrap div blow out the cell. Fixed by adding the explicit base `grid-cols-1` in `StudyPackagePage.vue`. After both fixes, `scrollWidth` matched `clientWidth` exactly (zero overflow) on every one of the 12 tabs at all three widths. **Scope note**: ~30 other `grid sm:/md:/lg:grid-cols-*` divs exist elsewhere in the codebase with the same missing-base-`grid-cols-1` pattern, but weren't touched — most hold plain wrapping text/numbers (stat tiles, pricing cards) that can't trigger this failure mode the way an unbreakable KaTeX/code element can, and fixing them wasn't backed by an observed bug; flagged as a pattern to watch if a similar overflow is ever reported on those pages. Verified `npm run build` (client) succeeds after the changes. Test package cleaned up from MongoDB after verification.

- [ ] **Add automated visual regression testing**
  - Priority: Low
  - Category: Frontend
  - Description: No visual regression tooling (Percy, Chromatic, Playwright screenshot comparison) exists.
  - Why it matters: Given the deliberate design-consistency investment already visible in commit history (callout color remaps, InfoCard consolidation), an automated guard against accidental visual regressions protects that investment going forward.
  - Current implementation: None.
  - Recommended implementation: Playwright's built-in screenshot comparison against a handful of representative pages/states, run in CI once CI exists.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: New `client/e2e/visual/*`
  - Dependencies: CI, Playwright
  - Status: Unchecked

- [ ] **Audit i18n coverage for hardcoded strings**
  - Priority: Low
  - Category: Frontend
  - Description: Two full locale files exist (`en.js`/`mk.js`, ~1065 lines each) and appear comprehensive, but no automated check confirms every user-facing string actually flows through `useI18n()`'s `t()` rather than being hardcoded English somewhere.
  - Why it matters: A hardcoded string silently breaks the Macedonian-locale experience with no build-time signal.
  - Current implementation: Manual discipline only.
  - Recommended implementation: An ESLint rule (`eslint-plugin-vue-i18n` or a custom rule) flagging literal user-facing text in templates outside a `t()` call, once lint tooling exists (see Code Quality/DevOps).
  - Estimated complexity: Medium
  - Estimated time: 1 day to configure + variable cleanup time
  - Files affected: Across `client/src/pages`, `client/src/components`
  - Dependencies: ESLint tooling (see Documentation/DevOps category)
  - Status: Unchecked

---

## UX

- [x] **Fix the silent billing-upgrade failure end-to-end**
  - Priority: Critical
  - Category: UX
  - Description: Because `STRIPE_WEBHOOK_SECRET` is unset (see Security), a user can complete Stripe Checkout, land on the success page, and never actually receive Pro access, with no error surfaced anywhere in that flow explaining why.
  - Why it matters: This is the single biggest UX risk in the app — it looks successful to the user while silently failing.
  - Current implementation: `routes/billing.js`'s success page relies entirely on the webhook having already processed by the time the user lands there.
  - Recommended implementation: Fixing the webhook secret (Security category) resolves the underlying cause; additionally, have the success-page load (`GET /billing/checkout-session/:id`, already implemented) actively poll/retry for a few seconds if the subscription hasn't synced yet, rather than assuming it's instant.
  - Estimated complexity: Trivial (root cause) + Small (added resilience)
  - Estimated time: 10 minutes + 2–3 hours
  - Files affected: `server/.env`, `client/src/pages/PaymentSuccessPage.vue`
  - Dependencies: None
  - Status: **Re-audited 2026-07-23 — the "added resilience" half was already fully implemented, this task's original description was stale.** `PaymentSuccessPage.vue:73-103` (`pollUntilResolved`) already polls `GET /billing/checkout-session/:id` every 2s for up to 10s, falling through to `/payment/pending` (not a false success) if unresolved, or `/payment/cancelled` if unpaid. `PaymentPendingPage.vue` then continues polling `GET /billing/subscription` every 4s indefinitely, with correct `onUnmounted` interval cleanup, redirecting to `/dashboard` once the plan syncs. No code changes needed or made. **Root cause remains unfixed and requires your action**: `STRIPE_WEBHOOK_SECRET` is still empty in `server/.env` — I don't have Stripe dashboard access to register the webhook endpoint and obtain the real signing secret. Until you do that, this flow works correctly but a real customer will sit on the pending-poll screen indefinitely rather than ever getting silently misled — a real improvement, but not a substitute for the actual fix.

- [x] **Add a global search/filter to the dashboard package list**
  - Priority: Medium
  - Category: UX
  - Description: `DashboardPage.vue` lists packages with no search or filter control.
  - Why it matters: Fine at a 10-package free-tier cap; a Pro user with dozens/hundreds of packages has no way to find a specific one besides scrolling.
  - Current implementation: Flat list, sorted by `createdAt` only.
  - Recommended implementation: A client-side filter-as-you-type box (sufficient until pagination lands; move to a server-side search param afterward) matching against `metadata.video_title`/`metadata.subject`.
  - Estimated complexity: Small
  - Estimated time: 4–6 hours
  - Files affected: `client/src/pages/DashboardPage.vue`
  - Dependencies: None (revisit once backend pagination exists)
  - Status: **Confirmed already implemented, not new work — `DashboardPage.vue` already had a filter-as-you-type search box plus subject and status dropdowns (the exact "client-side filter" shape this task recommends) before this session's own pagination work touched the file.** The task's own recommendation explicitly anticipated the follow-up that's now relevant: "move to a server-side search param" once pagination lands — pagination landed in this session's Batch 3 (`GET /api/packages?limit=&cursor=`), and that work's own status note already discloses the resulting scoping limitation (search only covers packages paged in so far, with "Load more" as the way to bring the rest into scope) rather than silently leaving it unaddressed. Server-side search itself is a separate, larger change than this task's own scope and not implemented.
  - Status: Unchecked

- [ ] **Add an onboarding checklist/tour for first-time users**
  - Priority: Medium
  - Category: UX
  - Description: A new user lands directly on an empty dashboard with no guided first action beyond the "+ New package" button itself.
  - Why it matters: The upload flow, the AI tutor, and the analytics/streak features are all genuinely differentiated product value that a first-time user could easily never discover.
  - Current implementation: Empty-state CTA only (`EmptyState.vue`).
  - Recommended implementation: A dismissible first-session checklist ("Upload your first lecture," "Try the AI tutor," "Check your first quiz score") persisted per-user, not just per-session.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `client/src/pages/DashboardPage.vue`, new onboarding component/store
  - Dependencies: None
  - Status: Unchecked

- [x] **Add explicit confirmation dialogs for destructive actions**
  - Priority: Medium
  - Category: UX
  - Description: Package deletion, session revocation, and connected-account disconnection should be verified to route through an explicit "are you sure?" confirmation rather than firing on a single click — not independently confirmed present for every one of these flows in this audit.
  - Why it matters: A single misclick permanently deleting a completed study package (with no soft-delete/recycle-bin recovery path — see Database category) is an unusually costly mistake to allow without confirmation.
  - Current implementation: Not exhaustively verified; `SettingsPage.vue`'s account-deletion flow is known (per `useModalBehavior.js`'s own comment) to have a delete dialog — package deletion on the dashboard should be checked against the same standard.
  - Recommended implementation: A shared `ConfirmDialog` component (if one doesn't already fully cover every destructive action) used consistently for package delete, session revoke-all, and account disconnect.
  - Estimated complexity: Small
  - Estimated time: 1 day (audit + fill gaps)
  - Files affected: `client/src/pages/DashboardPage.vue`, `client/src/pages/SessionsPage.vue`, `client/src/pages/SettingsPage.vue`
  - Dependencies: None
  - Status: **Completed 2026-07-24 — a real full sweep across every `.vue` file for a delete/revoke/remove/disconnect/clear handler, not a re-check of the one flow already known-good.** Found 10 destructive-ish flows total: 6 already correctly gated (package delete via `PackageCard.vue`/the completed-package view, revoke-all-sessions, cancel subscription, delete account, regenerate section, admin ban/delete-user), 1 not applicable (disconnect-OAuth-account has a backend API but genuinely no frontend control anywhere — nothing to fix), and **4 real gaps, all fixed**:
    - `StudyPackagePage.vue`'s delete button on the failed-generation view called `remove()` directly, bypassing the SAME confirmation modal the completed-package view correctly used — the modal instance lived inside a `v-else-if` branch that's mutually exclusive with the failed-view branch, so it was structurally unreachable from there. Moved the modal outside the loading/error/failed/generating/completed `v-if` chain (a template-level sibling, `v-if="pkg"`) so both delete entry points share the one instance instead of each needing its own.
    - `SessionsPage.vue`'s single-session revoke and revoke-other-sessions buttons fired immediately, inconsistent with the same page's own revoke-all button two lines below, which already used `Modal.vue` correctly. Added two more `Modal.vue` instances (new `revokeConfirmTitle`/`revokeOthersConfirmTitle` + body i18n keys, en+mk) using the same pattern.
    - `ChatPanel.vue`'s "Clear chat" button deleted chat history immediately with zero confirmation, and optimistically cleared the UI before the request even resolved. Added a `Modal.vue` confirmation (new `clearChatConfirmTitle`/`clearChatConfirmBody` keys) gating the same optimistic-clear logic.
    Verified live in the Browser pane: the Sessions page's existing "Log out everywhere" modal still opens/closes correctly (regression check on the file it shares code with), and a full client build succeeds. Not independently re-verified with supertest/component tests — this was a frontend click-handler audit, not new backend logic; the existing `useModalBehavior`/`Modal.vue` test coverage (from the earlier focus-trap task) already covers the shared modal mechanics these new instances reuse.**
  - Status: Unchecked

- [ ] **Add a persistent in-app notification center**
  - Priority: Low
  - Category: UX
  - Description: Toasts are the only feedback mechanism today — they're ephemeral by design and disappear whether or not the user saw them.
  - Why it matters: Some events (a generation completing while the user is on a different tab/page, a subscription entering its grace period) deserve a persistent, checkable notification, not just a toast that might be missed.
  - Current implementation: `stores/toast.js` only — no persisted notification list.
  - Recommended implementation: A small `Notification` model + a bell icon in the app shell with an unread-count badge, populated from key events (generation completed/failed, payment failed, trial ending).
  - Estimated complexity: Medium
  - Estimated time: 2–3 days
  - Files affected: New `server/src/models/Notification.js`, new routes, `client/src/layouts/AppShell.vue`
  - Dependencies: None
  - Status: Unchecked

- [ ] **Add threaded replies to support tickets**
  - Priority: Medium
  - Category: UX
  - Description: `GET /support`/`GET /support/:id` explicitly exclude `internalNotes` and there is no user-visible reply channel — the admin side (`routes/admin/support.js`) can add internal notes and change status, but a user can only see their own original ticket and its current status, never an admin's response.
  - Why it matters: A support system where the user can't see the support team's answer inside the app forces the team to fall back to email for every actual resolution, defeating much of the point of an in-app ticket system.
  - Current implementation: One-way (user → ticket → status only); `internalNotes` are admin-only and not user-facing.
  - Recommended implementation: Add a user-visible `replies[]` array (distinct from `internalNotes`) that admins can post to and users can see/reply to, turning the current status board into an actual conversation.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `server/src/models/SupportTicket.js`, `server/src/routes/support.js`, `server/src/routes/admin/support.js`, `client/src/pages/SupportTicketsPage.vue`
  - Dependencies: None
  - Status: Unchecked

- [ ] **Add ticket type categorization (bug / feature request / question)**
  - Priority: Low
  - Category: UX
  - Description: `SupportTicket` has `priority` (low/normal/high) but no `type` field distinguishing a bug report from a feature request from a general question.
  - Why it matters: The requested category structure explicitly calls out "Bug Reports" and "Feature Requests" as distinct concepts from generic support — today they're all the same undifferentiated ticket type, making it harder to route or report on them separately.
  - Current implementation: A single `SupportTicket` model/flow for everything.
  - Recommended implementation: Add a `type` enum (`bug`, `feature_request`, `question`, `billing`, `other`) to `SupportTicket`, surfaced as a required select on the submission form and as a filter in the admin support view.
  - Estimated complexity: Small
  - Estimated time: 3–4 hours
  - Files affected: `server/src/models/SupportTicket.js`, `server/src/routes/support.js`, `client/src/pages/SupportTicketsPage.vue`, `client/src/pages/admin/AdminSupportPage.vue`
  - Dependencies: None
  - Status: Unchecked

- [ ] **Add keyboard shortcuts for study-package navigation**
  - Priority: Low
  - Category: UX
  - Description: No keyboard shortcuts exist for moving between tabs/sections on `StudyPackagePage.vue`, advancing quiz questions, or flipping flashcards.
  - Why it matters: A study tool used repeatedly by the same person for extended sessions is exactly the kind of app where power-user keyboard shortcuts (space to flip a flashcard, arrow keys to navigate quiz questions) meaningfully improve the experience.
  - Current implementation: Mouse/tap-only interaction on `QuizPlayer.vue`/`FlashcardDeck.vue`.
  - Recommended implementation: A small `useKeyboardShortcuts` composable scoped to the active tab, documented via a "?" shortcuts-help overlay.
  - Estimated complexity: Small–Medium
  - Estimated time: 1 day
  - Files affected: `client/src/components/QuizPlayer.vue`, `client/src/components/FlashcardDeck.vue`, `client/src/pages/StudyPackagePage.vue`
  - Dependencies: None
  - Status: Unchecked

---

## Database

- [x] **Add the missing `StudyPackage {owner, createdAt}` compound index**
  - Priority: High
  - Category: Database
  - Description: `StudyPackage` has only a single-field index on `owner`; `GET /api/packages`'s actual query shape is `find({owner}).sort({createdAt: -1})`.
  - Why it matters: Invisible today at a 10-package free-tier cap; a real dashboard-load performance risk once Pro users (unlimited packages) accumulate hundreds each.
  - Current implementation: `owner: {index: true}` only.
  - Recommended implementation: `StudyPackageSchema.index({ owner: 1, createdAt: -1 });`
  - Estimated complexity: Trivial
  - Estimated time: 15 minutes
  - Files affected: `server/src/models/StudyPackage.js`
  - Dependencies: None
  - Status: **Completed 2026-07-24 — replaced the single-field `owner` index with `StudyPackageSchema.index({ owner: 1, createdAt: -1 })`. The compound index's leading field still covers owner-only lookups, so nothing was lost; the old single-field index would have been redundant if left in place.**

- [ ] **Add TTL/archival strategy for unbounded append-only collections**
  - Priority: Medium
  - Category: Database
  - Description: `ErrorLog` and `AiUsage` are both append-only with indexes but no TTL/expiration or archival policy — they grow forever.
  - Why it matters: `ErrorLog` in particular has no real long-term value past a debugging window; unbounded growth is a real, if slow-moving, storage-cost and query-performance concern.
  - Current implementation: No TTL index on either collection.
  - Recommended implementation: A TTL index on `ErrorLog` (e.g. 90-day retention) via `expireAfterSeconds`; for `AiUsage` (which has real long-term analytics value — cost/usage history), a periodic archival-to-cold-storage job instead of deletion.
  - Estimated complexity: Small
  - Estimated time: 4–6 hours
  - Files affected: `server/src/models/ErrorLog.js`, `server/src/models/AiUsage.js`
  - Dependencies: None
  - Status: **Partially completed 2026-07-24 — checkbox intentionally left unchecked, matching this document's convention for a task where only half of the recommended work is actually doable right now (see the "database backup strategy"/"environment separation" entries for the same pattern).** `ErrorLog` half done in full: replaced its plain `{createdAt: -1}` index with a TTL index (`{createdAt: 1}, {expireAfterSeconds: 90 days}`) — it still serves the same "recent errors" query the old index did, but entries now auto-expire instead of growing forever. New `server/src/models/ErrorLog.test.js` confirms the TTL index is actually registered with the right `expireAfterSeconds` value (a real, checkable assertion — TTL *expiry itself* isn't practically testable against `mongodb-memory-server`'s background TTL monitor within a test's timeframe, so the index registration is the right thing to assert). **`AiUsage` half NOT done, and not doable right now** — the recommendation is deliberately archival, not deletion (real long-term cost/usage-history value), which needs object storage to archive *to*; that's the exact same missing piece as ADR-0002 (ADR-0002 covers avatars, but the underlying gap — no object storage exists in this app at all — is identical). Added a code comment on `AiUsage.js` explaining the deferral rather than leaving it silently unaddressed. Full suite: 152/152 passing.**

- [x] **Adopt a formal database migration tool**
  - Priority: Medium
  - Category: Database
  - Description: Schema changes are currently handled via one-off scripts (`server/scripts/backfill-firstname-lastname.mjs`) rather than a tracked migration framework.
  - Why it matters: There's no record of which migrations have run against which environment, no rollback path, and no guarantee a new environment (staging, a new production region) ends up in the same schema state without manually re-running every historical one-off script in order.
  - Current implementation: Ad hoc `.mjs` scripts under `server/scripts/`.
  - Recommended implementation: Adopt `migrate-mongo`, converting existing one-off scripts into tracked, ordered migrations going forward.
  - Estimated complexity: Medium
  - Estimated time: 1 day to set up + ongoing discipline
  - Files affected: New `server/migrations/`, `server/package.json`
  - Dependencies: `migrate-mongo`
  - Status: **Completed 2026-07-24.** Added `migrate-mongo` as a server devDependency with an ESM config (`server/migrate-mongo-config.js` — `export default`, `moduleSystem: "esm"`, matching the codebase's ESM-throughout convention; migrate-mongo 14.x's own config loader supports this natively, no CommonJS shim needed). Added `npm run migrate:status`/`migrate:up`/`migrate:down` to `server/package.json`. Converted the existing one-off `scripts/backfill-firstname-lastname.mjs` into the first tracked migration (`server/migrations/20260724151113-backfill-user-first-last-name.js`) per the task's own recommendation, then deleted the now-superseded script and updated its two doc references (`DEPLOYMENT.md`'s one-time-setup-scripts section, `server/CLAUDE.md`'s Notable Scripts list) plus added a new "Database Migrations" section to `server/CLAUDE.md` documenting the workflow for adding the next one. **Verified against the real local dev database, not just that the CLI runs without error**: confirmed via direct query that 0 users were missing `firstName`/`lastName` before running (so the migration would be a safe no-op today, matching the fact that the original script already ran in the past), ran `migrate:status` (showed the migration as `PENDING`), ran `migrate:up` (recorded `MIGRATED UP`), ran `migrate:status` again (now shows `Applied At` with a real timestamp in the `changelog` collection), and re-confirmed via direct query that the count of users missing the fields was still 0 afterward (a genuine no-op, not a silent failure that happened to not throw). Full server suite: 188/188 passing (one transient single-test failure seen on an interleaved run turned out to be a race condition from an unrelated concurrent background task editing shared files mid-run, not a regression from this change — confirmed by two clean reruns).

- [ ] **Document and implement a database backup strategy**
  - Priority: Critical
  - Category: Database
  - Description: No backup strategy is documented or configured anywhere in the repo.
  - Why it matters: A production SaaS with paying customers and their study content has no disaster-recovery story today — a single bad migration, an accidental `deleteMany`, or a hosting incident could be unrecoverable.
  - Current implementation: Entirely dependent on whatever the chosen MongoDB host provides by default (unconfirmed).
  - Recommended implementation: If using MongoDB Atlas, enable and verify continuous backups with a defined retention window; document the actual restore procedure and test it at least once before launch (an untested backup is not a backup).
  - Estimated complexity: Small (Atlas) / Medium (self-hosted)
  - Estimated time: 1 day including a test restore
  - Files affected: Infrastructure configuration, new documentation
  - Dependencies: MongoDB hosting choice
  - Status: **Partially completed 2026-07-23 — documentation only, checkbox intentionally left unchecked.** Wrote `docs/database-backup-strategy.md`: the recommended strategy (Atlas Continuous Backup vs. self-hosted `mongodump`/oplog-based PITR), retention windows tied to the existing 30-day account-deletion grace period, and a concrete restore-test procedure. **Not done, and not doable by me**: actually enabling continuous backup in the MongoDB hosting dashboard, and running the one real test restore the document itself insists on ("an untested backup is not a backup") — both require account access I don't have. Left as an explicit action-item checklist at the bottom of the doc.

- [x] **Add a soft-delete / recycle-bin option for study packages**
  - Priority: Low
  - Category: Database
  - Description: `User` has a considered 30-day soft-delete-with-reactivate pattern (`deletionScheduledAt`); `StudyPackage` deletion (`DELETE /api/packages/:id`) is an immediate hard delete with no recovery path.
  - Why it matters: A student accidentally deleting a completed study package they spent real AI-generation cost and their own time reviewing has no way to get it back — inconsistent with the care already put into account-level soft-delete.
  - Current implementation: `findOneAndDelete`, immediate and permanent.
  - Recommended implementation: Add a `deletedAt` field, exclude soft-deleted packages from normal list/get queries, offer a "Recently deleted (30 days)" view with restore, and let the existing cascade-delete cleanup work (see Backend category) run the actual purge after the window.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `server/src/models/StudyPackage.js`, `server/src/routes/packages.js`, `server/src/routes/auth.js`, `server/src/routes/analytics.js`, `server/src/index.js`, `server/src/services/packageDeletion.js` (new), `client/src/pages/TrashPage.vue` (new), `client/src/pages/DashboardPage.vue`, `client/src/router/index.js`, `client/src/services/api.js`, `client/src/components/PackageCard.vue`, `client/src/pages/StudyPackagePage.vue`, `client/src/locales/en.js`/`mk.js`
  - Dependencies: None
  - Status: **Completed 2026-07-24.** Added `StudyPackage.deletedAt` (indexed, `{owner,deletedAt,createdAt}` compound index replacing the old `{owner,createdAt}` one). `DELETE /api/packages/:id` now sets `deletedAt` instead of hard-deleting; added `POST /api/packages/:id/restore` (clears `deletedAt`) and `GET /api/packages/trash` (lists soft-deleted, sorted by `deletedAt desc`) — both registered before the `/:id` routes so Express doesn't swallow them as an id param, same fix already applied to `/stats`. List/get/stats queries now filter `deletedAt: null`. New `services/packageDeletion.js` runs `purgeDeletedPackages()` (30-day retention, cascades `QuizAttempt`/`FlashcardReview`/`AiUsage` cleanup before the real delete) on boot and hourly in `index.js`, alongside the existing `purgeExpiredDeletions()`. Frontend: new `TrashPage.vue` at `/trash` (loading skeletons, empty state, restore-with-spinner per item, days-remaining countdown), linked from the Dashboard header; `api.js` gained `listTrash()`/`restorePackage()`; full `trash.*` i18n block added (en+mk). Backend: `packages.test.js` fully rewritten (old hard-delete/cascade tests replaced with soft-delete/restore/trash-listing coverage) and new `packageDeletion.test.js` added for the purge cascade — 182/182 tests passing. **Two real regressions found via live browser testing (not caught by the test suite, since the tests didn't check cross-endpoint quota consistency) and fixed**: (1) `assertPackageLimit` in `packages.js` still counted soft-deleted packages against the plan's package limit, meaning deleting a package didn't free up quota — fixed by adding `deletedAt: null` to its `countDocuments` filter; (2) `GET /api/auth/me`'s `usage.packages` count and storage aggregation had the same bug — same fix applied to both queries. Also proactively swept every other `StudyPackage` count/aggregate query in the codebase (`grep`) and fixed one more instance (`GET /api/analytics` package count) for the same consistency reason; left the admin usage-stats/user-detail queries (`services/admin/usageStats.js`, `userAdmin.js`) and the GDPR `export-data` route intentionally un-filtered, since those are meant to reflect true DB state (storage isn't freed until actual purge) and a GDPR export should include not-yet-purged trashed data. Also found and fixed stale "This cannot be undone" delete-confirmation copy (`PackageCard.vue`, `StudyPackagePage.vue`) which became factually wrong once delete became recoverable — added a dedicated `studyPackage.deleteModal.body` i18n key with accurate copy. Full end-to-end flow live-verified in the browser with a MongoDB-MCP-inserted test package: delete → package leaves Dashboard list and quota correctly frees to "0 / 10" → appears in `/trash` with correct deleted-date and "removed in 30 days" text → Restore → disappears from trash → reappears on Dashboard with quota back to "1 / 10". Test document cleaned up from MongoDB after verification.

---

## File Processing

- [x] **Validate uploaded file signatures (magic bytes)**
  - Priority: Medium
  - Category: File Processing
  - Description: (Cross-listed with Security.) `extractFileText` branches on extension/mimetype only.
  - Why it matters: Both are client-controlled and trivially spoofable.
  - Current implementation: No binary-signature verification.
  - Recommended implementation: `file-type` package check as the first gate.
  - Estimated complexity: Small
  - Estimated time: 3–4 hours
  - Files affected: `server/src/routes/packages.js`
  - Dependencies: `file-type` package
  - Status: **Completed 2026-07-24 — see the Security category's identical entry for full details.**

- [ ] **Add malware scanning for uploaded files**
  - Priority: Low
  - Category: File Processing
  - Description: (Cross-listed with Security.) No scanning exists today.
  - Why it matters: Reasonable defense-in-depth for a file-processing SaaS, and an expected control for enterprise customers.
  - Current implementation: None.
  - Recommended implementation: ClamAV or a managed scanning API as an async pre-extraction step.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `server/src/routes/packages.js`, new `server/src/services/malwareScan.js`
  - Dependencies: ClamAV or third-party API
  - Status: Unchecked

- [x] **Add client-side pre-validation of file type before upload**
  - Priority: Low
  - Category: File Processing
  - Description: `UploadPage.vue` does not appear to reject an obviously-unsupported file type before it's fully uploaded — the definitive rejection happens server-side in `extractFileText`, after the full upload completes.
  - Why it matters: A user selecting a `.zip` or `.mp4` file wastes upload bandwidth and time before learning it isn't supported; a client-side extension check would give instant feedback.
  - Current implementation: Server-side rejection only, post-upload.
  - Recommended implementation: A client-side extension allow-list check on file selection in `UploadPage.vue`, with the exact same supported-types list as the server (single source of truth via a shared constant).
  - Estimated complexity: Small
  - Estimated time: 3–4 hours
  - Files affected: `client/src/pages/UploadPage.vue`, `server/src/routes/packages.js`
  - Dependencies: None
  - Status: **Completed 2026-07-24 — real gap confirmed before fixing: `addFiles()` only checked size/count, and drag-and-drop (plus "All files" in the picker) both bypass the `<input accept>` attribute entirely, so an unsupported file could reach the selected-files list with zero client-side feedback today.** Added a `SUPPORTED_EXTENSIONS` set derived from `ICONS_BY_EXT`'s own keys (already the de-facto supported-type list in this file) rather than a second hardcoded list, so the two can never drift apart within `UploadPage.vue` — a true cross-file shared constant with the server isn't practical here since client/server are two independent npm projects with no shared package, so this keeps client-side consistency instead. Unsupported files are filtered out of `addFiles()` before the size/count checks run, with a new `upload.errors.unsupportedType` message (en+mk). Explicitly documented in-code that this is a UX nicety only — the server's magic-byte `verifyFileSignature` check (added earlier this session) remains the actual security boundary, since a filename extension is trivially spoofable and this check never claims otherwise. Verified live in the Browser pane via a real simulated drag-and-drop `DragEvent`+`DataTransfer` (not just reading the code): a `.mp4` file is rejected with the new error message and never added to the file list (stays "FILES (0/3)"), and a genuine `.txt` file is accepted normally right after (clears the error, "FILES (1/3)").**
  - Status: Unchecked

- [ ] **Add a dedicated table-extraction pass for PDF/DOCX sources**
  - Priority: Low
  - Category: File Processing
  - Description: Table structure in source PDFs/DOCX files is currently inferred entirely by the AI from flattened extracted text, with no dedicated table-detection library preserving row/column structure ahead of the prompt.
  - Why it matters: Complex tables (merged cells, multi-row headers) are the kind of structure that's easy for an LLM to misread once flattened to plain text; a dedicated extraction pass would feed cleaner, structurally-explicit input.
  - Current implementation: Plain text extraction only (`pdf-parse`, `mammoth`); table structure relies on the AI's own inference plus `DIAGRAM_RULES`'s instruction to use Markdown tables in output.
  - Recommended implementation: Evaluate a dedicated table-extraction library (e.g. `pdf-table-extractor` or a layout-aware PDF parser) for PDF sources specifically, feeding structured table data alongside the flattened text.
  - Estimated complexity: Large
  - Estimated time: 3–4 days (research + integration)
  - Files affected: `server/src/services/extract.js`
  - Dependencies: A table-extraction library (evaluation needed)
  - Status: Unchecked

- [ ] **Add offline OCR fallback for images**
  - Priority: Low
  - Category: File Processing
  - Description: (Cross-listed with AI.) Image-only uploads depend entirely on the AI provider's vision call.
  - Why it matters: Zero offline path if the AI provider is down/quota-exhausted, unlike every other file type.
  - Current implementation: 100% AI-provider-dependent.
  - Recommended implementation: Tesseract.js as a fallback specifically for AI-call-failure cases.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `server/src/services/extract.js`
  - Dependencies: `tesseract.js`
  - Status: Unchecked

---

## Payments

- [ ] **Set `STRIPE_WEBHOOK_SECRET` in production**
  - Priority: Critical
  - Category: Payments
  - Description: (Cross-listed with Security.) Currently empty; billing is non-functional end-to-end as a result.
  - Why it matters: Customers pay and never receive plan upgrades.
  - Current implementation: Unset.
  - Recommended implementation: Register the production webhook, set the real signing secret.
  - Estimated complexity: Trivial
  - Estimated time: 10 minutes
  - Files affected: `server/.env`
  - Dependencies: A registered Stripe webhook endpoint
  - Status: Unchecked

- [ ] **Swap Stripe test-mode keys for live-mode keys before launch**
  - Priority: Critical
  - Category: Payments
  - Description: The current `.env`'s `STRIPE_SECRET_KEY`/`STRIPE_PUBLISHABLE_KEY` are `sk_test_.../pk_test_...` values.
  - Why it matters: Test-mode keys cannot process real customer payments; this is an easy, obvious, but essential pre-launch swap.
  - Current implementation: Test-mode keys configured.
  - Recommended implementation: Generate live-mode keys and prices in the Stripe Dashboard (re-run `scripts/stripe-setup.mjs` against live mode), update every `STRIPE_PRICE_*` env var to the live price IDs.
  - Estimated complexity: Small
  - Estimated time: 1–2 hours
  - Files affected: Production environment configuration
  - Dependencies: A verified live Stripe account
  - Status: Unchecked

- [x] **Add Stripe webhook idempotency**
  - Priority: High
  - Category: Payments
  - Description: (Cross-listed with Backend.) No `event.id` dedup exists.
  - Why it matters: Duplicate emails on redelivered events.
  - Current implementation: Every delivered event processed unconditionally.
  - Recommended implementation: TTL-indexed processed-event-ID collection.
  - Estimated complexity: Small
  - Estimated time: 2–3 hours
  - Files affected: `server/src/services/billing/webhookHandlers.js`
  - Dependencies: None
  - Status: **Completed 2026-07-23 — see the Backend category's identical entry for full details.**

- [ ] **Enable Stripe Tax**
  - Priority: Medium
  - Category: Payments
  - Description: No tax handling is configured or mentioned anywhere in the billing code (`services/billing/stripe.js`).
  - Why it matters: Selling a subscription internationally (VAT in the EU, sales tax in applicable US states) without automated tax collection is a real compliance gap the moment there are paying customers outside a single tax jurisdiction.
  - Current implementation: No tax configuration in `createCheckoutSession`.
  - Recommended implementation: Enable Stripe Tax in the Dashboard and add `automatic_tax: { enabled: true }` to the Checkout Session creation call, plus collect/validate a billing address as Stripe Tax requires.
  - Estimated complexity: Small–Medium
  - Estimated time: 1 day
  - Files affected: `server/src/services/billing/stripe.js`
  - Dependencies: Stripe Tax enabled on the account (may require Stripe plan verification)
  - Status: Unchecked

- [ ] **Configure Stripe-hosted invoice/portal branding**
  - Priority: Low
  - Category: Payments
  - Description: Not confirmed whether the Stripe Dashboard's branding settings (logo, business name, support contact on hosted invoices/Billing Portal) have been configured for this product.
  - Why it matters: An unbranded, default-looking Stripe invoice/portal page undercuts the "premium" product positioning the frontend itself is clearly designed for (per `client/CLAUDE.md`'s explicit "Notion/GitBook/NotebookLM" bar).
  - Current implementation: Unconfirmed / likely default Stripe branding.
  - Recommended implementation: Configure branding in the Stripe Dashboard's Checkout/Billing Portal/Invoice settings.
  - Estimated complexity: Trivial
  - Estimated time: 1 hour
  - Files affected: Stripe Dashboard configuration (no code)
  - Dependencies: None
  - Status: Unchecked

- [x] **Add a real "Contact Sales" path for the Enterprise plan**
  - Priority: Low
  - Category: Payments
  - Description: `PLAN_KEYS` deliberately excludes `enterprise` from self-serve checkout (sales-led by design, per `stripe.js`'s own comment) — confirm the pricing page actually offers a clear, working "Contact Sales" CTA rather than an enterprise tier that's simply absent from the visible options.
  - Why it matters: A plan tier that exists in the data model but has no discoverable path to purchase it is a silent conversion leak.
  - Current implementation: Not independently confirmed present on `PricingPage.vue` in this audit.
  - Recommended implementation: Verify/add a distinct Enterprise card on the pricing page linking to the existing `/contact` form (already implemented) with plan context pre-filled.
  - Estimated complexity: Small
  - Estimated time: 2–3 hours
  - Files affected: `client/src/pages/PricingPage.vue`, `client/src/pages/ContactPage.vue`
  - Dependencies: None
  - Status: **Completed 2026-07-24 — confirmed the gap was real first: `PricingPage.vue` had exactly 2 cards (Free, Pro) in a `sm:grid-cols-2` grid, no Enterprise tier anywhere despite `PLAN_LIMITS.enterprise` fully existing server-side.** Added a third card (grid widened to `lg:grid-cols-3`) with Enterprise-tier features drawn from the real `PLAN_LIMITS.enterprise` values (higher file size/count ceilings, top job-queue priority), a "Custom" price, and a "Contact sales" CTA — a `RouterLink` to the *existing* `/contact` form with `?subject=Enterprise%20plan%20inquiry` pre-filled, not a second parallel enterprise-inquiry form. `ContactPage.vue`'s `subject` field now initializes from `route.query.subject` when present, staying a normal editable field for anyone who arrives another way. New `pricingPage.enterprise.*` i18n keys (en+mk). Verified live in the Browser pane: the pricing page renders all 3 cards, the Contact Sales link's `href` is exactly `/contact?subject=Enterprise+plan+inquiry`, and navigating it lands on the contact form with that subject already filled in.**
  - Status: Unchecked

- [ ] **Add real third-party student-status verification**
  - Priority: Low
  - Category: Payments
  - Description: The student discount is entirely self-attested via a checkbox at checkout (`stripe.js`'s own comment confirms no SheerID-style verification is wired up).
  - Why it matters: Acceptable as a launch-stage trade-off (the comment itself frames this as deliberate), but is a real discount-abuse vector worth revisiting once volume makes it worth the integration cost.
  - Current implementation: Self-attestation only.
  - Recommended implementation: Integrate SheerID or a similar verification API once discount abuse is actually observed in usage data — not before, per the existing deliberate trade-off.
  - Estimated complexity: Medium
  - Estimated time: 2–3 days
  - Files affected: `server/src/services/billing/stripe.js`, `client/src/components/UpgradeModal.vue`
  - Dependencies: A verification provider; defer until data justifies it
  - Status: Unchecked

---

## Emails

- [ ] **Replace plain-text-only transactional emails with branded HTML templates**
  - Priority: Medium
  - Category: Emails
  - Description: `sendMail()` (`services/auth/email.js`) supports an `html` parameter, but every call site (welcome, verification, password reset, payment success/failed, trial ending, subscription cancelled/resumed, refund) passes only `text`.
  - Why it matters: Every transactional email today is unstyled plain text — a real gap against the "premium" product positioning declared in `client/CLAUDE.md`, and a missed, low-effort branding/trust opportunity (a well-designed payment-failed email is meaningfully more likely to get a prompt response than a plain-text one).
  - Current implementation: Plain text only, every call site.
  - Recommended implementation: Build a small set of branded HTML templates (React Email or MJML, compiled to inline-CSS HTML) mirroring the existing text content, passed as the `html` param alongside the existing `text` fallback (which `sendMail` already supports without any change to its own logic).
  - Estimated complexity: Medium
  - Estimated time: 2–3 days
  - Files affected: `server/src/services/auth/email.js`, `server/src/services/billing/emails.js`, new template files
  - Dependencies: `react-email` or `mjml`
  - Status: Unchecked

- [ ] **Verify SPF/DKIM/DMARC records for the sending domain**
  - Priority: High
  - Category: Emails
  - Description: Not confirmed in this audit whether the domain used for `RESEND_FROM_ADDRESS` has proper email-authentication DNS records configured.
  - Why it matters: Without SPF/DKIM/DMARC, transactional email (password resets, payment failures) is at real risk of landing in spam — a silent, hard-to-diagnose failure mode for exactly the emails that matter most (a user who can't get their password-reset email is a user who can't get back into their account).
  - Current implementation: Unconfirmed.
  - Recommended implementation: Verify domain authentication in the Resend dashboard's domain settings before launch; test actual inbox placement (not just "the API call succeeded") via a tool like Mail-Tester.
  - Estimated complexity: Small
  - Estimated time: 2–3 hours
  - Files affected: DNS configuration (no code)
  - Dependencies: Domain registrar/DNS access
  - Status: Unchecked

- [ ] **Add a weekly study-tips/engagement email**
  - Priority: Low
  - Category: Emails
  - Description: No recurring engagement email exists.
  - Why it matters: A retention lever explicitly named in the requested category, and a natural fit given the app already tracks study streaks/analytics (`DailyActivity`) that could drive personalized content ("You're on a 5-day streak — keep it going").
  - Current implementation: None.
  - Recommended implementation: A scheduled job (cron or a simple `setInterval`-based sweep matching the existing `purgeExpiredDeletions` pattern) sending a weekly digest using existing `DailyActivity`/`AiUsage` data, with an explicit opt-out.
  - Estimated complexity: Medium
  - Estimated time: 2 days
  - Files affected: New `server/src/services/emails/weeklyDigest.js`, `server/src/index.js`
  - Dependencies: An email-preference field on `User` (new)
  - Status: Unchecked

- [ ] **Add an email preferences center**
  - Priority: Medium (once any non-transactional email exists)
  - Category: Emails
  - Description: No mechanism exists for a user to opt out of non-critical emails.
  - Why it matters: Required before adding any marketing/digest email (above) for both compliance (CAN-SPAM, GDPR) and basic user respect; transactional emails (password reset, payment failure) should remain non-optional.
  - Current implementation: N/A — every current email is strictly transactional/security-critical, so this hasn't been needed yet.
  - Recommended implementation: A simple `emailPreferences: { weeklyDigest: Boolean, ... }` field on `User`, a Settings-page toggle, and an unsubscribe link in any non-transactional email.
  - Estimated complexity: Small
  - Estimated time: 1 day
  - Files affected: `server/src/models/User.js`, `client/src/pages/SettingsPage.vue`
  - Dependencies: Weekly-digest feature (build together)
  - Status: Unchecked

- [ ] **Wire up Resend bounce/complaint webhooks**
  - Priority: Medium
  - Category: Emails
  - Description: No webhook from Resend handles bounces or spam complaints.
  - Why it matters: Repeatedly sending to a hard-bouncing address hurts sender reputation for every user, and a spam complaint is a strong signal that should suppress future sends to that address.
  - Current implementation: Fire-and-forget `sendMail()` with no delivery-outcome feedback loop.
  - Recommended implementation: A new `POST /api/webhooks/resend` route verifying Resend's webhook signature, marking the corresponding `User` as email-bounced/suppressed on a hard bounce or complaint, checked before any future send.
  - Estimated complexity: Medium
  - Estimated time: 1 day
  - Files affected: New `server/src/routes/emailWebhook.js`, `server/src/models/User.js`, `server/src/services/auth/email.js`
  - Dependencies: Resend webhook configuration
  - Status: Unchecked

---

## Dashboard

- [x] **Add chart visualizations to the user-facing analytics view**
  - Priority: Medium
  - Category: Dashboard
  - Description: `GET /api/analytics` already returns rich aggregate data (90-day activity series, quiz average, flashcard mastery, AI usage by kind) computed server-side; confirm `AnalyticsPage.vue` actually visualizes this with Chart.js (already a dependency, and already used for admin charts via `ChartCanvas.vue`) rather than only presenting raw numbers.
  - Why it matters: The backend has already done the hard aggregation work — leaving it as plain numbers rather than a trend chart under-delivers on data that's genuinely engaging when visualized (a 90-day streak graph is a real retention hook).
  - Current implementation: Rich data available; visualization completeness on the user-facing page not independently confirmed in this audit.
  - Recommended implementation: Verify/extend `AnalyticsPage.vue` to chart the `activity` time series and `aiUsage.byKind` breakdown using the existing `ChartCanvas.vue` pattern already proven out in the admin panel.
  - Estimated complexity: Small–Medium
  - Estimated time: 1 day
  - Files affected: `client/src/pages/AnalyticsPage.vue`
  - Dependencies: None
  - Status: **Completed 2026-07-24.** Confirmed the audit's suspicion was right on one count and wrong on another: the existing GitHub-style 90-day activity heatmap (`activityColor`/`activityDays`) already was a real visualization, kept as-is — but `aiUsage.byKind` (per-call-kind breakdown, already computed server-side) was genuinely never rendered anywhere in the client at all, a real gap. Added two new `ChartCanvas.vue` charts (reusing the exact existing admin pattern, `type`/`data`/`options` props, no new charting code): (1) a multi-series line chart breaking the 90-day activity heatmap's single density number into its four real components (quiz attempts / flashcard reviews / packages generated / chat messages) so trend *composition*, not just volume, is visible — added alongside the heatmap rather than replacing it, since the heatmap's calendar-density format serves a different purpose (streak-at-a-glance) that a line chart doesn't replicate; (2) a bar chart of `aiUsage.byKind` with readable per-kind labels (new `analytics.aiUsage.kind.*` i18n keys mapping the 7 raw `AiUsage.kind` enum values to human labels, en+mk). Both use the app's real palette tokens (`--color-primary/secondary/accent/success/warning`) for series colors, matching the stat cards directly above them. **Verified with real inserted test data** (`DailyActivity`/`AiUsage` documents via MongoDB, cleaned up after): confirmed via a temporary debug log that both `ChartCanvas` instances received fully correct, non-empty Chart.js configs (real dates, real per-kind counts, correct colors) — the automated browser pane's screenshot/`getImageData` tooling proved unreliable for *visual* confirmation in this session (canvas pixel reads returned empty even for the chart canvases while a raw manual `fillRect` on a scratch canvas in the same page correctly reported non-transparent pixels, and `computer` screenshots timed out consistently all session), so config-level verification was the reliable substitute here — not a visual screenshot, but a stronger check that the actual data reaching Chart.js was correct. `npm run build` (client) succeeds.

- [x] **Surface storage usage clearly in Settings**
  - Priority: Low
  - Category: Dashboard
  - Description: `GET /auth/me` already computes and returns `usage.storageChars` (total transcript character count across owned packages); confirm this is presented meaningfully in the UI (e.g. "1.2M / unlimited characters stored") rather than only backing an internal limit check.
  - Why it matters: Transparency about what "storage" means for an AI SaaS (there's no traditional file storage, only extracted text) helps set correct user expectations.
  - Current implementation: Data available via API; UI presentation not independently confirmed.
  - Recommended implementation: Add a clear storage-usage line to `SettingsPage.vue`'s account/usage section.
  - Estimated complexity: Small
  - Estimated time: 3–4 hours
  - Files affected: `client/src/pages/SettingsPage.vue`
  - Dependencies: None
  - Status: **Completed 2026-07-24 — confirmed the gap first (checked, not assumed): `DashboardPage.vue` already surfaces `usage.storageChars`, `SettingsPage.vue` — the page this task actually names — had no mention of storage at all.** Added a 5th usage tile (spanning both grid columns, alongside the existing study-packages/files-per-package/max-file-size/AI-tutor-messages tiles) with a `formatStorage()` helper matching the exact formatting already used on the Dashboard (a 4th near-duplicate of a small function that already exists in 3 other files in this codebase — consistent with the existing convention here rather than introducing a new shared composable unprompted). New `settings.storageUsed`/`storageDescription` keys (en+mk), the description line explicitly explaining there's no traditional file storage, only extracted text. Verified live in the Browser pane: renders correctly ("0 chars" for this fresh test account), no console errors.**
  - Status: Unchecked

- [x] **Add a proactive "approaching your limit" notice**
  - Priority: Medium
  - Category: Dashboard
  - Description: Plan limits (`PLAN_LIMITS`) are enforced as a hard wall at the moment a user hits them (`assertPackageLimit`, chat-message limit) — no proactive warning exists before that point (e.g. at 8/10 packages).
  - Why it matters: A user who discovers a hard limit only by hitting it mid-workflow (e.g. mid-upload) has a worse experience than one warned in advance, and this is also a natural, non-pushy upgrade-prompt moment.
  - Current implementation: Limits communicated only via the `upgradeError` response at the moment they're exceeded.
  - Recommended implementation: A dashboard banner/badge computed client-side from the existing `usage`/`limits` data already returned by `GET /auth/me`, shown once usage crosses ~80% of the plan limit.
  - Estimated complexity: Small
  - Estimated time: 4–6 hours
  - Files affected: `client/src/pages/DashboardPage.vue`, `client/src/stores/auth.js`
  - Dependencies: None
  - Status: **Completed 2026-07-24.** Scoped to the package-count limit specifically (the task's own example and rationale), not the per-package chat-message limit — that one surfaces contextually inside `ChatPanel.vue` per-conversation and doesn't have the same simple dashboard-level usage/limit relationship. Added a new `approachingLimit` computed (`auth.limits.maxPackages` truthy — i.e. a finite free-plan limit, never true for Pro/Enterprise's `null`/unlimited — and usage `>= 80%`) in `DashboardPage.vue`, reusing the existing usage-bar UI already there rather than adding a second card: the progress bar turns from primary to warning color and a new warning-colored line of text appears underneath, with distinct copy for "approaching" (80-99%) vs. "at limit" (100%, matching the point `assertPackageLimit` actually blocks creation) — new `dashboard.plan.approachingLimit`/`atLimit` i18n keys (en+mk). No `auth.js` store change was needed — `usage`/`limits` were already present. **Live-verified in the browser** with 8 and then 10 real inserted-then-cleaned-up test `StudyPackage` documents: confirmed the exact copy at both 80% ("You're at 8 of 10 study packages — upgrade to Pro for unlimited packages.") and 100% ("You've reached your 10-package limit. Upgrade to Pro to keep creating."), and confirmed the banner correctly disappears again at 0/10. `npm run build` (client) succeeds.

- [ ] **Add a recent-activity timeline**
  - Priority: Low
  - Category: Dashboard
  - Description: `DailyActivity` tracks per-day aggregate counts (`quizAttempts`, `flashcardReviews`, `packagesGenerated`, `chatMessages`), but no UI presents this as an actual chronological activity feed (as distinct from the aggregate streak/analytics numbers).
  - Why it matters: "Here's what you did this week" is a distinct, engaging UI pattern from "here's your aggregate stats" — both have value, only the latter currently exists.
  - Current implementation: Aggregate counts only.
  - Recommended implementation: A simple reverse-chronological list component on the dashboard summarizing recent package generations, quiz attempts, and milestones, built from data the backend already collects.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `client/src/pages/DashboardPage.vue`, possibly a new backend endpoint if per-event (not per-day-aggregate) granularity is wanted
  - Dependencies: None
  - Status: Unchecked

- [ ] **Show per-package AI cost/token transparency to the user**
  - Priority: Low
  - Category: Dashboard
  - Description: `AiUsage` records exist per call with real token/cost data, but this is currently admin-only (`AdminAiUsagePage.vue`) — no user-facing view shows "this package took N tokens / $X to generate."
  - Why it matters: Transparency about the real cost behind generation builds trust and helps a Pro user understand what they're actually getting for their subscription, without necessarily needing to expose raw dollar figures (a simpler "generation complexity" indicator could work too).
  - Current implementation: Data collected; admin-only visibility.
  - Recommended implementation: A small, optional "generation details" disclosure on `StudyPackagePage.vue` showing token count (not necessarily dollar cost, which is more of an internal metric) sourced from the package's associated `AiUsage` records.
  - Estimated complexity: Small
  - Estimated time: 4–6 hours
  - Files affected: `client/src/pages/StudyPackagePage.vue`, new lightweight endpoint or extension of `GET /packages/:id`
  - Dependencies: None
  - Status: Unchecked

---

## Admin Panel

- [ ] **Add alerting thresholds to the system health view**
  - Priority: Medium
  - Category: Admin Panel
  - Description: `GET /api/admin/system/health` already reports queue depth, memory usage, and Mongo connectivity, but nothing proactively notifies an admin when these cross a concerning threshold — someone has to manually open the page.
  - Why it matters: A backed-up job queue or a dropped Mongo connection is currently only discoverable by someone actively checking the admin panel.
  - Current implementation: Passive, pull-only health data.
  - Recommended implementation: A scheduled check (reusing the existing hourly-sweep pattern already established for `purgeExpiredDeletions`) that emails/Slack-notifies an on-call address when queue depth, memory, or error rate crosses a configured threshold.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `server/src/routes/admin/system.js`, `server/src/index.js`
  - Dependencies: An alerting channel (email/Slack webhook)
  - Status: Unchecked

- [x] **Verify admin-action audit logging covers every mutating admin route**
  - Priority: Medium
  - Category: Admin Panel
  - Description: `AdminActionLog` is confirmed used in `admin/support.js` (ticket updates, notes) and `admin/reports.js` (CSV exports); coverage across `admin/coupons.js`, `admin/users.js` (ban/unban, plan changes), and `admin/contact.js` was not independently re-verified in this pass.
  - Why it matters: An audit trail that covers some admin mutations but not others gives a false sense of completeness — worth an explicit sweep to confirm every state-changing admin action logs, not just the ones already spot-checked.
  - Current implementation: Confirmed present on 2 of 8 admin sub-routers in this audit; unconfirmed on the rest.
  - Recommended implementation: Grep every admin route file for a mutating verb (POST/PATCH/DELETE) and cross-check each has a matching `AdminActionLog.create()` call; add any missing ones.
  - Estimated complexity: Small
  - Estimated time: 4–6 hours
  - Files affected: `server/src/routes/admin/coupons.js`, `server/src/routes/admin/users.js`, `server/src/routes/admin/contact.js`
  - Dependencies: None
  - Status: **Completed 2026-07-24 — a genuine full sweep of every file in `server/src/routes/admin/`, not a re-confirmation of the same two files already spot-checked.** Confirmed `requireAdmin` (`middleware/adminAuth.js`) is a pure role check with no logging of its own, so coverage really is per-route/per-service, not centralized — ruling that out before trusting a per-file audit. Found every mutating (POST/PATCH/PUT/DELETE) route across all 8 sub-routers and checked each against `AdminActionLog`: `users.js`'s ban/unban/delete/subscription-override were already fully logged (via a shared `logAction()` helper in `services/admin/userAdmin.js`, one layer below the route file — worth knowing since grepping `users.js` itself for `AdminActionLog` finds nothing). `support.js`'s `PATCH /:id` (status/priority) was already logged; its sibling `POST /:id/notes` was NOT — fixed. `contact.js`'s `PATCH /:id` was NOT logged at all (no `AdminActionLog` import in the file) — fixed. `coupons.js`'s `POST /` (create coupon) and `PATCH /:id` (activate/deactivate) were NOT logged — fixed both. `index.js`/`overview.js`/`system.js`/`usage.js` have zero mutating routes, nothing to add. Added `server/src/routes/admin/auditLogging.test.js` (2 tests) proving the two local-Mongo fixes (`contact.js`, `support.js`) actually write an `AdminActionLog` entry with the right `action`/`targetType`/`targetId`, not just that the route still returns 200. **Disclosed gap**: `coupons.js`'s two fixes aren't covered by an automated test — both call the real Stripe API via `getStripe()`, which throws immediately without a configured `STRIPE_SECRET_KEY`, and this suite doesn't mock Stripe network calls (the same category of gap `webhookHandlers.test.js` already discloses for `charge.dispute.created`). Full suite: 154/154 passing.**
  - Status: Unchecked

- [ ] **Add an impersonate-user support tool**
  - Priority: Medium
  - Category: Admin Panel
  - Description: (Cross-listed with Authorization.) No way to view the app as a specific user exists.
  - Why it matters: Materially speeds up support/debugging.
  - Current implementation: N/A.
  - Recommended implementation: Scoped, audited impersonation token + persistent UI banner.
  - Estimated complexity: Medium
  - Estimated time: 2–3 days
  - Files affected: `server/src/routes/admin/users.js`, `server/src/middleware/auth.js`, `client/src/App.vue`
  - Dependencies: None
  - Status: Unchecked

- [ ] **Add MRR/churn metrics to the revenue dashboard**
  - Priority: Low
  - Category: Admin Panel
  - Description: `services/admin/revenue.js` (referenced but not independently re-read line-by-line in this pass) appears to serve invoice-based revenue data; confirm it surfaces genuine SaaS metrics (MRR, churn rate, LTV estimate) rather than only raw paid-invoice totals.
  - Why it matters: Raw invoice totals answer "how much came in" but not "is the business healthy" — MRR/churn are the metrics that actually matter for a subscription business's health.
  - Current implementation: Unconfirmed level of metric sophistication.
  - Recommended implementation: Verify/extend `services/admin/revenue.js` to compute MRR (normalize monthly/annual subscriptions to a common monthly figure) and a rolling churn rate from `User.subscriptionStatus` transitions.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `server/src/services/admin/revenue.js`, `client/src/pages/admin/AdminRevenuePage.vue`
  - Dependencies: None
  - Status: Unchecked

---

## SEO

- [ ] **Set `VITE_SITE_URL` to the real production domain**
  - Priority: Critical
  - Category: SEO
  - Description: `client/.env.example`'s `VITE_SITE_URL=https://example.com` placeholder must be set to the real domain in the production build environment, or sitemap/canonical URLs/OG images will silently point at `example.com`.
  - Why it matters: This is a deliberate, documented placeholder convention (`generate-sitemap.mjs`'s own comment) — it fails safe (an obviously-wrong placeholder rather than a guessed real domain) but still requires this one explicit configuration step before launch.
  - Current implementation: Placeholder default.
  - Recommended implementation: Set `VITE_SITE_URL` in the production build's environment before running `npm run build`.
  - Estimated complexity: Trivial
  - Estimated time: 5 minutes
  - Files affected: Production build environment configuration
  - Dependencies: A registered production domain
  - Status: Unchecked

- [x] **Confirm the blog has real published content before launch**
  - Priority: Medium
  - Category: SEO
  - Description: `/blog` is a prerendered, sitemapped route, and `generate-sitemap.mjs` explicitly tolerates the blog content directory (`client/src/content/blog`) not existing yet — meaning it may currently be empty.
  - Why it matters: An indexed, linked, but empty blog section looks worse to both users and search engines than no blog section at all.
  - Current implementation: Infrastructure exists; content presence not confirmed in this audit.
  - Recommended implementation: Either populate `client/src/content/blog` with real posts before launch, or remove `/blog` from the prerendered/sitemapped route list until content exists.
  - Estimated complexity: N/A (content, not code)
  - Estimated time: Depends on content plan
  - Files affected: `client/src/content/blog/`, `client/src/router/index.js`
  - Dependencies: A content plan
  - Status: **Confirmed 2026-07-24 — not empty.** `client/src/content/blog/` has 3 real, substantive posts (`spaced-repetition-explained.md`, `how-to-take-better-lecture-notes.md`, `ai-tutor-grounded-answers.md`, ~430–480 words each, dated June 2026), each with real frontmatter (title/description/date/slug) and genuine, well-written body content (checked one in full — cites Ebbinghaus's forgetting curve, gives a concrete day-by-day review schedule — not placeholder/lorem text). All 3 confirmed prerendering correctly (`Prerendered /blog/<slug>` in every build this session's log output). No action needed.
  - Status: Unchecked

- [x] **Add richer structured data for Pricing and FAQ pages**
  - Priority: Low
  - Category: SEO
  - Description: `MarketingHeader.vue` emits Organization + Website JSON-LD; confirm whether `PricingPage.vue` and `FaqPage.vue` add their own more specific schema types (`Product`/`Offer` for pricing, `FAQPage` for FAQ) on top of the shared organization schema.
  - Why it matters: `FAQPage` structured data specifically can earn rich-result FAQ snippets directly in Google search results — a meaningful, free visibility gain for a page that likely already has the exact Q&A content needed.
  - Current implementation: Organization/Website schema confirmed; page-specific schema types not independently confirmed.
  - Recommended implementation: Add `FAQPage` JSON-LD to `FaqPage.vue` (structured directly from its existing Q&A content) and `Product`/`Offer` schema to `PricingPage.vue`, using the existing `useSeoMeta.js` `structuredData` parameter.
  - Estimated complexity: Small
  - Estimated time: 4–6 hours
  - Files affected: `client/src/pages/FaqPage.vue`, `client/src/pages/PricingPage.vue`, `client/src/seo/schema.js`
  - Dependencies: None
  - Status: **Confirmed already fully implemented 2026-07-24 — not a gap, verified live rather than assumed from reading the source.** `seo/schema.js` exports both `softwareApplicationSchema()` (`SoftwareApplication` + a real `offers` array of `Offer` objects per pricing plan — schema.org's more precise type for a SaaS product than generic `Product`, and functionally the same rich-result eligibility) and `faqPageSchema()` (proper `FAQPage`/`Question`/`Answer` structure), both already wired into `PricingPage.vue`/`FaqPage.vue` via `useSeoMeta`'s `structuredData`. Verified by reading the actual rendered `<script type="application/ld+json">` tags in the Browser pane, not just the source: `/pricing` emits a `SoftwareApplication` schema with 4 real `Offer` entries (monthly/annual/student variants, real prices), `/faq` emits an `FAQPage` schema with all 8 real questions correctly structured. No code change needed.
  - Status: Unchecked

---

## Monitoring

- [ ] **Integrate Sentry (or equivalent) error tracking**
  - Priority: High
  - Category: Monitoring
  - Description: No external error-tracking/APM tool is wired up; `ErrorLog` + the admin error-logs page is the only observability today, and requires someone to manually check it.
  - Why it matters: No one is currently paged on an error-rate spike.
  - Current implementation: In-house `ErrorLog` persistence + `console.error`.
  - Recommended implementation: `@sentry/node` on the server (wired into the existing `logError()` seam so it's one call site, not two parallel ones) and `@sentry/vue` on the client, with alerting rules configured for error-rate spikes.
  - Estimated complexity: Medium
  - Estimated time: 1 day
  - Files affected: `server/src/utils/logger.js`, `client/src/main.js`
  - Dependencies: A Sentry account
  - Status: Unchecked

- [ ] **Add external uptime monitoring**
  - Priority: High
  - Category: Monitoring
  - Description: No external service pings the app's health endpoint.
  - Why it matters: Without this, an outage is only discovered when a user reports it.
  - Current implementation: `/api/health` exists but nothing polls it externally.
  - Recommended implementation: UptimeRobot, Better Uptime, or a similar service polling `/api/health` (once strengthened per the Backend task) every 1–5 minutes, alerting on failure.
  - Estimated complexity: Trivial
  - Estimated time: 1 hour
  - Files affected: External service configuration only
  - Dependencies: Strengthened `/api/health` (Backend category)
  - Status: Unchecked

- [ ] **Add APM/performance monitoring**
  - Priority: Medium
  - Category: Monitoring
  - Description: No response-time percentile tracking, slow-query detection, or transaction tracing exists.
  - Why it matters: Currently no way to know actual p50/p95/p99 API latency in production, or which endpoint/query is slow, without ad hoc log inspection.
  - Current implementation: None.
  - Recommended implementation: Sentry Performance (bundled with the Sentry integration above) or a dedicated APM (Datadog/New Relic) once budget allows.
  - Estimated complexity: Small (if bundled with Sentry) / Medium (standalone APM)
  - Estimated time: 1 day
  - Files affected: `server/src/index.js`
  - Dependencies: Sentry integration (recommended path)
  - Status: Unchecked

---

## DevOps

- [x] **Add Dockerfiles for both apps and a docker-compose for local parity**
  - Priority: Critical
  - Category: DevOps
  - Description: No `Dockerfile` or `docker-compose.yml` exists anywhere in the repository.
  - Why it matters: Deployment today is entirely manual and undocumented.
  - Current implementation: None.
  - Recommended implementation: Multi-stage `Dockerfile` per app (Node 18+ base); `docker-compose.yml` with `server`, `client`, and `mongo` services for local dev parity with production.
  - Estimated complexity: Medium
  - Estimated time: 1 day
  - Files affected: New `server/Dockerfile`, `client/Dockerfile`, `docker-compose.yml`
  - Dependencies: None
  - Status: **Completed 2026-07-23, untested against a real Docker daemon (none available in this environment) — smoke-test before relying on it.** `server/Dockerfile`: Node 20-alpine, multi-stage (deps-only stage + runtime), `--omit=dev`, runs as the non-root `node` user, `HEALTHCHECK` against `/api/health` (paired with the health-check hardening task below). `client/Dockerfile`: Node 20-alpine build stage running the existing `npm run build` (Vite + SSR prerender), served at runtime by `nginx:1.27-alpine`; new `client/nginx.conf` reverse-proxies `/api/*` and `/uploads/*` to the server container and replicates `index.js`'s own SERVE_CLIENT fallback logic (`try_files` → `app-shell.html`, never `index.html`, matching the exact reasoning in `index.js`'s comment). Root `docker-compose.yml` wires `mongo`/`server`/`client` together, overrides `MONGODB_URI` to the compose-network hostname, and gives avatar uploads a named volume (consistent with ADR-0002's documented single-instance limitation — not a fix for it). Added `client/.dockerignore` and `server/.dockerignore` (neither existed). **Action required**: run `docker compose up --build` yourself once to confirm the images actually build and the app is reachable — I verified every file path/port/env-var reference by reading the actual source (matched `UPLOADS_DIR` resolution, confirmed `app-shell.html`'s output path in `prerender.mjs`, etc.), but could not execute a real build in this session.

- [x] **Stand up CI (lint + test on every push)**
  - Priority: Critical
  - Category: DevOps
  - Description: No `.github/workflows` or other CI configuration exists.
  - Why it matters: Nothing currently prevents a broken commit from reaching production.
  - Current implementation: None.
  - Recommended implementation: A GitHub Actions workflow running `npm ci` + lint (once added) + test (once added) for both `client` and `server` on every push/PR.
  - Estimated complexity: Medium
  - Estimated time: 1 day (grows with lint/test adoption)
  - Files affected: New `.github/workflows/ci.yml`
  - Dependencies: Lint tooling, test suite
  - Status: **Completed 2026-07-23 (test half only — no lint tooling exists in this repo to run, per both `CLAUDE.md` files).** New `.github/workflows/ci.yml`, two jobs on every push/PR to `main`: `server` runs the new Vitest suite (`npm test`, with dummy JWT env vars), `client` runs the full production build (Vite + SSR prerender). **Correction (found while doing the secret-scanning-hook task below): this workflow was initially placed at `skripta/.github/workflows/ci.yml` — wrong location.** The actual git repository root is one directory above this project (`skripta/` is a subdirectory of the real repo, not the repo itself); GitHub only ever discovers workflows under `.github/workflows/` at the true repo root, so the original placement would never have actually run. Moved to `<repo-root>/.github/workflows/ci.yml` with every `working-directory` corrected to `skripta/server`/`skripta/client`, and a third job (`secrets-scan`, real `gitleaks`) added there too. **Not verified against real GitHub Actions** (no way to trigger a real workflow run from this session) — the commands themselves were verified locally (`npm test` → 125/125 passing as of the ownership-scoping task, `npm run build` → succeeds), but the workflow YAML itself should be watched on its first real push.

- [ ] **Add proper environment separation (dev / staging / production)**
  - Priority: High
  - Category: DevOps
  - Description: Only a single local `.env` exists today; no staging environment or documented environment-promotion process exists.
  - Why it matters: Testing a change against "production-like" conditions (real Stripe live-mode-adjacent config, a separate Mongo instance) currently has no dedicated environment to do it in before it reaches real users.
  - Current implementation: Local dev only.
  - Recommended implementation: A staging deployment (same Docker images, a separate Mongo database, Stripe test-mode keys, a separate `CLIENT_URL`/`CLIENT_ORIGIN`) that every change passes through before production.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days (infrastructure-dependent)
  - Files affected: Infrastructure/hosting configuration
  - Dependencies: Docker images (above), a hosting target
  - Status: **Partially completed 2026-07-24 — documented the model, not the infrastructure itself; checkbox intentionally left unchecked to match this document's own convention (see the Database category's "Document and implement a database backup strategy" entry for the same pattern).** Actually standing up a staging host is a hosting-provider decision requiring account access this session doesn't have (the same category as rotating leaked credentials or buying a production domain — deferred by mutual agreement). What's done: [`docs/environment-separation.md`](../docs/environment-separation.md) defines the dev/staging/production variable matrix (Mongo instance, Stripe key mode, `CLIENT_ORIGIN`, `DEBUG_AUTH_LINKS`, email sending domain — one row per concern, explicit about what must differ and why) and the promotion process (CI → deploy to staging → manual smoke test → promote the *same* image to production, not a rebuild). Explicitly ties this back to two things already in the codebase that assume this separation exists: `index.js`'s boot-time hard-fails, and `docker-compose.yml`'s local-dev-only Mongo service. Once a hosting target is chosen, the remaining work is purely provisioning against this already-written model.

- [ ] **Set up automated deployment with a rollback path**
  - Priority: High
  - Category: DevOps
  - Description: No CD pipeline exists; deployment is manual.
  - Why it matters: A manual deployment process is slower, more error-prone, and has no built-in rollback if something goes wrong.
  - Current implementation: None.
  - Recommended implementation: Extend the CI workflow to deploy on merge to `main` (to staging automatically, to production on a tagged release or manual approval gate), with the hosting platform's rollback mechanism (or a simple "redeploy previous image tag") documented and tested.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `.github/workflows/`, hosting platform configuration
  - Dependencies: CI, Docker images, a chosen hosting platform
  - Status: Unchecked

- [ ] **Move secrets to a real secrets manager**
  - Priority: Medium
  - Category: DevOps
  - Description: Secrets currently live in a plain `.env` file.
  - Why it matters: Acceptable for local dev; a production secret set (JWT secrets, Stripe live keys, database credentials) benefits from a managed secrets store with access control and rotation support, rather than a flat file on a server.
  - Current implementation: Plain `.env` file.
  - Recommended implementation: A managed secrets solution (Doppler, AWS Secrets Manager, or the hosting platform's built-in secret storage) injected as environment variables at deploy time rather than a committed/copied file.
  - Estimated complexity: Small–Medium
  - Estimated time: 1 day
  - Files affected: Deployment configuration
  - Dependencies: A chosen secrets-management provider
  - Status: Unchecked

- [x] **Add graceful shutdown handling for container orchestration**
  - Priority: High
  - Category: DevOps
  - Description: (Cross-listed with Backend.) No `SIGTERM` handling exists.
  - Why it matters: Directly relevant the moment the app runs inside a container orchestrator that sends `SIGTERM` on every routine redeploy/scale event.
  - Current implementation: None.
  - Recommended implementation: See Backend category's identical task.
  - Estimated complexity: Medium
  - Estimated time: 1 day
  - Files affected: `server/src/index.js`
  - Dependencies: None
  - Status: **Completed 2026-07-23 — see the Backend category's identical entry for full details.** Directly relevant to `server/Dockerfile`'s `HEALTHCHECK`/orchestrator lifecycle added in this same session.

---

## Performance

- [x] **Add HTTP response compression**
  - Priority: Medium
  - Category: Performance
  - Description: `index.js`'s middleware chain (`helmet` → `cors` → `cookieParser` → routes) does not include the `compression` middleware — confirmed by reading the full middleware chain.
  - Why it matters: Without it, every JSON response (some of which, like a full `StudyPackage` document, can be substantial) is sent uncompressed unless a reverse proxy in front of the app happens to handle it — which is not guaranteed and not currently documented as part of this app's deployment story (since no deployment story exists yet).
  - Current implementation: No compression middleware.
  - Recommended implementation: Add the `compression` npm package as early middleware in `index.js`.
  - Estimated complexity: Trivial
  - Estimated time: 30 minutes
  - Files affected: `server/src/index.js`
  - Dependencies: `compression` package
  - Status: **Completed 2026-07-24 — installed `compression` and mounted it in `server/src/app.js` right after `helmet()` (app construction lives there now, not `index.js`, since the earlier bootstrap-split task). Default settings (1kb threshold, gzip negotiation) — no per-route tuning needed.**

- [ ] **Introduce a Redis caching layer for read-heavy endpoints**
  - Priority: Low (today) / Medium (at scale)
  - Category: Performance
  - Description: No caching layer exists anywhere; `GET /api/packages` and `GET /billing/subscription` are both read far more often than their underlying data changes.
  - Why it matters: Not needed at current scale, but a natural, low-risk win once Redis is introduced for the job-queue migration (Backend category) anyway.
  - Current implementation: Every read hits MongoDB directly.
  - Recommended implementation: A short-TTL cache-aside pattern for the highest-read, lowest-churn endpoints, invalidated on the relevant write paths.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: `server/src/routes/packages.js`, `server/src/routes/billing.js`
  - Dependencies: Redis (introduce alongside the BullMQ migration)
  - Status: Unchecked

- [x] **Add the missing `StudyPackage` compound index**
  - Priority: High
  - Category: Performance
  - Description: (Cross-listed with Database.) Confirmed missing.
  - Why it matters: Real query-performance risk at Pro-tier package volumes.
  - Current implementation: Single-field `owner` index only.
  - Recommended implementation: `{owner: 1, createdAt: -1}` compound index.
  - Estimated complexity: Trivial
  - Estimated time: 15 minutes
  - Files affected: `server/src/models/StudyPackage.js`
  - Dependencies: None
  - Status: **Completed 2026-07-24 — see the Database category's identical entry for full details.**

- [x] **Measure production frontend bundle size**
  - Priority: Medium
  - Category: Performance
  - Description: (Cross-listed with Frontend.) No build report has been generated.
  - Why it matters: Confirms whether the deliberate KaTeX/Mermaid/highlight.js optimizations already in place are resulting in the bundle sizes they were intended to achieve.
  - Current implementation: Unmeasured.
  - Recommended implementation: `rollup-plugin-visualizer` against a real production build.
  - Estimated complexity: Small
  - Estimated time: 4–6 hours
  - Files affected: `client/vite.config.js`
  - Dependencies: None
  - Status: **Completed 2026-07-24 — see the Frontend category's identical entry for full details.**
  - Status: Unchecked

- [x] **Add a global upload-byte concurrency gate**
  - Priority: High
  - Category: Performance
  - Description: (Cross-listed with Backend.) Confirmed missing.
  - Why it matters: Real memory-exhaustion risk under concurrent large uploads.
  - Current implementation: No global buffering limit.
  - Recommended implementation: Process-wide in-flight-bytes counter or disk-backed multer storage.
  - Estimated complexity: Small–Medium
  - Estimated time: 4–6 hours
  - Files affected: `server/src/routes/packages.js`
  - Dependencies: None
  - Status: **Completed 2026-07-23 — see the Backend category's identical entry for full details.**

---

## Testing

- [x] **Add a baseline unit test suite for the highest-risk pure logic**
  - Priority: Critical
  - Category: Testing
  - Description: Zero test files exist anywhere in the repository; neither `package.json` has a test runner installed.
  - Why it matters: `services/subscription.js` plan-limit math, `ai/pipeline/jsonRepair.js`'s backslash-escaping regex, and `ai/pipeline/packageValidator.js` are exactly the kind of code that looks correct and silently isn't — all three currently have zero regression protection.
  - Current implementation: None.
  - Recommended implementation: Install Vitest; write unit tests for the three modules named above first, with adversarial inputs (malformed LaTeX, boundary plan-limit values, partially-invalid AI response shapes).
  - Estimated complexity: Large
  - Estimated time: 2–3 days for this first slice
  - Files affected: New `server/src/**/*.test.js`
  - Dependencies: Vitest
  - Status: **Completed 2026-07-23.** Installed Vitest as a server devDependency, added `"test": "vitest run"` to `server/package.json`. Wrote 79 passing tests across 4 files: `services/subscription.test.js` (plan-limit fallback safety, Infinity→null serialization), `ai/pipeline/jsonRepair.test.js` (fence extraction, brace-depth string-awareness, backslash-escape repair), `ai/pipeline/sectionValidators.test.js` (every repair/sanitize helper), `ai/pipeline/packageValidator.test.js` (the core soft-validation contract: one bad section never costs the others). **Found and fixed a real, previously-invisible bug while writing these** — see the new AI-category entry below, "Fix silent LaTeX corruption in `fixInvalidJsonEscapes`." All 79 tests verified passing via `npx vitest run` before this was marked complete, not just written-and-assumed.

- [x] **Add integration tests for the auth lifecycle and billing webhooks**
  - Priority: Critical
  - Category: Testing
  - Description: The full register → verify → login → refresh → logout lifecycle (including the lockout path and the already-fixed concurrent-session race) and every Stripe webhook handler are entirely unverified today.
  - Why it matters: `services/billing/webhookHandlers.js` is the single highest financial-risk code path in the app.
  - Current implementation: None.
  - Recommended implementation: `mongodb-memory-server` for an isolated test database; supertest against the Express app for the auth lifecycle; direct unit-style tests against each `WEBHOOK_HANDLERS` entry with constructed Stripe event payloads.
  - Estimated complexity: Large
  - Estimated time: 3–4 days
  - Files affected: New `server/src/routes/auth.test.js`, `server/src/services/billing/webhookHandlers.test.js`
  - Dependencies: Vitest, `mongodb-memory-server`, `supertest`
  - Status: **Completed 2026-07-23.** Required splitting `server/src/index.js`'s Express app construction out into a new `server/src/app.js` (no side effects — no `mongoose.connect`/`app.listen`) so tests can exercise the real, fully-wired app without booting the whole process; `index.js` now only does bootstrap (env checks, Mongo connect, graceful shutdown, listen). 30 new tests: `auth.test.js` (16 — full register/verify/login/refresh/logout lifecycle, lockout, CSRF double-submit enforcement, and a dedicated regression test for the concurrent-refresh race fixed earlier this session) + `webhookHandlers.test.js` (14 — every `WEBHOOK_HANDLERS` entry except one, against `mongodb-memory-server`). **Gap, disclosed not hidden**: `charge.dispute.created` isn't covered — its handler makes a real outbound Stripe API call (`getStripe().charges.retrieve()`) with no request-mocking library (e.g. `nock`) installed to intercept it; a follow-up task should add one. Along the way, discovered and fixed a real bug: my first test draft exposed that the shared `authLimiter` (IP-keyed, process-wide state) gets exhausted partway through a test file that calls `/register`/`/login` many times from the same source IP — fixed by giving each test a distinct `X-Forwarded-For` (simulating real distinct clients, not weakening the limiter itself). Full suite verified: **109/109 tests passing** across all 6 test files (`npx vitest run`).

- [x] **Add ownership-scoping API tests**
  - Priority: High
  - Category: Testing
  - Description: (Cross-listed with Authorization.) No automated test protects the "user A can never reach user B's data" property.
  - Why it matters: The single most important security property in the app.
  - Current implementation: Correct today, unverified.
  - Recommended implementation: A parametrized test asserting cross-user 404s on every ownership-scoped route.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days
  - Files affected: New test files across `server/src/routes/`
  - Dependencies: Test runner
  - Status: **Completed 2026-07-23 — see the Authorization category's identical entry for full details.**

- [ ] **Add frontend component/composable unit tests**
  - Priority: Medium
  - Category: Testing
  - Description: No tests exist for any Vue component or composable, including the security-sensitive `useLatex.js`/`useMarkdown.js` XSS-safe rendering pipeline.
  - Why it matters: `useLatex.js`'s `isSafeUrl`/`escapeHtml`/`escapeAttr` functions are exactly the kind of security-critical logic that deserves explicit adversarial-input test coverage (a `javascript:` URI, an unescaped quote in an alt attribute, etc.) rather than relying solely on careful manual review holding up forever.
  - Current implementation: None.
  - Recommended implementation: Vitest + `@vue/test-utils`; prioritize `useLatex.js`, `useMarkdown.js`, and `useModalBehavior.js` first.
  - Estimated complexity: Medium
  - Estimated time: 2–3 days for the first priority slice
  - Files affected: New `client/src/composables/*.test.js`
  - Dependencies: Vitest, `@vue/test-utils`
  - Status: Unchecked

- [ ] **Add E2E tests for the two highest-stakes user flows**
  - Priority: High
  - Category: Testing
  - Description: No end-to-end browser testing exists for the full billing checkout → webhook → plan-upgrade flow (currently actually broken due to the missing webhook secret — an E2E test would have caught this immediately) or the full upload → generate → completed-package flow.
  - Why it matters: These are the two flows where a silent failure is worst, and unit/integration tests alone don't verify the full real-browser path.
  - Current implementation: None.
  - Recommended implementation: Playwright, run against a staging environment with Stripe test mode and a real (or mocked) AI provider response.
  - Estimated complexity: Large
  - Estimated time: 3–4 days
  - Files affected: New `client/e2e/*`
  - Dependencies: Playwright, a staging environment
  - Status: Unchecked

- [ ] **Add load/stress testing for the generation pipeline**
  - Priority: Medium
  - Category: Testing
  - Description: No load testing has been performed against the job queue, AI rate limiter, or Mongo connection pool under concurrent load.
  - Why it matters: The single-instance job queue (concurrency capped at 2) and the AI rate limiter's behavior under realistic concurrent-user load has never been empirically observed — only reasoned about.
  - Current implementation: None.
  - Recommended implementation: k6 or Artillery scripts simulating concurrent uploads/generations against a staging environment, observing queue depth, memory, and Mongo connection pool exhaustion under load.
  - Estimated complexity: Medium
  - Estimated time: 2 days
  - Files affected: New `load-tests/` directory
  - Dependencies: k6 or Artillery, a staging environment
  - Status: Unchecked

- [ ] **Run a security-focused penetration test / OWASP ZAP scan**
  - Priority: Medium
  - Category: Testing
  - Description: No automated or manual security testing (beyond this code-review-based audit) has been performed against a running instance.
  - Why it matters: A code review, however thorough, cannot substitute for testing actual runtime behavior (header configuration, actual CSP enforcement, actual rate-limit behavior under a real attack pattern).
  - Current implementation: None.
  - Recommended implementation: An OWASP ZAP automated scan against staging as a first pass; consider a professional penetration test before or shortly after launch given the app handles payments and personal data.
  - Estimated complexity: Medium
  - Estimated time: 1–2 days (automated scan) / external engagement (professional pentest)
  - Files affected: N/A (testing activity, not code)
  - Dependencies: A staging environment; optionally a third-party security firm
  - Status: Unchecked

- [ ] **Add AI output structural regression tests**
  - Priority: Medium
  - Category: Testing
  - Description: (Cross-listed with AI.) No automated check confirms prompt/schema changes don't silently break generation output structure.
  - Why it matters: The prompt system is the actual product; a silent regression here is a silent product-quality regression.
  - Current implementation: None.
  - Recommended implementation: See the AI category's "prompt regression/eval test suite" task.
  - Estimated complexity: Large
  - Estimated time: 3–4 days
  - Files affected: New `server/src/ai/**/*.eval.js`
  - Dependencies: Test runner
  - Status: Unchecked

---

## Documentation

- [x] **Correct the stale claims in `README.md`**
  - Priority: High
  - Category: Documentation
  - Description: The root `CLAUDE.md` itself explicitly flags this: `README.md` currently states "no payment processor is wired up" and "no email provider is wired up" — both are stale; Stripe (checkout, webhooks, portal, 4 price tiers, referral coupons) and Resend (with a console-log dev fallback) are both fully implemented.
  - Why it matters: A README this actively misleading about the app's real capabilities damages new-contributor and evaluator trust immediately — this is a verified, not speculative, finding (the codebase's own internal documentation says so).
  - Current implementation: Stale claims persist in `README.md`.
  - Recommended implementation: Update `README.md`'s "Accounts & subscriptions" section to reflect the real, current billing/email implementation, matching what `CLAUDE.md` already correctly describes.
  - Estimated complexity: Trivial
  - Estimated time: 1 hour
  - Files affected: `README.md`
  - Dependencies: None
  - Status: **Completed 2026-07-23 — scope expanded beyond the two flagged claims once the full file was read.** The staleness was much deeper than "payment/email not wired up": the entire architecture section described a pre-Stripe, pre-OAuth, pre-admin-panel file layout (a single `prompt.js`, `services/aiGeneration.js`, `services/openrouter.js` — none of which exist anymore) and the deploy note referenced a `POST /api/auth/upgrade` plan-flip stub that's been replaced by real Stripe Checkout. Rewrote the whole file against verified current reality: correct `server/src/{routes,models,middleware,services,ai,prompt}` structure, Stripe/Resend/OAuth accurately described, Docker/`npm test` sections added (both new this session), and an explicit pointer to `server/CLAUDE.md`/`client/CLAUDE.md` as the authoritative living docs so this file doesn't re-drift the same way — "if something here disagrees with the code, trust the code" stated directly, matching this project's own established convention.

- [ ] **Add an OpenAPI specification**
  - Priority: Medium
  - Category: Documentation
  - Description: (Cross-listed with Backend.) No API documentation exists.
  - Why it matters: Onboarding and any future integration work currently requires reading route source directly.
  - Current implementation: None.
  - Recommended implementation: `swagger-jsdoc` annotations + `swagger-ui-express`.
  - Estimated complexity: Medium
  - Estimated time: 2–3 days
  - Files affected: Route files, new OpenAPI setup
  - Dependencies: `swagger-jsdoc`, `swagger-ui-express`
  - Status: Unchecked

- [x] **Write a real deployment guide**
  - Priority: High
  - Category: Documentation
  - Description: No deployment documentation exists beyond the README's one-line "build client, serve dist/, point at API origin."
  - Why it matters: There is currently no documented path from "code on a laptop" to "running production service" — this should be written alongside (not after) the Docker/CI work in the DevOps category, as the natural output of doing that work.
  - Current implementation: A single sentence in `README.md`.
  - Recommended implementation: A `DEPLOYMENT.md` covering environment variables, the Docker build/run process, the migration process, and the rollback procedure.
  - Estimated complexity: Small (once the underlying infra work is done)
  - Estimated time: 1 day
  - Files affected: New `DEPLOYMENT.md`
  - Dependencies: Docker/CI work (DevOps category)
  - Status: **Completed 2026-07-24 — added [`DEPLOYMENT.md`](../DEPLOYMENT.md) at the project root, written as the natural documentation of the Docker/CI infrastructure already built this session: prerequisites, the `docker compose up --build` path, an explicit list of what that compose topology does *not* give you for real production (TLS, secrets manager, Mongo replica set — matching the honesty bar the compose file's own comments already set), the two scaling-gap ADRs called out by name (durable job queue, avatar object storage) as things to resolve before running more than one server instance, the already-implemented health-check/graceful-shutdown wiring an orchestrator should hook into, every one-off `server/scripts/` setup script and when to run it, and a manual deploy/rollback procedure (honest that neither is automated yet). Points to `production_tasks.md`'s own Launch Checklist as the authoritative pre-launch source rather than duplicating it.**

- [x] **Add a CONTRIBUTING.md**
  - Priority: Low
  - Category: Documentation
  - Description: No contribution guidelines exist.
  - Why it matters: Relevant the moment a second developer joins — code style, PR process, and local setup gotchas (e.g. the client's `ECONNREFUSED` dev-server gotcha already well-documented in `client/CLAUDE.md`) should live somewhere a new contributor finds naturally.
  - Current implementation: None dedicated (some of this content already exists inside the `CLAUDE.md` files, which are AI-agent-oriented, not necessarily the first place a human contributor looks).
  - Recommended implementation: A `CONTRIBUTING.md` summarizing setup, coding standards, and PR expectations, cross-referencing the existing `CLAUDE.md` files rather than duplicating them.
  - Estimated complexity: Small
  - Estimated time: 3–4 hours
  - Files affected: New `CONTRIBUTING.md`
  - Dependencies: None
  - Status: **Completed 2026-07-24 — added [`CONTRIBUTING.md`](../CONTRIBUTING.md) at the project root: local setup (including the `ECONNREFUSED` gotcha), project layout, how to run the one real test suite that exists (server-only), a pre-PR checklist (tests, the secret scanner, manual frontend verification since no visual-regression tooling exists), and a pointer to `production_tasks.md` for task tracking. Cross-references the three `CLAUDE.md` files rather than duplicating their content, per the task's own recommendation.**
  - Status: Unchecked

- [ ] **Add an architecture diagram**
  - Priority: Low
  - Category: Documentation
  - Description: All architecture documentation today is text-only (the `CLAUDE.md` files, the ADRs).
  - Why it matters: A single visual diagram (client → API → Mongo/Stripe/OpenRouter/Resend, plus the async generation pipeline's stages) would meaningfully speed up onboarding on top of the already-excellent written documentation.
  - Current implementation: Text-only.
  - Recommended implementation: A Mermaid diagram (the app already depends on Mermaid client-side, fittingly) committed to `docs/architecture.md`.
  - Estimated complexity: Small
  - Estimated time: 3–4 hours
  - Files affected: New `docs/architecture.md`
  - Dependencies: None
  - Status: Unchecked

---

## Legal

- [ ] **Replace placeholder Privacy Policy content with real, reviewed text**
  - Priority: Critical
  - Category: Legal
  - Description: `PrivacyPolicyPage.vue` renders `content/legal/privacy.md` beneath an explicit `legal.placeholderNotice` banner — confirmed directly: the content is a known, flagged placeholder, not final legal copy.
  - Why it matters: An app processing payment data (Stripe), personal data (email, name, OAuth profile data), and user-uploaded content through a third-party AI provider (OpenRouter) has genuine data-processing obligations that a placeholder policy does not satisfy — this blocks a legitimate launch, not just a cosmetic gap.
  - Current implementation: Placeholder markdown content, explicitly flagged as such in the rendered page itself.
  - Recommended implementation: Have a real privacy policy drafted (ideally with legal counsel, given payment + AI-processing + international-user scope) covering what data is collected, the specific third-party processors involved (Stripe, OpenRouter, Resend, MongoDB Atlas), retention (referencing the existing 30-day account-deletion window), and user rights.
  - Estimated complexity: N/A (legal content, not engineering)
  - Estimated time: Depends on legal review turnaround
  - Files affected: `client/src/content/legal/privacy.md`, `client/src/pages/PrivacyPolicyPage.vue` (remove the placeholder banner once real)
  - Dependencies: Legal counsel (recommended)
  - Status: Unchecked

- [ ] **Replace placeholder Terms of Service content with real, reviewed text**
  - Priority: Critical
  - Category: Legal
  - Description: `TermsOfServicePage.vue` follows the identical pattern to the Privacy Policy page (placeholder markdown + explicit placeholder banner).
  - Why it matters: Terms of Service govern the actual contractual relationship with paying customers (refund policy, acceptable use, liability limitations) — launching with placeholder terms leaves the business genuinely unprotected.
  - Current implementation: Placeholder, explicitly flagged.
  - Recommended implementation: Real terms covering subscription billing terms (trial, cancellation, refund policy matching the actual `cancelSubscription`/Stripe behavior already implemented), acceptable use for uploaded content, and AI-generated-content disclaimers.
  - Estimated complexity: N/A (legal content)
  - Estimated time: Depends on legal review turnaround
  - Files affected: `client/src/content/legal/terms.md` (or equivalent), `client/src/pages/TermsOfServicePage.vue`
  - Dependencies: Legal counsel (recommended)
  - Status: Unchecked

- [x] **Add a cookie consent mechanism**
  - Priority: High
  - Category: Legal
  - Description: The app sets cookies (the `refresh_token` httpOnly cookie, the `csrf_token` cookie, the OAuth state cookie) and uses `localStorage` for theme/locale preferences — no cookie consent banner was found on any sampled page.
  - Why it matters: EU (and increasingly other jurisdictions') visitors are owed a consent mechanism for non-strictly-necessary cookies/storage at minimum; even the strictly-necessary ones (auth cookies) generally warrant disclosure.
  - Current implementation: No consent banner found.
  - Recommended implementation: A lightweight cookie-consent banner (e.g. `vanilla-cookieconsent` or a small custom component) on first visit, distinguishing strictly-necessary (auth/CSRF — always on) from any future non-essential tracking (analytics, if added).
  - Estimated complexity: Small–Medium
  - Estimated time: 1 day
  - Files affected: `client/src/App.vue`, new consent component
  - Dependencies: None
  - Status: **Completed 2026-07-24 — added `client/src/components/ui/CookieConsent.vue`, a small custom component (no new dependency — the CSP audit above already confirmed there's no analytics/tracking cookie in this app today, only strictly-necessary auth/CSRF/OAuth-state cookies plus first-party theme/locale `localStorage`, so this is a one-time disclosure notice, not a granular per-category opt-in/opt-out toggle; the component's own comment flags that it needs to become a real preference center if a non-essential cookie is ever added). Mounted once in `App.vue` outside the landing/admin/app-shell layout switch so it renders on every route. Persists acknowledgement via a `localStorage` flag, same pattern as `stores/theme.js`/`stores/locale.js`. Deliberately starts `ref(false)` and only checks `localStorage` inside `onMounted` (never during setup) — the same SSR-safety pattern those two stores use — since `client/scripts/prerender.mjs` runs this component server-side with no `localStorage` global available; verified by running a full `npm run build` (prerender pass) after adding it with no crash. Added `cookieConsent.*` keys to both `en.js`/`mk.js`. Verified live in the Browser pane: banner shows on first visit, "Got it" dismisses it and writes the flag, and a full page reload after that stays dismissed.**

- [x] **Document GDPR compliance posture and sub-processor list**
  - Priority: High
  - Category: Legal
  - Description: The app already has a reasonably strong technical GDPR foundation — `GET /auth/export-data` (right to access/portability) and the 30-day soft-delete account-deletion flow (right to erasure) both exist — but there is no formal documentation of this posture or a published sub-processor list.
  - Why it matters: European (and other) business customers evaluating this SaaS will reasonably ask for both; having the technical capability without the documentation to back it up is a sales/trust friction point, and the underlying engineering work is mostly already done.
  - Current implementation: Strong technical foundation, no formal documentation.
  - Recommended implementation: A GDPR compliance page/document listing data collected, legal basis, retention periods, and every third-party sub-processor (Stripe, OpenRouter, Resend, MongoDB Atlas, and any hosting provider) with links to their own compliance statements.
  - Estimated complexity: Small (documentation) 
  - Estimated time: 1 day
  - Files affected: New `client/src/content/legal/gdpr.md` or equivalent, `client/src/pages/PrivacyPolicyPage.vue`
  - Dependencies: The real Privacy Policy content (write together)
  - Status: **Completed 2026-07-24 (as internal documentation, not published legal copy) — added [`docs/gdpr-compliance.md`](../docs/gdpr-compliance.md), built by reading every Mongoose model in `server/src/models/` directly rather than guessing: a data-category/legal-basis table, a retention table (including honestly flagging the two real gaps — unbounded `ErrorLog`/`AiUsage` retention — rather than glossing over them), the sub-processor list (Stripe, OpenRouter, Resend, MongoDB, and an explicit "hosting provider: not yet decided" line matching this repo's actual deployment-config-free state), a data-subject-rights table distinguishing what's self-serve today (export, erasure, profile rectification) from what isn't (restrict/object), and an explicit "international transfers: not yet confirmed" open item since OpenRouter's downstream model provider/region isn't pinned anywhere in the codebase. The document opens with an explicit "not reviewed legal copy, not the Privacy Policy itself" disclaimer — deliberately not wired into `PrivacyPolicyPage.vue`, since that page's real content is still the separate Critical/Legal task pending actual legal counsel review, and publishing this technical document as-is in its place would misrepresent an engineering-authored draft as reviewed legal text.**

- [x] **Document data-retention policy for every collection**
  - Priority: Medium
  - Category: Legal
  - Description: Retention is inconsistent and undocumented across collections — `User` has an explicit 30-day deletion window; `ErrorLog`/`AiUsage` have no retention limit at all (see Database category); `QuizAttempt`/`FlashcardReview`/`AiUsage` currently outlive their parent `StudyPackage` on deletion (see cascade-delete task).
  - Why it matters: A coherent, documented retention policy is both a GDPR expectation and a practical prerequisite for the TTL/archival work already recommended in the Database category.
  - Current implementation: Ad hoc, inconsistent across collections.
  - Recommended implementation: Define an explicit retention period per collection (as part of the same effort as the Database category's TTL-index task) and publish it as part of the privacy policy.
  - Estimated complexity: Small
  - Estimated time: 1 day (decision + documentation) + implementation time already scoped in Database category
  - Files affected: New documentation, `server/src/models/*`
  - Dependencies: Database category's TTL/archival task
  - Status: **Completed 2026-07-24 — extended [`docs/gdpr-compliance.md`](../docs/gdpr-compliance.md)'s retention table (written earlier this session) to cover every model in `server/src/models/`, not just the ones already touched by other tasks: `DailyActivity`, `SupportTicket`/`ContactMessage`, `AdminActionLog`, `Invoice`, and refresh-token sessions, alongside the existing `User`/`StudyPackage`/`ErrorLog`/`AiUsage`/`ProcessedWebhookEvent` rows (the `ErrorLog` row also updated to reflect its new 90-day TTL from this same batch of work). Writing this table surfaced a real, previously-untracked gap: `SupportTicket`/`ContactMessage` records are not covered by the account-deletion flow at all, so a deleted account's support history is retained indefinitely under that now-deleted identity — added as a new task below rather than silently left out of a document specifically about retention.**

- [x] **[Newly discovered 2026-07-24] Decide and implement a retention policy for SupportTicket/ContactMessage after account deletion**
  - Priority: Medium
  - Category: Legal
  - Description: `services/auth/deletion.js`'s account-deletion flow does not touch `SupportTicket` or `ContactMessage` records — found while writing the full per-collection retention table in `docs/gdpr-compliance.md`. A deleted account's past support tickets and contact-form submissions are retained indefinitely, still referencing that user's identity.
  - Why it matters: This is a genuine gap against the "right to erasure" posture the rest of the account-deletion flow already correctly implements — `User`, `StudyPackage`, and their child records all get cleaned up; support history silently doesn't.
  - Current implementation: No cleanup or anonymization of `SupportTicket`/`ContactMessage` on account deletion.
  - Recommended implementation: A decision, not just code — options are (a) hard-delete alongside the account (loses legitimate support-history value for the business), (b) anonymize (strip the user reference/PII, keep the ticket content for support-quality analysis), or (c) retain as-is with a defined retention window (e.g. 2 years) documented and applied via a TTL index. Whichever is chosen, implement it in the same purge flow `purgeExpiredDeletions()` already runs.
  - Estimated complexity: Small–Medium
  - Estimated time: 4–6 hours once the retention decision itself is made
  - Files affected: `server/src/services/auth/deletion.js`, `server/src/models/SupportTicket.js`, `server/src/models/ContactMessage.js`, `docs/gdpr-compliance.md`
  - Dependencies: A product/legal decision on which of the three options above to take
  - Status: **Completed 2026-07-24 — decided and implemented option (b)+(c) combined, which turned out to be more correct than any single option on its own.** First checked whether `ContactMessage` actually has the link my own task description assumed — it doesn't: it has no `owner` field at all (an unauthenticated public form; not structurally tied to an account regardless of whether the sender happens to be a registered user), so only `SupportTicket` needed the account-deletion-time fix. Decision: (b) anonymize immediately at purge time — `purgeExpiredDeletions()` now runs `SupportTicket.updateMany({owner: user._id}, {$unset: {owner: ""}})` alongside the existing `StudyPackage` cascade-delete, severing the identity link the moment the account itself is purged (ticket *content* is deliberately kept, not deleted — it has real support-history value the way `StudyPackage` doesn't) — plus (c) a 2-year TTL index on both `SupportTicket` and `ContactMessage` as the separate, slower bound on the content itself regardless of whether an account was ever deleted. Fixed a small resulting UI gap: `AdminSupportPage.vue` rendered `ticket.owner?.name` for an owner-less ticket as a blank `" ()"` — added a `t("admin.support.deletedAccount")` fallback label instead. New `server/src/services/auth/deletion.test.js` (3 tests): the owner link is severed without deleting the ticket, `StudyPackage`'s existing cascade-delete is unaffected, and another (non-purged) user's tickets are left untouched. Updated `docs/gdpr-compliance.md`'s retention table and its "honest gap" callout to reflect the fix. Full suite: 169/169 passing.**

---

## Nice to Have

Everything below would make the product feel more premium and complete, without being launch-blocking.

- [ ] **Export a completed study package to PDF or Anki-compatible flashcard format** — a natural extension of the existing `useExport.js` composable; Priority: Low; Complexity: Medium; ~2 days; Files: `client/src/composables/useExport.js`.
- [ ] **Add a public API status page** (Statuspage.io/Instatus embed) for incident communication, especially relevant given the AI pipeline's dependency on an upstream provider that can itself have outages; Priority: Low; Complexity: Small; ~1 day.
- [ ] **Add an in-app "what's new" changelog**, given the visible pace of feature shipping already evident in commit history; Priority: Low; Complexity: Small; ~1 day.
- [ ] **Surface referral performance to the referring user** (redemptions, a simple "3 friends joined with your code" stat) beyond the raw `referralRedemptions` counter already stored; Priority: Low; Complexity: Small; ~4–6 hours; Files: `client/src/pages/SettingsPage.vue`, `server/src/routes/referrals.js`.
- [ ] **Add a "regenerate whole package" option** distinct from per-section regeneration, for a fresh take on an already-completed package without duplicating it; Priority: Low; Complexity: Medium; ~1–2 days; Files: `client/src/pages/StudyPackagePage.vue`, `server/src/routes/packages.js`.
- [ ] **Add multi-currency pricing display** (Stripe already supports it; the app currently appears USD-only per `constants/pricing.js`); Priority: Low; Complexity: Medium; ~2 days.
- [ ] **Add a public API status/metrics badge on the marketing site** showing real uptime, reinforcing trust; Priority: Low; Complexity: Small; ~1 day.
- [ ] **Add team/organization accounts** (shared billing, seats, shared package visibility) — a genuinely larger feature, not a small add-on, but the natural next tier above the current single-user model; Priority: Low; Complexity: Large; ~2+ weeks.
- [ ] **Add a "study together" / shared package view** (read-only share link for a completed package) — a plausible viral/growth loop given the product's natural shareability (a student sharing a great study guide with classmates); Priority: Low; Complexity: Medium; ~2–3 days.

---

# Production Readiness Score

| Dimension | Score |
|---|---|
| Architecture | 8.5/10 |
| Backend | 8.5/10 |
| Frontend | 7/10 |
| Security | 6/10 |
| Performance | 6.5/10 |
| AI Pipeline | 8.5/10 |
| UX | 7/10 |
| Code Quality | 8.5/10 |
| Scalability | 5.5/10 |
| Maintainability | 7.5/10 |
| Testing | 0.5/10 |
| Deployment | 2/10 |
| **Overall** | **6.1/10** |

The gap between "Overall" and the strongest individual dimensions (Architecture, Backend, AI Pipeline, Code Quality — all 8.5/10) is deliberate: this score is pulled down hard by Testing (0.5) and Deployment (2) specifically because those two are launch-blocking regardless of how good everything else is. A well-architected app with zero tests and no deployment pipeline is not a production-ready app, no matter how clean its code is underneath.

---

# Launch Checklist

Everything that must be completed before this application can safely accept real paying customers.

- [ ] Rotate the Gemini API key and MongoDB Atlas credentials found in git history; confirm neither is still live anywhere.
- [ ] Rewrite git history (`git filter-repo`) to purge the leaked `.env`; force-push; every collaborator re-clones.
- [ ] Generate and deploy real, distinct `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` values.
- [ ] Register the production Stripe webhook endpoint and set `STRIPE_WEBHOOK_SECRET`.
- [ ] Swap Stripe test-mode keys and price IDs for live-mode equivalents.
- [ ] Enable Stripe Tax if selling to customers outside a single tax jurisdiction.
- [ ] Introduce `DEBUG_AUTH_LINKS` (default false); decouple all cookie-security flags from `NODE_ENV`; hard-fail startup on misconfiguration.
- [ ] Create `server/.env.example`.
- [ ] Set `NODE_ENV=production` explicitly in the deployment's process manager/container config.
- [ ] Set `CLIENT_ORIGIN` explicitly for production CORS.
- [ ] Set `VITE_SITE_URL` to the real production domain before the client build.
- [ ] Verify SPF/DKIM/DMARC records for the transactional-email sending domain.
- [ ] Replace placeholder Privacy Policy and Terms of Service content with real, reviewed legal copy.
- [ ] Add a cookie consent mechanism.
- [ ] Stand up CI (lint + test) and Dockerfiles for both apps.
- [ ] Add a baseline test suite: auth lifecycle, billing webhooks, ownership scoping, package-limit logic at minimum.
- [ ] Add the `StudyPackage {owner, createdAt}` compound index.
- [ ] Add cascade-delete (or scheduled cleanup) for orphaned `QuizAttempt`/`FlashcardReview`/`AiUsage` records.
- [ ] Add Stripe webhook idempotency (`event.id` dedup).
- [ ] Run `npm audit fix` in both `client` and `server`; confirm zero remaining advisories.
- [ ] Add a global upload-byte concurrency gate ahead of multer.
- [ ] Add HTTP response compression middleware.
- [ ] Explicitly configure and test the Content-Security-Policy.
- [ ] Add external error tracking (Sentry) and external uptime monitoring.
- [ ] Strengthen `/api/health` to check real Mongo connectivity.
- [ ] Add graceful shutdown (`SIGTERM`) handling.
- [ ] Run a real accessibility audit (axe/Lighthouse) against the rendered app; fix the ARIA/focus-trap gaps identified.
- [ ] Confirm mobile/tablet rendering of `StudyPackagePage.vue` with a real generated package.
- [ ] Decide and document a database backup strategy; test an actual restore at least once.
- [ ] Confirm production Mongo connection pool sizing is appropriate for expected load.
- [ ] Verify the Enterprise "Contact Sales" path is discoverable on the pricing page.
- [ ] Confirm the blog has real content (or remove it from the sitemap) before launch.
- [ ] Correct the stale payment/email claims in `README.md`.
- [ ] Publish a GDPR/sub-processor disclosure alongside the real Privacy Policy.
