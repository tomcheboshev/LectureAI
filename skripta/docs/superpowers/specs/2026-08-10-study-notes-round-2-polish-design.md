# Study Notes Round 2 — Layout, Naming, and Rendering-Robustness Fixes

**Status:** Approved — design confirmed by user ("napraj sega" / do it now), proceeding to plan.
**Date:** 2026-08-10
**Scope:** Follow-on to `docs/superpowers/specs/2026-08-09-study-notes-reading-experience-design.md`
(round 1, implemented and reviewed — see `docs/superpowers/plans/2026-08-09-study-notes-reading-experience.md`).
Round 1 shipped the width/typography/callout redesign and three rendering-bug fixes (duplicated ordered-list
numbers, literal `\n` artifacts, `[object Object]`). This round is driven by the user's own live testing of
that work: tab naming, one layout complaint, two new rendering bugs found via real content (Mermaid parse
failure, callout list-formatting), two remaining icon spots missed in round 1, and a highlight-visibility
follow-up. Same boundary as round 1: no AI generation/prompt/schema changes.

## Non-goals

- No AI generation changes. "Generate more `==highlighted==` phrases in content" (part of the user's
  highlighting ask) is explicitly out of scope here — flagged as a follow-up recommendation for prompt
  tuning, not built in this round.
- Concepts/Notes(now Revision)/Quiz/Flashcards/Practice/True-False/Learning-Path tab *layouts* stay
  untouched, same boundary as round 1 — only the two tab *labels* change (`summary`→"Notes",
  `notes`→"Revision"), not their structure.
- No changes to the tab `id` values, routing, or `isAssessmentTab`/`selectTab` logic — this is a label-only
  rename; `id: "summary"` and `id: "notes"` stay as-is internally so no other code path needs touching.

## Items

### 1. Tab renaming (confirmed with user)

`client/src/locales/en.js`'s `tabs:` block: `summary: "Summary"` → `"Notes"`, `notes: "Study Notes"` →
`"Revision"`. Every other tab label unchanged. No `id` changes — `StudyPackagePage.vue`'s `tabs` array
(`id: "summary"`/`id: "notes"`) is untouched, this is purely display-string.

### 2. Remove the "Full lecture summary" box (confirmed)

`StudyPackagePage.vue`'s Summary/Notes tab currently opens with a bordered box titled
`t("studyPackage.summary.fullSummaryTitle")` rendering `pkg.full_lecture_summary`
(`StudyPackagePage.vue:146-149`). Delete this block entirely — chapters (the `summaryGroups` loop) are
untouched and become the first thing on the tab.

### 3. Remaining decorative icons in chapter content

Confirmed via user screenshot: `ChartBarIcon` (before each `diagrams_or_tables_explained` item,
`StudyPackagePage.vue:241`) and `CodeBracketIcon` (before each `code_explained` item,
`StudyPackagePage.vue:219`) are the two spots round 1's icon-removal pass missed — both are inside the
chapter body, so both fall under the same "no icons in content, functional chrome only" rule already
applied to the mistake/tip/exam boxes in round 1. Remove both icon elements; the surrounding text/RichContent
stays.

### 4. Mermaid parse failure — root cause confirmed via raw DB data

Pulled the actual generated content (`Study.studypackages`, package `6a791af7...`, chapter "Introduction to
the Turing Machine Model"): the raw fenced block is syntactically well-formed Markdown
(`` ```mermaid\nflowchart TD\n... ``` ``), so this is not a content/generation bug. Inside it, one node uses
an **unquoted** label containing pipe characters: `Tape[Tape Cells: ... | 0 | 1 | 1 | 0 | 1 | 0 | ▢ | ...]`.
Mermaid's flowchart grammar reserves `|` for edge-label syntax (`A -->|Yes| B`); an unquoted `|` inside a
`[...]` node label breaks its parser. `mermaid.render()` throws, and `MermaidDiagram.vue`'s catch block
(`client/src/components/MermaidDiagram.vue:18-23`) — by design, per its own comment about
`suppressErrorRendering` — falls back to showing the raw diagram source as plain text. That fallback
behavior itself is correct (never show Mermaid's ugly built-in error graphic); the actual fix is preventing
the parse failure in the first place.

**Fix:** add a defensive normalization pass in `useMermaid.js`, run on the diagram code before it's handed
to `mermaid.render()`: find unquoted node-bracket labels (`Id[label text]` where `label text` doesn't
already start with `"`) and wrap them in double quotes (escaping any internal `"`). Quoting an
already-safe label is a no-op for Mermaid's parser, so this is safe to apply unconditionally to every
diagram, not just ones that would otherwise fail — it removes an entire class of "AI wrote a node label with
a special character in it" failures, not just this one instance.

### 5. Mermaid failure fallback is not properly dark-mode-aware

Confirmed via user screenshot: on a dark-theme page, the fallback box (`text-danger/80 bg-danger/5` per
`MermaidDiagram.vue:3`) renders as a bright/light box, not a dark, low-contrast error state — visually
jarring against the surrounding dark UI. Needs direct inspection of the actual computed style (Tailwind's
`/5` opacity modifier against `--color-danger` should theoretically be theme-safe already, so there's likely
a specific competing rule or an actual behavior different from what the class list implies) before deciding
the exact fix — this is a "diagnose against the real rendered DOM, then fix" item, not a pre-specified diff.

### 6. Callout bodies don't support real lists/headings

Confirmed via raw DB data: a `` ```example `` fence containing a 6-step worked trace (numbered lines, no
blank lines between them) renders as flat `<br>`-joined text instead of a real ordered list, because
`useMarkdown.js`'s `renderCallout` (`client/src/composables/useMarkdown.js:108-116`) only does a
blank-line paragraph split — it never runs the richer `renderBlock` parser (headings, real lists,
blockquotes, wrapped-list-continuation) that the main `description` content already gets.

**Fix:** change `renderCallout`'s body rendering to split on blank lines and run each resulting block
through `renderBlock` (the same function `renderMarkdown` itself uses), instead of the current
paragraph-only map. Callout content gets the same list/heading support as the rest of the document — one
parser, not two.

### 7. Sidebar/content layout gap (investigate, then fix)

User's complaint, translated precisely: the content column currently leaves a visible gap between itself
and the left tab-nav sidebar, while the right edge already reaches a reasonable stopping point — they want
the *same* content shifted left to close that gap, not different/more content. Separately: the sidebar
should stay visibly sticky while scrolling a long chapter, which the user reports isn't reliably happening.
Round 1's `ChapterToc` rail (right-side, `xl:` breakpoint only) is a plausible contributor to an
asymmetric-looking layout, and the existing tab-nav already has `lg:sticky lg:top-20` per the pre-round-1
codebase — whether that's actually functioning correctly at the widths the user is testing at needs direct
verification, not an assumption. This item requires opening the actual rendered page (browser access,
currently broken in this session — being worked on) or further screenshots before committing to a specific
CSS diff.

### 8. Highlight visibility (partial — CSS only)

Round 1 already increased `mark.hl`'s opacity (16%→30% light, 28%→40% dark). User says highlights are still
not prominent enough. Two possible causes: the opacity bump genuinely isn't enough, or the specific content
they viewed simply has few/no `==highlighted==` spans (a content-generation-density question, out of scope).
This round: verify against real rendered content whether the current CSS value needs a further bump, and
adjust if so — a CSS-only change. Generating *more* highlighted phrases in AI output is explicitly **not**
built in this round (see Non-goals) — noted as a recommendation for a future prompt-tuning pass.

### 9. Theme consistency audit (investigate)

User reports some elements look right in dark mode but wrong in light mode and vice versa, without a
specific element named beyond item 5 (Mermaid fallback, already covered above). Requires a dedicated
side-by-side light/dark pass once real browser access is available — no other specific instance is
confirmed yet, so no fix is pre-specified beyond item 5.

## Dependency / risk note

Items 5, 7, and 9 need to be verified against the actual rendered page, not fixed from code-reading alone —
this session's Browser pane tooling was non-functional during round 1's final verification. The
implementation plan should treat "get a working way to see the rendered page" (working browser tooling, or
a steady stream of user screenshots) as a blocking prerequisite for those three items specifically; items
1-4, 6, and 8 are fully specified and don't depend on it.

## Testing plan

Same posture as round 1 (no client test suite): manual verification once rendering is visible. Specific
checks this round adds to round 1's checklist:
1. Tab labels read "Notes" and "Revision" respectively; no other tab label changed.
2. "Full lecture summary" box is gone; first thing on the tab is the chapter list.
3. Zero `ChartBarIcon`/`CodeBracketIcon` elements remain in the chapter body (grep-verifiable).
4. The specific Turing-machine package's "Turing Machine Architecture" diagram (or any diagram with an
   unquoted `|` in a node label) renders as an actual SVG diagram, not raw text.
5. The Mermaid fallback box (trigger with a still-genuinely-broken diagram, e.g. mismatched brackets) is
   legible and properly dark-mode-styled.
6. A callout fence containing a numbered list renders as a real `<ol>`, not `<br>`-joined text.
7. Visual: sidebar-to-content gap closed, sidebar stays visible while scrolling a long chapter, at both
   `lg:` and `xl:` breakpoints.
8. Visual: highlight spans are clearly visible at a glance in both themes.
9. Visual: side-by-side light/dark pass across the chapter body, noting any remaining inconsistency.
