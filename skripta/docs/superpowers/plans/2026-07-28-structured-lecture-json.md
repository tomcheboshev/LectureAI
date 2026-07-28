# Structured Lecture JSON Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Introduce a deterministic `StructuredLecture` intermediate representation between file
extraction and AI generation, with per-user content-hash dedup and hybrid (rule-based where possible,
one narrow AI call otherwise) structure/content-type detection — sub-project 1 of the "AI Pipeline V2"
decomposition. Full context: `docs/superpowers/specs/2026-07-28-structured-lecture-json-design.md`.

**Architecture:** A new `StructuredLecture` Mongoose model, keyed by `{owner, contentHash}`. Three new
rule-based structure extractors (DOCX via `mammoth.convertToHtml()`'s heading tags, PPTX via
`officeparser`'s already-distinguished slide-title nodes, PDF via a `pdfjs-dist` font-size heuristic) feed
a shared orchestrator that falls through to one narrow AI call when a format has no usable layout signal.
That same AI call also does content-type classification for every input — including layout-structured
ones — in a "classification-only" mode that respects already-known section boundaries instead of
re-inventing them. Wired into all three existing upload paths (`/generate`, `/from-youtube`,
`/from-files`) right after the existing extraction+cleaning step; on a per-user hash match, the new
upload short-circuits by cloning the matched sibling `StudyPackage`'s already-generated content (same
pattern the existing `/duplicate` route already uses) instead of re-running structure detection or
generation.

**Tech Stack:** Node/Express/Mongoose (ESM), existing `mammoth`/`officeparser`/`pdfjs-dist` dependencies
(no new npm packages), existing `ai/provider` abstraction + `callAi()` helper for the new AI call.

## Global Constraints

- No new npm dependencies — `mammoth`, `officeparser`, `pdfjs-dist`, `jszip` are already installed and
  sufficient (verified against their actual installed source during plan-writing, not assumed).
- No changes to `client/` in this plan — this is a backend-only sub-project. The frontend never reads
  `StructuredLecture` yet (nothing consumes it outside this plan's own dedup-clone path).
- No changes to the existing TEACHING/ASSESSMENT generation calls (`fullGeneration.js`,
  `chunkedGeneration.js`) — they still read raw cleaned text exactly as today. Wiring generation to
  consume `StructuredLecture` instead of raw text is explicitly a future sub-project.
- **Scope boundary decided during plan-writing** (not covered by the spec, resolved here): the rule-based
  layout path (Tasks 4-6) applies only to **single-file** PDF/DOCX/PPTX uploads. Any multi-file upload,
  and any input that is plain text/SRT/VTT/YouTube/pasted-transcript, goes through the AI structure-
  detection call (full mode) on the combined/cleaned text — merging heterogeneous per-file layout
  structures into one coherent multi-source `StructuredLecture` is a materially harder problem out of
  scope for this sub-project.
- Every AI call goes through `ai/generation/callAi.js`'s `callAi()` — never a provider client directly
  (per `server/CLAUDE.md`'s AI Rules).
- Every AI response goes through `extractJson()` (`ai/pipeline/jsonRepair.js`) before use — never trust
  raw text.
- Every AI call is logged via `logAiUsage()` (`ai/usageLogger.js`) with a real `kind`.
- New Mongoose indexes are declared via `.index()` in the schema file (matching `StudyPackage`'s own
  pattern) — this codebase relies on Mongoose's boot-time `autoIndex`, not a migration, for a brand-new
  collection's indexes. A migration is only needed for backfilling data on an *existing* collection,
  which doesn't apply here (`StructuredLecture` is new).
- Field/function names below are used consistently across every task — a later task never invents a
  different name for something an earlier task already defined.

---

## Task 1: `StructuredLecture` Mongoose model

**Files:**
- Create: `server/src/models/StructuredLecture.js`

**Interfaces:**
- Produces: `StructuredLecture` model (default export), with fields `owner`, `contentHash`, `sourceType`,
  `chapters` (array of `{title, order, sections: [{title, order, blocks: [{type, text, tableData}]}]}`),
  `keywords`, `detectionMethod`, `detectionFallback` — matches the spec's shape exactly.

- [ ] **Step 1: Write the model**

```js
import mongoose from "mongoose";

const { Schema } = mongoose;

// One reusable, deterministic-representation document per unique
// {owner, contentHash} — NOT embedded in StudyPackage, because it needs to
// be looked up independent of any specific package for per-user dedup (see
// services/structuredLecture.js), and future sub-projects (chapter-level
// regeneration, chat context retrieval) will query it directly without
// loading a full StudyPackage. See
// docs/superpowers/specs/2026-07-28-structured-lecture-json-design.md.
const BlockSchema = new Schema(
  {
    type: {
      type: String,
      enum: [
        "prose",
        "definition",
        "formula",
        "example",
        "algorithm",
        "procedure",
        "table",
        "code",
        "warning",
        "important_note",
      ],
      required: true,
    },
    text: { type: String, required: true },
    tableData: {
      headers: [String],
      rows: [[String]],
    },
  },
  { _id: false }
);

const SectionSchema = new Schema(
  {
    title: { type: String, default: null },
    order: { type: Number, required: true },
    blocks: { type: [BlockSchema], default: [] },
  },
  { _id: false }
);

const ChapterSchema = new Schema(
  {
    title: { type: String, required: true },
    order: { type: Number, required: true },
    sections: { type: [SectionSchema], default: [] },
  },
  { _id: false }
);

const StructuredLectureSchema = new Schema(
  {
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    // SHA-256 hex digest of the cleaned text this was built from — the
    // per-user dedup key (services/structuredLecture.js).
    contentHash: { type: String, required: true },
    sourceType: {
      type: String,
      // "image" was missing from this enum in the original plan — caught in
      // the final whole-branch review: extractFileText() returns
      // file_type: "image" for single PNG/JPG uploads (routes/packages.js),
      // which flows straight into StudyPackage's existing supported source
      // types. Without it here, a single-image upload's StructuredLecture.create()
      // threw a ValidationError with no fallback, breaking a previously-working upload.
      enum: ["pdf", "docx", "pptx", "image", "txt", "md", "srt", "vtt", "youtube", "mixed"],
      required: true,
    },
    chapters: { type: [ChapterSchema], default: [] },
    keywords: { type: [String], default: [] },
    // Which path produced `chapters` — "layout" (rule-based, Tasks 4-6) or
    // "ai" (the narrow structure-detection call, Task 7) — kept for
    // debugging/QA, not used in any decision logic.
    detectionMethod: { type: String, enum: ["layout", "ai"], required: true },
    // true only when the AI structure call failed/timed out and the safe
    // single-block fallback (see Task 8) was used instead.
    detectionFallback: { type: Boolean, default: false },
  },
  { timestamps: true }
);

// The actual per-user dedup lookup — see decision 1 in the design spec.
// unique:true also acts as a safety net against a rare double-write race
// (two concurrent uploads of identical content by the same user).
StructuredLectureSchema.index({ owner: 1, contentHash: 1 }, { unique: true });

export default mongoose.model("StructuredLecture", StructuredLectureSchema);
```

- [ ] **Step 2: Verify the model loads without error**

Run: `node -e "import('./src/models/StructuredLecture.js').then(() => console.log('OK')).catch(e => { console.error(e); process.exit(1); })"`
(from `server/`)
Expected: `OK` printed, no exception (Mongoose schema compiles even without a live DB connection).

- [ ] **Step 3: Commit**

```bash
git add server/src/models/StructuredLecture.js
git commit -m "feat: add StructuredLecture model (AI Pipeline V2 sub-project 1)"
```

---

## Task 2: Wire `StructuredLecture` reference into `StudyPackage` + `AiUsage`

**Files:**
- Modify: `server/src/models/StudyPackage.js`
- Modify: `server/src/models/AiUsage.js`

**Interfaces:**
- Consumes: `StructuredLecture` (Task 1).
- Produces: `StudyPackage.structuredLectureId` field; `AiUsage.kind` enum gains `"structure"`.

- [ ] **Step 1: Add the reference field to `StudyPackage`**

In `server/src/models/StudyPackage.js`, add one field to the schema (after `assessmentError`, before
`metadata`):

```js
    assessmentError: String,

    // Set once structure detection (Tasks 4-9) has run for this package's
    // input — null for packages created before this sub-project existed, or
    // for a package whose structure-detection step itself failed in a way
    // that couldn't even produce the safe single-block fallback (never
    // blocks package generation either way — see services/structuredLecture.js).
    structuredLectureId: { type: Schema.Types.ObjectId, ref: "StructuredLecture", default: null },

    metadata: {
```

- [ ] **Step 2: Add the new `AiUsage.kind` enum value**

Read `server/src/models/AiUsage.js`'s `kind` field first to confirm the exact current enum array, then add
`"structure"` to it:

```js
    kind: {
      type: String,
      enum: ["generate", "generate_chunk", "generate_synthesis", "regenerate", "explain", "image_extract", "structure"],
      required: true,
    },
```

- [ ] **Step 3: Verify both models load without error**

Run: `node -e "import('./src/models/StudyPackage.js').then(()=>import('./src/models/AiUsage.js')).then(() => console.log('OK')).catch(e => { console.error(e); process.exit(1); })"`
(from `server/`)
Expected: `OK` printed.

- [ ] **Step 4: Commit**

```bash
git add server/src/models/StudyPackage.js server/src/models/AiUsage.js
git commit -m "feat: link StudyPackage to StructuredLecture, add structure AiUsage kind"
```

---

## Task 3: Content-hash + per-user dedup + clone-on-match service

**Files:**
- Create: `server/src/services/structuredLecture.js`
- Test: `server/src/services/structuredLecture.test.js`

**Interfaces:**
- Consumes: `StructuredLecture` (Task 1), `StudyPackage.structuredLectureId` (Task 2), `assertPackageLimit`
  and `withLock` patterns already used in `routes/packages.js` (not imported here — the caller in Task 9
  still owns those).
- Produces: `hashCleanedText(text): string`, `findDuplicateStructuredLecture({owner, contentHash}):
  Promise<StructuredLecture|null>`, `findClonablePackage({owner, structuredLectureId}):
  Promise<StudyPackageDoc|null>`, `cloneCompletedPackage({original, owner}): Promise<StudyPackageDoc>` —
  every later task that needs dedup imports these four functions by these exact names.

- [ ] **Step 1: Write the failing test**

```js
import { describe, it, expect, vi, beforeEach } from "vitest";
import { hashCleanedText } from "./structuredLecture.js";

describe("hashCleanedText", () => {
  it("returns a stable 64-char hex SHA-256 digest", () => {
    const h1 = hashCleanedText("Hello world");
    const h2 = hashCleanedText("Hello world");
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
  });

  it("returns different hashes for different text", () => {
    expect(hashCleanedText("Hello world")).not.toBe(hashCleanedText("Hello there"));
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run (from `server/`): `npx vitest run src/services/structuredLecture.test.js`
Expected: FAIL — `structuredLecture.js` doesn't exist yet.

- [ ] **Step 3: Write the implementation**

```js
import { createHash } from "node:crypto";
import StructuredLecture from "../models/StructuredLecture.js";
import StudyPackage from "../models/StudyPackage.js";

// SHA-256 of the CLEANED text (not raw file bytes) — two uploads that
// extract to identical cleaned text dedup even if the source files differ
// byte-for-byte (e.g. a re-saved PDF). See design spec Decision 1.
export function hashCleanedText(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// Per-user only (design spec Decision 1) — a different owner uploading
// identical content gets their own independent StructuredLecture; no
// cross-user matching, no privacy questions.
export async function findDuplicateStructuredLecture({ owner, contentHash }) {
  return StructuredLecture.findOne({ owner, contentHash });
}

// A StructuredLecture can exist without any COMPLETED StudyPackage
// referencing it yet (e.g. the package that first built it is still
// generating, or failed) — only a completed, non-deleted sibling is
// actually clonable content. Picks the most recent if more than one exists.
export async function findClonablePackage({ owner, structuredLectureId }) {
  return StudyPackage.findOne({ owner, structuredLectureId, status: "completed", deletedAt: null })
    .select("+raw_transcript +sources.extracted_text")
    .sort({ createdAt: -1 })
    .lean();
}

// Clones a completed sibling package's full generated content into a new
// document for `owner` — same field-spread pattern the existing
// POST /:id/duplicate route already uses (routes/packages.js), reused here
// instead of re-implemented, since "reuse an existing package's content" is
// exactly what that route already does for a different trigger (manual
// duplicate vs. automatic dedup match).
export async function cloneCompletedPackage({ original, owner }) {
  const { _id, createdAt, updatedAt, ...rest } = original;
  return StudyPackage.create({
    ...rest,
    owner,
  });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run (from `server/`): `npx vitest run src/services/structuredLecture.test.js`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add server/src/services/structuredLecture.js server/src/services/structuredLecture.test.js
git commit -m "feat: add content-hash dedup + clone-on-match service"
```

---

## Task 4: Rule-based DOCX structure extraction

**Files:**
- Create: `server/src/ai/pipeline/layoutExtraction.js`
- Test: `server/src/ai/pipeline/layoutExtraction.test.js`

**Interfaces:**
- Consumes: `mammoth` (already a dependency, already imported in `services/extract.js` for
  `extractDocxText`/`extractDocxImages` — this task adds a second, structure-preserving use of the same
  library, not a new dependency).
- Produces: `extractDocxStructure(buffer): Promise<{title:string, order:number, text:string}[] | null>` —
  returns `null` (not an empty array) when the document has zero heading-styled paragraphs, signaling "no
  usable layout signal" to the Task 8 orchestrator, which then falls through to the AI path. Every later
  task that needs this function imports it by this exact name and honors the `null`-means-fallback
  contract. The same shape (`{title, order, text}[]`) is used by Tasks 5 and 6 too — this is the shared
  "detected sections" interface Task 7's classification-only mode consumes.

- [ ] **Step 1: Write the failing test**

```js
import { describe, it, expect } from "vitest";
import { extractDocxStructure } from "./layoutExtraction.js";

// Minimal valid DOCX built by hand isn't practical inline — this test uses
// mammoth directly against a tiny in-memory buffer produced by mammoth's
// own test fixtures would be ideal, but this codebase has no existing DOCX
// test fixtures. Testing the pure-function half instead: the HTML-to-
// sections parser, exported separately so it's testable without a real
// .docx buffer.
import { sectionsFromHeadingHtml } from "./layoutExtraction.js";

describe("sectionsFromHeadingHtml", () => {
  it("splits HTML into sections at h1/h2 boundaries, using heading text as titles", () => {
    const html = "<h1>Intro</h1><p>Hello world.</p><h2>Details</h2><p>More text here.</p>";
    const sections = sectionsFromHeadingHtml(html);
    expect(sections).toEqual([
      { title: "Intro", order: 0, text: "Hello world." },
      { title: "Details", order: 1, text: "More text here." },
    ]);
  });

  it("returns an empty array when there are no headings", () => {
    expect(sectionsFromHeadingHtml("<p>Just a paragraph, no headings.</p>")).toEqual([]);
  });

  it("strips other tags and collapses whitespace within a section", () => {
    const html = "<h1>Title</h1><p>Line one.</p><ul><li>Item A</li><li>Item B</li></ul>";
    const sections = sectionsFromHeadingHtml(html);
    expect(sections[0].text).toBe("Line one. Item A Item B");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run (from `server/`): `npx vitest run src/ai/pipeline/layoutExtraction.test.js`
Expected: FAIL — module doesn't exist.

- [ ] **Step 3: Write the implementation**

```js
import mammoth from "mammoth";

// mammoth's default style map (node_modules/mammoth/lib/options-reader.js's
// _defaultStyleMap) already maps Word's built-in "Heading 1"..."Heading 6"
// paragraph styles to <h1>-<h6> — confirmed by reading that file directly
// rather than assumed, since a wrong assumption here would silently produce
// zero structure for every DOCX upload. convertToHtml() applies this
// mapping with no extra options needed.
//
// Splits the resulting HTML at each heading tag: heading text becomes the
// section title, everything until the next heading (any level — this
// sub-project doesn't nest DOCX sub-headings into a chapter/section tree,
// it treats every heading as one flat section boundary, matching the
// StructuredLecture shape's `sections` array) becomes that section's text.
// Non-heading tags are stripped and their text content joined with single
// spaces — good enough for feeding the classification-only AI call (Task
// 7), which reads plain text per section, not markup.
export function sectionsFromHeadingHtml(html) {
  const headingRe = /<h[1-6][^>]*>(.*?)<\/h[1-6]>/gis;
  const matches = [...html.matchAll(headingRe)];
  if (matches.length === 0) return [];

  const stripTags = (fragment) =>
    fragment
      .replace(/<[^>]+>/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, " ")
      .trim();

  const sections = [];
  for (let i = 0; i < matches.length; i++) {
    const title = stripTags(matches[i][1]);
    const bodyStart = matches[i].index + matches[i][0].length;
    const bodyEnd = i + 1 < matches.length ? matches[i + 1].index : html.length;
    const text = stripTags(html.slice(bodyStart, bodyEnd));
    sections.push({ title, order: i, text });
  }
  return sections;
}

// Returns null (not []) when there's no usable heading structure at all —
// the Task 8 orchestrator treats null as "fall through to the AI path",
// distinct from a legitimately empty document.
export async function extractDocxStructure(buffer) {
  const { value: html } = await mammoth.convertToHtml({ buffer });
  const sections = sectionsFromHeadingHtml(html);
  return sections.length > 0 ? sections : null;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run (from `server/`): `npx vitest run src/ai/pipeline/layoutExtraction.test.js`
Expected: PASS (3 tests — the two `sectionsFromHeadingHtml` tests written here; `extractDocxStructure`
itself is exercised indirectly in Task 8's integration test since it needs a real DOCX buffer).

- [ ] **Step 5: Commit**

```bash
git add server/src/ai/pipeline/layoutExtraction.js server/src/ai/pipeline/layoutExtraction.test.js
git commit -m "feat: rule-based DOCX structure extraction via mammoth heading styles"
```

---

## Task 5: Rule-based PPTX structure extraction

**Files:**
- Modify: `server/src/ai/pipeline/layoutExtraction.js`
- Modify: `server/src/ai/pipeline/layoutExtraction.test.js`

**Interfaces:**
- Consumes: `officeparser`'s `parseOffice()` (already a dependency, already imported in
  `services/extract.js` for `extractPptxText` — this task uses the same call's full AST instead of
  discarding it via `.toText()`).
- Produces: `extractPptxStructure(buffer): Promise<{title, order, text}[] | null>` — same contract as
  `extractDocxStructure` (Task 4): one entry per slide, title = the slide's title placeholder text (or
  `null` title if the slide has none), `null` overall when zero slides have any text content.

- [ ] **Step 1: Add the failing test**

Append to `server/src/ai/pipeline/layoutExtraction.test.js`:

```js
import { sectionsFromPptxAst } from "./layoutExtraction.js";

describe("sectionsFromPptxAst", () => {
  it("uses each slide's title-placeholder heading as the section title", () => {
    // Matches officeparser's actual AST shape (verified by reading
    // node_modules/officeparser/dist/parsers/PowerPointParser.js directly):
    // one 'slide' node per slide with metadata.slideNumber, each with
    // children where a title placeholder becomes {type:'heading', text}
    // and body text becomes {type:'paragraph'|'list', text}.
    const ast = {
      content: [
        {
          type: "slide",
          metadata: { slideNumber: 1 },
          children: [
            { type: "heading", text: "Welcome", metadata: { level: 1 } },
            { type: "paragraph", text: "This course covers algorithms." },
          ],
        },
        {
          type: "slide",
          metadata: { slideNumber: 2 },
          children: [
            { type: "heading", text: "Big O Notation", metadata: { level: 1 } },
            { type: "list", text: "O(1)" },
            { type: "list", text: "O(n)" },
          ],
        },
      ],
    };
    expect(sectionsFromPptxAst(ast)).toEqual([
      { title: "Welcome", order: 0, text: "This course covers algorithms." },
      { title: "Big O Notation", order: 1, text: "O(1) O(n)" },
    ]);
  });

  it("uses a null title for a slide with no title placeholder", () => {
    const ast = {
      content: [{ type: "slide", metadata: { slideNumber: 1 }, children: [{ type: "paragraph", text: "No title here." }] }],
    };
    expect(sectionsFromPptxAst(ast)).toEqual([{ title: null, order: 0, text: "No title here." }]);
  });

  it("returns an empty array when no slide has any text", () => {
    const ast = { content: [{ type: "slide", metadata: { slideNumber: 1 }, children: [] }] };
    expect(sectionsFromPptxAst(ast)).toEqual([]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run (from `server/`): `npx vitest run src/ai/pipeline/layoutExtraction.test.js`
Expected: FAIL — `sectionsFromPptxAst` doesn't exist yet (the two Task 4 tests still pass).

- [ ] **Step 3: Add the implementation**

Append to `server/src/ai/pipeline/layoutExtraction.js`:

```js
import { parseOffice } from "officeparser";

// officeparser's PowerPointParser.js already distinguishes a slide's title
// placeholder from its body text at parse time — extractShapeNodes() there
// checks p:nvSpPr > p:nvPr > p:ph[@type="title"|"ctrTitle"] and emits
// {type:'heading', metadata:{level:1}} instead of {type:'paragraph'} for
// exactly that shape (confirmed by reading that file directly). This
// function just walks the AST officeparser already built — it does not
// re-parse the PPTX XML itself.
export function sectionsFromPptxAst(ast) {
  const sections = [];
  for (const slide of ast.content || []) {
    if (slide.type !== "slide") continue;
    let title = null;
    const bodyParts = [];
    for (const node of slide.children || []) {
      const text = (node.text || "").trim();
      if (!text) continue;
      if (node.type === "heading" && title === null) {
        title = text;
      } else {
        bodyParts.push(text);
      }
    }
    const text = bodyParts.join(" ");
    if (title !== null || text) {
      sections.push({ title, order: sections.length, text });
    }
  }
  return sections;
}

export async function extractPptxStructure(buffer) {
  const ast = await parseOffice(buffer);
  const sections = sectionsFromPptxAst(ast);
  return sections.length > 0 ? sections : null;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run (from `server/`): `npx vitest run src/ai/pipeline/layoutExtraction.test.js`
Expected: PASS (6 tests total — 3 from Task 4, 3 from this task).

- [ ] **Step 5: Commit**

```bash
git add server/src/ai/pipeline/layoutExtraction.js server/src/ai/pipeline/layoutExtraction.test.js
git commit -m "feat: rule-based PPTX structure extraction via officeparser slide titles"
```

---

## Task 6: Rule-based PDF structure extraction (font-size heuristic)

**Files:**
- Modify: `server/src/ai/pipeline/layoutExtraction.js`
- Modify: `server/src/ai/pipeline/layoutExtraction.test.js`

**Interfaces:**
- Consumes: `pdfjs-dist/legacy/build/pdf.mjs`'s `getDocument` (already a dependency, already imported in
  `services/extract.js` for `extractPdfImages`) — this task's own import is independent of that file, not
  a shared one, since `layoutExtraction.js` shouldn't depend on `services/extract.js` (avoids a circular
  dependency: `extract.js` doesn't need to know about structure detection).
- Produces: `extractPdfStructure(buffer): Promise<{title, order, text}[] | null>` — same contract as Tasks
  4-5. Groups `page.getTextContent()` items into lines, computes the document's modal (most common) font
  size as "body text," flags lines whose font size is at least 1.3x the body size AND under 120 characters
  as heading candidates, splits into sections at those boundaries.

- [ ] **Step 1: Add the failing test**

Append to `server/src/ai/pipeline/layoutExtraction.test.js`:

```js
import { sectionsFromPdfTextItems } from "./layoutExtraction.js";

describe("sectionsFromPdfTextItems", () => {
  // transform[0] is the horizontal scale component pdfjs-dist's TextItem
  // exposes — confirmed against node_modules/pdfjs-dist/types/src/display/api.d.ts's
  // TextItem type (str, transform, width, height, fontName) directly rather
  // than assumed. A larger transform[0] means a larger rendered font size.
  const item = (str, fontSize, y = 700) => ({ str, transform: [fontSize, 0, 0, fontSize, 50, y], fontName: "F1" });

  it("treats a line at least 1.3x the body font size as a heading boundary", () => {
    const items = [
      // page 1: one large heading line, then two body-size lines
      item("Chapter One", 24, 700),
      item("This is the first body line.", 12, 680),
      item("This is the second body line.", 12, 660),
      // a second heading + body line establishes 12 as the modal body size
      item("Chapter Two", 24, 400),
      item("More body text here.", 12, 380),
    ];
    const sections = sectionsFromPdfTextItems([{ pageNumber: 1, items }]);
    expect(sections).toEqual([
      { title: "Chapter One", order: 0, text: "This is the first body line. This is the second body line." },
      { title: "Chapter Two", order: 1, text: "More body text here." },
    ]);
  });

  it("returns an empty array when every line is the same font size (no heading signal)", () => {
    const items = [item("Just body text.", 12, 700), item("More body text.", 12, 680)];
    expect(sectionsFromPdfTextItems([{ pageNumber: 1, items }])).toEqual([]);
  });

  it("does not treat an oversized long line as a heading (likely a body paragraph in a large base font)", () => {
    const longLine = "A".repeat(150);
    const items = [item(longLine, 24, 700), item("Body text.", 12, 680), item("Chapter One", 24, 400), item("Real body.", 12, 380)];
    const sections = sectionsFromPdfTextItems([{ pageNumber: 1, items }]);
    // The long oversized line is folded into the first (untitled) section's
    // text rather than treated as a heading — only "Chapter One" (short)
    // becomes a real section boundary.
    expect(sections[0].title).toBeNull();
    expect(sections[0].text).toContain(longLine);
    expect(sections[1]).toEqual({ title: "Chapter One", order: 1, text: "Real body." });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run (from `server/`): `npx vitest run src/ai/pipeline/layoutExtraction.test.js`
Expected: FAIL — `sectionsFromPdfTextItems` doesn't exist yet (previous 6 tests still pass).

- [ ] **Step 3: Add the implementation**

Append to `server/src/ai/pipeline/layoutExtraction.js`:

```js
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const HEADING_MAX_CHARS = 120;
const HEADING_SIZE_RATIO = 1.3;

function modalFontSize(lines) {
  const counts = new Map();
  for (const line of lines) {
    counts.set(line.fontSize, (counts.get(line.fontSize) || 0) + 1);
  }
  let mode = null;
  let best = 0;
  // On a tied count, prefer the smaller font size as "body text" — a
  // one-line bugfix caught during Task 6's implementation review: the
  // third test case below produces an exact tie (the oversized long line
  // and "Chapter One" both at 24pt, the two body lines both at 12pt), and
  // without this tie-break, plain Map iteration order can select the
  // HEADING size as "body," breaking heading detection entirely. Verified
  // correct by independently tracing all three test cases by hand.
  for (const [size, count] of counts) {
    if (count > best || (count === best && (mode === null || size < mode))) {
      best = count;
      mode = size;
    }
  }
  return mode;
}

// `pages` is [{pageNumber, items}] where each item is a raw pdfjs-dist
// TextItem ({str, transform, fontName, ...}) — grouped into "lines" here by
// rounding the item's y-position (transform[5]) to the nearest integer,
// since pdfjs emits one item per text run, not per visual line, and runs on
// the same line share (approximately) the same y.
export function sectionsFromPdfTextItems(pages) {
  const lines = [];
  for (const page of pages) {
    const byY = new Map();
    for (const it of page.items) {
      if (!it.str || !it.str.trim()) continue;
      const y = Math.round(it.transform[5]);
      const fontSize = Math.round(Math.abs(it.transform[0]));
      const key = `${page.pageNumber}:${y}`;
      if (!byY.has(key)) byY.set(key, { pageNumber: page.pageNumber, y, fontSize, parts: [] });
      byY.get(key).parts.push(it.str);
    }
    for (const line of byY.values()) {
      lines.push({ pageNumber: line.pageNumber, y: line.y, fontSize: line.fontSize, text: line.parts.join("").trim() });
    }
  }
  // Reading order: page number ascending, y descending (PDF's coordinate
  // origin is bottom-left, so a larger y is higher up the page / earlier).
  lines.sort((a, b) => a.pageNumber - b.pageNumber || b.y - a.y);

  const bodySize = modalFontSize(lines);
  if (bodySize === null) return [];

  const isHeading = (line) => line.fontSize >= bodySize * HEADING_SIZE_RATIO && line.text.length <= HEADING_MAX_CHARS;
  if (!lines.some(isHeading)) return [];

  const sections = [];
  let current = null;
  for (const line of lines) {
    if (isHeading(line)) {
      current = { title: line.text, order: sections.length, textParts: [] };
      sections.push(current);
    } else {
      if (!current) {
        current = { title: null, order: sections.length, textParts: [] };
        sections.push(current);
      }
      current.textParts.push(line.text);
    }
  }
  return sections.map(({ title, order, textParts }) => ({ title, order, text: textParts.join(" ") }));
}

export async function extractPdfStructure(buffer) {
  const doc = await getDocument({ data: new Uint8Array(buffer), useSystemFonts: true, disableFontFace: true }).promise;
  try {
    const pages = [];
    const pageCount = Math.min(doc.numPages, 60); // matches extract.js's own MAX_PAGES guard for the same reason
    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const page = await doc.getPage(pageNum);
      const content = await page.getTextContent();
      pages.push({ pageNumber: pageNum, items: content.items });
      page.cleanup();
    }
    const sections = sectionsFromPdfTextItems(pages);
    return sections.length > 0 ? sections : null;
  } finally {
    await doc.destroy();
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run (from `server/`): `npx vitest run src/ai/pipeline/layoutExtraction.test.js`
Expected: PASS (9 tests total).

- [ ] **Step 5: Commit**

```bash
git add server/src/ai/pipeline/layoutExtraction.js server/src/ai/pipeline/layoutExtraction.test.js
git commit -m "feat: rule-based PDF structure extraction via font-size heuristic"
```

---

## Task 7: Narrow AI structure-detection + classification call

**Files:**
- Create: `server/src/prompt/structurePrompt.js`
- Create: `server/src/ai/pipeline/structureDetectionAi.js`
- Test: `server/src/ai/pipeline/structureDetectionAi.test.js`
- Modify: `server/src/ai/generation/callAi.js`

**Interfaces:**
- Consumes: `callAi`, `MAX_OUTPUT_TOKENS`, `CALL_TIMEOUT_MS` (`ai/generation/callAi.js`), `extractJson`
  (`ai/pipeline/jsonRepair.js`), `logAiUsage` (`ai/usageLogger.js`), `buildMessages` (`ai/generation/callAi.js`).
- Produces: `detectStructureAndClassify({ text, knownSections, sourceType }, ctx):
  Promise<{chapters, keywords}>` — the shared entry point Task 8's orchestrator calls. `knownSections` is
  `null` for the "full" mode (unstructured input, or a layout extractor returned `null`) or the
  `{title, order, text}[]` array from Tasks 4-6 for "classification-only" mode. Returns the exact
  `{chapters, keywords}` shape needed to build a `StructuredLecture` (Task 8 fills in `owner`,
  `contentHash`, `sourceType`, `detectionMethod`).

- [ ] **Step 1: Add the `"structure"` call-type budget**

In `server/src/ai/generation/callAi.js`, extend the two existing per-call-type maps:

```js
export const MAX_OUTPUT_TOKENS = { teaching: 9000, assessment: 9000, section: 8000, explain: 1536, image: 2048, chunk: 7000, structure: 4000 };
export const CALL_TIMEOUT_MS = { teaching: 120000, assessment: 120000, section: 90000, explain: 30000, image: 60000, chunk: 120000, structure: 45000 };
```

(4000 output tokens / 45s timeout — this call only returns chapter/section boundaries + short content-type
tags, never full prose, so it needs a fraction of `teaching`'s budget; text-only, no images, so its own
input is also far smaller per call than a generation call.)

- [ ] **Step 2: Write the prompt module**

```js
// One narrow, purpose-built prompt — deliberately NOT built from the
// prompt/schema.js JSON_FIELD fragment system the teaching/assessment calls
// use. That system is composed for a materially different, much larger
// output shape (full study content); reusing it here would force-fit an
// abstraction that doesn't match this call's actual (small, single-purpose)
// job. See server/CLAUDE.md's "reuse before rebuild" — this counts as a
// genuinely different generation task, not a duplicate of an existing one.

const BLOCK_TYPES = [
  "prose",
  "definition",
  "formula",
  "example",
  "algorithm",
  "procedure",
  "table",
  "code",
  "warning",
  "important_note",
];

const COMMON_RULES = `You are analyzing lecture material to detect its structure and classify its content — you are
NOT writing study notes, summaries, or explanations. Preserve the source's own wording; do not rewrite,
shorten, or invent anything.

Every "text" value you output must be copied verbatim (or lightly re-joined, if it was split across lines)
from the source material — never paraphrased.

Classify each block's "type" as exactly one of: ${BLOCK_TYPES.join(", ")}.
- "definition": explicitly defines a term or concept.
- "formula": a mathematical/scientific formula or equation.
- "example": a worked example or illustrative case.
- "algorithm": a named algorithm or its steps.
- "procedure": a step-by-step process that isn't a named algorithm.
- "table": tabular data (only use this if the source text itself is laid out as a table).
- "code": a code snippet.
- "warning": an explicit caution/warning in the source.
- "important_note": material the source itself flags as important/key (not your own judgment of importance).
- "prose": anything else — the default for ordinary explanatory text.`;

// Full mode: the model must find chapter/section boundaries AND classify
// content — used for plain text/SRT/VTT/YouTube input, or a layout
// extractor (Tasks 4-6) that returned null (no usable heading signal).
export function buildStructureSystemPrompt() {
  return `${COMMON_RULES}

Break the material into chapters (major topic divisions) and, within each chapter, sections (sub-topics).
A section with no natural sub-heading in the source should still get a title you infer from its content.
Within each section, split the text into blocks by classifying each distinct idea/paragraph.

Respond with ONLY a JSON object of this exact shape, no other text:
{
  "chapters": [
    {
      "title": "string",
      "sections": [
        {
          "title": "string or null",
          "blocks": [
            { "type": "one of the block types above", "text": "string, verbatim from the source" }
          ]
        }
      ]
    }
  ],
  "keywords": ["string", "..."]
}`;
}

// Classification-only mode: chapter/section boundaries are ALREADY known
// (from a rule-based extractor, Tasks 4-6) — the model must NOT invent new
// boundaries, only classify the blocks within each given section. This is
// the "structured inputs still need exactly one classification-purpose call"
// path from the design spec's Decision 3.
export function buildClassifyOnlySystemPrompt() {
  return `${COMMON_RULES}

You are given a list of sections that ALREADY have their titles and boundaries fixed — do NOT rename,
merge, split, or reorder them. Your only job is splitting each section's given text into classified blocks.

Respond with ONLY a JSON object of this exact shape, no other text:
{
  "sections": [
    { "order": 0, "blocks": [ { "type": "one of the block types above", "text": "string, verbatim from the source" } ] }
  ],
  "keywords": ["string", "..."]
}`;
}

export function buildStructureUserMessage({ text }) {
  return `Source material:\n\n${text}`;
}

export function buildClassifyOnlyUserMessage({ knownSections }) {
  const rendered = knownSections
    .map((s) => `--- Section ${s.order} (title: ${s.title ?? "none"}) ---\n${s.text}`)
    .join("\n\n");
  return `Sections to classify:\n\n${rendered}`;
}
```

- [ ] **Step 3: Write the failing test**

```js
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../generation/callAi.js", () => ({
  callAi: vi.fn(),
  buildMessages: (text) => [{ role: "user", text }],
  MAX_OUTPUT_TOKENS: { structure: 4000 },
  CALL_TIMEOUT_MS: { structure: 45000 },
}));
vi.mock("../usageLogger.js", () => ({ logAiUsage: vi.fn() }));

import { callAi } from "../generation/callAi.js";
import { detectStructureAndClassify } from "./structureDetectionAi.js";

describe("detectStructureAndClassify", () => {
  beforeEach(() => vi.clearAllMocks());

  it("full mode: parses a chapters+keywords response with no knownSections given", async () => {
    callAi.mockResolvedValue({
      text: JSON.stringify({
        chapters: [{ title: "Intro", sections: [{ title: null, blocks: [{ type: "prose", text: "Hello." }] }] }],
        keywords: ["intro"],
      }),
      finishReason: "stop",
      model: "test-model",
      usage: { promptTokens: 10, completionTokens: 10 },
    });

    const result = await detectStructureAndClassify(
      { text: "Hello. This is a lecture.", knownSections: null, sourceType: "txt" },
      { ownerId: "u1", packageId: "p1" }
    );

    expect(result.chapters).toEqual([{ title: "Intro", sections: [{ title: null, blocks: [{ type: "prose", text: "Hello." }] }] }]);
    expect(result.keywords).toEqual(["intro"]);
  });

  it("classification-only mode: merges classified blocks back onto the given known section titles", async () => {
    callAi.mockResolvedValue({
      text: JSON.stringify({
        sections: [{ order: 0, blocks: [{ type: "definition", text: "A stack is LIFO." }] }],
        keywords: ["stack"],
      }),
      finishReason: "stop",
      model: "test-model",
      usage: { promptTokens: 10, completionTokens: 10 },
    });

    const result = await detectStructureAndClassify(
      { text: null, knownSections: [{ title: "Stacks", order: 0, text: "A stack is LIFO." }], sourceType: "pdf" },
      { ownerId: "u1", packageId: "p1" }
    );

    expect(result.chapters).toEqual([{ title: "Stacks", sections: [{ title: "Stacks", blocks: [{ type: "definition", text: "A stack is LIFO." }] }] }]);
    expect(result.keywords).toEqual(["stack"]);
  });

  it("throws when the AI response is truncated", async () => {
    callAi.mockResolvedValue({ text: "", finishReason: "length", model: "test-model", usage: {} });
    await expect(
      detectStructureAndClassify({ text: "x", knownSections: null, sourceType: "txt" }, { ownerId: "u1", packageId: "p1" })
    ).rejects.toThrow();
  });
});
```

- [ ] **Step 4: Run test to verify it fails**

Run (from `server/`): `npx vitest run src/ai/pipeline/structureDetectionAi.test.js`
Expected: FAIL — `structureDetectionAi.js` doesn't exist yet.

- [ ] **Step 5: Write the implementation**

```js
import {
  buildStructureSystemPrompt,
  buildClassifyOnlySystemPrompt,
  buildStructureUserMessage,
  buildClassifyOnlyUserMessage,
} from "../../prompt/structurePrompt.js";
import { callAi, buildMessages, MAX_OUTPUT_TOKENS, CALL_TIMEOUT_MS, assertNotTruncated } from "../generation/callAi.js";
import { extractJson } from "./jsonRepair.js";
import { logAiUsage } from "../usageLogger.js";

// In classification-only mode (knownSections given), the model only
// returns {order, blocks} per section — this re-attaches the section's
// already-known title and wraps each section as its own one-section
// "chapter" (this sub-project doesn't ask the model to group known
// sections into chapters when boundaries are already fixed by a layout
// extractor; grouping flat sections into chapters for structured-format
// inputs is left as flat one-chapter-per-section, matching how those
// formats' own top-level unit — a slide, a heading — already acts as the
// natural chapter equivalent for this sub-project's purposes).
function mergeClassifiedSections(knownSections, aiSections) {
  const byOrder = new Map(aiSections.map((s) => [s.order, s]));
  return knownSections.map((known) => ({
    title: known.title,
    sections: [{ title: known.title, blocks: byOrder.get(known.order)?.blocks || [] }],
  }));
}

export async function detectStructureAndClassify({ text, knownSections, sourceType }, ctx) {
  const isClassifyOnly = Array.isArray(knownSections);
  const system = isClassifyOnly ? buildClassifyOnlySystemPrompt() : buildStructureSystemPrompt();
  const userText = isClassifyOnly ? buildClassifyOnlyUserMessage({ knownSections }) : buildStructureUserMessage({ text });

  const response = await callAi({
    system,
    messages: buildMessages(userText, []),
    maxTokens: MAX_OUTPUT_TOKENS.structure,
    timeoutMs: CALL_TIMEOUT_MS.structure,
    label: `structure detection (${sourceType}, ${isClassifyOnly ? "classify-only" : "full"})`,
    json: true,
  });
  assertNotTruncated(response, "the lecture structure detection");
  logAiUsage(response, { ...ctx, kind: "structure" });

  const data = extractJson(response.text);

  if (isClassifyOnly) {
    return { chapters: mergeClassifiedSections(knownSections, data.sections || []), keywords: data.keywords || [] };
  }
  return { chapters: data.chapters || [], keywords: data.keywords || [] };
}
```

- [ ] **Step 6: Run test to verify it passes**

Run (from `server/`): `npx vitest run src/ai/pipeline/structureDetectionAi.test.js`
Expected: PASS (3 tests).

- [ ] **Step 7: Commit**

```bash
git add server/src/prompt/structurePrompt.js server/src/ai/pipeline/structureDetectionAi.js server/src/ai/pipeline/structureDetectionAi.test.js server/src/ai/generation/callAi.js
git commit -m "feat: add narrow AI structure-detection + classification call"
```

---

## Task 8: `StructuredLecture` assembly orchestrator (layout vs. AI path + fallback)

**Files:**
- Create: `server/src/ai/pipeline/buildStructuredLecture.js`
- Test: `server/src/ai/pipeline/buildStructuredLecture.test.js`

**Interfaces:**
- Consumes: `extractDocxStructure`/`extractPptxStructure`/`extractPdfStructure` (Tasks 4-6),
  `detectStructureAndClassify` (Task 7), `hashCleanedText` (Task 3), `StructuredLecture` model (Task 1).
- Produces: `buildStructuredLecture({ owner, cleanedText, sourceType, fileBuffer }, ctx):
  Promise<StructuredLectureDoc>` — the single entry point Task 9 calls from all three upload paths. Always
  resolves to a saved document (never throws for an AI failure — falls back per the design spec's Error
  Handling section) unless the DB write itself fails.

- [ ] **Step 1: Write the failing test**

```js
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./layoutExtraction.js", () => ({
  extractDocxStructure: vi.fn(),
  extractPptxStructure: vi.fn(),
  extractPdfStructure: vi.fn(),
}));
vi.mock("./structureDetectionAi.js", () => ({ detectStructureAndClassify: vi.fn() }));
vi.mock("../../models/StructuredLecture.js", () => ({
  default: { create: vi.fn((doc) => Promise.resolve({ _id: "sl1", ...doc })) },
}));

import { extractDocxStructure, extractPptxStructure, extractPdfStructure } from "./layoutExtraction.js";
import { detectStructureAndClassify } from "./structureDetectionAi.js";
import StructuredLecture from "../../models/StructuredLecture.js";
import { buildStructuredLecture } from "./buildStructuredLecture.js";

describe("buildStructuredLecture", () => {
  beforeEach(() => vi.clearAllMocks());

  it("uses the layout path + classification-only AI call for a single-file DOCX with usable headings", async () => {
    extractDocxStructure.mockResolvedValue([{ title: "Ch1", order: 0, text: "Some text." }]);
    detectStructureAndClassify.mockResolvedValue({ chapters: [{ title: "Ch1", sections: [] }], keywords: ["ch1"] });

    const doc = await buildStructuredLecture(
      { owner: "u1", cleanedText: "Some text.", sourceType: "docx", fileBuffer: Buffer.from("x"), isSingleFile: true },
      { ownerId: "u1" }
    );

    expect(extractDocxStructure).toHaveBeenCalled();
    expect(detectStructureAndClassify).toHaveBeenCalledWith(expect.objectContaining({ knownSections: expect.any(Array) }), expect.anything());
    expect(StructuredLecture.create).toHaveBeenCalledWith(expect.objectContaining({ detectionMethod: "layout" }));
    expect(doc._id).toBe("sl1");
  });

  it("falls through to the full AI path when the layout extractor finds no usable headings", async () => {
    extractDocxStructure.mockResolvedValue(null);
    detectStructureAndClassify.mockResolvedValue({ chapters: [{ title: "Whole doc", sections: [] }], keywords: [] });

    await buildStructuredLecture(
      { owner: "u1", cleanedText: "Flat text with no headings.", sourceType: "docx", fileBuffer: Buffer.from("x"), isSingleFile: true },
      { ownerId: "u1" }
    );

    expect(detectStructureAndClassify).toHaveBeenCalledWith(expect.objectContaining({ knownSections: null }), expect.anything());
    expect(StructuredLecture.create).toHaveBeenCalledWith(expect.objectContaining({ detectionMethod: "ai" }));
  });

  it("uses the full AI path directly for plain text input (no layout extractor exists for txt)", async () => {
    detectStructureAndClassify.mockResolvedValue({ chapters: [], keywords: [] });
    await buildStructuredLecture({ owner: "u1", cleanedText: "Plain text.", sourceType: "txt", fileBuffer: null, isSingleFile: true }, { ownerId: "u1" });
    expect(extractDocxStructure).not.toHaveBeenCalled();
    expect(extractPptxStructure).not.toHaveBeenCalled();
    expect(extractPdfStructure).not.toHaveBeenCalled();
    expect(detectStructureAndClassify).toHaveBeenCalledWith(expect.objectContaining({ knownSections: null }), expect.anything());
  });

  it("falls back to a single unstructured block when the AI call throws, never rejecting", async () => {
    detectStructureAndClassify.mockRejectedValue(new Error("AI timed out"));
    const doc = await buildStructuredLecture({ owner: "u1", cleanedText: "Some text.", sourceType: "txt", fileBuffer: null, isSingleFile: true }, { ownerId: "u1" });
    expect(StructuredLecture.create).toHaveBeenCalledWith(
      expect.objectContaining({
        detectionFallback: true,
        chapters: [{ title: "Full material", order: 0, sections: [{ title: null, order: 0, blocks: [{ type: "prose", text: "Some text." }] }] }],
      })
    );
    expect(doc._id).toBe("sl1");
  });

  it("skips the layout path entirely for a multi-file upload, even if sourceType is a single known type", async () => {
    detectStructureAndClassify.mockResolvedValue({ chapters: [], keywords: [] });
    await buildStructuredLecture({ owner: "u1", cleanedText: "Combined text.", sourceType: "mixed", fileBuffer: null, isSingleFile: false }, { ownerId: "u1" });
    expect(extractDocxStructure).not.toHaveBeenCalled();
    expect(extractPptxStructure).not.toHaveBeenCalled();
    expect(extractPdfStructure).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run (from `server/`): `npx vitest run src/ai/pipeline/buildStructuredLecture.test.js`
Expected: FAIL — module doesn't exist.

- [ ] **Step 3: Write the implementation**

```js
import StructuredLecture from "../../models/StructuredLecture.js";
import { hashCleanedText } from "../../services/structuredLecture.js";
import { extractDocxStructure, extractPptxStructure, extractPdfStructure } from "./layoutExtraction.js";
import { detectStructureAndClassify } from "./structureDetectionAi.js";

// Simple frequency/casing heuristic, code-only (design spec: "keywords:
// code-only, simple frequency/casing heuristics — no AI") — used only as a
// fallback when the AI call itself failed (the AI path's own "keywords"
// output, Task 7, is preferred whenever available since it's genuinely
// better). Picks capitalized or 6+ char words appearing 2+ times, excluding
// a small stopword list, capped at 20.
const STOPWORDS = new Set([
  "the", "and", "that", "with", "this", "from", "have", "which", "will", "your",
  "into", "their", "about", "these", "those", "there", "where", "when", "what",
]);
function extractKeywordsFallback(text) {
  const counts = new Map();
  for (const raw of text.match(/[A-Za-z][A-Za-z-]{2,}/g) || []) {
    const word = raw.toLowerCase();
    if (STOPWORDS.has(word)) continue;
    if (word.length < 4 && raw[0] !== raw[0].toUpperCase()) continue;
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([word]) => word);
}

// Wraps the whole cleaned text as one chapter/section/prose block — the
// safe fallback shape when the AI structure call fails (design spec's Error
// Handling section). Never blocks the upload.
function singleBlockFallback(cleanedText) {
  return {
    chapters: [
      {
        title: "Full material",
        order: 0,
        sections: [{ title: null, order: 0, blocks: [{ type: "prose", text: cleanedText }] }],
      },
    ],
    keywords: extractKeywordsFallback(cleanedText),
  };
}

// Normalizes detectStructureAndClassify's {chapters: [{title, sections}]}
// (no `order` on chapters/sections in that shape — Task 7's AI response
// schema doesn't ask the model for explicit order integers, since JSON
// array position already IS the order) into the StructuredLecture model's
// shape, which does store explicit `order` fields (so a later
// chapter/section can be independently regenerated and re-inserted at the
// right position — a future sub-project's concern, but the schema needs
// the field now since Task 1 already declared it as required).
function withOrder(chapters) {
  return chapters.map((ch, ci) => ({
    title: ch.title,
    order: ci,
    sections: (ch.sections || []).map((s, si) => ({
      title: s.title ?? null,
      order: si,
      blocks: s.blocks || [],
    })),
  }));
}

const LAYOUT_EXTRACTORS = { docx: extractDocxStructure, pptx: extractPptxStructure, pdf: extractPdfStructure };

export async function buildStructuredLecture({ owner, cleanedText, sourceType, fileBuffer, isSingleFile }, ctx) {
  const contentHash = hashCleanedText(cleanedText);

  let knownSections = null;
  let detectionMethod = "ai";
  // Rule-based layout path only applies to single-file PDF/DOCX/PPTX
  // uploads (plan's Global Constraints — merging heterogeneous per-file
  // layouts for a multi-file upload is out of scope for this sub-project).
  const layoutExtractor = isSingleFile ? LAYOUT_EXTRACTORS[sourceType] : null;
  if (layoutExtractor && fileBuffer) {
    // The extractors have no internal error handling, and a corrupted/malformed
    // single-file buffer can make mammoth/officeparser/pdfjs-dist throw. Treat a
    // thrown error exactly like a null return (no usable layout signal) so it
    // falls through to the full AI-mode call below instead of propagating out of
    // this function — same "never blocks upload" reasoning as the AI-call
    // fallback further down. (Bug caught during Task 8's review: this try/catch
    // was missing from the plan's original given code.)
    try {
      knownSections = await layoutExtractor(fileBuffer);
    } catch (err) {
      console.warn(`[structure] layout extraction failed, falling back to full AI detection: ${err.message}`);
      knownSections = null;
    }
    if (knownSections) detectionMethod = "layout";
  }

  let result;
  let detectionFallback = false;
  try {
    result = await detectStructureAndClassify({ text: knownSections ? null : cleanedText, knownSections, sourceType }, ctx);
  } catch (err) {
    console.warn(`[structure] AI structure detection failed, using single-block fallback: ${err.message}`);
    result = singleBlockFallback(cleanedText);
    detectionFallback = true;
  }

  return StructuredLecture.create({
    owner,
    contentHash,
    sourceType,
    chapters: withOrder(result.chapters),
    keywords: result.keywords,
    detectionMethod: detectionFallback ? "ai" : detectionMethod,
    detectionFallback,
  });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run (from `server/`): `npx vitest run src/ai/pipeline/buildStructuredLecture.test.js`
Expected: PASS (5 tests, plus a 6th added during review fixing the layout-extractor-exception gap noted above).

- [ ] **Step 5: Commit**

```bash
git add server/src/ai/pipeline/buildStructuredLecture.js server/src/ai/pipeline/buildStructuredLecture.test.js
git commit -m "feat: add StructuredLecture assembly orchestrator with layout/AI/fallback paths"
```

---

## Task 9: Wire dedup + StructuredLecture building into the three upload paths

**Files:**
- Modify: `server/src/routes/packages.js`

**Interfaces:**
- Consumes: `hashCleanedText`, `findDuplicateStructuredLecture`, `findClonablePackage`,
  `cloneCompletedPackage` (Task 3), `buildStructuredLecture` (Task 8).
- Produces: no new exports — this task only changes the three background job functions
  (`runTranscriptGeneration`, `runYoutubeGeneration`, `generateFromExtractedSources`) that already exist.

- [ ] **Step 1: Add the new imports**

At the top of `server/src/routes/packages.js`, add (near the existing `ai/pipeline` imports):

```js
import { hashCleanedText, findDuplicateStructuredLecture, findClonablePackage, cloneCompletedPackage } from "../services/structuredLecture.js";
import { buildStructuredLecture } from "../ai/pipeline/buildStructuredLecture.js";
```

- [ ] **Step 2: Add a shared dedup-or-build helper**

Add this function near `generateFromExtractedSources` (it's shared by all three job functions below):

```js
// Runs right after text has been extracted AND cleaned (never before — the
// dedup hash is of CLEANED text specifically, so two uploads that clean
// down to identical text dedup even from different source bytes; see
// services/structuredLecture.js). Returns { cloned: true } if an identical
// upload by this owner already has a completed sibling package (the caller
// must then return early instead of proceeding to generation) — or
// { cloned: false } once a fresh StructuredLecture has been built and
// attached to this package (via structuredLectureId) so generation
// continues as normal.
//
// A dedup match reuses the SIBLING's StructuredLecture (no rebuild needed)
// but still creates a genuinely new StudyPackage document for THIS request
// (via cloneCompletedPackage) — two separate uploads of the same content by
// the same user each get their own package in their dashboard, matching
// how /duplicate already behaves, rather than silently redirecting one
// upload into the other's existing package id.
async function dedupOrBuildStructure(id, ownerId, { cleanedText, sourceType, fileBuffer, isSingleFile }) {
  const contentHash = hashCleanedText(cleanedText);
  const existing = await findDuplicateStructuredLecture({ owner: ownerId, contentHash });
  if (existing) {
    const clonable = await findClonablePackage({ owner: ownerId, structuredLectureId: existing._id });
    if (clonable) {
      logStage(id, "Duplicate content detected — reusing existing study package instead of regenerating");
      const clone = await cloneCompletedPackage({ original: clonable, owner: ownerId });
      await StudyPackage.deleteOne({ _id: id }); // discard the placeholder "queued" doc created for this request
      recordActivity(ownerId, "packagesGenerated");
      return { cloned: true, clonedPackageId: clone._id };
    }
  }

  logStage(id, "Detecting structure...");
  const structured = await buildStructuredLecture({ owner: ownerId, cleanedText, sourceType, fileBuffer, isSingleFile }, { ownerId, packageId: id });
  await StudyPackage.updateOne({ _id: id }, { structuredLectureId: structured._id });
  logStage(id, `Structure detected (${structured.detectionMethod}${structured.detectionFallback ? ", fallback" : ""}): ${structured.chapters.length} chapter(s)`);
  return { cloned: false };
}
```

- [ ] **Step 3: Wire into `runTranscriptGeneration`**

Modify (the `cleanedTranscript` line already exists — insert the dedup call right after it, before the
`status: "generating"` update):

```js
async function runTranscriptGeneration(id, ownerId, { video_title, subject, difficulty, transcript }) {
  try {
    const cleanedTranscript = cleanExtractedText(transcript);
    flagSuspiciousInstructions(cleanedTranscript, { ownerId, packageId: id, filename: "pasted transcript" });
    logStage(id, `Cleaning: transcript is ${cleanedTranscript.length} chars, ready to generate`);

    const dedup = await dedupOrBuildStructure(id, ownerId, { cleanedText: cleanedTranscript, sourceType: "txt", fileBuffer: null, isSingleFile: true });
    if (dedup.cloned) return;

    await StudyPackage.updateOne({ _id: id }, { status: "generating", progress: 35 });
    logStage(id, "Updating status: generating");
    const pkg = await generateTeachingOnly({ video_title, subject, difficulty, transcript: cleanedTranscript }, { ownerId, packageId: id });
    logStage(id, "Saving to MongoDB...");
    await StudyPackage.updateOne(
      { _id: id },
      { ...pkg, raw_transcript: cleanedTranscript, status: "completed", assessmentStatus: "pending", progress: 100, $unset: { generationError: "" } }
    );
    recordActivity(ownerId, "packagesGenerated");
    logStage(id, "Completed.");
  } catch (err) {
    console.error("Background generation failed:", err);
    await markFailed(id, err, "Generation failed. Please try again.");
  }
}
```

- [ ] **Step 4: Wire into `runYoutubeGeneration`**

Insert the same dedup call right after `cleanedText` is computed and validated (after the
`flagSuspiciousInstructions` line, before the `metadata.video_title` status update):

```js
    const cleanedText = cleanExtractedText(transcriptData.text);
    const transcriptError = validateTranscript(cleanedText);
    if (transcriptError) throw Object.assign(new Error(transcriptError), { userFacing: true });
    flagSuspiciousInstructions(cleanedText, { ownerId, packageId: id, filename: "YouTube transcript" });
    logStage(id, `Cleaning: transcript is ${cleanedText.length} chars, ready to generate`);

    const dedup = await dedupOrBuildStructure(id, ownerId, { cleanedText, sourceType: "youtube", fileBuffer: null, isSingleFile: true });
    if (dedup.cloned) return;

    const resolvedTitle = video_title || metadata.title || "Untitled Lecture";
```

(The rest of `runYoutubeGeneration` — the `StudyPackage.updateOne` call that sets `status: "generating"`
and the metadata fields, through to `logStage(id, "Completed.")` — is unchanged.)

- [ ] **Step 5: Wire into `generateFromExtractedSources`**

Insert the dedup call right after `combinedText` is computed and validated, before the
`sourceType`/`titleFromFile` lines:

```js
  const combinedText = extracted.map((s) => `=== SOURCE ${s.order}: ${s.filename} ===\n${s.extracted_text}`).join("\n\n");
  const transcriptError = validateTranscript(combinedText);
  if (transcriptError) throw Object.assign(new Error(transcriptError), { userFacing: true });

  const sourceType = extracted.length === 1 ? extracted[0].file_type : "mixed";
  const dedup = await dedupOrBuildStructure(id, ownerId, {
    cleanedText: combinedText,
    sourceType,
    fileBuffer: extracted.length === 1 ? extracted[0].fileBuffer : null,
    isSingleFile: extracted.length === 1,
  });
  if (dedup.cloned) return;

  const titleFromFile = extracted.length === 1 ? extracted[0].filename.replace(/\.[^.]+$/, "") : undefined;
```

`extracted[0].fileBuffer` doesn't exist on the `extracted` array's entries today (they only carry
`extracted_text`, not the original buffer, per the `extractFileText`/`runFilesGeneration` code already
read during plan-writing) — the layout extractors (Tasks 4-6) need the raw file bytes, not the extracted
text, to re-parse heading structure. Fix `runFilesGeneration` to thread the buffer through:

```js
      try {
        const { text, file_type, images } = await withTimeout(
          extractFileText(files[order], { ownerId, packageId: id }),
          120000,
          `extracting "${files[order].originalname}"`
        );
        extracted.push({ filename: files[order].originalname, file_type, order, extracted_text: text, images, fileBuffer: files[order].buffer });
        logStage(id, `Extracting: "${files[order].originalname}" done — ${text.length} chars, ${images.length} image(s)`);
      } catch (err) {
```

And in `generateFromExtractedSources`, `extracted.map(({ images, ...s }) => s)` (the line that saves
`sources` onto the `StudyPackage` document) must also drop `fileBuffer` — it's raw binary, not meant for
Mongo storage (no object storage exists in this app, per root `CLAUDE.md`'s ADR-0002 note) — update that
destructure:

```js
      sources: extracted.map(({ images, fileBuffer, ...s }) => s),
```

- [ ] **Step 6: Verify no other reference to `extracted[].fileBuffer` leaks into persisted data**

Run (from `server/`):
```bash
grep -n "fileBuffer" src/routes/packages.js
```
Expected: 7 matches total (this count corrected during Task 9's review — the original plan undercounted
by only tallying Step 5's additions, missing the shared helper's own parameter/call-site uses and the
`fileBuffer: null` arguments passed from Steps 3-4): the `dedupOrBuildStructure` function's own parameter
and its call to `buildStructuredLecture` (Step 2), the two `fileBuffer: null` call sites in
`runTranscriptGeneration`/`runYoutubeGeneration` (Steps 3-4), and the `runFilesGeneration` push, the
`dedupOrBuildStructure` call site, and the `sources:` destructure exclusion (all Step 5). None inside
anything written to `StudyPackage.create`/`updateOne` other than that explicitly-excluded `sources` line.

- [ ] **Step 7: Manual integration verification**

Start the server (`npm run dev` from `server/`, with `MONGODB_URI` pointed at a real/local MongoDB and
`OPENROUTER_API_KEY` or the configured Gemini key set — this step needs a real AI call, it cannot be
mocked). Using the existing frontend or a direct `curl`/Postman call:
1. `POST /api/packages/generate` with a short (200+ char) plain-text transcript. Poll
   `GET /api/packages/:id/status` until `completed`. Confirm in MongoDB (`db.studypackages.findOne`) that
   `structuredLectureId` is set, and `db.structuredlectures.findOne({_id: <that id>})` has a non-empty
   `chapters` array with `detectionMethod: "ai"`.
2. Submit the exact same transcript text again as a second `/generate` call for the same logged-in user.
   Confirm the response's package completes near-instantly (no real generation wait) and its content
   (chapters/quiz/etc.) matches the first package's — proof the clone-on-match path fired.
3. Upload a single real `.pptx` or `.docx` file with genuine heading/slide-title structure via
   `POST /api/packages/from-files`. Confirm its `StructuredLecture` has `detectionMethod: "layout"`.

- [ ] **Step 8: Commit**

```bash
git add server/src/routes/packages.js
git commit -m "feat: wire per-user dedup + structure detection into upload paths"
```

---

## Task 10: Additional test coverage for the dedup/clone service

**Files:**
- Modify: `server/src/services/structuredLecture.test.js`

**Interfaces:**
- Consumes: `findDuplicateStructuredLecture`, `findClonablePackage`, `cloneCompletedPackage` (Task 3).

- [ ] **Step 1: Add failing tests for the three model-querying functions**

Append to `server/src/services/structuredLecture.test.js`:

```js
vi.mock("../models/StructuredLecture.js", () => ({ default: { findOne: vi.fn() } }));
vi.mock("../models/StudyPackage.js", () => ({
  default: {
    findOne: vi.fn(() => ({ select: vi.fn().mockReturnThis(), sort: vi.fn().mockReturnThis(), lean: vi.fn() })),
    create: vi.fn(),
  },
}));

import StructuredLecture from "../models/StructuredLecture.js";
import StudyPackage from "../models/StudyPackage.js";
import { findDuplicateStructuredLecture, findClonablePackage, cloneCompletedPackage } from "./structuredLecture.js";

describe("findDuplicateStructuredLecture", () => {
  it("queries by owner + contentHash", async () => {
    StructuredLecture.findOne.mockResolvedValue({ _id: "sl1" });
    const result = await findDuplicateStructuredLecture({ owner: "u1", contentHash: "abc" });
    expect(StructuredLecture.findOne).toHaveBeenCalledWith({ owner: "u1", contentHash: "abc" });
    expect(result).toEqual({ _id: "sl1" });
  });
});

describe("findClonablePackage", () => {
  it("only matches a completed, non-deleted sibling package", async () => {
    const lean = vi.fn().mockResolvedValue({ _id: "p1", status: "completed" });
    const sort = vi.fn(() => ({ lean }));
    const select = vi.fn(() => ({ sort }));
    StudyPackage.findOne.mockReturnValue({ select });

    const result = await findClonablePackage({ owner: "u1", structuredLectureId: "sl1" });
    expect(StudyPackage.findOne).toHaveBeenCalledWith({ owner: "u1", structuredLectureId: "sl1", status: "completed", deletedAt: null });
    expect(result).toEqual({ _id: "p1", status: "completed" });
  });
});

describe("cloneCompletedPackage", () => {
  it("spreads the original's fields onto a new document for the new owner, dropping _id/createdAt/updatedAt", async () => {
    StudyPackage.create.mockResolvedValue({ _id: "new1" });
    const original = { _id: "old1", createdAt: new Date(), updatedAt: new Date(), owner: "u1", summary: [{ x: 1 }], status: "completed" };

    await cloneCompletedPackage({ original, owner: "u2" });

    expect(StudyPackage.create).toHaveBeenCalledWith({ owner: "u2", summary: [{ x: 1 }], status: "completed" });
  });
});
```

- [ ] **Step 2: Run test to verify the new tests fail before re-verifying they pass**

Run (from `server/`): `npx vitest run src/services/structuredLecture.test.js`
Expected: since the implementation from Task 3 already exists, these should PASS immediately (this task
only adds test coverage that was deferred from Task 3 to keep that task's own step count reasonable) — if
any fail, fix `structuredLecture.js` until all pass, then re-run.

- [ ] **Step 3: Run the full server test suite**

Run (from `server/`): `npm test`
Expected: all existing tests (187+ from before this plan) plus every new test added in Tasks 1-10 pass —
zero regressions.

- [ ] **Step 4: Commit**

```bash
git add server/src/services/structuredLecture.test.js
git commit -m "test: add coverage for StructuredLecture dedup/clone query functions"
```

---

## Plan Self-Review

**1. Spec coverage:**
- Per-user SHA-256 dedup, reuse-on-match — Tasks 3, 9. ✅
- `StructuredLecture` model, `{owner, contentHash}` keyed, separate from `StudyPackage` — Task 1. ✅
- Hybrid structure detection (rule-based DOCX/PPTX/PDF, AI fallback) — Tasks 4-6, 8. ✅
- Content classification sharing the same AI call as structure detection — Task 7 (classify-only mode
  reused for both structured and unstructured inputs). ✅
- `StructuredLecture` JSON shape exactly matching the spec (including `detectionMethod`,
  `detectionFallback`) — Task 1. ✅
- Error handling: AI failure → single-block fallback, never blocks upload — Task 8. ✅
- Open technical question (library capabilities) — resolved during plan-writing itself (mammoth's default
  style map, officeparser's title-placeholder AST nodes, pdfjs-dist's TextItem.transform), grounded in
  actual `node_modules` source reads, not assumed. ✅
- Testing approach (unit tests for hashing/dedup/layout extractors/fallback) — Tasks 3-8, 10. ✅

**2. Placeholder scan:** No "TBD"/"add appropriate error handling"/"similar to Task N" patterns — every
step has complete, real code, and no step introduces intentionally broken/dead intermediate code (an
earlier draft of Task 9 did this to narrate the plan-writing process; corrected during pre-flight review
before dispatch, per subagent-driven-development's pre-flight scan — a subagent implementer should only
ever be handed steps that are each independently correct).

**3. Type/name consistency:** `{title, order, text}[]` is the exact shape returned by
`extractDocxStructure`/`extractPptxStructure`/`extractPdfStructure` (Tasks 4-6) and consumed as
`knownSections` by `detectStructureAndClassify` (Task 7) and `buildStructuredLecture` (Task 8).
`{chapters, keywords}` is the exact shape returned by `detectStructureAndClassify` and consumed by
`buildStructuredLecture`. `hashCleanedText`/`findDuplicateStructuredLecture`/`findClonablePackage`/
`cloneCompletedPackage` (Task 3) are imported by these exact names in Task 9's `dedupOrBuildStructure`.
`structuredLectureId` (Task 2) is the exact field name set by `dedupOrBuildStructure` (Task 9) and read by
`findClonablePackage` (Task 3/9). `sourceType` values (`"pdf"|"docx"|"pptx"|"txt"|"md"|"srt"|"vtt"|
"youtube"|"mixed"`) match between `StructuredLecture`'s schema enum (Task 1) and every call site in Task 9.
