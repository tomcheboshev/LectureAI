# Study Notes Redesign — Implementation Spec

**Status:** Active implementation in progress. Supersedes `STUDY_NOTES_SPEC.md` on every point where they
disagree; that document's still-valid content (formula/markdown/table/callout rendering contracts,
validation pipeline) is unchanged and not repeated here. Reference artifact:
[`docs/reference/study-notes-reference.pdf`](reference/study-notes-reference.pdf) (+ its source,
`study-notes-reference.html`) — the visual/content bar every generated Study Notes page should be judged
against.

---

## 1. Root causes (from the full-codebase audit)

1. **A working, deterministic (non-AI) document-structure detector already exists and is disconnected from
   generation.** `server/src/ai/pipeline/layoutExtraction.js` detects real chapter/section boundaries —
   DOCX via mammoth's native Heading-style→HTML mapping, PPTX via officeparser's title-placeholder AST
   nodes, PDF via a font-size-ratio heuristic over `pdfjs-dist` text items — and `buildStructuredLecture.js`
   saves the result to a `StructuredLecture` document. But nothing downstream ever reads it back:
   `routes/packages.js`'s `generateFromExtractedSources` calls `generateTeachingOnly`/
   `generateStudyPackageChunked` with the flat `extracted_text` from `services/extract.js`'s plain-text
   extractors, never with `StructuredLecture.chapters`. The AI has to re-invent chapter boundaries from an
   unstructured wall of text on every generation, and `chunking.js`'s char-count splitter cuts chunks blind
   to real section boundaries. This is the primary cause of output not resembling the source's actual
   organization, and of chunk-boundary content loss.
2. **`StructuredLecture`'s block-type taxonomy is unused.** The schema already supports
   `type: "definition"|"formula"|"table"|"code"|"procedure"|"algorithm"|"warning"|"important_note"|"prose"`,
   but `buildStructuredLecture.js` only ever emits `"prose"` (the AI classification call that used to type
   blocks was removed for cost reasons and never replaced with a deterministic classifier).
3. **The schema is not thin.** `CHAPTER_CORE_FIELDS` (`prompt/schema.js`) already carries `formulas[]`,
   `algorithms_or_processes[]`, `diagrams_or_tables_explained[]`, `code_examples[]`, `images[]`. Content
   thinness is a symptom of one AI call being asked to both *read* an entire flat document and *write* the
   full enriched output in one pass under token/time pressure — not a missing-field problem.
4. **Visual density, not a rendering defect.** `StudyPackagePage.vue`'s Summary tab wraps up to 8 chapter
   fields (`key_idea`, `easy_explanation`, `advanced_explanation`, `real_world_analogy`, `formulas`,
   `common_mistakes`, `memory_trick`, `exam_tip`) each in its own colored `InfoCard`, regardless of whether
   the content is actually noteworthy. Only `description` is capped at `.rich-content-block`'s 75ch reading
   width; every other field stretches to the ~1300px content column, producing an inconsistent
   narrow-prose/full-bleed-box rhythm that reads as "huge empty areas" and "difficult to study from."

---

## 2. Architecture decision

**Keep the existing Node/Express pipeline, provider abstraction, rate limiter, recovery manager, JSON
repair, checkpointing, and response cache exactly as they are.** This is a *wiring + rendering* redesign,
not a rewrite: connect the already-built deterministic structure detector into generation, extend it to
classify blocks deterministically where cheap, and rework the frontend's visual language. No new AI call is
added anywhere in this spec.

```
SOURCE FILE
  → FILE HASH / DEDUP                          (unchanged — services/structuredLecture.js)
  → TEXT + LAYOUT-STRUCTURE EXTRACTION          (unchanged — layoutExtraction.js; NOW ACTUALLY CONSUMED)
  → DETERMINISTIC BLOCK TYPING (regex/heuristic) (NEW — small, code-only, see §3)
  → STRUCTURED LECTURE (chapters → sections → typed blocks)
  → CHUNK BY DETECTED SECTION, NOT CHAR COUNT   (NEW — chunking.js gets a structure-aware path)
  → AI ENRICHMENT (existing TEACHING call(s), prompt now told the material IS already organized)
  → VALIDATION / REPAIR                         (unchanged — packageValidator.js, recoveryManager.js)
  → RENDER                                      (redesigned — see §5)
```

## 3. Deterministic block classification (new, small, no AI)

Added to the layout-extraction path only (`buildStructuredLecture.js`), operating on already-detected
section text — never a new AI call, never touching the fallback single-block path:

- **Formula-heavy line/paragraph:** a line whose ratio of math-symbol characters (`=`, `+`, `-`, `^`, `_`,
  Greek letters, `∑ ∫ √`, or an existing LaTeX-looking `\command`) to total characters exceeds a threshold →
  `type: "formula"`.
- **Code block:** a paragraph matching common source-code signatures (indentation runs, `{`/`}`/`;`
  density, keyword sets per common languages) → `type: "code"`.
- **Table:** already-tab/pipe-delimited text or a run of short, column-aligned lines → `type: "table"`
  (reuses the same table-line heuristics `chunking.js`'s Markdown-table detector or `useMarkdown.js`'s
  `TABLE_ROW_RE`/`TABLE_SEPARATOR_RE` already implement — do not write a second implementation).
- **Definition:** a sentence matching a small set of definitional patterns ("X is defined as…", "X refers
  to…", "X: <noun phrase>" at a section's opening line).
- Everything else stays `"prose"` — this classifier is intentionally conservative; a block it can't
  confidently type is prose, not a wrong type.

This is genuinely optional-but-cheap enrichment of the `StructuredLecture` record. The AI generation prompt
does **not** depend on it being perfect — it's a hint, not ground truth: the prompt still asks the model to
verify/produce the right `CHAPTER_CORE_FIELDS` sub-structures (`formulas[]`, `code_examples[]`, etc.)
regardless of how a source block was pre-tagged.

## 4. Chunking and prompt changes

- `chunking.js` gains a structure-aware split path: when a source has a `StructuredLecture` with
  `detectionMethod: "layout"`, split work items **by chapter/section boundary** (one chunk per detected
  section, or grouped up to `CHUNK_MAX_INPUT_TOKENS` when many short sections exist), instead of
  `splitTextIntoChunks`'s blind character-count slicing. The heuristic single-block fallback path is
  unchanged (still char-count split — there's no structure signal to use there).
- Each chunk's prompt receives the section's **already-known title and order** and is told explicitly: *"this
  is one section of an already-organized document — preserve its title and place in the sequence; do not
  invent a different topic boundary."* This directly targets root cause #1.
- No change to `MAX_CHUNK_ATTEMPTS`, `CHUNK_CONCURRENCY`, the rate limiter, or the response cache — reused
  as-is.

## 5. Frontend redesign (Summary + Notes tabs)

Matches the reference document's restraint:

- **One reading measure for the whole chapter**, not just `description`: wrap the entire chapter body — the
  `description`, InfoCard fields, formulas, examples, lists — in one `.rich-content-block`-width container,
  so the page reads as one consistent column instead of alternating narrow/full-bleed blocks.
- **Callouts become the exception, not the default.** Only `common_mistakes`, `exam_tip`, and a genuinely
  present `memory_trick` remain boxed callouts (mistake/exam/tip — 3 accent colors max per chapter, matching
  the reference's "definition/mistake/tip, nothing else" palette). `key_idea`, `easy_explanation`,
  `advanced_explanation`, and `real_world_analogy` render as plain typographic sections (a small-caps label
  + paragraph, no background fill, no border) — hierarchy through type, not through boxes.
  `formulas[]` keep a neutral (not colored) formula block matching the reference's `.formula-block`.
- **Palette:** one primary accent (existing `--color-primary`) for emphasis/definition, plus `mistake`
  (red) and `tip`/`exam` (existing amber/purple) reserved for their specific callouts only — no other field
  gets its own hue.
- Notes tab: unchanged from the prior redesign pass (`§21 item 2`, already shipped) — it already matches
  this spec's "revision view" framing.

## 6. Explicitly out of scope for this pass

- Rewriting `prompt/schema.js` field shapes — the schema is already sufficient (see root cause #3); no
  schema migration.
- A general-purpose OCR/vision structure detector for scanned/image-only PDFs — `layoutExtraction.js`'s
  font-size heuristic only works on real PDF text layers, which is the common case; scanned documents keep
  falling back to the existing single-block heuristic path.
- Cross-subject block-type taxonomies beyond §3's four types — `CHAPTER_CORE_FIELDS`' existing per-subject
  fields (`code_examples`, `formulas`, `diagrams_or_tables_explained`) already carry subject-specific
  richness; this pass does not add new schema fields.
