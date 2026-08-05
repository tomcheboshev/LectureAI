import { describe, it, expect, vi, beforeEach } from "vitest";

// Mocks the AI-calling boundary (callAi.js) and the checkpoint persistence
// boundary (generationCheckpoints.js) — these tests are about
// generateStudyPackageChunked's own resume/checkpoint logic, not about
// validating a real model's output or hitting real MongoDB.
const callAiMock = vi.fn();
vi.mock("./callAi.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, callAi: (...args) => callAiMock(...args) };
});

const saveCheckpointMock = vi.fn().mockResolvedValue(undefined);
vi.mock("../../services/generationCheckpoints.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, saveCheckpoint: (...args) => saveCheckpointMock(...args) };
});

const { generateStudyPackageChunked } = await import("./chunkedGeneration.js");

const VALID_CHAPTER = (title) => ({
  source_index: 0,
  source_title: "",
  timestamp: 0,
  topic_title: title,
  key_idea: "The one thing to remember.",
  description: "A sufficiently detailed **description** of the topic for validation purposes, covering the mechanics in full.",
  easy_explanation: "Explained simply.",
  advanced_explanation: "A deeper nuance.",
  real_world_analogy: "Like something familiar.",
  memory_trick: "A mnemonic.",
  common_mistakes: ["A common mistake."],
  exam_tip: "Watch out for this.",
  formulas: [],
  algorithms_or_processes: [],
  diagrams_or_tables_explained: [],
  code_explained: [],
  code_examples: [],
  examples: ["A worked example."],
  key_points: ["A key point."],
  images: [],
});

const VALID_SYNTHESIS = {
  metadata: { video_title: "Test", subject: "Testing", material_category: "Other", estimated_level: "beginner", estimated_duration_minutes: 10, content_type: "lecture", language_detected: "English", transcript_quality: "high", short_description: "A test package." },
  full_lecture_summary: "A full summary of the lecture content for testing purposes.",
  core_concepts: [{ term: "Term", definition: "A definition.", why_it_matters: "It matters because.", related_concepts: [], common_mistakes: "A mistake.", example: "An example.", memory_trick: "" }],
  study_notes: { main_ideas: ["idea"], important_details: ["detail"], formulas_or_rules: [], processes_or_steps: [], comparisons: [], common_misunderstandings: [], exam_focus: ["focus"] },
};

function fakeResponse(payload) {
  return { text: JSON.stringify(payload), finishReason: "stop", usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 }, model: "test-model", provider: "test", durationMs: 1 };
}

function source(order, filename = `source${order}.txt`) {
  return { filename, file_type: "txt", order, extracted_text: "Some lecture content. ".repeat(30) };
}

beforeEach(() => {
  callAiMock.mockReset();
  saveCheckpointMock.mockClear();
  callAiMock.mockImplementation(async ({ label }) => {
    if (label.startsWith("summarizing")) return fakeResponse({ summary: [VALID_CHAPTER("Topic")] });
    if (label.startsWith("study package synthesis")) return fakeResponse(VALID_SYNTHESIS);
    throw new Error(`Unexpected callAi label in test: ${label}`);
  });
});

describe("generateStudyPackageChunked — checkpointing", () => {
  it("saves a completed checkpoint for each newly-generated source", async () => {
    const sources = [source(0), source(1)];
    await generateStudyPackageChunked({ sources, video_title: "T", subject: "S" }, { packageId: "pkg1" }, []);

    const completedCalls = saveCheckpointMock.mock.calls.filter(([, cp]) => cp.status === "completed");
    expect(completedCalls.length).toBe(2);
    expect(completedCalls.map(([, cp]) => cp.sourceOrder).sort()).toEqual([0, 1]);
    expect(completedCalls[0][1].chapters[0].topic_title).toBe("Topic");
    expect(completedCalls[0][0]).toBe("pkg1");
  });

  it("skips regenerating a source that already has a completed checkpoint, reusing its saved chapters", async () => {
    const sources = [source(0), source(1)];
    const existingCheckpoints = new Map([[0, { sourceOrder: 0, status: "completed", chapters: [VALID_CHAPTER("Already Done")], corrections: [], attempts: 1 }]]);

    await generateStudyPackageChunked({ sources, video_title: "T", subject: "S" }, { packageId: "pkg1" }, [], undefined, existingCheckpoints);

    // Only source 1 should have triggered a real "summarizing" AI call —
    // source 0 was already done and must not be re-billed.
    const summarizeCalls = callAiMock.mock.calls.filter(([opts]) => opts.label.startsWith("summarizing"));
    expect(summarizeCalls.length).toBe(1);
    expect(summarizeCalls[0][0].label).toContain("source1.txt");

    // Source 0 never gets a NEW checkpoint write (nothing changed about it).
    expect(saveCheckpointMock.mock.calls.some(([, cp]) => cp.sourceOrder === 0)).toBe(false);
  });

  it("includes an already-completed source's saved chapters in the final package", async () => {
    const sources = [source(0)];
    const existingCheckpoints = new Map([[0, { sourceOrder: 0, status: "completed", chapters: [VALID_CHAPTER("Resumed Topic")], corrections: [], attempts: 1 }]]);

    const pkg = await generateStudyPackageChunked({ sources, video_title: "T", subject: "S" }, { packageId: "pkg1" }, [], undefined, existingCheckpoints);

    expect(pkg.summary.some((c) => c.topic_title === "Resumed Topic")).toBe(true);
    expect(callAiMock.mock.calls.some(([opts]) => opts.label.startsWith("summarizing"))).toBe(false); // no AI call needed at all
  });

  it("marks a source pending (not failed/dropped) after it exhausts every attempt, tracking accumulated attempts", async () => {
    callAiMock.mockImplementation(async ({ label }) => {
      if (label.includes("source0")) throw new Error("persistent failure"); // only source 0 fails
      if (label.startsWith("summarizing")) return fakeResponse({ summary: [VALID_CHAPTER("Fine Topic")] });
      if (label.startsWith("study package synthesis")) return fakeResponse(VALID_SYNTHESIS);
      throw new Error(`Unexpected label: ${label}`);
    });

    const sources = [source(0), source(1)];
    // Source 0 already failed twice in previous rounds.
    const existingCheckpoints = new Map([[0, { sourceOrder: 0, status: "pending", attempts: 2, lastError: "prior failure" }]]);

    await generateStudyPackageChunked({ sources, video_title: "T", subject: "S" }, { packageId: "pkg1" }, [], undefined, existingCheckpoints);

    const pendingCall = saveCheckpointMock.mock.calls.find(([, cp]) => cp.sourceOrder === 0);
    expect(pendingCall[1].status).toBe("pending"); // 3 total attempts, still under MAX_CHECKPOINT_ATTEMPTS (5)
    expect(pendingCall[1].attempts).toBe(3);
  });

  it("marks a source failed (terminal) once MAX_CHECKPOINT_ATTEMPTS is reached", async () => {
    callAiMock.mockImplementation(async ({ label }) => {
      if (label.startsWith("summarizing")) throw new Error("persistent failure");
      throw new Error(`Unexpected label: ${label}`);
    });

    const sources = [source(0)];
    const existingCheckpoints = new Map([[0, { sourceOrder: 0, status: "pending", attempts: 4, lastError: "prior failure" }]]);

    // Only source 0 exists and it fails — the whole generation throws
    // (nothing succeeded), but the checkpoint write must still happen
    // before that throw so the terminal state is recorded.
    await expect(
      generateStudyPackageChunked({ sources, video_title: "T", subject: "S" }, { packageId: "pkg1" }, [], undefined, existingCheckpoints)
    ).rejects.toThrow();

    const failedCall = saveCheckpointMock.mock.calls.find(([, cp]) => cp.sourceOrder === 0);
    expect(failedCall[1].status).toBe("failed");
    expect(failedCall[1].attempts).toBe(5);
  });

  it("still succeeds overall when some sources succeed and others are left pending", async () => {
    callAiMock.mockImplementation(async ({ label }) => {
      if (label.includes("source0")) return fakeResponse({ summary: [VALID_CHAPTER("Good Topic")] });
      if (label.startsWith("summarizing")) throw new Error("this source fails");
      if (label.startsWith("study package synthesis")) return fakeResponse(VALID_SYNTHESIS);
      throw new Error(`Unexpected label: ${label}`);
    });

    const sources = [source(0), source(1)];
    const pkg = await generateStudyPackageChunked({ sources, video_title: "T", subject: "S" }, { packageId: "pkg1" }, []);

    expect(pkg.summary.some((c) => c.topic_title === "Good Topic")).toBe(true);
    const pendingCall = saveCheckpointMock.mock.calls.find(([, cp]) => cp.sourceOrder === 1);
    expect(pendingCall[1].status).toBe("pending");
  });
});
