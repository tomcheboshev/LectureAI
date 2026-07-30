# Deterministic Output Post-Processor — Design Spec

## Context

Phase 3 of the AI Pipeline Optimization redesign. Phases 1 (dead AI call removal) and 2 (prompt compression,
including a new prompt-level no-emoji rule) are complete on branch `ai-pipeline-optimization`.

## Goal

Today, formatting quality (no emojis, sane Markdown, capped heading depth) is enforced **only** by asking the
model nicely in the prompt — confirmed by the Phase 1 research: "there is no deterministic formatter/cleanup
step that runs on the AI's actual output content before save." Phase 2 added the prompt-level instruction;
this phase adds the code-level backstop so "never emojis" is an actual guarantee, not a hope, regardless of
how well any given model instance follows the prompt.

## Decisions

**1. One pure, recursive formatter: `outputFormatter.js`.**
`server/src/ai/pipeline/outputFormatter.js` exports `formatAiContent(value)` — walks the parsed AI response
object/array tree and applies two transforms to every string leaf: `stripEmojis` and `normalizeMarkdown`.
Non-string leaves (numbers, booleans, null) pass through unchanged. Pure function, no mutation, easy to unit
test without mocking anything AI-related.

**2. Emoji stripping via Unicode property escapes, not a hand-rolled range list.**
`/[\p{Extended_Pictographic}‍️⃣]/gu` — the `Extended_Pictographic` Unicode property covers
essentially the full emoji repertoire (including ones added after any hand-maintained list would go stale);
`‍` (zero-width joiner), `️` (variation selector-16), and `⃣` (combining enclosing keycap)
catch the joiner/modifier characters that compose multi-codepoint emoji (flags, skin tones, "keycap" digits)
so no orphaned joiner is left behind after the visible glyphs are removed.

**3. Markdown normalization is narrow and safe, not a full re-formatter.**
Two transforms only, both skipped inside fenced code blocks (\`\`\`...\`\`\`) to avoid corrupting code
indentation, ASCII diagrams, or Mermaid syntax:
- Downgrade `####`-`######` headings to `###`, enforcing `MARKDOWN_RULES`'s "no headings deeper than `###`"
  rule at the code level (today only a prompt instruction).
- Collapse 3+ consecutive newlines to 2 (a single blank line), cleaning up occasional over-spaced output.
Nothing else — no re-wrapping, no re-indenting, no table reformatting. This deliberately stays a narrow
safety net, not a markdown "prettifier" that could rewrite content in ways that change meaning.

**4. Emoji removal's whitespace cleanup is also fence-aware.**
Removing an emoji can leave a stray double space (e.g. "Great! 🎉 Let's continue" → "Great!  Let's
continue"). Collapse runs of 2+ horizontal whitespace to one space as part of `stripEmojis` — but, like
Decision 3, skipped inside fenced code blocks, since code indentation is exactly the kind of "extra
whitespace" that's semantically significant and must never be touched. Each string leaf is also trimmed of
leading/trailing whitespace.

**5. Wired into `jsonRepair.js`'s `extractJson()`, not each of its 5 call sites individually.**
Every one of `extractJson`'s current callers (`fullGeneration.js` x2, `chunkedGeneration.js` x2,
`sectionGeneration.js` x1) wants formatted content — there is no legitimate call site that wants raw,
possibly-emoji-laden AI output. Applying `formatAiContent()` once, inside `extractJson()` right before it
returns the parsed object, guarantees every current and future caller gets it automatically, with no risk of
a new call site forgetting to apply it. `outputFormatter.js` itself stays a separately-testable, single-
responsibility module — `jsonRepair.js` composes it, rather than the formatting logic living inline there.

## Non-Goals

- Any AI-facing change — the Phase 2 prompt-level no-emoji rule is untouched; this is purely the code-level
  backstop for when a model doesn't fully comply.
- Reformatting/re-wrapping prose, fixing grammar, or any content-level "quality" transform — out of scope,
  and risks altering meaning. This phase is strictly emoji removal + the two narrow Markdown safety checks.
- Formula/LaTeX validation — already covered by `sectionValidators.js`'s `validateFormula()`
  (`ai/pipeline/packageValidator.js`), untouched here.

## Testing / Verification Approach

`server/src/ai/pipeline/outputFormatter.test.js` (Vitest, following the existing pattern):
- `stripEmojis`: removes a simple emoji, a ZWJ sequence (e.g. family/professional emoji), a skin-tone
  modifier, and a keycap sequence; collapses the resulting double space; leaves non-emoji Unicode (accented
  letters, non-Latin scripts) untouched; does not touch whitespace inside a fenced code block.
- `normalizeMarkdown`: downgrades `####`/`#####`/`######` to `###`; leaves `#`/`##`/`###` untouched; collapses
  3+ newlines to 2; does not touch a `####`-looking line or extra blank lines inside a fenced code block.
- `formatAiContent`: recurses through a nested chapter-shaped object (matching the real `StudyPackage`
  section shapes) and applies both transforms to every string leaf; leaves numbers/booleans/null unchanged;
  returns a new structure without mutating the input.
- `jsonRepair.test.js` gains one new case confirming `extractJson()` strips an emoji from a parsed field,
  proving the wiring (not just the unit) works end-to-end.

## Impact Summary

- "No emojis" becomes an actual guarantee for every path that produces saved study-package content
  (full-package, chunk, synthesis, section regeneration) — not dependent on model compliance.
- Heading depth and excess blank lines get a deterministic backstop on top of the existing prompt rule.
- Zero new AI calls, zero added latency of consequence (a single string-tree walk over an already-parsed
  in-memory object).
