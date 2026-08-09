# Study Notes Reading Experience — Architecture Redesign

**Status:** Draft v2 — awaiting user review (revised after user rejected v1's restraint on
cards/icons/callouts and reported concrete rendering bugs; see **Revision history**)
**Date:** 2026-08-09
**Scope:** Frontend-only redesign of the **Summary tab** chapter reading experience on
`client/src/pages/StudyPackagePage.vue` (the chapter body: description, definitions, explanations,
formulas, examples, images, tables, code, callouts, key takeaways) plus its supporting composables/CSS.
No AI generation, prompt, schema, or Mongoose model changes — nothing here changes what data is generated,
only how the existing `summary[]` chapter data is presented.

**Stack correction:** this is a Vue 3 SPA, not React — there is no `react-markdown`. The equivalent
rendering layer is hand-rolled: `client/src/composables/useMarkdown.js` (block-level: headings, lists,
tables, code fences, callout fences) and `useLatex.js` (inline formatting + KaTeX), both feeding `v-html`.
That's where every rendering-bug root cause below was actually found.

## Revision history

- **v1** (this document's original draft) proposed keeping the existing `InfoCard`-based callout boxes and
  icons for `common_mistakes`/`memory_trick`/`exam_tip` largely as-is, judging that part of the prior
  redesign pass "already correct." The user rejected this: by their bar, a bordered + shadowed + tinted box
  is still a card, even a restrained one. **v2** replaces boxed callouts with a lighter left-accent
  "editorial marker" treatment (§4 below) and removes decorative icons from chapter content. v2 also adds
  root-cause fixes for three concrete rendering bugs (duplicated ordered-list numbers, literal `\n`
  artifacts, `[object Object]`) that weren't in scope for v1.

## Goal

The Study Notes reading experience should feel like a professionally designed digital textbook / study
platform, not "AI-generated text with some styling." A student should be able to comfortably read, scan,
and revise from it during a long study session. This is the third redesign pass on this surface (see
`docs/STUDY_NOTES_SPEC.md` and `docs/STUDY_NOTES_REDESIGN_SPEC.md`) — the first two fixed the *content*
(deterministic structure detection, callout system, color remap) and the *typographic rules* within a
single element (`.rich-content-block`), but left the **container/width architecture** unaddressed, which is
this pass's actual target.

## Non-goals

- No AI generation, prompt, schema, or `StudyPackage` model changes — this is a rendering-only pass.
- **Concepts and Notes tabs are explicitly out of scope** (user decision) — they keep their current
  layout/cards. Only Summary-tab building blocks that both tabs happen to reuse (e.g. `InfoCard`,
  `renderLatexText`) are touched, and only in ways that don't change those tabs' visual output.
- **No original-source-document viewer pane** (the "Studley.ai-style split view" reference). This would
  require persisting uploaded files after processing — which the codebase does not currently do for any
  upload type (see root `CLAUDE.md`'s ADR-0002 note: uploads are processed in memory only, never touch
  disk, except avatars) — plus a real PDF/DOCX page viewer. That's a backend storage decision + a
  significant new component, not a rendering change. Tracked as a separate future project (see
  **Follow-ups** below), not built here.
- No changes to `CodeExample.vue`'s run/copy/edit *behavior*, Mermaid diagram generation, or the deferred
  ASSESSMENT pipeline.
- No new Vitest coverage — `client/` has no test suite (per `client/CLAUDE.md`); verification here is
  manual browser testing (see **Testing plan**).

## Root causes (confirmed by reading the code before designing this)

1. **Only one element in the chapter body is width-clamped; everything around it is not.**
   `.rich-content-block { max-width: 124ch }` (`style.css:362`) wraps `c.description`'s rendered markdown,
   but `chapter-subfield` (easy/advanced explanation, analogy), `.formula-card`, the `images[]` figure grid,
   the `examples[]` box, and the `key_points` list all render directly in the flex column with **no width
   cap at all** — on a `max-w-[1920px]` shell with a 56-unit sidebar, that column is 1100–1650px wide
   depending on viewport. The result is a ragged, inconsistent right edge: prose stops around 992px while
   everything next to it stretches to 1600px+. Widening 70ch→124ch (the user's own prior experiment)
   couldn't fix this, because the inconsistency — not the specific number — was always the actual defect.
2. **124ch itself was the wrong correction.** `docs/STUDY_NOTES_SPEC.md §6` already documents the correct
   answer — `max-width: ~75ch` for running prose — before a later change widened it trying to "use the
   space." That was pulling the wrong lever: the fix for unused space is a deliberate layout decision (see
   below), not a wider prose measure.
3. **The `examples[]` field bypasses the established callout system.** It's hand-rolled as
   `bg-primary/5 rounded-lg px-4 py-3` inline in `StudyPackagePage.vue` (line 228) instead of using
   `.callout-example` / `InfoCard`, the pattern every other boxed field in the chapter already uses —
   an inconsistency the redesign should close, not carry forward.
4. **`key_points[]` (the chapter's "key takeaways") has no dedicated visual identity** — it renders as a
   plain `<ul>` indistinguishable from `algorithms_or_processes` or any other list, despite being the single
   most exam-critical list in the chapter.
5. **The highlight system's weakness is signal dilution, not a CSS defect.** `**bold**` already renders in
   `--color-primary` (correctly, per `STUDY_NOTES_SPEC.md §7` — primary carries "most editorial emphasis").
   `==highlight==` (`mark.hl`) *also* uses a primary-tinted background. By the time a reader reaches a
   highlighted phrase they've already seen primary-indigo on headings, bold terms, links, the chapter dot,
   the active tab, and formula labels — one more faint indigo tint doesn't read as a distinct signal, just
   "more of the same color."
6. **`StudyPackagePage.vue` is 925 lines with the entire chapter body inlined in one template.** There is no
   component boundary between content types — "definition," "explanation," "formula," "key takeaway" exist
   only as class-name conventions inside one large template, which is exactly why they drift out of
   coherence between redesign passes (this is pass #3 on the same surface).
7. **The chapter title renders at `text-lg` (18px)** — barely larger than body text — which is a real
   contributor to "doesn't feel like chapters," independent of the width problem.

## Rendering bugs — confirmed root causes & fixes

Investigated directly in code (not guessed) before designing the fix, per the user's requirement to find
the actual cause rather than hide a symptom.

### A) Duplicated ordered-list numbers ("1. 1. First item")

**Root cause, confirmed:** `chapter.algorithms_or_processes` (a plain `string[]` — schema.js only says
`"String (Step-by-step sequential breakdowns)"`, with no instruction against a leading ordinal) is rendered
at `StudyPackagePage.vue:216-217` as:
```html
<ul class="list-decimal list-inside ...">
  <li v-for="x in c.algorithms_or_processes" v-html="renderLatexText(x)"></li>
</ul>
```
Because these are literally "step-by-step" instructions, the model naturally writes each item as `"1.
Compare target against the root..."`, `"2. Since target < root, move left..."`. `list-decimal` then adds a
**second**, browser-generated `1.`/`2.` in front of that — hence `1. 1. Compare target...`. This is a real
architecture defect (content-level numbering colliding with CSS-level numbering), not a CSS bug alone — the
`STUDY_NOTES_SPEC.md`-documented Notes tab (`processes_or_steps`) already hit the identical bug once and
was patched with `list-none` + a manual badge (`StudyPackagePage.vue:335-348`), but nothing strips the
*item text's own* leading ordinal, so if that array's strings ever start with "1. " too, the manual badge
and the text's own number would both show (a second, harder-to-notice case of the same defect: `[1] 1.
step text`).

**Fix:** one shared utility, `stripLeadingOrdinal(text)` (new, in `useMarkdown.js`), strips a leading
`^\d+[.)]\s+` (or `^-\s+`/`^\*\s+`) from list-item text **before** it reaches any `<li>` — applied at every
call site that renders an array of strings into a list (`algorithms_or_processes`, `key_points`,
`common_mistakes`, `examples`, and the Notes-tab lists this same class of content could theoretically hit).
This fixes the actual text going into the DOM, not just the visual marker — satisfies "don't just hide one
number visually."

### B) Literal `\n` / `/n` visible in rendered text

**Root cause, confirmed:** `useLatex.js`'s newline-to-`<br>` conversion (`renderLatexText`,
`renderBlock`'s paragraph flush in `useMarkdown.js`) only matches a **real** newline character
(`/\n/g` in a JS regex matches the U+000A codepoint). If a string instead contains the **literal two-character
sequence** backslash+`n` — which happens when a value is escaped twice somewhere upstream (e.g. `\n` inside
a JSON string gets escaped again to `\\n`, which `JSON.parse` then decodes back to the literal two
characters `\`+`n` instead of a real newline) — that sequence matches nothing in the current pipeline and
is HTML-escaped and displayed as visible `\n`. The `LATEX_RULES` doc already documents this exact class of
bug for LaTeX backslashes ("under-escaping is the #1 cause of broken formulas") — this is the same failure
mode, just for plain newlines instead of LaTeX macros.
**True fix would be upstream** (wherever the double-escaping happens — most likely the JSON repair/chunk-
synthesis reassembly path) — out of scope here per the "no AI generation/pipeline changes" boundary. **What
IS in scope and what this pass ships:** a defensive normalization pass, `normalizeTextArtifacts(text)` (new,
in `useMarkdown.js`), run **before** code/math placeholder extraction (so it never touches content already
protected inside a code fence or `$...$`/`$$...$$` span) that converts an unescaped literal `\n`/`\r\n` (and
the rarer stray `/n` variant, matched conservatively — only at whitespace/line boundaries, never mid-word,
per the user's explicit "don't blindly replace all backslashes" instruction) into a real line break. This
makes the artifact invisible to students regardless of where upstream it originates, without touching
generation code. The upstream source is flagged in this doc as a recommended follow-up investigation (see
**Follow-ups**), not fixed here.

### C) `[object Object]` / `Object object`

**Root cause, confirmed:** `useLatex.js`'s `renderInline(text)` — the shared entry point every single
`v-html="renderLatexText(x)"` / `renderMarkdown(...)` call in `StudyPackagePage.vue` goes through — does:
```js
export function renderInline(text) {
  return renderLatexSegments(String(text ?? "")) // ← blind coercion, no type guard
  ...
```
`Schema.Types.Mixed` (every `StudyPackage` content field, per `server/CLAUDE.md`) means nothing guarantees a
field that's *supposed* to be a string actually is one by the time it reaches the client — soft validation
lets a shape mismatch through rather than failing the whole chapter (by design, per "never hard-fail on one
bad field"). When that happens, `String({...})` → `"[object Object]"`, `String([{...}])` →
`"[object Object]"`, exactly matching the report.
**Fix:** `renderInline` gets a real type guard before stringifying: strings/numbers pass through as before;
an array is flattened (each primitive item stringified and joined, non-primitive items dropped); a plain
object is never stringified — it renders as empty string with a `console.warn` (dev-visible, silent in
production) instead of leaking `[object Object]` to a student. This is a rendering-layer hardening, not a
validation-pipeline change — it makes the renderer itself defensive at the last mile, which is where the
user's own instruction ("never allow raw JavaScript objects to reach visible text... create proper
serialization for structured values") points.

### D) Emojis

**Investigated, not a rendering bug:** `server/src/ai/pipeline/outputFormatter.js`'s `stripEmojis` is
already applied **recursively to every string in the entire parsed AI response** via `formatAiContent`
(called from both `jsonRepair.js` parse paths, confirmed) before a package is ever saved — and it's real
Vitest-covered (`outputFormatter.test.js`), including multi-codepoint family/skin-tone emoji and
keycap-digit sequences. New content should already arrive emoji-free. If emojis are still visible, the most
likely explanation is a package generated **before** this formatter existed (not re-processed since). No
client-side fix can retroactively clean already-stored content, but as defense-in-depth (and because the
user asked for this at the rendering layer specifically), a lightweight client-side strip using the same
character-class approach is added to `normalizeTextArtifacts` — cheap, harmless, and closes the gap for any
old unreprocessed package.

### E) Decorative icon overuse — this is real, not a false report

Confirmed: `StudyPackagePage.vue`'s chapter loop alone passes a distinct Heroicon to `InfoCard` for
`common_mistakes` (`XCircleIcon`), `memory_trick` (`SparklesIcon`), and `exam_tip`
(`ClipboardDocumentCheckIcon`), plus inline icons before `algorithms_or_processes`/`code_explained`/
`diagrams_or_tables_explained` list rows (`CodeBracketIcon`, `ChartBarIcon`). This directly contradicts a
convention already established elsewhere in the same file: `useMarkdown.js`'s `renderCallout` (the
markdown-fence callout path — `` ```definition ``, `` ```mistake ``, etc.) deliberately has **no** icon,
with a comment explicitly stating why: *"a colored left accent + an uppercase label is the whole visual
signal... rather than an icon per box."* Two callout code paths in the same feature, one with icons and one
without, is exactly the kind of internal inconsistency the user is reacting to. **Fix:** the redesigned
editorial-marker treatment (§4) drops icons from chapter-body content entirely — the accent + label
convention `renderCallout` already models correctly is the one that wins. Icons remain only on
**functional** UI chrome (disclosure carets, export/delete/copy buttons, tab-nav icons) — never in front of
educational content.

## Architecture decision

**Two-tier width system + a small content-type component layer**, composed by `StudyPackagePage.vue`
rather than inlined in it. No schema or generation changes; purely a rendering/component reorganization.

```
StudyPackagePage.vue (Summary tab)
  └─ per-chapter:
       ChapterHeader.vue        (number + title + anchor id)
       .chapter-reading-column  (shared 72ch container — description, fields, formulas, examples, callouts, key takeaways)
         ├─ RichContent / renderMarkdown output   (description — prose tier)
         ├─ ChapterField.vue × 3                  (easy/advanced_explanation, real_world_analogy — prose tier)
         ├─ FormulaBlock.vue × N                  (formulas[] — prose tier)
         ├─ NumberedSteps.vue                     (algorithms_or_processes — prose tier)
         ├─ ExampleBlock.vue × N                  (examples[] — prose tier, now via .callout-example)
         ├─ <table>/<pre>/<figure>                (diagrams_or_tables_explained, code_examples, images — column tier, wider)
         ├─ InfoCard (mistake/tip/exam)           (unchanged, prose tier)
         └─ KeyTakeaways.vue                      (key_points — prose tier, new dedicated treatment)
       ChapterToc.vue            (sticky "on this page" rail, xl: breakpoint only — new)
```

### 1. Container hierarchy / width system

- `.rich-content-block`'s prose measure reverts to **~72ch (~680px)** — the value `STUDY_NOTES_SPEC.md §6`
  already specifies — but is now applied via a **new shared wrapper, `.chapter-reading-column`**, around the
  *entire* chapter body (not just `description`). Every field that currently escapes the cap moves inside
  it.
- **Two width tiers**, not one uniform cap — this is how "different content types get different widths"
  stays a deliberate, bounded system instead of the old accidental one:
  - **Prose tier (72ch / ~680px):** paragraphs, `ChapterField` (explanations/analogy), `FormulaBlock`,
    `ExampleBlock`, `NumberedSteps`, `InfoCard` callouts, `KeyTakeaways`. Anything meant to be *read
    linearly*.
  - **Column tier (full content-column width, up to where the TOC rail starts — ~900–960px on a wide
    screen):** tables (`.rich-table-wrap`), code blocks / `CodeExample.vue`, images/diagrams
    (`diagrams_or_tables_explained`, `images[]`). These benefit from horizontal room and don't suffer from
    long line-length the way running prose does; letting them use more space is what actually answers "use
    the available desktop space intelligently" without reintroducing raggedness, because the boundary is
    still one fixed column, never viewport-edge-to-edge.
- The space reclaimed by capping prose at 72ch (instead of 124ch) becomes the **`ChapterToc.vue`** sticky
  rail — a per-chapter "On this page" nav built from the chapter's own `##`/`###` headings (already emitted
  as `.rich-heading` with anchor-able content) plus its structural fields (Definition, if a
  `` ```definition `` fence is present; Common Mistake; Formulas; Key Takeaways), with scroll-spy highlighting
  the current section. Shown only at `xl:` (≥1280px) — below that there isn't room for it alongside the
  existing 224px tab-nav + 680px column, so it's simply omitted and the column takes what's available.
- This directly replaces the "Studley.ai-style" ask within what's actually buildable now: not the original
  source document, but a live, always-in-sync outline of the *generated* notes — genuinely useful for
  "how students should scan and review," and zero backend risk.

### 2. Typography scale

All `font-display`. Applied consistently through the new components instead of ad hoc per-usage sizing.

| Role | Before | After |
|---|---|---|
| Chapter title | `text-lg` (18px) | **1.75rem / 28px, extrabold** — was barely bigger than body; this is the single biggest hierarchy fix |
| Section (`##` → `h5.rich-heading`) | 1.28em (~20.5px) | 1.25rem / 20px, bold — effectively unchanged, kept |
| Subsection (`###` → `h6.rich-heading`) | 1.08em, uppercase | unchanged — already correct |
| Body | 1rem, line-height 1.75 | unchanged — already correct |
| Secondary (`ChapterField` body) | same as body, color-muted only | 0.95rem/15px — recessed by size, not just color, so explanation fields read as clearly secondary to `description` |
| Label (field/callout labels) | 0.7rem mono uppercase | unchanged — already correct |
| Caption (figures/formula meta) | 0.8rem–0.9rem, inconsistent | standardized to 0.8rem |
| Code | 0.875em mono | unchanged |

### 3. Color & highlight fix

No new hues — still one primary accent per `STUDY_NOTES_SPEC.md §7`. `mark.hl` changes from a faint
primary-tinted background (visually indistinguishable from the ambient amount of primary-indigo already on
the page) to a **solid, higher-opacity fill with a subtle bottom-edge tint** — a "marker pen over text"
treatment, which is a different visual *dimension* than bold-as-color-only even while sharing the hue. Exact
opacity tuned during implementation against real content (target: clearly visible at a glance, still
"subtle," never approaching harsh yellow `<mark>` default).

### 3b. Callout / box de-escalation (v2 — supersedes v1's "already correct" call)

The user's bar is stricter than v1 assumed: a bordered + shadowed + tinted box is still a card, even a
restrained one. Confirmed in code: `.callout` (`style.css:222-231`) is `border-width: 1.5px` (all four
sides) + `box-shadow` + `border-radius: 0.85rem` + a tinted background — a full card, used both by
`useMarkdown.js`'s fenced callouts (`` ```definition ``/`` ```mistake ``/etc.) **and** by `InfoCard.vue`
(used for `common_mistakes`/`memory_trick`/`exam_tip` in the chapter loop). Meanwhile `.rich-quote`
(blockquote asides, `style.css:436-443`) already demonstrates the *other* pattern the user is asking for:
**left accent bar only, no full border, no shadow, no fill** — and it looks calmer for it.

**Change:** redefine `.callout`/`.callout-*` from the boxed treatment to the `.rich-quote` pattern — a
3px left accent bar in the type's color, the existing uppercase label, and body text, with **no** top/right/
bottom border, **no** shadow, and background dropped to none-or-near-none (kept only where the user's own
example calls for it — `example` gets "subtle background / indentation," everything else gets none). Icons
are removed from `InfoCard.vue`'s usage in the chapter loop (icon prop becomes optional, `undefined` by
default) — `renderCallout`'s existing "accent + label only" convention (which already had no icon, and was
already correct) is the one every callout now matches, closing the two-code-paths inconsistency found in
Bug E above.

**Scope note — flagging one deliberate boundary decision:** `.callout`/`.callout-*` is shared CSS, also
used by `InfoCard.vue` instances in the Concepts, Notes, and Learning-Path tabs (confirmed via grep) which
are otherwise out of scope for this pass. Redefining the shared CSS class necessarily lightens those boxes
too, even though their tab *layouts* (grids, card-per-concept structure) are untouched. The alternative —
a second, parallel CSS class family used only by the Summary tab — would mean two competing "callout"
systems in the codebase simultaneously, which is exactly what item 18 (§"clean up the old design") asks to
avoid. Recommendation: accept the shared-CSS restraint improvement everywhere (it's a strict calm-down, not
a layout change, and is very unlikely to read as a regression on those tabs), and call this out explicitly
so it's a deliberate choice, not a surprise. **If you'd rather those tabs stay pixel-identical, say so and
this becomes a duplicated class family instead** — noted as an open question below.

### 4. Content-type → treatment mapping

| Content type | Treatment | Change from today |
|---|---|---|
| Chapter | Number label + 28px title + timeline dot | Resize only |
| Section / Subsection | `##`/`###` → `.rich-heading`, now also a `ChapterToc` anchor | Anchor IDs added |
| Paragraph | 72ch, line-height 1.75 | Now applies chapter-wide, not just `description` |
| Definition | Inline `` ```definition `` fence → left-accent editorial marker (no box, no icon) | **Box → accent bar** (§3b) |
| Explanation (`easy_explanation`/`advanced_explanation`) | `ChapterField.vue`, label + paragraph | Extracted from inline template, resized |
| Real-world analogy | `ChapterField.vue`, italic body | New: distinguished from the other two explanation fields by type (narrative register), not a new color/box |
| Example (`examples[]`) | `ExampleBlock.vue` → redefined `.callout-example` (subtle bg/indent only, no border box, no icon) | **Fixed inconsistency** — was hand-rolled `bg-primary/5`; box weight reduced per §3b |
| Highlight | `mark.hl` | CSS fix above |
| Formula | `FormulaBlock.vue` — **no border box** (v2 change), just label + KaTeX + secondary text, separated by spacing and an optional hairline top rule | v1 kept `.formula-card`'s full border; v2 removes it per the stricter "no giant card for every formula" bar |
| Figure/Image | Centered, `object-contain`, column tier | Width tier formalized |
| Table | `.rich-table`/`.rich-table-wrap`, column tier | Width tier formalized |
| Code | Existing dark panel / `CodeExample.vue`, column tier | Width tier formalized (dark code panel is functional chrome, not a decorative "card," and is kept) |
| Callout (mistake/tip/exam) | `InfoCard.vue`, same left-accent redefinition as Definition, **icon prop dropped** for chapter-loop usage | v1 called this "already correct"; v2 corrects that — box + icon both removed per §3b/Bug E |
| Key takeaway (`key_points[]`) | **New `KeyTakeaways.vue`** — top hairline rule, "Key Takeaways" label, check-mark markers, no box | Previously a plain, undifferentiated `<ul>` |
| `algorithms_or_processes[]` | **New `NumberedSteps.vue`** — numbered circle badges (same pattern already used in the Notes tab's `processes_or_steps`), item text run through `stripLeadingOrdinal` first | Previously plain `list-decimal` (Bug A) |

### 5. New components (all in `client/src/components/`, scoped to the Summary tab)

- `ChapterHeader.vue` — chapter number + title + anchor id. Props: `index`, `title`.
- `ChapterField.vue` — reusable labeled-paragraph block. Props: `label`, `text`, `variant` (`"default" |
  "analogy"` for the italic treatment).
- `FormulaBlock.vue` — one formula card. Props: `formula` (`{ name, formula, variables, when_to_use,
  example }`).
- `ExampleBlock.vue` — thin `.callout-example` wrapper. Props: `text`.
- `NumberedSteps.vue` — shared step-badge list. Props: `steps: string[]`. (Reusable by the Notes tab later if
  that tab is ever revisited — not wired there in this pass, per scope.)
- `KeyTakeaways.vue` — closing key-points treatment. Props: `points: string[]`.
- `ChapterToc.vue` — sticky "on this page" rail. Props: `sections: { id, label }[]`. Paired with a new small
  composable, `useScrollSpy.js` (tracks which section anchor is currently in view; same
  `IntersectionObserver`-based pattern already used by `useScrollReveal.js`, extended rather than
  duplicated).

New pure functions in `useMarkdown.js` (no new files — this is where the existing rendering pipeline lives,
per "one coherent source of truth," not a second parallel renderer):
- `stripLeadingOrdinal(text)` — Bug A fix.
- `normalizeTextArtifacts(text)` — Bug B/D fix, run first, before code/math placeholder extraction.
- Type guard added directly inside `renderInline` (`useLatex.js`) — Bug C fix, not a separate function since
  it has to run at the exact point of stringification.

Reused, not re-implemented: `InfoCard.vue` (props unchanged, `icon` becomes optional; visual result changes
via the shared CSS redefinition in §3b), `CodeExample.vue`, `RichContent.vue`, `MermaidDiagram.vue`,
`useMarkdown.js`, `useLatex.js` — extended in place, not duplicated.

### 6. Responsive behavior

- **Desktop (≥1280px, `xl:`):** tab-nav sidebar (224px) + 72ch reading column + `ChapterToc` rail (~200px).
- **Laptop (1024–1279px, `lg:`):** tab-nav sidebar + reading column; `ChapterToc` hidden (not enough room for
  all three), column takes remaining space up to its own caps.
- **Tablet (768–1023px):** existing horizontal tab-nav behavior (already in place, unchanged) + single
  reading column.
- **Mobile (<768px):** single column, full available width (already narrower than the 680px cap in most
  cases, so the cap is inert). Column-tier elements (tables/code/images) already have their own
  horizontal-scroll handling (`.rich-table-wrap`, code block `overflow-x`) which continues to apply.
- Dark mode: every new component follows the existing `dark:`/`.dark` pattern — no exceptions.

## Cleanup (item 18 — no "old design + new design + overrides")

Implementation deletes, not just adds:
- `.chapter-subfield` styling folds into `ChapterField.vue`'s own scoped/shared CSS — old class removed once
  no template references it.
- `.formula-card`'s border/shadow rules removed (replaced by the un-boxed treatment, §4).
- Any now-unused Heroicon imports in `StudyPackagePage.vue` (`XCircleIcon`, `SparklesIcon`,
  `ClipboardDocumentCheckIcon`, `CodeBracketIcon`, `ChartBarIcon` — wherever they were only used for the
  removed decorative icons) removed, not left as dead imports.
- The inline `bg-primary/5 rounded-lg` example markup (`StudyPackagePage.vue:228`) deleted in favor of
  `ExampleBlock.vue` — no leftover parallel implementation.
- One `.callout`/`.callout-*` definition in `style.css`, used by both the markdown-fence path and
  `InfoCard.vue` — confirmed already true today (no duplicate callout CSS exists yet to remove), and this
  pass keeps it that way rather than introducing a second family.

## Out of scope / follow-ups (not built in this pass)

- **Original-source-document viewer pane** (Studley.ai-style split view). Needs a backend file-persistence
  decision first (today, uploads never touch disk post-processing — see ADR-0002) plus a real PDF/DOCX page
  viewer component. Recommended as its own spec once/if file storage is prioritized.
- **Concepts and Notes tabs** — layouts untouched (grids/card structure stay as-is); they do inherit the
  lighter shared `.callout`/`InfoCard` CSS per the §3b scope note.
- **Upstream source of the literal `\n` artifact (Bug B)** — this pass makes it invisible to students via
  client-side normalization, but doesn't find *where* the double-escaping happens (most likely candidates:
  `ai/pipeline/jsonRepair.js`'s repair path, or the chunked-generation synthesis reassembly step). Worth a
  dedicated backend investigation later so the artifact stops being generated in the first place, not just
  hidden — flagging per the "find the root cause" instruction, while staying inside this pass's "no
  generation pipeline changes" boundary.

## Testing plan

No client test suite exists (`client/CLAUDE.md`), so verification is manual:

1. `npm run dev` from repo root, open a real generated Study Package if one exists in the local database;
   otherwise construct a realistic mock chapter object exercising every content type from the mapping table
   above (long multi-paragraph description with `##`/`###` headings, a `` ```definition `` fence, bold/
   highlight, an ordered and unordered list, `easy_explanation`/`advanced_explanation`/`real_world_analogy`,
   2+ formulas including one with a long expression, `algorithms_or_processes`, `examples[]`, `images[]`,
   `diagrams_or_tables_explained` with both a Markdown table and a `` ```mermaid `` diagram, `code_examples[]`
   in a non-JS language (to confirm the no-fake-Run-button rule still holds) and in JavaScript (to confirm
   the playground still runs), `common_mistakes`, `memory_trick`, `exam_tip`, and `key_points`.
2. Verify at four widths: ~1920px (TOC rail visible), ~1280px (rail boundary), ~1024px (rail hidden,
   laptop), ~768px and ~390px (tablet/mobile stacking).
3. Verify dark mode at each width.
4. Confirm no regressions to `CodeExample.vue`'s run/edit/copy behavior, Mermaid rendering, or the sticky
   table header — these are reused unchanged, but the new surrounding width tiers must not clip or
   distort them.
5. **Bug-specific repro cases** (fixture must include all of these, not just "normal" content):
   - An `algorithms_or_processes` array whose items already start with `"1. "`/`"2. "` — confirm the
     rendered list shows each number exactly once.
   - A field containing a literal two-character `\n` (not a real newline) and a literal `/n` — confirm both
     render as a line break, not visible text, and confirm a genuine backslash elsewhere in the same string
     (e.g. inside a file path or LaTeX-adjacent text) is left untouched.
   - A field deliberately set to a plain object and to an array-of-objects (simulating a validation-pipeline
     gap) — confirm neither produces `[object Object]`, and confirm a `console.warn` fires instead of a
     silent corrupt render.
   - A field containing an emoji — confirm it's stripped even though this is defense-in-depth, not the
     primary fix.
   - Visual audit: count decorative (non-functional) icons in the rendered chapter body — target is zero.
   - Visual audit: count elements with a full border/shadow/rounded-box treatment in the chapter body —
     compare against the callout list in §4 to confirm nothing beyond the intentionally-boxed exceptions (if
     any) remains.
6. Screenshot the before/after for the write-up.
