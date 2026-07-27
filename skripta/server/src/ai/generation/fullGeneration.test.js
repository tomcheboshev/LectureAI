import { describe, it, expect, vi, beforeEach } from "vitest";

// Mocks the AI-calling boundary (callAi.js), not the AI provider itself —
// this test is about fullGeneration.js's own branching logic (parallel vs
// sequential, what each half's prompt receives), not about validating a
// real model's output. A router keyed on the call `label` lets one mock
// handle teaching, assessment (raw or derived-from-summary), and any
// recovery-triggered "regenerating <section>" call without needing every
// possible section's exact schema hand-written here.
const callAiMock = vi.fn();
vi.mock("./callAi.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, callAi: (...args) => callAiMock(...args) };
});

const { generateStudyPackage } = await import("./fullGeneration.js");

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
  learning_objectives: ["objective"],
  prerequisites: [],
  recommended_next_steps: [],
};

const VALID_ASSESSMENT = {
  quiz: [{ question: "Q?", options: ["A", "B", "C", "D"], correctAnswer: "A", explanation: "Because A is right and B/C/D are tempting but wrong.", difficulty: "easy", concept_tested: "Term" }],
  flashcards: [{ front: "Front", back: "Back", category: "definition", prompt_type: "QA", retention_hint: "hint" }],
  practice_tasks: [{ task: "Do X.", difficulty: "easy", hint: "Start with Y.", solution: "Full solution.", concepts_used: ["Term"] }],
  true_false_questions: [{ statement: "A true statement.", answer: true, explanation: "Because." }],
  short_answer_questions: [{ question: "Explain X.", expected_answer: "Answer.", grading_hint: "Must mention Y." }],
  glossary: [{ term: "Term", meaning: "Meaning." }],
};

function fakeResponse(payload) {
  return { text: JSON.stringify(payload), finishReason: "stop", usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 }, model: "test-model", provider: "test", durationMs: 1 };
}

beforeEach(() => {
  callAiMock.mockReset();
  callAiMock.mockImplementation(async ({ label }) => {
    if (label.startsWith("study package generation (teaching")) return fakeResponse(VALID_TEACHING);
    if (label.startsWith("study package generation (assessment")) return fakeResponse(VALID_ASSESSMENT);
    if (label.startsWith("regenerating ")) {
      const section = label.replace("regenerating ", "");
      const value = { ...VALID_TEACHING, ...VALID_ASSESSMENT }[section];
      return fakeResponse({ [section]: value });
    }
    throw new Error(`Unexpected callAi label in test: ${label}`);
  });
});

describe("generateStudyPackage — parallel vs sequential path selection", () => {
  it("uses the parallel path for a short transcript (both halves consume the raw transcript)", async () => {
    const transcript = "Short transcript. ".repeat(50); // well under SEQUENTIAL_THRESHOLD_CHARS
    await generateStudyPackage({ video_title: "T", subject: "S", transcript });

    const labels = callAiMock.mock.calls.map(([opts]) => opts.label);
    expect(labels).toContain("study package generation (teaching)");
    expect(labels).toContain("study package generation (assessment)");
    expect(labels).not.toContain("study package generation (assessment, derived from teaching summary)");

    // Both halves' messages should reference the raw transcript directly.
    const assessmentCall = callAiMock.mock.calls.find(([opts]) => opts.label === "study package generation (assessment)");
    expect(assessmentCall[0].messages[0].text).toContain(transcript.trim().slice(0, 30));
  });

  it("uses the sequential derive-from-summary path for a long transcript", async () => {
    const transcript = "A much longer transcript sentence. ".repeat(600); // well over SEQUENTIAL_THRESHOLD_CHARS
    await generateStudyPackage({ video_title: "T", subject: "S", transcript });

    const labels = callAiMock.mock.calls.map(([opts]) => opts.label);
    expect(labels).toContain("study package generation (teaching)");
    expect(labels).toContain("study package generation (assessment, derived from teaching summary)");
    expect(labels).not.toContain("study package generation (assessment)");

    // The derived-assessment call's message must NOT contain the raw
    // transcript (the whole point of the change) but MUST contain the
    // teaching chapter's own content (the distilled summary).
    const derivedCall = callAiMock.mock.calls.find(([opts]) => opts.label === "study package generation (assessment, derived from teaching summary)");
    expect(derivedCall[0].messages[0].text).not.toContain(transcript.trim().slice(0, 50));
    expect(derivedCall[0].messages[0].text).toContain(VALID_CHAPTER.topic_title);
  });

  it("falls back to raw-transcript assessment generation if teaching fails on the sequential path", async () => {
    const transcript = "A much longer transcript sentence. ".repeat(600);
    callAiMock.mockImplementation(async ({ label }) => {
      if (label.startsWith("study package generation (teaching")) throw Object.assign(new Error("permanent failure"), { permanent: true });
      if (label.startsWith("study package generation (assessment)")) return fakeResponse(VALID_ASSESSMENT);
      if (label.startsWith("regenerating ")) {
        const section = label.replace("regenerating ", "");
        return fakeResponse({ [section]: { ...VALID_TEACHING, ...VALID_ASSESSMENT }[section] });
      }
      throw new Error(`Unexpected callAi label in test: ${label}`);
    });

    const pkg = await generateStudyPackage({ video_title: "T", subject: "S", transcript });

    const labels = callAiMock.mock.calls.map(([opts]) => opts.label);
    expect(labels).toContain("study package generation (assessment)"); // fell back to raw transcript, not derived
    expect(pkg.quiz?.length).toBeGreaterThan(0); // assessment content still made it into the package
  });
});
