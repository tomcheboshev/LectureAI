import { describe, it, expect, vi, beforeEach } from "vitest";

// Mocks the AI-calling boundary (callAi.js), not the AI provider itself —
// these tests are about generateTeachingOnly/generateAssessmentForPackage's
// own logic (what each call receives, how results get validated/merged),
// not about validating a real model's output.
const callAiMock = vi.fn();
vi.mock("./callAi.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, callAi: (...args) => callAiMock(...args) };
});

const { generateTeachingOnly, generateAssessmentForPackage } = await import("./fullGeneration.js");

const VALID_CHAPTER = {
  source_index: 0,
  source_title: "",
  timestamp: 0,
  topic_title: "Test Topic",
  key_idea: "The one thing to remember.",
  description: "A sufficiently detailed **description** of the topic for validation purposes, covering the mechanics in full.",
  easy_explanation: "Explained simply for a beginner.",
  advanced_explanation: "A deeper nuance for advanced students.",
  real_world_analogy: "Like something familiar.",
  memory_trick: "A mnemonic.",
  common_mistakes: ["A common mistake."],
  exam_tip: "Watch out for this on exams.",
  formulas: [],
  algorithms_or_processes: [],
  diagrams_or_tables_explained: [],
  code_explained: [],
  code_examples: [],
  examples: ["A worked example."],
  key_points: ["A key point."],
  images: [],
};

const VALID_TEACHING = {
  metadata: { video_title: "Test", subject: "Testing", material_category: "Other", estimated_level: "beginner", estimated_duration_minutes: 10, content_type: "lecture", language_detected: "English", transcript_quality: "high", short_description: "A test package." },
  summary: [VALID_CHAPTER],
  full_lecture_summary: "A full summary of the lecture content for testing purposes.",
  core_concepts: [{ term: "Term", definition: "A definition.", why_it_matters: "It matters because.", related_concepts: [], common_mistakes: "A mistake.", example: "An example.", memory_trick: "" }],
  study_notes: { main_ideas: ["idea"], important_details: ["detail"], formulas_or_rules: [], processes_or_steps: [], comparisons: [], common_misunderstandings: [], exam_focus: ["focus"] },
  transcription_corrections: [],
  chatbot_context: { lecture_overview: "overview", key_takeaways: ["k"], important_terms: ["t"], rules_formulas_or_methods: [], student_confusion_points: [] },
};

// withinRange()'s minimum is always >= 2 items regardless of the target
// count (see sectionValidators.js) — every scaled array below needs at
// least 2 entries or it fails count validation and triggers recovery
// regardless of content quality, which would defeat tests that want to
// isolate ONE section's recovery behavior.
const VALID_ASSESSMENT = {
  quiz: [
    { question: "Q1?", options: ["A", "B", "C", "D"], correctAnswer: "A", explanation: "Because A is right and B/C/D are tempting but wrong.", difficulty: "easy", concept_tested: "Term" },
    { question: "Q2?", options: ["A", "B", "C", "D"], correctAnswer: "B", explanation: "Because B is right and the others are tempting but wrong.", difficulty: "medium", concept_tested: "Term" },
  ],
  flashcards: [
    { front: "Front 1", back: "Back 1", category: "definition", prompt_type: "QA", retention_hint: "hint" },
    { front: "Front 2", back: "Back 2", category: "definition", prompt_type: "QA", retention_hint: "hint" },
  ],
  practice_tasks: [
    { task: "Do X.", difficulty: "easy", hint: "Start with Y.", solution: "Full solution.", concepts_used: ["Term"] },
    { task: "Do Z.", difficulty: "medium", hint: "Start with W.", solution: "Full solution.", concepts_used: ["Term"] },
  ],
  true_false_questions: [
    { statement: "A true statement.", answer: true, explanation: "Because." },
    { statement: "A false statement.", answer: false, explanation: "Because." },
  ],
  short_answer_questions: [
    { question: "Explain X.", expected_answer: "Answer.", grading_hint: "Must mention Y." },
    { question: "Explain Z.", expected_answer: "Answer.", grading_hint: "Must mention W." },
  ],
  glossary: [
    { term: "Term1", meaning: "Meaning1." },
    { term: "Term2", meaning: "Meaning2." },
  ],
  learning_objectives: ["objective"],
  prerequisites: [],
  recommended_next_steps: [],
};

function fakeResponse(payload) {
  return { text: JSON.stringify(payload), finishReason: "stop", usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 }, model: "test-model", provider: "test", durationMs: 1 };
}

beforeEach(() => {
  callAiMock.mockReset();
  callAiMock.mockImplementation(async ({ label }) => {
    if (label === "study package generation (teaching)") return fakeResponse(VALID_TEACHING);
    if (label === "study package generation (assessment, derived from teaching summary)") return fakeResponse(VALID_ASSESSMENT);
    if (label.startsWith("regenerating ")) {
      const section = label.replace("regenerating ", "");
      const value = { ...VALID_TEACHING, ...VALID_ASSESSMENT }[section];
      return fakeResponse({ [section]: value });
    }
    throw new Error(`Unexpected callAi label in test: ${label}`);
  });
});

describe("generateTeachingOnly", () => {
  it("generates only the teaching half — assessment fields are absent, not defaulted-and-flagged", async () => {
    const pkg = await generateTeachingOnly({ video_title: "T", subject: "S", transcript: "A transcript. ".repeat(20) });

    expect(callAiMock).toHaveBeenCalledTimes(1);
    expect(callAiMock.mock.calls[0][0].label).toBe("study package generation (teaching)");

    expect(pkg.summary?.[0]?.topic_title).toBe("Test Topic");
    expect(pkg.core_concepts?.length).toBeGreaterThan(0);
    // Never generated this call — must not have been silently defaulted to
    // [] and then merged, which would look identical to "no content yet"
    // but would come from the wrong place (validateSections defaulting a
    // field vs. it genuinely never having been asked for).
    expect(pkg.quiz).toBeUndefined();
    expect(pkg.flashcards).toBeUndefined();
  });
});

describe("generateAssessmentForPackage", () => {
  it("derives assessment content from the given summary, not a raw transcript", async () => {
    const transcript = "The original raw transcript text that should not appear in the assessment prompt. ".repeat(50);
    const pkg = await generateAssessmentForPackage({ summary: [VALID_CHAPTER], video_title: "T", subject: "S", transcript });

    expect(callAiMock.mock.calls.some(([opts]) => opts.label === "study package generation (assessment, derived from teaching summary)")).toBe(true);
    const assessmentCall = callAiMock.mock.calls.find(([opts]) => opts.label === "study package generation (assessment, derived from teaching summary)");
    expect(assessmentCall[0].messages[0].text).not.toContain(transcript.trim().slice(0, 50));
    expect(assessmentCall[0].messages[0].text).toContain(VALID_CHAPTER.topic_title);

    expect(pkg.quiz?.length).toBeGreaterThan(0);
    expect(pkg.flashcards?.length).toBeGreaterThan(0);
    // Teaching-owned fields must NOT appear in an assessment-only result —
    // merging this back into an existing document must never be able to
    // clobber the already-saved teaching content with empty defaults.
    expect(pkg.chatbot_context).toBeUndefined();
    expect(pkg.study_scaffolding).toBeUndefined();
    expect(pkg.summary).toBeUndefined();
  });

  it("throws a clear, user-facing error if given no summary to derive from", async () => {
    await expect(generateAssessmentForPackage({ summary: [], video_title: "T", subject: "S", transcript: "x" })).rejects.toThrow(/no summary content/);
    expect(callAiMock).not.toHaveBeenCalled();
  });

  it("falls back to per-section recovery (raw transcript) if a returned section fails validation", async () => {
    callAiMock.mockImplementation(async ({ label }) => {
      if (label === "study package generation (assessment, derived from teaching summary)") {
        // Quiz comes back empty — should trigger recovery for "quiz" only.
        return fakeResponse({ ...VALID_ASSESSMENT, quiz: [] });
      }
      if (label === "regenerating quiz") return fakeResponse({ quiz: VALID_ASSESSMENT.quiz });
      throw new Error(`Unexpected callAi label in test: ${label}`);
    });

    const pkg = await generateAssessmentForPackage({ summary: [VALID_CHAPTER], video_title: "T", subject: "S", transcript: "raw transcript" });
    expect(pkg.quiz?.length).toBeGreaterThan(0); // recovered
    expect(pkg.flashcards?.length).toBeGreaterThan(0); // untouched, still fine
  });
});
