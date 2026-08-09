# AI Pipeline Audit — LectureAI / Skripta

**Date:** 2026-08-09 · **Scope:** the complete AI usage lifecycle, traced from the upload endpoints to persisted Study Notes.
**Method:** static code tracing of the real execution path. Every claim cites the actual file/function. Where the code cannot answer a question (e.g. Gemini's exact free-tier numbers), it is marked **UNKNOWN — needs verification** rather than guessed.
**Constraint honored:** no source code was modified. This is analysis only.

> **One-line answer up front:** Gemini's *free-tier quota* is the hard wall you keep hitting, but your **architecture drives you into that wall far faster than necessary** — chiefly because (1) the process-wide rate limiter counts *logical* calls while provider-level retries + model fallbacks fire real HTTP requests *underneath* it (up to ~8× undercount), (2) model fallback `flash → flash-lite` does nothing for a project/day quota yet still spends requests, and (3) several calls per upload are avoidable right now (image OCR, deferred assessment, per-chunk full-rules system prompts). On a properly-configured paid key most symptoms shrink dramatically; the amplification bugs would still waste money.

---

## 1. Executive Summary

The AI layer is genuinely well-engineered (provider abstraction, checkpointed resume, soft validation + per-section recovery, content-addressed response cache, deterministic local structure detection). It is **not** naive. The quota/rate-limit pain comes from a small number of specific, fixable amplification points plus reliance on Gemini's free tier.

**Confirmed facts about current AI usage:**
- **Structure detection and classification are fully LOCAL** (no AI). The old classify-only AI call was removed (`ai/pipeline/buildStructuredLecture.js`, `layoutExtraction.js`). Subject classification happens *inside* the teaching call, not as a separate call.
- **File text/image extraction is LOCAL** for PDF/DOCX/PPTX/TXT/MD/SRT/VTT/YouTube. **Images (PNG/JPG) are the only file type that consumes AI at extraction time** — one call per image via `extractImageText` (`ai/generation/chatAndExplain.js`).
- **At upload, only the TEACHING half runs** (summary/core_concepts/study_notes). Quiz/flashcards/practice/etc. (ASSESSMENT) are **deferred** and generated on-demand when the user opens that tab — **but they still consume AI when opened.**
- **Deduplication works:** identical cleaned text re-uploaded by the same user is cloned with **zero AI calls** (`services/structuredLecture.js`). Cross-user byte-identical prompts hit a 30-day response cache (`ai/pipeline/responseCache.js`).

**The five biggest problems (detailed in §20–23):**
1. **Rate limiter undercounts real requests** — retries and fallbacks fire beneath `acquireRateLimitSlot`. (P0)
2. **Model fallback on quota exhaustion is ineffective and doubles spend** for a shared/day quota (`flash → flash-lite`). (P0)
3. **Nested retries** (app-level 2 × provider-level 4 × 2 models) can turn one chunk into up to ~8 HTTP requests. (P0)
4. **Avoidable calls for the current phase** — image OCR at extraction and on-demand ASSESSMENT both consume AI you said should be off right now. (P1)
5. **Low, possibly-mistuned limits + free-tier daily quota** — `OPENROUTER_RPM_LIMIT` defaults to 10; Gemini free-tier RPD is small; dev/testing burns it. (P0/P1)

**Verdict:** This is an *architecture-amplified quota problem on a low-tier key*, not "Gemini is broken." See §24–33 for the target design and §34 for priorities.

---

## 2. Current AI Architecture

```
routes/packages.js         HTTP layer: upload endpoints, enqueue background jobs, poll status
  └─ services/jobQueue.js   in-process priority queue, global CONCURRENCY = 2
       └─ ai/index.js       barrel → generation entrypoints
            ├─ ai/generation/fullGeneration.js      single-call teaching + deferred assessment
            ├─ ai/generation/chunkedGeneration.js   large/multi-file: per-source chunks + synthesis
            ├─ ai/generation/sectionGeneration.js   one-section regenerate (manual + recovery)
            └─ ai/generation/chatAndExplain.js       image OCR + concept explain
                 └─ ai/generation/callAi.js          the ONE low-level call wrapper
                      ├─ ai/pipeline/requestNormalizer.js   validate/clean request
                      ├─ ai/pipeline/responseCache.js        content-addressed cache (30d TTL)
                      ├─ ai/rateLimiter.js                    process-wide RPM/TPM gate
                      └─ ai/provider/index.js                 provider selection
                           ├─ ai/provider/gemini.js           DEFAULT (AI_PROVIDER=gemini)
                           ├─ ai/provider/openrouter.js       selectable / cross-provider fallback
                           └─ ai/provider/mock.js             tests only
   supporting:
     ai/pipeline/chunking.js         chunk sizing/splitting (16000 chars/chunk, 2 attempts)
     ai/pipeline/jsonRepair.js       parse/repair AI JSON
     ai/pipeline/packageValidator.js soft per-section validation
     ai/pipeline/recoveryManager.js  per-section regeneration (concurrency 3)
     ai/retryPolicy.js               shared backoff ladder (2s/5s/10s + jitter)
     ai/pipeline/retryLoop.js        app-level retry wrapper
     services/generationCheckpoints.js  per-source resume state
     services/recoverySweep.js / reconcileJobs.js  auto-resume
```

**Key architectural truths (confirmed):**
- Every AI call in the entire app funnels through **one function**: `callAi()` in `ai/generation/callAi.js`. That is the single choke point (good for fixing).
- `callAi()` order of operations: normalize → **cache check** (zero-cost on hit) → **acquire rate-limit slot (once)** → `provider.chatComplete()` → cache-save on success.
- The rate limiter is process-wide and in-memory (`ai/rateLimiter.js`), serialized admission, rolling 60s RPM + TPM window.

---

## 3. Complete Upload → Study Notes Flow

Traced from the three entry endpoints in `routes/packages.js`:

1. **Entry (HTTP, synchronous, no AI):**
   - `POST /api/packages/from-files` (multipart) — `uploadConcurrencyGate` (memory ceiling) → `multer` (memory, 50 files/250MB hard caps) → per-plan size/count checks → `withLock(userId)` guards `assertPackageLimit` + create placeholder `StudyPackage{status:"queued"}` → **`enqueue(runFilesGeneration)`** → responds `202 {_id, status}`.
   - `POST /api/packages/from-youtube` → create placeholder → `enqueue(runYoutubeGeneration)`.
   - `POST /api/packages/generate` (pasted transcript) → `enqueue(runTranscriptGeneration)`.
2. **Extraction (background job, LOCAL except images):** `runFilesGeneration` (`packages.js` ~L584) loops files **one at a time** (`for` loop, not parallel) → `extractFileText` (`packages.js` ~L144) → per-type extractor in `services/extract.js` → `cleanExtractedText` + `flagSuspiciousInstructions` (`ai/pipeline/textCleaning.js`, local) + `filterRelevantImages`. Each file wrapped in `withTimeout(120s)`. A file that extracts too little text is dropped if others are usable.
3. **Dedup / structure (LOCAL, no AI):** `generateFromExtractedSources` (~L462) → `dedupOrBuildStructure` (~L352):
   - `hashCleanedText` (SHA-256 of cleaned text) → `findDuplicateStructuredLecture({owner, contentHash})`.
   - If an identical, completed sibling exists → **`updatePackageWithClonedContent` → return, ZERO AI calls.**
   - Else → `buildStructuredLecture` (local layout detection via mammoth/officeparser/pdfjs-dist; heuristic keyword extraction).
4. **Path decision (`generateFromExtractedSources` ~L532):**
   - `imageCharsEquivalent = Σ image base64 length`; `CHUNKED_THRESHOLD_CHARS = 40000`.
   - `useChunked = (files > 1) || (combinedText.length + imageCharsEquivalent > 40000)`.
5. **Generation (AI):**
   - **Single-call path:** `generateTeachingOnly` → `generateTeachingHalf` → **1 `callAi`** (label `teaching`, maxTokens 9000).
   - **Chunked path:** split each source into work items → `runWithConcurrency(workItems, CHUNK_CONCURRENCY=2, generateChunkChapters)` → **N `callAi`** (label `chunk`, maxTokens 7000) → then **1 `callAi`** teaching synthesis (label `teaching`).
6. **Validate + repair:** `validateSections` (soft) → `recoverInvalidSections` → up to **1 `callAi` per failed section** (`runWithConcurrency`, concurrency 3, label `section`, maxTokens 8000).
7. **Persist:** `StudyPackage.updateOne({...pkg, status:"completed", assessmentStatus:"pending"})`.
8. **Frontend poll:** `StudyPackagePage.vue` polls `GET /:id` every 1800ms while active, 15000ms otherwise. **Polling never triggers generation** (it's a pure `GET`) — confirmed.
9. **Deferred ASSESSMENT (AI, on demand):** first time the user opens quiz/flashcards/practice → `POST /:id/generate-assessment` → `enqueue(runAssessmentGeneration)` → `generateAssessmentForPackage` → **1 `callAi`** (label `assessment`, maxTokens 9000) + recovery.
10. **Regenerate (AI, on demand):** `POST /:id/regenerate` → `regenerateSectionCore` → **1 `callAi`** (label `section`).

---

## 4. File Extraction Architecture

Source: `services/extract.js` + `routes/packages.js` `extractFileText` + `ai/pipeline/layoutExtraction.js`.

| Type | Deterministic/local? | Calls AI? | # AI calls | Whole doc sent? | Chunked? | OCR? | Tables | Images | Diagrams | Math | Headings/sections | Layout preserved | On failure | Retries? | Fallback AI? |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **PDF** | Yes (`pdfjs-dist`, `MAX_PAGES=60`) | No (text). Images extracted locally, sent as multimodal *in the generation call* | 0 at extraction | Text later chunked | — | No local OCR | As text lines (no structured table model) | Yes, local extract → sent to generation | Only if embedded as image | As text; LaTeX preserved downstream | Yes, `extractPdfStructure` (layout) | Partial (heading detection) | Skipped if others usable; single-file → whole gen fails | No (extraction) | No |
| **DOCX** | Yes (`mammoth`) | No | 0 | — | — | No | text | Yes (`extractDocxImages`) | if image | text | `extractDocxStructure` | Partial | same | No | No |
| **PPTX** | Yes (`officeparser`) | No | 0 | — | — | No | text | Yes (`extractPptxImages`) | if image | text | `extractPptxStructure` (per-slide) | Partial | same | No | No |
| **TXT/MD** | Yes (`utf-8`) | No | 0 | — | — | — | markdown as-is | No | fenced if present | as-is | heuristic single-block | N/A | same | No | No |
| **SRT/VTT** | Yes (`extractSubtitleText`) | No | 0 | — | — | — | — | No | — | — | single-block | N/A | same | No | No |
| **YouTube** | Yes (`youtube-transcript` + oembed) | No | 0 | — | — | — | — | No | — | — | single-block | N/A | 45s timeout wrap; fails job | No | No |
| **PNG/JPG** | **No — AI** (`extractImageText`) | **Yes** | **1 per image** | Whole image (base64) | — | **Yes (AI vision)** | described in prose | the image itself | described | described | none | none | throws → job fails (single) / dropped (multi) | app-level retry? **No** (extractImageText has no retry loop; provider withRetry only) | model fallback yes (via provider) |

**Resource limits (good):** `MAX_RAW_IMAGE_BYTES = 25MB`, `sharp limitInputPixels = 100M`, `MAX_IMAGE_PIXELS = 40M`, `MAX_PAGES = 60`, `MAX_TOTAL_IMAGES = 30` (manifest cap in `packages.js`).

**Why `IS_VC_examples.png` → flash exhausted → flash-lite exhausted (architecturally explained):**
- An image upload hits `extractImageText` → `callAi({label:"image"})` → `gemini.chatComplete`.
- `gemini.chatComplete` tries **primary model** `gemini-2.5-flash`. On a `RESOURCE_EXHAUSTED` 429 it tags `quotaExhausted` (permanent → `withRetry` does *not* retry).
- Because the error is `quotaExhausted`, `chatComplete` **falls back to** `gemini-2.5-flash-lite` and tries once. That also returns `RESOURCE_EXHAUSTED`.
- `chatComplete` rethrows `quotaExhausted`; `callAi` then tries a **cross-provider** fallback if one is configured.
- **Is this correct? Partially.** Model fallback is the right idea for *some* quota types (a per-model quota), but **for Gemini free-tier daily/project quota, `flash` and `flash-lite` are effectively both walled off**, so the fallback cannot help and just spends a second request against an already-exhausted account. It also means one image upload can emit **2–4 requests** on a fully-exhausted key before pausing. See §11 and §27.

**Not preserved well (content-fidelity gaps, relevant to your "keep the whole document" goal):**
- **Tables:** extracted as flat text lines, not as structured table objects. Whether they render as tables in Study Notes depends on the model re-emitting GFM pipes. **Risk of table structure loss.**
- **Diagrams/charts/graphs:** only preserved if they are embedded raster images (then sent to the vision-capable teaching/chunk call, capped at 30). Vector diagrams inside PDFs are **not** reconstructed.
- **Math:** preserved as text; the renderer + `jsonRepair` protect LaTeX, but extraction itself doesn't guarantee formula fidelity from PDFs (depends on the PDF's text layer).
- **Layout:** heading/section detection is local and used for chunk boundaries, but fine-grained layout (columns, callouts, figure captions) is flattened to prose.

---

## 5. StructuredLecture Architecture

**It exists and is real** (`models/StructuredLecture.js`, `services/structuredLecture.js`, `ai/pipeline/buildStructuredLecture.js`).

- **Schema:** `{owner, contentHash, sourceType, chapters:[{title, order, sections:[{title, order, blocks:[{type, text}]}]}], keywords, detectionMethod:"layout"|"heuristic", detectionFallback}`. Unique index `{owner, contentHash}`.
- **Storage/ownership:** **per-user** (no cross-user matching, by design — a privacy decision).
- **contentHash:** SHA-256 of **cleaned text** (not raw bytes), so re-saved/re-encoded files with identical text still dedup.
- **When created:** during `dedupOrBuildStructure`, after extraction+cleaning, before generation.
- **Built with AI? No — fully local.** Layout via mammoth/officeparser/pdfjs-dist; keywords via a frequency/casing heuristic. The prior AI classify call was explicitly removed.
- **Reuse behavior:** `findDuplicateStructuredLecture` → if a **completed** sibling `StudyPackage` references it → `updatePackageWithClonedContent` copies the finished content onto the current placeholder → **generation is skipped entirely (0 AI calls).**
- **Does it prevent re-extraction?** For a *duplicate upload by the same user*, yes (clone path). It does **not** cache extraction across *different* content, and does **not** persist raw image bytes (so a retry can't re-attach images).
- **Does it prevent duplicate AI work?** Yes for same-user identical content; and it feeds real section boundaries into chunking (fewer, cleaner chunks).

**Correction to a possible assumption:** StructuredLecture is not a partial/aspirational feature — it is wired and used. The main limitation is that it's per-user and only clones from a *completed* sibling.

---

## 6. Study Notes Generation Architecture

Two paths, decided by size (`useChunked`, §3.4). Only the **TEACHING** half runs at upload.

**Single-call path** (`fullGeneration.js` → `generateTeachingHalf`):
- 1 `callAi`: system = `TEACHING_SYSTEM_PROMPT` (full rules), user = transcript + image manifest.
- model = active provider primary (Gemini `gemini-2.5-flash`); maxTokens 9000; timeout 120s; JSON mode.
- app-level retry `MAX_CHUNK_ATTEMPTS = 2`.

**Chunked path** (`chunkedGeneration.js`):
- Work items: for each source, `minPieces = ceil((textChars/4 + images*258) / 4000)`; `effectiveMaxChars = min(16000, ceil(len/minPieces))`; split at paragraph/section boundaries (`splitTextIntoChunks` or `groupSectionsIntoChunks`). **This is why one PDF becomes "part 1/5".**
- Per work item → 1 `callAi` (label `chunk`, maxTokens 7000), run at `CHUNK_CONCURRENCY = 2`.
- Then **1** teaching-synthesis `callAi` (maxTokens 9000) over the *distilled summary* (not raw text).
- Each source's outcome is checkpointed immediately (resume without re-billing).

**Per-AI-call facts:**

| Call | Function | File | Model | maxTokens | Timeout | Seq/Parallel | App retries | Provider retries | Cache | Concurrency |
|---|---|---|---|---|---|---|---|---|---|---|
| Teaching (single) | `generateTeachingHalf` | fullGeneration.js | primary (flash) | 9000 | 120s | single | 2 | 4 + fallback | yes | n/a |
| Chunk summary | `generateChunkChapters` | chunkedGeneration.js | flash | 7000 | 120s | **parallel (2)** | 2 | 4 + fallback | yes | 2 |
| Teaching synthesis | `generateSynthesisHalf` | chunkedGeneration.js | flash | 9000 | 120s | single (after chunks) | 2 | 4 + fallback | yes | n/a |
| Section recovery | `regenerateSectionCore` | sectionGeneration.js | flash | 8000 | 90s | **parallel (3)** | 2 | 4 + fallback | yes | 3 |
| Assessment (deferred) | `generateAssessmentHalf` | fullGeneration.js | flash | 9000 | 120s | single | 2 | 4 + fallback | yes | n/a |
| Image OCR | `extractImageText` | chatAndExplain.js | flash | 2048 | 60s | one per image | **0** | 4 + fallback | yes | via limiter |
| Explain | `explainConcept` | chatAndExplain.js | flash | 1536 | 30s | single | 0 | 4 + fallback | yes | via limiter |

**Why one PDF → 5 parts:** a single source with ~80k cleaned chars → ~20k input tokens → `ceil(20000/4000) = 5` work items, each ≤16k chars, each its own `callAi`. Add embedded images and the token count (and hence part count) rises. Then +1 synthesis. So a dense single PDF can be **6 AI calls** for teaching alone, before recovery.

---

## 7. Every AI Provider

Source: `ai/provider/index.js`.

| Provider | File | Status | Role | Models | Called from |
|---|---|---|---|---|---|
| **Gemini** | `provider/gemini.js` | **ACTIVE (default)** `AI_PROVIDER=gemini` | Primary | `GEMINI_MODEL` (default `gemini-2.5-flash`), fallback `GEMINI_FALLBACK_MODEL` (default `gemini-2.5-flash-lite`) | all generation via `callAi` |
| **OpenRouter** | `provider/openrouter.js` | **Present, selectable** | Selectable primary (`AI_PROVIDER=openrouter`) **or** cross-provider fallback if a key is set | `OPENROUTER_MODEL`/`OPENROUTER_FALLBACK_MODEL` (**but see BUG below** — it reads `GEMINI_MODEL` first) | `callAi` fallback, or if selected |
| **mock** | `provider/mock.js` | Test-only | E2E fixture, never default | — | tests |

**Is OpenRouter in your current production path?** **Depends on env — trace result:**
- With `AI_PROVIDER=gemini` (your stated intent) and **no** `OPENROUTER_API_KEY`: OpenRouter is **not** used at all. `getFallbackProvider()` returns `null`; on quota exhaustion the pipeline pauses into `waiting_for_ai`. In that config, any `[openrouter]` / `google/gemma-*` logs are **NOT from your live path** — they are either (a) leftover from a previous run when OpenRouter was configured, or (b) from OpenRouter's own routing had you run with `AI_PROVIDER=openrouter`.
- With `OPENROUTER_API_KEY` set: OpenRouter becomes the **cross-provider fallback** (`callAi.js` last-resort), so `[openrouter]` logs *would* appear on Gemini quota exhaustion — **but** the fallback is currently **broken by a config bug** (next line).
- **BUG (confirmed): `openrouter.js` L~56 `const MODEL = process.env.GEMINI_MODEL || process.env.OPENROUTER_MODEL`.** If `GEMINI_MODEL=gemini-2.5-flash` is set (it is, by default), the OpenRouter client sends the **bare, non-prefixed** id `gemini-2.5-flash`, which OpenRouter rejects with `400 "not a valid model ID"`. So the cross-provider fallback fails on every call and produces "malformed request" logs. The `google/gemma-4-*:free` ids you saw are **not** the configured defaults, so they imply a *prior* `OPENROUTER_MODEL` value or the auto-router — **UNKNOWN — needs verification** against your actual `.env` history.

**Action item:** confirm your `.env` — `AI_PROVIDER`, `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `GEMINI_MODEL`. That single file determines whether OpenRouter is even in the path.

---

## 8. Every AI Model

- **Gemini primary:** `gemini-2.5-flash` (env `GEMINI_MODEL`).
- **Gemini fallback:** `gemini-2.5-flash-lite` (env `GEMINI_FALLBACK_MODEL`).
- **OpenRouter:** whatever `OPENROUTER_MODEL`/`_FALLBACK_MODEL` resolve to — **currently mis-resolved to a Gemini id** (see §7). Historic logs show `google/gemma-4-31b-it:free`, `google/gemma-4-26b-a4b-it:free` (free-tier Gemma) — **not** the current default; needs env verification.
- **Model choice per call:** all call types use the same active-provider primary model (there is no per-call-type model routing — e.g. image OCR uses the same `flash` as full generation). This is a cost lever: cheap tasks (explain, image OCR) could use a cheaper model.

---

## 9. Every AI Call (complete inventory)

Every AI request in the app goes through `callAi()`; there are exactly these logical call sites:
1. `extractImageText` — image OCR (extraction phase). **1 per image file.**
2. `generateTeachingHalf` — single-call teaching. **1** (small/typical uploads).
3. `generateChunkChapters` — per-chunk summary. **N** (chunked path).
4. `generateSynthesisHalf("teaching")` — teaching synthesis. **1** (chunked path).
5. `generateAssessmentHalf` — deferred assessment. **1** (when user opens the tab).
6. `generateSynthesisHalf("assessment")` — **UNKNOWN/legacy?** `ASSESSMENT_SYNTHESIS_SYSTEM_PROMPT` exists in `builders.js`; the current on-demand assessment uses `generateAssessmentForPackage` → `generateAssessmentHalf`. Verify no second assessment path is reachable.
7. `regenerateSectionCore` — section recovery (auto) or manual regenerate. **1 per failed/requested section.**
8. `explainConcept` — on-demand explain. **1 per request.**

There are **no** AI calls for: file validation, hashing, extraction (except images), cleaning, structure/heading detection, classification, dedup, merging, formatting, or rendering. Those are all local. **This is correct and matches your intended architecture.**

---

## 10. Every Retry Mechanism

Complete map (top to bottom):

```
Frontend (StudyPackagePage.vue)
  • Poll retry only (GET /:id). Does NOT re-POST generation. Manual "Try again" button = user-initiated /retry.
  • Auto-refresh-on-401 (api.js) — auth only, not generation.
        │
Route layer (routes/packages.js)
  • No automatic retry. /retry and /generate-assessment are user/idempotency-guarded.
        │
App-level generation retry  (ai/pipeline/retryLoop.js  withAppLevelRetry)
  • maxAttempts = MAX_CHUNK_ATTEMPTS = 2  (env AI_CHUNK_MAX_RETRIES)
  • Wraps: teaching, chunk, synthesis, section-regenerate.
  • Breaks immediately on err.permanent (quota / content_filter / modelIncompatible / validation).
  • Backoff from retryPolicy.js (2s/5s/10s + ±20% jitter).
        │
callAi (ai/generation/callAi.js)
  • Acquires ONE rate-limit slot, then calls provider. Cross-provider fallback on quotaExhausted.
        │
Provider chatComplete (gemini.js / openrouter.js)
  • Model fallback: primary → fallback MODEL, triggered by timeout | modelIncompatible | quotaExhausted.
        │
withRetry (openrouter.js, shared by gemini.js)
  • retries = RETRY_DELAYS_MS.length = 3  →  up to 4 HTTP attempts per model call
  • Retries ONLY retryable statuses (429/500/502/503/504) + network errors.
  • Does NOT retry: timeouts (err.timedOut) or permanent errors (quota/400/401/403).
  • Honors Retry-After header when present.
```

**Yes, retries are nested.** App-level (2) wraps callAi, which wraps chatComplete (model fallback ×2 models), which wraps withRetry (×4 HTTP). Recovery adds *another* layer: a failed section during generation is itself retried by `regenerateSectionCore` (app-level 2 × withRetry 4).

**Theoretical maximum HTTP requests for ONE logical chunk call:**
- **Sustained transient 429/5xx** (retryable, does *not* trigger model fallback): `withRetry` = 4 per attempt × app-level 2 attempts = **8 HTTP requests**, all inside **2** rate-limiter slots.
- **Sustained timeout:** `withRetry` doesn't retry timeouts (1) → model fallback (1) = 2 per attempt × 2 = **4**.
- **True quota exhaustion:** `withRetry` breaks (1) → model fallback (1) → cross-provider chatComplete (primary 1 + fallback 1 = 2) = **4**, then app-level breaks (permanent). Plus `abortState` stops sibling chunks.

**Worst case for one dense chunked PDF (5 chunks + 1 synthesis), transient-429 storm:** `6 × 8 = 48` HTTP requests for teaching; if 3 teaching sections then fail validation, recovery adds `3 × 8 = 24` → **~72 HTTP requests from a single upload**, admitted through only ~12 rate-limiter slots. Deferred assessment later can add a similar burst. (True quota exhaustion short-circuits via `abortState`, so the 8× storm is a *transient-error* phenomenon — which is exactly what a too-low RPM produces.)

---

## 11. Every Fallback Mechanism

1. **Same-provider model fallback** (`gemini.js`/`openrouter.js` `chatComplete`): primary → fallback model, on `timedOut | modelIncompatible | quotaExhausted`.
2. **Cross-provider fallback** (`callAi.js`): active provider → `getFallbackProvider()`, only on `quotaExhausted`, only if a second provider key is configured. **Currently broken for OpenRouter target (§7 bug).**
3. **JSON salvage fallback** (`jsonRepair.js`): parse → escape-fix → jsonrepair → partial-array salvage. Not an AI call (deterministic) — good.
4. **Truncation salvage** (`generateChunkChapters`): keeps usable chapters from a `length`-truncated response instead of re-calling.
5. **Synthesis-failure fallback** (`chunkedGeneration.js`): a failed teaching synthesis does *not* fail the package; chapters are kept, synthesis fields left as safe defaults, `teachingSynthesisStatus="degraded"`, recovered later by the sweep.
6. **Structure fallback** (`buildStructuredLecture.js`): layout extractor throws → single-block heuristic (local, no AI).

**Effectiveness assessment:** (1) is ineffective for day/project quota and costs an extra request (§4, §27). (2) is the correct idea but broken by config. (3)(4)(5)(6) are excellent and *reduce* AI usage.

---

## 12. Concurrency Model

- **Global background concurrency:** `jobQueue.js CONCURRENCY = 2` — at most **2 generation jobs run at once, across all users** (priority queue, Pro ahead of Free). This is the primary global throttle.
- **Within a chunked job:** `CHUNK_CONCURRENCY = 2` (env `AI_GENERATION_CONCURRENCY`) — 2 chunk calls in flight.
- **Within recovery:** `RECOVERY_CONCURRENCY = 3`.
- **Rate limiter:** `acquireRateLimitSlot` **serializes admission** (one caller admitted at a time; chained promise), enforcing rolling **RPM** (`OPENROUTER_RPM_LIMIT`, default **10**) and **TPM** (`OPENROUTER_TPM_LIMIT`, default 250000).
- **NOT queued (bypass jobQueue, but still go through the rate limiter):** `extractImageText`, `explainConcept`, and `regenerateSectionCore` (manual route) run **in the request path**, not through the 2-slot job queue. Many concurrent explains/image uploads can pile onto the limiter and starve generation.

**How many Gemini requests can be truly in-flight simultaneously?** Logically, the rate limiter admits ~1 at a time and caps the *window* at RPM. **But** each admitted `callAi` can fire up to ~8 real HTTP requests via `withRetry`/model-fallback **without re-acquiring a slot** — so the limiter's belief ("≤10/min") can be violated by up to ~8× in real HTTP terms. **This is the core reason you hit Gemini's rate limit even with a limiter in place.** (Confirmed in `callAi.js`: `acquireRateLimitSlot` is called once, before `provider.chatComplete`; retries live below it.)

---

## 13. Queue / Background Job Model

- `services/jobQueue.js`: in-process array, priority insert, `CONCURRENCY = 2`, bare closures (no cancellation).
- **In-process only** → a restart drops in-flight jobs (mitigated by `reconcileJobs.js` at boot + `recoverySweep.js` every 10 min).
- **No cross-instance coordination** — running 2+ app instances = duplicate work, duplicate billing (see the broader Production Audit C1). For AI-cost purposes: **run exactly one instance** until a durable queue exists.
- **Backpressure:** the queue itself has none (unbounded array); `uploadConcurrencyGate` provides byte-level backpressure at upload; the rate limiter provides request-level backpressure at call time.
- **Idempotency of jobs:** package creation is guarded by `withLock(userId)` + `assertPackageLimit`; `/retry` and `/generate-assessment` have status guards. Recovery sweep has a **double-enqueue window** (status flipped inside the job, not at enqueue) — can re-enqueue the same package under load (confirmed; see §19).

---

## 14. Caching

- **AI response cache** (`responseCache.js` + `models/AiResponseCache.js`): key = SHA-256 of `{model, system, messages, json}` (the *normalized* request). **Cross-user** (no owner in key). **30-day TTL** index. Hit → returns instantly, **skips the rate limiter and costs zero tokens**. This is real and valuable.
- **What's cached:** any byte-identical prompt (same model + same system + same messages). Most useful for the *same lecture re-generated* or identical chunks.
- **What's NOT cached:** near-identical prompts (any whitespace/ordering difference misses); extraction results across different content; per-user structured lectures beyond the clone path.
- **Cache-miss amplifier:** because the **system prompt is part of the key** and is large + occasionally tweaked, a prompt-wording change invalidates the entire cache at once.

---

## 15. Deduplication

- **File/content dedup:** SHA-256 of **cleaned text** (`hashCleanedText`), per user. Identical re-upload by same user → **clone completed content, 0 AI calls.**
- **StructuredLecture:** unique `{owner, contentHash}`; a double-submit race is handled (E11000 → reuse winner).
- **Response-level dedup:** the cross-user response cache (§14).
- **Missing:** cross-user *content* dedup (deliberate, privacy); dedup of `explain` results (identical explain re-calls AI); dedup at chunk level across different documents (chunks are only cached if byte-identical).

---

## 16. Token Usage

**System prompt sizes (measured):** `rules.js` 36.8KB, `builders.js` 21.9KB, `schema.js` 12.9KB, `examples.js` 11.3KB.
- `TEACHING_SYSTEM_PROMPT` composes the *full* rule set + worked example → your observed **~17,800 system chars ≈ ~4,450 tokens** sent on **every** single-call teaching request.
- `SUMMARY_CHUNK_SYSTEM_PROMPT` uses **compact** rule variants (smaller) but is still **re-sent on every chunk** — so a 5-chunk PDF pays the chunk system prompt 5× + the synthesis system prompt once.

**Your example log analyzed:** `system chars 17800 (~4450 tok) · content chars 156203 · ~7842 est input tokens · maxTokens 7000`.
- `content chars 156203` is `JSON.stringify(messages).length` — this **includes base64 image bytes**, which is why it dwarfs the `~7842` text-token estimate. So that call was image-heavy (base64 inflates the serialized size massively while `estimateTokens` counts images at ~258+bytes/2000).
- `~7842 input tokens + 7000 maxTokens ≈ 14.8k tokens/call` — reasonable per call, **but multiply by chunks + retries**.

**Where tokens are wasted:**
1. **Repeated large system prompt per chunk** — the biggest structural waste. 5 chunks × ~2–4k system tokens = 10–20k tokens of *instructions* per document.
2. **Chunk overlap** (`CHUNK_OVERLAP_CHARS = 400`) — small (~100 tokens/chunk), acceptable.
3. **High output ceilings** — teaching/assessment 9000, chunk 7000, section 8000. If actual outputs are smaller, the ceiling only affects the *rate limiter's TPM reservation* (it reserves `estimatedInput + maxTokens`), making the limiter throttle more aggressively than real usage warrants — a subtle throughput waste.
4. **Images as base64 in-band** — a single image can add tens of thousands of serialized chars and hundreds–thousands of tokens; 30-image cap bounds it but image-heavy decks are expensive.
5. **Assessment tokens spent at all right now** — you said assessment should not consume AI in this phase (§ product requirement).

**Reductions without quality loss:** compact/shared system prompt (or provider-side system caching if available); lower output ceilings to realistic values (reduces TPM reservation); cheaper model for image OCR/explain; skip assessment entirely for now; raise cache hit rate by normalizing prompt whitespace/order. See §29–30.

---

## 17. Rate Limit / Quota Handling

**Classification (confirmed):**
- `gemini.js isQuotaExhaustion`: 429 **and** (`error.status === "RESOURCE_EXHAUSTED"` **or** `/quota|billing/i`) → `quotaExhausted` (permanent).
- `openrouter.js isQuotaExhaustion`: (429 **or** 402) **and** (`insufficient_quota|insufficient_credits|402` code **or** `/credit|quota|balance|insufficient funds/i`) → `quotaExhausted` (permanent).
- Plain **429 without those signals** → retryable `rate_limited` (transient).
- **402** (OpenRouter) → quota/credit permanent.
- `Retry-After` header → honored (`retryAfterMs`, capped 60s).
- Central taxonomy: `errorClassification.js classifyError` → `quota_exhausted | timeout | network | model_incompatible | content_filter | truncated | invalid_json | rate_limited | provider_error | malformed_request | validation_error | permanent` (diagnostics only).

**Can the app distinguish A–F?**
| Case | Distinguished? | Current behavior |
|---|---|---|
| A. Temporary rate limit (429) | **Yes** | Retryable → `withRetry` up to 4×, backoff; app-level up to 2×. **This is the amplifier.** |
| B. Exhausted daily quota (RESOURCE_EXHAUSTED) | **Yes** | Permanent → no HTTP retry; model fallback (ineffective); cross-provider; then `waiting_for_ai` pause + recovery sweep. |
| C. Billing/credit exhausted (402/insufficient_credits) | **Yes** (OpenRouter) | Same as B. Gemini: **UNKNOWN** — free tier surfaces as RESOURCE_EXHAUSTED, not 402; a paid billing cap would need verification. |
| D. Malformed request (400) | **Yes** | `malformed_request`, permanent, no retry, no model fallback (unless `isModelIncompatible` matches). |
| E. Context/token limit | **Partially** | 413 → friendly "too large"; a `length` finish reason → `truncated` (salvaged or `assertNotTruncated`). Input-context overflow relies on chunking to prevent. |
| F. Provider outage (5xx) | **Yes** | Retryable → `withRetry`; `provider_error`. |

**The good:** these are genuinely handled *differently*, not all with blind retry. **The gap:** transient 429 (A) retries beneath the limiter, and model fallback on B is wasteful. Distinguishing is fine; the *response* to A and the *cost* of B are the problems.

---

## 18. Error Handling

- Provider errors are tagged with rich flags (`status`, `permanent`, `quotaExhausted`, `timedOut`, `networkError`, `modelIncompatible`, `retryAfterMs`, `model`) and friendly user messages; internals never leak (`httpError.js`).
- Malformed requests are caught **locally** first (`requestNormalizer.js` drops bad images, clamps maxTokens, throws `validationError` on empty messages) — so most "malformed request" logs you see are **provider 400s from an invalid model id (§7 bug)**, not payload issues.
- Failures are recorded in `AiUsage` (even truncated/billed responses) and `ErrorLog` (with diagnostics) via `markFailed`.
- A generation that can't finish becomes `failed` (terminal) or `waiting_for_ai` (auto-resume) — never a silent hang, except the **stranded-assessment** gap (see §19).

---

## 19. Duplicate Generation Risks

- **Frontend double-submit:** guarded by `withLock(userId)` + `assertPackageLimit` at create time. Polling is `GET`-only → **cannot** trigger generation. **Low risk.**
- **Two workers on one package (single instance):** the in-process queue runs each enqueued closure once; `/retry` sets status and re-enqueues; no dedupe of "already queued" — a user spamming `/retry` on a `failed` package could enqueue duplicates (status guard requires `failed`, and once queued it's not `failed`, so realistically bounded). **Low–medium risk.**
- **Recovery sweep double-enqueue (confirmed window):** `sweepPendingRecovery` selects `waiting_for_ai`/pending packages and enqueues resume jobs, flipping status only *inside* the job. Two sweep ticks (or a busy queue) before the job runs → duplicate resume → **duplicate AI billing**. **Medium risk single-instance; guaranteed multi-instance.**
- **Multi-instance (confirmed):** every instance runs its own queue + sweep + reconcile → duplicate generation, duplicate billing, cross-instance job fights. **High risk — run one instance.**
- **Stranded assessment (confirmed):** restart while `assessmentStatus="generating"` → never resumed; re-POST is a no-op → permanent stuck tab (also in the main Production Audit).

---

## 20. Current Architectural Problems (AI-specific)

1. **Rate limiter undercounts real HTTP requests** (retries/fallbacks fire beneath the single `acquireRateLimitSlot`). *Root cause of hitting Gemini RPM despite the limiter.*
2. **Model fallback on quota is ineffective + wasteful** for a shared/day quota (`flash`→`flash-lite`).
3. **Nested retries** (app 2 × provider 4 × model 2) amplify transient errors up to ~8× per call, ~70+ per dense upload.
4. **OpenRouter cross-provider fallback broken** by `GEMINI_MODEL`-first env read → 400 "malformed request".
5. **Large system prompt re-sent per chunk** → token waste that inflates TPM pressure and triggers throttling.
6. **Output ceilings reserve TPM aggressively** (limiter reserves `input + maxTokens`), throttling more than real usage needs.
7. **AI spent on things you want off now:** image OCR at extraction; on-demand assessment.
8. **No per-user AI budget** — one user (or dev testing) can drain the daily quota for everyone.
9. **Recovery double-enqueue window** → duplicate billed generations.
10. **Single-instance assumption** — any horizontal scaling multiplies AI spend.

---

## 21. Unnecessary AI Usage (ranked)

1. **Deferred ASSESSMENT** (quiz/flashcards/practice/true-false) — you explicitly want this **off** this phase. Currently one full ~9000-token call (plus recovery) every time a user opens those tabs.
2. **Image OCR via AI at extraction** — for many uploads (diagram screenshots inside otherwise-text docs) this is a real need, but for pure-text-in-image or when the same text exists in a sibling file it's avoidable. Consider making it opt-in or local-OCR-first (Tesseract) with AI only as fallback.
3. **Retries against a known-exhausted quota** — model fallback + cross-provider each add requests when the account is already out (mitigated by `abortState` for chunks, but the *first* call of each generation still probes twice).
4. **Section recovery re-calls** — necessary for quality, but 3-way concurrent recovery on a transient-429 storm multiplies (each recovery = up to 8 HTTP).
5. **Regenerate/explain** — user-triggered, uncapped (see §BUG-02 in Production Audit).
6. **Cache misses from prompt churn** — every system-prompt edit invalidates the whole response cache.

---

## 22. Biggest Sources of Token Consumption

1. **Repeated full/compact system prompt per chunk** (~2–4.5k tokens × chunk count).
2. **In-band base64 images** (huge serialized payloads; TPM cost).
3. **High `maxTokens` reservations** (9000/8000/7000) inflating the limiter's TPM accounting per call.
4. **Assessment generation** (a whole extra ~9k-token call per package, currently not needed).
5. **Chunk overlap + carried context** (minor).

---

## 23. Biggest Sources of Rate Limits

1. **Gemini free-tier RPM/RPD is low** and the app's default `OPENROUTER_RPM_LIMIT=10` suggests a free/low tier. **UNKNOWN — verify your actual Gemini tier and its RPM/RPD/TPM.**
2. **Retry/fallback requests fire beneath the limiter** → real RPM up to ~8× the limiter's belief.
3. **Model fallback doubles requests** on quota errors.
4. **Un-queued explain/image/regenerate** add request pressure outside the 2-slot job cap.
5. **Dev/testing on the same key** repeatedly burns the daily quota (no separate dev key / no mock provider in dev by default — `AI_PROVIDER=mock` exists but must be set).

---

## 24. Recommended Target Architecture

Keep the strong parts (single `callAi` choke point, local extraction/structure, checkpointed resume, response cache, dedup/clone). Change the amplifiers:

1. **Move the rate limiter *below* the retry/fallback layer** (or make every real HTTP attempt acquire budget). The limiter must count *actual* requests, not logical calls. Simplest: acquire a slot inside `withRetry`/`attemptModel` per HTTP attempt, or wrap `fetchJson`.
2. **Make quota exhaustion stop *immediately and globally*** — a process-wide (later Redis-backed) "quota cooldown" flag set on the first `RESOURCE_EXHAUSTED`, honored by every pending call for `Retry-After`/until-midnight-PT, instead of each call re-probing 2 models.
3. **Disable model fallback for quota errors** (keep it for `timeout`/`modelIncompatible` only). For day/project quota, a second model is the same wall.
4. **Per-user + global AI budget** (calls/tokens per day per plan), enforced *before* the call from `AiUsage`/Redis.
5. **Phase-gate assessment OFF** (feature flag) so no quiz/flashcard/practice AI runs now.
6. **Local-OCR-first for images** (Tesseract) with AI vision only when local OCR yields too little — or gate image OCR behind an explicit toggle.
7. **Shrink + cache the system prompt** (compact rules everywhere; provider system-instruction caching if available; stable wording to preserve cache hits).
8. **Right-size `maxTokens`** to realistic outputs to reduce TPM reservation.
9. **Separate dev key or `AI_PROVIDER=mock` in dev** so testing never touches production quota.
10. **Single instance until a durable, shared queue + shared rate limiter exist** (Redis/BullMQ).

---

## 25. Proposed Request Flow (target)

```
Upload → local validate/hash/dedup → (clone if duplicate: 0 AI)
      → local extract (PDF/DOCX/PPTX/TXT/SRT/VTT/YouTube)  [images: local OCR first]
      → local clean + local structure detection
      → BUDGET CHECK (per-user + global daily)  ── over budget → queue/deny, never blind-retry
      → chunk (structure-aware) 
      → for each chunk: callAi → acquireSlot PER HTTP ATTEMPT → provider (no model-fallback on quota)
                                   ↑ quota cooldown flag short-circuits all pending calls
      → teaching synthesis (1 call)
      → validate → recover (bounded, respects cooldown)
      → persist Study Notes
   [ASSESSMENT: disabled this phase]
```

---

## 26. Proposed Retry Strategy

- **Transient 429/5xx/network:** retry, but **each attempt consumes rate-limit budget** and the total is capped low (e.g. app-level 1 retry, provider-level 2) — *not* 2×4×2.
- **Timeout:** one model fallback attempt, then give up to the checkpoint layer (already good).
- **Quota (RESOURCE_EXHAUSTED / 402):** **no retry, no model fallback**; set global cooldown; pause into `waiting_for_ai`; resume after `Retry-After`/quota reset.
- **Malformed/model-incompatible (400/403/404):** no retry; fix config; alert.
- **Collapse the nesting:** define the *total* attempt budget for a logical call in one place, so app + provider layers can't multiply.

---

## 27. Proposed Quota Strategy

- **Detect once, back off globally:** first quota error → a shared cooldown (in-memory now, Redis later) with an expiry (honor `Retry-After`; for free-tier RPD, until Pacific-midnight reset — **UNKNOWN, verify Gemini's reset window**).
- **Stop probing two models** on quota.
- **Per-user daily budget** from `AiUsage` (index already exists) — return `429/402` with upgrade hint before spending.
- **Separate dev/prod keys**; use `AI_PROVIDER=mock` in dev/E2E.
- **Move to a paid Gemini tier** for real traffic (the free tier will never sustain multi-user generation regardless of code) — but do the code fixes first so paid spend isn't wasted.

---

## 28. Proposed Concurrency Strategy

- Keep `jobQueue CONCURRENCY` low, but make **all** AI calls (including explain/image/regenerate) flow through the *same* budget/limiter so nothing bypasses it.
- Ensure the rate limiter counts **real HTTP attempts** (§24.1).
- For multi-instance: shared Redis token bucket keyed to the provider key; distributed job queue; single leader for the recovery sweep. Until then, **one instance**.
- Tune `AI_GENERATION_CONCURRENCY`, `OPENROUTER_RPM_LIMIT`, `OPENROUTER_TPM_LIMIT` to the **real** key limits, and warn at boot if left at defaults.

---

## 29. Proposed Caching Strategy

- Keep the response cache; **raise hit rate** by normalizing prompt whitespace/field order before hashing, and by keeping system-prompt wording stable.
- Cache **explain** results per `(packageId, term, action)`.
- Consider caching **per-chunk** summaries keyed by chunk-text hash (independent of the surrounding document) so re-runs/near-duplicates reuse chunk work.
- Persist a longer TTL for expensive teaching outputs.

---

## 30. Proposed Study Notes Generation Strategy (fidelity-first, low-AI)

Your requirement: Study Notes ≈ **the full document + light teaching**, not a lossy summary. Recommendations:
- **Feed the model the full source text per chunk** (you already do) and instruct **"preserve and restructure, do not summarize/omit"** — verify `SUMMARY_RULES`/`STUDY_NOTES_RULES` actually say *preserve*, not *condense*. (`rules.js` contains a `FIDELITY_AUDIT_RULE` and `CONTENT_LENGTH_RULE` — confirm they target completeness, not brevity. **Needs a content review of `rules.js`.**)
- **Preserve tables/formulas/lists/headings** by passing structure markers (you do via `groupSectionsIntoChunks` `### title`) and requiring GFM tables + LaTeX in output (rules exist).
- **Reduce calls, not content:** the completeness comes from *input coverage* (all chunks) + *low output compression*, which is orthogonal to call count. So you can cut system-prompt/token waste and assessment calls **without** thinning notes.
- **Diagrams:** keep sending embedded raster images to the (single) teaching/chunk call; for vector diagrams, accept text description (local extraction can't reconstruct them — a known limitation).
- **One synthesis pass** to organize; avoid re-summarizing already-summarized chapters.

---

## 31. What Should Be Deterministic / Local (already is, keep)

File validation, SHA-256 hashing, dedup, PDF/DOCX/PPTX/TXT/SRT/VTT text extraction, YouTube transcript fetch, local image extraction, cleaning, heading/section/slide detection, keyword extraction, metadata, storage, merging, formatting, rendering, JSON repair. **All confirmed local today.**

## 32. What Should Use AI

Study Notes teaching/explanation (summary + core concepts + study notes); genuine image/diagram *understanding* only when the content is visual and not otherwise recoverable; (later) structure detection only for formats where rules fail.

## 33. What Should NOT Use AI (right now)

Quiz, flashcards, practice tasks, true/false, learning path, chat/explain — **defer/disable to save quota** this phase. Also: avoid AI for image OCR when local OCR suffices; never use AI for anything in §31.

---

## 34. Priority List

**P0 — critical (stop the bleeding):**
- P0-1 Count real HTTP requests in the rate limiter (move it below retries/fallbacks). *Files:* `ai/generation/callAi.js`, `ai/rateLimiter.js`, `ai/provider/openrouter.js` (`withRetry`/`attemptModel`), `ai/provider/gemini.js`.
- P0-2 Stop model fallback on quota; add a global quota cooldown. *Files:* `ai/provider/gemini.js`, `openrouter.js` (`chatComplete`), `ai/generation/callAi.js`, `ai/rateLimiter.js`.
- P0-3 Collapse nested retries to a single total budget. *Files:* `ai/pipeline/retryLoop.js`, `ai/pipeline/chunking.js` (`MAX_CHUNK_ATTEMPTS`), provider `withRetry`.
- P0-4 Per-user + global AI daily budget enforced pre-call. *Files:* `routes/packages.js`, new middleware/service, `models/AiUsage.js`, `services/subscription.js`.
- P0-5 Verify + fix env: real Gemini tier limits; `AI_PROVIDER`; fix `openrouter.js` `GEMINI_MODEL`-first bug. *Files:* `ai/provider/openrouter.js`, `server/.env`.

**P1 — important:**
- P1-1 Feature-flag ASSESSMENT off this phase. *Files:* `routes/packages.js` (`/generate-assessment`), client tabs.
- P1-2 Local-OCR-first for images (AI vision fallback). *Files:* `services/extract.js`, `ai/generation/chatAndExplain.js`, `routes/packages.js`.
- P1-3 Fix recovery-sweep double-enqueue (atomic claim). *Files:* `services/recoverySweep.js`.
- P1-4 Fix stranded assessment reconcile. *Files:* `services/reconcileJobs.js`, `routes/packages.js`.
- P1-5 Separate dev key / default `AI_PROVIDER=mock` in dev. *Files:* `.env`, `ai/provider/index.js`.

**P2 — improvement:**
- P2-1 Shrink/cache system prompt; right-size `maxTokens`. *Files:* `prompt/builders.js`, `prompt/rules.js`, `ai/generation/callAi.js`.
- P2-2 Cache explain + per-chunk-hash; normalize prompt for higher cache hits. *Files:* `responseCache.js`, `chatAndExplain.js`.
- P2-3 Cheaper model for OCR/explain. *Files:* `callAi.js`, provider selection.

**P3 — future:**
- P3-1 Durable queue + shared Redis rate limiter (multi-instance). *Files:* `jobQueue.js`, `rateLimiter.js`, recovery services.
- P3-2 Structured table/figure extraction for higher fidelity.
- P3-3 Automated Study-Notes fidelity/coverage check.

---

## 35. Exact Files/Functions to (eventually) Modify

- `ai/generation/callAi.js` — `callAi` (rate-limit placement, cooldown, budget hook, cross-provider gate).
- `ai/rateLimiter.js` — count real attempts; add quota cooldown state.
- `ai/provider/openrouter.js` — `withRetry`, `attemptModel`, `chatComplete`, `MODEL` env bug.
- `ai/provider/gemini.js` — `chatComplete` (drop quota model fallback), `attemptModel`.
- `ai/pipeline/retryLoop.js` + `ai/pipeline/chunking.js` (`MAX_CHUNK_ATTEMPTS`) + `ai/retryPolicy.js` — total attempt budget.
- `ai/generation/chatAndExplain.js` — image OCR (local-first), explain caching.
- `ai/generation/chunkedGeneration.js` — synthesis/recovery interplay with cooldown.
- `services/extract.js` — local OCR option.
- `routes/packages.js` — assessment flag, per-user budget, retry idempotency.
- `services/recoverySweep.js` / `services/reconcileJobs.js` — atomic claim, assessment reconcile.
- `prompt/builders.js`, `prompt/rules.js` — prompt size + fidelity wording.
- `server/.env` — provider/model/limit correctness.

---

## 36. Risks / Tradeoffs

- **Fewer retries** → slightly more transient failures surfaced; mitigated by checkpoints + recovery sweep.
- **Disabling quota model fallback** → loses the (rare) case where a per-model quota differs; acceptable for free/day quotas.
- **Local OCR** → lower quality than Gemini vision for complex diagrams; use as first pass with AI fallback.
- **Smaller system prompt** → risk of quality regression; A/B against current output before shipping.
- **Per-user budget** → free users may hit limits sooner; align with plan design.
- **Lower `maxTokens`** → risk of truncation on very long chapters; jsonrepair salvage + `assertNotTruncated` mitigate, but tune carefully.

---

## 37. Open Questions (UNKNOWN — needs verification)

1. **Your actual `.env`:** `AI_PROVIDER`, whether `OPENROUTER_API_KEY` is set, `OPENROUTER_MODEL`, `GEMINI_MODEL`, `OPENROUTER_RPM_LIMIT`/`TPM`. This determines whether OpenRouter/Gemma is even in your path.
2. **Your Gemini tier** and its real RPM/RPD/TPM and reset window (free vs paid). The code can't tell.
3. **Provenance of `google/gemma-4-*:free` logs** — a prior OpenRouter config or the auto-router? (Not the current default.)
4. Whether `generateSynthesisHalf("assessment")` / `ASSESSMENT_SYNTHESIS_SYSTEM_PROMPT` is reachable in the current on-demand path or legacy.
5. Whether `rules.js` (`FIDELITY_AUDIT_RULE`, `CONTENT_LENGTH_RULE`) instructs *preserve-everything* vs *summarize* — needs a content read for your fidelity goal.
6. Are you currently running more than one app instance anywhere (dev + prod on the same key)? That alone multiplies quota use.

---

## 38. Final Recommended Architecture Diagram

```
                         ┌──────────────────────────────────────────────┐
   Upload (HTTP)         │  LOCAL, DETERMINISTIC (no AI)                 │
   ───────────────────▶ │  validate → SHA-256 → dedup(clone=0 AI)       │
                         │  extract(PDF/DOCX/PPTX/TXT/SRT/VTT/YT)        │
                         │  [images: local OCR → AI vision only if weak] │
                         │  clean → structure/heading detection          │
                         └───────────────┬──────────────────────────────┘
                                         │ cleaned text + structure
                                         ▼
                         ┌──────────────────────────────────────────────┐
                         │  AI BUDGET GATE (per-user + global daily)     │
                         │  + GLOBAL QUOTA COOLDOWN flag                 │
                         └───────────────┬──────────────────────────────┘
                                         │ (only if budget & not cooling down)
                                         ▼
                         ┌──────────────────────────────────────────────┐
                         │  Study Notes generation (TEACHING only)       │
                         │  structure-aware chunks → callAi              │
                         │   • ONE shared, compact, cached system prompt │
                         │   • rate-limit slot PER REAL HTTP ATTEMPT     │
                         │   • retries: small total budget               │
                         │   • quota error → NO model fallback,          │
                         │       set cooldown, pause→waiting_for_ai       │
                         │  → teaching synthesis (1 call)                │
                         │  → validate → bounded recovery                │
                         └───────────────┬──────────────────────────────┘
                                         ▼
                         ┌──────────────────────────────────────────────┐
                         │  Persist Study Notes → poll (GET, no AI)      │
                         │  Response cache (30d) short-circuits repeats  │
                         └──────────────────────────────────────────────┘

   DISABLED THIS PHASE: quiz / flashcards / practice / true-false / learning-path / chat.
   SINGLE INSTANCE until Redis-backed shared queue + shared rate limiter exist.
```

---

# FINAL ANSWERS (A–G)

### A) Exactly how many AI calls per upload (happy path, no retries, single instance)

| Upload | Extraction AI | Teaching AI | Total at upload | + Deferred assessment (on tab open) |
|---|---|---|---|---|
| **One PDF, ≤40k chars** | 0 | 1 (single-call) | **1** | +1 (+recovery) |
| **One PDF, large/dense (>40k)** | 0 | N chunks + 1 synthesis, N = `ceil((chars/4 + imgs·258)/4000)` | **N+1** (e.g. 80k chars → ~5+1 = **6**) | +1 |
| **One DOCX** | 0 | 1 or N+1 (same rule) | **1 … N+1** | +1 |
| **One PPTX** | 0 | usually N+1 (slides → lots of text) | **N+1** | +1 |
| **One image (PNG/JPG)** | **1 (OCR)** | 1 (teaching, text usually small) | **2** | +1 |
| **Multi-file (M files)** | 1 per image file | always chunked: Σ chunk calls + 1 synthesis | **(Σ image OCR) + Σchunks + 1** | +1 |
- Plus **0–K recovery calls** (K = number of failed teaching sections, each 1 call).
- **Duplicate re-upload (same user, same content): 0 AI calls** (clone).

### B) Theoretical maximum AI (HTTP) calls after all retries/fallbacks
- **Per single logical call:** ~**8 HTTP requests** worst case (app-level 2 × provider `withRetry` 4) under sustained transient 429/5xx; ~4 under timeout; ~4 under true quota (with cross-provider).
- **Per dense chunked upload:** e.g. 5 chunks + 1 synthesis + 3 recovered sections, transient-429 storm → `(5+1+3) × 8 ≈ 72 HTTP requests` from one upload, admitted through only ~9 rate-limiter slots (the undercount).
- True quota exhaustion short-circuits via `abortState`, so the 8× storm is a *transient-error* effect — i.e., caused by a too-low RPM, not by real quota.

### C) Maximum simultaneous AI requests
- **Logical:** rate limiter serializes admission (≈1 admitted at a time), window-capped at `OPENROUTER_RPM_LIMIT` (default 10). Job queue caps generations at **2** concurrent; within a job, **2** chunks / **3** recovery in flight; explain/image/regenerate run in the request path (bypass the job queue but not the limiter).
- **Real HTTP:** because retries/fallbacks fire beneath the limiter, actual concurrent/near-simultaneous HTTP requests can reach **~8× the limiter's belief** — the key reason you exceed Gemini's RPM.

### D) The single biggest reason you hit quota/rate limits
**Your Gemini free-tier limit is low, and the architecture spends requests against it far faster than the limiter thinks — because retries and model fallbacks fire *beneath* the one rate-limit checkpoint, and model fallback (`flash→flash-lite`) keeps probing an already-exhausted account.** Net: real RPM/RPD is a multiple of what the limiter accounts for, so you trip Gemini's limit and then *retry into it*.

### E) The 5 most important architectural changes
1. **Make the rate limiter count real HTTP attempts** (move it below retries/fallbacks). 
2. **On quota errors: no model fallback; set a global cooldown; pause — don't re-probe.**
3. **Collapse nested retries into one small total attempt budget.**
4. **Enforce a per-user + global daily AI budget before spending; use a separate dev key / mock in dev.**
5. **Disable ASSESSMENT (and prefer local OCR for images) this phase; verify/fix env (tier limits + the `openrouter.js` model-id bug).**

### F) Is Gemini the problem, or your architecture?
**Both, but the architecture is the fixable half.** Gemini's **free tier is a genuine hard ceiling** that no code change fully removes — for real multi-user traffic you will need a paid tier (**verify your exact limits — UNKNOWN**). However, your application is **unnecessarily consuming quota** through the amplifiers above (retry-beneath-limiter, quota model fallback, nested retries, per-chunk large prompts, assessment + image AI you don't need yet, no per-user cap). **On a paid key with the P0 fixes, the quota/rate-limit errors should largely disappear; without the fixes, you'll simply pay to hit the wall more slowly.**

### G) Proposed target architecture (AI as low as possible, notes stay high-quality)
Keep everything local except Study-Notes teaching (see §24, §30, §38). Concretely: local extraction/structure/dedup (already done) → **budget + cooldown gate** → structure-aware chunks with **one compact, cached system prompt** → `callAi` that **acquires budget per real HTTP attempt**, **doesn't model-fallback on quota**, and uses a **small total retry budget** → single synthesis → bounded recovery → persist. **Assessment and chat disabled this phase.** Fidelity is preserved because completeness comes from *full input coverage + low output compression*, which is independent of call count — so you cut AI usage (fewer avoidable calls, no retry storms, no wasted fallbacks) **without** thinning the notes. Move to Redis-backed shared queue + limiter only when you need multiple instances; until then, run one.

---

*End of audit. No source code was modified. Items marked UNKNOWN require checking your `.env` and Gemini console before implementation.*
