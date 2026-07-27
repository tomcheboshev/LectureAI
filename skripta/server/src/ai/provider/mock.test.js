import { describe, it, expect } from "vitest";
import { chatComplete, isConfigured, getConfiguredModel, getFallbackModel } from "./mock.js";
import { validateSections, validateSectionValue } from "../pipeline/packageValidator.js";
import { suggestedCounts, targetCountsBlock } from "../../prompt/counts.js";

// Confirms the mock provider (AI_PROVIDER=mock) returns JSON that survives
// the exact same soft-validation pipeline a real openrouter response goes
// through — not just "parses as JSON," but "packageValidator.js is happy
// with it," which is the actual bar generateStudyPackage's caller needs
// cleared for a package to save as status:"completed" without triggering
// the recovery/regeneration path.

describe("mock provider — interface", () => {
  it("exposes the same neutral surface as every other provider", () => {
    expect(isConfigured()).toBe(true);
    expect(typeof getConfiguredModel()).toBe("string");
    expect(typeof getFallbackModel()).toBe("string");
  });
});

describe("mock provider — teaching-shaped call", () => {
  it("returns a JSON object that validateSections accepts as a valid summary/study_notes", async () => {
    const response = await chatComplete({
      system: "irrelevant for this call",
      messages: [{ role: "user", text: "some transcript" }],
      maxTokens: 9000,
      label: "study package generation (teaching)",
    });
    expect(response.finishReason).toBe("stop");
    const data = JSON.parse(response.text);
    expect(Array.isArray(data.summary)).toBe(true);
    expect(data.summary.length).toBeGreaterThan(0);

    const counts = suggestedCounts(500);
    const { sections } = validateSections({ ...data, quiz: [], flashcards: [], practice_tasks: [], true_false_questions: [], core_concepts: data.core_concepts }, counts);
    expect(sections.summary.ok).toBe(true);
    expect(sections.study_notes.ok).toBe(true);
    expect(sections.core_concepts.ok).toBe(true);
  });
});

describe("mock provider — assessment-shaped call", () => {
  it("returns counts matching the targetCountsBlock embedded in the user message, and passes validateSections", async () => {
    const counts = suggestedCounts(500); // smallest tier
    const userMessage = `INPUT DATA...\n${targetCountsBlock(counts)}\nRAW TRANSCRIPT:\nsome transcript`;
    const response = await chatComplete({
      system: "irrelevant for this call",
      messages: [{ role: "user", text: userMessage }],
      maxTokens: 9000,
      label: "study package generation (assessment)",
    });
    const data = JSON.parse(response.text);
    expect(data.quiz.length).toBe(counts.quiz);
    expect(data.flashcards.length).toBe(counts.flashcards);
    expect(data.practice_tasks.length).toBe(counts.practice);

    const { sections } = validateSections({ summary: [{ topic_title: "x", description: "y" }], study_notes: {}, core_concepts: [{ term: "a", definition: "b" }], ...data }, counts);
    expect(sections.quiz.ok).toBe(true);
    expect(sections.flashcards.ok).toBe(true);
    expect(sections.practice_tasks.ok).toBe(true);
    expect(sections.true_false_questions.ok).toBe(true);
  });
});

describe("mock provider — chunk and section-regeneration calls", () => {
  it("returns a valid chunk-shaped summary for a 'summarizing ...' label", async () => {
    const response = await chatComplete({ messages: [{ role: "user", text: "chunk text" }], maxTokens: 7000, label: 'summarizing "file.txt"' });
    const data = JSON.parse(response.text);
    expect(Array.isArray(data.summary)).toBe(true);
    expect(data.summary[0].topic_title).toBeTruthy();
    expect(Array.isArray(data.transcription_corrections)).toBe(true);
  });

  it("returns exactly the requested top-level key for a 'regenerating <section>' label", async () => {
    const response = await chatComplete({ system: "prose instructions only", messages: [{ role: "user", text: "transcript" }], maxTokens: 8000, label: "regenerating quiz" });
    const data = JSON.parse(response.text);
    expect(Object.keys(data)).toEqual(["quiz"]);
    const counts = suggestedCounts(500);
    const value = validateSectionValue("quiz", data.quiz, counts);
    expect(value.length).toBeGreaterThan(0);
  });
});

describe("mock provider — plain-text calls", () => {
  it("returns plain (non-JSON) text for image extraction / explain labels", async () => {
    for (const label of ["image extraction", "concept explanation"]) {
      const response = await chatComplete({ messages: [{ role: "user", text: "hi" }], maxTokens: 100, label });
      expect(() => JSON.parse(response.text)).toThrow();
      expect(response.text.length).toBeGreaterThan(0);
    }
  });
});
