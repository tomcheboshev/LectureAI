import { describe, it, expect, vi, beforeEach } from "vitest";

const logWarningMock = vi.fn();
vi.mock("../../utils/logger.js", () => ({ logWarning: (...args) => logWarningMock(...args) }));

const { validateSections, validateSectionValue, logValidationWarnings } = await import("./packageValidator.js");

// A minimal-but-complete counts object matching what suggestedCounts()
// would produce, sized so a 5-item array is "within range" for every
// count-scaled section below.
const counts = { quiz: 5, flashcards: 5, practice: 5, trueFalse: 5 };

function fiveOf(factory) {
  return Array.from({ length: 5 }, (_, i) => factory(i));
}

const validQuiz = fiveOf((i) => ({
  question: `Question ${i}?`,
  options: ["a", "b", "c", "d"],
  correctAnswer: "a",
  explanation: "Because a is correct.",
}));
const validFlashcards = fiveOf((i) => ({ front: `Front ${i}`, back: `Back ${i}` }));
const validTrueFalse = fiveOf((i) => ({ statement: `Statement ${i}`, answer: true, explanation: "Why" }));
const validPractice = fiveOf((i) => ({ task: `Task ${i}`, solution: `Solution ${i}`, expected_answer: `A${i}`, key_terms: [`term${i}`] }));
const validCoreConcepts = fiveOf((i) => ({ term: `Term${i}`, definition: `Definition ${i}` }));

function fullyValidPackage() {
  return {
    metadata: { material_category: "Programming" },
    summary: [{ topic_title: "Chapter 1", description: "A full chapter description." }],
    study_notes: { main_ideas: ["idea"], important_details: [] },
    quiz: validQuiz,
    flashcards: validFlashcards,
    true_false_questions: validTrueFalse,
    practice_tasks: validPractice,
    core_concepts: validCoreConcepts,
  };
}

describe("validateSections", () => {
  it("throws only when the top-level response isn't a usable object at all", () => {
    expect(() => validateSections(null, counts)).toThrow("did not return a usable study package object");
    expect(() => validateSections("a string", counts)).toThrow("did not return a usable study package object");
    expect(() => validateSections(undefined, counts)).toThrow("did not return a usable study package object");
  });

  it("marks every section ok for a fully well-formed package", () => {
    const { sections } = validateSections(fullyValidPackage(), counts);
    expect(sections.summary.ok).toBe(true);
    expect(sections.study_notes.ok).toBe(true);
    expect(sections.quiz.ok).toBe(true);
    expect(sections.flashcards.ok).toBe(true);
    expect(sections.true_false_questions.ok).toBe(true);
    expect(sections.practice_tasks.ok).toBe(true);
    expect(sections.core_concepts.ok).toBe(true);
  });

  // This is the entire point of the soft-validation redesign documented at
  // the top of packageValidator.js: one bad section must never cost the
  // other, genuinely good sections.
  it("never throws for a bad section — flags it in the report and keeps validating the rest", () => {
    const pkg = fullyValidPackage();
    pkg.quiz = [{ question: "no options or correctAnswer" }]; // every item malformed
    const { pkg: result, sections } = validateSections(pkg, counts);
    expect(sections.quiz.ok).toBe(false);
    expect(sections.quiz.reason).toMatch(/no valid items/);
    // Every other section is untouched by the quiz section being broken.
    expect(sections.flashcards.ok).toBe(true);
    expect(sections.core_concepts.ok).toBe(true);
    expect(result.quiz).toEqual([]); // still returns a valid (empty) array, not the broken input
  });

  it("flags a section whose item count is wildly outside the target range", () => {
    const pkg = fullyValidPackage();
    pkg.quiz = [validQuiz[0]]; // 1 item against a target of 5 — below the withinRange floor
    const { sections } = validateSections(pkg, counts);
    expect(sections.quiz.ok).toBe(false);
    expect(sections.quiz.reason).toMatch(/expected roughly/);
  });

  it("defaults a missing/malformed summary to an empty array and flags it, without throwing", () => {
    const pkg = fullyValidPackage();
    delete pkg.summary;
    const { pkg: result, sections } = validateSections(pkg, counts);
    expect(result.summary).toEqual([]);
    expect(sections.summary.ok).toBe(false);
  });

  it("drops a chapter image referencing an id outside the supplied images manifest", () => {
    const pkg = fullyValidPackage();
    pkg.summary[0].images = [{ id: "IMG_HALLUCINATED", caption: "x", explanation: "y" }];
    const { pkg: result } = validateSections(pkg, counts, [{ id: "IMG0" }]);
    expect(result.summary[0].images).toEqual([]);
  });

  it("keeps a chapter image whose id was actually offered in the images manifest", () => {
    const pkg = fullyValidPackage();
    pkg.summary[0].images = [{ id: "IMG0", caption: "x", explanation: "y" }];
    const { pkg: result } = validateSections(pkg, counts, [{ id: "IMG0" }]);
    expect(result.summary[0].images).toHaveLength(1);
  });

  it("defaults every auxiliary field to a safe empty value when absent", () => {
    const { pkg: result } = validateSections(fullyValidPackage(), counts);
    expect(result.study_scaffolding).toEqual({ mental_model_anchor: "", cognitive_roadmap: [], retention_strategy: "" });
    expect(result.edge_cases_and_limits).toEqual([]);
    expect(result.learning_objectives).toEqual([]);
    expect(result.transcription_corrections).toEqual([]);
  });
});

describe("validateSectionValue", () => {
  it("throws when the regenerated section is missing entirely", () => {
    expect(() => validateSectionValue("quiz", undefined, counts)).toThrow(/missing the "quiz" section/);
    expect(() => validateSectionValue("quiz", null, counts)).toThrow(/missing the "quiz" section/);
  });

  it("repairs and accepts a valid array-shaped section", () => {
    const result = validateSectionValue("flashcards", validFlashcards, counts);
    expect(result).toHaveLength(5);
  });

  it("throws if every item in an array-shaped section is unusable after repair", () => {
    expect(() => validateSectionValue("quiz", [{ question: "no options" }], counts)).toThrow(/no valid items/);
  });

  it("throws if a repaired array-shaped section's count is wildly outside the target range", () => {
    expect(() => validateSectionValue("quiz", [validQuiz[0]], counts)).toThrow(/expected roughly/);
  });

  it("throws for a non-array value where an array is required", () => {
    expect(() => validateSectionValue("quiz", { not: "an array" }, counts)).toThrow(/must be an array/);
  });

  it("requires a non-empty array for summary", () => {
    expect(() => validateSectionValue("summary", [], counts)).toThrow(/must be a non-empty array/);
    expect(validateSectionValue("summary", [{ topic_title: "x" }], counts)).toHaveLength(1);
  });

  it("passes through study_notes/edge_cases_and_limits without item-level repair", () => {
    const notes = { main_ideas: ["x"] };
    expect(validateSectionValue("study_notes", notes, counts)).toBe(notes);
  });
});

describe("logValidationWarnings", () => {
  beforeEach(() => logWarningMock.mockReset());

  it("does nothing when there are no warnings", () => {
    logValidationWarnings([], { packageId: "p1" });
    logValidationWarnings(undefined, { packageId: "p1" });
    expect(logWarningMock).not.toHaveBeenCalled();
  });

  it("logs a single summary warning (not one per line) with the full list in context", () => {
    const warnings = ["chapter formulas: 2 entries with malformed LaTeX dropped.", "study_notes missing or malformed — defaulted."];
    logValidationWarnings(warnings, { packageId: "p1", ownerId: "u1" });

    expect(logWarningMock).toHaveBeenCalledTimes(1);
    const [message, context] = logWarningMock.mock.calls[0];
    expect(message).toMatch(/2 warning/);
    expect(context).toEqual({ packageId: "p1", ownerId: "u1", warnings });
  });
});
