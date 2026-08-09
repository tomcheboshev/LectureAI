# Study Notes Reading Experience Redesign — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesign the Study Notes Summary tab's chapter reading experience into a coherent digital-textbook
content system, fixing three confirmed rendering bugs (duplicated ordered-list numbers, literal `\n`
artifacts, `[object Object]`) at their root cause along the way.

**Architecture:** A small layer of new, single-purpose Vue components (`ChapterHeader`, `ChapterField`,
`FormulaBlock`, `ExampleBlock`, `NumberedSteps`, `KeyTakeaways`, `ChapterToc`) replaces the chapter body
markup currently inlined in `StudyPackagePage.vue`. A two-tier CSS width system (`.rich-content-block` at
72ch for prose, a new `.chapter-reading-column` at ~60rem for tables/code/images) replaces the single
124ch cap. The existing callout CSS (`.callout`/`.callout-*`, shared by `useMarkdown.js`'s fenced callouts
and `InfoCard.vue`) is redefined from a bordered/shadowed box to a left-accent "editorial marker" — one
definition, used everywhere it already is (Summary, Concepts, Notes, Learning Path), no duplicated system.

**Tech Stack:** Vue 3 (`<script setup>`), Tailwind CSS v4 (`client/src/style.css`'s `@theme` block), KaTeX
(`useLatex.js`), hand-rolled Markdown renderer (`useMarkdown.js`) — no new dependencies.

## Global Constraints

- No AI generation, prompt, schema, or `StudyPackage` Mongoose model changes — this is a rendering-only pass.
  Do not touch anything under `server/src/ai/` or `server/src/prompt/`.
- Concepts, Notes, and Learning Path tab *layouts* stay exactly as they are — only the shared `.callout`
  CSS they already use gets lighter (confirmed acceptable with the user).
- No new npm dependencies. No new build tooling (`client/` has no test runner today — verification here is
  `node --input-type=module` scripts for pure functions and manual dev-server/browser checks for
  components, per the project's own established testing reality, `client/CLAUDE.md`).
- `client/CLAUDE.md`'s component rules apply: small single-purpose components in `client/src/components/`
  (flat, this feature doesn't need a subfolder), composables in `client/src/composables/`, no TypeScript,
  explicit `defineProps` with types/defaults, no inline `style` attributes — Tailwind utilities or a
  `style.css` class.
- Every new/changed visual rule needs a `dark:`/`.dark` variant — no exceptions (existing project rule).
- Reference spec: `docs/superpowers/specs/2026-08-09-study-notes-reading-experience-design.md` — read it
  first if anything in a task seems under-explained; it has the full root-cause analysis.

---

### Task 1: Fix duplicated ordered-list numbers (`stripLeadingOrdinal`)

**Files:**
- Modify: `client/src/composables/useMarkdown.js`

**Interfaces:**
- Produces: `export function stripLeadingOrdinal(text: string): string` — strips a leading `"1. "`/`"2) "`/
  `"- "`/`"* "` marker some AI-generated list items already contain, so a component that adds its own
  numbering/bullet marker doesn't double it up. Used by `NumberedSteps.vue` (Task 11).

- [ ] **Step 1: Add the function**

Open `client/src/composables/useMarkdown.js`. Add this near the other small pure helpers, right after
`escapeHtml` (around line 49):

```js
// Some AI-generated "step-by-step" list items already start with their own
// ordinal ("1. Compare target against the root...") because the model is
// naturally writing numbered instructions — if a component then ALSO adds
// its own numbered marker (a CSS list-style or a manual badge), the result
// shows the number twice ("1. 1. Compare..."). Strip it once, at render
// time, rather than trying to prevent the model from ever writing it.
const LEADING_ORDINAL_RE = /^\s*(?:\d+[.)]|[-*])\s+/;

export function stripLeadingOrdinal(text) {
  return String(text ?? "").replace(LEADING_ORDINAL_RE, "");
}
```

- [ ] **Step 2: Verify with a throwaway script**

Run:
```bash
node --input-type=module -e "
import { stripLeadingOrdinal } from './client/src/composables/useMarkdown.js';
const cases = [
  ['1. Compare target against the root', 'Compare target against the root'],
  ['2) Move to the left child', 'Move to the left child'],
  ['- Initialize the counter', 'Initialize the counter'],
  ['No leading marker here', 'No leading marker here'],
  ['10. Ten items in, still works', 'Ten items in, still works'],
];
let ok = true;
for (const [input, expected] of cases) {
  const got = stripLeadingOrdinal(input);
  if (got !== expected) { ok = false; console.error('FAIL', JSON.stringify(input), '->', JSON.stringify(got), 'expected', JSON.stringify(expected)); }
}
console.log(ok ? 'PASS' : 'FAIL');
"
```
Expected output: `PASS`. Run from the repo root (`client/src/...` path is relative to cwd — if it fails to
resolve, run from inside `client/` and adjust the import path to `./src/composables/useMarkdown.js`).

- [ ] **Step 3: Commit**

```bash
git add client/src/composables/useMarkdown.js
git commit -m "fix: strip leading ordinal markers before applying list numbering"
```

---

### Task 2: Fix literal `\n`/`/n` artifacts (`normalizeTextArtifacts`)

**Files:**
- Modify: `client/src/composables/useLatex.js`

**Interfaces:**
- Produces: `export function normalizeTextArtifacts(text: string): string` — converts a literal two-character
  `\n` (backslash + "n", from upstream double-escaping) or a stray whitespace-bounded `/n` into a real
  newline character. Applied **only** to the non-math segments `renderLatexSegments` already isolates —
  never to matched `$...$`/`$$...$$` math, so a real LaTeX command like `\neq`/`\nabla`/`\notin` (which by
  the project's own `LATEX_RULES` must always be inside a math delimiter) is never touched.
- Consumes: nothing new — wired into the existing `renderLatexSegments` in this same file.

**Why this has to be scoped to non-math text, not a blind global replace:** a naive `text.replace(/\\n/g,
"\n")` across the whole string would also corrupt `\neq`, `\nabla`, `\notin`, `\newline`, and any other
LaTeX macro starting with the letter "n" — turning `$x \neq y$` into a broken formula. `renderLatexSegments`
already does a single-pass scan that separates "this slice is math" from "this slice is plain text" (the
`MATH_PATTERN` regex + `matchAll` loop) — hooking the fix into the plain-text slices it already isolates is
the only place this is safe to do without re-deriving math-boundary detection from scratch.

- [ ] **Step 1: Add the function**

Open `client/src/composables/useLatex.js`. Add this after `escapeAttr` (around line 18), before
`renderMath`:

```js
// Fixes two rendering-artifact classes that should never reach a student:
// (1) a literal two-character `\n` (backslash + "n") surviving in a string
//     instead of a real newline — happens when a value gets escaped twice
//     somewhere upstream (`\n` re-escaped to `\\n`, which JSON.parse then
//     decodes back to the literal two characters instead of a real
//     newline). Only converts `\n` immediately followed by whitespace,
//     another backslash, or end-of-string — never mid-word — so it can't
//     eat a legitimate backslash the way a blind global replace would.
// (2) a stray `/n` artifact, matched conservatively (whitespace-bounded on
//     both sides) so it can never match inside a real word or unit like
//     "km/h".
// Callers MUST only pass this text that's already confirmed to be outside
// a math span (see renderLatexSegments below) — LaTeX commands starting
// with "n" (\neq, \nabla, \notin, \newline) live inside $...$/$$...$$ and
// must never pass through this function.
//
// The lookahead's last alternative, [^a-z], is deliberate: a literal `\n`
// artifact is converted UNLESS the character right after it is a lowercase
// letter — which is what every real LaTeX \n-command (\neq, \nabla,
// \notin, \newline, \nu, \ni, \nmid...) looks like at this one character
// of lookahead, and is the only signal available without hardcoding a
// macro-name list. This is belt-and-suspenders — renderLatexSegments never
// actually hands this function math content — but it also means a rare
// compound case is deliberately left unconverted: two artifacts in a row
// where the second is immediately followed by a lowercase word (e.g. an
// artifact-laden paragraph break right before a lowercase-starting
// sentence) still shows one literal `\n`. Accepted as a known limitation
// rather than a masked bug — the common single-artifact case (the shape
// the reported bug actually takes) is what this fixes.
const LITERAL_NEWLINE_ARTIFACT_RE = /\\n(?=\s|\\|$|[^a-z])/g;
const STRAY_SLASH_N_RE = /(?<=\s|^)\/n(?=\s|$)/g;

export function normalizeTextArtifacts(text) {
  return String(text ?? "")
    .replace(LITERAL_NEWLINE_ARTIFACT_RE, "\n")
    .replace(STRAY_SLASH_N_RE, "\n");
}
```

- [ ] **Step 2: Wire it into `renderLatexSegments`**

Find `renderLatexSegments` in the same file (currently):

```js
export function renderLatexSegments(rawText) {
  let out = "";
  let lastIndex = 0;
  for (const match of rawText.matchAll(MATH_PATTERN)) {
    out += escapeHtml(rawText.slice(lastIndex, match.index));
    const [full, block, inline] = match;
    out += block !== undefined ? renderMath(block.trim(), true) : renderMath(inline.trim(), false);
    lastIndex = match.index + full.length;
  }
  out += escapeHtml(rawText.slice(lastIndex));
  return out;
}
```

Replace both `escapeHtml(rawText.slice(...))` calls so the plain-text slices (never the matched math) go
through `normalizeTextArtifacts` first:

```js
export function renderLatexSegments(rawText) {
  let out = "";
  let lastIndex = 0;
  for (const match of rawText.matchAll(MATH_PATTERN)) {
    out += escapeHtml(normalizeTextArtifacts(rawText.slice(lastIndex, match.index)));
    const [full, block, inline] = match;
    out += block !== undefined ? renderMath(block.trim(), true) : renderMath(inline.trim(), false);
    lastIndex = match.index + full.length;
  }
  out += escapeHtml(normalizeTextArtifacts(rawText.slice(lastIndex)));
  return out;
}
```

- [ ] **Step 3: Verify with a throwaway script**

Do NOT use `node -e "..."` with inline backslash-escaped test strings for this one — multiple layers of
shell and JS-string escaping make it very easy to end up testing something other than what you think (a
prior run of this exact task hit this: the escaped test input silently collapsed into a string that already
contained a real newline before `normalizeTextArtifacts` ever ran, so the assertion passed without
exercising the code at all). Write a real temporary file instead:

Create `/tmp/verify-task2.mjs` (or your platform's temp dir) with this exact content:
```js
import { normalizeTextArtifacts, renderLatexSegments } from "client/src/composables/useLatex.js";

const cases = [
  ["First point.\nSecond point.".replace("\n", "\\n"), "First point.\nSecond point."],
  ["\\neq y", "\\neq y"],
  ["\\nabla f", "\\nabla f"],
  ["\\notin S", "\\notin S"],
  ["\\newline", "\\newline"],
  ["Item one.\\n2. Item two.", "Item one.\n2. Item two."],
  ["km/h is a valid unit", "km/h is a valid unit"],
];
let ok = true;
for (const [input, expected] of cases) {
  const got = normalizeTextArtifacts(input);
  const pass = got === expected;
  if (!pass) ok = false;
  console.log(pass ? "PASS" : "FAIL", JSON.stringify(input), "->", JSON.stringify(got), pass ? "" : "expected " + JSON.stringify(expected));
}
console.log(ok ? "ALL PASS" : "SOME FAILED");

const out = renderLatexSegments("The rule is $x \\neq y$ always.");
console.log(out.includes("katex") ? "PASS math rendered" : "FAIL: katex output missing");
console.log(out);
```
(Adjust the relative import path to `useLatex.js` if your temp file isn't at the repo root — an absolute
path is safest.) Run it with `node /tmp/verify-task2.mjs` (or `node --experimental-vm-modules` isn't
needed — plain ESM `node` handles `.mjs` natively). Every case must print `PASS`, the summary line must read
`ALL PASS`, and the math check must print `PASS math rendered` with a `<span class="katex">`-containing
output for `\neq` — not broken/split. Delete the temp file when done.

- [ ] **Step 4: Commit**

```bash
git add client/src/composables/useLatex.js
git commit -m "fix: normalize literal newline-escape artifacts without touching math"
```

---

### Task 3: Fix `[object Object]` (type guard in `renderInline`)

**Files:**
- Modify: `client/src/composables/useLatex.js`

**Interfaces:**
- Produces: `toRenderableString(value: unknown): string` (internal, not exported — used only inside
  `renderInline` in this file).
- Modifies: `renderInline(text)` — same exported signature/behavior for valid string/number input, now
  defensive for non-string input instead of leaking `[object Object]`.

- [ ] **Step 1: Add the type guard**

Add this above `renderInline` in `client/src/composables/useLatex.js`:

```js
// StudyPackage content fields are Schema.Types.Mixed (server/CLAUDE.md) — soft
// validation lets a shape mismatch through rather than failing a whole
// chapter, so nothing guarantees a field that's SUPPOSED to be a string
// actually is one by the time it reaches the renderer. A blind String(x)
// on an object produces the literal text "[object Object]", which must
// never reach a student. This is the last-mile defensive guard.
function toRenderableString(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value
      .filter((v) => typeof v === "string" || typeof v === "number")
      .join(", ");
  }
  console.warn("renderInline: received a non-renderable value where text was expected", value);
  return "";
}
```

- [ ] **Step 2: Use it in `renderInline`**

Find:
```js
export function renderInline(text) {
  return renderLatexSegments(String(text ?? ""))
```
Replace with:
```js
export function renderInline(text) {
  return renderLatexSegments(toRenderableString(text))
```
(leave the rest of the function — the `.replace(...)` chain — unchanged).

- [ ] **Step 3: Verify with a throwaway script**

```bash
node --input-type=module -e "
import { renderLatexText } from './client/src/composables/useLatex.js';
console.log(renderLatexText('a normal string').includes('a normal string') ? 'PASS string' : 'FAIL string');
console.log(!renderLatexText({ a: 1, b: 2 }).includes('[object Object]') ? 'PASS object guarded' : 'FAIL object leaked');
console.log(!renderLatexText([{ a: 1 }, { b: 2 }]).includes('[object Object]') ? 'PASS array-of-objects guarded' : 'FAIL array leaked');
console.log(renderLatexText([1, 'two', 3]).includes('1, two, 3') ? 'PASS array-of-primitives joined' : 'FAIL array join broken');
console.log(renderLatexText(null) === '' ? 'PASS null' : 'FAIL null');
"
```
Expected: five `PASS` lines. A `console.warn` line will also print for the two object cases — that's
expected (dev-visible, not a failure).

- [ ] **Step 4: Commit**

```bash
git add client/src/composables/useLatex.js
git commit -m "fix: guard renderInline against non-string values to prevent [object Object]"
```

---

### Task 4: Heading anchor IDs for the chapter TOC (`slugifyHeading` + `extractHeadingSections`)

**Files:**
- Modify: `client/src/composables/useMarkdown.js`

**Interfaces:**
- Produces: `export function slugifyHeading(text: string): string`
- Produces: `export function extractHeadingSections(text: string, idPrefix: string): { id: string, label:
  string }[]` — used by `StudyPackagePage.vue` (Task 15) to build `ChapterToc`'s `sections` prop.
- Modifies: `export function renderMarkdown(text, { copyLabel, idPrefix } = {})` — new optional `idPrefix`
  option; when provided, every `##`/`###` heading gets a matching `id="<idPrefix><slug>"` attribute so an
  in-page anchor link can jump to it. When omitted, behavior is byte-identical to today (no `id` attribute,
  matches every other current caller of `renderMarkdown` that doesn't pass this option).
- Consumes (internal): `renderBlock(block, idPrefix)` gains a second parameter.

- [ ] **Step 1: Add `slugifyHeading`**

Add near `escapeHtml` (top of file, after the language-registration block):

```js
// Deterministic slug for a heading's DOM id — used both when rendering the
// heading itself (renderBlock, below) and when building the "on this page"
// TOC list from the same source text (extractHeadingSections) — one
// function, so the two never drift out of sync with each other.
export function slugifyHeading(text) {
  return String(text ?? "")
    .replace(/\$\$?[\s\S]*?\$\$?/g, "") // drop inline/display math — not slug-safe and not needed for readability
    .replace(/[*`_]/g, "") // strip markdown emphasis/code markers
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 60) || "section";
}
```

- [ ] **Step 2: Thread `idPrefix` through `renderBlock` and `renderMarkdown`**

Find the heading branch inside `renderBlock` (currently):
```js
    const heading = line.match(HEADING_RE);
    if (heading) {
      flushPara();
      const level = Math.min(heading[1].length + 3, 6); // ## -> h5, ### -> h6, capped
      out.push(`<h${level} class="rich-heading">${renderInline(heading[2])}</h${level}>`);
      i++;
      continue;
    }
```
Change the function signature and this branch:
```js
function renderBlock(block, idPrefix) {
```
```js
    const heading = line.match(HEADING_RE);
    if (heading) {
      flushPara();
      const level = Math.min(heading[1].length + 3, 6); // ## -> h5, ### -> h6, capped
      const idAttr = idPrefix ? ` id="${idPrefix}${slugifyHeading(heading[2])}"` : "";
      out.push(`<h${level} class="rich-heading"${idAttr}>${renderInline(heading[2])}</h${level}>`);
      i++;
      continue;
    }
```

Find `renderMarkdown`'s signature and its call to `renderBlock`:
```js
export function renderMarkdown(text, { copyLabel = "Copy" } = {}) {
```
```js
  const blocks = withPlaceholders.split(/\n{2,}/).map(renderBlock);
```
Change to:
```js
export function renderMarkdown(text, { copyLabel = "Copy", idPrefix = "" } = {}) {
```
```js
  const blocks = withPlaceholders.split(/\n{2,}/).map((block) => renderBlock(block, idPrefix));
```

- [ ] **Step 3: Add `extractHeadingSections`**

Add near `renderMarkdown` (it can go right before it):

```js
// Scans raw chapter description text for ##/### headings WITHOUT doing a
// full render — used to build the ChapterToc sidebar's link list. Code
// fences are stripped first so a "#" inside a code comment is never
// misread as a heading (mirrors renderMarkdown's own code-fence handling).
export function extractHeadingSections(text, idPrefix) {
  if (!text) return [];
  const withoutCode = String(text).replace(/```[\s\S]*?```/g, "");
  const sections = [];
  for (const line of withoutCode.split("\n")) {
    const match = line.match(HEADING_RE);
    if (match) {
      sections.push({
        id: `${idPrefix}${slugifyHeading(match[2])}`,
        label: match[2].replace(/[*`_]/g, "").trim(),
      });
    }
  }
  return sections;
}
```

- [ ] **Step 4: Verify with a throwaway script**

```bash
node --input-type=module -e "
import { renderMarkdown, extractHeadingSections, slugifyHeading } from './client/src/composables/useMarkdown.js';

console.log(slugifyHeading('Insertion Mechanics') === 'insertion-mechanics' ? 'PASS slug' : 'FAIL slug: ' + slugifyHeading('Insertion Mechanics'));

const md = '## Definition and Invariant\n\nSome text.\n\n### Insertion Mechanics\n\nMore text.';
const withId = renderMarkdown(md, { idPrefix: 'chapter-0-' });
console.log(withId.includes('id=\"chapter-0-definition-and-invariant\"') ? 'PASS heading id' : 'FAIL heading id missing: ' + withId);

const withoutPrefix = renderMarkdown(md);
console.log(!withoutPrefix.includes(' id=\"') ? 'PASS no id when prefix omitted (backward compatible)' : 'FAIL: id leaked without prefix');

const sections = extractHeadingSections(md, 'chapter-0-');
console.log(JSON.stringify(sections) === JSON.stringify([{ id: 'chapter-0-definition-and-invariant', label: 'Definition and Invariant' }, { id: 'chapter-0-insertion-mechanics', label: 'Insertion Mechanics' }]) ? 'PASS sections' : 'FAIL sections: ' + JSON.stringify(sections));
"
```
Expected: four `PASS` lines.

- [ ] **Step 5: Commit**

```bash
git add client/src/composables/useMarkdown.js
git commit -m "feat: add heading slug/anchor support to the markdown renderer for chapter TOC"
```

---

### Task 5: CSS foundation — width tiers, typography scale, callout de-escalation, cleanup

**Files:**
- Modify: `client/src/style.css`

**Interfaces:**
- Produces (new classes, all global): `.chapter-reading-column`, `.chapter-title`, `.chapter-field`,
  `.chapter-field-body`, `.formula-block`, `.formula-block-name`, `.formula-block-eq`,
  `.formula-block-meta`, `.numbered-steps`, `.numbered-steps-item`, `.numbered-steps-badge`,
  `.key-takeaways`, `.key-takeaways-label`, `.key-takeaways-list`, `.chapter-toc`, `.chapter-toc-label`,
  `.chapter-toc-link`, `.chapter-toc-link-active`.
- Removes: `.chapter-subfield`/`.chapter-subfield .subfield-label` (replaced by `.chapter-field`/
  `.chapter-field .subfield-label`), `.formula-card`/`.formula-card-name` (replaced by `.formula-block`/
  `.formula-block-name`).
- Modifies in place: `.rich-content-block` (max-width 124ch → 72ch), `.callout`/`.callout-*` (boxed → left
  accent bar), `.callout-icon` (flex-row icon → inline, since `.callout` is no longer `display: flex`),
  `mark.hl` (higher-opacity fill), `.rich-content-block h4/h5/h6.rich-heading` sizes (chapter title moves
  out of this family entirely — see below).

- [ ] **Step 1: Revert the prose measure and add the outer column class**

Find (currently):
```css
.rich-content-block { overflow-wrap: anywhere; max-width: 124ch; }
```
Replace with:
```css
/* Prose-tier width — see docs/superpowers/specs/2026-08-09-study-notes-reading-experience-design.md
   §"Container hierarchy / width system". This is the value STUDY_NOTES_SPEC.md §6 always specified;
   a later pass widened it to 124ch trying to "use the space," which was the wrong lever — the actual
   fix is .chapter-reading-column below, not a wider prose measure. */
.rich-content-block { overflow-wrap: anywhere; max-width: 72ch; }

/* Column-tier width — wraps the ENTIRE chapter body (both prose-tier children using
   .rich-content-block at 72ch, and column-tier children — tables/code/images — using the full width
   this class allows). Two deliberate tiers instead of one uniform cap or an uncapped column. */
.chapter-reading-column { max-width: 60rem; }
```

- [ ] **Step 2: Add the chapter title typography (biggest hierarchy fix)**

Add near the `.rich-content-block .rich-heading` rules (after the existing heading-hierarchy block, before
the blockquote rule):
```css
/* Chapter title — was text-lg (18px) inline in StudyPackagePage.vue, barely bigger than body text.
   28px/extrabold is the single biggest "doesn't feel like a chapter" fix from the redesign. */
.chapter-title { font-family: var(--font-display); font-weight: 800; font-size: 1.75rem; line-height: 1.25; letter-spacing: -0.01em; }
```

- [ ] **Step 3: Replace `.chapter-subfield` with `.chapter-field` (secondary-text sizing added)**

Find:
```css
/* Plain typographic chapter sub-fields (easy_explanation/advanced_explanation/
   real_world_analogy — see STUDY_NOTES_REDESIGN_SPEC.md §5) — deliberately
   NOT a colored InfoCard box like the callout system: hierarchy comes from
   the small-caps label + spacing alone. Callouts stay reserved for
   common_mistakes/memory_trick/exam_tip, the fields that are genuinely
   alert-worthy rather than just "more explanation." */
.chapter-subfield { margin-bottom: 1.1em; }
.chapter-subfield .subfield-label {
  display: block;
  font-family: var(--font-mono);
  font-size: 0.7rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--color-neutral-400);
  margin-bottom: 0.3em;
}
.dark .chapter-subfield .subfield-label { color: var(--color-neutral-500); }
```
Replace with:
```css
/* Plain typographic chapter fields (easy_explanation/advanced_explanation/real_world_analogy) —
   ChapterField.vue. Secondary text is recessed by SIZE (0.95rem), not just color, so it reads as
   clearly subordinate to the chapter's main description — not just a fainter copy of the same text. */
.chapter-field { margin-bottom: 1.1em; }
.chapter-field .subfield-label {
  display: block;
  font-family: var(--font-mono);
  font-size: 0.7rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--color-neutral-400);
  margin-bottom: 0.3em;
}
.dark .chapter-field .subfield-label { color: var(--color-neutral-500); }
.chapter-field-body { font-size: 0.95rem; line-height: 1.7; color: var(--color-neutral-600); }
.dark .chapter-field-body { color: var(--color-neutral-300); }
.chapter-field-body.italic { font-style: italic; }
```

- [ ] **Step 4: Replace `.formula-card` (boxed) with `.formula-block` (un-boxed)**

Find:
```css
/* Neutral formula box — a formula is reference material to consult, not an
   editorial aside, so it gets a plain border instead of one more competing
   InfoCard hue (formulas previously shared the "definition" blue with
   advanced_explanation, adding to the color-per-field problem). */
.formula-card {
  border: 1px solid var(--color-neutral-200);
  border-radius: var(--radius-card);
  padding: 1rem 1.25rem;
}
.dark .formula-card { border-color: var(--color-border-dark); background: color-mix(in srgb, white 2%, transparent); }
.formula-card .formula-card-name { font-size: 0.8rem; font-weight: 700; color: var(--color-neutral-500); }
.dark .formula-card .formula-card-name { color: var(--color-neutral-400); }
```
Replace with:
```css
/* Formula block — deliberately NOT a bordered card (the redesign's stricter bar: "do not put every
   formula inside a giant card"). A hairline top rule + spacing is enough separation; the KaTeX
   rendering itself is the visual signal. */
.formula-block { padding-top: 1rem; margin: 1.25rem 0; border-top: 1px solid var(--color-neutral-200); }
.dark .formula-block { border-top-color: var(--color-border-dark); }
.formula-block-name { font-size: 0.8rem; font-weight: 700; color: var(--color-neutral-500); text-transform: uppercase; letter-spacing: 0.03em; }
.dark .formula-block-name { color: var(--color-neutral-400); }
.formula-block-eq { font-size: 1.15rem; margin: 0.5rem 0; color: var(--color-ink); }
.dark .formula-block-eq { color: var(--color-ink-dark); }
.formula-block-meta { font-size: 0.85rem; color: var(--color-neutral-500); margin-top: 0.35rem; }
.dark .formula-block-meta { color: var(--color-neutral-400); }
```

- [ ] **Step 5: De-escalate `.callout`/`.callout-*` from boxed cards to left-accent markers**

Find the entire callout block (from the `/* Callout boxes...` comment through the last `.callout-warning`
dark rule — currently lines 214–270):
```css
/* Callout boxes (definition/concept/example/mistake/warning/tip/exam/info) —
   shared by rich-content-block, prose-chat, and InfoCard.vue. Deliberately
   restrained palette (Notion/GitBook/Stripe Docs, not "rainbow UI"): blue
   carries every editorial/notice box (definition, tip, exam), green is
   reserved for concept reinforcement, gray for neutral reference material
   (example, info), and red/amber are kept ONLY for genuine alerts (mistake,
   warning) — distinct boxes are told apart by icon + label, not by each
   getting its own hue. */
.callout {
  display: flex;
  gap: 0.7em;
  border-radius: 0.85rem;
  border-width: 1.5px;
  border-style: solid;
  padding: 0.85em 1em;
  margin: 0.85em 0;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
}
.callout-icon { flex-shrink: 0; width: 1.15em; height: 1.15em; margin-top: 0.15em; }
/* min-width: 0 overrides the flex-item default (min-width: auto), which
   otherwise refuses to shrink below the content's natural width — without
   it, a wide KaTeX formula or long label forces this flex row (and every
   block ancestor up to <html>) to grow past the viewport instead of
   wrapping/scrolling internally via .katex-display-wrap's overflow-x. */
.callout-body { min-width: 0; }
.callout-body :where(p) { margin: 0 0 0.4em; }
.callout-body :where(p:last-child) { margin-bottom: 0; }
.callout-label {
  display: block;
  font-family: var(--font-display);
  font-weight: 700;
  font-size: 0.72em;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  margin-bottom: 0.3em;
  opacity: 0.85;
}
.callout-definition, .callout-tip, .callout-exam {
  background: color-mix(in srgb, var(--color-primary) 6%, transparent);
  border-color: color-mix(in srgb, var(--color-primary) 25%, transparent);
}
.callout-definition .callout-label, .callout-tip .callout-label, .callout-exam .callout-label { color: var(--color-primary); }
.dark .callout-definition .callout-label, .dark .callout-tip .callout-label, .dark .callout-exam .callout-label { color: #a5b4fc; }
.callout-concept { background: color-mix(in srgb, var(--color-success) 7%, transparent); border-color: color-mix(in srgb, var(--color-success) 25%, transparent); }
.callout-concept .callout-label { color: var(--color-success); }
.callout-example, .callout-info {
  background: var(--color-neutral-50);
  border-color: var(--color-neutral-200);
}
.callout-example .callout-label, .callout-info .callout-label { color: var(--color-neutral-600); }
.dark .callout-example, .dark .callout-info { background: color-mix(in srgb, currentColor 5%, transparent); border-color: color-mix(in srgb, currentColor 16%, transparent); }
.dark .callout-example .callout-label, .dark .callout-info .callout-label { color: rgb(148 163 184); }
.callout-mistake { background: color-mix(in srgb, var(--color-danger) 6%, transparent); border-color: color-mix(in srgb, var(--color-danger) 25%, transparent); }
.callout-mistake .callout-label { color: var(--color-danger); }
.callout-warning { background: color-mix(in srgb, var(--color-warning) 8%, transparent); border-color: color-mix(in srgb, var(--color-warning) 28%, transparent); }
.callout-warning .callout-label { color: #92620a; }
.dark .callout-warning .callout-label { color: var(--color-warning); }
```

Replace the whole block with:
```css
/* Callout markers (definition/concept/example/mistake/warning/tip/exam/info) — shared by
   useMarkdown.js's fenced callouts AND InfoCard.vue, used across Summary/Concepts/Notes/Learning Path.
   v2 of this system (see the redesign spec's "Revision history" for why): a left accent bar, no full
   border, no shadow, no icon — matching the pattern .rich-quote already used for blockquotes. A boxed,
   shadowed, tinted card was judged still "a card" even at low opacity. Background fill is now the
   exception (example/info only, per the redesign's own "subtle background / indentation" example),
   not the default for every variant. */
.callout {
  padding: 0.15em 0 0.15em 1em;
  margin: 1em 0;
  border-left: 3px solid transparent;
}
/* Icon is optional now (InfoCard.vue only renders it when a caller still passes one — e.g. Concepts/
   Notes/Learning Path). .callout is no longer display:flex, so an icon (when present) flows inline
   before the label instead of sitting in its own flex column. */
.callout-icon { display: inline-block; width: 1em; height: 1em; margin-right: 0.4em; vertical-align: -0.15em; }
.callout-body { min-width: 0; }
.callout-body :where(p) { margin: 0 0 0.4em; }
.callout-body :where(p:last-child) { margin-bottom: 0; }
.callout-label {
  display: block;
  font-family: var(--font-display);
  font-weight: 700;
  font-size: 0.72em;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  margin-bottom: 0.3em;
  opacity: 0.85;
}
.callout-definition, .callout-tip, .callout-exam { border-left-color: var(--color-primary); }
.callout-definition .callout-label, .callout-tip .callout-label, .callout-exam .callout-label { color: var(--color-primary); }
.dark .callout-definition .callout-label, .dark .callout-tip .callout-label, .dark .callout-exam .callout-label { color: #a5b4fc; }
.callout-concept { border-left-color: var(--color-success); }
.callout-concept .callout-label { color: var(--color-success); }
.callout-example, .callout-info {
  border-left-color: var(--color-neutral-300);
  background: var(--color-neutral-50);
  padding: 0.6em 0 0.6em 1em;
  border-radius: 0 0.4rem 0.4rem 0;
}
.callout-example .callout-label, .callout-info .callout-label { color: var(--color-neutral-600); }
.dark .callout-example, .dark .callout-info { border-left-color: var(--color-border-dark); background: color-mix(in srgb, currentColor 4%, transparent); }
.dark .callout-example .callout-label, .dark .callout-info .callout-label { color: rgb(148 163 184); }
.callout-mistake { border-left-color: var(--color-danger); }
.callout-mistake .callout-label { color: var(--color-danger); }
.callout-warning { border-left-color: var(--color-warning); }
.callout-warning .callout-label { color: #92620a; }
.dark .callout-warning .callout-label { color: var(--color-warning); }
```

- [ ] **Step 6: Fix the highlight signal-dilution problem**

Find:
```css
mark.hl {
  background: color-mix(in srgb, var(--color-primary) 16%, transparent);
  color: inherit;
  border-radius: 0.3em;
  padding: 0.05em 0.3em;
  box-decoration-break: clone;
  -webkit-box-decoration-break: clone;
}
.dark mark.hl { background: color-mix(in srgb, var(--color-primary) 28%, transparent); color: var(--color-ink-dark); }
```
Replace with:
```css
/* Highlight (==text==). Was a faint tint indistinguishable from the ambient amount of primary-indigo
   already on the page (bold terms, headings, links, badges all use the same hue) — the fix is a
   solid, higher-opacity "marker pen" fill, a different visual DIMENSION from bold-as-color-only, not a
   new hue (still one primary accent, per STUDY_NOTES_SPEC.md §7). */
mark.hl {
  background: color-mix(in srgb, var(--color-primary) 30%, transparent);
  color: inherit;
  border-radius: 0.25em;
  padding: 0.05em 0.3em;
  box-decoration-break: clone;
  -webkit-box-decoration-break: clone;
}
.dark mark.hl { background: color-mix(in srgb, var(--color-primary) 40%, transparent); color: var(--color-ink-dark); }
```

- [ ] **Step 7: Add the new component classes**

Add this new block right after the `mark.hl` rules (end of Step 6's replacement):
```css
/* Numbered steps (algorithms_or_processes) — NumberedSteps.vue. */
.numbered-steps { list-style: none; padding: 0; margin: 0.8em 0; }
.numbered-steps-item { display: flex; gap: 0.75em; margin-bottom: 0.65em; line-height: 1.7; }
.numbered-steps-badge {
  flex-shrink: 0; width: 1.5em; height: 1.5em; border-radius: 999px;
  background: color-mix(in srgb, var(--color-primary) 10%, transparent);
  color: var(--color-primary); font-size: 0.75rem; font-weight: 700;
  display: flex; align-items: center; justify-content: center; margin-top: 0.1em;
}

/* Key takeaways (key_points) — KeyTakeaways.vue. Previously a plain, undifferentiated <ul>; a chapter's
   single most exam-critical list now gets a distinct closing treatment: a hairline top rule (not a
   box), a label, and check-mark markers instead of bullets. */
.key-takeaways { margin-top: 1.5em; padding-top: 1em; border-top: 1px solid var(--color-neutral-200); }
.dark .key-takeaways { border-top-color: var(--color-border-dark); }
.key-takeaways-label {
  font-family: var(--font-display); font-weight: 700; font-size: 0.72rem;
  letter-spacing: 0.06em; text-transform: uppercase; color: var(--color-neutral-500); margin-bottom: 0.6em;
}
.dark .key-takeaways-label { color: var(--color-neutral-400); }
.key-takeaways-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 0.5em; }
.key-takeaways-list li { padding-left: 1.4em; position: relative; line-height: 1.7; }
.key-takeaways-list li::before { content: "\2713"; position: absolute; left: 0; color: var(--color-primary); font-weight: 700; font-size: 0.85em; }

/* Chapter "on this page" TOC rail — ChapterToc.vue. Sticky within its own chapter's flex row (CSS
   position:sticky naturally releases once that chapter block scrolls past — no scroll-boundary JS
   needed), xl: breakpoint only (see StudyPackagePage.vue integration). */
.chapter-toc {
  position: sticky; top: 5rem; display: flex; flex-direction: column; gap: 0.35em;
  padding-left: 1em; border-left: 1px solid var(--color-neutral-200);
}
.dark .chapter-toc { border-left-color: var(--color-border-dark); }
.chapter-toc-label {
  font-family: var(--font-mono); font-size: 0.68rem; letter-spacing: 0.05em;
  text-transform: uppercase; color: var(--color-neutral-400); margin-bottom: 0.4em;
}
.dark .chapter-toc-label { color: var(--color-neutral-500); }
.chapter-toc-link { font-size: 0.82rem; color: var(--color-neutral-500); line-height: 1.5; padding: 0.15em 0; transition: color 0.15s ease; }
.dark .chapter-toc-link { color: var(--color-neutral-400); }
.chapter-toc-link:hover { color: var(--color-ink); }
.dark .chapter-toc-link:hover { color: var(--color-ink-dark); }
.chapter-toc-link-active { color: var(--color-primary); font-weight: 600; }
```

- [ ] **Step 8: Sanity-check the file still parses**

There's no CSS linter configured, so the check is structural: confirm every added block has matched
braces and the file's total brace count is even.

```bash
node -e "
const fs = require('fs');
const css = fs.readFileSync('client/src/style.css', 'utf8');
const open = (css.match(/\{/g) || []).length;
const close = (css.match(/\}/g) || []).length;
console.log(open === close ? 'PASS balanced braces (' + open + ')' : 'FAIL: ' + open + ' open vs ' + close + ' close');
"
```
Expected: `PASS balanced braces (...)`.

- [ ] **Step 9: Commit**

```bash
git add client/src/style.css
git commit -m "refactor: two-tier chapter width system, un-boxed callouts/formulas, chapter typography"
```

---

### Task 6: `InfoCard.vue` — make `icon` optional

**Files:**
- Modify: `client/src/components/ui/InfoCard.vue`

**Interfaces:**
- Modifies: `icon` prop — was `{ type: [Object, Function], required: true }`, becomes `{ type: [Object,
  Function], required: false, default: null }`. Existing callers that pass an icon (Concepts/Notes/Learning
  Path tabs, `CodeExample.vue`) are unaffected. New callers in the chapter loop (Task 15) will simply omit
  it.

- [ ] **Step 1: Update the prop and template**

Current file:
```vue
<template>
  <div class="callout" :class="`callout-${variant}`">
    <component :is="icon" class="callout-icon" aria-hidden="true" />
    <div class="callout-body">
      <span class="callout-label">{{ title }}</span>
      <slot />
    </div>
  </div>
</template>

<script setup>
// icon is a component (an @heroicons/vue icon), never an emoji — the whole
// Study Package surface is meant to read as a professional educational
// product, and emoji glyphs standing in for real iconography undercut that
// even where the underlying AI content itself is already emoji-free.
defineProps({
  variant: {
    type: String,
    required: true,
    validator: (v) => ["definition", "concept", "example", "mistake", "warning", "tip", "exam", "info"].includes(v),
  },
  icon: { type: [Object, Function], required: true },
  title: { type: String, required: true },
});
</script>
```

Replace with:
```vue
<template>
  <div class="callout" :class="`callout-${variant}`">
    <component v-if="icon" :is="icon" class="callout-icon" aria-hidden="true" />
    <div class="callout-body">
      <span class="callout-label">{{ title }}</span>
      <slot />
    </div>
  </div>
</template>

<script setup>
// icon is optional and, as of the Study Notes redesign, deliberately
// omitted by every chapter-body caller (StudyPackagePage.vue's Summary
// tab) — the accent-bar + label is the whole signal there, matching the
// convention useMarkdown.js's fenced callouts already used. Callers
// outside the chapter body (Concepts/Notes/Learning Path tabs,
// CodeExample.vue) may still pass a real @heroicons/vue icon component;
// never an emoji.
defineProps({
  variant: {
    type: String,
    required: true,
    validator: (v) => ["definition", "concept", "example", "mistake", "warning", "tip", "exam", "info"].includes(v),
  },
  icon: { type: [Object, Function], required: false, default: null },
  title: { type: String, required: true },
});
</script>
```

- [ ] **Step 2: Verify no other file assumes `icon` is always present**

```bash
grep -rn "InfoCard" client/src --include="*.vue" -l
```
For each result other than `InfoCard.vue` itself, confirm it either passes `:icon="..."` (unaffected) or
will be updated in Task 15 (`StudyPackagePage.vue`'s chapter-loop usages). No file should read
`props.icon` assuming a non-null value elsewhere — `InfoCard.vue` is the only consumer of its own `icon`
prop.

- [ ] **Step 3: Commit**

```bash
git add client/src/components/ui/InfoCard.vue
git commit -m "feat: make InfoCard's icon prop optional"
```

---

### Task 7: `ChapterHeader.vue`

**Files:**
- Create: `client/src/components/ChapterHeader.vue`

**Interfaces:**
- Produces: `<ChapterHeader :index="Number" :title="String" />` — no events, no slots.
- Consumes: `.chapter-title` CSS class (Task 5), `studyPackage.chapter.chapterNumber` i18n key (already
  exists in `client/src/locales/en.js`).

- [ ] **Step 1: Create the component**

```vue
<template>
  <div class="mb-3">
    <p class="font-mono text-xs text-primary mb-0.5">{{ t("studyPackage.chapter.chapterNumber", { n: index + 1 }) }}</p>
    <h4 class="chapter-title text-slate-900 dark:text-white">{{ title }}</h4>
  </div>
</template>

<script setup>
import { useI18n } from "../composables/useI18n.js";

const { t } = useI18n();

defineProps({
  index: { type: Number, required: true },
  title: { type: String, required: true },
});
</script>
```

- [ ] **Step 2: Verify it's valid Vue SFC syntax**

```bash
cd client && npx vue-tsc --noEmit -p /dev/null 2>/dev/null; node -e "
const fs = require('fs');
const src = fs.readFileSync('src/components/ChapterHeader.vue', 'utf8');
const hasTemplate = /<template>[\s\S]*<\/template>/.test(src);
const hasScript = /<script setup>[\s\S]*<\/script>/.test(src);
console.log(hasTemplate && hasScript ? 'PASS structure' : 'FAIL structure');
"
```
(`vue-tsc` isn't installed in this project — the first command is expected to fail silently via
`2>/dev/null`; the `node -e` structural check is the real verification here. Full behavioral verification
happens visually in Task 16 once it's wired into `StudyPackagePage.vue`.)
Expected: `PASS structure`.

- [ ] **Step 3: Commit**

```bash
git add client/src/components/ChapterHeader.vue
git commit -m "feat: add ChapterHeader component"
```

---

### Task 8: `ChapterField.vue`

**Files:**
- Create: `client/src/components/ChapterField.vue`

**Interfaces:**
- Produces: `<ChapterField :label="String" :text="String" variant="default"|"analogy" />`.
- Consumes: `renderLatexText` (`useLatex.js`), `.chapter-field`/`.chapter-field-body`/`.rich-content-block`
  CSS classes (Task 5).

- [ ] **Step 1: Create the component**

```vue
<template>
  <div v-if="text" class="chapter-field rich-content-block">
    <span class="subfield-label">{{ label }}</span>
    <p class="chapter-field-body" :class="{ italic: variant === 'analogy' }" v-html="renderLatexText(text)"></p>
  </div>
</template>

<script setup>
import { renderLatexText } from "../composables/useLatex.js";

defineProps({
  label: { type: String, required: true },
  text: { type: String, default: "" },
  variant: {
    type: String,
    default: "default",
    validator: (v) => ["default", "analogy"].includes(v),
  },
});
</script>
```

- [ ] **Step 2: Verify structure**

```bash
node -e "
const fs = require('fs');
const src = fs.readFileSync('client/src/components/ChapterField.vue', 'utf8');
console.log(/<template>[\s\S]*<\/template>/.test(src) && /<script setup>[\s\S]*<\/script>/.test(src) ? 'PASS structure' : 'FAIL structure');
"
```
Expected: `PASS structure`.

- [ ] **Step 3: Commit**

```bash
git add client/src/components/ChapterField.vue
git commit -m "feat: add ChapterField component"
```

---

### Task 9: `FormulaBlock.vue`

**Files:**
- Create: `client/src/components/FormulaBlock.vue`

**Interfaces:**
- Produces: `<FormulaBlock :formula="{ name, formula, variables, when_to_use, example }" />`.
- Consumes: `renderBlockFormula`, `renderLatexText` (`useLatex.js`), `studyPackage.formulas.whenToUse`/
  `studyPackage.formulas.example` i18n keys (already exist), `.formula-block*`/`.rich-content-block` CSS
  (Task 5).

- [ ] **Step 1: Create the component**

```vue
<template>
  <div class="formula-block rich-content-block">
    <p class="formula-block-name">{{ formula.name }}</p>
    <div class="formula-block-eq" v-html="renderBlockFormula(formula.formula)"></div>
    <p v-if="formula.variables" class="formula-block-meta" v-html="renderLatexText(formula.variables)"></p>
    <p v-if="formula.when_to_use" class="formula-block-meta">
      <strong>{{ t("studyPackage.formulas.whenToUse") }}</strong>
      <span v-html="renderLatexText(formula.when_to_use)"></span>
    </p>
    <p v-if="formula.example" class="formula-block-meta">
      <strong>{{ t("studyPackage.formulas.example") }}</strong>
      <span v-html="renderLatexText(formula.example)"></span>
    </p>
  </div>
</template>

<script setup>
import { renderBlockFormula, renderLatexText } from "../composables/useLatex.js";
import { useI18n } from "../composables/useI18n.js";

const { t } = useI18n();

defineProps({
  formula: {
    type: Object,
    required: true,
    validator: (f) => typeof f === "object" && f !== null && "name" in f && "formula" in f,
  },
});
</script>
```

- [ ] **Step 2: Verify structure**

```bash
node -e "
const fs = require('fs');
const src = fs.readFileSync('client/src/components/FormulaBlock.vue', 'utf8');
console.log(/<template>[\s\S]*<\/template>/.test(src) && /<script setup>[\s\S]*<\/script>/.test(src) ? 'PASS structure' : 'FAIL structure');
"
```
Expected: `PASS structure`.

- [ ] **Step 3: Commit**

```bash
git add client/src/components/FormulaBlock.vue
git commit -m "feat: add FormulaBlock component"
```

---

### Task 10: `ExampleBlock.vue`

**Files:**
- Create: `client/src/components/ExampleBlock.vue`

**Interfaces:**
- Produces: `<ExampleBlock :text="String" />`.
- Consumes: `renderLatexText` (`useLatex.js`), the redefined `.callout`/`.callout-example` CSS (Task 5) —
  deliberately reuses the exact DOM shape `useMarkdown.js`'s `renderCallout` produces
  (`.callout.callout-example > .callout-body > .callout-label + <p>`), so this participates in the same
  shared visual system instead of inventing a second one.

- [ ] **Step 1: Create the component**

This replaces the current hand-rolled `bg-primary/5 rounded-lg px-4 py-3` markup
(`StudyPackagePage.vue:228`, removed in Task 15) — the confirmed inconsistency from the spec's root-cause
analysis (§3, "the `examples[]` field bypasses the established callout system").

```vue
<template>
  <div v-if="text" class="callout callout-example">
    <div class="callout-body">
      <span class="callout-label">Example</span>
      <p v-html="renderLatexText(text)"></p>
    </div>
  </div>
</template>

<script setup>
import { renderLatexText } from "../composables/useLatex.js";

defineProps({
  text: { type: String, default: "" },
});
</script>
```

(The "Example" label is hardcoded English, not run through `t()` — this matches the existing, pre-existing
behavior of every other callout label, which `useMarkdown.js`'s `renderCallout` also hardcodes in English.
Not a new i18n gap, just the same one this feature already had.)

- [ ] **Step 2: Verify structure**

```bash
node -e "
const fs = require('fs');
const src = fs.readFileSync('client/src/components/ExampleBlock.vue', 'utf8');
console.log(/<template>[\s\S]*<\/template>/.test(src) && /<script setup>[\s\S]*<\/script>/.test(src) ? 'PASS structure' : 'FAIL structure');
"
```
Expected: `PASS structure`.

- [ ] **Step 3: Commit**

```bash
git add client/src/components/ExampleBlock.vue
git commit -m "feat: add ExampleBlock component, fixing the hand-rolled example box inconsistency"
```

---

### Task 11: `NumberedSteps.vue`

**Files:**
- Create: `client/src/components/NumberedSteps.vue`

**Interfaces:**
- Produces: `<NumberedSteps :steps="string[]" />`.
- Consumes: `renderLatexText` (`useLatex.js`), `stripLeadingOrdinal` (`useMarkdown.js`, Task 1),
  `.numbered-steps*`/`.rich-content-block` CSS (Task 5).

- [ ] **Step 1: Create the component**

```vue
<template>
  <ol v-if="steps?.length" class="numbered-steps rich-content-block">
    <li v-for="(s, i) in steps" :key="i" class="numbered-steps-item">
      <span class="numbered-steps-badge">{{ i + 1 }}</span>
      <span v-html="renderLatexText(stripLeadingOrdinal(s))"></span>
    </li>
  </ol>
</template>

<script setup>
import { renderLatexText } from "../composables/useLatex.js";
import { stripLeadingOrdinal } from "../composables/useMarkdown.js";

defineProps({
  steps: { type: Array, default: () => [] },
});
</script>
```

- [ ] **Step 2: Verify structure**

```bash
node -e "
const fs = require('fs');
const src = fs.readFileSync('client/src/components/NumberedSteps.vue', 'utf8');
console.log(/<template>[\s\S]*<\/template>/.test(src) && /<script setup>[\s\S]*<\/script>/.test(src) ? 'PASS structure' : 'FAIL structure');
console.log(src.includes('stripLeadingOrdinal') ? 'PASS uses stripLeadingOrdinal' : 'FAIL: Bug A fix not wired in');
"
```
Expected: two `PASS` lines — the second one is the important regression guard for Bug A.

- [ ] **Step 3: Commit**

```bash
git add client/src/components/NumberedSteps.vue
git commit -m "feat: add NumberedSteps component, fixing duplicated ordered-list numbers"
```

---

### Task 12: `KeyTakeaways.vue`

**Files:**
- Create: `client/src/components/KeyTakeaways.vue`
- Modify: `client/src/locales/en.js`

**Interfaces:**
- Produces: `<KeyTakeaways :points="string[]" />`.
- Consumes: `renderLatexText` (`useLatex.js`), `.key-takeaways*`/`.rich-content-block` CSS (Task 5), new
  i18n key `studyPackage.chapter.keyTakeaways`.

- [ ] **Step 1: Add the i18n key**

Open `client/src/locales/en.js`, find the `chapter:` block (around line 829):
```js
    chapter: {
      chapterNumber: "Chapter {n}",
      keyIdea: "Key idea",
      easyExplanation: "Easy explanation",
      advancedExplanation: "Advanced explanation",
      realWorldAnalogy: "Real-world analogy",
      memoryTrick: "Remember this",
      commonMistakes: "Common mistakes",
      examTip: "Exam tip",
    },
```
Add three new keys (the other two, `onThisPage` and `formulasLabel`, are used in Task 15 — adding all
three here keeps every `chapter.*` i18n key in one place instead of two separate edits to the same block):
```js
    chapter: {
      chapterNumber: "Chapter {n}",
      keyIdea: "Key idea",
      easyExplanation: "Easy explanation",
      advancedExplanation: "Advanced explanation",
      realWorldAnalogy: "Real-world analogy",
      memoryTrick: "Remember this",
      commonMistakes: "Common mistakes",
      examTip: "Exam tip",
      keyTakeaways: "Key Takeaways",
      onThisPage: "On this page",
      formulasLabel: "Formulas",
    },
```

- [ ] **Step 2: Create the component**

```vue
<template>
  <div v-if="points?.length" class="key-takeaways rich-content-block">
    <p class="key-takeaways-label">{{ t("studyPackage.chapter.keyTakeaways") }}</p>
    <ul class="key-takeaways-list">
      <li v-for="k in points" :key="k" v-html="renderLatexText(k)"></li>
    </ul>
  </div>
</template>

<script setup>
import { renderLatexText } from "../composables/useLatex.js";
import { useI18n } from "../composables/useI18n.js";

const { t } = useI18n();

defineProps({
  points: { type: Array, default: () => [] },
});
</script>
```

- [ ] **Step 3: Verify**

```bash
node --input-type=module -e "
import en from './client/src/locales/en.js';
console.log(en.studyPackage.chapter.keyTakeaways === 'Key Takeaways' ? 'PASS i18n key' : 'FAIL i18n key');
"
node -e "
const fs = require('fs');
const src = fs.readFileSync('client/src/components/KeyTakeaways.vue', 'utf8');
console.log(/<template>[\s\S]*<\/template>/.test(src) && /<script setup>[\s\S]*<\/script>/.test(src) ? 'PASS structure' : 'FAIL structure');
"
```
Expected: two `PASS` lines. (If the first command fails to resolve the default export shape, open
`client/src/locales/en.js` and confirm it's `export default { studyPackage: { chapter: { ... } } }` before
adjusting the check — don't skip verifying the key was actually added correctly.)

- [ ] **Step 4: Commit**

```bash
git add client/src/components/KeyTakeaways.vue client/src/locales/en.js
git commit -m "feat: add KeyTakeaways component with dedicated i18n labels"
```

---

### Task 13: `useScrollSpy.js`

**Files:**
- Create: `client/src/composables/useScrollSpy.js`

**Interfaces:**
- Produces: `export function useScrollSpy(sectionIds: Ref<string[]>): { activeId: Ref<string | null> }`.
- Consumes: browser `IntersectionObserver` (same pattern already used by `useScrollReveal.js` — extended,
  not duplicated, per `client/CLAUDE.md`'s "shared interactive behavior is a composable" rule).

- [ ] **Step 1: Create the composable**

```js
import { ref, onMounted, onUnmounted, watch } from "vue";

// Tracks which of a set of section ids is currently nearest the top of the
// viewport — same IntersectionObserver approach useScrollReveal.js already
// uses for one-shot fade-ins, extended here for a continuously-updated
// "currently active nav item" instead. sectionIds is a Ref so the caller
// (ChapterToc.vue) can pass a different section list per chapter instance
// and have the observer re-attach automatically.
export function useScrollSpy(sectionIds) {
  const activeId = ref(null);
  let observer = null;

  function observe() {
    if (observer) observer.disconnect();
    const elements = sectionIds.value.map((id) => document.getElementById(id)).filter(Boolean);
    if (!elements.length) return;
    observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length) activeId.value = visible[0].target.id;
      },
      { rootMargin: "-80px 0px -70% 0px", threshold: 0 }
    );
    elements.forEach((el) => observer.observe(el));
  }

  onMounted(observe);
  watch(sectionIds, observe);
  onUnmounted(() => observer?.disconnect());

  return { activeId };
}
```

- [ ] **Step 2: Verify structure**

```bash
node --input-type=module -e "
import { useScrollSpy } from './client/src/composables/useScrollSpy.js';
console.log(typeof useScrollSpy === 'function' ? 'PASS exports function' : 'FAIL export');
"
```
Expected: `PASS exports function`. (This can't exercise `IntersectionObserver`/Vue lifecycle hooks outside
a component context — full behavioral verification happens in Task 16's browser check.)

- [ ] **Step 3: Commit**

```bash
git add client/src/composables/useScrollSpy.js
git commit -m "feat: add useScrollSpy composable for the chapter TOC rail"
```

---

### Task 14: `ChapterToc.vue`

**Files:**
- Create: `client/src/components/ChapterToc.vue`

**Interfaces:**
- Produces: `<ChapterToc :sections="{ id: string, label: string }[]" />`.
- Consumes: `useScrollSpy` (Task 13), `studyPackage.chapter.onThisPage` i18n key (Task 12), `.chapter-toc*`
  CSS (Task 5).

- [ ] **Step 1: Create the component**

```vue
<template>
  <nav v-if="sections.length" class="chapter-toc">
    <p class="chapter-toc-label">{{ t("studyPackage.chapter.onThisPage") }}</p>
    <a
      v-for="s in sections"
      :key="s.id"
      :href="`#${s.id}`"
      class="chapter-toc-link"
      :class="{ 'chapter-toc-link-active': activeId === s.id }"
      @click.prevent="scrollTo(s.id)"
    >
      {{ s.label }}
    </a>
  </nav>
</template>

<script setup>
import { computed } from "vue";
import { useI18n } from "../composables/useI18n.js";
import { useScrollSpy } from "../composables/useScrollSpy.js";

const props = defineProps({
  sections: { type: Array, default: () => [] },
});

const { t } = useI18n();
const ids = computed(() => props.sections.map((s) => s.id));
const { activeId } = useScrollSpy(ids);

function scrollTo(id) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}
</script>
```

- [ ] **Step 2: Verify structure**

```bash
node -e "
const fs = require('fs');
const src = fs.readFileSync('client/src/components/ChapterToc.vue', 'utf8');
console.log(/<template>[\s\S]*<\/template>/.test(src) && /<script setup>[\s\S]*<\/script>/.test(src) ? 'PASS structure' : 'FAIL structure');
"
```
Expected: `PASS structure`.

- [ ] **Step 3: Commit**

```bash
git add client/src/components/ChapterToc.vue
git commit -m "feat: add ChapterToc sticky in-chapter navigation rail"
```

---

### Task 15: Integrate into `StudyPackagePage.vue`

**Files:**
- Modify: `client/src/pages/StudyPackagePage.vue`
- Modify: `client/src/locales/en.js` (already has the 3 new keys from Task 12, Step 1 — no further change
  needed unless Step 1 below is done before Task 12; if executing tasks in order, Task 12 already added
  them)

**Interfaces:**
- Consumes: every component/function from Tasks 1–14.
- No new exports — this task only changes the chapter-loop template and its imports.

This is the integration task: replace the chapter-body markup currently at
`StudyPackagePage.vue:183–269` (inside the `v-for="(c, ci) in group.chapters"` loop) with the new
component layer, wrap it in the two-tier width containers, add the TOC rail, and remove now-dead code.

- [ ] **Step 1: Add new component imports and remove now-unused icon imports**

Find the icon import block (around line 511):
```js
import {
  ArrowLeftIcon, TrashIcon, ChevronRightIcon, ArrowDownTrayIcon,
  FireIcon, CheckCircleIcon, XCircleIcon, BookOpenIcon, AcademicCapIcon, DocumentTextIcon,
  QuestionMarkCircleIcon, Squares2X2Icon, ClipboardDocumentCheckIcon,
  CheckIcon, MapIcon,
  VideoCameraIcon, DocumentIcon, SparklesIcon, ExclamationTriangleIcon, ArrowPathIcon,
  CalculatorIcon, CodeBracketIcon, ChartBarIcon,
} from "@heroicons/vue/24/outline";
```
`XCircleIcon`, `SparklesIcon`, `ClipboardDocumentCheckIcon`, `CodeBracketIcon`, `ChartBarIcon` are each
still used elsewhere in the file (Notes tab, Practice tab, `code_explained`/`diagrams_or_tables_explained`
inline icons that are NOT part of this pass's scope) — **do not remove any of these from the import list
yet**; Step 6 below will re-check actual usage after the template edit and remove only what's truly
orphaned then. This step only adds new imports:

```js
import { renderLatexText, renderBlockFormula } from "../composables/useLatex.js";
import { renderMarkdown, extractHeadingSections } from "../composables/useMarkdown.js";
```
(changed — `extractHeadingSections` added to the existing `useMarkdown.js` import)

```js
import ChapterHeader from "../components/ChapterHeader.vue";
import ChapterField from "../components/ChapterField.vue";
import FormulaBlock from "../components/FormulaBlock.vue";
import ExampleBlock from "../components/ExampleBlock.vue";
import NumberedSteps from "../components/NumberedSteps.vue";
import KeyTakeaways from "../components/KeyTakeaways.vue";
import ChapterToc from "../components/ChapterToc.vue";
```
(new — add these seven lines near the other component imports, e.g. right after the `CodeExample` import)

- [ ] **Step 2: Add the `chapterTocSections` helper function**

Add this near `isAssessmentTab` (around line 572, in the `<script setup>` body):

```js
// Builds ChapterToc's sections prop for one chapter: every ##/### heading
// in its description, plus fixed anchors for the dedicated fields that
// have their own id in the template below (Formulas, Common Mistakes, Key
// Takeaways) when the chapter actually has that field populated. Inline
// ```definition fences are intentionally NOT included — a fence can appear
// anywhere in the description at arbitrary, possibly repeated positions,
// so there's no single unambiguous anchor point for it the way there is
// for the other three.
function chapterTocSections(c, index) {
  const prefix = `chapter-${index}-`;
  const sections = extractHeadingSections(c.description, prefix);
  if (c.formulas?.length) sections.push({ id: `${prefix}formulas`, label: t("studyPackage.chapter.formulasLabel") });
  if (c.common_mistakes?.length) sections.push({ id: `${prefix}common-mistakes`, label: t("studyPackage.chapter.commonMistakes") });
  if (c.key_points?.length) sections.push({ id: `${prefix}key-takeaways`, label: t("studyPackage.chapter.keyTakeaways") });
  return sections;
}
```

- [ ] **Step 3: Replace the chapter-body template**

Find the entire chapter loop body (currently `StudyPackagePage.vue:183–270`):
```html
                  <div v-for="(c, ci) in group.chapters" :key="ci" :id="`chapter-${pkg.summary.indexOf(c)}`" class="relative scroll-mt-24">
                    <span class="absolute -left-6 top-1 w-3.5 h-3.5 rounded-full bg-primary ring-4 ring-primary/15"></span>
                    <p class="font-mono text-xs text-primary mb-0.5">{{ t("studyPackage.chapter.chapterNumber", { n: pkg.summary.indexOf(c) + 1 }) }}</p>
                    <h4 class="font-display font-bold text-lg text-slate-900 dark:text-white mb-3">{{ c.topic_title }}</h4>

                    <div>
                      <p v-if="c.key_idea" class="text-base font-semibold text-slate-900 dark:text-white mb-4 leading-relaxed" v-html="renderLatexText(c.key_idea)"></p>

                      <div class="rich-content-block text-base text-slate-700 dark:text-slate-200 mb-4" v-html="renderMarkdown(c.description)" @click="onCodeBlockClick"></div>

                      <div v-if="c.easy_explanation" class="chapter-subfield">
                        <span class="subfield-label">{{ t("studyPackage.chapter.easyExplanation") }}</span>
                        <p class="text-base text-slate-600 dark:text-slate-300 leading-relaxed" v-html="renderLatexText(c.easy_explanation)"></p>
                      </div>
                      <div v-if="c.advanced_explanation" class="chapter-subfield">
                        <span class="subfield-label">{{ t("studyPackage.chapter.advancedExplanation") }}</span>
                        <p class="text-base text-slate-600 dark:text-slate-300 leading-relaxed" v-html="renderLatexText(c.advanced_explanation)"></p>
                      </div>
                      <div v-if="c.real_world_analogy" class="chapter-subfield">
                        <span class="subfield-label">{{ t("studyPackage.chapter.realWorldAnalogy") }}</span>
                        <p class="text-base text-slate-600 dark:text-slate-300 leading-relaxed" v-html="renderLatexText(c.real_world_analogy)"></p>
                      </div>

                      <div v-if="c.formulas?.length" class="flex flex-col gap-3 mb-4">
                        <div v-for="(f, fi) in c.formulas" :key="fi" class="formula-card">
                          <p class="formula-card-name">{{ f.name }}</p>
                          <div class="text-lg text-slate-900 dark:text-white my-2" v-html="renderBlockFormula(f.formula)"></div>
                          <p class="text-sm text-slate-500 dark:text-slate-400" v-html="renderLatexText(f.variables)"></p>
                          <p class="text-sm text-slate-500 dark:text-slate-400 mt-1.5"><strong>{{ t("studyPackage.formulas.whenToUse") }}</strong> <span v-html="renderLatexText(f.when_to_use)"></span></p>
                          <p v-if="f.example" class="text-sm text-slate-500 dark:text-slate-400 mt-1.5"><strong>{{ t("studyPackage.formulas.example") }}</strong> <span v-html="renderLatexText(f.example)"></span></p>
                        </div>
                      </div>

                      <ul v-if="c.algorithms_or_processes?.length" class="list-decimal list-inside text-base space-y-2 text-slate-600 dark:text-slate-300 mb-3 leading-relaxed">
                        <li v-for="x in c.algorithms_or_processes" :key="x" v-html="renderLatexText(x)"></li>
                      </ul>
                      <p v-for="x in c.code_explained" :key="x" class="flex items-start gap-1.5 text-sm font-mono text-slate-500 dark:text-slate-400 mb-2 leading-relaxed">
                        <CodeBracketIcon class="w-4 h-4 shrink-0 mt-0.5" /> <span v-html="renderLatexText(x)"></span>
                      </p>

                      <div v-if="c.code_examples?.length" class="mb-4">
                        <CodeExample v-for="(ex, exi) in c.code_examples" :key="exi" :example="ex" />
                      </div>

                      <div v-if="c.examples?.length" class="flex flex-col gap-2 mb-3">
                        <p v-for="x in c.examples" :key="x" class="text-sm text-slate-600 dark:text-slate-300 bg-primary/5 rounded-lg px-4 py-3 leading-relaxed"><strong>{{ t("studyPackage.formulas.example") }}</strong> <span v-html="renderLatexText(x)"></span></p>
                      </div>

                      <div v-if="c.images?.length" class="flex flex-col gap-4 mb-4">
                        <figure v-for="(img, ii) in c.images" :key="ii" class="rounded-xl border border-slate-200 dark:border-border-dark overflow-hidden">
                          <img :src="img.data" :alt="img.caption" class="w-full max-h-96 object-contain bg-slate-50 dark:bg-white/5" loading="lazy" />
                          <figcaption class="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">
                            <p class="font-semibold text-slate-700 dark:text-slate-300 mb-1">{{ img.caption }}</p>
                            <p class="leading-relaxed" v-html="renderLatexText(img.explanation)"></p>
                          </figcaption>
                        </figure>
                      </div>

                      <div v-for="x in c.diagrams_or_tables_explained" :key="x" class="flex items-start gap-1.5 text-sm text-slate-500 dark:text-slate-400 mb-2 leading-relaxed">
                        <ChartBarIcon class="w-4 h-4 shrink-0 mt-0.5" />
                        <!-- RichContent's root is a v-for fragment (no single root element), so its
                             rendered div(s) become direct flex items here and shrink to their content's
                             intrinsic width by default instead of filling the row -- this wrapper (flex-1
                             so it claims the remaining row width, min-w-0 so the overflow-x-auto Mermaid/
                             table box inside can compute that width instead of overflowing to fit its
                             content) is what makes a diagram actually stretch to the column's right edge. -->
                        <div class="flex-1 min-w-0"><RichContent :text="x" /></div>
                      </div>

                      <ul class="list-disc list-inside text-base text-slate-600 dark:text-slate-300 space-y-1.5 leading-relaxed mb-4">
                        <li v-for="k in c.key_points" :key="k" v-html="renderLatexText(k)"></li>
                      </ul>

                      <InfoCard v-if="c.common_mistakes?.length" variant="mistake" :icon="XCircleIcon" :title="t('studyPackage.chapter.commonMistakes')" class="mb-3">
                        <ul class="list-disc list-inside space-y-1">
                          <li v-for="x in c.common_mistakes" :key="x" v-html="renderLatexText(x)"></li>
                        </ul>
                      </InfoCard>

                      <InfoCard v-if="c.memory_trick" variant="tip" :icon="SparklesIcon" :title="t('studyPackage.chapter.memoryTrick')" class="mb-3">
                        <p v-html="renderLatexText(c.memory_trick)"></p>
                      </InfoCard>

                      <InfoCard v-if="c.exam_tip" variant="exam" :icon="ClipboardDocumentCheckIcon" :title="t('studyPackage.chapter.examTip')">
                        <p v-html="renderLatexText(c.exam_tip)"></p>
                      </InfoCard>
                    </div>
                  </div>
```

Replace it with:
```html
                  <div v-for="(c, ci) in group.chapters" :key="ci" :id="`chapter-${pkg.summary.indexOf(c)}`" class="relative scroll-mt-24">
                    <span class="absolute -left-6 top-1 w-3.5 h-3.5 rounded-full bg-primary ring-4 ring-primary/15"></span>

                    <div class="xl:flex xl:items-start xl:gap-10">
                      <div class="chapter-reading-column">
                        <ChapterHeader :index="pkg.summary.indexOf(c)" :title="c.topic_title" />

                        <p v-if="c.key_idea" class="text-base font-semibold text-slate-900 dark:text-white mb-4 leading-relaxed rich-content-block" v-html="renderLatexText(c.key_idea)"></p>

                        <div class="rich-content-block text-base text-slate-700 dark:text-slate-200 mb-4" v-html="renderMarkdown(c.description, { idPrefix: `chapter-${pkg.summary.indexOf(c)}-` })" @click="onCodeBlockClick"></div>

                        <ChapterField :label="t('studyPackage.chapter.easyExplanation')" :text="c.easy_explanation" />
                        <ChapterField :label="t('studyPackage.chapter.advancedExplanation')" :text="c.advanced_explanation" />
                        <ChapterField :label="t('studyPackage.chapter.realWorldAnalogy')" :text="c.real_world_analogy" variant="analogy" />

                        <div v-if="c.formulas?.length" :id="`chapter-${pkg.summary.indexOf(c)}-formulas`" class="flex flex-col gap-1 mb-4">
                          <FormulaBlock v-for="(f, fi) in c.formulas" :key="fi" :formula="f" />
                        </div>

                        <NumberedSteps :steps="c.algorithms_or_processes" />

                        <p v-for="x in c.code_explained" :key="x" class="flex items-start gap-1.5 text-sm font-mono text-slate-500 dark:text-slate-400 mb-2 leading-relaxed rich-content-block">
                          <CodeBracketIcon class="w-4 h-4 shrink-0 mt-0.5" /> <span v-html="renderLatexText(x)"></span>
                        </p>

                        <div v-if="c.code_examples?.length" class="mb-4">
                          <CodeExample v-for="(ex, exi) in c.code_examples" :key="exi" :example="ex" />
                        </div>

                        <div v-if="c.examples?.length" class="flex flex-col gap-2 mb-3">
                          <ExampleBlock v-for="x in c.examples" :key="x" :text="x" />
                        </div>

                        <div v-if="c.images?.length" class="flex flex-col gap-4 mb-4">
                          <figure v-for="(img, ii) in c.images" :key="ii" class="rounded-xl border border-slate-200 dark:border-border-dark overflow-hidden">
                            <img :src="img.data" :alt="img.caption" class="w-full max-h-96 object-contain bg-slate-50 dark:bg-white/5" loading="lazy" />
                            <figcaption class="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">
                              <p class="font-semibold text-slate-700 dark:text-slate-300 mb-1">{{ img.caption }}</p>
                              <p class="leading-relaxed" v-html="renderLatexText(img.explanation)"></p>
                            </figcaption>
                          </figure>
                        </div>

                        <div v-for="x in c.diagrams_or_tables_explained" :key="x" class="flex items-start gap-1.5 text-sm text-slate-500 dark:text-slate-400 mb-2 leading-relaxed">
                          <ChartBarIcon class="w-4 h-4 shrink-0 mt-0.5" />
                          <div class="flex-1 min-w-0"><RichContent :text="x" /></div>
                        </div>

                        <KeyTakeaways :id="`chapter-${pkg.summary.indexOf(c)}-key-takeaways`" :points="c.key_points" />

                        <InfoCard v-if="c.common_mistakes?.length" :id="`chapter-${pkg.summary.indexOf(c)}-common-mistakes`" variant="mistake" :title="t('studyPackage.chapter.commonMistakes')" class="mb-3 mt-3">
                          <ul class="list-disc list-inside space-y-1">
                            <li v-for="x in c.common_mistakes" :key="x" v-html="renderLatexText(x)"></li>
                          </ul>
                        </InfoCard>

                        <InfoCard v-if="c.memory_trick" variant="tip" :title="t('studyPackage.chapter.memoryTrick')" class="mb-3">
                          <p v-html="renderLatexText(c.memory_trick)"></p>
                        </InfoCard>

                        <InfoCard v-if="c.exam_tip" variant="exam" :title="t('studyPackage.chapter.examTip')">
                          <p v-html="renderLatexText(c.exam_tip)"></p>
                        </InfoCard>
                      </div>

                      <ChapterToc class="hidden xl:block xl:w-48 shrink-0" :sections="chapterTocSections(c, pkg.summary.indexOf(c))" />
                    </div>
                  </div>
```

Notes on this replacement, so the reviewer isn't guessing why something changed:
- `SparklesIcon`/`ClipboardDocumentCheckIcon` icon props dropped from the three `InfoCard` calls (Bug E /
  §3b fix) — `variant`/`title` unchanged, so the accent color and label are identical, only the icon is
  gone.
- `key_idea` and `code_explained` paragraphs gained the `rich-content-block` class — they previously had no
  width cap at all (part of root cause #1); they're prose, so they belong in the 72ch tier.
- `c.key_points` moved from an inline `<ul class="list-disc...">` to `<KeyTakeaways :points="c.key_points"
  />` — same data, new dedicated treatment.
- `c.algorithms_or_processes` moved from `<ul class="list-decimal list-inside...">` to `<NumberedSteps
  :steps="..." />` — this is the Bug A fix actually taking effect in the UI.
- `c.examples` items moved from the hand-rolled `bg-primary/5` box to `<ExampleBlock :text="x" />` — this is
  the Bug E / callout-system-consistency fix actually taking effect.
- `renderMarkdown(c.description, ...)` now passes `idPrefix` — this is what makes the chapter's own
  `##`/`###` headings get anchor ids the `ChapterToc` can link to (Task 4).
- Tables and Mermaid diagrams (`RichContent`, inside `diagrams_or_tables_explained`) and images intentionally
  stay **outside** any `rich-content-block` wrapper — this is the column tier, meant to use the wider
  `.chapter-reading-column` width, not the 72ch prose measure.

- [ ] **Step 4: Verify no orphaned icon imports remain — `SparklesIcon`**

```bash
grep -n "SparklesIcon" client/src/pages/StudyPackagePage.vue
```
If the only remaining match is inside the `import { ... } from "@heroicons/vue/24/outline"` line itself
(no other usage in the template), remove `SparklesIcon` from that import list. (Check first — the Concepts
tab at line ~289 also used `SparklesIcon` for its own `memory_trick` `InfoCard` before this task; if that
usage is still there — it's out of scope for this task, Concepts tab is untouched — **keep the import**.)

- [ ] **Step 5: Verify no orphaned icon imports remain — `ClipboardDocumentCheckIcon`**

```bash
grep -n "ClipboardDocumentCheckIcon" client/src/pages/StudyPackagePage.vue
```
Same check: if it's still used by the Practice tab's `EmptyState` (`:icon="ClipboardDocumentCheckIcon"`,
around line 409) or anywhere outside the chapter loop, **keep the import** — only remove it from the
`import {...}` line if literally zero usages remain anywhere in the file.

- [ ] **Step 6: Verify no orphaned icon imports remain — `XCircleIcon`**

```bash
grep -n "XCircleIcon" client/src/pages/StudyPackagePage.vue
```
Same check as Steps 4–5. `XCircleIcon` is also used by the Notes tab's `common_misunderstandings` InfoCard
(out of scope, keep) — confirm via the grep output before deciding whether to touch the import line at all.

- [ ] **Step 7: Structural sanity check**

```bash
node -e "
const fs = require('fs');
const src = fs.readFileSync('client/src/pages/StudyPackagePage.vue', 'utf8');
const openTemplate = (src.match(/<template>/g) || []).length;
const closeTemplate = (src.match(/<\/template>/g) || []).length;
console.log(openTemplate === 1 && closeTemplate === 1 ? 'PASS single template block' : 'FAIL template block count');
console.log(src.includes('ChapterHeader') && src.includes('ChapterToc') && src.includes('NumberedSteps') && src.includes('KeyTakeaways') && src.includes('ExampleBlock') && src.includes('ChapterField') && src.includes('FormulaBlock') ? 'PASS all new components referenced' : 'FAIL: missing a component reference');
console.log(!src.includes('formula-card') ? 'PASS old formula-card class removed' : 'FAIL: formula-card still referenced');
console.log(!src.includes('chapter-subfield') ? 'PASS old chapter-subfield class removed' : 'FAIL: chapter-subfield still referenced');
console.log(!src.includes('bg-primary/5 rounded-lg px-4 py-3') ? 'PASS old hand-rolled example box removed' : 'FAIL: old example box still present');
"
```
Expected: all `PASS` lines. Fix the file and re-run if any `FAIL` appears — do not proceed to Task 16 with
a `FAIL` here.

- [ ] **Step 8: Commit**

```bash
git add client/src/pages/StudyPackagePage.vue
git commit -m "refactor: compose Summary tab chapter body from the new content-type component layer"
```

---

### Task 16: Manual verification against realistic content + bug repro checklist + final cleanup

**Files:** none created — this task verifies the previous 15 and does any last cleanup it turns up.

**Interfaces:** none — this is a verification task.

- [ ] **Step 1: Start the dev server**

From the repo root (needs both `client/` and `server/` running — see `client/CLAUDE.md`'s dev-server
gotcha):
```bash
npm run dev
```
If this repo's root `package.json` doesn't have a combined `dev` script, start both separately: `npm run
dev` from `server/`, then `npm run dev` from `client/` in a second terminal. Confirm no build errors in
either terminal before proceeding.

- [ ] **Step 2: Get a real Study Package to view, or seed one**

Log in to the app in the browser at the client dev URL (default `http://localhost:5173`) and open any
existing completed Study Package's Summary tab. If none exists in the local database, upload any PDF/text
file to generate one (requires `OPENROUTER_API_KEY` or the configured provider to be set in `server/.env` —
if AI generation isn't available in this environment, use the mock provider path if the codebase has one
(`server/src/ai/provider/mock.js` was seen during investigation — check `server/CLAUDE.md`'s AI Provider
section for how to select it via `AI_PROVIDER` env var) so a real chapter with `algorithms_or_processes`,
`formulas`, `examples`, `key_points`, etc. exists to inspect.

- [ ] **Step 3: Visual pass — bug repro checklist**

With a chapter open, check the browser DOM/rendered page for each of these (open browser devtools, use
"Inspect Element" on the relevant sections):

1. **Bug A (duplicate numbers):** find a chapter with `algorithms_or_processes` populated. Confirm each
   step shows exactly one number (the circular badge), never two.
2. **Bug B (`\n` artifacts):** inspect any long text field. Confirm no literal `\n` or `/n` characters are
   visible as text anywhere.
3. **Bug C (`[object Object]`):** inspect every rendered field. Confirm no `[object Object]` text appears
   anywhere. (If the current database has no malformed field to naturally trigger this, that's expected —
   Task 3's throwaway-script verification already proved the guard works; this step is a real-content
   sanity pass, not the primary proof.)
4. **Bug D (emojis):** confirm no emoji glyphs appear anywhere in the chapter body.
5. **Bug E (icons):** confirm the chapter body (description, definitions, explanations, formulas, examples,
   callouts, key takeaways) has **zero** decorative Heroicons. The only icons that should remain anywhere on
   the page are functional (disclosure carets in `CodeExample.vue`, the export/delete buttons, the tab-nav
   icons in the left sidebar).
6. **Boxes:** count elements with a full border + shadow + rounded-corner treatment inside the chapter body.
   Expected: essentially none — formulas, definitions, and mistake/tip/exam callouts should all read as
   left-accent markers or plain typography, not cards. `CodeExample.vue`'s dark code panel and the image
   `<figure>` border are the only intentional exceptions (functional chrome, not decorative boxes).

- [ ] **Step 4: Visual pass — layout/typography**

1. Resize the browser to ~1920px wide. Confirm: the chapter reading column is capped well short of the full
   page width, the "On this page" TOC rail is visible to its right and lists the chapter's headings, and
   clicking a TOC link smooth-scrolls to that heading with the link highlighting as you scroll past it.
2. Resize to ~1280px. Confirm the TOC rail is still visible (boundary case).
3. Resize to ~1024px. Confirm the TOC rail disappears and the reading column simply uses the available
   width (no rail-shaped empty gap left behind).
4. Resize to ~768px and ~390px. Confirm single-column stacking, no horizontal scroll on the page itself
   (tables/code should scroll internally, not push the page wide).
5. Toggle dark mode at each width above. Confirm every new element (chapter title, `ChapterField` labels,
   `FormulaBlock`, `ExampleBlock`, `NumberedSteps` badges, `KeyTakeaways`, `ChapterToc`) has legible
   contrast — no invisible-on-dark text.
6. Confirm the chapter title is visibly larger/bolder than the body text (the 28px fix) at a glance.
7. Confirm a `==highlighted==` span (if any chapter has one) is clearly visible at a glance, not blending
   into the surrounding text.

- [ ] **Step 5: Regression pass**

1. Click "Run" on a JavaScript `CodeExample` — confirm it still executes in the sandboxed iframe and shows
   output.
2. Click "Edit" on a `CodeExample` — confirm the textarea still works and "Copy" still copies.
3. If any chapter has a `` ```mermaid `` diagram (via `diagrams_or_tables_explained`), confirm it still
   renders (not broken text).
4. If any chapter has a Markdown table, confirm it still renders as `.rich-table` with a sticky header, and
   now uses the wider column-tier width rather than the 72ch prose measure.
5. Switch to the Concepts tab. Confirm `InfoCard`-based callouts (`memory_trick`) still show their icon and
   render with the new lighter accent-bar look (not visually broken, just calmer).
6. Switch to the Notes tab. Confirm the same — lighter callouts, no layout breakage, grid structure
   unchanged.
7. Confirm `console.warn` only appears if you specifically test malformed input (Task 3) — no unexpected
   warnings on real content.

- [ ] **Step 6: Final cleanup check**

```bash
grep -rn "formula-card\|chapter-subfield" client/src
```
Expected: no matches (both old classes were fully replaced in Task 5 and Task 15).

```bash
grep -n "bg-primary/5 rounded-lg px-4 py-3" client/src/pages/StudyPackagePage.vue
```
Expected: no matches.

- [ ] **Step 7: Take before/after screenshots**

Capture a screenshot of the same chapter at ~1440px width, light and dark mode, for the write-up requested
at the end of the original task (root causes found, bugs fixed, architecture changes, design changes, files
changed, remaining issues).

- [ ] **Step 8: Final commit (if Step 6 found anything to clean up)**

Only if Step 6 turned up leftover references:
```bash
git add -A
git commit -m "chore: remove remaining dead CSS/class references from the old Study Notes design"
```
If Step 6 found nothing (expected, since Tasks 5 and 15 already removed both), no commit is needed here —
the plan is complete.

---

## Self-review notes (completed while writing this plan)

- **Spec coverage:** every numbered item in the spec's "Content-type → treatment mapping" table has a
  corresponding task (Tasks 7–14 for the new components, Task 5 for the shared CSS, Task 15 for wiring).
  All three confirmed rendering bugs (A/B/C) have dedicated tasks with root-cause-matched fixes and
  verification (Tasks 1–3). The confirmed-non-bug (D, emoji) got its defense-in-depth treatment folded into
  Task 2 rather than a separate task, since it shares the same `normalizeTextArtifacts` entry point — no
  separate task needed. The icon-overuse finding (E) is fixed across Tasks 5, 6, and 15 together (CSS
  no-longer-flex layout, `InfoCard` icon optional, template stops passing icons). The TOC rail (layout
  Option B from brainstorming) has Tasks 4, 13, 14, and the integration half of Task 15. Cleanup (spec item
  18) is distributed into each task that introduces a replacement (Task 5 removes `.formula-card`/
  `.chapter-subfield`, Task 15 removes the hand-rolled example box and orphaned icon imports) rather than
  deferred to one giant task — confirmed via Task 16 Step 6 as a final check, not the only check.
- **Placeholder scan:** no "TBD"/"handle appropriately"-style steps — every step has literal code or an
  exact command with expected output.
- **Type consistency:** `stripLeadingOrdinal(text: string): string` (Task 1) is imported and called
  identically in Task 11. `normalizeTextArtifacts` (Task 2) and `toRenderableString` (Task 3) are both
  internal to `useLatex.js` and only referenced by name in their own task, not elsewhere. `slugifyHeading`/
  `extractHeadingSections`/`renderMarkdown`'s new `idPrefix` option (Task 4) are consumed with matching
  signatures in Task 15 Step 2 and Step 3. Every new component's prop names match between its own task's
  `defineProps` and its call site in Task 15 Step 3 (`:index`/`:title` for `ChapterHeader`, `:label`/
  `:text`/`:variant` for `ChapterField`, `:formula` for `FormulaBlock`, `:text` for `ExampleBlock`, `:steps`
  for `NumberedSteps`, `:points` for `KeyTakeaways`, `:sections` for `ChapterToc`).
- **Scope check:** single cohesive plan, one subsystem (Summary tab chapter body + its supporting
  composables). Not decomposed further — every task depends on a shared CSS/component vocabulary that
  doesn't split cleanly into independent sub-projects.
