# Remove the Structure-Detection AI Call — Design Spec

## Context

This is Phase 1 of a larger, user-approved decomposition of an "AI Pipeline Optimization" request (priority
order: reliability, speed, cost, study quality, architecture — see the phase list tracked in this session).
Phases 2-6 (prompt compression, a deterministic output post-processor, chunking improvements, retry/JSON
strategy refinement, and a final review pass) are separate sub-projects with their own specs, out of scope
here. This phase is scoped to the AI pipeline only — the two "Proposed" ADRs (durable job queue, object
storage) are explicitly excluded from this whole redesign per an earlier scoping decision.

## Goal

`StructuredLecture` (introduced by `docs/superpowers/specs/2026-07-28-structured-lecture-json-design.md`)
currently runs a real AI call — `detectStructureAndClassify()` in `structureDetectionAi.js` — on every single
upload, either in "full" mode (raw text → chapters + block classification) or "classify-only" mode (known
layout sections → block classification only). Its output (`chapters`, `blocks`, `keywords`) is written to
Mongo but **never read by anything else in the codebase today** — only the independently-computed, non-AI
`contentHash` (SHA-256 of cleaned text, `services/structuredLecture.js`) is ever queried, for per-user upload
dedup/clone matching.

This phase removes that AI call entirely, replacing it with the deterministic paths the codebase already has
(rule-based layout extraction, a frequency/casing keyword heuristic, and a single-block wrapper) — eliminating
one full AI call, ~45s of timeout budget, and ~4000 output tokens from every upload, with zero functional loss
today, since nothing consumes the removed call's output.

## Non-Goals

- Changing `contentHash` dedup, `findClonablePackage`/`cloneCompletedPackage`, or anything else in
  `services/structuredLecture.js` — untouched, already deterministic.
- Changing the layout extractors (`layoutExtraction.js`) — already rule-based, untouched.
- Building the future consumer this groundwork was originally laid for (generation reading from
  `StructuredLecture` instead of raw text). The original spec named this as a future sub-project; it remains
  one. If that sub-project happens later, it will need its own purpose-built classification call at that
  time — this phase does not attempt to preserve classification quality for that hypothetical future use,
  per an explicit scoping decision (removing the call outright, not deferring/making it lazy).
- Any change to `StudyPackage`, `routes/packages.js`'s upload flow, or `dedupOrBuildStructure()`'s control
  flow beyond reading the new `detectionMethod` value it already logs.

## Current State (verified against actual code)

- `buildStructuredLecture({owner, cleanedText, sourceType, fileBuffer, isSingleFile}, ctx)`
  (`src/ai/pipeline/buildStructuredLecture.js`):
  1. Computes `contentHash` via `hashCleanedText()` — deterministic, unchanged.
  2. For a single-file docx/pptx/pdf upload, tries a rule-based layout extractor
     (`extractDocxStructure`/`extractPptxStructure`/`extractPdfStructure`); a thrown error is treated as "no
     usable layout" (caught, logged, falls through) rather than propagating.
  3. Calls `detectStructureAndClassify({text, knownSections, sourceType}, ctx)`:
     - If `knownSections` came from layout extraction: **classify-only mode** — the AI call receives the
       already-known section titles/text and returns per-section block classifications only;
       `mergeClassifiedSections()` then wraps each known section as its own one-section chapter (a flat
       1:1 section→chapter mapping already exists here, regardless of AI).
     - Otherwise (txt/md/srt/vtt/youtube, multi-file, or layout extraction failed): **full mode** — the AI
       call receives the raw cleaned text and returns its own `chapters`/`keywords` from scratch.
  4. If that AI call throws (timeout, quota, malformed JSON) for either mode, falls back to
     `singleBlockFallback(cleanedText)` — wraps the entire cleaned text as one chapter → one section → one
     `{type: "prose"}` block, with keywords from `extractKeywordsFallback()` (a deterministic
     frequency/casing heuristic, capped at 20 terms, already used today purely as this failure fallback).
  5. Saves a `StructuredLecture` document with `detectionMethod: "layout"|"ai"` and
     `detectionFallback: true` only when step 4's fallback fired.
- `StructuredLecture` model (`src/models/StructuredLecture.js`): `detectionMethod` enum is `["layout", "ai"]`;
  `detectionFallback` is a plain boolean, default `false`.
- `dedupOrBuildStructure()` (`src/routes/packages.js:296-314`) is the only caller of `buildStructuredLecture`,
  invoked from 3 upload entry points (transcript/txt, YouTube, files). It logs
  `` `Structure detected (${structured.detectionMethod}${structured.detectionFallback ? ", fallback" : ""})` ``
  — the only place either field is read outside the model/builder themselves.
- `callAi.js`'s `MAX_OUTPUT_TOKENS`/`CALL_TIMEOUT_MS` maps carry a `structure: 4000`/`structure: 45000` entry
  used only by this call.
- Confirmed via repo-wide grep: no route, service, or client code reads `StructuredLecture.chapters`,
  `.keywords`, `.detectionMethod`, or `.detectionFallback` for anything other than the log line above.

## Decisions

**1. Layout path: build chapters directly from known sections, no AI.**
When layout extraction succeeds, skip the classify-only AI call and build the same flat 1:1
section→chapter shape the AI path already produced, using only what the layout extractor gave us: each
known section `{title, order, text}` becomes one chapter `{title, order, sections: [{title, order: 0,
blocks: [{type: "prose", text}]}]}`. This is a direct port of what `mergeClassifiedSections()` already did
structurally, minus the per-block `type` classification (which nothing consumes) and minus the AI round-trip.

**2. Non-layout path: `singleBlockFallback()` becomes the direct path, not an error fallback.**
For txt/md/srt/vtt/youtube, multi-file uploads, or a single-file upload whose layout extractor found no
usable headings/threw — call `singleBlockFallback(cleanedText)` directly. No behavior change to this
function itself; it simply becomes reachable without an AI call failing first.

**3. Keywords: always the existing heuristic, never AI.**
`extractKeywordsFallback()` runs unconditionally for both paths above. No new keyword logic — this function
already exists and was already judged "genuinely good enough" as a fallback; it becomes the only path.

**4. `detectionMethod` enum gains `"heuristic"`, `"ai"` stays for historical rows only.**
New documents get `"layout"` (layout extraction succeeded) or `"heuristic"` (single-block path used) —
`"ai"` is kept in the Mongoose enum so existing documents written before this change remain valid on any
future read/re-save, but no code path writes it going forward. No data migration needed since no existing
row's stored value changes meaning retroactively — old `"ai"` rows are simply historical.

**5. `detectionFallback` stays, repointed in meaning.**
Still a boolean on the document, still `true` exactly when `detectionMethod !== "layout"` (i.e., the
single-block heuristic path was used) — this preserves the one external read site
(`routes/packages.js`'s log line) without a code change there, even though the *reason* for the flag being
true is now "no layout signal available" rather than "the AI call failed."

**6. Delete the dead code outright, not just stop calling it.**
`structureDetectionAi.js`, `structureDetectionAi.test.js`, and `prompt/structurePrompt.js` (confirmed via
grep to have no other consumer) are deleted, not left unused — matching the codebase's own standard of not
leaving dead code behind "in case it's needed later." The `structure` entries in `callAi.js`'s per-call-type
budget maps are removed for the same reason.

## Data Flow (after this change)

```
Upload → extraction → cleaning (unchanged)
  → SHA-256 hash of cleaned text → dedup key (unchanged)
      → matches existing StructuredLecture for this owner? → yes: clone path (unchanged)
      → no: continue
  → sourceType is pdf/docx/pptx, single-file → attempt code-only layout extraction
      → usable sections found → build chapters directly from those sections (Decision 1)
         (detectionMethod: "layout", detectionFallback: false)
      → no usable sections / extractor threw / not a layout-eligible sourceType/multi-file →
         singleBlockFallback(cleanedText) (Decision 2)
         (detectionMethod: "heuristic", detectionFallback: true)
  → keywords via extractKeywordsFallback() in both branches (Decision 3)
  → Assemble StructuredLecture, save (no AI call anywhere in this flow)
  → StudyPackage created/updated with structuredLectureId reference (unchanged)
```

## Error Handling

There is no longer an AI call in this path to fail. The only remaining failure mode is a layout extractor
throwing on a corrupted single-file buffer — already handled today (caught, logged, treated as "no usable
layout," falls through to Decision 2's deterministic path). No new error handling is introduced; one
existing failure mode (AI call throwing) is removed by construction.

## Testing / Verification Approach

Per this session's decision to treat the repo's actual Vitest setup as ground truth (CLAUDE.md's "no test
suite exists" claim is stale — 10 `*.test.js` files already exist under `server/src/`):

- Rewrite `buildStructuredLecture.test.js` to drop all `detectStructureAndClassify` mocking. New cases:
  - Layout path (docx/pptx/pdf with usable headings) → asserts the chapter-per-section shape built directly
    from `knownSections`, `detectionMethod: "layout"`, `detectionFallback: false`, no AI import referenced.
  - Non-layout path (txt/image/multi-file, or layout extractor returns `null`/throws) → asserts
    `singleBlockFallback`'s exact shape, `detectionMethod: "heuristic"`, `detectionFallback: true`.
  - Keywords assertion in both cases comes from `extractKeywordsFallback()`'s real output for a small fixed
    input string (deterministic, so this can be a real assertion, not a mock).
- Delete `structureDetectionAi.test.js` (its subject no longer exists).
- No integration/manual-verification step is needed for an AI call, because after this change there is no
  AI call left in this file to verify.

## Impact Summary

- One fewer AI call per upload (was: always, for every upload of every source type).
- ~45s of timeout budget and ~4000 max output tokens removed from the per-upload critical path.
- One less failure mode (AI timeout/quota/malformed-JSON during structure detection) — directly serves the
  reliability priority this whole redesign is ordered by.
- No functional regression: nothing today reads the removed call's output.
