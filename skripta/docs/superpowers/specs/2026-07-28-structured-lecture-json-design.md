# Structured Lecture JSON — Design Spec

## Goal

Introduce a deterministic intermediate representation — the `StructuredLecture` — that sits between file
extraction and AI generation. Today, extracted-and-cleaned text goes straight into the prompt as a flat
string; the AI infers all chapter/section structure and content classification itself, every time, as part
of the same call that also writes the study content. This sub-project moves structure detection and content
classification out of that call and into a separate, minimal, mostly-deterministic step whose output every
future generation phase (Study Notes, quiz, flashcards, practice tasks, etc. — each its own later
sub-project) can consume instead of raw text.

This is the first of several independent sub-projects decomposed from a larger "AI Pipeline V2" request. It
covers the original spec's Phase 1 (file processing / structure detection / content classification), Phase 2
(the Structured Lecture JSON itself), and the file-dedup half of Phase 10 (caching) — those three turned out
to be one mechanism, not three.

## Non-Goals (explicitly deferred to future sub-projects)

- Renaming `summary` → "Study Notes" or changing how chapter content is generated/written — Phase 3, untouched here.
- Flashcard/quiz/practice-task generation logic — Phases 4-6, untouched here. They will *consume*
  `StructuredLecture` once it exists, but that wiring is a separate sub-project.
- Learning Path restructuring — Phase 7. The existing flat, one-node-per-chapter implementation
  (`useLearningPathProgress.js`) is untouched.
- Chat / RAG-style retrieval — Phase 8. No chat feature exists today (confirmed removed, not partial); out of
  scope here.
- Partial regeneration granularity changes — Phase 9. `sectionGeneration.js`'s one-section-at-a-time model is
  untouched; a future sub-project can use `StructuredLecture` to regenerate one *chapter* instead.
- Cross-user / global content-hash caching — only per-user dedup is in scope (see Decisions below).

## Current State (grounded in the actual codebase, not assumed)

- **File validation** already exists and is kept as-is: magic-byte signature verification
  (`routes/packages.js`'s `verifyFileSignature()`), hard caps (250MB/file, 50 files/request at the multer
  level), plan-based limits from `services/subscription.js`.
- **No SHA-256 hashing or duplicate-upload detection exists anywhere.** The only hash-related code in the
  repo is HMAC-SHA256 for auth tokens (unrelated) and a SHA-1 exact-duplicate check for embedded *images*
  inside one file (`ai/pipeline/imageFilter.js` — also unrelated to upload-level dedup).
- **Extraction** (`services/extract.js`) returns **plain flat text only** for every source type — PDF via
  `pdf-parse`, DOCX via `mammoth.extractRawText()`, PPTX via `officeparser`'s `ast.toText()`. No tables,
  formulas, or code blocks are extracted as structured data today. Images are already extracted separately
  and structurally (`{buffer, mimeType, ordinal, label}` per image, with slide/page labels).
- **Text cleaning already exists** (`ai/pipeline/textCleaning.js`'s `cleanExtractedText()`) — de-hyphenation,
  control-char stripping, whitespace/blank-line collapsing. This step is kept as-is; `StructuredLecture` is
  built from its output, not from raw extraction.
- **No document structure detection exists.** `ai/pipeline/chunking.js` only does size-based splitting on
  paragraph boundaries — it has no concept of headings or chapters. All structure in a generated package
  today is inferred by the AI from raw text, inside the same call that writes the content.
- **No structured intermediate representation exists at all.** The pipeline today is: extract → clean →
  (optionally chunk by size) → straight into the generation prompt as a string.
- **Four of the app's input types carry no layout metadata whatsoever**: plain text/Markdown paste, SRT/VTT
  subtitle files, and YouTube transcripts. Unlike PDF/DOCX/PPTX, there is no heading style, slide title, or
  font-size signal for code to detect a chapter boundary from — this is why structure detection can't be
  100% rule-based for every input type (see Decisions).

## Decisions

**1. Duplicate detection: per-user, reuse-on-match.**
SHA-256 hash of the *cleaned* text (not raw bytes — two uploads that extract to identical cleaned text should
dedup even if the source files differ byte-for-byte, e.g. a re-saved PDF). Scoped per-user only — a different
user uploading the same textbook chapter gets their own independent package; no cross-user content sharing,
no privacy questions. On a hash match against the same owner's existing `StructuredLecture`, the upload
short-circuits: no extraction, no cleaning, no structure detection, no generation — the existing
`StudyPackage` is returned/linked immediately.

**2. Structure detection: hybrid, one narrow AI call for unstructured inputs.**
For PDF/DOCX/PPTX, structure detection is pure code where the format's own metadata provides a real signal
(see Open Technical Question below for exactly what signal each library exposes). For plain text, SRT/VTT,
and YouTube transcripts — which have no such signal — one small, narrow AI call determines chapter/section
boundaries. This call's job is *only* finding structure, not writing content; it is far smaller in
input/output size than today's full generation call.

**3. Content classification shares the same AI call as structure detection.**
Rather than a second round-trip, the same narrow call (for unstructured inputs) also tags each detected
section/chunk with a coarse content type (definition, formula, example, algorithm, procedure, table, code,
warning, important-note, or plain prose). For PDF/DOCX/PPTX inputs where structure came from code, content
classification still needs this same call (classification itself has no reliable format-metadata signal even
when structure does) — so in practice, every input type gets exactly one classification-purpose AI call, and
structured inputs additionally get code-only boundary detection layered on top.

**4. Storage: a new `StructuredLecture` model, not a `StudyPackage` field.**
Keyed by `{owner, contentHash}`. Kept as its own document (not embedded in `StudyPackage`) because it's a
reusable artifact: the per-user dedup in Decision 1 needs to look it up independent of any specific package,
and future sub-projects (chapter-level regeneration, chat context retrieval) will want to query it directly
without loading a full `StudyPackage`. `StudyPackage` gains a reference field (`structuredLectureId`) instead
of duplicating the content.

## Structured Lecture JSON Shape

```js
{
  owner: ObjectId,
  contentHash: String,        // SHA-256 of cleaned text, unique per {owner, contentHash}
  sourceType: String,         // "pdf" | "docx" | "pptx" | "text" | "srt" | "vtt" | "youtube"
  chapters: [
    {
      title: String,
      order: Number,
      sections: [
        {
          title: String | null,   // null when the source had no sub-heading at this level
          order: Number,
          blocks: [
            {
              type: String,       // "prose" | "definition" | "formula" | "example" | "algorithm"
                                   // | "procedure" | "table" | "code" | "warning" | "important_note"
              text: String,
              // present only when type === "table":
              tableData: { headers: [String], rows: [[String]] } | undefined,
            },
          ],
        },
      ],
    },
  ],
  keywords: [String],           // extracted terms, code-only (simple frequency/casing heuristics — no AI)
  detectionMethod: String,      // "layout" | "ai" — which path produced the structure, for debugging/QA
  detectionFallback: Boolean | undefined, // true only when the AI structure call failed and the safe
                                           // single-block fallback (see Error Handling) was used instead
  createdAt: Date,
  updatedAt: Date,
}
```

Notes on fields deliberately **not** included yet, versus the original spec's example JSON: `concepts`,
`relationships`, and cross-references between blocks are not part of this sub-project's output — those are
higher-level derived data that future generation phases (which don't exist yet) would build, not something
structure/classification detection itself produces. `images` are intentionally excluded from this shape too:
they're already extracted and stored structurally by the existing pipeline and don't need to be duplicated
here — `StudyPackage` keeps its existing image handling untouched.

## Data Flow

```
Upload
  → File validation (existing, unchanged)
  → Extraction (existing, unchanged) → Text cleaning (existing, unchanged)
  → SHA-256 hash of cleaned text → dedup key
      → matches existing StructuredLecture for this owner?
          → yes: skip everything below, link StudyPackage to the existing StructuredLecture
          → no: continue
  → Structure + classification:
      sourceType is pdf/docx/pptx → attempt code-only layout extraction
          → produced usable structure? → done (detectionMethod: "layout")
          → format had no usable layout signal (e.g. a scanned PDF with no heading styles) → fall through to AI path
      sourceType is text/srt/vtt/youtube, or layout extraction fell through →
          one narrow AI call → structure + content-type tags (detectionMethod: "ai")
  → Assemble StructuredLecture, save
  → StudyPackage created/updated with structuredLectureId reference
  → (existing generation pipeline, unmodified in this sub-project, still runs against raw cleaned text —
     wiring generation to consume StructuredLecture instead is a future sub-project)
```

## Error Handling

- The narrow structure-detection AI call fails, times out, or returns unparseable output → fall back to a
  single chapter containing one section with all cleaned text as one `"prose"` block
  (`detectionMethod: "ai"` is still recorded, with a `detectionFallback: true` flag added to the document).
  This never blocks the upload — matches the existing codebase pattern of soft-failing into a safe default
  rather than throwing (`packageValidator.js`/`recoveryManager.js`'s existing philosophy).
- Code-only layout extraction that produces zero detected headings (e.g. a PDF exported with no styled
  headings at all) is treated as "no usable layout signal" and falls through to the AI path — not saved as a
  single-chapter structured lecture, since the AI path can likely still find topical boundaries a heading
  scan couldn't.

## Testing / Verification Approach

No test suite exists on the frontend; the backend has a baseline Vitest suite (`server/*.test.js`, added in
an earlier session) that this sub-project should extend, not bypass:
- Unit tests for the SHA-256 hashing + per-user dedup lookup logic (mocked `StructuredLecture` queries).
- Unit tests for whatever code-only layout-extraction function is added, using small fixture files with and
  without heading styles.
- Unit tests for the fallback path (AI call throws/times out → single-block fallback shape).
- The narrow structure-detection AI call itself is integration-tested manually (real small transcript →
  inspect the resulting `StructuredLecture` document), consistent with how this codebase already treats AI
  calls (no existing test mocks AI provider responses for the main generation pipeline either).

## Open Technical Question (to resolve while writing the implementation plan, not a product decision)

Whether `pdf-parse`, `mammoth`, and `officeparser` can yield heading-level/slide-level structure today, or
only the flat text currently used (`extractRawText()`/`ast.toText()`). Concretely:
- `mammoth` has a documented `convertToHtml()` mode that preserves heading styles (`<h1>`/`<h2>` etc.) — needs
  confirming against the installed version and it actually maps Word's built-in heading styles correctly.
- `pdf-parse` alone likely can't give font-size-per-text-item; `pdfjs-dist` (already a dependency, used
  elsewhere in `extract.js` per `server/CLAUDE.md`) may expose per-item font size/position for a heading
  heuristic — needs confirming against the actual API surface already in use.
- `officeparser`'s `ast` structure needs inspecting for whether slide titles are already distinguishable from
  slide body text, or whether `ast.toText()` is the only extraction path currently wired up.

This will be resolved by reading the actual library code/typings during plan-writing, before any
implementation step is written — per this project's "no placeholders" planning rule, the plan can't say
"detect headings somehow"; it needs the real function calls.
