# Study Notes Round 2 Polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the bugs and rendering gaps the user found while live-testing round 1's Study Notes redesign — tab naming, a full-lecture-summary block to remove, two remaining icons, a root-caused Mermaid parse crash, Mermaid's total lack of dark-mode awareness, callout bodies missing real list support, and a layout gap needing investigation.

**Architecture:** Nine of ten tasks are exact, fully-specified diffs against already-identified files (`en.js`, `StudyPackagePage.vue`, `useMermaid.js`, `MermaidDiagram.vue`, `useMarkdown.js`, `style.css`). One task (sidebar/content layout gap) requires live browser inspection before a fix can be written — that task's steps are an investigation protocol, not a pre-written diff, because the root cause isn't yet confirmed.

**Tech Stack:** Vue 3 (`<script setup>`), Pinia (`stores/theme.js`), Mermaid.js (dynamically imported), Tailwind CSS v4.

## Global Constraints

- No AI generation, prompt, schema, or `StudyPackage` Mongoose model changes — rendering-only pass. Do not
  touch `server/src/ai/` or `server/src/prompt/`.
- No new npm dependencies, no new build tooling.
- Concepts/Revision(formerly Notes)/Quiz/Flashcards/Practice/True-False/Learning-Path tab *layouts* stay
  untouched — only the two tab *labels* change (Task 1), not structure.
- Tab `id` values (`"summary"`, `"notes"`, etc.) do not change — label-only rename, no routing/logic touch.
- Every new/changed visual rule needs a `dark:`/`.dark` variant — no exceptions.
- Reference spec: `docs/superpowers/specs/2026-08-10-study-notes-round-2-polish-design.md`.

---

### Task 1: Rename tabs (Summary → Notes, Notes → Revision)

**Files:**
- Modify: `client/src/locales/en.js:810-819`

**Interfaces:** None — pure i18n string change, no code consumes the string values programmatically.

- [ ] **Step 1: Edit the tabs block**

Find (currently):
```js
    tabs: {
      summary: "Summary",
      concepts: "Core Concepts",
      notes: "Study Notes",
      quiz: "Quiz",
      flashcards: "Flashcards",
      practice: "Practice Tasks",
      truefalse: "True / False",
      path: "Learning Path",
    },
```
Replace with:
```js
    tabs: {
      summary: "Notes",
      concepts: "Core Concepts",
      notes: "Revision",
      quiz: "Quiz",
      flashcards: "Flashcards",
      practice: "Practice Tasks",
      truefalse: "True / False",
      path: "Learning Path",
    },
```

- [ ] **Step 2: Verify**

```bash
node --input-type=module -e "
import en from './client/src/locales/en.js';
console.log(en.studyPackage.tabs.summary === 'Notes' ? 'PASS summary->Notes' : 'FAIL');
console.log(en.studyPackage.tabs.notes === 'Revision' ? 'PASS notes->Revision' : 'FAIL');
console.log(en.studyPackage.tabs.concepts === 'Core Concepts' ? 'PASS concepts unchanged' : 'FAIL');
"
```
Expected: three `PASS` lines.

- [ ] **Step 3: Commit**

```bash
git add client/src/locales/en.js
git commit -m "feat: rename Summary tab to Notes and Notes tab to Revision"
```

---

### Task 2: Remove the "Full lecture summary" box

**Files:**
- Modify: `client/src/pages/StudyPackagePage.vue:146-149`

**Interfaces:** None.

- [ ] **Step 1: Remove the block**

Find (currently, immediately after the `<YouTubePlayer>` line inside the Summary/Notes tab pane):
```html
            <YouTubePlayer v-if="youtubeVideoId" :video-id="youtubeVideoId" />
            <div class="rounded-2xl border border-slate-200 dark:border-border-dark p-6">
              <h3 class="font-display font-bold text-lg mb-3">{{ t("studyPackage.summary.fullSummaryTitle") }}</h3>
              <div class="rich-content-block text-slate-600 dark:text-slate-300 text-base" v-html="renderMarkdown(pkg.full_lecture_summary)" @click="onCodeBlockClick"></div>
            </div>
            <div class="flex items-center justify-between">
```
Replace with:
```html
            <YouTubePlayer v-if="youtubeVideoId" :video-id="youtubeVideoId" />
            <div class="flex items-center justify-between">
```
(The `<div class="flex items-center justify-between">` line is the chapters-title row that already existed right after the removed block — it's kept, only the full-lecture-summary `<div class="rounded-2xl...">` block between it and `<YouTubePlayer>` is deleted.)

- [ ] **Step 2: Verify**

```bash
grep -n "fullSummaryTitle\|full_lecture_summary" client/src/pages/StudyPackagePage.vue
```
Expected: no matches (both the i18n key reference and the data-field reference are gone from this file).

```bash
node -e "
const fs = require('fs');
const src = fs.readFileSync('client/src/pages/StudyPackagePage.vue', 'utf8');
const openTemplate = (src.match(/<template>/g) || []).length;
console.log(openTemplate >= 1 ? 'PASS file still has template' : 'FAIL');
"
```

Note: do NOT remove the `studyPackage.summary.fullSummaryTitle` key from `en.js` in this task — leaving an
unused i18n key is harmless and out of this task's scope (it's not referenced anywhere else either, but
removing dead i18n keys isn't part of this plan's cleanup list; leave it for now).

- [ ] **Step 3: Commit**

```bash
git add client/src/pages/StudyPackagePage.vue
git commit -m "feat: remove the full lecture summary box from the Notes tab"
```

---

### Task 3: Remove remaining decorative icons from chapter content

**Files:**
- Modify: `client/src/pages/StudyPackagePage.vue:206,228,498` (approximate — re-check exact current line
  numbers before editing, since Task 2 shifts everything below it up by 3 lines)

**Interfaces:** None.

- [ ] **Step 1: Confirm these are the only usages before removing the import**

```bash
grep -n "ChartBarIcon\|CodeBracketIcon" client/src/pages/StudyPackagePage.vue
```
Expected (before this task's edits): exactly three lines — one usage of each icon in the template, plus
both names in the big icon `import {...}` block. If there are MORE than three matches, STOP — something
else in the file also uses one of these icons and the import must NOT be removed; only remove the two
template usages in that case, and skip Step 3 below.

- [ ] **Step 2: Remove the two template usages**

Find:
```html
                        <p v-for="x in c.code_explained" :key="x" class="flex items-start gap-1.5 text-sm font-mono text-slate-500 dark:text-slate-400 mb-2 leading-relaxed rich-content-block">
                          <CodeBracketIcon class="w-4 h-4 shrink-0 mt-0.5" /> <span v-html="renderLatexText(x)"></span>
                        </p>
```
Replace with:
```html
                        <p v-for="x in c.code_explained" :key="x" class="text-sm font-mono text-slate-500 dark:text-slate-400 mb-2 leading-relaxed rich-content-block">
                          <span v-html="renderLatexText(x)"></span>
                        </p>
```
(Also dropped `flex items-start gap-1.5` from the `<p>`'s classes — that flex layout existed only to lay the icon out beside the text; with no icon, a plain block paragraph is correct, not a leftover empty flex row.)

Find:
```html
                        <div v-for="x in c.diagrams_or_tables_explained" :key="x" class="flex items-start gap-1.5 text-sm text-slate-500 dark:text-slate-400 mb-2 leading-relaxed">
                          <ChartBarIcon class="w-4 h-4 shrink-0 mt-0.5" />
                          <div class="flex-1 min-w-0"><RichContent :text="x" /></div>
                        </div>
```
Replace with:
```html
                        <div v-for="x in c.diagrams_or_tables_explained" :key="x" class="text-sm text-slate-500 dark:text-slate-400 mb-2 leading-relaxed">
                          <RichContent :text="x" />
                        </div>
```
(The `flex-1 min-w-0` wrapper div existed only to make the diagram claim the row's remaining width next to
the icon — see the removed comment above it in the pre-round-2 file. With no icon and no flex row, `RichContent`
can sit directly in its parent; it doesn't need that wrapper to size correctly.)

- [ ] **Step 3: Remove the now-orphaned imports (only if Step 1 confirmed exactly 3 matches)**

Find (in the icon import block):
```js
  CalculatorIcon, CodeBracketIcon, ChartBarIcon,
```
Replace with:
```js
  CalculatorIcon,
```

- [ ] **Step 4: Verify**

```bash
grep -n "ChartBarIcon\|CodeBracketIcon" client/src/pages/StudyPackagePage.vue
```
Expected: no matches at all (both usages and both import names gone).

```bash
node -e "
const fs = require('fs');
const src = fs.readFileSync('client/src/pages/StudyPackagePage.vue', 'utf8');
console.log(!src.includes('ChartBarIcon') && !src.includes('CodeBracketIcon') ? 'PASS no orphaned icon refs' : 'FAIL');
"
```

- [ ] **Step 5: Commit**

```bash
git add client/src/pages/StudyPackagePage.vue
git commit -m "feat: remove remaining decorative icons from chapter diagram/code-explanation rows"
```

---

### Task 4: Fix Mermaid parse failure from unquoted pipe characters in node labels

**Files:**
- Modify: `client/src/composables/useMermaid.js`

**Interfaces:**
- Produces: `export function quoteUnsafeNodeLabels(code: string): string` — new, used internally by
  `renderMermaidToSvg` (same file).

**Root cause (confirmed against real generated content, not guessed):** Mermaid's flowchart grammar
reserves `|` for edge-label syntax (`A -->|Yes| B`). An AI-generated diagram used an **unquoted** square-bracket
node label containing pipes — `Tape[Tape Cells: ... | 0 | 1 | 1 | 0 | 1 | 0 | ▢ | ...]` — which breaks
Mermaid's parser. `mermaid.render()` throws, and the app's existing (correct, don't change) error fallback
shows the raw diagram source as text instead of a diagram.

- [ ] **Step 1: Add the quoting function**

Open `client/src/composables/useMermaid.js`. Add this after the top-of-file comment, before `let
mermaidPromise`:

```js
// Mermaid's flowchart grammar reserves `|` for edge-label syntax
// (A -->|Yes| B) — an unquoted `|` (or other special character) inside a
// node's square-bracket label breaks its parser. AI-generated diagrams
// occasionally produce labels like `Tape[Tape Cells: ... | 0 | 1 | ...]`
// that trip this. Quoting an already-safe label is a no-op for Mermaid's
// parser, so this runs unconditionally on every unquoted square-bracket
// node label (`Id[label]`, no space between id and bracket — this is
// deliberately narrow: it does NOT touch `subgraph Id [Title]` syntax,
// which has a space before the bracket and is a different construct) —
// closing off the whole class of "special character in a node label"
// failures, not just the pipe-character instance that was reported.
const UNQUOTED_NODE_LABEL_RE = /(\w+)\[([^[\]]+)\]/g;

export function quoteUnsafeNodeLabels(code) {
  return code.replace(UNQUOTED_NODE_LABEL_RE, (full, id, label) => {
    if (label.startsWith('"') && label.endsWith('"')) return full; // already quoted, leave as-is
    const escaped = label.replace(/"/g, '\\"');
    return `${id}["${escaped}"]`;
  });
}
```

- [ ] **Step 2: Wire it into `renderMermaidToSvg`**

Find (currently):
```js
export async function renderMermaidToSvg(code) {
  const mermaid = await loadMermaid();
  const id = `mermaid-${Date.now()}-${renderSeq++}`;
  const { svg } = await mermaid.render(id, code.trim());
  return svg;
}
```
Replace with:
```js
export async function renderMermaidToSvg(code) {
  const mermaid = await loadMermaid();
  const id = `mermaid-${Date.now()}-${renderSeq++}`;
  const { svg } = await mermaid.render(id, quoteUnsafeNodeLabels(code.trim()));
  return svg;
}
```

(This function's signature changes further in Task 6, which adds a second `isDark` parameter — that's a
separate task; don't add it here.)

- [ ] **Step 3: Verify with a throwaway script**

Create `client/.superpowers-verify-quoting.mjs` (temp file, delete after):
```js
import { quoteUnsafeNodeLabels } from "./src/composables/useMermaid.js";

const input = `flowchart TD
    subgraph TM [Turing Machine Architecture]
        CU[Control Unit: State q]
        Head[Read/Write Head]
        Tape[Tape Cells: ... | 0 | 1 | 1 | 0 | 1 | 0 | ▢ | ...]

        CU <--> Head
        Head <--> Tape
    end`;

const out = quoteUnsafeNodeLabels(input);
console.log(out);
console.log("---checks---");
console.log(out.includes('CU["Control Unit: State q"]') ? "PASS CU quoted" : "FAIL CU");
console.log(out.includes('Head["Read/Write Head"]') ? "PASS Head quoted" : "FAIL Head");
console.log(out.includes('Tape["Tape Cells: ... | 0 | 1 | 1 | 0 | 1 | 0 | ▢ | ..."]') ? "PASS Tape quoted (pipes now safely inside quotes)" : "FAIL Tape");
console.log(out.includes("subgraph TM [Turing Machine Architecture]") ? "PASS subgraph title untouched (space before bracket, different construct)" : "FAIL subgraph title was altered");

// Already-quoted labels must not be double-quoted
const alreadyQuoted = 'flowchart TD\n  A["already safe"]';
const out2 = quoteUnsafeNodeLabels(alreadyQuoted);
console.log(out2 === alreadyQuoted ? "PASS already-quoted label untouched" : "FAIL: " + out2);
```
Run: `node client/.superpowers-verify-quoting.mjs`
Expected: five `PASS` lines. Delete the temp file afterward: `rm client/.superpowers-verify-quoting.mjs`.

- [ ] **Step 4: Commit**

```bash
git add client/src/composables/useMermaid.js
git commit -m "fix: quote unsafe Mermaid node labels to prevent pipe-character parse failures"
```

---

### Task 5: Callout bodies get real list/heading support

**Files:**
- Modify: `client/src/composables/useMarkdown.js:108-116`

**Interfaces:** None new — `renderCallout` (internal, not exported) starts calling the already-existing
`renderBlock` function instead of its own inline paragraph-only logic.

**Root cause (confirmed against real generated content):** a `` ```example `` fence containing a 6-step
numbered trace (consecutive lines, no blank lines between them) currently renders as flat `<br>`-joined
text, because `renderCallout` only splits the body on blank lines and wraps each piece in a bare `<p>` —
it never runs the richer line-by-line parser (`renderBlock`, defined later in this same file) that headings,
real lists, and blockquotes in the main `description` content already get.

- [ ] **Step 1: Change `renderCallout` to use `renderBlock`**

Find (currently):
```js
function renderCallout(type, body) {
  const meta = CALLOUT_TYPES[type];
  const inlineBody = body
    .split(/\n{2,}/)
    .map((p) => `<p>${renderInline(p.trim()).replace(/\n/g, "<br>")}</p>`)
    .join("");
  const label = meta.labelKey.charAt(0).toUpperCase() + meta.labelKey.slice(1);
  return `<div class="callout callout-${type}"><div class="callout-body"><span class="callout-label">${label}</span>${inlineBody}</div></div>`;
}
```
Replace with:
```js
// Callout bodies get the SAME block-level parser (headings, real
// ordered/unordered lists, blockquotes, wrapped-list-continuation) as the
// main chapter description — one parser, not two. Previously this only
// split on blank lines and wrapped each piece in a bare <p>, so a
// multi-step numbered list placed inside a callout fence (a real, observed
// case — a worked-example trace) rendered as flat <br>-joined text instead
// of an actual <ol>. renderBlock is defined later in this file as a plain
// function declaration, so it's safely hoisted and callable here despite
// appearing earlier in the source.
function renderCallout(type, body) {
  const meta = CALLOUT_TYPES[type];
  const inlineBody = body
    .split(/\n{2,}/)
    .map((block) => renderBlock(block))
    .join("");
  const label = meta.labelKey.charAt(0).toUpperCase() + meta.labelKey.slice(1);
  return `<div class="callout callout-${type}"><div class="callout-body"><span class="callout-label">${label}</span>${inlineBody}</div></div>`;
}
```

(`renderBlock(block)` is called with no `idPrefix` argument — callout content never needs heading anchor
ids, and `renderBlock`'s `idPrefix` parameter already defaults to producing no `id` attribute when
omitted/falsy, per Task 4 of the round 1 plan.)

- [ ] **Step 2: Verify with a throwaway script**

```bash
node --input-type=module -e "
import { renderMarkdown } from './client/src/composables/useMarkdown.js';
const md = [
  '\`\`\`example',
  'Let us trace the execution.',
  '1. Read 1: state becomes odd.',
  '2. Read 0: state remains odd.',
  '3. Read 1: state becomes even.',
  '\`\`\`',
].join('\\n');
const out = renderMarkdown(md);
console.log(out.includes('<ol>') && out.includes('<li>') ? 'PASS real ordered list inside callout' : 'FAIL: ' + out);
console.log(out.includes('callout-example') ? 'PASS still a callout box' : 'FAIL: callout wrapper missing');
console.log(!out.includes('1. Read 1') ? 'PASS leading ordinal stripped by list parsing (not left as literal text)' : 'FAIL: literal 1. leaked');
"
```
Expected: three `PASS` lines.

- [ ] **Step 3: Commit**

```bash
git add client/src/composables/useMarkdown.js
git commit -m "fix: render callout bodies with the same block parser as chapter descriptions"
```

---

### Task 6: Make Mermaid diagrams theme-aware (dark/light) and fix the error fallback's dark styling

**Files:**
- Modify: `client/src/composables/useMermaid.js`
- Modify: `client/src/components/MermaidDiagram.vue`

**Interfaces:**
- Modifies: `renderMermaidToSvg(code, isDark)` — gains a second required parameter (breaking change to its
  one caller, updated in the same task).

**Root cause (confirmed by reading the code, not guessed):** `mermaid.initialize()` is called once, at
first import, with a hardcoded `theme: "neutral"` — a **light** Mermaid theme. It is never re-evaluated
against the app's actual dark/light state (`stores/theme.js`'s reactive `dark` boolean, which toggles a
`dark` class on `<html>`). Every successfully-rendered Mermaid diagram in this app has therefore always
had a light background with dark text, regardless of the surrounding page's theme — this is almost
certainly the dominant contributor to "some things look right in dark mode and wrong in light or vice
versa" for anything Mermaid-related, not just the error-fallback box the user screenshotted.

- [ ] **Step 1: Make `loadMermaid`/`renderMermaidToSvg` theme-aware**

Find the current `client/src/composables/useMermaid.js` (after Task 4's edit) from `let mermaidPromise`
through `renderMermaidToSvg`:
```js
let mermaidPromise = null;
function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((m) => {
      const mermaid = m.default;
      // Without suppressErrorRendering, mermaid.render() does NOT reject on
      // invalid diagram syntax — it resolves successfully with an SVG
      // containing its own built-in "Syntax error in text" error graphic
      // (the bomb icon), which MermaidDiagram.vue's try/catch never sees
      // because nothing actually threw. That error graphic then gets
      // rendered as if it were a real diagram instead of falling through to
      // this app's own clean fallback (the raw code in a styled box). This
      // flag makes render() throw for real on invalid syntax, which is what
      // the catch block was always written to expect.
      mermaid.initialize({ startOnLoad: false, theme: "neutral", securityLevel: "strict", suppressErrorRendering: true });
      return mermaid;
    });
  }
  return mermaidPromise;
}

let renderSeq = 0;

// Renders one Mermaid diagram to an SVG string. Each call gets a unique id
// (mermaid's own render() requires one and reuses stale DOM state otherwise)
export async function renderMermaidToSvg(code) {
  const mermaid = await loadMermaid();
  const id = `mermaid-${Date.now()}-${renderSeq++}`;
  const { svg } = await mermaid.render(id, quoteUnsafeNodeLabels(code.trim()));
  return svg;
}
```
Replace with:
```js
let mermaidPromise = null;
function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((m) => m.default);
  }
  return mermaidPromise;
}

let renderSeq = 0;

// Renders one Mermaid diagram to an SVG string. Each call gets a unique id
// (mermaid's own render() requires one and reuses stale DOM state otherwise).
//
// isDark selects Mermaid's own "dark" vs "neutral" theme to match the
// app's current light/dark mode — mermaid.initialize() is safe to call
// repeatedly to reconfigure global settings, and doing it here (right
// before every render, not once at module load) is what lets a diagram
// that was rendered in light mode come out correctly themed if the user
// later toggles dark mode and the caller re-renders (see
// MermaidDiagram.vue's watcher). Previously this was set ONCE to a fixed
// "neutral" (light) theme at first import and never revisited — every
// Mermaid diagram in the app was light-themed regardless of the
// surrounding page's dark/light state.
//
// suppressErrorRendering: without it, mermaid.render() does NOT reject on
// invalid diagram syntax — it resolves successfully with an SVG containing
// its own built-in "Syntax error in text" error graphic (the bomb icon),
// which the caller's try/catch never sees because nothing actually threw.
// That error graphic then gets rendered as if it were a real diagram
// instead of falling through to this app's own clean fallback (the raw
// code in a styled box). This flag makes render() throw for real on
// invalid syntax, which is what the catch block is written to expect.
export async function renderMermaidToSvg(code, isDark) {
  const mermaid = await loadMermaid();
  mermaid.initialize({
    startOnLoad: false,
    theme: isDark ? "dark" : "neutral",
    securityLevel: "strict",
    suppressErrorRendering: true,
  });
  const id = `mermaid-${Date.now()}-${renderSeq++}`;
  const { svg } = await mermaid.render(id, quoteUnsafeNodeLabels(code.trim()));
  return svg;
}
```

- [ ] **Step 2: Update `MermaidDiagram.vue` to pass the current theme and re-render on theme toggle**

Find (current file):
```vue
<script setup>
import { ref, watch } from "vue";
import { renderMermaidToSvg } from "../composables/useMermaid.js";

const props = defineProps({ code: { type: String, required: true } });
const svg = ref("");
const error = ref(false);

async function render() {
  svg.value = "";
  error.value = false;
  try {
    svg.value = await renderMermaidToSvg(props.code);
  } catch (e) {
    console.error("Mermaid render failed:", e);
    error.value = true;
  }
}

watch(() => props.code, render, { immediate: true });
</script>
```
Replace with:
```vue
<script setup>
import { ref, watch } from "vue";
import { renderMermaidToSvg } from "../composables/useMermaid.js";
import { useThemeStore } from "../stores/theme.js";

const props = defineProps({ code: { type: String, required: true } });
const theme = useThemeStore();
const svg = ref("");
const error = ref(false);

async function render() {
  svg.value = "";
  error.value = false;
  try {
    svg.value = await renderMermaidToSvg(props.code, theme.dark);
  } catch (e) {
    console.error("Mermaid render failed:", e);
    error.value = true;
  }
}

// Re-renders on either the diagram's own code changing OR the user
// toggling dark/light mode — a diagram already on screen must pick up the
// new Mermaid theme immediately, not just diagrams rendered after the
// toggle.
watch([() => props.code, () => theme.dark], render, { immediate: true });
</script>
```

- [ ] **Step 3: Give the error-fallback box an explicit dark variant instead of relying only on opacity math**

Find (in the same file's `<template>`):
```html
  <p v-else-if="error" class="text-xs font-mono text-danger/80 bg-danger/5 rounded-lg p-3 my-2 whitespace-pre-wrap">{{ code }}</p>
```
Replace with:
```html
  <p v-else-if="error" class="text-xs font-mono text-danger dark:text-red-300 bg-danger/10 dark:bg-danger/15 border border-danger/20 dark:border-danger/25 rounded-lg p-3 my-2 whitespace-pre-wrap">{{ code }}</p>
```
(Explicit `dark:` variants for both text and background, plus a subtle border so the fallback state reads
as a deliberate error box rather than depending entirely on how a `/5`-opacity red mix happens to composite
against whatever's behind it.)

- [ ] **Step 4: Verify with a throwaway script (theme parameter wiring, not visual)**

```bash
node --input-type=module -e "
import { renderMermaidToSvg } from './client/src/composables/useMermaid.js';
console.log(typeof renderMermaidToSvg === 'function' && renderMermaidToSvg.length === 2 ? 'PASS renderMermaidToSvg now takes 2 params' : 'FAIL');
"
```
Expected: `PASS`. (This only confirms the function signature changed as intended — it can't exercise the
actual Mermaid import/render in this environment. Full behavioral verification, including that diagrams
visually switch theme when dark mode is toggled, happens in Task 10's manual pass.)

```bash
grep -n "theme.dark\|useThemeStore" client/src/components/MermaidDiagram.vue
```
Expected: both present.

- [ ] **Step 5: Commit**

```bash
git add client/src/composables/useMermaid.js client/src/components/MermaidDiagram.vue
git commit -m "feat: make Mermaid diagrams theme-aware and fix the error fallback's dark-mode styling"
```

---

### Task 7: Investigate and fix the sidebar/content layout gap

**Files:** likely `client/src/pages/StudyPackagePage.vue` and/or `client/src/style.css` — exact file(s)
depend on what the investigation in Step 1 finds. This task cannot be fully pre-specified because the root
cause isn't confirmed yet (unlike Tasks 1-6, which were root-caused against real data/code before this plan
was written).

**Interfaces:** None known yet.

**What's confirmed so far, to save you re-deriving it:**
- The user's complaint, precisely: there is a visible gap between the left tab-navigation sidebar and the
  chapter content that shouldn't be there — they want the *same* content shifted left to close that gap
  (not different or additional content). The right edge of the content area is already fine, don't touch it.
- Separately: the sidebar should stay visibly sticky while scrolling a long chapter. The existing tab-nav
  element already has `lg:sticky lg:top-20 lg:self-start` classes (`StudyPackagePage.vue`, the `<nav
  class="flex lg:flex-col gap-1 ...">` element) — whether this is actually working at the widths the user
  is testing at is unconfirmed.
- A plausible but UNCONFIRMED contributor: `.chapter-reading-column { max-width: 60rem; }` (added in round
  1) caps the reading column well short of the full available width on a wide viewport, and the code has no
  `margin: auto` anywhere applied to it, so by default CSS block-level left-alignment should already put it
  flush against its parent with only the standard `gap-6` between the nav and content columns — meaning the
  actual cause might NOT be what it first appears to be. Do not assume this is the culprit without checking.

- [ ] **Step 1: Get a working way to see the rendered page**

Try, in order:
1. Start the dev server (`npm run dev` from the repo root, or `client`+`server` separately per
   `client/CLAUDE.md`'s dev-server gotcha) and use this session's browser/preview tooling to load
   `StudyPackagePage.vue` for a real completed package. If the browser pane renders successfully, proceed
   with Step 2 directly.
2. If browser tooling fails (as it did for the controller during round 1's final verification — screenshot/
   navigate calls failed with "the Browser pane is not displayed"), report **NEEDS_CONTEXT** immediately,
   naming this exact failure, and ask the user for: (a) a screenshot of the sidebar+content area at a
   normal desktop width (~1440-1920px), with browser devtools open showing the computed `margin`/`padding`/
   `width` on the `.chapter-reading-column` element and its ancestors up to the page shell, if they're able
   to provide that; (b) confirmation of whether the sidebar visibly stays in place while they scroll a long
   chapter, or scrolls away.

- [ ] **Step 2: Diagnose precisely (don't guess-and-check blindly)**

Once you can see the rendered page (via browser tooling or the user's screenshots/devtools output):
- Measure the actual gap: is it between the sidebar and `.chapter-reading-column`, or between the sidebar
  and some OTHER wrapping element (e.g. an outer page-shell padding, or the `.flex-1 min-w-0` tab-content
  container itself having unexpected left padding/margin)?
- Confirm whether `lg:sticky` is actually applying — check the element's computed `position` value. If it's
  not `sticky` at the tested viewport width, check whether the viewport is below the `lg:` (1024px)
  breakpoint (expected, not a bug, sticky is `xl:`-and-up... actually `lg:`-and-up per the existing class —
  confirm this against the actual breakpoint in use) or whether something else is suppressing it (e.g. a
  parent with `overflow: hidden` or a fixed `height` that breaks `position: sticky`'s containing-block
  requirements — this is the single most common reason a correctly-classed `sticky` element fails to
  stick).

- [ ] **Step 3: Fix based on what Step 2 actually found**

Write the specific CSS/template change here once the cause is confirmed. Do not proceed with a fix based on
a guess — if Step 2's finding contradicts the "plausible but unconfirmed" hypothesis above, trust what you
measured, not what this plan speculated.

- [ ] **Step 4: Verify visually**

Confirm: no unexpected gap between sidebar and content at both `lg:` (1024-1279px) and `xl:` (≥1280px)
viewport widths; sidebar remains visible/sticky while scrolling a long chapter at both widths; the
`ChapterToc` rail (visible only at `xl:`) still displays correctly and doesn't reintroduce a gap on its own
side.

- [ ] **Step 5: Commit**

```bash
git add <files changed>
git commit -m "fix: close sidebar/content layout gap and confirm sticky sidebar behavior"
```

---

### Task 8: Increase highlight visibility further

**Files:**
- Modify: `client/src/style.css` (the `mark.hl` rule, added by round 1's Task 5)

**Interfaces:** None.

Round 1 already raised `mark.hl`'s background opacity from 16%→30% (light) / 28%→40% (dark). The user
reports it's still not prominent enough after seeing it live. This step applies one further, still
restrained bump; if it's still insufficient after Task 10's visual pass, that's a follow-up, not silently
skipped — say so explicitly in the final report rather than iterating further without confirmation.

- [ ] **Step 1: Bump the opacity again**

Find (current, from round 1):
```css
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
Replace with:
```css
mark.hl {
  background: color-mix(in srgb, var(--color-primary) 42%, transparent);
  color: inherit;
  border-radius: 0.25em;
  padding: 0.05em 0.3em;
  box-decoration-break: clone;
  -webkit-box-decoration-break: clone;
}
.dark mark.hl { background: color-mix(in srgb, var(--color-primary) 52%, transparent); color: var(--color-ink-dark); }
```

- [ ] **Step 2: Verify**

```bash
grep -n "mark.hl\|color-mix(in srgb, var(--color-primary) 42%\|color-mix(in srgb, var(--color-primary) 52%" client/src/style.css
```
Expected: both new percentage values present.

```bash
node -e "
const fs = require('fs');
const css = fs.readFileSync('client/src/style.css', 'utf8');
const open = (css.match(/\{/g) || []).length;
const close = (css.match(/\}/g) || []).length;
console.log(open === close ? 'PASS balanced braces' : 'FAIL: ' + open + ' vs ' + close);
"
```

- [ ] **Step 3: Visual check (record the outcome, don't skip reporting it)**

Once rendering is available (this session's or the user's), view a chapter with a `==highlighted==` span in
both light and dark mode. Record in your report whether 42%/52% now reads as "clearly visible at a glance"
— if it's still borderline, say so explicitly rather than silently calling this task done; the controller
can decide whether to bump further or consider it good enough.

- [ ] **Step 4: Commit**

```bash
git add client/src/style.css
git commit -m "fix: increase highlight opacity further per user feedback"
```

---

### Task 9: Theme consistency audit (beyond Mermaid)

**Files:** unknown until the audit runs — likely small, scattered CSS/class fixes across `style.css` and/or
specific components.

**Interfaces:** None known yet.

Task 6 already fixes Mermaid's theme-awareness, which is the single largest confirmed contributor to
"something looks right in one theme and wrong in the other." This task covers everything else. No specific
instance is confirmed beyond Mermaid — this is a genuine audit, not a pre-diagnosed fix list.

- [ ] **Step 1: Get a working way to see both themes**

Same escalation path as Task 7 Step 1 — try this session's browser tooling first; if it's still not
rendering, report NEEDS_CONTEXT and ask the user for side-by-side light/dark screenshots of: a full chapter
(description, definitions, formulas, examples, key takeaways, mistake/tip/exam boxes), the Concepts tab, and
the Revision tab.

- [ ] **Step 2: Compare systematically**

For each surface, toggle between light and dark (the theme toggle in the app UI, or `theme.toggle()` via
the Pinia store in devtools) and look specifically for: text that's hard to read in one mode, a background/
border color that looks "off" in one mode, or any element that clearly wasn't given a `dark:` variant (per
this plan's global constraint that every visual rule needs one). List every concrete instance found, with a
file:line reference for its CSS/class.

- [ ] **Step 3: Fix each confirmed instance**

For each item found in Step 2, make the smallest correct fix (usually: add the missing `dark:` variant, or
adjust an existing one's value) and note it in your report with a before/after.

- [ ] **Step 4: Verify**

Re-view every fixed surface in both themes after the fix.

- [ ] **Step 5: Commit**

```bash
git add <files changed>
git commit -m "fix: theme consistency issues found in Study Notes light/dark audit"
```

(If Step 2 finds nothing beyond what Task 6 already fixed, report that explicitly — "audit found no
additional instances beyond Mermaid" is a valid, complete outcome, not a failure to find something.)

---

### Task 10: Final verification against the round 2 spec's testing plan

**Files:** none created — verification only, plus any last cleanup it turns up.

**Interfaces:** none.

- [ ] **Step 1: Confirm dev server + rendering access**

Same as Tasks 7/9 — use working browser tooling, or coordinate with the user for screenshots if it's still
broken.

- [ ] **Step 2: Run through the spec's testing checklist**

From `docs/superpowers/specs/2026-08-10-study-notes-round-2-polish-design.md`'s Testing plan section,
confirm each of the 9 items:
1. Tab labels read "Notes" and "Revision"; no other tab label changed.
2. "Full lecture summary" box is gone; chapter list is the first thing on the tab.
3. Zero `ChartBarIcon`/`CodeBracketIcon` elements remain in the chapter body:
   ```bash
   grep -c "ChartBarIcon\|CodeBracketIcon" client/src/pages/StudyPackagePage.vue
   ```
   Expected: `0`.
4. The Turing-machine package's diagram (or any diagram with an unquoted `|` in a node label) renders as an
   actual SVG, not raw text. Use the exact package from this plan's Task 4 investigation
   (`Study.studypackages` `_id: 6a791af734b18c09e18e7966`, chapter "Introduction to the Turing Machine
   Model") if a database connection is available, or any package with a similar diagram.
5. The Mermaid fallback box (trigger with a still-genuinely-broken diagram, e.g. deliberately mismatched
   brackets) is legible and properly styled in both themes.
6. A callout fence containing a numbered list renders as a real `<ol>`, not `<br>`-joined text.
7. No unexpected sidebar/content gap; sidebar stays visible while scrolling, at both `lg:` and `xl:`
   breakpoints.
8. Highlight spans are clearly visible at a glance in both themes (per Task 8's finding — note whether
   further tuning is still needed).
9. Side-by-side light/dark pass across the chapter body confirms no remaining inconsistency beyond what
   Task 9 already found/fixed.

- [ ] **Step 3: Regression check**

Confirm round 1's fixes are still intact and undisturbed by this round's changes:
```bash
grep -c "stripLeadingOrdinal\|normalizeTextArtifacts\|toRenderableString" client/src/composables/useMarkdown.js client/src/composables/useLatex.js
```
Expected: non-zero counts in both files (these round 1 additions weren't touched by round 2's tasks, this
just confirms nothing accidentally reverted them).

- [ ] **Step 4: Report**

Write a concise summary: what was verified working, what (if anything) from items 1-9 above still has an
open issue, and what Task 7/9's investigations actually found (root cause, not just "fixed").

---

## Self-review notes (completed while writing this plan)

- **Spec coverage:** every numbered item in the round 2 spec has a task — items 1/2/3 → Tasks 1/2/3
  (exact matches), item 4 (Mermaid parse) → Task 4, item 5 (Mermaid fallback dark styling) → Task 6 (folded
  in alongside the theme-awareness fix, since both touch the same two files and the theme-awareness fix
  supersedes the narrower "just fix the fallback box" framing from the spec), item 6 (callout lists) → Task
  5, item 7 (layout gap) → Task 7, item 8 (highlight) → Task 8, item 9 (theme audit) → Task 9. Task 10 covers
  the spec's Testing plan section directly.
- **Deviation from the spec worth flagging explicitly:** the spec listed item 5 (Mermaid fallback dark
  styling) as its own investigation-needed item. While writing this plan, reading `useMermaid.js` revealed
  a bigger, fully-diagnosable root cause — Mermaid has never been theme-aware at all, only ever rendering in
  a fixed light theme — which subsumes item 5 and materially reduces item 9's likely scope. Task 6 is
  therefore fully specified (not an investigation task) even though the spec anticipated needing to
  investigate it live first.
- **Placeholder scan:** Tasks 1-6, 8 have complete code in every step. Tasks 7 and 9 are genuinely
  investigation-first (root cause not yet confirmed, per the spec's own dependency note) — their steps
  specify a concrete protocol (what to check, in what order, exact escalation path if browser tooling
  fails) rather than a vague "fix it," which is the documented exception the spec itself calls out, not an
  oversight.
- **Type consistency:** `renderMermaidToSvg(code, isDark)`'s two-argument signature (Task 6) is introduced
  and its only caller (`MermaidDiagram.vue`) is updated in the same task — no stale one-argument call sites
  left elsewhere (confirmed via this session's earlier grep: `MermaidDiagram.vue` is the only caller).
  `quoteUnsafeNodeLabels` (Task 4) is called by name exactly as defined, no signature drift into Task 6's
  edit of the same file (Task 6's replacement block preserves the `quoteUnsafeNodeLabels(code.trim())` call
  unchanged).
