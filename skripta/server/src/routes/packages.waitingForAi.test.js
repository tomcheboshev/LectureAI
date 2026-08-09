import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

process.env.JWT_ACCESS_SECRET = "test-access-secret-do-not-use-in-real-deployments";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-do-not-use-in-real-deployments";

// Only generateStudyPackageChunked is exercised by runFilesRetry's happy
// path here — every other export from the barrel is stubbed so importing
// packages.js doesn't pull in real AI/network code.
const generateStudyPackageChunkedMock = vi.fn();
vi.mock("../ai/index.js", () => ({
  generateTeachingOnly: vi.fn(),
  generateAssessmentForPackage: vi.fn(),
  generateStudyPackageChunked: (...args) => generateStudyPackageChunkedMock(...args),
  extractImageText: vi.fn(),
  regenerateSectionCore: vi.fn(),
  explainConcept: vi.fn(),
}));

const { default: StudyPackage } = await import("../models/StudyPackage.js");
const { runFilesRetry } = await import("./packages.js");

let mongod;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
}, 60000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

beforeEach(async () => {
  await StudyPackage.deleteMany({});
  generateStudyPackageChunkedMock.mockReset();
});

function quotaWaitingError() {
  return Object.assign(new Error("AI quota temporarily exhausted. Please try again later."), {
    userFacing: true,
    waitingForAi: true,
    failureCategory: "quota_exhausted",
    retryAfterMs: 60000,
    model: "google/gemma-4-26b-a4b-it:free",
  });
}

// A big enough combined source text to route generateFromExtractedSources
// down the chunked path (over the 40,000-char threshold) — matches the
// reported "5-chunk PDF" shape.
const bigSources = [{ filename: "big.pdf", file_type: "pdf", order: 0, extracted_text: "Dense lecture content. ".repeat(3000) }];

describe("runFilesRetry — waiting_for_ai routing", () => {
  it("sets status to 'waiting_for_ai' (not 'failed') when generation throws a waitingForAi-tagged error", async () => {
    generateStudyPackageChunkedMock.mockRejectedValue(quotaWaitingError());
    const doc = await StudyPackage.create({ status: "generating", owner: new mongoose.Types.ObjectId() });

    await runFilesRetry(doc._id, doc.owner, { sources: bigSources, video_title: "T", subject: "S", generationCheckpoints: [] });

    const fresh = await StudyPackage.findById(doc._id);
    expect(fresh.status).toBe("waiting_for_ai");
    expect(fresh.generationError).toBeUndefined();
    expect(fresh.progressDetail).toMatch(/waiting for AI capacity/i);
    expect(fresh.waitingForAi.failureCategory).toBe("quota_exhausted");
    expect(fresh.waitingForAi.model).toBe("google/gemma-4-26b-a4b-it:free");
    expect(fresh.waitingForAi.retryAfterMs).toBe(60000);
    expect(fresh.waitingForAi.since).toBeTruthy();
  });

  it("still sets status to 'failed' for a non-quota error (e.g. genuinely malformed content)", async () => {
    generateStudyPackageChunkedMock.mockRejectedValue(Object.assign(new Error("Could not generate content for any of the uploaded sources."), { userFacing: true }));
    const doc = await StudyPackage.create({ status: "generating", owner: new mongoose.Types.ObjectId() });

    await runFilesRetry(doc._id, doc.owner, { sources: bigSources, video_title: "T", subject: "S", generationCheckpoints: [] });

    const fresh = await StudyPackage.findById(doc._id);
    expect(fresh.status).toBe("failed");
    expect(fresh.generationError).toMatch(/could not generate content/i);
  });

  it("clears a stale waitingForAi subdocument once generation actually succeeds", async () => {
    generateStudyPackageChunkedMock.mockResolvedValue({
      metadata: { video_title: "T" },
      summary: [{ topic_title: "A", description: "B" }],
      core_concepts: [],
      study_notes: {},
    });
    const doc = await StudyPackage.create({
      status: "waiting_for_ai",
      owner: new mongoose.Types.ObjectId(),
      waitingForAi: { since: new Date(), failureCategory: "quota_exhausted" },
    });

    await runFilesRetry(doc._id, doc.owner, { sources: bigSources, video_title: "T", subject: "S", generationCheckpoints: [] });

    const fresh = await StudyPackage.findById(doc._id);
    expect(fresh.status).toBe("completed");
  });
});
