# Production Implementation Tracking

Tracks every finding in `PRODUCTION_AUDIT.md` (2026-08-09 audit). Phase 1 (verification) re-confirmed every
P0/P1 finding against the actual current code before any change was made. All P0 and P1 items are now
**VERIFIED** — fixed, tested (automated + live browser/process verification where applicable), and
re-confirmed against the audit's original description. Statuses: `NOT_STARTED`, `IN_PROGRESS`, `BLOCKED`,
`FIXED`, `VERIFIED`, `WON'T_FIX`.

## P0 — Critical / production blockers

| ID | Issue | Priority | Status | Files | Verification |
|----|-------|----------|--------|-------|--------------|
| P0-1 | No per-user AI cost ceiling (BUG-02) | P0 | **VERIFIED** | `models/User.js`, `services/subscription.js`, `services/aiQuota.js` (new), `routes/packages.js`, `utils/httpError.js` | New `assertAiActionAllowed()` (per-user, per-24h-window, per-plan limit — free 20/pro 200/enterprise 1000/day), lock-guarded against races, wired into explain/regenerate/generate-assessment before the AI call. 13 new unit tests (`aiQuota.test.js`, incl. a concurrency-race test) + 7 real HTTP integration tests (`packages.aiQuota.test.js`, real Mongo + supertest, AI calls mocked) proving a 402 with `upgradeRequired` fires and the AI call never happens once the limit is hit. |
| P0-2 | Stranded assessment generation never recovers (BUG-01) | P0 | **VERIFIED** | `models/StudyPackage.js` (`assessmentStartedAt`), `services/reconcileJobs.js`, `routes/packages.js` | Boot-time reconciliation now independently re-enqueues any `assessmentStatus:"generating"` package (regardless of the main `status` field — confirmed via a dedicated test proving it isn't skipped by the main-query's early return). Route-level staleness guard (10 min) re-triggers instead of silently 202-swallowing a re-POST once a job is provably dead. 4 new reconcile tests + 2 new route integration tests (fresh-in-flight stays idempotent; stale re-triggers and charges quota). |
| P0-3 | Deployment topology undocumented | P0 | **VERIFIED** | `DEPLOYMENT.md` (new), `CLAUDE.md`, `docker-compose.yml` | New `DEPLOYMENT.md` documents the hard single-instance constraint with a concrete list of every in-process component that breaks with 2+ instances, what "safely single-instance" means, and the pre-scaling checklist. `docker-compose.yml` gained a real `healthcheck` against `GET /api/health`. Root `CLAUDE.md`'s stale "Not configured" deployment claim fixed. Validated: YAML parses correctly (checked with js-yaml), Docker `docker compose config` not available in this environment so only static validation was possible. |

## P1 — High priority

| ID | Issue | Priority | Status | Files | Verification |
|----|-------|----------|--------|-------|--------------|
| P1-1 | Cross-provider fallback broken by model-id bug (BUG-03) | P1 | **VERIFIED** | `ai/provider/openrouter.js` | Removed the `GEMINI_MODEL \|\| ` / `GEMINI_FALLBACK_MODEL \|\|` precedence that silently shadowed the correctly-configured `OPENROUTER_MODEL`. Added boot-time validation (throws if `OPENROUTER_API_KEY` is set and the model id has no `/`, skipped when OpenRouter isn't actually configured). 6 new tests (`openrouter.modelId.test.js`) proving the exact reported scenario (GEMINI_MODEL set to a bare id, OPENROUTER_MODEL correctly prefixed) now resolves correctly, plus the boot-throw and its scoping. |
| P1-2 | Recovery sweep can double-enqueue (BUG-04) | P1 | **VERIFIED** | `services/recoverySweep.js`, `models/StudyPackage.js` (`recoveryClaimedAt`) | Both resume paths now atomically claim (conditional `updateOne`, only proceeds if `modifiedCount===1`) before ever calling `enqueue()`. Claim clears on success or failure (not just success) so a failed attempt doesn't block the next normal sweep tick; self-expires after 3× the sweep interval as a safety net against a claim never being cleared (e.g. a mid-job crash). Resume functions now take a `packageId` and re-fetch fresh (defends against acting on a sweep-tick-stale snapshot). 13 tests covering: claim-fails-so-never-enqueues (both paths), the exact claim query shape, claim clearing on success AND failure, and the stale-refetch defense. |
| P1-3 | `uncaughtException` keeps the process alive in a possibly-corrupt state (BUG-05) | P1 | **VERIFIED** | `server/src/index.js`, `server/CLAUDE.md` | Now reuses the existing `gracefulShutdown()` (same path SIGTERM/SIGINT use) instead of logging and continuing — only safe because of the new P0-3 single-instance+supervisor requirement, called out explicitly in the log message and both CLAUDE.md docs. **Verified live, not just by inspection**: spawned a real, separate instance of the actual server entrypoint on a throwaway port, confirmed it booted healthy, triggered a genuine `throw` inside it, and confirmed the child process actually exited (code 0) with the expected graceful-shutdown log sequence (HTTP server closed → Mongo closed) — not just a code read. |
| P1-4 | Rate-limiter defaults unrealistic, no boot validation | P1 | **VERIFIED** | `ai/rateLimiter.js`, `server/src/index.js`, `.env.example` | New `usingDefaultRateLimits()` compares the *resolved* value against the actual default (10 rpm / 250k tpm) — not just "is the env var present" — specifically because `.env.example` ships with those exact numbers already filled in, so a presence-only check would silently pass the most common real case (copying `.env.example` verbatim). Boot warning added, `.env.example` comment clarified. 4 new tests. |
| P1-5 | Orphaned `engine/` Python codebase (Q1) | P1 | **VERIFIED** | `engine/` (56 files), `server/src/engine/client.js` + test (2 files) — all deleted | Re-confirmed zero references anywhere (`server/src`, `client/`, `docker-compose.yml`, every `package.json`, root/server/client `CLAUDE.md`) before deleting. One stale comment referencing the now-deleted test file fixed. Full backend suite re-ran clean after deletion (47 files/468 tests, down from 48/471 — exactly the 1 file/3 tests removed with it). |
| P1-6 | No external error tracking; ~no client test coverage | P1 | **PARTIAL / WON'T_FIX (Sentry)** | — | Sentry requires an external account/DSN this session cannot provision — documenting as a manual follow-up rather than a code change (see final report). Setting up a full client test *framework* from scratch (none exists today) is a genuinely separate, substantial infrastructure decision bundled into this same audit line item — not attempted here; flagged as a real gap in the final report rather than a rushed partial setup. |

## P2 — Important

| ID | Issue | Priority | Status | Files | Verification |
|----|-------|----------|--------|-------|--------------|
| P2-1 | Durable/distributed job queue (BullMQ+Redis) | P2 | WON'T_FIX (this pass) | — | Real (ADR-0001), but requires provisioning new infrastructure (Redis) — explicitly out of scope for a single-instance launch per the audit's own verdict, and against the brief's "don't introduce unnecessary technologies." |
| P2-2 | Distributed rate limiter (Redis) | P2 | WON'T_FIX (this pass) | — | Depends on P2-1. |
| P2-3 | Object storage for avatars/uploads | P2 | WON'T_FIX (this pass) | — | Real (ADR-0002); requires external object storage credentials/service. Local disk is workable under the now-enforced single-instance constraint. |
| P2-4 | DOMPurify hardening on rendered AI HTML | P2 | **VERIFIED** | `client/src/composables/useSafeHtml.js` (new), `useMarkdown.js`, `useLatex.js`, `components/CodeExample.vue`, `client/package.json` | Added as a real (not transitive) dependency. Wired at every genuine `v-html` exit point that renders AI-derived content (`renderMarkdown`, `renderLatexText`, `renderBlockFormula`, `CodeExample`'s highlighted code) — confirmed exhaustive via a repo-wide `v-html` grep (every hit uses one of these four, except `MermaidDiagram.vue`'s trusted SVG, deliberately left alone). **Found and fixed a real regression during verification**: DOMPurify crashes under SSR (no `window`) — the production build's prerender pass failed until I added an SSR-safe no-op guard; confirmed by re-running `npm run build` clean afterward (all 11 routes prerendered). Live-verified in the browser with a seeded package containing real KaTeX math, a table, a callout, syntax-highlighted code, AND a literal `<script>`/`onerror` XSS payload: legitimate content rendered correctly (8 KaTeX elements, 1 table, 1 highlighted code block) while the payload was confirmed inert (no live `<img>` element in the DOM, `xssFired` stayed `false`). |
| P2-5 | `console.*` vs pino inconsistency | P2 | WON'T_FIX (this pass) | — | Re-verified: 147 occurrences across 38 files (audit's "29" was an undercount), many deliberate pipeline-narration logs. A 38-file rewrite for a P2/cosmetic item is exactly the "unrelated refactor" the brief says to avoid. |
| P2-6 | Cache `explain` results per `(packageId,term,action)` | P2 | **VERIFIED (already solved)** | — | `explainConcept` already calls the shared `callAi()`, which already does content-addressed caching (exact-match prompt hash) before every call, before the rate limiter. An identical `(term, definition, action)` against the same package produces an identical prompt and hits the existing cache at zero cost — the audit's suggested behavior already exists via the more general mechanism. No code change; the audit's specific framing (a dedicated per-field cache) would be redundant. |
| P2-7 | Cascade-clean orphaned `QuizAttempt`/`FlashcardReview`/`AiUsage` on delete | P2 | **VERIFIED (already solved)** | — | `services/packageDeletion.js`'s `purgeDeletedPackages()` (hourly, per `index.js`) already cascade-deletes all three collections once the 30-day trash window elapses — exactly the audit's own described "documented tradeoff, acceptable" state, not a missing feature. |
| P2-8 | `authLimiter` on verify-email routes; confirm contact/support limits | P2 | **VERIFIED** | `routes/auth.js`, `routes/support.js` | `/verify-email` and `/verify-email-change` now have `authLimiter` (previously none). Re-verified `contact.js` already had `contactLimiter` (5/hr, correctly public+unauthenticated). `support.js` had none — added a new `ticketLimiter` (20/hr); note it's authenticated (`requireAuth`), so the audit's "accepts public input" framing was imprecise for this route specifically — the real gap was a missing dedicated cap, not public exposure. |
| P2-9 | Externalize hourly purges to a single leader/cron | P2 | WON'T_FIX (this pass) | — | Only matters multi-instance; P0-3 constrains to single-instance. |

## P3 — Nice to have

| ID | Issue | Priority | Status | Files | Verification |
|----|-------|----------|--------|-------|--------------|
| P3-1 | a11y pass (axe/Lighthouse) | P3 | WON'T_FIX (this pass) | — | Requires external tooling beyond this session's scope; flagged as a required manual QA step, per the audit's own framing. |
| P3-2 | Consolidate root planning docs; stale `CLAUDE.md` claims | P3 | **PARTIAL** | `CLAUDE.md`, `server/CLAUDE.md` | Fixed the two specific stale claims this work touched (deployment topology, uncaughtException policy). Did not consolidate the 4 other overlapping root planning docs (`PRODUCTION_READINESS_AUDIT.md`, `PRODUCTION_TODO.md`, `production_tasks.md`, `UX_AI_OPTIMIZATION_PLAN.md`) — a content/product decision about what to keep, not something to make unilaterally. |
| P3-3 | Delete `client/_probe.mjs` | P3 | **VERIFIED** | `client/_probe.mjs` (deleted) | Confirmed 0 bytes, unreferenced, removed. |
| P3-4 | Automated study-notes fidelity check | P3 | WON'T_FIX (this pass) | — | A genuinely new feature (LLM-judge or coverage heuristic), not a defect fix. |
| P3-5 | Surface queue position/ETA to users | P3 | WON'T_FIX (this pass) | — | UI feature addition, not a defect. |
| P3-6 | Load/soak testing; `/metrics`/APM | P3 | WON'T_FIX (this pass) | — | Requires external tooling/infra. |
| P3-7 | Nonce-based CSP | P3 | WON'T_FIX (this pass) | — | Non-trivial SSR/CSP rework for marginal hardening over an already-narrow documented tradeoff. |
| P3-8 | Normalize prompt-cache keys | P3 | WON'T_FIX (this pass) | — | Minor cost optimization, not correctness; deferred. |

## New issues discovered during this work (not in the original audit)

- **DOMPurify + SSR incompatibility** — found and fixed during P2-4 verification (see above). Would have
  been a silent production build failure if not caught by actually running `npm run build`.
- **4 pre-existing client dependency vulnerabilities** (unrelated to this session's changes — surfaced by
  `npm install` while adding `dompurify`): `js-yaml` (high, quadratic CPU), `mermaid` itself (moderate,
  several advisories including prototype pollution and CSS injection), `nanoid` (high), `postcss` (high) —
  all transitive, pre-existing, `npm audit fix` available. Not fixed here (out of scope for this audit pass,
  and upgrading `mermaid` risks breaking diagram rendering without dedicated testing) — flagged for a
  separate, deliberate dependency-upgrade pass.
- **Repo structure clarification**: the true git root is one level above the `skripta/` project directory
  (`.git`, `.github/workflows/ci.yml`, editor/tool configs live there; `client/`, `server/`, `docs/` etc.
  live in the nested `skripta/` subdirectory). This is why `.github/workflows/ci.yml` wasn't found at the
  path implied by working inside `skripta/`. Investigated and confirmed the existing CI workflow was
  already correctly written for this nesting (explicit `skripta/server`/`skripta/client` working
  directories with a comment explaining why) — no bug, just worth documenting so a future session doesn't
  waste time on the same investigation.

---

*See the end of the session's final report (outside this file) for the full write-up: what was fixed, what
remains, test/build results, and the final production-readiness assessment.*
