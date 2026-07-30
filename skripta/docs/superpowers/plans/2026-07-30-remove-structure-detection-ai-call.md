# Remove Structure-Detection AI Call Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate the AI call in `structureDetectionAi.js` (runs on every upload, output never consumed) and replace it with the deterministic paths the codebase already has, per `docs/superpowers/specs/2026-07-30-remove-structure-detection-ai-call-design.md`.

**Architecture:** `buildStructuredLecture.js` builds its chapter tree directly from rule-based layout extraction when available, or a single-block wrapper otherwise — no AI round-trip either way. Keywords always come from the existing deterministic frequency/casing heuristic. The dead AI call, its prompt module, its test, and its budget-map entries are deleted outright.

**Tech Stack:** Node.js (ESM), Vitest.

## Global Constraints

- No AI call anywhere in `buildStructuredLecture.js` or its call graph after this change.
- No migration required: `StructuredLecture.detectionMethod`'s existing `"ai"` enum value stays valid for historical rows; no code writes it going forward.
- `dedupOrBuildStructure()`'s external behavior (dedup, clone, `structuredLectureId` attachment, log line) is unchanged — only the second argument to `buildStructuredLecture()` is dropped, since there is no `ctx` left to pass to an AI call.
- Follow existing repo conventions: ESM imports, Vitest (`describe`/`it`/`expect`/`vi`), comments explain *why* not *what*.

---

### Task 1: Add `"heuristic"` to `StructuredLecture.detectionMethod` enum

**Files:**
- Modify: `server/src/models/StructuredLecture.js:70-76`

**Interfaces:**
- Produces: `detectionMethod` enum now accepts `"layout" | "ai" | "heuristic"` — Task 2 will write `"heuristic"` for the non-layout deterministic path; `"ai"` remains only for historical documents written before this change.

- [ ] **Step 1: Edit the schema**

Replace:

```js
    // Which path produced `chapters` — "layout" (rule-based, Tasks 4-6) or
    // "ai" (the narrow structure-detection call, Task 7) — kept for
    // debugging/QA, not used in any decision logic.
    detectionMethod: { type: String, enum: ["layout", "ai"], required: true },
    // true only when the AI structure call failed/timed out and the safe
    // single-block fallback (see Task 8) was used instead.
    detectionFallback: { type: Boolean, default: false },
```

with:

```js
    // Which path produced `chapters` — "layout" (rule-based extraction
    // succeeded) or "heuristic" (no usable layout signal, single-block
    // fallback used) — kept for debugging/QA, not used in any decision
    // logic. "ai" is kept in this enum only so documents written before
    // the structure-detection AI call was removed (see
    // docs/superpowers/specs/2026-07-30-remove-structure-detection-ai-call-design.md)
    // remain valid on read/re-save; no code path writes "ai" anymore.
    detectionMethod: { type: String, enum: ["layout", "ai", "heuristic"], required: true },
    // true whenever detectionMethod !== "layout" — i.e. the single-block
    // heuristic path was used because no layout signal was available.
    detectionFallback: { type: Boolean, default: false },
```

- [ ] **Step 2: Commit**

```bash
git add server/src/models/StructuredLecture.js
git commit -m "feat: allow heuristic detectionMethod on StructuredLecture"
```

---

### Task 2: Rewrite `buildStructuredLecture.js` to remove the AI call

**Files:**
- Modify: `server/src/ai/pipeline/buildStructuredLecture.js` (full rewrite)
- Modify: `server/src/routes/packages.js:311` (drop the now-unused second argument)
- Test: `server/src/ai/pipeline/buildStructuredLecture.test.js` (full rewrite)

**Interfaces:**
- Consumes: `extractDocxStructure`/`extractPptxStructure`/`extractPdfStructure` from `./layoutExtraction.js` (each returns `Array<{title: string|null, order: number, text: string}> | null`, unchanged); `hashCleanedText` from `../../services/structuredLecture.js` (unchanged); `StructuredLecture.create` from `../../models/StructuredLecture.js` (unchanged, now accepting `detectionMethod: "heuristic"` per Task 1).
- Produces: `buildStructuredLecture({owner, cleanedText, sourceType, fileBuffer, isSingleFile})` — **note the dropped second `ctx` parameter** — returns `Promise<StructuredLectureDoc>`. Caller in `routes/packages.js` must be updated to match (single-argument call).

- [ ] **Step 1: Write the failing tests (replacing the old AI-mocking suite)**

Replace the entire contents of `server/src/ai/pipeline/buildStructuredLecture.test.js` with:

```js
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./layoutExtraction.js", () => ({
  extractDocxStructure: vi.fn(),
  extractPptxStructure: vi.fn(),
  extractPdfStructure: vi.fn(),
}));
vi.mock("../../models/StructuredLecture.js", () => ({
  default: { create: vi.fn((doc) => Promise.resolve({ _id: "sl1", ...doc })) },
}));

import { extractDocxStructure, extractPptxStructure, extractPdfStructure } from "./layoutExtraction.js";
import StructuredLecture from "../../models/StructuredLecture.js";
import { buildStructuredLecture } from "./buildStructuredLecture.js";

describe("buildStructuredLecture", () => {
  beforeEach(() => vi.clearAllMocks());

  it("builds one chapter per known section directly from layout extraction, with no AI call", async () => {
    extractDocxStructure.mockResolvedValue([
      { title: "Intro", order: 0, text: "Stacks are LIFO structures." },
      { title: "Queues", order: 1, text: "Queues are FIFO structures." },
    ]);

    const doc = await buildStructuredLecture({
      owner: "u1",
      cleanedText: "Stacks are LIFO structures. Queues are FIFO structures.",
      sourceType: "docx",
      fileBuffer: Buffer.from("x"),
      isSingleFile: true,
    });

    expect(extractDocxStructure).toHaveBeenCalled();
    expect(StructuredLecture.create).toHaveBeenCalledWith(
      expect.objectContaining({
        detectionMethod: "layout",
        detectionFallback: false,
        chapters: [
          {
            title: "Intro",
            order: 0,
            sections: [{ title: "Intro", order: 0, blocks: [{ type: "prose", text: "Stacks are LIFO structures." }] }],
          },
          {
            title: "Queues",
            order: 1,
            sections: [{ title: "Queues", order: 0, blocks: [{ type: "prose", text: "Queues are FIFO structures." }] }],
          },
        ],
      })
    );
    expect(doc._id).toBe("sl1");
  });

  it("falls back to a single unstructured block when the layout extractor finds no usable headings", async () => {
    extractDocxStructure.mockResolvedValue(null);

    await buildStructuredLecture({
      owner: "u1",
      cleanedText: "Flat text with no headings.",
      sourceType: "docx",
      fileBuffer: Buffer.from("x"),
      isSingleFile: true,
    });

    expect(StructuredLecture.create).toHaveBeenCalledWith(
      expect.objectContaining({
        detectionMethod: "heuristic",
        detectionFallback: true,
        chapters: [
          {
            title: "Full material",
            order: 0,
            sections: [{ title: null, order: 0, blocks: [{ type: "prose", text: "Flat text with no headings." }] }],
          },
        ],
      })
    );
  });

  it("falls back to a single unstructured block when the layout extractor throws (corrupted file buffer), never rejecting", async () => {
    extractDocxStructure.mockRejectedValue(new Error("mammoth: corrupted zip"));

    const doc = await buildStructuredLecture({
      owner: "u1",
      cleanedText: "Some text.",
      sourceType: "docx",
      fileBuffer: Buffer.from("x"),
      isSingleFile: true,
    });

    expect(StructuredLecture.create).toHaveBeenCalledWith(
      expect.objectContaining({ detectionMethod: "heuristic", detectionFallback: true })
    );
    expect(doc._id).toBe("sl1");
  });

  it("uses the single-block path directly for plain text input (no layout extractor exists for txt)", async () => {
    await buildStructuredLecture({
      owner: "u1",
      cleanedText: "Plain text with no structure signal.",
      sourceType: "txt",
      fileBuffer: null,
      isSingleFile: true,
    });

    expect(extractDocxStructure).not.toHaveBeenCalled();
    expect(extractPptxStructure).not.toHaveBeenCalled();
    expect(extractPdfStructure).not.toHaveBeenCalled();
    expect(StructuredLecture.create).toHaveBeenCalledWith(expect.objectContaining({ detectionMethod: "heuristic" }));
  });

  it("skips the layout path entirely for a multi-file upload, even if sourceType is a single known type", async () => {
    await buildStructuredLecture({
      owner: "u1",
      cleanedText: "Combined text.",
      sourceType: "docx",
      fileBuffer: Buffer.from("x"),
      isSingleFile: false,
    });

    expect(extractDocxStructure).not.toHaveBeenCalled();
    expect(StructuredLecture.create).toHaveBeenCalledWith(expect.objectContaining({ detectionMethod: "heuristic" }));
  });

  it("derives keywords deterministically via the frequency/casing heuristic, not AI", async () => {
    extractDocxStructure.mockResolvedValue(null);
    const text = "Binary Trees are used often. Binary Trees have nodes. Nodes have Children.";

    await buildStructuredLecture({
      owner: "u1",
      cleanedText: text,
      sourceType: "docx",
      fileBuffer: Buffer.from("x"),
      isSingleFile: true,
    });

    const savedDoc = StructuredLecture.create.mock.calls[0][0];
    expect(savedDoc.keywords).toEqual(expect.arrayContaining(["binary", "trees", "nodes"]));
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd server && npx vitest run src/ai/pipeline/buildStructuredLecture.test.js`
Expected: FAIL — the current implementation still imports and calls `detectStructureAndClassify`, so `StructuredLecture.create` is invoked with `detectionMethod: "ai"` (or the classify-only shape), not the new deterministic shapes the tests above expect.

- [ ] **Step 3: Replace `buildStructuredLecture.js`**

Replace the entire contents of `server/src/ai/pipeline/buildStructuredLecture.js` with:

```js
import StructuredLecture from "../../models/StructuredLecture.js";
import { hashCleanedText } from "../../services/structuredLecture.js";
import { extractDocxStructure, extractPptxStructure, extractPdfStructure } from "./layoutExtraction.js";

// Simple frequency/casing heuristic, code-only — the only keyword source
// now that structure detection never calls AI (see
// docs/superpowers/specs/2026-07-30-remove-structure-detection-ai-call-design.md).
// Picks capitalized or 6+ char words appearing 2+ times, excluding a small
// stopword list, capped at 20.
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

// Wraps already-known, titled sections (from rule-based layout extraction)
// as one chapter per section, each holding a single "prose" block with
// that section's full text — a direct, code-only port of what the
// removed classify-only AI call used to produce structurally, minus
// per-block type classification (nothing downstream reads block type
// today; see the design spec's Decision 1).
function chaptersFromKnownSections(knownSections) {
  return knownSections.map((section) => ({
    title: section.title,
    order: section.order,
    sections: [{ title: section.title, order: 0, blocks: [{ type: "prose", text: section.text }] }],
  }));
}

// Wraps the whole cleaned text as one chapter/section/prose block — the
// deterministic path whenever no rule-based layout signal is available
// (txt/md/srt/vtt/youtube, multi-file uploads, or a single-file layout
// extractor that found no usable headings/threw). Never blocks the upload.
function singleBlockFallback(cleanedText) {
  return {
    title: "Full material",
    order: 0,
    sections: [{ title: null, order: 0, blocks: [{ type: "prose", text: cleanedText }] }],
  };
}

const LAYOUT_EXTRACTORS = { docx: extractDocxStructure, pptx: extractPptxStructure, pdf: extractPdfStructure };

export async function buildStructuredLecture({ owner, cleanedText, sourceType, fileBuffer, isSingleFile }) {
  const contentHash = hashCleanedText(cleanedText);

  let knownSections = null;
  // Rule-based layout path only applies to single-file PDF/DOCX/PPTX
  // uploads — merging heterogeneous per-file layouts for a multi-file
  // upload is out of scope (matches the original design spec's Global
  // Constraints).
  const layoutExtractor = isSingleFile ? LAYOUT_EXTRACTORS[sourceType] : null;
  if (layoutExtractor && fileBuffer) {
    // The extractors have no internal error handling, and a corrupted/
    // malformed single-file buffer can make mammoth/officeparser/pdfjs-dist
    // throw. Treat a thrown error exactly like a null return (no usable
    // layout signal) so it falls through to the single-block path below
    // instead of propagating out of this function.
    try {
      knownSections = await layoutExtractor(fileBuffer);
    } catch (err) {
      console.warn(`[structure] layout extraction failed, using single-block fallback: ${err.message}`);
      knownSections = null;
    }
  }

  const chapters = knownSections ? chaptersFromKnownSections(knownSections) : [singleBlockFallback(cleanedText)];
  const detectionMethod = knownSections ? "layout" : "heuristic";

  return StructuredLecture.create({
    owner,
    contentHash,
    sourceType,
    chapters,
    keywords: extractKeywordsFallback(cleanedText),
    detectionMethod,
    detectionFallback: detectionMethod !== "layout",
  });
}
```

- [ ] **Step 4: Update the one call site to drop the now-unused second argument**

In `server/src/routes/packages.js`, in `dedupOrBuildStructure()` (around line 311), replace:

```js
  const structured = await buildStructuredLecture({ owner: ownerId, cleanedText, sourceType, fileBuffer, isSingleFile }, { ownerId, packageId: id });
```

with:

```js
  const structured = await buildStructuredLecture({ owner: ownerId, cleanedText, sourceType, fileBuffer, isSingleFile });
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd server && npx vitest run src/ai/pipeline/buildStructuredLecture.test.js`
Expected: PASS (6 tests).

- [ ] **Step 6: Commit**

```bash
git add server/src/ai/pipeline/buildStructuredLecture.js server/src/ai/pipeline/buildStructuredLecture.test.js server/src/routes/packages.js
git commit -m "feat: build StructuredLecture deterministically, no AI call"
```

---

### Task 3: Delete the dead AI call, its prompt module, its test, and its budget entries

**Files:**
- Delete: `server/src/ai/pipeline/structureDetectionAi.js`
- Delete: `server/src/ai/pipeline/structureDetectionAi.test.js`
- Delete: `server/src/prompt/structurePrompt.js`
- Modify: `server/src/ai/generation/callAi.js:31-32`

**Interfaces:**
- Consumes: nothing new.
- Produces: `MAX_OUTPUT_TOKENS`/`CALL_TIMEOUT_MS` (from `callAi.js`) no longer have a `structure` key — confirmed by Step 1's grep that nothing else reads it after Task 2.

- [ ] **Step 1: Confirm no remaining references before deleting**

Run: `cd server && grep -rn "structureDetectionAi\|structurePrompt\|detectStructureAndClassify" src --include=*.js`
Expected: only matches inside the three files being deleted in this task (after Task 2's rewrite already removed `buildStructuredLecture.js`'s import of `structureDetectionAi.js`).

- [ ] **Step 2: Delete the dead files**

```bash
git rm server/src/ai/pipeline/structureDetectionAi.js server/src/ai/pipeline/structureDetectionAi.test.js server/src/prompt/structurePrompt.js
```

- [ ] **Step 3: Remove the orphaned `structure` budget entries**

In `server/src/ai/generation/callAi.js`, replace:

```js
export const MAX_OUTPUT_TOKENS = { teaching: 9000, assessment: 9000, section: 8000, explain: 1536, image: 2048, chunk: 7000, structure: 4000 };
export const CALL_TIMEOUT_MS = { teaching: 120000, assessment: 120000, section: 90000, explain: 30000, image: 60000, chunk: 120000, structure: 45000 };
```

with:

```js
export const MAX_OUTPUT_TOKENS = { teaching: 9000, assessment: 9000, section: 8000, explain: 1536, image: 2048, chunk: 7000 };
export const CALL_TIMEOUT_MS = { teaching: 120000, assessment: 120000, section: 90000, explain: 30000, image: 60000, chunk: 120000 };
```

- [ ] **Step 4: Run the full backend test suite**

Run: `cd server && npx vitest run`
Expected: PASS — no test references the deleted files (Task 2 already replaced the only test that imported `structureDetectionAi.js` indirectly via mocking); no other suite imports `MAX_OUTPUT_TOKENS.structure`/`CALL_TIMEOUT_MS.structure`.

- [ ] **Step 5: Commit**

```bash
git add -A server/src/ai/generation/callAi.js
git commit -m "chore: delete dead structure-detection AI call and its budget entries"
```

---

## Self-Review Notes (completed during plan writing)

- **Spec coverage:** Decisions 1-6 of the design spec map to Task 2 (chapters-from-known-sections, single-block-direct, keywords-always-heuristic) and Task 1+3 (enum, dead-code deletion, budget entries). The "Impact Summary" section is a consequence of these tasks, not a separate implementation step.
- **Placeholder scan:** none found — every step has complete, exact code.
- **Type consistency:** `buildStructuredLecture()`'s new single-argument signature (Task 2) is used consistently in its own test file and in the one real call site updated in the same task; no other file constructs a `StructuredLecture` or calls `buildStructuredLecture`.
