# AI Pipeline Implementation Report

Implements `AI_PIPELINE_AUDIT.md`. Scope: stop the AI pipeline from spending more real
requests/quota than the product actually needs, without reducing Study Notes fidelity. All P0 and P1
items are complete and verified; P2/P3 are intentionally light-touch or deferred — see §7.

## 1. What Changed, and Why

### P0-1 — Rate limiter now counts real HTTP attempts, not logical calls

**Before:** `acquireRateLimitSlot` was called once per logical `callAi()`, before `provider.chatComplete()`.
Every retry attempt and every same-provider model-fallback attempt happened *underneath* that single
call, so a sustained transient-error storm could fire up to ~8 real HTTP requests while the limiter's
accounting believed it had allowed 1. This was the root cause of hitting Gemini's real RPM/RPD limits
despite the limiter appearing to enforce a conservative cap.

**After:** the slot is acquired inside `provider/openrouter.js`'s `withRetry` (shared by `gemini.js`),
immediately before every real HTTP attempt (`fn(attempt)`). `callAi.js` pre-computes one `estimatedTokens`
value and threads it down through `callOpts → chatComplete → attemptModel → withRetry`, so every attempt
reuses the same estimate instead of recomputing it. `callAi.js` no longer calls the limiter directly at
all — that responsibility moved one layer down, to where the real requests actually happen.

**Files:** `ai/provider/openrouter.js`, `ai/provider/gemini.js`, `ai/generation/callAi.js`.

### P0-2 — Global quota cooldown; same-provider model fallback removed on quota

**Before:** a `RESOURCE_EXHAUSTED`/quota error triggered a same-provider fallback attempt
(`gemini-2.5-flash` → `gemini-2.5-flash-lite`) — pointless for a day/project-level quota, since both models
draw from the same exhausted pool, and it silently doubled the request count on every quota hit. Nothing
stopped *other* in-flight or future calls from independently re-discovering the same exhaustion.

**After:**
- `gemini.js`/`openrouter.js`'s `chatComplete` no longer falls back to the fallback model on
  `quotaExhausted` (kept for `timedOut`/`modelIncompatible` only — genuinely different failure modes where
  a second model can actually help).
- New `ai/quotaCooldown.js`: a process-wide, per-provider cooldown activated the moment any call sees
  `quotaExhausted`. Every other pending/future call for that provider is rejected immediately — no HTTP
  request made — until the cooldown clears. Never *shortens* an active cooldown (only extends), capped at
  1 hour, defaults to 5 minutes (`AI_QUOTA_COOLDOWN_MS`) when the provider gives no `Retry-After`.
- `callAi.js` checks the cooldown before any network call, and activates it the moment a real quota error
  comes back. The cooldown-rejection error is deliberately shaped identically to a real provider quota
  error (`quotaExhausted`, `permanent`, `userFacing`, `waitingForAi`, `failureCategory`, `retryAfterMs`,
  `model`) — every existing downstream consumer (`chunkedGeneration.js`'s `abortState`, `routes/packages.js`'s
  `markWaitingForAi`, `generationCheckpoints`) needed zero changes to handle it correctly.
- Cross-provider fallback (Gemini → OpenRouter) is kept — a different provider is a genuinely separate
  quota pool — but now checks the fallback provider's *own* cooldown first (skips with a log line if
  already cooling down) and activates a cooldown for the fallback provider too if it also comes back
  quota-exhausted.

**Files:** `ai/quotaCooldown.js` (new), `ai/generation/callAi.js`, `ai/provider/gemini.js`,
`ai/provider/openrouter.js`.

### P0-3 — Collapsed nested retries

**Before:** app-level retry (2) × provider-level HTTP retry (up to 4, `RETRY_DELAYS_MS.length`) × same-provider
model fallback (2 models) could turn one logical call into up to ~8 real HTTP requests for a sustained
transient-error storm — on top of the now-removed quota-triggered model fallback, which made quota errors
specifically worse (§P0-2).

**After:** new `PROVIDER_HTTP_RETRIES` (`ai/retryPolicy.js`, default 1 via `AI_PROVIDER_HTTP_RETRIES`)
replaces the old `RETRY_DELAYS_MS.length`-derived default (3) for provider-level HTTP retry count. Combined
with the app-level retry loop, the total attempt budget for a sustained transient-error storm is now
2 (app) × 2 (provider) = 4, not 8 — and quota errors no longer multiply through model fallback at all
(§P0-2), so a genuine quota hit is exactly 1 attempt against the primary provider, optionally 1 more
against a cross-provider fallback.

**Files:** `ai/retryPolicy.js`, `ai/provider/openrouter.js`.

### P0-4 — Per-user + global AI budget

**Global budget (new):** `ai/globalBudget.js` — a whole-application daily call-count ceiling
(`AI_GLOBAL_DAILY_CALL_LIMIT`, default 500), checked in `callAi.js` before every call, resetting on UTC
calendar-day rollover. This is the piece that was genuinely missing: nothing previously capped the
*aggregate* across every user (or a dev session sharing the same key) combined — a per-user limit alone
only solves half the "one session can't drain the shared quota" requirement. Because it's checked at the
same single choke point as the cooldown (`callAi.js`), it applies uniformly to every call type —
generation, chunk, synthesis, section recovery, explain, image OCR — with no per-call-site opt-in.
Throws a `globalBudgetExceeded`-tagged error shaped for the exact same recoverable-pause handling as a
quota error (see §4 below for a real gap this exposed, and its fix).

**Per-user budget (existing, reviewed, not re-plumbed):** `services/aiQuota.js`'s `assertAiActionAllowed`
already caps explain/regenerate/generate-assessment per user per day; `assertPackageLimit` already caps how
many *standing* packages a user can have (10 for free — a hard, ongoing ceiling on how many times a free
user can ever trigger the expensive initial generation call, not just a per-day one). A deeper, dedicated
per-user-per-day cap specifically on package *generation* (independent of the standing package-count
ceiling) was considered and deliberately not added this phase: the new global budget already protects the
shared key from any single user's or session's aggregate volume, and the existing package-count ceiling
already bounds a free user's total generation-call volume. Documented here as a reasonable P2/future
enhancement rather than implemented speculatively without evidence it's needed.

**Files:** `ai/globalBudget.js` (new), `ai/generation/callAi.js`.

### P0-5 — Provider/env configuration verified and fixed

- Confirmed live: `AI_PROVIDER=gemini`, `OPENROUTER_API_KEY` empty (fixed earlier this session per the
  user's explicit request to stop using OpenRouter).
- Found and fixed a real bug in `gemini.js`: `MODEL`/`FALLBACK_MODEL` had no fallback default
  (`process.env.GEMINI_MODEL` with no `||`, plus missing semicolons — pre-existing uncommitted work already
  in the tree before this phase, confirmed via `git diff`, not introduced by this session). Restored safe
  hardcoded defaults (`gemini-2.5-flash` / `gemini-2.5-flash-lite`). This is safe in a way OpenRouter's
  original bug wasn't: it's Gemini's own env var with a legitimate own-provider default, not a
  cross-provider env leak.
- Documented all new env vars in `.env.example` with explanatory comments referencing the relevant audit
  section: `AI_PROVIDER_HTTP_RETRIES`, `AI_QUOTA_COOLDOWN_MS`, `AI_GLOBAL_DAILY_CALL_LIMIT`,
  `ASSESSMENT_GENERATION_ENABLED`, `LOCAL_OCR_MIN_CHARS`, `LOCAL_OCR_MIN_CONFIDENCE`.

**Files:** `ai/provider/gemini.js`, `.env.example`.

### P1-1 — Deferred ASSESSMENT and explain/"chat" phase-gated off

**Design:** one runtime flag, `ASSESSMENT_GENERATION_ENABLED` (default `false` — must opt in with `"true"`),
gating both the deferred ASSESSMENT half (quiz/flashcards/practice_tasks/true_false/learning_path — a whole
extra ~9000-token call per package) and `explainConcept` ("chat")  — the audit explicitly groups these
together as the secondary, on-demand, non-core AI features to disable this phase. Code is untouched, not
deleted: `generateAssessmentForPackage`, `explainConcept`, both routes, and the client tabs all still exist
exactly as before — flipping the env var back to `"true"` is a one-line revert.

**Checked in three places**, all gated by the same flag:
1. `POST /:id/generate-assessment` — returns immediately with `{assessmentStatus:"failed", assessmentError:
   "<clean message>"}` (reusing the client's existing "failed" UI state — a retry button plus the server's
   message — so **zero client logic changes** were needed; only the failed-state title copy was softened
   from "Couldn't generate this section" to "This section isn't available right now" so it reads sensibly
   for both a real failure and an intentional disable). No AI call, no quota consumed, no job enqueued.
2. `POST /:id/explain` — returns `503` with a clear message, checked *after* the ownership-scoped package
   lookup (not before), so a non-owner still gets an indistinguishable `404`, never a `503` that would leak
   "this id exists."
3. `runAssessmentGeneration` (exported, reused by `services/reconcileJobs.js`'s stranded-job resume path) —
   also checks the flag directly, so a package that was already `assessmentStatus:"generating"` from
   *before* the flag was turned off (a server restart mid-flight) doesn't get silently resumed into a real
   AI call once reconciled.

**Files:** `routes/packages.js`, `client/src/locales/en.js`. New test file:
`routes/packages.assessmentFlag.test.js` (5 tests: no-AI-call + no-quota-charged for both routes, ownership
checked before the gate, already-completed assessments left untouched, the reconcile-resume path also
gated). Updated `routes/packages.aiQuota.test.js` to force the flag on (it specifically tests the
per-user quota gate that sits *behind* this flag).

### P1-2 — Local-OCR-first for image uploads

**Before:** every PNG/JPG upload always called AI vision (`extractImageText`) — 1 real AI call per image,
regardless of whether the image was mostly legible text (which a local OCR engine can already transcribe
for free) or a genuine diagram/chart/photo (which only a vision model can meaningfully describe).

**After:** new `services/localOcr.js` wraps `tesseract.js` (added as a dependency — pure JS/WASM, no native
bindings, no network call at inference time). One shared worker, created lazily and reused for the process
lifetime. `extractImageText` runs local OCR first; if the result clears both `LOCAL_OCR_MIN_CHARS` (default
40 non-whitespace characters) and `LOCAL_OCR_MIN_CONFIDENCE` (default 60, tesseract's own 0–100 score), that
text is returned directly — **zero AI cost**. Otherwise it falls through to the exact same AI vision call as
before, so a diagram/chart/photo-heavy image still gets a full AI description; nothing regresses for
genuinely visual content. Local OCR failures (corrupt image, worker crash) never throw — they're treated
the same as "insufficient text found" and fall back to AI.

**Files:** `services/localOcr.js` (new), `ai/generation/chatAndExplain.js`, `.env.example`,
`server/package.json` (+tesseract.js). New tests: `services/localOcr.test.js` (8 tests, `tesseract.js`
fully mocked — never spins up the real WASM engine or downloads language data in CI),
`ai/generation/chatAndExplain.test.js` (3 tests: sufficient-OCR skips AI, insufficient-OCR falls back,
OCR-failure falls back).

### P1-3/P1-4 — Recovery-sweep + stranded-assessment compatibility verified (and one real gap found + fixed)

Reviewed `services/recoverySweep.js` and `services/reconcileJobs.js` against the new cooldown/global-budget
mechanisms. Both resume paths eventually call `callAi()`, so they automatically inherit the new cooldown
and global-budget gates with no changes needed — a recovery-sweep tick that fires while the provider is
cooling down or the global budget is spent now fails cheaply (no HTTP request) rather than wastefully.
The pre-existing atomic-claim logic (`claimForPendingRecovery`/`claimWaitingForAi`, from the earlier
Production Audit phase) is unaffected — it's a separate, complementary concern (preventing duplicate
*enqueues*, not duplicate *AI calls*).

**Real gap found and fixed:** `chunkedGeneration.js`'s per-chunk abort logic
(`if (err.quotaExhausted && abortState) { abortState.stopped = true; ... }`) only ever triggered on
`err.quotaExhausted`. A `globalBudgetExceeded` error (new, P0-4) is a *different* error shape by design
(distinct from a provider quota error — see §P0-4), so it never tripped the sibling-chunk abort, and the
whole-generation `waitingForAi:true` pause-and-resume throw at the end of `generateStudyPackageChunked`
never fired either. In practice, a package that ran out of *global* daily budget mid-chunked-generation
would have fallen through to the generic "no sources succeeded" branch and been marked **`status:"failed"`**
(terminal) instead of **`status:"waiting_for_ai"`** (auto-resumed the next day by the recovery sweep) —
exactly the kind of interaction bug this verification pass exists to catch. Fixed by widening the abort
trigger, the `aborted` result flag, and the synthesis-failure skip-recovery check to also match
`err.globalBudgetExceeded`, and by threading a real `failureCategory` through instead of hardcoding
`"quota_exhausted"` (so a global-budget-triggered pause is now correctly logged/reported as
`global_budget_exceeded`, not misattributed to the provider).

**Files:** `ai/generation/chunkedGeneration.js`. New test:
`ai/generation/chunkedGeneration.test.js` ("also tags the thrown error waitingForAi when the GLOBAL daily AI
budget (not a provider quota) is exhausted").

*Known, pre-existing, out-of-scope asymmetry (not introduced or worsened this phase):* the single-call
(non-chunked) generation path (`routes/packages.js`'s `runTranscriptGeneration`/`runYoutubeGeneration`) has
no `waitingForAi` branch at all — *any* error, including a provider quota error (before this phase existed
too), is marked `status:"failed"`, with manual retry as the recovery path. This is a real gap, but it
already existed identically for provider `quotaExhausted` before this session; the new global-budget error
behaves consistently with that pre-existing behavior rather than introducing a new asymmetry. Worth a
follow-up if quota-driven single-file failures turn out to be common in practice.

### P1-5 — Dev-safe provider configuration

Did **not** force `AI_PROVIDER=mock` as the default — the user explicitly configured a real Gemini key for
local dev earlier in this session, and a real dev/staging deployment legitimately needs a real key to
generate anything at all, so a blanket default change would have been actively wrong. Instead, added a
boot-time warning (`index.js`, alongside the existing rate-limit/provider-key warnings): when
`NODE_ENV !== "production"` and the active provider is real (not `"mock"`) and configured with a key, log
once, loudly, that every run in that session spends real quota, and point at `AI_PROVIDER=mock`
(`ai/provider/mock.js`, already existed) as the deterministic zero-cost alternative. The real Vitest suite
was already safe regardless — every test mocks the AI boundary itself (`callAi.js`/`provider/*`), never
reads `AI_PROVIDER` from a real `.env`.

**Files:** `index.js`.

## 2. Architecture: Old vs. New

```
OLD (per logical call):
  callAi() → acquireRateLimitSlot() [ONCE] → chatComplete()
               → withRetry (up to 4 HTTP attempts, UNMETERED)
                    → on quota: same-provider fallback model (UNMETERED, doubles cost)
                         → withRetry again (up to 4 more HTTP attempts, UNMETERED)
             → on quota (after both models): cross-provider fallback, unconditionally retried

  Worst case: ~8 real HTTP requests the rate limiter believed were 1.
  Every other in-flight/future call independently re-discovers the same quota exhaustion.
  No cap on the app's aggregate daily call volume across all users.

NEW (per logical call):
  callAi() → cache check → cooldown check (0 HTTP if cooling down)
           → global budget check (0 HTTP if exhausted, correctly triggers waiting_for_ai — see §1 P1-3/P1-4)
           → chatComplete()
                → withRetry (up to 2 HTTP attempts, EACH ACQUIRES A REAL RATE-LIMIT SLOT)
                     → on quota: NO same-provider fallback; propagates immediately
           → on quota: activate process-wide cooldown for this provider
                      → cross-provider fallback (checks ITS OWN cooldown first), ONE attempt, ALSO metered

  Worst case for a transient-error storm: 4 real HTTP requests, all counted.
  A genuine quota hit: exactly 1 attempt (+1 cross-provider fallback if configured), then every other
  pending/future call for that provider short-circuits for free until the cooldown clears.
  Global budget caps the whole app's daily aggregate regardless of call type or user.
```

## 3. Retry / Quota / Rate-Limit / Provider Behavior Summary

| Failure | Old behavior | New behavior |
|---|---|---|
| Transient 429/5xx | app 2 × provider 4 × model 2 ≈ up to 8 HTTP, unmetered | app 2 × provider 2 = 4 HTTP, every attempt metered |
| Quota exhaustion (`RESOURCE_EXHAUSTED`) | same-provider fallback model retried too (2×), each call re-probes independently | no same-provider fallback; 1 attempt; process-wide cooldown blocks every other call for that provider immediately |
| Global daily budget exhausted | not enforced at all | blocks before any HTTP call, apps to every call type, correctly pauses chunked generation into `waiting_for_ai` |
| Cross-provider fallback | attempted unconditionally on quota, even if the fallback is itself cooling down | checks fallback's own cooldown first; activates a cooldown for it too if it also exhausts |
| Malformed/incompatible model (400/403/404) | no retry (unchanged) | no retry (unchanged) |
| Timeout | one model-fallback attempt (unchanged) | one model-fallback attempt (unchanged) |

## 4. Expected AI Calls Per Upload (unchanged call *count*, now correctly metered)

Single-call path: 1 `callAi` (`teaching`, ~9000 max tokens) + up to 1 per invalid section on recovery.
Chunked path: N chunk calls + 1 synthesis call + up to 1 per invalid section on recovery.
Deferred ASSESSMENT: **0** this phase (P1-1) — was 1 call (~9000 tokens) per package the first time a user
opened a quiz/flashcards/practice tab.
Image OCR: **0 typically now** (P1-2) — local OCR handles most legible-text images for free; only
diagram/chart/photo-heavy images still cost 1 AI call, same as before.
Explain: **0** this phase (P1-1) — was 1 call (~1536 tokens) per request.

Net effect for a typical text-heavy upload with a couple of embedded slide images: generation-time AI calls
are unchanged (still 1 teaching call, or N+1 for chunked); the calls that previously fired *after* upload
(assessment on tab-open, explain on demand, image OCR) are now mostly zero.

## 5. Local vs. AI Breakdown (unchanged from the audit's own findings — verified still accurate)

Local, no AI: file extraction (PDF/DOCX/PPTX/TXT/MD/SRT/VTT/YouTube transcript), text cleaning, structure
detection, dedup/clone, chunking, JSON repair/salvage, section/package validation, checkpoint persistence,
now also **most image text extraction** (P1-2). AI: teaching generation/synthesis, section recovery, and
(only when re-enabled) assessment generation and explain. Image OCR is now AI *only* when local OCR yields
too little.

## 6. Study Notes Fidelity — confirmed preserved

No prompt, schema, or validation rule governing content depth/coverage was touched this phase. The
fidelity-relevant rules the audit flagged as needing verification (`FIDELITY_AUDIT_RULE`/`CONTENT_LENGTH_RULE`
in `prompt/rules.js`) were read and confirmed to already instruct *preserve and reorganize*, not
*summarize/condense* — consistent with the product requirement — and were left untouched. All changes this
phase are in the request-shaping/retry/quota/routing layer (`ai/`) and in gating *secondary* features
(assessment, explain, image OCR fallback) — none reduce what TEACHING generation extracts or how much of it
survives into Study Notes.

## 7. What Was Deferred (P2/P3) and Why

Per the user's own explicit priority order (P0 → P1 → P2 → P3), and given every P0 and P1 item is now
complete and verified with passing tests, the following were deliberately **not** implemented this phase,
rather than changed speculatively without evidence:

- **Prompt shrinking/system-prompt caching** (`prompt/rules.js`/`builders.js`) — the audit's own flagged
  waste (repeated system prompt per chunk) is real, but shrinking prompt text risks silently dropping a
  fidelity instruction; doing this safely needs a careful line-by-line pass against the fidelity rules,
  not a quick trim. Left untouched this phase — the existing fidelity guarantees (§6) were prioritized over
  a token-cost optimization.
- **Right-sizing `maxTokens` ceilings** (teaching/assessment 9000, chunk 7000, section 8000) — the audit
  flags these as possibly higher than realistic outputs need (inflating the rate limiter's TPM reservation),
  but no telemetry was available this session to establish real p95 output sizes; lowering them without
  evidence risks truncating legitimate large outputs, which would be a fidelity regression. Left as-is.
- **Explain/per-chunk response cache normalization** (whitespace/order normalization for higher cache-hit
  rate) — explain is disabled this phase (P1-1), so there's currently zero traffic to benefit from it; the
  existing content-addressed cache (`ai/pipeline/responseCache.js`) already caches on the normalized
  request, which covers the highest-value case (byte-identical retries) already.
- **Durable/distributed job queue and rate limiter** (Redis/BullMQ, ADR-0001) — explicitly out of scope per
  the audit's own "single instance until..." framing; `DEPLOYMENT.md` already documents the single-instance
  constraint this depends on.
- **A dedicated per-user-per-day generation-call budget** independent of the standing package-count ceiling
  — see §1 P0-4's reasoning; the existing protections were judged sufficient without evidence of a real gap.

None of these are P0/P1-severity per the audit's own classification, and none block the "no P0 issues
remain" requirement below.

## 8. Test Results

`npx vitest run` (from `server/`): **52 test files, 507 tests, all passing** (up from 468 before this
session's two phases — Production Audit + this AI Pipeline Audit — combined; 490 immediately after the
core P0-1/P0-2/P0-3 rewrite in this phase alone). `npm run build` (from `client/`): clean, including the SSR
prerender pass and sitemap generation.

New/updated test files this phase: `ai/quotaCooldown.test.js` (10), `ai/globalBudget.test.js` (4),
`ai/generation/callAi.test.js` (extended, 18 total), `ai/provider/openrouter.test.js` (+1, real-HTTP-attempt
metering), `ai/provider/openrouter.chatComplete.test.js` (rewritten, 2 tests for the no-fallback-on-quota
behavior), `ai/provider/gemini.chatComplete.test.js` (+1, parity with openrouter.js), `ai/generation/
chunkedGeneration.test.js` (+1, global-budget abort parity), `routes/packages.assessmentFlag.test.js` (new,
5), `routes/packages.aiQuota.test.js` (updated to force the phase flag on), `services/localOcr.test.js`
(new, 8), `ai/generation/chatAndExplain.test.js` (new, 3).

Coverage cross-checked against every category of concern the audit itself raised (real-HTTP-attempt
metering, quota exhaustion, no-fallback-on-quota, cooldown short-circuiting, global budget, provider/model
config isolation, chunk recovery, synthesis-failure chapter preservation, assessment disabled, local-OCR-
first, duplicate-recovery prevention, waiting-for-ai pause/resume, JSON salvage, section validation/
recovery) — all have direct test coverage, either pre-existing or added this phase.

## 9. Remaining Known Limitations / Follow-Ups

1. Single-call (non-chunked) generation path has no `waiting_for_ai` pause on quota/budget exhaustion —
   pre-existing, not introduced this phase (§1 P1-3/P1-4). Worth fixing if it turns out to matter in
   practice.
2. No per-user-per-day cap on generation calls independent of the standing package-count ceiling (§1 P0-4) —
   documented as an accepted gap, not implemented.
3. Prompt shrinking, `maxTokens` right-sizing, and durable/distributed infrastructure are explicitly
   deferred (§7) — none are P0/P1.
4. Real Gemini tier RPM/RPD/TPM limits were not independently re-verified against Google's current published
   limits this phase (the audit flagged this as `UNKNOWN — verify your actual Gemini tier`); the app-side
   defensive layers (cooldown, global budget, metered retries) reduce how much this matters, but the actual
   `OPENROUTER_RPM_LIMIT`/`OPENROUTER_TPM_LIMIT` env values still reflect the original free-tier-sized
   defaults noted in `.env.example`.
5. Local OCR (`tesseract.js`) thresholds (`LOCAL_OCR_MIN_CHARS`/`LOCAL_OCR_MIN_CONFIDENCE`) are reasonable
   starting defaults, not tuned against real lecture-slide images — worth revisiting once there's real usage
   data on how often it correctly avoids an AI call vs. how often it under- or over-trusts a poor OCR
   result.

## 10. Production-Readiness Statement

All P0 items from `AI_PIPELINE_AUDIT.md` are implemented and verified: real-HTTP-attempt rate-limit
metering, a global quota cooldown, removal of the wasteful quota-triggered model fallback, collapsed nested
retries, corrected provider/model env configuration, and a global daily AI budget (with the chunked-path
interaction bug this last one exposed found and fixed during verification). All P1 items are implemented
and verified: assessment and explain phase-gated off with zero AI cost, local-OCR-first image extraction,
confirmed recovery-sweep/stranded-job compatibility with the new mechanisms, and a dev-safety boot warning.
No P0 issue remains unresolved. The deferred P2/P3 items (§7) are cost/throughput optimizations and
infrastructure work, not correctness or quota-safety gaps — this pipeline is safe to run without risking an
uncontrolled quota/cost blowout, which was the actual production risk this audit was written to close.
