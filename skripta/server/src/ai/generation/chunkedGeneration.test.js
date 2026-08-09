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

  it("processes a large single source split into 5+ sub-chunks, all succeeding", async () => {
    // A single big source whose extracted_text is large enough that
    // chunking.js's splitTextIntoChunks produces 5+ pieces (mirrors the
    // reported "part 1/5" scenario).
    const bigSource = { filename: "big.pdf", file_type: "pdf", order: 0, extracted_text: "Dense lecture content. ".repeat(4000) };
    let chunkCallCount = 0;
    callAiMock.mockImplementation(async ({ label }) => {
      if (label.startsWith("summarizing")) {
        chunkCallCount++;
        return fakeResponse({ summary: [VALID_CHAPTER(`Chunk ${chunkCallCount}`)] });
      }
      if (label.startsWith("study package synthesis")) return fakeResponse(VALID_SYNTHESIS);
      throw new Error(`Unexpected label: ${label}`);
    });

    const pkg = await generateStudyPackageChunked({ sources: [bigSource], video_title: "T", subject: "S" }, { packageId: "pkg1" }, []);

    expect(chunkCallCount).toBeGreaterThanOrEqual(5);
    expect(pkg.summary.length).toBeGreaterThanOrEqual(5);
    // Every part's success rolls up into exactly one "completed" checkpoint
    // for the source as a whole — not one per sub-chunk.
    const completedCalls = saveCheckpointMock.mock.calls.filter(([, cp]) => cp.status === "completed");
    expect(completedCalls.length).toBe(1);
  });

  it("preserves the other 4+ successful sub-chunks of one large PDF when exactly one sub-chunk fails (the reported 'part 1/5' shape)", async () => {
    const bigSource = { filename: "lecture.pdf", file_type: "pdf", order: 0, extracted_text: "Dense lecture content. ".repeat(4000) };
    let chunkCallCount = 0;
    callAiMock.mockImplementation(async ({ label }) => {
      if (label.startsWith("summarizing")) {
        chunkCallCount++;
        // Fail only the very first sub-chunk encountered — the rest succeed.
        if (chunkCallCount === 1) throw new Error("part 1 failed");
        return fakeResponse({ summary: [VALID_CHAPTER(`Chunk ${chunkCallCount}`)] });
      }
      if (label.startsWith("study package synthesis")) return fakeResponse(VALID_SYNTHESIS);
      throw new Error(`Unexpected label: ${label}`);
    });

    const pkg = await generateStudyPackageChunked({ sources: [bigSource], video_title: "T", subject: "S" }, { packageId: "pkg1" }, []);

    expect(chunkCallCount).toBeGreaterThanOrEqual(5);
    // The successful sub-chunks' chapters made it into the final package —
    // one failed part does not destroy everything else that succeeded.
    expect(pkg.summary.length).toBeGreaterThanOrEqual(4);
    // Since at least one sub-chunk of this source succeeded, the source as a
    // whole is checkpointed "completed" (with only the successful chapters) —
    // a single glitchy sub-chunk out of many doesn't block the other ~80% of
    // already-generated, already-billed content, and doesn't force
    // re-processing the whole large source over one bad piece.
    const completedCall = saveCheckpointMock.mock.calls.find(([, cp]) => cp.sourceOrder === 0);
    expect(completedCall[1].status).toBe("completed");
    expect(completedCall[1].chapters.length).toBeGreaterThanOrEqual(4);
  });

  it("tags the thrown error waitingForAi (not a plain failure) when quota is exhausted, and preserves already-completed chunk checkpoints", async () => {
    callAiMock.mockImplementation(async ({ label }) => {
      if (label.includes("source0")) return fakeResponse({ summary: [VALID_CHAPTER("Saved before quota hit")] });
      if (label.startsWith("summarizing")) {
        const err = new Error("AI quota temporarily exhausted. Please try again later.");
        err.quotaExhausted = true;
        err.permanent = true;
        err.model = "google/gemma-4-26b-a4b-it:free";
        err.retryAfterMs = 60000;
        throw err;
      }
      throw new Error(`Unexpected label: ${label}`);
    });

    const sources = [source(0), source(1)];
    let caught;
    try {
      await generateStudyPackageChunked({ sources, video_title: "T", subject: "S" }, { packageId: "pkg1" }, []);
      throw new Error("should have thrown");
    } catch (err) {
      caught = err;
    }

    expect(caught.waitingForAi).toBe(true);
    expect(caught.failureCategory).toBe("quota_exhausted");
    expect(caught.model).toBe("google/gemma-4-26b-a4b-it:free");
    expect(caught.retryAfterMs).toBe(60000);
    expect(caught.userFacing).toBe(true);

    // Source 0's real, already-generated chapter is checkpointed as
    // "completed" BEFORE the abort throw — a quota pause must never lose
    // work that already succeeded.
    const completedCall = saveCheckpointMock.mock.calls.find(([, cp]) => cp.sourceOrder === 0 && cp.status === "completed");
    expect(completedCall).toBeTruthy();
    expect(completedCall[1].chapters[0].topic_title).toBe("Saved before quota hit");
  });

  // AI_PIPELINE_AUDIT.md P1-3/P1-4 follow-up: globalBudget.js's
  // assertGlobalBudget throws a differently-shaped error (globalBudgetExceeded,
  // not quotaExhausted) from the exact same callAi() choke point a provider
  // quota error comes from — this must abort sibling chunks and pause into
  // waiting_for_ai exactly like a real provider quota exhaustion does, not
  // fall through to the generic "no sources succeeded" terminal-failure
  // branch (which is what happened before this was fixed).
  it("also tags the thrown error waitingForAi when the GLOBAL daily AI budget (not a provider quota) is exhausted", async () => {
    callAiMock.mockImplementation(async ({ label }) => {
      if (label.includes("source0")) return fakeResponse({ summary: [VALID_CHAPTER("Saved before budget hit")] });
      if (label.startsWith("summarizing")) {
        const err = new Error("The application's shared daily AI budget (500 calls) has been reached.");
        err.globalBudgetExceeded = true;
        err.permanent = true;
        err.userFacing = true;
        err.waitingForAi = true;
        err.failureCategory = "global_budget_exceeded";
        throw err;
      }
      throw new Error(`Unexpected label: ${label}`);
    });

    const sources = [source(0), source(1)];
    let caught;
    try {
      await generateStudyPackageChunked({ sources, video_title: "T", subject: "S" }, { packageId: "pkg1" }, []);
      throw new Error("should have thrown");
    } catch (err) {
      caught = err;
    }

    expect(caught.waitingForAi).toBe(true);
    expect(caught.failureCategory).toBe("global_budget_exceeded");
    expect(caught.userFacing).toBe(true);

    // Same "don't lose already-generated work" guarantee as the provider-quota case.
    const completedCall = saveCheckpointMock.mock.calls.find(([, cp]) => cp.sourceOrder === 0 && cp.status === "completed");
    expect(completedCall).toBeTruthy();
    expect(completedCall[1].chapters[0].topic_title).toBe("Saved before budget hit");
  });

  it("logs an AI usage failure row (fire-and-forget, doesn't crash) when a chunk exhausts quota", async () => {
    callAiMock.mockImplementation(async () => {
      const err = new Error("quota exhausted");
      err.quotaExhausted = true;
      err.permanent = true;
      throw err;
    });

    await expect(
      generateStudyPackageChunked({ sources: [source(0)], video_title: "T", subject: "S" }, { packageId: "pkg1", ownerId: "owner1" }, [])
    ).rejects.toMatchObject({ waitingForAi: true });
    // Nothing to assert on AiUsage directly here (usageLogger.js isn't
    // mocked in this file, so logAiFailure's own internal .catch swallows
    // the real Mongo-less failure) — this test's real point is that adding
    // the logAiFailure call didn't introduce an unhandled rejection or crash.
  });

  it("attaches internal (non-user-facing) diagnostics — status/model/category per failed chunk — when every source fails", async () => {
    callAiMock.mockImplementation(async ({ label }) => {
      if (label.startsWith("summarizing")) {
        const err = new Error("google/some-model is not a valid model ID");
        err.status = 400;
        err.model = "google/some-model";
        err.modelIncompatible = true;
        err.permanent = true;
        throw err;
      }
      throw new Error(`Unexpected label: ${label}`);
    });

    const sources = [source(0), source(1)];
    let caught;
    try {
      await generateStudyPackageChunked({ sources, video_title: "T", subject: "S" }, { packageId: "pkg1" }, []);
      throw new Error("should have thrown");
    } catch (err) {
      caught = err;
    }

    // The user-facing message stays generic/friendly — no internals leaked into it.
    expect(caught.message).toBe("Could not generate content for any of the uploaded sources after multiple retries. Please try again.");
    expect(caught.userFacing).toBe(true);
    expect(Array.isArray(caught.internalDiagnostics)).toBe(true);
    expect(caught.internalDiagnostics.length).toBe(2);
    for (const diag of caught.internalDiagnostics) {
      expect(diag.status).toBe(400);
      expect(diag.model).toBe("google/some-model");
      expect(diag.category).toBe("model_incompatible");
      expect(diag.sourceOrder).toBeDefined();
      expect(diag.filename).toBeDefined();
    }
  });
});

describe("generateStudyPackageChunked — teaching synthesis failure (never discard already-generated chapters)", () => {
  // Reproduces the reported production incident: every per-source chunk
  // call succeeds (chapters generated and checkpointed), but the final
  // "study package synthesis (teaching)" call then hits quota exhaustion —
  // this must NOT throw/discard the chapters or fail the whole package.
  it("completes with the already-generated chapters and teachingSynthesisStatus 'degraded' when synthesis hits quota exhaustion, without attempting recovery calls", async () => {
    callAiMock.mockImplementation(async ({ label }) => {
      if (label.startsWith("summarizing")) return fakeResponse({ summary: [VALID_CHAPTER("Chapter One")] });
      if (label.startsWith("study package synthesis")) {
        const err = new Error("AI quota temporarily exhausted. Please try again later.");
        err.quotaExhausted = true;
        err.permanent = true;
        err.model = "gemini-2.5-flash";
        throw err;
      }
      throw new Error(`Unexpected callAi label in test: ${label}`);
    });

    const sources = [source(0), source(1), source(2), source(3)];
    const pkg = await generateStudyPackageChunked({ sources, video_title: "T", subject: "S" }, { packageId: "pkg1" }, []);

    // All 4 chapters (one per source) survived the synthesis failure.
    expect(pkg.summary.length).toBe(4);
    expect(pkg.teachingSynthesisStatus).toBe("degraded");
    expect(pkg.teachingSynthesisError).toMatch(/quota/i);
    // study_notes/core_concepts fall back to their safe empty defaults
    // (packageValidator.js's own default shape) rather than crashing or
    // being left undefined.
    expect(pkg.study_notes).toEqual({ main_ideas: [], important_details: [], formulas_or_rules: [], processes_or_steps: [], common_misunderstandings: [], exam_focus: [], comparisons: [] });
    expect(pkg.core_concepts).toEqual([]);

    // No "regenerating study_notes"/"regenerating core_concepts" recovery
    // call was attempted — quota is already known exhausted this round, so
    // burning another attempt against it would be pointless.
    const recoveryCalls = callAiMock.mock.calls.filter(([opts]) => opts.label.startsWith("regenerating"));
    expect(recoveryCalls.length).toBe(0);

    // Only ONE synthesis attempt was made (withAppLevelRetry must not waste
    // retries on a quota-exhausted/permanent failure).
    const synthesisCalls = callAiMock.mock.calls.filter(([opts]) => opts.label.startsWith("study package synthesis"));
    expect(synthesisCalls.length).toBe(1);
  });

  it("attempts targeted recovery (using the cheap distilled summary, not the full transcript) when synthesis fails for a non-quota reason", async () => {
    let sawRecoveryPrompt = null;
    callAiMock.mockImplementation(async ({ label, messages }) => {
      if (label.startsWith("summarizing")) return fakeResponse({ summary: [VALID_CHAPTER("Chapter One")] });
      if (label.startsWith("study package synthesis")) throw new Error("The AI's response was cut off before it finished.");
      if (label === "regenerating study_notes") {
        sawRecoveryPrompt = messages[0].text;
        return fakeResponse({ study_notes: VALID_SYNTHESIS.study_notes });
      }
      if (label === "regenerating core_concepts") return fakeResponse({ core_concepts: VALID_SYNTHESIS.core_concepts });
      throw new Error(`Unexpected callAi label in test: ${label}`);
    });

    const sources = [source(0)];
    const pkg = await generateStudyPackageChunked({ sources, video_title: "T", subject: "S" }, { packageId: "pkg1" }, []);

    expect(pkg.summary.length).toBe(1);
    expect(pkg.teachingSynthesisStatus).toBe("degraded");
    expect(pkg.teachingSynthesisError).toMatch(/cut off/i);
    // Recovery succeeded and filled in real content instead of leaving the
    // safe-default empty shape.
    expect(pkg.study_notes.main_ideas).toEqual(["idea"]);
    expect(pkg.core_concepts.length).toBe(1);
    // The recovery call's prompt used the compact distilled chapter summary
    // ("### " + chapter title marker), never the raw per-source transcript
    // text — bounded-cost recovery regardless of source document size.
    expect(sawRecoveryPrompt).toContain("Chapter One");
    expect(sawRecoveryPrompt).not.toContain(sources[0].extracted_text);
  });

  it("does not mark teachingSynthesisStatus degraded when synthesis succeeds normally", async () => {
    const pkg = await generateStudyPackageChunked({ sources: [source(0)], video_title: "T", subject: "S" }, { packageId: "pkg1" }, []);
    expect(pkg.teachingSynthesisStatus).toBe("completed");
    expect(pkg.teachingSynthesisError).toBeNull();
  });
});

describe("generateStudyPackageChunked — structure-aware chunking (STUDY_NOTES_REDESIGN_SPEC.md)", () => {
  function structuredLecture(chapters, detectionMethod = "layout") {
    return { detectionMethod, chapters };
  }

  it("splits chunk boundaries at detected section titles instead of blind character count when layout detection succeeded", async () => {
    const bigSource = { filename: "lecture.pdf", file_type: "pdf", order: 0, extracted_text: "irrelevant — structured path ignores this" };
    const lecture = structuredLecture([
      { title: "Introduction", sections: [{ blocks: [{ text: "Intro content here." }] }] },
      { title: "Core Mechanics", sections: [{ blocks: [{ text: "Core mechanics content here." }] }] },
    ]);

    await generateStudyPackageChunked({ sources: [bigSource], video_title: "T", subject: "S" }, { packageId: "pkg1" }, [], undefined, undefined, lecture);

    const chunkCalls = callAiMock.mock.calls.filter(([opts]) => opts.label.startsWith("summarizing"));
    expect(chunkCalls.length).toBeGreaterThanOrEqual(1);
    const allSentText = chunkCalls.map(([opts]) => opts.messages[0].text).join("\n");
    expect(allSentText).toContain("### Introduction");
    expect(allSentText).toContain("### Core Mechanics");
  });

  it("falls back to blind character-count splitting when detectionMethod is 'heuristic' (no real structure signal)", async () => {
    const source0 = { filename: "notes.txt", file_type: "txt", order: 0, extracted_text: "Plain unstructured text. ".repeat(20) };
    const lecture = structuredLecture([{ title: "Full material", sections: [{ blocks: [{ text: "whole doc" }] }] }], "heuristic");

    await generateStudyPackageChunked({ sources: [source0], video_title: "T", subject: "S" }, { packageId: "pkg1" }, [], undefined, undefined, lecture);

    const chunkCalls = callAiMock.mock.calls.filter(([opts]) => opts.label.startsWith("summarizing"));
    const sentText = chunkCalls[0][0].messages[0].text;
    expect(sentText).not.toContain("### Full material");
    expect(sentText).toContain("Plain unstructured text.");
  });

  it("ignores structuredLecture entirely for a multi-source upload (structure merging across files is out of scope)", async () => {
    const sources = [source(0), source(1)];
    const lecture = structuredLecture([{ title: "Some Section", sections: [{ blocks: [{ text: "x" }] }] }]);

    await generateStudyPackageChunked({ sources, video_title: "T", subject: "S" }, { packageId: "pkg1" }, [], undefined, undefined, lecture);

    const chunkCalls = callAiMock.mock.calls.filter(([opts]) => opts.label.startsWith("summarizing"));
    for (const [opts] of chunkCalls) {
      expect(opts.messages[0].text).not.toContain("### Some Section");
    }
  });

  it("works normally when structuredLecture is omitted (default parameter, existing callers unaffected)", async () => {
    const pkg = await generateStudyPackageChunked({ sources: [source(0)], video_title: "T", subject: "S" }, { packageId: "pkg1" }, []);
    expect(pkg.summary.some((c) => c.topic_title === "Topic")).toBe(true);
  });
});
