// One narrow, purpose-built prompt — deliberately NOT built from the
// prompt/schema.js JSON_FIELD fragment system the teaching/assessment calls
// use. That system is composed for a materially different, much larger
// output shape (full study content); reusing it here would force-fit an
// abstraction that doesn't match this call's actual (small, single-purpose)
// job. See server/CLAUDE.md's "reuse before rebuild" — this counts as a
// genuinely different generation task, not a duplicate of an existing one.

const BLOCK_TYPES = [
  "prose",
  "definition",
  "formula",
  "example",
  "algorithm",
  "procedure",
  "table",
  "code",
  "warning",
  "important_note",
];

const COMMON_RULES = `You are analyzing lecture material to detect its structure and classify its content — you are
NOT writing study notes, summaries, or explanations. Preserve the source's own wording; do not rewrite,
shorten, or invent anything.

Every "text" value you output must be copied verbatim (or lightly re-joined, if it was split across lines)
from the source material — never paraphrased.

Classify each block's "type" as exactly one of: ${BLOCK_TYPES.join(", ")}.
- "definition": explicitly defines a term or concept.
- "formula": a mathematical/scientific formula or equation.
- "example": a worked example or illustrative case.
- "algorithm": a named algorithm or its steps.
- "procedure": a step-by-step process that isn't a named algorithm.
- "table": tabular data (only use this if the source text itself is laid out as a table).
- "code": a code snippet.
- "warning": an explicit caution/warning in the source.
- "important_note": material the source itself flags as important/key (not your own judgment of importance).
- "prose": anything else — the default for ordinary explanatory text.`;

// Full mode: the model must find chapter/section boundaries AND classify
// content — used for plain text/SRT/VTT/YouTube input, or a layout
// extractor (Tasks 4-6) that returned null (no usable heading signal).
export function buildStructureSystemPrompt() {
  return `${COMMON_RULES}

Break the material into chapters (major topic divisions) and, within each chapter, sections (sub-topics).
A section with no natural sub-heading in the source should still get a title you infer from its content.
Within each section, split the text into blocks by classifying each distinct idea/paragraph.

Respond with ONLY a JSON object of this exact shape, no other text:
{
  "chapters": [
    {
      "title": "string",
      "sections": [
        {
          "title": "string or null",
          "blocks": [
            { "type": "one of the block types above", "text": "string, verbatim from the source" }
          ]
        }
      ]
    }
  ],
  "keywords": ["string", "..."]
}`;
}

// Classification-only mode: chapter/section boundaries are ALREADY known
// (from a rule-based extractor, Tasks 4-6) — the model must NOT invent new
// boundaries, only classify the blocks within each given section. This is
// the "structured inputs still need exactly one classification-purpose call"
// path from the design spec's Decision 3.
export function buildClassifyOnlySystemPrompt() {
  return `${COMMON_RULES}

You are given a list of sections that ALREADY have their titles and boundaries fixed — do NOT rename,
merge, split, or reorder them. Your only job is splitting each section's given text into classified blocks.

Respond with ONLY a JSON object of this exact shape, no other text:
{
  "sections": [
    { "order": 0, "blocks": [ { "type": "one of the block types above", "text": "string, verbatim from the source" } ] }
  ],
  "keywords": ["string", "..."]
}`;
}

export function buildStructureUserMessage({ text }) {
  return `Source material:\n\n${text}`;
}

export function buildClassifyOnlyUserMessage({ knownSections }) {
  const rendered = knownSections
    .map((s) => `--- Section ${s.order} (title: ${s.title ?? "none"}) ---\n${s.text}`)
    .join("\n\n");
  return `Sections to classify:\n\n${rendered}`;
}
