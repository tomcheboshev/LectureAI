# LectureAI — Major UX + AI Optimization Update

This is a major product improvement. Do not make small changes. Think like a Senior Software Engineer, Product Designer, and AI Architect. The final result should feel like a polished commercial SaaS product.

**Ground rule for every section below involving AI usage:** this repo's existing AI pipeline (`server/src/ai/*`, `server/src/prompt/*`) is already well-architected — chunking, parallel synthesis, JSON repair, per-section recovery, subject-adaptive prompts. Do not rewrite it from scratch and do not introduce a second language/runtime (no Python/FastAPI migration). Every instruction below is an extension or targeted change to the existing Node/Express pipeline.

---

## 1. Remove unnecessary AI features

Completely remove these sections from both frontend and backend:
- AI Tutor
- Glossary
- Exam Prep

Delete:
- routes
- API endpoints
- frontend pages/components
- navigation
- database fields
- generation logic
- prompts
- unused types
- unused icons
- unused translations

No dead code should remain.

---

## 2. Replace Short Answer with Practice Tasks (deterministic checking)

Rename **Short Answer** to **Practice Tasks**. This becomes a real interactive exercise system.

Each task has:
- question
- answer input
- a **Check Answer** button

On Check Answer, show ✅ Correct or ❌ Incorrect, plus the **Expected Answer** with explanation.

**Do not use AI for checking.** Everything must come from the already-generated study package. The AI generates the expected answer (and a small amount of matching metadata) once, at generation time — the checking logic itself is 100% deterministic code, with zero AI calls while the user is answering.

**Why plain exact/keyword matching isn't enough:** a student who answers correctly but with different wording will be marked wrong by strict string/keyword equality, which is worse than not having the feature. Use a **scored** comparison, not a binary match:

- At generation time, alongside `expected_answer`, have the AI also produce `key_terms: string[]` — 3 to 6 essential terms/phrases the answer must contain to be considered correct. This is **not a second AI call** — it's one additional field in the same generation response the practice task already comes from.
- At check time (deterministic, no AI):
  1. Normalize both the expected answer's key terms and the user's input: lowercase, strip punctuation and extra whitespace, light stemming on common suffixes.
  2. Compute the percentage of `key_terms` present in the normalized user input.
  3. ≥ 60–70% match → ✅ Correct. Below that → ❌ Incorrect, show `expected_answer` + explanation.
- This is fully deterministic, fully reusable for every language the app supports, and requires no AI request in the answering loop.

---

## 3. Completely redesign Learning Path

The current Learning Path feels static. Replace it with a gamified learning experience inspired by Duolingo, a Super Mario World-style level map, and general game-progression/roadmap UI patterns. It should feel like an adventure, not a plain checklist — but premium, never childish.

Ideas:
- connected nodes
- animated paths
- completed checkpoints
- locked lessons
- stars
- XP
- progress bars
- badges
- achievements
- milestones
- smooth animations
- a celebration moment when completing a node

Every chapter becomes a level. Every completed section unlocks the next one. The user should feel like they're progressing through a game, without it looking childish — the visual bar is premium (Notion/GitBook/NotebookLM-adjacent, matching the rest of the app's existing design language), not a kids' app.

**All progression, unlock, and completion logic is deterministic application code** (see Section 4) — none of it is AI-generated or AI-evaluated.

---

## 4. Reduce AI usage to the absolute minimum

This is the highest priority. The AI should ONLY perform reasoning. Everything else must be deterministic code.

**Important context before implementing this section:** most of the "AI should never do X" list below is **already true** in the current codebase — this is not a list of bugs to fix, it's a list of invariants to preserve while making the changes in this document:

| Already deterministic today (verify, don't "fix") | File |
|---|---|
| JSON repair — no AI call, pure parsing/regex | `ai/pipeline/jsonRepair.js` |
| Section/schema validation | `ai/pipeline/packageValidator.js`, `sectionValidators.js` |
| Markdown/LaTeX rendering — AI only writes the syntax, rendering is 100% client-side | `client/src/composables/useMarkdown.js`, `useLatex.js` |
| Raw file parsing (PDF/DOCX/PPTX text extraction) | `server/src/services/extract.js` |

**AI should do:**
- understand the lecture material
- summarize
- identify concepts
- create quiz questions
- create flashcards
- generate practice tasks (including `expected_answer` + `key_terms`, see Section 2)

**AI should never do (confirm/extend, not newly introduce):**
- formatting, markdown syntax validation
- comparisons, grading, answer checking (Section 2)
- duplicate removal, sorting
- parsing, JSON repair
- UI formatting
- progress tracking, learning-path unlock logic, completion logic (Section 3)
- statistics
- recommendations based on completed nodes

**The real, remaining lever is not "stop AI from doing non-reasoning work" (already mostly true) — it's reducing how often and how much context genuine reasoning calls consume.** That's Sections 5–7.

---

## 5. Reuse generated data — derive, don't re-ask

Never ask the AI to re-understand material it has already processed in the same generation. Reuse already-generated content as the input to the next generation step instead of the raw source again:

```
Practice Tasks  ← derived from Summary + Concepts (not raw source again)
Flashcards      ← derived from Concepts
Quiz            ← derived from Summary
```

**Current state, concretely:** the chunked/multi-file pipeline (`ai/generation/chunkedGeneration.js`) already does this correctly — its synthesis step works from `buildDistilledSummaryText(allChapters)`, the compact generated summary, not the raw transcript again. The single-call pipeline (`ai/generation/fullGeneration.js`, used for typical smaller uploads) does **not** — it fires teaching (summary/core_concepts) and assessment (quiz/flashcards/practice_tasks) as two parallel calls, and both independently consume the full raw transcript/images.

**Required change:** bring the single-call path in line with the chunked path's already-proven pattern — assessment generation should consume the freshly-generated teaching output (summary/core_concepts), not the raw material a second time.

This is a real trade-off, not a free win: sequential (derive-then-generate) removes the duplicate-context token cost but loses the parallel-calls wall-clock speed advantage the two-call design currently has. Resolve it the same way the codebase already resolves the single-call-vs-chunked decision: below a size threshold, keep the parallel two-call design (tokens are already small, speed matters more); above it, switch to sequential derive-from-summary (token savings outweigh the added latency). Mirror the existing threshold logic in `generateFromExtractedSources` rather than inventing a new one.

**Quality guard (do not skip):** when assessment generation is fed the distilled summary instead of raw material, the prompt must explicitly state that the summary given IS the complete teaching content to work from, not a suggestion to consult alongside something else — otherwise output quality can quietly degrade into shallower questions. Apply the same explicit framing the existing chunk/synthesis prompts already use for this.

---

## 6. Remove unnecessary prompts

Delete prompt instructions that repeat themselves. Merge duplicated rules. Keep prompts compact. Only include information required for the current generation.

**Caution — not all repetition here is accidental.** `MATERIAL_CLASSIFICATION_RULE` in `prompt/rules.js` is deliberately re-run independently inside both the teaching and assessment calls, specifically to avoid adding a third sequential round-trip just for classification (documented directly in the code's own comment). Do not delete this duplication in isolation — it only becomes safe to consolidate once Section 5's sequential (derive-from-summary) change is in place for a given generation path, at which point classification naturally happens once and flows forward instead of being re-derived twice.

**Where consolidation is safe today:** audit every prompt rule for a single canonical definition instead of multiple hand-copied variants with drifting wording. The LaTeX rules already went through exactly this fix once (the code's own comment: "previously restated 3 times with drifting wording across the full/chunk/synthesis prompts") — apply the same audit to every other rule family, keeping a full version and a `_COMPACT` version (as already done for `LATEX_RULES`/`MARKDOWN_RULES`/`IMAGE_RULES`) rather than three independently-maintained copies.

---

## 7. Improve generation speed

Review the entire AI pipeline. Identify unnecessary AI calls, duplicated processing, repeated prompt building, and repeated parsing. Optimize for much lower token usage, much faster generation, and higher reliability.

Concrete, codebase-grounded targets — not a generic "make it faster":

- **Recovery** (`ai/pipeline/recoveryManager.js`) already regenerates only the invalid section, concurrently, bounded — this is already correct and efficient. Do not "optimize" this further; verify it still works correctly after Sections 5/6's changes, don't rebuild it.
- **Retries** already resend full input on a transient failure, which is unavoidable (a partial resend isn't meaningful) — keep the existing attempt cap, but make sure backoff delay doesn't stack unpredictably once requests are flowing through a queue (see the separate AI reliability/rate-limit work already scoped) rather than directly against the provider.
- **The single biggest lever for perceived speed:** generate only the teaching content (summary/core_concepts/study_notes) immediately on upload; defer quiz/flashcards/practice-task generation until the user first opens that tab. A smaller initial call means the user starts reading sooner — this is a speed win and a token-cost win from the same change, not two separate efforts.
- After Section 5's change, confirm actual measured token counts drop for the single-call path (log via the existing `AiUsage` model, which already records `promptTokens`/`candidatesTokens`/`totalTokens` per call) — verify the improvement empirically, don't assume it from the design alone.

---

## 8. Preserve and improve quality despite reducing AI usage

Despite reducing AI usage dramatically, study packages must become **better**, not worse:
- Summary should be easier to study.
- Concept explanations should be clearer.
- Practice Tasks should be more useful.
- Quiz quality should improve.
- Flashcards should improve.
- Everything should feel cleaner.

**Explicit guard rails for this section, since "reduce AI usage" and "improve quality" can silently pull against each other if not held in tension deliberately:**

- Deferred/on-demand generation of a section (Section 7) is not a lower-quality generation of that section — it is the exact same prompt, the exact same rigor, at a different moment in time. Do not quietly relax prompt requirements to save tokens under the umbrella of this change; the token savings come from *when* and *how many* sections are generated, not from generating any individual section more cheaply/shallowly.
- If assessment generation moves to consuming the distilled summary instead of raw material (Section 5), this is only safe if the distilled summary genuinely preserves everything the assessment content needs — verify this doesn't quietly drop material the quiz/flashcards would otherwise have drawn on. If it does, the distillation step (not the assessment prompt) is the thing to fix.
- Any prompt consolidation (Section 6) must be checked against actual output quality before/after — a rule merge that reads cleaner but changes model behavior is a regression, not a cleanup.

---

## 9. Clean architecture

After implementation, remove:
- unused files
- unused imports
- unused endpoints
- unused prompts
- unused models
- unused utilities
- unused components
- unused CSS
- unused translations

No dead code. No duplicated logic. No legacy code.

---

## Final Goal

LectureAI should feel like a premium educational platform. The interface should be beautiful. The learning experience should be engaging. The AI should be used only where human reasoning is required. Everything else should be solved using efficient, deterministic code.

Think carefully before implementing. Always choose the solution that reduces AI usage, improves maintainability, improves performance, and enhances the overall user experience — and verify every claimed improvement (token count, generation time, output quality) against real measurements from the existing `AiUsage` logging, not assumption.
