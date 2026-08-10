# Study Notes Round 3 Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix a real "textCopied" CSS bug (code-block header/copy-button had zero CSS defined), and apply
the user's confirmed round-3 feedback: monospace styling for dense worked-example step notation, visual
consistency for the Common Mistakes list, distinct (non-heading-like) Key Idea styling, brighter chapter
body text in dark mode, and removing two entire pieces of UI (the easy/advanced-explanation/analogy fields,
and the "On this page" TOC rail) per explicit user decision.

**Architecture:** Four independent tasks. Task 1 (CSS-only) and Task 2 (one component + CSS) touch no
shared code. Task 3 and Task 4 both touch `StudyPackagePage.vue`'s chapter body — Task 4 (the larger
structural removal) runs first so Task 3's smaller template edits operate against the already-simplified
file, avoiding any "find text doesn't match" risk between them.

**Tech Stack:** Vue 3 (`<script setup>`), Tailwind CSS v4 (`client/src/style.css`).

## Global Constraints

- No AI generation, prompt, schema, or `StudyPackage` Mongoose model changes.
- No new npm dependencies, no new build tooling.
- Every new/changed visual rule needs a `dark:`/`.dark` variant, UNLESS the element is intentionally
  always-dark regardless of app theme (the code-block panel in Task 1 — matching the existing, established
  precedent of `CodeExample.vue`'s always-dark code panel and `GenerationExperience.vue`'s documented
  "stays dark regardless of theme" convention).
- Confirmed with user: easy_explanation/advanced_explanation/real_world_analogy are removed from display
  entirely (not just de-emphasized) — this was an explicit choice, not a default assumption.
- Confirmed with user: the "On this page" TOC rail is removed entirely — this reverses a decision from an
  earlier redesign pass; do not re-add it or preserve it as a hidden/disabled feature.
- i18n keys for removed fields (`studyPackage.chapter.easyExplanation`/`advancedExplanation`/
  `realWorldAnalogy`, `studyPackage.chapter.onThisPage`/`formulasLabel`) are left in `en.js` unused, matching
  this project's established precedent (round 2 left `fullSummaryTitle` unused rather than editing that
  file again for a dead-key removal) — do not touch `en.js` in this plan.

---

### Task 1: Fix the code-block header / copy-button styling (the "textCopied" bug)

**Files:**
- Modify: `client/src/style.css`

**Interfaces:** None — pure CSS addition, no new classes consumed elsewhere yet exist to conflict with.

**Root cause (confirmed via grep — zero matches for these three class names anywhere in style.css before
this task):** `useMarkdown.js`'s `renderMarkdown()` emits fenced code blocks as
`<div class="code-block"><div class="code-block-header"><span>LANG</span><button class="code-copy-btn">
Copy</button></div><pre><code class="hljs">...</code></pre></div>` — but `.code-block`,
`.code-block-header`, and `.code-copy-btn` have **no CSS rules at all**. The header renders as
completely unstyled inline text with zero spacing, so the language label and button label run together
visually (e.g. "text" + "Copied" reads as "textCopied") with no button chrome, no background, no
separation.

- [ ] **Step 1: Add the CSS**

Add this new block to `client/src/style.css`, near `.code-ex-btn`/`.complexity-badge` (the existing
`CodeExample.vue`-specific dark code-panel styles, so the two related code-panel systems sit near each
other in the file):

```css
/* Fenced code blocks (```lang ... ``` in AI-generated Markdown, rendered by useMarkdown.js's
   renderMarkdown()) — a dark panel with a header row (language label + copy button) above the
   highlighted code. Previously had ZERO CSS defined for any of these three classes — the header
   rendered as plain unstyled/unspaced text, the language label and copy button's text running
   together with no visual separation at all. Always-dark regardless of the app's light/dark theme,
   matching CodeExample.vue's own dark code panel and this codebase's established "a code block stays
   dark regardless of page theme" convention — no .dark variant needed. */
.code-block { border-radius: 0.85rem; overflow: hidden; margin: 0.9em 0; background: #282c34; }
.code-block-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.5em 0.9em;
  background: rgba(255, 255, 255, 0.04);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  font-family: var(--font-mono);
  font-size: 0.72rem;
  color: rgb(148 163 184);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.code-block pre { margin: 0; overflow-x: auto; padding: 1em 1.1em; }
.code-block pre code.hljs { background: transparent; padding: 0; }
.code-copy-btn {
  font-family: var(--font-body);
  font-size: 0.72rem;
  font-weight: 600;
  text-transform: none;
  letter-spacing: normal;
  color: rgb(203 213 225);
  background: rgba(255, 255, 255, 0.08);
  padding: 0.3em 0.7em;
  border-radius: 999px;
  transition: background 0.15s ease, color 0.15s ease;
}
.code-copy-btn:hover { background: rgba(255, 255, 255, 0.16); color: white; }
```

(`.code-block pre code.hljs { background: transparent; padding: 0; }` is needed because the imported
`highlight.js/styles/atom-one-dark.css` theme sets its own background/padding directly on `code.hljs`,
which would otherwise create a visible seam/double-background between the header and the code area now
that `.code-block` itself owns the panel background.)

- [ ] **Step 2: Verify**

```bash
grep -n "^\.code-block\b\|^\.code-block-header\|^\.code-copy-btn\|^\.code-block pre" client/src/style.css
```
Expected: all four selectors present.

```bash
node -e "
const fs = require('fs');
const css = fs.readFileSync('client/src/style.css', 'utf8');
const open = (css.match(/\{/g) || []).length;
const close = (css.match(/\}/g) || []).length;
console.log(open === close ? 'PASS balanced braces' : 'FAIL: ' + open + ' vs ' + close);
"
```

- [ ] **Step 3: Commit**

```bash
git add client/src/style.css
git commit -m "fix: style the previously-unstyled code-block header and copy button"
```

---

### Task 2: Monospace styling for numbered-step notation text

**Files:**
- Modify: `client/src/components/NumberedSteps.vue`
- Modify: `client/src/style.css`

**Interfaces:** None new — adds a class to an existing element, adds one CSS rule for it.

**Context:** `algorithms_or_processes[]` items are frequently dense transition/notation text (e.g.
`(q_even, [1]0110) → (q_odd, 1[0]110)`) — a proportional font makes this harder to visually track than a
monospace one, which keeps symbols/brackets aligned.

- [ ] **Step 1: Add a class to the step text span**

Find (current `client/src/components/NumberedSteps.vue`):
```vue
<template>
  <ol v-if="steps?.length" class="numbered-steps rich-content-block">
    <li v-for="(s, i) in steps" :key="i" class="numbered-steps-item">
      <span class="numbered-steps-badge">{{ i + 1 }}</span>
      <span v-html="renderLatexText(stripLeadingOrdinal(s))"></span>
    </li>
  </ol>
</template>
```
Replace with:
```vue
<template>
  <ol v-if="steps?.length" class="numbered-steps rich-content-block">
    <li v-for="(s, i) in steps" :key="i" class="numbered-steps-item">
      <span class="numbered-steps-badge">{{ i + 1 }}</span>
      <span class="numbered-steps-text" v-html="renderLatexText(stripLeadingOrdinal(s))"></span>
    </li>
  </ol>
</template>
```
(Only the `class="numbered-steps-text"` addition on the second `<span>` — nothing else in this file
changes.)

- [ ] **Step 2: Add the CSS**

Find (current `client/src/style.css`):
```css
.numbered-steps-badge {
  flex-shrink: 0; width: 1.5em; height: 1.5em; border-radius: 999px;
  background: color-mix(in srgb, var(--color-primary) 10%, transparent);
  color: var(--color-primary); font-size: 0.75rem; font-weight: 700;
  display: flex; align-items: center; justify-content: center; margin-top: 0.1em;
}
```
Add immediately after it:
```css
.numbered-steps-text { font-family: var(--font-mono); font-size: 0.9em; }
```

- [ ] **Step 3: Verify**

```bash
grep -n "numbered-steps-text" client/src/components/NumberedSteps.vue client/src/style.css
```
Expected: one match in each file.

- [ ] **Step 4: Commit**

```bash
git add client/src/components/NumberedSteps.vue client/src/style.css
git commit -m "feat: use monospace styling for dense worked-example step notation"
```

---

### Task 3: Remove Common Mistakes bullets, restyle Key Idea, brighten description text

**Files:**
- Modify: `client/src/pages/StudyPackagePage.vue`
- Modify: `client/src/style.css`

**Interfaces:** New CSS class `.key-idea` (no JS interface — pure template class + CSS rule).

**Run this task's Step 1 AFTER Task 4 (the ChapterToc/explanation-fields removal) is committed** — Task 4
removes template lines directly adjacent to the ones this task edits, and this task's "Find" blocks are
written against the POST-Task-4 file state. If you're executing tasks in plan order, Task 4 comes first in
this document's numbering for exactly this reason — read Task 4 in full before starting this one if you
haven't already.

- [ ] **Step 1: Re-verify current content, then make three small template edits**

First, confirm Task 4 has already run (its removal of the `ChapterField`/`ChapterToc` lines must be done):
```bash
grep -c "ChapterField\|ChapterToc" client/src/pages/StudyPackagePage.vue
```
Expected: `0`. If this is not `0`, STOP — Task 4 hasn't been completed yet; do not proceed with this task
out of order.

Then read the current chapter body template (`client/src/pages/StudyPackagePage.vue`, the section between
`<ChapterHeader` and `<InfoCard v-if="c.exam_tip"`) to confirm the exact current text before each edit below
— Task 4's removal may have shifted surrounding whitespace slightly from what's shown here.

**Edit A — Key Idea:**
Find:
```html
                        <p v-if="c.key_idea" class="text-base font-semibold text-slate-900 dark:text-white mb-4 leading-relaxed rich-content-block" v-html="renderLatexText(c.key_idea)"></p>
```
Replace with:
```html
                        <p v-if="c.key_idea" class="key-idea rich-content-block" v-html="renderLatexText(c.key_idea)"></p>
```

**Edit B — brighten description text:**
Find:
```html
                        <div class="rich-content-block text-base text-slate-700 dark:text-slate-200 mb-4" v-html="renderMarkdown(c.description)" @click="onCodeBlockClick"></div>
```
Replace with:
```html
                        <div class="rich-content-block text-base text-slate-700 dark:text-slate-100 mb-4" v-html="renderMarkdown(c.description)" @click="onCodeBlockClick"></div>
```
(`dark:text-slate-200` → `dark:text-slate-100` — one step brighter. Light-mode `text-slate-700` is
unchanged; this is a dark-mode-only adjustment.)

**Edit C — remove Common Mistakes bullets:**
Find:
```html
                        <InfoCard v-if="c.common_mistakes?.length" variant="mistake" :title="t('studyPackage.chapter.commonMistakes')" class="mb-3 mt-3">
                          <ul class="list-disc list-inside space-y-1">
                            <li v-for="x in c.common_mistakes" :key="x" v-html="renderLatexText(x)"></li>
                          </ul>
                        </InfoCard>
```
Replace with:
```html
                        <InfoCard v-if="c.common_mistakes?.length" variant="mistake" :title="t('studyPackage.chapter.commonMistakes')" class="mb-3 mt-3">
                          <ul class="list-none space-y-1">
                            <li v-for="x in c.common_mistakes" :key="x" v-html="renderLatexText(x)"></li>
                          </ul>
                        </InfoCard>
```
(`list-disc list-inside` → `list-none` — matches the plain-paragraph look of the "Remember This"/"Exam
Tip" boxes directly below it, per the user's explicit request for visual consistency between these three
callouts.)

- [ ] **Step 2: Add the `.key-idea` CSS**

Add to `client/src/style.css`, near `.chapter-title` (both are chapter-header-area typography rules):
```css
/* Key idea — the chapter's one-sentence "remember this" statement. Previously styled almost identically
   to a heading (font-semibold, near-black/white), which made it read as a subheading rather than what it
   actually is. Italic + primary accent color distinguishes it as an editorial emphasis statement, not a
   section title — the same "difference by type, not just color" principle already used elsewhere in this
   content system. */
.key-idea { font-style: italic; font-weight: 600; color: var(--color-primary); margin-bottom: 1em; line-height: 1.75; }
.dark .key-idea { color: #a5b4fc; }
```

- [ ] **Step 3: Verify**

```bash
grep -n "key-idea\|list-none space-y-1\|dark:text-slate-100" client/src/pages/StudyPackagePage.vue client/src/style.css
```
Expected: `.key-idea` class present in both files; `list-none space-y-1` present in StudyPackagePage.vue
(exactly once, on the common_mistakes list); `dark:text-slate-100` present on the description div.

```bash
node -e "
const fs = require('fs');
const css = fs.readFileSync('client/src/style.css', 'utf8');
const open = (css.match(/\{/g) || []).length;
const close = (css.match(/\}/g) || []).length;
console.log(open === close ? 'PASS balanced braces' : 'FAIL: ' + open + ' vs ' + close);
"
```

- [ ] **Step 4: Commit**

```bash
git add client/src/pages/StudyPackagePage.vue client/src/style.css
git commit -m "fix: distinguish Key Idea from a heading, brighten description text, unify Common Mistakes styling"
```

---

### Task 4: Remove explanation fields and the "On this page" TOC rail entirely

**Files:**
- Modify: `client/src/pages/StudyPackagePage.vue`
- Delete: `client/src/components/ChapterField.vue`
- Delete: `client/src/components/ChapterToc.vue`
- Delete: `client/src/composables/useScrollSpy.js`

**Interfaces:** Removes `ChapterField`/`ChapterToc` from the chapter-body render tree entirely — no other
file consumes either component (confirmed by the controller via grep before this task was written), so
their deletion is safe.

**Run this task BEFORE Task 3** — Task 3's edits are written against this task's post-removal file state.

**Confirmed with user (do not re-litigate):** `easy_explanation`/`advanced_explanation`/
`real_world_analogy` are removed from display entirely, not de-emphasized. The "On this page" rail is
removed entirely, not hidden/disabled. Both are deliberate reversals of earlier design decisions.

- [ ] **Step 1: Remove the three `ChapterField` calls and the `ChapterToc` usage, unwrap the two-column layout**

Read the current file first (`client/src/pages/StudyPackagePage.vue`, around the chapter body template —
search for `xl:flex xl:items-start xl:gap-10`) to confirm the exact current content before editing; the
line numbers below are current as of this plan's writing but may have shifted slightly from earlier tasks
in this same session.

Find:
```html
                    <div class="xl:flex xl:items-start xl:gap-10">
                      <div class="chapter-reading-column">
                        <ChapterHeader :index="pkg.summary.indexOf(c)" :title="c.topic_title" />

                        <p v-if="c.key_idea" class="text-base font-semibold text-slate-900 dark:text-white mb-4 leading-relaxed rich-content-block" v-html="renderLatexText(c.key_idea)"></p>

                        <div class="rich-content-block text-base text-slate-700 dark:text-slate-200 mb-4" v-html="renderMarkdown(c.description, { idPrefix: `chapter-${pkg.summary.indexOf(c)}-` })" @click="onCodeBlockClick"></div>

                        <ChapterField :label="t('studyPackage.chapter.easyExplanation')" :text="c.easy_explanation" />
                        <ChapterField :label="t('studyPackage.chapter.advancedExplanation')" :text="c.advanced_explanation" />
                        <ChapterField :label="t('studyPackage.chapter.realWorldAnalogy')" :text="c.real_world_analogy" variant="analogy" />

                        <div v-if="c.formulas?.length" :id="`chapter-${pkg.summary.indexOf(c)}-formulas`" class="flex flex-col gap-1 mb-4">
```
Replace with:
```html
                    <div class="chapter-reading-column">
                        <ChapterHeader :index="pkg.summary.indexOf(c)" :title="c.topic_title" />

                        <p v-if="c.key_idea" class="text-base font-semibold text-slate-900 dark:text-white mb-4 leading-relaxed rich-content-block" v-html="renderLatexText(c.key_idea)"></p>

                        <div class="rich-content-block text-base text-slate-700 dark:text-slate-200 mb-4" v-html="renderMarkdown(c.description)" @click="onCodeBlockClick"></div>

                        <div v-if="c.formulas?.length" class="flex flex-col gap-1 mb-4">
```
(Note: this task deliberately leaves the `key_idea`/description classes and the `formulas` div's `:id`
removal exactly as shown above — Task 3 changes the `key_idea`/description classes further, and this
task's own removal of the `:id` attribute on the formulas div is covered below in Step 2, not here — don't
try to combine them in this step; keep this step to exactly what's shown.)

- [ ] **Step 2: Remove the remaining dead `:id` attributes and the `ChapterToc` usage**

Find:
```html
                        <KeyTakeaways :id="`chapter-${pkg.summary.indexOf(c)}-key-takeaways`" :points="c.key_points" />

                        <InfoCard v-if="c.common_mistakes?.length" :id="`chapter-${pkg.summary.indexOf(c)}-common-mistakes`" variant="mistake" :title="t('studyPackage.chapter.commonMistakes')" class="mb-3 mt-3">
```
Replace with:
```html
                        <KeyTakeaways :points="c.key_points" />

                        <InfoCard v-if="c.common_mistakes?.length" variant="mistake" :title="t('studyPackage.chapter.commonMistakes')" class="mb-3 mt-3">
```

Find:
```html
                        <InfoCard v-if="c.exam_tip" variant="exam" :title="t('studyPackage.chapter.examTip')">
                          <p v-html="renderLatexText(c.exam_tip)"></p>
                        </InfoCard>
                      </div>

                      <ChapterToc class="hidden xl:block xl:w-48 shrink-0" :sections="chapterTocSections(c, pkg.summary.indexOf(c))" />
                    </div>
                  </div>
```
Replace with:
```html
                        <InfoCard v-if="c.exam_tip" variant="exam" :title="t('studyPackage.chapter.examTip')">
                          <p v-html="renderLatexText(c.exam_tip)"></p>
                        </InfoCard>
                    </div>
                  </div>
```
(The formulas `:id` was already handled implicitly by Step 1's replacement text above, which shows the
`formulas` div without an `:id` attribute — verify this landed correctly in Step 4 below.)

- [ ] **Step 3: Remove the `chapterTocSections` function and the now-unused imports**

Find:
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
Delete this entire function (find its exact current location — search for `function chapterTocSections` —
and remove it along with its preceding comment block).

Find the import block and remove `ChapterField` and `ChapterToc`:
```js
import ChapterHeader from "../components/ChapterHeader.vue";
import ChapterField from "../components/ChapterField.vue";
import FormulaBlock from "../components/FormulaBlock.vue";
import ExampleBlock from "../components/ExampleBlock.vue";
import NumberedSteps from "../components/NumberedSteps.vue";
import KeyTakeaways from "../components/KeyTakeaways.vue";
import ChapterToc from "../components/ChapterToc.vue";
```
Replace with:
```js
import ChapterHeader from "../components/ChapterHeader.vue";
import FormulaBlock from "../components/FormulaBlock.vue";
import ExampleBlock from "../components/ExampleBlock.vue";
import NumberedSteps from "../components/NumberedSteps.vue";
import KeyTakeaways from "../components/KeyTakeaways.vue";
```

Find the `useMarkdown.js` import and remove `extractHeadingSections` (only `chapterTocSections`, now
deleted, used it):
```js
import { renderMarkdown, extractHeadingSections } from "../composables/useMarkdown.js";
```
Replace with:
```js
import { renderMarkdown } from "../composables/useMarkdown.js";
```
(If the current import line has a different exact set of named imports alongside these two — e.g. more
functions added by an earlier task in this session — keep every other name exactly as-is, only remove
`extractHeadingSections`.)

- [ ] **Step 4: Verify the template and script changes**

```bash
grep -c "ChapterField\|ChapterToc\|chapterTocSections\|extractHeadingSections\|idPrefix" client/src/pages/StudyPackagePage.vue
```
Expected: `0`.

```bash
grep -n "xl:flex xl:items-start xl:gap-10" client/src/pages/StudyPackagePage.vue
```
Expected: no matches (the two-column wrapper is gone).

```bash
node -e "
const { parse } = require('@vue/compiler-sfc');
const fs = require('fs');
const src = fs.readFileSync('client/src/pages/StudyPackagePage.vue', 'utf8');
const { errors } = parse(src, { filename: 'StudyPackagePage.vue' });
console.log(errors.length ? 'FAIL: ' + JSON.stringify(errors.map(e => e.message)) : 'PASS no parse errors');
"
```
(Run this from `client/` — `cd client && node -e "..."` — since `@vue/compiler-sfc` is installed there, not
at the repo root.)
Expected: `PASS no parse errors`. **Do not proceed to commit if this fails** — carefully re-check that
every opening tag removed in Steps 1-2 has its matching closing tag also correctly removed/preserved (the
`</div>` count is easy to get wrong when unwrapping a nested layout).

- [ ] **Step 5: Delete the three now-fully-unused files**

Confirm no remaining references first:
```bash
grep -rln "ChapterField\|ChapterToc\|useScrollSpy" client/src --include="*.vue" --include="*.js"
```
Expected: no output (already confirmed `0` in Step 4 for `StudyPackagePage.vue`; this checks the whole
`client/src` tree in case any other file references them — if anything unexpected shows up, STOP and
report NEEDS_CONTEXT rather than deleting a file something still needs).

```bash
git rm client/src/components/ChapterField.vue client/src/components/ChapterToc.vue client/src/composables/useScrollSpy.js
```

- [ ] **Step 6: Commit**

```bash
git add client/src/pages/StudyPackagePage.vue
git commit -m "feat: remove explanation fields and the on-this-page TOC rail entirely"
```

(The `git rm` in Step 5 stages the deletions; this commit includes both the modified `StudyPackagePage.vue`
and the three deleted files together, since they're one coherent removal.)

---

## Self-review notes (completed while writing this plan)

- **Spec coverage:** all 7 confirmed items from the user's round-3 feedback map to a task: the
  "textCopied" CSS bug → Task 1; numbered-steps monospace → Task 2; Common Mistakes bullets, Key Idea
  distinct styling, brighter description text → Task 3 (three small edits grouped since they're all
  small template/CSS tweaks in the same file region); removing explanation fields and the TOC rail →
  Task 4. The "more bold/highlighting in generated text" item is explicitly out of scope (AI-generation
  content-density question, already communicated to the user) and correctly has no task.
- **Task ordering dependency called out explicitly, twice** (in both Task 3's and Task 4's headers) —
  Task 4 must run first since it removes/restructures the exact region Task 3's smaller edits target.
  This is the same category of risk that caused extra rework in this session's round 1 (stale "Find" text
  against a file state that had already moved on) — flagging it up front here specifically to avoid
  repeating that.
- **Placeholder scan:** every step has literal code or an exact command with expected output. No
  "handle appropriately" language.
- **Type consistency:** `NumberedSteps.vue`'s new `numbered-steps-text` class (Task 2) doesn't collide
  with anything Task 3/4 touch (different file/component). The `.key-idea` class (Task 3) and the
  `dark:text-slate-100` change (Task 3) are both scoped to the `key_idea`/description elements Task 4's
  Step 1 leaves untouched in its own replacement text (Task 4 explicitly preserves the pre-Task-3 class
  names on those two elements, since restyling them is Task 3's job, not Task 4's) — confirmed no
  overlap/conflict between what each task changes on the same lines.
