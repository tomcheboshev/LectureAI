# Study Notes Reading Experience — Architecture Redesign

**Status:** Draft — awaiting user review
**Date:** 2026-08-09
**Scope:** Frontend-only redesign of the **Summary tab** chapter reading experience on
`client/src/pages/StudyPackagePage.vue` (the chapter body: description, definitions, explanations,
formulas, examples, images, tables, code, callouts, key takeaways) plus its supporting composables/CSS.
No AI generation, prompt, schema, or Mongoose model changes — nothing here changes what data is generated,
only how the existing `summary[]` chapter data is presented.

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

### 4. Content-type → treatment mapping

| Content type | Treatment | Change from today |
|---|---|---|
| Chapter | Number label + 28px title + timeline dot | Resize only |
| Section / Subsection | `##`/`###` → `.rich-heading`, now also a `ChapterToc` anchor | Anchor IDs added |
| Paragraph | 72ch, line-height 1.75 | Now applies chapter-wide, not just `description` |
| Definition | Inline `` ```definition `` callout fence → `.callout-definition` | Unchanged, resized |
| Explanation (`easy_explanation`/`advanced_explanation`) | `ChapterField.vue`, label + paragraph | Extracted from inline template, resized |
| Real-world analogy | `ChapterField.vue`, italic body | New: distinguished from the other two explanation fields by type (narrative register), not a new color/box |
| Example (`examples[]`) | `ExampleBlock.vue` → `.callout-example` | **Fixed inconsistency** — was hand-rolled `bg-primary/5`, now uses the shared callout system |
| Highlight | `mark.hl` | CSS fix above |
| Formula | `FormulaBlock.vue` → `.formula-card` (unchanged look) | Extracted from inline template |
| Figure/Image | Centered, `object-contain`, column tier | Width tier formalized |
| Table | `.rich-table`/`.rich-table-wrap`, column tier | Width tier formalized |
| Code | Existing dark panel / `CodeExample.vue`, column tier | Width tier formalized |
| Callout (mistake/tip/exam) | `InfoCard.vue` | Unchanged — already correct from the prior pass |
| Key takeaway (`key_points[]`) | **New `KeyTakeaways.vue`** — top rule, "Key Takeaways" label, check-mark markers | Previously a plain, undifferentiated `<ul>` |
| `algorithms_or_processes[]` | **New `NumberedSteps.vue`** — numbered circle badges (same pattern already used in the Notes tab's `processes_or_steps`) | Previously plain `list-decimal` |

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

Reused unchanged: `InfoCard.vue`, `CodeExample.vue`, `RichContent.vue`, `MermaidDiagram.vue`,
`useMarkdown.js`, `useLatex.js`.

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

## Out of scope / follow-ups (not built in this pass)

- **Original-source-document viewer pane** (Studley.ai-style split view). Needs a backend file-persistence
  decision first (today, uploads never touch disk post-processing — see ADR-0002) plus a real PDF/DOCX page
  viewer component. Recommended as its own spec once/if file storage is prioritized.
- **Concepts and Notes tabs** — currently untouched. If this pass's typography/width tokens read well in
  practice, a later light consistency pass could extend them there without restructuring those tabs' grid
  layouts.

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
5. Screenshot the before/after for the write-up.
