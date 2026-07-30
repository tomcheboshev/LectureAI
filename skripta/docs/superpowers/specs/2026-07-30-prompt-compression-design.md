# Prompt Compression — Design Spec

## Context

Phase 2 of the AI Pipeline Optimization redesign (Phase 1, removing the dead `structureDetectionAi` call,
is complete on branch `ai-pipeline-optimization`). Scope: AI pipeline only, no ADR-0001/0002 infra work.

## Goal

Reduce composed system-prompt size (and therefore per-call token cost and generation latency) without
reducing study-package quality, by removing genuine duplication and over-verbose restatement — not by
cutting instructions that affect correctness or pedagogical depth.

## Current State (measured, `server/src/prompt/`)

| Composed prompt | Chars (baseline) | Fires |
|---|---|---|
| `TEACHING_SYSTEM_PROMPT` | 33,978 | once per small/typical upload |
| `SUMMARY_CHUNK_SYSTEM_PROMPT` | 22,244 | **once per chunk work-item** (up to `CHUNK_CONCURRENCY=3` in flight, one per source or sub-chunk) |
| `TEACHING_SYNTHESIS_SYSTEM_PROMPT` | 11,642 | once per chunked generation |
| `ASSESSMENT_SYNTHESIS_SYSTEM_PROMPT` | 16,157 | once, on demand |

`rules.js` (222 lines) already has `_COMPACT` variants for `LATEX_RULES`, `MARKDOWN_RULES`, and
`IMAGE_RULES`, used only by the chunk/synthesis prompts. `FORMULA_RULES`, `DIAGRAM_RULES`,
`CODE_PLAYGROUND_RULE`, `PREMIUM_ENRICHMENT_RULE`, and the ~2KB `CHAPTER_WORKED_EXAMPLE` have no compact
variant — they're included at full verbosity in `SUMMARY_CHUNK_SYSTEM_PROMPT` even though that prompt fires
once per chunk, not once per generation. No rule anywhere instructs the model to avoid emojis.

## Decisions

**1. Add compact variants for the four fragments missing one, used only in the chunk prompt.**
`FORMULA_RULES_COMPACT`, `DIAGRAM_RULES_COMPACT`, `CODE_PLAYGROUND_RULE_COMPACT`,
`PREMIUM_ENRICHMENT_RULE_COMPACT` — same pattern as the existing `LATEX_RULES_COMPACT` etc.: keep every
instruction that changes output correctness (what the field requires, the depth bar, the empty-vs-generic
distinction), cut elaborated command reference / restated justification prose. `TEACHING_SYSTEM_PROMPT`
(fires once per generation) keeps the full versions — the cost of full verbosity there is paid once, not
per chunk.

**2. Add a compact worked example for the chunk prompt.**
`CHAPTER_WORKED_EXAMPLE_COMPACT` — same chapter (BST insertion), same depth signal, but drops the full
`code_examples` sub-object worked example (line-by-line code walkthrough) since the chunk prompt's job is
summary chapters only; the full example (with `code_examples`) stays in `TEACHING_SYSTEM_PROMPT`, which is
the prompt actually responsible for populating that field richly.

**3. Tighten the fragments that appear in nearly every composed prompt.**
`AI_ROLE`, `SOURCE_INTEGRITY_RULE`, `VALIDATION_RULES`, `OUTPUT_REQUIREMENTS` are each included in 3-4 of
the 4 composed system prompts above — a fixed-cost tax paid on every single call regardless of type. Rewrite
each for density: keep every rule, cut restated justification and redundant phrasing. These are not given a
`_COMPACT` variant since there's no full-verbosity call site that needs the long form — they're rewritten in
place.

**4. Add an explicit no-emoji instruction.**
A new `NO_EMOJI_RULE` fragment, folded directly into `OUTPUT_REQUIREMENTS` (so every composed prompt gets it
automatically, at zero extra composition cost) — nothing today tells the model to avoid emojis.

**5. Verification: a token-budget regression test, not a subjective quality test.**
Since prose quality can't be unit-tested, add `server/src/prompt/promptSize.test.js` asserting:
- Each composed system prompt's length is below a fixed ceiling meaningfully under its measured baseline
  above (exact ceilings chosen once the rewrite is done and the real achieved numbers are known — this
  guards future regressions, not a specific target percentage decided before the prose is written).
- The no-emoji instruction text is present in every composed system prompt.
- A handful of load-bearing correctness substrings survive in the relevant composed prompts (e.g. the LaTeX
  `$...$`/`$$...$$` delimiter rule, the double-backslash JSON escape rule, the exact-match `correctAnswer`
  rule) — so a future rewrite can't silently drop an instruction that changes output correctness.

## Non-Goals

- Changing `schema.js`'s JSON structures, `counts.js`'s count tiers, or which call types exist — this phase
  only compresses prompt *text*, not the schema/generation architecture (that's Phases 4/5).
- A deterministic output post-processor (emoji stripping at the code level) — that's Phase 3. This phase
  only adds the prompt-level instruction; Phase 3 adds the code-level backstop.
- Changing `buildRegenerateSystemPrompt`/`EXPLAIN_ACTIONS` — smaller, already-narrow prompts (1.9-9K chars),
  not the primary cost driver; left alone to keep this phase focused on the four prompts actually measured
  above.

## Impact Summary (measured after implementation)

| Composed prompt | Before | After | Reduction |
|---|---|---|---|
| `TEACHING_SYSTEM_PROMPT` | 33,978 chars | 32,947 chars | 3.0% |
| `SUMMARY_CHUNK_SYSTEM_PROMPT` | 22,244 chars | 17,198 chars | **22.7%** |
| `TEACHING_SYNTHESIS_SYSTEM_PROMPT` | 11,642 chars | 10,611 chars | 8.9% |
| `ASSESSMENT_SYNTHESIS_SYSTEM_PROMPT` | 16,157 chars | 15,126 chars | 6.4% |

The chunk prompt — the one that actually compounds with input size, firing once per chunk work-item rather
than once per generation — got the largest cut, in line with Decision 1's targeting. The full single-call
`TEACHING_SYSTEM_PROMPT` moved least, deliberately: it fires once per generation, so its fixed-verbosity
fragments (`FORMULA_RULES`, `DIAGRAM_RULES`, `CODE_PLAYGROUND_RULE`, `PREMIUM_ENRICHMENT_RULE`, the full
worked example) were left at full depth rather than swapped for compact variants, since the pedagogical
depth they produce (Priority 4, above architecture but below reliability/speed/cost) isn't worth trading for
marginal savings on a call that only happens once. Reaching the originally-hoped-for 50-80% reduction range
would require compressing `schema.js`'s JSON structures or `SUMMARY_RULES` (the "HIGHEST PRIORITY" coverage
rule) — both explicitly out of scope for this phase (see Non-Goals) because they carry real correctness/
quality risk, not just verbosity.

- Lower per-call token cost and latency, especially for large chunked uploads.
- Explicit code-level emoji ban in the prompt layer (Phase 3 adds the deterministic backstop).
- No change to what a study package contains — only how many tokens it costs to ask for it, verified by
  `server/src/prompt/promptSize.test.js`'s correctness-substring assertions.
