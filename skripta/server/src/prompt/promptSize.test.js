import { describe, it, expect } from "vitest";
import {
  TEACHING_SYSTEM_PROMPT,
  buildSummaryChunkSystemPrompt,
  buildTeachingSynthesisSystemPrompt,
  buildAssessmentSynthesisSystemPrompt,
} from "./builders.js";

// Regression guard for the Phase 2 prompt-compression work (see
// docs/superpowers/specs/2026-07-30-prompt-compression-design.md). These
// composed prompts are deterministic string concatenations (no randomness),
// so exact char-count ceilings are a meaningful, non-flaky signal: a
// ceiling breach means someone added text back without deliberately
// updating this test, not an environment/model difference.
//
// Pre-compression baseline (measured before this phase): teaching 33,978 /
// chunk 22,244 / teaching-synthesis 11,642 / assessment-synthesis 16,157
// chars. The chunk prompt is the highest-leverage target since it fires
// once per chunk work-item, not once per generation.
const CEILINGS = {
  teaching: 33978,
  chunk: 18000,
  teachingSynthesis: 11000,
  assessmentSynthesis: 15700,
};

describe("composed prompt sizes stay compressed", () => {
  it("TEACHING_SYSTEM_PROMPT is below its pre-compression baseline", () => {
    expect(TEACHING_SYSTEM_PROMPT.length).toBeLessThan(CEILINGS.teaching);
  });

  it("the chunk prompt (highest call frequency) is meaningfully compressed", () => {
    expect(buildSummaryChunkSystemPrompt().length).toBeLessThan(CEILINGS.chunk);
  });

  it("the teaching-synthesis prompt is below its pre-compression baseline", () => {
    expect(buildTeachingSynthesisSystemPrompt().length).toBeLessThan(CEILINGS.teachingSynthesis);
  });

  it("the assessment-synthesis prompt is below its pre-compression baseline", () => {
    expect(buildAssessmentSynthesisSystemPrompt().length).toBeLessThan(CEILINGS.assessmentSynthesis);
  });
});

describe("no-emoji instruction reaches every composed system prompt", () => {
  it.each([
    ["TEACHING_SYSTEM_PROMPT", TEACHING_SYSTEM_PROMPT],
    ["chunk prompt", buildSummaryChunkSystemPrompt()],
    ["teaching-synthesis prompt", buildTeachingSynthesisSystemPrompt()],
    ["assessment-synthesis prompt", buildAssessmentSynthesisSystemPrompt()],
  ])("%s tells the model not to use emojis", (_label, prompt) => {
    expect(prompt.toLowerCase()).toContain("emoji");
  });
});

describe("load-bearing correctness instructions survive compression", () => {
  it("TEACHING_SYSTEM_PROMPT still states the LaTeX delimiter and JSON-escape rules", () => {
    expect(TEACHING_SYSTEM_PROMPT).toContain("$inline$");
    expect(TEACHING_SYSTEM_PROMPT).toContain("$$display$$");
    expect(TEACHING_SYSTEM_PROMPT.toLowerCase()).toContain("json escape");
  });

  it("the chunk prompt still states the LaTeX delimiter rule (compact variant)", () => {
    const prompt = buildSummaryChunkSystemPrompt();
    expect(prompt).toContain("$inline$");
    expect(prompt).toContain("$$display$$");
  });

  it("the assessment-synthesis prompt still states the exact-match correctAnswer rule", () => {
    const prompt = buildAssessmentSynthesisSystemPrompt();
    expect(prompt).toContain("correctAnswer");
    expect(prompt).toContain("exactly");
  });

  it("every composed prompt still forbids the JSON literal null", () => {
    for (const prompt of [
      TEACHING_SYSTEM_PROMPT,
      buildSummaryChunkSystemPrompt(),
      buildTeachingSynthesisSystemPrompt(),
      buildAssessmentSynthesisSystemPrompt(),
    ]) {
      expect(prompt).toContain("Never emit the JSON literal");
    }
  });

  it("the chunk prompt's code-examples rule still gates on Programming/CS material only", () => {
    const prompt = buildSummaryChunkSystemPrompt();
    expect(prompt).toContain("Programming/CS Theory");
  });
});
