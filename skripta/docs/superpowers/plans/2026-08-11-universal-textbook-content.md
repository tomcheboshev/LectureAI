# Universal Textbook Content System Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend the generated study package's "Notes" tab so it presents non-CS subjects (History,
Mathematics, Statistics, and beyond) as well as it already presents CS/Turing-machine content: add a
`Timeline` primitive for chronological content, a `DataChart` primitive for quantitative comparisons, a
best-effort prompt nudge toward more consistent `definition` callout usage, and remove three AI-generated
fields that have had no frontend consumer since a prior round.

**Architecture:** Two new chapter-level fields (`timeline_events`, `data_visualizations`) added to the
existing `CHAPTER_CORE_FIELDS` schema fragment (`server/src/prompt/schema.js`), governed by two new prompt
rule fragments wired into the two prompts that produce chapters (`TEACHING_SYSTEM_PROMPT` full path,
`SUMMARY_CHUNK_SYSTEM_PROMPT` chunked path). Two new small, single-purpose Vue components
(`Timeline.vue`, `DataChart.vue`) render them, following the exact file/prop/CSS conventions of their
existing siblings (`FormulaBlock.vue`, `NumberedSteps.vue`, `KeyTakeaways.vue`). Both fields are optional,
`Mixed`-typed, subject-conditional, `[]` by default — no Mongoose schema change needed beyond the
prompt-facing shape.

**Tech Stack:** Vue 3 `<script setup>`, Tailwind v4 + `style.css`'s CSS-custom-property token system,
Node/Express prompt-composition modules (`server/src/prompt/`), Vitest (`server/`).

## Global Constraints

- Every new field is optional and subject-conditional, defaulting to `[]` — never assume presence; every
  new render site is `v-if`-guarded, matching every existing subject-conditional field in this codebase.
- No new npm dependencies anywhere (the chart is deliberately dependency-free CSS, not Chart.js).
- Dark mode via the existing `.dark` selector convention only (`style.css`) — no new theming mechanism.
- `Timeline.vue`/`DataChart.vue` follow the existing small-single-purpose-component convention
  (`FormulaBlock.vue`/`KeyTakeaways.vue`/`NumberedSteps.vue`'s size and prop surface), styled via dedicated
  CSS classes using `var(--color-neutral-*)`/`var(--color-primary)`/etc. tokens from `style.css`'s `@theme`
  block — not raw hex values, not inline `style` attributes.
- Server-side changes are confined to `server/src/prompt/*.js` and `server/src/ai/pipeline/
  sectionValidators.js`/`packageValidator.js` — no changes to the generation pipeline's control flow.
- The definition-callout prompt change (Task 4) is explicitly a best-effort, stochastic nudge — do not
  add a test asserting the AI actually produces more `definition` callouts; that cannot be asserted
  deterministically.
- `server/` has a real Vitest suite (`npx vitest run` from `server/`) — every backend task must leave it
  green, including `src/prompt/promptSize.test.js`'s composed-prompt-length ceilings (see Task 1/2/3, each
  of which changes composed prompt length and must update `CEILINGS` to the actual new measured value,
  matching this file's own established convention of a comment explaining why the ceiling moved).
- `client/` has no test runner (`client/CLAUDE.md`) — frontend task verification is a manual browser check
  against the dev server.

---

### Task 1: Remove `easy_explanation`/`advanced_explanation`/`real_world_analogy`

**Files:**
- Modify: `server/src/prompt/schema.js:9-45` (`CHAPTER_CORE_FIELDS`)
- Modify: `server/src/prompt/rules.js:194-208` (`PREMIUM_ENRICHMENT_RULE` + `PREMIUM_ENRICHMENT_RULE_COMPACT`
  + their preceding comment)
- Modify: `server/src/prompt/examples.js:6-38,44-60` (`CHAPTER_WORKED_EXAMPLE` + `_COMPACT`)
- Modify: `server/src/ai/provider/mock.js:37-56` (`makeChapter`)
- Modify: `server/src/ai/generation/fullGeneration.test.js:22-24`
- Modify: `server/src/ai/generation/chunkedGeneration.test.js:28-30`
- Modify: `server/src/prompt/promptSize.test.js:20-31` (`CEILINGS`)

**Interfaces:**
- Consumes: none.
- Produces: a `CHAPTER_CORE_FIELDS` fragment with 3 fewer fields — Task 2 and Task 3 both add fields to
  this same fragment afterward, so this task must land first (or its removal will conflict with their
  additions if done out of order).

- [ ] **Step 1: Remove the three fields from `CHAPTER_CORE_FIELDS`**

In `server/src/prompt/schema.js`, delete these three lines from `CHAPTER_CORE_FIELDS` (currently lines
12-14, directly after `"description"` and before `"memory_trick"`):

```js
      "easy_explanation": "String (2-3 sentences explaining this topic the way you'd explain it to a curious beginner with zero background in the subject — plain language, everyday words, no jargon, no formulas)",
      "advanced_explanation": "String (2-4 sentences going deeper than \`description\` — nuance, an edge case, or a connection to more advanced material, aimed at a student who already gets the basics and wants more. Empty string \\"\\" only if this topic genuinely has no natural \\"deeper layer\\" to add.)",
      "real_world_analogy": "String (a vivid, concrete real-world comparison that makes the abstract mechanism intuitive. Empty string \\"\\" only if the topic genuinely resists a natural analogy — which should be rare.)",
```

So `CHAPTER_CORE_FIELDS` goes directly from `"description"` to `"memory_trick"`.

- [ ] **Step 2: Update `PREMIUM_ENRICHMENT_RULE` and its comment**

In `server/src/prompt/rules.js`, replace the comment block directly above `PREMIUM_ENRICHMENT_RULE`
(currently lines 194-203) with:

```js
// The "premium study notes" fields (key_idea/memory_trick/common_mistakes/exam_tip on every chapter) are
// what separates this from a plain AI summary — but each is deliberately short (one sentence to a few), so
// the added richness doesn't blow up output size or generation time. Optional fields (memory_trick/exam_tip)
// should still be filled in whenever a genuine one exists — leave "" only when nothing authentic fits,
// never as a shortcut. These are plain empty strings, never the JSON literal null (see
// OUTPUT_REQUIREMENTS) — a class of value the frontend and JSON.parse both handle more predictably than a
// nullable field.
```

Replace `PREMIUM_ENRICHMENT_RULE` with:

```js
export const PREMIUM_ENRICHMENT_RULE = `**Premium enrichment fields (every chapter):** \`key_idea\` is the one sentence a student should remember even if they forget everything else — make it punchy and specific, not a generic restatement of the title. \`memory_trick\` should be genuinely vivid and specific to this exact content, never generic ("it's like a system that organizes things") — write \`""\` rather than force a weak one. \`common_mistakes\` names real, specific traps (0-3 items, empty array if none apply) — not vague cautions. \`exam_tip\` names an actual testable pattern for this topic, or \`""\` if this material isn't typically assessed directly. An honestly empty field beats a fabricated weak one, every time — but this is not a license to skip a whole section you find difficult, only to leave one specific field blank when nothing authentic genuinely fits it.`;
```

Replace `PREMIUM_ENRICHMENT_RULE_COMPACT` with:

```js
export const PREMIUM_ENRICHMENT_RULE_COMPACT = `**Premium fields (every chapter):** \`key_idea\` — the one sentence to remember, punchy and specific, not a title restatement. \`memory_trick\` — vivid and specific to this content, or \`""\` if nothing genuinely fits (never generic/forced). \`common_mistakes\` — 0-3 real specific traps, else \`[]\`. \`exam_tip\` — an actual testable pattern, or \`""\`. An honest empty field beats a fabricated weak one.`;
```

- [ ] **Step 3: Update the worked examples**

In `server/src/prompt/examples.js`, delete these three lines from `CHAPTER_WORKED_EXAMPLE` (currently lines
11-13, between `"description"` and `"memory_trick"`):

```js
  "easy_explanation": "Think of a BST like a game of \\"guess my number, higher or lower\\" — every guess (node) tells you to look only at the smaller half or the larger half next, so you never have to check the whole list.",
  "advanced_explanation": "Self-balancing variants (AVL, Red-Black trees) fix the sorted-input worst case by performing rotations after each insert, keeping height within a constant factor of $\\\\log_2 n$ at the cost of extra bookkeeping per write — a tradeoff plain BSTs don't make.",
  "real_world_analogy": "Like a well-organized filing cabinet where folders are always in alphabetical order — you can jump straight to roughly the right drawer instead of checking every folder from the front.",
```

And delete these three lines from `CHAPTER_WORKED_EXAMPLE_COMPACT` (currently lines 49-51, same position):

```js
  "easy_explanation": "Think of a BST like a game of \\"guess my number, higher or lower\\" — every guess (node) tells you to look only at the smaller half or the larger half next.",
  "advanced_explanation": "Self-balancing variants (AVL, Red-Black trees) fix the sorted-input worst case by performing rotations after each insert, keeping height within a constant factor of $\\\\log_2 n$ at the cost of extra bookkeeping per write.",
  "real_world_analogy": "Like a well-organized filing cabinet where folders are always alphabetical — you jump straight to roughly the right drawer instead of checking every folder.",
```

- [ ] **Step 4: Update the mock AI provider's fixture chapter**

In `server/src/ai/provider/mock.js`, delete these three lines from `makeChapter()` (currently lines 43-45,
between `description` and `memory_trick`):

```js
    easy_explanation: `In plain terms, mock chapter ${i + 1} covers one basic idea, explained simply.`,
    advanced_explanation: `Going a bit deeper, mock chapter ${i + 1} connects to a related, more advanced idea.`,
    real_world_analogy: `Mock chapter ${i + 1} is like a familiar everyday process.`,
```

- [ ] **Step 5: Update the two generation test fixtures**

In `server/src/ai/generation/fullGeneration.test.js`, delete lines 22-24 (the same three fields, in a
fixture chapter object used by that test file). In `server/src/ai/generation/chunkedGeneration.test.js`,
delete lines 28-30 (same fields, same pattern). In both files, confirm the surrounding fixture object is
still valid JS after the deletion (a trailing comma on the previous line is fine, no dangling comma issues
expected since these were middle lines).

- [ ] **Step 6: Run the full backend test suite and fix the prompt-size ceiling**

```bash
cd server
npx vitest run
```

Expect `src/prompt/promptSize.test.js`'s `"TEACHING_SYSTEM_PROMPT is below its pre-compression baseline"`
and `"the chunk prompt (highest call frequency) is meaningfully compressed"` tests to now report a NEW
(smaller) actual length than the current `CEILINGS.teaching`/`CEILINGS.chunk` values — but since removing
text only shrinks the prompt, these specific tests should still PASS (a lower actual length is still below
the existing ceiling). Confirm the full suite is green. If any other test fails referencing
`easy_explanation`/`advanced_explanation`/`real_world_analogy`, grep for it and remove that reference too:

```bash
grep -rln "easy_explanation\|advanced_explanation\|real_world_analogy" server/src
```

Expected after this task: zero matches.

- [ ] **Step 7: Commit**

```bash
git add server/src/prompt/schema.js server/src/prompt/rules.js server/src/prompt/examples.js server/src/ai/provider/mock.js server/src/ai/generation/fullGeneration.test.js server/src/ai/generation/chunkedGeneration.test.js
git commit -m "feat: stop generating easy_explanation/advanced_explanation/real_world_analogy"
```

---

### Task 2: Add `timeline_events` field + prompt rule

**Files:**
- Modify: `server/src/prompt/schema.js` (`CHAPTER_CORE_FIELDS`)
- Modify: `server/src/prompt/rules.js` (new `TIMELINE_RULES` / `TIMELINE_RULES_COMPACT`)
- Modify: `server/src/prompt/builders.js` (import + wire into `TEACHING_SYSTEM_PROMPT` and
  `SUMMARY_CHUNK_SYSTEM_PROMPT`)
- Modify: `server/src/ai/provider/mock.js` (`makeChapter` fixture)
- Modify: `server/src/prompt/promptSize.test.js` (`CEILINGS`)

**Interfaces:**
- Consumes: `CHAPTER_CORE_FIELDS` (Task 1's post-removal state).
- Produces: a `timeline_events` field on every chapter object, shape `[{ period: string, title: string,
  description: string }]`, consumed by Task 5's `Timeline.vue`.

- [ ] **Step 1: Add `timeline_events` to `CHAPTER_CORE_FIELDS`**

In `server/src/prompt/schema.js`, insert this new field directly after `"algorithms_or_processes"` (so it
sits between `algorithms_or_processes` and `diagrams_or_tables_explained`):

```js
      "timeline_events": [
        { "period": "String (a date, date range, or era as stated or clearly implied by the source — e.g. \\"July 14, 1789\\", \\"May 1789\\", \\"18th century\\". Never invented.)", "title": "String (short label for this event)", "description": "String (what happened and why it matters to this chapter's narrative, 1-3 sentences)" }
      ],
```

- [ ] **Step 2: Add `TIMELINE_RULES` and `TIMELINE_RULES_COMPACT`**

In `server/src/prompt/rules.js`, add these two new exports directly after `DIAGRAM_RULES_COMPACT` (after
line 71, before the `MATERIAL_CLASSIFICATION_RULE` comment block):

```js
export const TIMELINE_RULES = `### TIMELINE EVENTS
Populate a chapter's \`timeline_events\` array ONLY when its content is fundamentally a chronological sequence of dated real-world events — a historical narrative, a company/product/discovery timeline, or similar — where the actual dates or periods carry meaning a student needs. For a genuine step-by-step procedure, algorithm, derivation, or method (even one with sequential stages), use \`algorithms_or_processes\` instead, not \`timeline_events\` — the two are not interchangeable. Most chapters, across most subjects, will have an empty \`timeline_events\` array; that is correct, not a gap to fill. When you do populate it: \`period\` is the actual date/date-range/era as stated or clearly implied by the source (never invented or estimated beyond what the material supports); \`title\` is a short label for the event; \`description\` is 1-3 sentences on what happened and why it matters to the chapter's narrative. List events in chronological order.`;

export const TIMELINE_RULES_COMPACT = `### TIMELINE EVENTS
\`timeline_events\` — only for a chapter that's fundamentally a chronological sequence of dated real-world events (history, a product/discovery timeline); use \`algorithms_or_processes\` instead for step-by-step procedures/algorithms. Empty \`[]\` for most chapters. Each entry: \`period\` (real date/era from the source, never invented), \`title\`, \`description\` (1-3 sentences), listed in chronological order.`;
```

- [ ] **Step 3: Wire the new rules into both chapter-producing prompts**

In `server/src/prompt/builders.js`, add `TIMELINE_RULES` and `TIMELINE_RULES_COMPACT` to the import from
`./rules.js` (in the existing multi-line import block, alongside `DIAGRAM_RULES`/`DIAGRAM_RULES_COMPACT`):

```js
  DIAGRAM_RULES,
  DIAGRAM_RULES_COMPACT,
  TIMELINE_RULES,
  TIMELINE_RULES_COMPACT,
```

In `TEACHING_SYSTEM_PROMPT`'s array (the `[...]` passed to `.join("\n\n---\n\n")`), insert `TIMELINE_RULES`
directly after `DIAGRAM_RULES` and before `CODE_PLAYGROUND_RULE`:

```js
  FORMULA_RULES,
  DIAGRAM_RULES,
  TIMELINE_RULES,
  CODE_PLAYGROUND_RULE,
```

In `SUMMARY_CHUNK_SYSTEM_PROMPT`'s array, insert `TIMELINE_RULES_COMPACT` directly after
`DIAGRAM_RULES_COMPACT` and before `CODE_PLAYGROUND_RULE_COMPACT`:

```js
  FORMULA_RULES_COMPACT,
  DIAGRAM_RULES_COMPACT,
  TIMELINE_RULES_COMPACT,
  CODE_PLAYGROUND_RULE_COMPACT,
```

- [ ] **Step 4: Add the fixture field to the mock provider**

In `server/src/ai/provider/mock.js`'s `makeChapter()`, add a line directly after
`algorithms_or_processes` (after the line ending `Step 2 of mock chapter ${i + 1}.\`],`):

```js
    timeline_events: [],
```

- [ ] **Step 5: Run tests and fix the prompt-size ceiling**

```bash
cd server
npx vitest run src/prompt/promptSize.test.js
```

This WILL fail — `TEACHING_SYSTEM_PROMPT.length` and `buildSummaryChunkSystemPrompt().length` are now
larger than `CEILINGS.teaching`/`CEILINGS.chunk`. Read the actual measured length from the assertion
failure message (Vitest prints both the expected ceiling and the actual value on failure). Update
`server/src/prompt/promptSize.test.js`'s `CEILINGS` object: set `teaching` and `chunk` to the actual
measured value rounded up to the next 50, and add a comment explaining the increase, following this file's
own established convention (see the existing comment above `chunk: 18300` for the exact style to match):

```js
const CEILINGS = {
  teaching: /* actual measured value, rounded up to the next 50 */,
  // Raised again for the Universal Textbook Content initiative's
  // TIMELINE_RULES/TIMELINE_RULES_COMPACT addition (timeline_events field +
  // rule) — a deliberate, small, justified addition, not accidental bloat.
  chunk: /* actual measured value, rounded up to the next 50 */,
  teachingSynthesis: 11000,
  assessmentSynthesis: 15700,
};
```

Then run the full suite to confirm everything is green:

```bash
npx vitest run
```

- [ ] **Step 6: Commit**

```bash
git add server/src/prompt/schema.js server/src/prompt/rules.js server/src/prompt/builders.js server/src/ai/provider/mock.js server/src/prompt/promptSize.test.js
git commit -m "feat: add timeline_events chapter field for chronological content"
```

---

### Task 3: Add `data_visualizations` field + prompt rule + sanitizer

**Files:**
- Modify: `server/src/prompt/schema.js` (`CHAPTER_CORE_FIELDS`)
- Modify: `server/src/prompt/rules.js` (new `DATA_VISUALIZATION_RULES` / `_COMPACT`)
- Modify: `server/src/prompt/builders.js` (import + wire into both prompts)
- Modify: `server/src/ai/provider/mock.js` (`makeChapter` fixture)
- Modify: `server/src/ai/pipeline/sectionValidators.js` (new `sanitizeChapterDataVisualizations`)
- Modify: `server/src/ai/pipeline/packageValidator.js` (wire the new sanitizer into `validateSummary`)
- Test: `server/src/ai/pipeline/sectionValidators.test.js` (new test for the sanitizer)
- Modify: `server/src/prompt/promptSize.test.js` (`CEILINGS`)

**Interfaces:**
- Consumes: `CHAPTER_CORE_FIELDS` (Task 2's state, includes `timeline_events`).
- Produces: a `data_visualizations` field on every chapter object, shape `[{ type: "bar", title: string,
  unit: string, items: [{ label: string, value: number }] }]` after sanitization, consumed by Task 6's
  `DataChart.vue`. `sanitizeChapterDataVisualizations(dataVisualizations, warnings)` — same signature shape
  as the existing `sanitizeChapterFormulas(formulas, warnings)`.

- [ ] **Step 1: Add `data_visualizations` to `CHAPTER_CORE_FIELDS`**

In `server/src/prompt/schema.js`, insert this new field directly after the closing `],` of
`"diagrams_or_tables_explained"` (so it sits between `diagrams_or_tables_explained` and `code_explained`):

```js
      "data_visualizations": [
        { "type": "bar", "title": "String", "unit": "String (e.g. \\"%\\", \\"million people\\" — empty string if unitless)", "items": [ { "label": "String", "value": 0 } ] }
      ],
```

- [ ] **Step 2: Add `DATA_VISUALIZATION_RULES` and `DATA_VISUALIZATION_RULES_COMPACT`**

In `server/src/prompt/rules.js`, add these two new exports directly after `TIMELINE_RULES_COMPACT` (added
in Task 2):

```js
export const DATA_VISUALIZATION_RULES = `### DATA VISUALIZATIONS
Populate a chapter's \`data_visualizations\` array ONLY when the material contains a genuine quantitative comparison (a real statistic, measurement, or dataset from the source) that reads faster as a bar comparison than as a table — e.g. comparing population/output/percentage/frequency across a handful of categories. Never invent numbers to fill this field; leave it as an empty array \`[]\` whenever the source has no real quantitative comparison, or when the data is more naturally read as a table (more than two meaningful columns per row, or a non-numeric comparison) — prefer a Markdown table in \`diagrams_or_tables_explained\` in that case. Each entry: \`type\` is always \`"bar"\`; \`title\` names what's being compared; \`unit\` is the short unit label for the values (e.g. \`"%"\`, \`"million people"\`, or \`""\` if unitless); \`items\` is the list of \`{label, value}\` pairs being compared (the real numbers from the source, not estimates).`;

export const DATA_VISUALIZATION_RULES_COMPACT = `### DATA VISUALIZATIONS
\`data_visualizations\` — only for a genuine quantitative comparison from the source (real statistic/measurement/dataset) that reads faster as bars than a table; else \`[]\`. Never invent numbers. Prefer a Markdown table instead when the data has more than two meaningful columns or isn't numeric. Each entry: \`type: "bar"\`, \`title\`, \`unit\` (or \`""\`), \`items: [{label, value}]\` using real source numbers.`;
```

- [ ] **Step 3: Wire the new rules into both chapter-producing prompts**

In `server/src/prompt/builders.js`, add `DATA_VISUALIZATION_RULES`/`DATA_VISUALIZATION_RULES_COMPACT` to
the import block, alongside `TIMELINE_RULES`/`TIMELINE_RULES_COMPACT`:

```js
  TIMELINE_RULES,
  TIMELINE_RULES_COMPACT,
  DATA_VISUALIZATION_RULES,
  DATA_VISUALIZATION_RULES_COMPACT,
```

In `TEACHING_SYSTEM_PROMPT`'s array, insert `DATA_VISUALIZATION_RULES` directly after `TIMELINE_RULES`:

```js
  FORMULA_RULES,
  DIAGRAM_RULES,
  TIMELINE_RULES,
  DATA_VISUALIZATION_RULES,
  CODE_PLAYGROUND_RULE,
```

In `SUMMARY_CHUNK_SYSTEM_PROMPT`'s array, insert `DATA_VISUALIZATION_RULES_COMPACT` directly after
`TIMELINE_RULES_COMPACT`:

```js
  FORMULA_RULES_COMPACT,
  DIAGRAM_RULES_COMPACT,
  TIMELINE_RULES_COMPACT,
  DATA_VISUALIZATION_RULES_COMPACT,
  CODE_PLAYGROUND_RULE_COMPACT,
```

- [ ] **Step 4: Add the fixture field to the mock provider**

In `server/src/ai/provider/mock.js`'s `makeChapter()`, add a line directly after the `timeline_events: [],`
line added in Task 2 (position it right before or after `diagrams_or_tables_explained: [],` — exact
adjacency doesn't matter, keep it near the other empty-array chapter fields):

```js
    data_visualizations: [],
```

- [ ] **Step 5: Write the failing test for the new sanitizer**

In `server/src/ai/pipeline/sectionValidators.test.js`, add this import to the existing import block from
`./sectionValidators.js` (alongside `sanitizeChapterFormulas`):

```js
  sanitizeChapterDataVisualizations,
```

Add this test block at the end of the file:

```js
describe("sanitizeChapterDataVisualizations", () => {
  it("keeps a valid entry, normalizing type/unit and coercing numeric values", () => {
    const input = [{ title: "Population by continent", unit: "million", items: [{ label: "Asia", value: 4700 }, { label: "Africa", value: "1400" }] }];
    const warnings = [];
    const result = sanitizeChapterDataVisualizations(input, warnings);
    expect(result).toEqual([{ type: "bar", title: "Population by continent", unit: "million", items: [{ label: "Asia", value: 4700 }, { label: "Africa", value: 1400 }] }]);
    expect(warnings).toEqual([]);
  });

  it("drops items with a non-finite value, keeping the rest of the same chart", () => {
    const input = [{ title: "Scores", unit: "", items: [{ label: "A", value: 10 }, { label: "B", value: "not a number" }] }];
    const warnings = [];
    const result = sanitizeChapterDataVisualizations(input, warnings);
    expect(result).toEqual([{ type: "bar", title: "Scores", unit: "", items: [{ label: "A", value: 10 }] }]);
  });

  it("drops a whole chart entry if it has no title or no items left after filtering", () => {
    const input = [
      { title: "", unit: "", items: [{ label: "A", value: 1 }] },
      { title: "Empty after filtering", unit: "", items: [{ label: "A", value: "bad" }] },
      { title: "No items array", unit: "" },
    ];
    const warnings = [];
    const result = sanitizeChapterDataVisualizations(input, warnings);
    expect(result).toEqual([]);
    expect(warnings.length).toBeGreaterThan(0);
  });

  it("returns an empty array for non-array/empty input", () => {
    expect(sanitizeChapterDataVisualizations(undefined, [])).toEqual([]);
  });
});
```

- [ ] **Step 6: Run the test to verify it fails**

```bash
cd server
npx vitest run src/ai/pipeline/sectionValidators.test.js
```

Expected: FAIL with `sanitizeChapterDataVisualizations is not a function` (or similar import error) — it
doesn't exist yet.

- [ ] **Step 7: Implement `sanitizeChapterDataVisualizations`**

In `server/src/ai/pipeline/sectionValidators.js`, add this function directly after
`sanitizeChapterFormulas` (after its closing `}` around line 141):

```js
// Drops any data_visualizations entry with a non-finite value or a missing
// label/title — a NaN/undefined value would render as a broken-width bar
// client-side, the same "one bad entry shouldn't cost the whole chapter"
// principle sanitizeChapterFormulas/sanitizeChapterImages apply above.
export function sanitizeChapterDataVisualizations(dataVisualizations, warnings) {
  if (!Array.isArray(dataVisualizations) || dataVisualizations.length === 0) return [];
  const kept = dataVisualizations
    .filter((dv) => isNonEmptyString(dv?.title) && Array.isArray(dv?.items))
    .map((dv) => ({
      type: "bar",
      title: dv.title,
      unit: typeof dv.unit === "string" ? dv.unit : "",
      items: dv.items
        .filter((item) => isNonEmptyString(item?.label) && Number.isFinite(Number(item?.value)))
        .map((item) => ({ label: item.label, value: Number(item.value) })),
    }))
    .filter((dv) => dv.items.length > 0);
  const dropped = dataVisualizations.length - kept.length;
  if (dropped > 0) warnings.push(`chapter data visualizations: ${dropped} invalid entr${dropped === 1 ? "y" : "ies"} dropped.`);
  return kept;
}
```

- [ ] **Step 8: Run the test to verify it passes**

```bash
npx vitest run src/ai/pipeline/sectionValidators.test.js
```

Expected: PASS, all 4 new tests green.

- [ ] **Step 9: Wire the sanitizer into `validateSummary`**

In `server/src/ai/pipeline/packageValidator.js`, add `sanitizeChapterDataVisualizations` to the import from
`./sectionValidators.js` (alongside `sanitizeChapterFormulas`):

```js
  sanitizeChapterImages,
  sanitizeChapterFormulas,
  sanitizeChapterDataVisualizations,
```

In `validateSummary()`, add the sanitized field to the mapped chapter object:

```js
function validateSummary(pkg, validIds, report, warnings) {
  if (!Array.isArray(pkg.summary)) pkg.summary = [];
  pkg.summary = pkg.summary
    .filter((c) => isNonEmptyString(c?.topic_title) && isNonEmptyString(c?.description))
    .map((c) => ({
      ...c,
      images: sanitizeChapterImages(c.images, validIds, warnings),
      formulas: sanitizeChapterFormulas(c.formulas, warnings),
      data_visualizations: sanitizeChapterDataVisualizations(c.data_visualizations, warnings),
    }));
  report.summary = pkg.summary.length > 0 ? { ok: true } : { ok: false, reason: "summary is missing or has no usable chapters." };
}
```

- [ ] **Step 10: Run tests and fix the prompt-size ceiling again**

```bash
npx vitest run src/prompt/promptSize.test.js
```

Same procedure as Task 2 Step 5: read the new actual measured lengths (now larger again, from
`DATA_VISUALIZATION_RULES`/`_COMPACT`), update `CEILINGS.teaching`/`CEILINGS.chunk` in
`server/src/prompt/promptSize.test.js` to the new actual value rounded up to the next 50, with an updated
comment. Then run the full suite:

```bash
npx vitest run
```

Expected: PASS, full suite green, including `packageValidator.test.js` (unaffected by this change, since
`data_visualizations` defaults to `[]` via the same optional-field pattern every other chapter array field
already follows).

- [ ] **Step 11: Commit**

```bash
git add server/src/prompt/schema.js server/src/prompt/rules.js server/src/prompt/builders.js server/src/ai/provider/mock.js server/src/ai/pipeline/sectionValidators.js server/src/ai/pipeline/sectionValidators.test.js server/src/ai/pipeline/packageValidator.js server/src/prompt/promptSize.test.js
git commit -m "feat: add data_visualizations chapter field with sanitizer"
```

---

### Task 4: Strengthen `definition` callout usage (prompt tuning)

**Files:**
- Modify: `server/src/prompt/rules.js` (`MARKDOWN_RULES` + `MARKDOWN_RULES_COMPACT`)
- Modify: `server/src/prompt/promptSize.test.js` (`CEILINGS`, small bump)

**Interfaces:**
- Consumes: none.
- Produces: none (pure prompt text change, no schema/field impact).

- [ ] **Step 1: Update `MARKDOWN_RULES`**

In `server/src/prompt/rules.js`, replace the callout bullet list and its closing sentence inside
`MARKDOWN_RULES` (the `- \`definition\` (blue) ...` through the `Use these sparingly — 0-3 per chapter...`
line) with:

```js
  - \`definition\` (blue) — a precise term definition worth visually isolating from the surrounding prose. Isolate 2-4 of the chapter's most load-bearing named terms this way per chapter (a named historical institution/event, a legal or scientific term, a mathematical object, a technical concept) instead of leaving them only as inline bold text — this applies to every subject, not just technical ones.
  - \`concept\` (green) — a key idea or principle worth flagging as especially important.
  - \`example\` (cyan) — a worked mini-example embedded in prose.
  - \`mistake\` (red) — a common student error or misconception, distinct from a \`warning\`.
  - \`warning\` (orange) — a caution about a limitation, edge case, or something easy to get wrong operationally.
  - \`tip\` (amber) — a study technique or mnemonic aid.
  - \`info\` (gray) — supplementary context that's useful but not core material.
  Use these as emphasis, not as a container for the whole chapter — roughly 2-6 total per chapter is the right range once \`definition\`'s own 2-4-term guidance above is included, not 0-3 as an overall ceiling. Prefer the dedicated per-chapter fields (\`common_mistakes\`, \`exam_tip\`, \`memory_trick\`) for those specific purposes; reserve inline callouts for a point that arises naturally mid-explanation and doesn't fit those fields.
```

- [ ] **Step 2: Update `MARKDOWN_RULES_COMPACT`**

Replace `MARKDOWN_RULES_COMPACT` with:

```js
export const MARKDOWN_RULES_COMPACT = `### RICH FORMATTING
The frontend renders real Markdown in long-form fields — use \`**bold**\` for the specific term/number to remember, \`==text==\` sparingly for an exam-critical phrase, \`- \` bullets and GitHub-flavored Markdown tables for tabular data, and a fenced callout block for anything deserving visual separation: \`\`\`definition\`\`\` (blue — isolate 2-4 of the chapter's most load-bearing named terms this way, every subject not just technical ones), \`\`\`concept\`\`\` (green), \`\`\`example\`\`\` (cyan), \`\`\`mistake\`\`\` (red), \`\`\`warning\`\`\` (orange), \`\`\`tip\`\`\` (amber), \`\`\`info\`\`\` (gray) — pick the one that actually matches the content, roughly 2-6 total per chapter. No raw HTML, no headings deeper than \`###\`.`;
```

- [ ] **Step 3: Run tests and fix the prompt-size ceiling**

```bash
cd server
npx vitest run src/prompt/promptSize.test.js
```

Same procedure as prior tasks: this makes `MARKDOWN_RULES`/`MARKDOWN_RULES_COMPACT` slightly longer, which
lengthens every prompt that includes them (`TEACHING_SYSTEM_PROMPT`, the chunk prompt, and — check this —
`TEACHING_SYNTHESIS_SYSTEM_PROMPT`/`ASSESSMENT_SYNTHESIS_SYSTEM_PROMPT`, both of which also include
`MARKDOWN_RULES_COMPACT` per `builders.js`). Update whichever of `CEILINGS.teaching`/`chunk`/
`teachingSynthesis`/`assessmentSynthesis` the failure output flags, to the actual new measured value
rounded up to the next 50, with a comment. Then run the full suite:

```bash
npx vitest run
```

Expected: PASS, full suite green.

- [ ] **Step 4: Commit**

```bash
git add server/src/prompt/rules.js server/src/prompt/promptSize.test.js
git commit -m "fix: strengthen definition callout usage across all subjects"
```

---

### Task 5: `Timeline.vue` component

**Files:**
- Create: `client/src/components/Timeline.vue`
- Modify: `client/src/style.css` (new `.timeline*` rules)
- Modify: `client/src/pages/StudyPackagePage.vue` (import + template wiring)

**Interfaces:**
- Consumes: `timeline_events` field on a chapter object (Task 2's shape:
  `[{period, title, description}]`), `renderLatexText` from `client/src/composables/useLatex.js`.
- Produces: `Timeline.vue`, prop `events: Array` (default `[]`).

- [ ] **Step 1: Create `Timeline.vue`**

```vue
<template>
  <ol v-if="events?.length" class="timeline rich-content-block">
    <li v-for="(e, i) in events" :key="i" class="timeline-item">
      <span class="timeline-dot"></span>
      <span class="timeline-period">{{ e.period }}</span>
      <p class="timeline-title">{{ e.title }}</p>
      <p class="timeline-desc" v-html="renderLatexText(e.description)"></p>
    </li>
  </ol>
</template>

<script setup>
import { renderLatexText } from "../composables/useLatex.js";

defineProps({
  events: { type: Array, default: () => [] },
});
</script>
```

- [ ] **Step 2: Add the CSS**

In `client/src/style.css`, add this block directly after the `.numbered-steps*` rules (after line 500,
before the `/* Key takeaways */` comment):

```css
/* Timeline (timeline_events) — Timeline.vue. Reuses the same vertical-line-
   plus-dot visual language StudyPackagePage.vue already uses to group
   chapters by source, applied one level deeper to a chapter's own
   chronological event sequence. */
.timeline { list-style: none; padding: 0; margin: 0.8em 0; }
.timeline-item { position: relative; padding-left: 1.4em; padding-bottom: 1.1em; }
.timeline-item:last-child { padding-bottom: 0; }
.timeline-item::before {
  content: ""; position: absolute; left: 0.28em; top: 1.3em; bottom: -0.2em; width: 1px;
  background: var(--color-neutral-200);
}
.timeline-item:last-child::before { display: none; }
.dark .timeline-item::before { background: var(--color-border-dark); }
.timeline-dot {
  position: absolute; left: 0; top: 0.35em; width: 0.6em; height: 0.6em; border-radius: 999px;
  background: var(--color-primary);
}
.timeline-period {
  display: block; font-family: var(--font-mono); font-size: 0.72rem; font-weight: 700;
  letter-spacing: 0.04em; text-transform: uppercase; color: var(--color-neutral-500); margin-bottom: 0.2em;
}
.dark .timeline-period { color: var(--color-neutral-400); }
.timeline-title { font-family: var(--font-display); font-weight: 700; font-size: 0.95em; margin: 0 0 0.2em; }
.timeline-desc { font-size: 0.9em; line-height: 1.6; color: var(--color-neutral-600); margin: 0; }
.dark .timeline-desc { color: var(--color-neutral-300); }
```

- [ ] **Step 3: Wire it into `StudyPackagePage.vue`**

Add the import in the script setup's component-import block (`client/src/pages/StudyPackagePage.vue:503-507`,
alongside `NumberedSteps`):

```js
import NumberedSteps from "../components/NumberedSteps.vue";
import Timeline from "../components/Timeline.vue";
import KeyTakeaways from "../components/KeyTakeaways.vue";
```

In the template's chapter loop, insert `<Timeline>` directly before the existing `<NumberedSteps>` line
(currently `client/src/pages/StudyPackagePage.vue:192`):

```html
                        <Timeline :events="c.timeline_events" />

                        <NumberedSteps :steps="c.algorithms_or_processes" />
```

- [ ] **Step 4: Verify in the browser**

`Timeline.vue` can't be exercised with real data yet (no existing package has `timeline_events` populated
— that only starts with the next fresh generation, covered in Task 8). For now, verify structurally: start
the dev server (`npm run dev` from repo root), open any existing study package's Notes tab, and confirm
nothing broke — the page still renders normally (since every existing chapter's `c.timeline_events` is
`undefined`, `v-if="events?.length"` inside `Timeline.vue` correctly renders nothing, matching the
established `v-if`-guard pattern every other subject-conditional field already follows).

- [ ] **Step 5: Commit**

```bash
git add client/src/components/Timeline.vue client/src/style.css client/src/pages/StudyPackagePage.vue
git commit -m "feat: add Timeline component for chronological chapter content"
```

---

### Task 6: `DataChart.vue` component

**Files:**
- Create: `client/src/components/DataChart.vue`
- Modify: `client/src/style.css` (new `.data-chart*` rules)
- Modify: `client/src/pages/StudyPackagePage.vue` (import + template wiring)

**Interfaces:**
- Consumes: one entry of the `data_visualizations` array (Task 3's shape: `{type, title, unit, items:
  [{label, value}]}`).
- Produces: `DataChart.vue`, prop `chart: Object` (required).

- [ ] **Step 1: Create `DataChart.vue`**

```vue
<template>
  <div class="data-chart rich-content-block">
    <p class="data-chart-title">{{ chart.title }}</p>
    <div class="data-chart-rows">
      <div v-for="(item, i) in chart.items" :key="i" class="data-chart-row">
        <span class="data-chart-label">{{ item.label }}</span>
        <div class="data-chart-track">
          <div class="data-chart-fill" :style="{ width: barWidth(item.value) + '%' }"></div>
        </div>
        <span class="data-chart-value">{{ item.value }}{{ chart.unit }}</span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from "vue";

const props = defineProps({
  chart: {
    type: Object,
    required: true,
    validator: (c) => typeof c === "object" && c !== null && "title" in c && Array.isArray(c.items),
  },
});

const maxValue = computed(() => Math.max(...props.chart.items.map((item) => Number(item.value) || 0), 1));

function barWidth(value) {
  return Math.max(((Number(value) || 0) / maxValue.value) * 100, 2);
}
</script>
```

- [ ] **Step 2: Add the CSS**

In `client/src/style.css`, add this block directly after the `.formula-block*` rules (after line 428,
before the `.rich-content-block` section):

```css
/* Data visualization (data_visualizations) — DataChart.vue. A simple,
   dependency-free horizontal bar comparison — deliberately not Chart.js
   (see client/CLAUDE.md's performance rules on lazy-loading heavy deps only
   when actually needed; a bar comparison needs neither canvas nor a chart
   library). */
.data-chart { margin: 1em 0; }
.data-chart-title { font-size: 0.8rem; font-weight: 700; color: var(--color-neutral-500); text-transform: uppercase; letter-spacing: 0.03em; margin-bottom: 0.6em; }
.dark .data-chart-title { color: var(--color-neutral-400); }
.data-chart-rows { display: flex; flex-direction: column; gap: 0.55em; }
.data-chart-row { display: grid; grid-template-columns: minmax(5rem, 9rem) 1fr auto; align-items: center; gap: 0.75em; }
.data-chart-label { font-size: 0.85em; color: var(--color-neutral-600); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dark .data-chart-label { color: var(--color-neutral-300); }
.data-chart-track { height: 0.55em; border-radius: 999px; background: var(--color-neutral-100); overflow: hidden; }
.dark .data-chart-track { background: color-mix(in srgb, white 8%, transparent); }
.data-chart-fill { height: 100%; border-radius: 999px; background: linear-gradient(to right, var(--color-primary), var(--color-secondary)); transition: width 0.5s ease; }
.data-chart-value { font-family: var(--font-mono); font-size: 0.8em; font-weight: 600; color: var(--color-neutral-600); white-space: nowrap; }
.dark .data-chart-value { color: var(--color-neutral-300); }
```

- [ ] **Step 3: Wire it into `StudyPackagePage.vue`**

Add the import (alongside `Timeline` added in Task 5):

```js
import Timeline from "../components/Timeline.vue";
import DataChart from "../components/DataChart.vue";
```

In the template's chapter loop, insert a `DataChart` block directly after the existing
`diagrams_or_tables_explained` loop and before `<KeyTakeaways>` (currently
`client/src/pages/StudyPackagePage.vue:216-220`):

```html
                        <div v-for="x in c.diagrams_or_tables_explained" :key="x" class="text-sm text-slate-500 dark:text-slate-400 mb-2 leading-relaxed">
                          <RichContent :text="x" />
                        </div>

                        <div v-if="c.data_visualizations?.length" class="flex flex-col gap-4 mb-4">
                          <DataChart v-for="(dv, dvi) in c.data_visualizations" :key="dvi" :chart="dv" />
                        </div>

                        <KeyTakeaways :points="c.key_points" />
```

- [ ] **Step 4: Verify in the browser**

Same as Task 5 Step 4 — no existing package has `data_visualizations` populated yet, so verify the page
still renders every existing package normally (the `v-if="c.data_visualizations?.length"` guard means
nothing renders for `undefined`). Full end-to-end verification with real data happens in Task 8.

- [ ] **Step 5: Commit**

```bash
git add client/src/components/DataChart.vue client/src/style.css client/src/pages/StudyPackagePage.vue
git commit -m "feat: add DataChart component for quantitative comparisons"
```

---

### Task 7: Remove orphaned frontend i18n keys

**Files:**
- Modify: `client/src/locales/en.js:836-848` (`studyPackage.chapter`)

**Interfaces:**
- Consumes: none.
- Produces: none.

- [ ] **Step 1: Remove the three dead keys**

In `client/src/locales/en.js`, inside the `chapter:` object (currently lines 836-848), delete these three
lines:

```js
      easyExplanation: "Easy explanation",
      advancedExplanation: "Advanced explanation",
      realWorldAnalogy: "Real-world analogy",
```

These were leftover labels for the three fields removed from the frontend render tree in an earlier round
(and now, as of Task 1, no longer generated by the backend either) — confirmed via
`grep -rn "chapter.easyExplanation\|chapter.advancedExplanation\|chapter.realWorldAnalogy" client/src`
returning zero template references before this change.

- [ ] **Step 2: Verify**

```bash
grep -rn "easyExplanation\|advancedExplanation\|realWorldAnalogy" client/src
```

Expected: zero matches anywhere in `client/src` after this change.

- [ ] **Step 3: Commit**

```bash
git add client/src/locales/en.js
git commit -m "fix: remove orphaned easyExplanation/advancedExplanation/realWorldAnalogy i18n keys"
```

---

### Task 8: End-to-end validation with fresh generated content

**Files:** none (verification only — this task should produce no code changes unless it finds a genuine
defect, in which case fix it and note the fix in the commit).

**Interfaces:** none.

- [ ] **Step 1: Confirm both servers are running**

From the repo root, ensure the backend (port 3000) and frontend dev server are both running (`npm run dev`
from the repo root runs both; see `client/CLAUDE.md`'s dev-server gotcha if only running `client/`
standalone).

- [ ] **Step 2: Generate a fresh History package to exercise `timeline_events`**

This session already has a working pattern for this (a throwaway test account
`design-test2@lectureai.local` was created and used during this plan's design phase to validate real AI
output against the spec — reuse it, or register a new one via `POST /api/auth/register` the same way).
Re-submit the same History transcript used during design (saved at the path referenced in this plan's
originating spec, `docs/superpowers/specs/2026-08-11-universal-textbook-content-design.md`, or re-paste a
fresh short History lecture transcript covering a real chronological narrative, e.g. the French Revolution
text used originally) via `POST /api/packages/generate` with `{ video_title, subject: "History",
transcript }`, using a valid `Authorization: Bearer <accessToken>` header (login via `POST
/api/auth/login` first if the token has expired — access tokens are 15 minutes). Poll
`GET /api/packages/:id` (or query MongoDB's `Study.studypackages` collection directly) until
`status: "completed"`.

- [ ] **Step 3: Verify `timeline_events` in the new package**

Query the new package's `summary` array (MongoDB `Study.studypackages` collection, or
`GET /api/packages/:id`) and confirm at least one chapter has a non-empty `timeline_events` array with the
`{period, title, description}` shape, AND confirm `algorithms_or_processes` for that same chapter is either
empty or contains genuinely non-chronological step content (not just the same chronology duplicated into
both fields) — this is the core behavior `TIMELINE_RULES` is meant to produce.

- [ ] **Step 4: Verify rendering in the browser**

Open the new package's Notes tab in the browser (`http://localhost:5173/package/<id>` or equivalent route),
navigate to the chapter with `timeline_events`, and confirm: a vertical line connects a dot per event, each
event shows a period label, bold title, and description, in chronological order, in both light and dark
mode (toggle via the theme store/UI toggle). Check the browser console for errors.

- [ ] **Step 5: Attempt a Biology (or other Statistics-adjacent) generation for `data_visualizations`**

`data_visualizations` is a rarer field than `timeline_events` (it needs the source material to contain a
genuine quantitative comparison, not just any Biology/Statistics content). If a Biology generation was left
failed from this plan's design phase (a transient Gemini quota error, package `_id
6a7b421635fad05121975000` referenced in the design spec), retry it now with a fresh
`POST /api/packages/generate` call (the same route, not the `/retry` endpoint — raw-transcript packages
don't persist their original text for `/retry`, confirmed during design). If it completes, check whether
any chapter populated `data_visualizations`; if the source material had no genuine quantitative comparison,
an empty result across all chapters is correct behavior, not a bug — don't force a test transcript to
contain fabricated statistics just to exercise this field. If real data-visualization content doesn't
naturally appear, verify `DataChart.vue` still renders reasonably using a manually-constructed prop value
directly in the browser via `javascript_tool` DOM inspection, or accept static-only verification (matches
Task 5/6's already-completed structural verification) and note this honestly in the report.

- [ ] **Step 6: Regression check — confirm an existing CS package is unaffected**

Open one of the 35 pre-existing Computer-Science-Theory packages already in the database (query
`Study.studypackages` for `metadata.material_category: "Computer Science Theory"`, `status: "completed"`)
in the browser. Confirm the Notes tab renders exactly as before — no `Timeline`/`DataChart` output (since
these older packages have no `timeline_events`/`data_visualizations` data), no console errors, no layout
shift at the insertion points (the new `v-if`-guarded blocks contribute zero DOM when their data is empty).

- [ ] **Step 7: Fix anything found, or confirm nothing needed fixing**

If Steps 3-6 find a genuine defect (e.g. `TIMELINE_RULES` not actually steering the model away from
duplicating chronology into `algorithms_or_processes`, a rendering bug, a dark-mode contrast issue), fix it
directly, re-verify, and commit with a message describing what was found and fixed. If nothing needed
fixing, no commit is needed for this task — the 7 commits from Tasks 1-7 are the complete change set.
