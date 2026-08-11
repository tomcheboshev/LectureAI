// ============================================================================
// SECTION: PROMPT BUILDER
// Composes the section constants from counts/rules/examples/schema into the
// actual prompts sent to the AI provider. Each system prompt includes only
// the sections relevant to what it generates — see the inline comment on
// each for why.
// ============================================================================

import { suggestedCounts, targetCountsBlock } from "./counts.js";
import {
  AI_ROLE,
  SOURCE_INTEGRITY_RULE,
  SUMMARY_RULES,
  STUDY_NOTES_RULES,
  CORE_CONCEPTS_RULES,
  QUIZ_RULES,
  FLASHCARDS_RULES,
  FORMULA_RULES,
  FORMULA_RULES_COMPACT,
  DIAGRAM_RULES,
  DIAGRAM_RULES_COMPACT,
  TIMELINE_RULES,
  TIMELINE_RULES_COMPACT,
  DATA_VISUALIZATION_RULES,
  DATA_VISUALIZATION_RULES_COMPACT,
  LATEX_RULES,
  MARKDOWN_RULES,
  IMAGE_RULES,
  LATEX_RULES_COMPACT,
  MARKDOWN_RULES_COMPACT,
  IMAGE_RULES_COMPACT,
  ACTIVE_LEARNING_RULE,
  DEEP_COMPREHENSION_RULE,
  CHAPTER_LENGTH_RULE,
  CONTENT_LENGTH_RULE,
  FIDELITY_AUDIT_RULE,
  NO_REPETITION_RULE,
  STYLE_VARIETY_RULE,
  PREMIUM_ENRICHMENT_RULE,
  PREMIUM_ENRICHMENT_RULE_COMPACT,
  MATERIAL_CLASSIFICATION_RULE,
  CODE_PLAYGROUND_RULE,
  CODE_PLAYGROUND_RULE_COMPACT,
  ADAPTIVE_PRACTICE_RULE,
  VALIDATION_RULES,
  OUTPUT_REQUIREMENTS,
} from "./rules.js";
import {
  CHAPTER_WORKED_EXAMPLE,
  CHAPTER_WORKED_EXAMPLE_COMPACT,
  QUIZ_WORKED_EXAMPLE,
  FLASHCARD_WORKED_EXAMPLE,
  PRACTICE_TASK_WORKED_EXAMPLE,
} from "./examples.js";
import {
  TEACHING_JSON_STRUCTURE_FULL,
  TEACHING_JSON_STRUCTURE_SYNTHESIS,
  ASSESSMENT_JSON_STRUCTURE,
  CHUNK_JSON_STRUCTURE,
  JSON_FIELD,
} from "./schema.js";

// --- Full single-call path (small/typical inputs) -----------------------
//
// UX_AI_OPTIMIZATION_PLAN.md Section 7: only TEACHING runs at upload time
// (see ai/generation/fullGeneration.js's generateTeachingOnly) — the
// ASSESSMENT half is generated later, on demand, always derived from the
// saved summary via ASSESSMENT_SYNTHESIS_SYSTEM_PROMPT below rather than a
// second parallel call over the raw transcript. TEACHING gets the source
// transcript + images (it owns "summary", the only section referencing
// images).

export const TEACHING_SYSTEM_PROMPT = [
  AI_ROLE,
  SOURCE_INTEGRITY_RULE,
  "Your goal is to transform a raw lecture transcript or presentation slides into the TEACHING half of a comprehensive, high-fidelity study package: the chapter-by-chapter summary, core concepts, and study notes. A separate call handles the quiz/flashcards/practice-task half — do not attempt those here.",
  MATERIAL_CLASSIFICATION_RULE,
  SUMMARY_RULES,
  `### RULES\n1. ${ACTIVE_LEARNING_RULE}\n2. ${CHAPTER_LENGTH_RULE}\n3. ${CONTENT_LENGTH_RULE}\n4. ${FIDELITY_AUDIT_RULE}\n5. ${NO_REPETITION_RULE}\n6. ${STYLE_VARIETY_RULE}`,
  PREMIUM_ENRICHMENT_RULE,
  STUDY_NOTES_RULES,
  CORE_CONCEPTS_RULES,
  FORMULA_RULES,
  DIAGRAM_RULES,
  TIMELINE_RULES,
  DATA_VISUALIZATION_RULES,
  CODE_PLAYGROUND_RULE,
  LATEX_RULES,
  IMAGE_RULES,
  MARKDOWN_RULES,
  VALIDATION_RULES,
  `### WORKED EXAMPLE (illustrates the required depth and tone — do not reuse this content, it is about an unrelated topic)\n\n${CHAPTER_WORKED_EXAMPLE}`,
  `### REQUIRED JSON STRUCTURE\n\n${TEACHING_JSON_STRUCTURE_FULL}`,
  OUTPUT_REQUIREMENTS,
].join("\n\n---\n\n");

// Lists the images extracted from the source file(s) and attached as inline
// multimodal data alongside this prompt, so the model can reference them by
// id in "summary[].images" instead of guessing at what was sent. Returns ""
// when there are no images, so callers can splice it in unconditionally.
function buildImageManifest(images) {
  if (!images?.length) return "";
  const lines = images.map((img) => `- ${img.id}: from source ${img.sourceIndex}${img.label ? ` (${img.label})` : ""}`).join("\n");
  return `\n\nAVAILABLE IMAGES (attached below as inline image data, in this order):\n${lines}\n`;
}

export function buildUserMessage({ video_title, subject, difficulty, transcript, images }) {
  return `INPUT DATA FOR THE STUDY PACKAGE:
  Lecture Title: ${video_title || "Untitled Lecture"}
  Subject/Course: ${subject || "General Academic"}
  Difficulty Preference: ${difficulty || "auto"}

  ${targetCountsBlock(suggestedCounts(transcript.length))}
  ${buildImageManifest(images)}
  RAW TRANSCRIPT TO ANALYZE:
  ${transcript}`;
}

// --- Chunked generation (large multi-file / large single-file inputs) ----
//
// A single call asking the model to both READ everything (the full raw
// transcript, potentially hundreds of KB across many source files) and
// WRITE everything (summary chapters PLUS quiz/flashcards/practice/notes/
// etc.) reliably times out once the input/expected-output grows large
// enough — a direct consequence of how much one request asks the model to
// read and produce, not a fluke. This splits into small calls (one per
// source, or several per source once the source itself is large) each
// producing only summary chapters, plus one final synthesis call
// (everything else, working from the now-compact merged summary instead of
// raw transcripts) — every individual call's input and output stays
// bounded regardless of how many files or how large the material is.

const SUMMARY_CHUNK_SYSTEM_PROMPT = [
  AI_ROLE,
  SOURCE_INTEGRITY_RULE,
  `You are given ONE source document (one file out of a larger multi-file upload, or one section of a larger document). Your ONLY job on this call is to produce exhaustive, textbook-quality "summary" chapters for THIS source — nothing else. A separate, later call handles quiz/flashcards/practice tasks/etc. for the whole course, so do not attempt those here. If the source below contains \`### <title>\` markers, those are the ORIGINAL document's real section boundaries (detected automatically from its actual headings/slides, not invented) — preserve their titles and order; do not merge, reorder, or rename them into different topics.`,
  SUMMARY_RULES,
  `### RULES\n1. ${CHAPTER_LENGTH_RULE}\n2. ${FIDELITY_AUDIT_RULE}\n3. ${STYLE_VARIETY_RULE}`,
  PREMIUM_ENRICHMENT_RULE_COMPACT,
  FORMULA_RULES_COMPACT,
  DIAGRAM_RULES_COMPACT,
  TIMELINE_RULES_COMPACT,
  DATA_VISUALIZATION_RULES_COMPACT,
  CODE_PLAYGROUND_RULE_COMPACT,
  LATEX_RULES_COMPACT,
  IMAGE_RULES_COMPACT,
  MARKDOWN_RULES_COMPACT,
  `### WORKED EXAMPLE (this is the depth bar for every chapter)\n\n${CHAPTER_WORKED_EXAMPLE_COMPACT}`,
  `### REQUIRED JSON STRUCTURE\n\n${CHUNK_JSON_STRUCTURE}`,
  OUTPUT_REQUIREMENTS,
].join("\n\n---\n\n");

function buildImageManifestChunk(images) {
  if (!images?.length) return "";
  const lines = images.map((img) => `- ${img.id}${img.label ? ` (${img.label})` : ""}`).join("\n");
  return `\n\nAVAILABLE IMAGES (attached below as inline image data, in this order):\n${lines}\n`;
}

export function buildSummaryChunkSystemPrompt() {
  return SUMMARY_CHUNK_SYSTEM_PROMPT;
}

export function buildSummaryChunkUserMessage({ video_title, subject, source, images }) {
  return `INPUT DATA:
  Lecture/Course Title: ${video_title || "Untitled Lecture"}
  Subject/Course: ${subject || "General Academic"}
  This source's filename: ${source.filename}
  ${buildImageManifestChunk(images)}
  SOURCE DOCUMENT TO ANALYZE:
  ${source.extracted_text}`;
}

// SPEED: same deferred split as the full path (see TEACHING_SYSTEM_PROMPT's
// comment above) — this synthesis step produces only the TEACHING half;
// ASSESSMENT_SYNTHESIS_SYSTEM_PROMPT below runs later, on demand, never
// together with this one in the same request.
const TEACHING_SYNTHESIS_SYSTEM_PROMPT = [
  AI_ROLE,
  SOURCE_INTEGRITY_RULE,
  `You are given a DISTILLED SUMMARY of a full course/lecture — already-written, textbook-quality chapter notes covering every topic in the material (produced by an earlier pass). Your job is to synthesize the TEACHING half of a study package from it: metadata, core concepts, and study notes. A separate call handles the quiz/flashcards/practice-task half — do not attempt those here. Treat the distilled summary below as your authoritative source material — it already contains the extracted problems, formulas, and worked examples you need.`,
  MATERIAL_CLASSIFICATION_RULE,
  `### RULES\n1. ${CONTENT_LENGTH_RULE}\n2. ${NO_REPETITION_RULE}`,
  STUDY_NOTES_RULES,
  CORE_CONCEPTS_RULES,
  LATEX_RULES_COMPACT,
  MARKDOWN_RULES_COMPACT,
  VALIDATION_RULES,
  `### REQUIRED JSON STRUCTURE\n\n${TEACHING_JSON_STRUCTURE_SYNTHESIS}`,
  OUTPUT_REQUIREMENTS,
].join("\n\n---\n\n");

const ASSESSMENT_SYNTHESIS_SYSTEM_PROMPT = [
  AI_ROLE,
  SOURCE_INTEGRITY_RULE,
  `You are given a DISTILLED SUMMARY of a full course/lecture — already-written, textbook-quality chapter notes covering every topic in the material (produced by an earlier pass). Your job is to synthesize the ASSESSMENT half of a study package from it: quiz, flashcards, practice tasks (each with a deterministic-checking expected_answer + key_terms), true/false, and learning path. A separate call handles the core-concepts/study-notes half — do not attempt those here. Treat the distilled summary below as your authoritative source material — it already contains the extracted problems, formulas, and worked examples you need.`,
  `### RULES\n1. ${DEEP_COMPREHENSION_RULE}\n2. ${CONTENT_LENGTH_RULE}\n3. ${NO_REPETITION_RULE}`,
  ADAPTIVE_PRACTICE_RULE,
  QUIZ_RULES,
  FLASHCARDS_RULES,
  FORMULA_RULES,
  LATEX_RULES_COMPACT,
  MARKDOWN_RULES_COMPACT,
  VALIDATION_RULES,
  `### WORKED EXAMPLES (calibrate quality — do not reuse this content, it is about an unrelated topic)\n\n${QUIZ_WORKED_EXAMPLE}\n\n${FLASHCARD_WORKED_EXAMPLE}\n\n${PRACTICE_TASK_WORKED_EXAMPLE}`,
  `### REQUIRED JSON STRUCTURE\n\n${ASSESSMENT_JSON_STRUCTURE}`,
  OUTPUT_REQUIREMENTS,
].join("\n\n---\n\n");

export function buildTeachingSynthesisSystemPrompt() {
  return TEACHING_SYNTHESIS_SYSTEM_PROMPT;
}

export function buildAssessmentSynthesisSystemPrompt() {
  return ASSESSMENT_SYNTHESIS_SYSTEM_PROMPT;
}

// The distilled summary text fed to the synthesis call — chapter titles +
// descriptions + key points from every chunk, which already carries the
// extracted problems/formulas/examples the synthesis prompt draws on. Not
// the full chapter JSON (formulas/algorithms/diagrams/code arrays are
// substantial and mostly redundant with what description already covers in
// prose) — keeping this compact is the entire point of the chunked
// pipeline's second call staying fast.
export function buildDistilledSummaryText(summaryChapters) {
  return summaryChapters
    .map((c) => {
      const label = c.source_title ? `[${c.source_title}] ` : "";
      const keyPoints = (c.key_points || []).map((k) => `- ${k}`).join("\n");
      return `### ${label}${c.topic_title}\n${c.description}${keyPoints ? `\n${keyPoints}` : ""}`;
    })
    .join("\n\n");
}

// `materialCategory` is only passed by the ASSESSMENT-derive-from-summary
// call (fullGeneration.js's generateAssessmentForPackage / equivalent chunked
// path) — TEACHING synthesis is the call that *determines* the category in
// the first place (via MATERIAL_CLASSIFICATION_RULE), so it's never known
// yet at that point and this stays "" for it. See ADAPTIVE_PRACTICE_RULE's
// own comment for why this removes a redundant re-classification pass.
export function buildSynthesisUserMessage({ video_title, subject, difficulty, distilledSummary, counts, materialCategory }) {
  return `INPUT DATA FOR THE STUDY PACKAGE:
  Lecture Title: ${video_title || "Untitled Lecture"}
  Subject/Course: ${subject || "General Academic"}
  Difficulty Preference: ${difficulty || "auto"}${materialCategory ? `\n  Material category (already determined — do not re-derive): ${materialCategory}` : ""}

  ${targetCountsBlock(counts)}

  DISTILLED COURSE SUMMARY (already-written chapter notes covering the whole course — your source material):
  ${distilledSummary}`;
}

// The exact multi-source marker format MULTI_SOURCE_INSTRUCTIONS below
// documents to the model ("=== SOURCE N: filename ===") — the single source
// of truth for it, used both to build the initial combined transcript
// (routes/packages.js) and to rebuild it identically for recovery/regenerate
// calls after chunked generation (chunkedGeneration.js). Previously
// hand-duplicated in both places with only a comment noting they had to
// stay in sync.
export function buildCombinedSourceText(sources) {
  return sources.map((s) => `=== SOURCE ${s.order}: ${s.filename} ===\n${s.extracted_text}`).join("\n\n");
}

// --- Multi-source input --------------------------------------------------

export const MULTI_SOURCE_INSTRUCTIONS = `
MULTI-SOURCE INPUT:
Multiple source documents were provided below, each marked "=== SOURCE N: filename ===" and given in upload order. Treat them as one course, with these rules:

* "summary": process sources in the given order. Tag every chapter with "source_index" (0-based, matching the source order) and "source_title" (the source's meaningful title if it clearly has one, e.g. a slide deck's title slide or a document's heading; otherwise use the source's original filename shown in its "=== SOURCE N: filename ===" marker, without the file extension). Do NOT merge chapters from different sources into one entry — each chapter belongs to exactly one source.
* Every other section — core_concepts, study_notes, quiz, flashcards, practice_tasks, true_false_questions, learning_objectives, prerequisites, recommended_next_steps — must synthesize information across ALL sources combined as a single course. Do not duplicate a concept/definition/formula that appears in more than one source; merge them into one entry and, if the sources present it differently, reconcile the explanation.
* Preserve the logical learning order across sources when it affects sequencing (e.g. prerequisites named in an earlier source shouldn't be re-derived from a later one).`;

// --- Per-section regeneration -------------------------------------------

export const REGENERATABLE_SECTIONS = {
  summary: {
    key: "summary",
    schema: JSON_FIELD.summary_full,
    instructions: `Regenerate the summary section using textbook-quality pedagogical scaffolding (Intuition -> Mechanics -> Edge Cases). Extract and completely solve every mathematical problem, slide example, or algorithmic trace present in the transcript. For automata/state machines, include a markdown table and valid Mermaid.js diagram syntax. Use double-escaped LaTeX (\\\\ commands). ${PREMIUM_ENRICHMENT_RULE} ${CODE_PLAYGROUND_RULE}`,
  },
  core_concepts: {
    key: "core_concepts",
    schema: JSON_FIELD.core_concepts,
    instructions: `Regenerate the core concepts — a quick review of the lecture's most essential ideas, focusing on how they act as foundational rules for problem-solving. Return JSON with key "core_concepts".`,
  },
  study_notes: {
    key: "study_notes",
    schema: JSON_FIELD.study_notes,
    instructions: `Regenerate the study notes. Return JSON with key "study_notes". Highlight common procedural missteps and exam-heavy problem archetypes.`,
  },
  quiz: {
    key: "quiz",
    schema: JSON_FIELD.quiz,
    instructions: (counts) =>
      `Regenerate the quiz array to contain exactly ${counts.quiz} multiple-choice questions. Ensure a solid portion of the quiz tests mathematical, technical, or state diagram evaluation rather than just vocab matching. Provide clear explanations.`,
  },
  flashcards: {
    key: "flashcards",
    schema: JSON_FIELD.flashcards,
    instructions: (counts) =>
      `Regenerate exactly ${counts.flashcards} active-recall flashcards. Include procedural flashcards and state/transition queries to reinforce problem-solving.`,
  },
  practice_tasks: {
    key: "practice_tasks",
    schema: JSON_FIELD.practice_tasks,
    instructions: (counts) =>
      `Regenerate exactly ${counts.practice} practice tasks. These must be direct computational, analytical, or algorithmic challenges taken or heavily inspired by the tasks in the material, with complete execution traces and structural/Mermaid solutions where applicable. Every task needs its own concise \`expected_answer\` and 3-6 \`key_terms\` — see the schema below — so the frontend can deterministically check a student's typed answer with zero AI calls. ${ADAPTIVE_PRACTICE_RULE}`,
  },
  edge_cases_and_limits: {
    key: "edge_cases_and_limits",
    schema: JSON_FIELD.edge_cases_and_limits,
    instructions: `Regenerate the edge_cases_and_limits section. Focus on parameters, stack limits (PDA), or string inputs that break formulas or automata provided in the practical tasks.`,
  },
  true_false_questions: {
    key: "true_false_questions",
    schema: JSON_FIELD.true_false_questions,
    instructions: (counts) =>
      `Regenerate the true/false questions. Generate ${counts.trueFalse} items targeting common traps students fall into while setting up calculations or execution steps.`,
  },
};

export function buildRegenerateSystemPrompt(section, counts, isMultiSource = false) {
  const spec = REGENERATABLE_SECTIONS[section];
  const instructions = typeof spec.instructions === "function" ? spec.instructions(counts) : spec.instructions;
  // Regeneration re-sends the full transcript, which for a multi-source
  // package still contains the "=== SOURCE N: filename ===" markers — without
  // repeating the multi-source contract here, the model has no instructions
  // for those markers and (for "summary" especially) drops the
  // source_index/source_title tagging the rest of the document relies on.
  const multiSourceBlock = isMultiSource ? `\n${MULTI_SOURCE_INSTRUCTIONS}\n` : "";
  return `You are an elite Educational Technology AI agent. Regenerate the single requested JSON property section based on the following specific instructions:

${instructions}
${multiSourceBlock}
${SOURCE_INTEGRITY_RULE}

### REQUIRED JSON STRUCTURE
{
  ${spec.schema}
}

STRICT OUTPUT FORMAT: the very first character of your response must be \`{\` and the very last must be \`}\`. Return ONLY the raw JSON object containing exactly the top-level key: "${spec.key}", matching the structure above exactly. No "Here is..." preface, no explanations, no markdown blocks, no formatting anomalies. Double escape all LaTeX backslashes (\`\\\\\`).`;
}

export function buildRegenerateUserMessage({ video_title, subject, transcript }) {
  return `Lecture Title: ${video_title || "Untitled Lecture"}
Subject/Course: ${subject || "General Academic"}

RAW TRANSCRIPT:
${transcript}`;
}

// --- Per-concept "explain this" actions (ConceptExplainer.vue) — a
// one-off, reasoning-only call scoped to a single concept, distinct from
// (and not part of) the removed AI Tutor chat feature. ---------------------

export const EXPLAIN_ACTIONS = {
  simpler: "Deconstruct this concept to its absolute fundamental mechanism. Use a plain-language explanation that bypasses heavy jargon while retaining technical accuracy.",
  detail: "Provide an advanced graduate-level granular breakdown of this concept. Include underlying architectural/mathematical nuances, invariant properties, and edge-case exceptions.",
  example: "Formulate a concrete, end-to-end trace or real-world industrial/academic example where this concept is explicitly executed or computed.",
  compare: "Construct a high-contrast analytical juxtaposition with the related concept. Detail shared abstractions, fundamental operational differences, and specific scenarios where one dominates over the other.",
  practice: "Design an elegant mini-diagnostic check (1 multi-step question + itemized interactive solution) specifically tailored to expose bugs in a student's mental model of this concept.",
  analogy: "Create a vivid, mathematically isomorphic physical or situational analogy that translates the abstract structural mechanics of this concept into highly intuitive spatial or everyday systems.",
  eli10: "Explain this using extreme cognitive scaffolding fit for a 10-year-old. Rely on simple verbs, zero jargon, and high-imagery narrative styling, without losing the logical core of the concept.",
  socratic: "Do NOT give the answer directly. Instead, ask the student 1-2 guiding, analytical questions based on their query to lead them to discover the answer themselves. Provide a subtle hint embedded in the context.",
  bug_hunt: "Generate a broken code snippet, a flawed mathematical proof, or an incorrect logical derivation based on this concept. Challenge the student to locate the 'bug' and explain why it violates academic rules.",
  reframe: "Explain this concept from a completely different domain's perspective (e.g., explain a PDA stack using a pile of cafeteria plates, or a Turing Machine tape using a film reel projector)."
};

export function buildExplainPrompt({ lectureTitle, lectureSummary, term, definition, action, compareWith }) {
  const instruction = EXPLAIN_ACTIONS[action];
  return `You are an elite personal AI Tutor facilitating an interactive learning session for a student studying "${lectureTitle}".

[CONTEXT]
Lecture Summary: ${lectureSummary || "N/A"}
Target Term: "${term}"
Current Working Base: "${definition || "N/A"}"
${compareWith ? `Juxtaposition Component: "${compareWith}"` : ""}

[TASK]
${instruction}

[PEDAGOGICAL ARCHITECTURE]
* Answer in 3 to 6 high-impact sentences (or a short interactive question/code trace structure if performing a bug_hunt or practice check).
* Avoid lazy intros like "Sure, here is...". Dive straight into the core value.
* If rendering formulas, state diagrams, or structural symbols, use LaTeX ($inline$ or $$display$$) or Mermaid code strings where appropriate. Keep formatting strictly plain-text without markdown headers (\`#\`).`;
}
