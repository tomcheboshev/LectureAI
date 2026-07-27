// ============================================================================
// Deterministic mock AI provider — selected via AI_PROVIDER=mock, NEVER the
// default (see provider/index.js). Exists solely so E2E tests (client/e2e/)
// can drive the real upload -> extraction -> generation -> validation ->
// save pipeline end-to-end without a real network call, real cost, or
// nondeterministic model output. It returns small, fast, STRUCTURALLY VALID
// fixture content (right fields, right types, non-empty arrays where
// packageValidator.js requires them) — never "good" content, since nothing
// here is meant to be read, only to prove the pipeline's plumbing works.
//
// Call-type detection: every caller in ai/generation/ passes a distinctive
// `label` (see callAi.js call sites) — "study package generation
// (teaching|assessment)" for the full path, "study package synthesis
// (teaching|assessment)" for the chunked path's synthesis step, "summarizing
// <source>" for a chunk's per-source chapter call, "regenerating <section>"
// for a single-section (re)generation, and "image extraction"/"concept
// explanation" for the two one-off plain-text calls. Branching on `label`
// (not `system`, which is long and would need substring matching anyway) is
// the simplest reliable way to answer "what shape of JSON — if any — does
// this specific call expect back."
// ============================================================================

import { estimateTokensFromChars } from "./openrouter.js";

const MODEL_NAME = "mock-deterministic-v1";

// ----------------------------------------------------------------------------
// Fixture builders — one function per schema.js field fragment, kept in the
// same shape/order as CHAPTER_CORE_FIELDS / JSON_FIELD so a schema change
// there is easy to notice needs a matching change here.
// ----------------------------------------------------------------------------

function repeat(fn, n) {
  return Array.from({ length: Math.max(0, n) }, (_, i) => fn(i));
}

function makeChapter(i, { withSource = false, sourceIndex = 0, sourceTitle = null } = {}) {
  return {
    ...(withSource ? { source_index: sourceIndex, source_title: sourceTitle, timestamp: 0 } : {}),
    topic_title: `Mock Chapter ${i + 1}`,
    key_idea: `The single most important takeaway from mock chapter ${i + 1}.`,
    description: `**Mock description** for chapter ${i + 1} — deterministic fixture content produced by the mock AI provider (AI_PROVIDER=mock) for E2E testing. It exists only to be structurally valid, not informative.`,
    easy_explanation: `In plain terms, mock chapter ${i + 1} covers one basic idea, explained simply.`,
    advanced_explanation: `Going a bit deeper, mock chapter ${i + 1} connects to a related, more advanced idea.`,
    real_world_analogy: `Mock chapter ${i + 1} is like a familiar everyday process.`,
    memory_trick: `Remember mock chapter ${i + 1} with a short made-up mnemonic.`,
    common_mistakes: [`A common mistake students make with mock chapter ${i + 1}.`],
    exam_tip: `Mock chapter ${i + 1} tends to be tested with a direct question.`,
    formulas: [],
    algorithms_or_processes: [`Step 1 of mock chapter ${i + 1}.`, `Step 2 of mock chapter ${i + 1}.`],
    diagrams_or_tables_explained: [],
    code_explained: [],
    code_examples: [],
    examples: [`A fully worked example for mock chapter ${i + 1}.`],
    key_points: [`Key point A of mock chapter ${i + 1}.`, `Key point B of mock chapter ${i + 1}.`],
    images: [],
  };
}

const makeQuizItem = (i) => ({
  question: `Mock quiz question ${i + 1}?`,
  options: ["Option A", "Option B", "Option C", "Option D"],
  correctAnswer: "Option A",
  explanation: `Option A is correct — deterministic mock explanation ${i + 1}.`,
  difficulty: "easy",
  concept_tested: `Mock concept ${i + 1}`,
});

const makeFlashcard = (i) => ({
  front: `Mock flashcard front ${i + 1}`,
  back: `Mock flashcard back ${i + 1}`,
  category: "definition",
  prompt_type: "QA",
  retention_hint: `Mock mnemonic ${i + 1}`,
});

const makePracticeTask = (i) => ({
  task: `Mock practice task ${i + 1}`,
  difficulty: "easy",
  hint: `Hint for mock practice task ${i + 1}`,
  expected_answer: `Mock expected answer ${i + 1}.`,
  key_terms: [`mock-term-${i + 1}a`, `mock-term-${i + 1}b`],
  solution: `Step-by-step mock solution for practice task ${i + 1}.`,
  concepts_used: [`Mock concept ${i + 1}`],
});

const makeTrueFalse = (i) => ({
  statement: `Mock true/false statement ${i + 1}.`,
  answer: i % 2 === 0,
  explanation: `Mock explanation ${i + 1}.`,
});

const makeCoreConcept = (i) => ({
  term: `Mock Core Concept ${i + 1}`,
  definition: `Definition of mock core concept ${i + 1}.`,
  why_it_matters: `Mock core concept ${i + 1} matters because deterministic fixtures need a reason field.`,
  related_concepts: [],
  common_mistakes: `A common exam trap for mock core concept ${i + 1}.`,
  example: `Example illustrating mock core concept ${i + 1}.`,
  memory_trick: null,
});

function makeMetadata() {
  return {
    video_title: "Mock Lecture",
    subject: "General Academic",
    material_category: "Other",
    estimated_level: "beginner",
    estimated_duration_minutes: 10,
    content_type: "lecture",
    language_detected: "English",
    transcript_quality: "high",
    short_description: "Deterministic mock study package fixture, generated by AI_PROVIDER=mock for E2E testing.",
  };
}

function makeStudyScaffolding() {
  return {
    mental_model_anchor: "Treat this material as a short, structured checklist.",
    cognitive_roadmap: ["Understand the basics", "Apply the core ideas", "Practice retrieval"],
    retention_strategy: "Active recall via the flashcards and quiz.",
  };
}

function makeStudyNotes() {
  return {
    main_ideas: ["Mock main idea one.", "Mock main idea two."],
    important_details: ["Mock important detail one."],
    formulas_or_rules: [],
    processes_or_steps: ["Mock step one.", "Mock step two."],
    comparisons: [],
    common_misunderstandings: ["Mock common misunderstanding one."],
    exam_focus: ["Mock exam focus one."],
  };
}

// ----------------------------------------------------------------------------
// Per-call-shape payload builders
// ----------------------------------------------------------------------------

function buildTeachingFull() {
  return {
    metadata: makeMetadata(),
    study_scaffolding: makeStudyScaffolding(),
    summary: [makeChapter(0, { withSource: true })],
    edge_cases_and_limits: [],
    full_lecture_summary: "A deterministic mock summary of the (fixture) lecture material, used only to satisfy schema validation during E2E testing.",
    core_concepts: repeat(makeCoreConcept, 3),
    study_notes: makeStudyNotes(),
    transcription_corrections: [],
  };
}

function buildTeachingSynthesis() {
  return {
    metadata: makeMetadata(),
    study_scaffolding: makeStudyScaffolding(),
    edge_cases_and_limits: [],
    full_lecture_summary: "A deterministic mock synthesis summary, used only to satisfy schema validation during E2E testing.",
    core_concepts: repeat(makeCoreConcept, 3),
    study_notes: makeStudyNotes(),
  };
}

// Every full/synthesis ASSESSMENT-shaped user message embeds
// prompt/counts.js's targetCountsBlock() verbatim ("- quiz: N ...", etc.) —
// parsing those exact counts out (rather than guessing a fixed number) means
// the mock always returns a count packageValidator.js's withinRange() will
// accept, regardless of how big the E2E fixture transcript is.
const COUNT_PATTERNS = {
  quiz: /-\s*quiz:\s*(\d+)/i,
  flashcards: /-\s*flashcards:\s*(\d+)/i,
  practice: /-\s*practice_tasks:\s*(\d+)/i,
  trueFalse: /-\s*true_false_questions:\s*(\d+)/i,
};

// Matches prompt/counts.js's smallest tier (COUNT_TIERS[0]) — a safe
// fallback for calls that don't embed a targetCountsBlock (e.g. a
// section-regeneration call, which states its count inline in prose instead).
const DEFAULT_COUNTS = { quiz: 4, flashcards: 5, practice: 2, trueFalse: 3 };

function parseCounts(text) {
  const counts = { ...DEFAULT_COUNTS };
  for (const [key, pattern] of Object.entries(COUNT_PATTERNS)) {
    const match = pattern.exec(text || "");
    if (match) counts[key] = parseInt(match[1], 10);
  }
  return counts;
}

function buildAssessment(counts) {
  return {
    quiz: repeat(makeQuizItem, counts.quiz),
    flashcards: repeat(makeFlashcard, counts.flashcards),
    practice_tasks: repeat(makePracticeTask, counts.practice),
    true_false_questions: repeat(makeTrueFalse, counts.trueFalse),
    learning_objectives: ["Analyze the mock material's core structure.", "Solve a mock practice problem end to end."],
    prerequisites: ["None — this is fixture content."],
    recommended_next_steps: ["Review the mock flashcards.", "Attempt the mock practice tasks."],
  };
}

function buildChunk() {
  return {
    summary: [makeChapter(0)],
    transcription_corrections: [],
  };
}

// Section regeneration (REGENERATABLE_SECTIONS in prompt/builders.js) always
// returns exactly one top-level key matching the requested section name.
function buildSectionValue(section, counts) {
  switch (section) {
    case "summary":
      return [makeChapter(0, { withSource: true })];
    case "core_concepts":
      return repeat(makeCoreConcept, 3);
    case "study_notes":
      return makeStudyNotes();
    case "quiz":
      return repeat(makeQuizItem, counts.quiz);
    case "flashcards":
      return repeat(makeFlashcard, counts.flashcards);
    case "practice_tasks":
      return repeat(makePracticeTask, counts.practice);
    case "edge_cases_and_limits":
      return [{ scenario: "A mock boundary condition.", behavior: "A mock description of how it's handled.", fix_or_mitigation: "A mock mitigation." }];
    case "true_false_questions":
      return repeat(makeTrueFalse, counts.trueFalse);
    default:
      return [];
  }
}

// ----------------------------------------------------------------------------
// Label classification — see the file-header comment for why `label` (not
// `system`) is the dispatch key.
// ----------------------------------------------------------------------------

function classifyLabel(label) {
  const l = label || "";
  if (l.startsWith("study package generation (teaching)")) return { kind: "teaching_full" };
  if (l.startsWith("study package generation (assessment)")) return { kind: "assessment" };
  if (l.startsWith("study package synthesis (teaching)")) return { kind: "teaching_synthesis" };
  if (l.startsWith("study package synthesis (assessment)")) return { kind: "assessment" };
  if (l.startsWith("summarizing ")) return { kind: "chunk" };
  if (l.startsWith("regenerating ")) return { kind: "section", section: l.slice("regenerating ".length) };
  // "image extraction", "concept explanation", "chat reply", and anything
  // else unrecognized all fall through to a plain-text response — none of
  // these three real call sites pass `responseFormat: "json"` (see
  // chatAndExplain.js), so plain text is the structurally correct response.
  return { kind: "text" };
}

function buildResponseText(label, system, userText) {
  const { kind, section } = classifyLabel(label);
  switch (kind) {
    case "teaching_full":
      return JSON.stringify(buildTeachingFull());
    case "teaching_synthesis":
      return JSON.stringify(buildTeachingSynthesis());
    case "assessment":
      return JSON.stringify(buildAssessment(parseCounts(userText)));
    case "chunk":
      return JSON.stringify(buildChunk());
    case "section":
      return JSON.stringify({ [section]: buildSectionValue(section, parseCounts(system)) });
    default:
      return `Mock AI response (AI_PROVIDER=mock, label="${label}") — deterministic placeholder text for E2E testing.`;
  }
}

// ----------------------------------------------------------------------------
// Public provider surface — must match every other entry in
// provider/index.js's PROVIDERS map exactly (see that file's header comment).
// ----------------------------------------------------------------------------

export function isConfigured() {
  // Always "configured" once selected — there's no external credential to
  // be missing. Selection itself (AI_PROVIDER=mock) is the opt-in.
  return true;
}

export function getConfiguredModel() {
  return MODEL_NAME;
}

export function getFallbackModel() {
  return MODEL_NAME;
}

export async function chatComplete({ system, messages, maxTokens, timeoutMs, responseFormat, label = "AI request" } = {}) {
  const startedAt = Date.now();
  const userText = (messages || []).map((m) => m.text || "").join("\n");
  const text = buildResponseText(label, system, userText);
  const durationMs = Date.now() - startedAt;

  return {
    text,
    finishReason: "stop",
    usage: {
      promptTokens: estimateTokensFromChars((system?.length || 0) + userText.length),
      completionTokens: estimateTokensFromChars(text.length),
      totalTokens: estimateTokensFromChars((system?.length || 0) + userText.length + text.length),
    },
    model: MODEL_NAME,
    provider: "mock",
    durationMs,
  };
}

// Not exercised by any current call site (see openrouter.js's own comment on
// chatCompleteStream — nothing in this app's generation pipeline streams
// yet), but implemented for interface completeness: synchronously "streams"
// the whole response as one delta.
export async function chatCompleteStream(opts, onDelta) {
  const result = await chatComplete({ ...opts, responseFormat: undefined });
  onDelta?.(result.text);
  return result;
}
