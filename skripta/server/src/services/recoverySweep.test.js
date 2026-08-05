import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../models/StudyPackage.js", () => ({
  default: { find: vi.fn(), updateOne: vi.fn().mockResolvedValue({}) },
}));
vi.mock("./jobQueue.js", () => ({ enqueue: vi.fn() }));
const generateStudyPackageChunkedMock = vi.fn();
vi.mock("../ai/index.js", () => ({ generateStudyPackageChunked: (...args) => generateStudyPackageChunkedMock(...args) }));

import StudyPackage from "../models/StudyPackage.js";
import { enqueue } from "./jobQueue.js";
import { sweepPendingRecovery } from "./recoverySweep.js";

function mockFind(docs) {
  StudyPackage.find.mockReturnValue({ select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(docs) });
}

function packageWithPending(overrides = {}) {
  return {
    _id: "pkg1",
    owner: "owner1",
    status: "completed",
    metadata: { video_title: "T", subject: "S" },
    sources: [
      { filename: "a.pdf", order: 0, extracted_text: "text a" },
      { filename: "b.pdf", order: 1, extracted_text: "text b" },
    ],
    generationCheckpoints: [
      { sourceOrder: 0, status: "completed", chapters: [{ topic_title: "A" }] },
      { sourceOrder: 1, status: "pending", attempts: 2, lastError: "timed out" },
    ],
    ...overrides,
  };
}

describe("sweepPendingRecovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does nothing when no package has a pending checkpoint", async () => {
    mockFind([]);
    await sweepPendingRecovery();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("enqueues a recovery job for a completed package with a pending checkpoint", async () => {
    mockFind([packageWithPending()]);
    await sweepPendingRecovery();
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0][1]).toMatchObject({ meta: { packageId: "pkg1", label: "auto-recovery" } });
  });

  it("skips a candidate with no usable saved source text (nothing to resume from)", async () => {
    mockFind([packageWithPending({ sources: [{ filename: "a.pdf", order: 0 }] })]); // no extracted_text
    await sweepPendingRecovery();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("the enqueued recovery job calls generateStudyPackageChunked, excluding terminally-failed sources, and saves a successful result", async () => {
    const doc = packageWithPending({
      sources: [
        { filename: "a.pdf", order: 0, extracted_text: "text a" },
        { filename: "b.pdf", order: 1, extracted_text: "text b" },
        { filename: "c.pdf", order: 2, extracted_text: "text c" },
      ],
      generationCheckpoints: [
        { sourceOrder: 0, status: "completed", chapters: [{ topic_title: "A" }] },
        { sourceOrder: 1, status: "pending", attempts: 2 },
        { sourceOrder: 2, status: "failed", attempts: 5 }, // terminal — must NOT be retried by the automatic sweep
      ],
    });
    mockFind([doc]);
    generateStudyPackageChunkedMock.mockResolvedValue({ summary: [{ topic_title: "A" }, { topic_title: "B" }], core_concepts: [] });

    await sweepPendingRecovery();
    const [jobFn] = enqueue.mock.calls[0];
    await jobFn();

    expect(generateStudyPackageChunkedMock).toHaveBeenCalledTimes(1);
    const [{ sources: passedSources }] = generateStudyPackageChunkedMock.mock.calls[0];
    expect(passedSources.map((s) => s.order)).toEqual([0, 1]); // source 2 (failed/terminal) excluded entirely

    expect(StudyPackage.updateOne).toHaveBeenCalledWith(
      { _id: "pkg1" },
      expect.objectContaining({ summary: [{ topic_title: "A" }, { topic_title: "B" }] })
    );
  });

  it("the enqueued recovery job does not throw or save anything when recovery still fails", async () => {
    mockFind([packageWithPending()]);
    generateStudyPackageChunkedMock.mockRejectedValue(new Error("still rate limited"));

    await sweepPendingRecovery();
    const [jobFn] = enqueue.mock.calls[0];
    await expect(jobFn()).resolves.toBeUndefined(); // swallows the error — a sweep failure must never crash the process
    expect(StudyPackage.updateOne).not.toHaveBeenCalled();
  });
});
