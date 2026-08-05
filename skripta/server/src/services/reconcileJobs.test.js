import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../models/StudyPackage.js", () => ({
  default: { find: vi.fn(), updateOne: vi.fn().mockResolvedValue({}) },
}));
vi.mock("./jobQueue.js", () => ({ enqueue: vi.fn() }));
vi.mock("../routes/packages.js", () => ({ runFilesRetry: vi.fn() }));

import StudyPackage from "../models/StudyPackage.js";
import { enqueue } from "./jobQueue.js";
import { runFilesRetry } from "../routes/packages.js";
import { reconcileStrandedJobs } from "./reconcileJobs.js";

function strandedDoc(overrides) {
  return {
    _id: "pkg1",
    owner: "owner1",
    status: "generating",
    sources: [{ filename: "a.pdf", file_type: "pdf", order: 0, extracted_text: "some text" }],
    metadata: { video_title: "Title", subject: "Subject" },
    generationCheckpoints: [],
    ...overrides,
  };
}

function mockFind(docs) {
  StudyPackage.find.mockReturnValue({ select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(docs) });
}

describe("reconcileStrandedJobs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does nothing when there are no stranded packages", async () => {
    mockFind([]);
    await reconcileStrandedJobs();
    expect(StudyPackage.updateOne).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("resumes a stranded package that has at least one completed checkpoint and saved sources", async () => {
    const doc = strandedDoc({ generationCheckpoints: [{ sourceOrder: 0, status: "completed", chapters: [{ topic_title: "X" }], attempts: 1 }] });
    mockFind([doc]);

    await reconcileStrandedJobs();

    expect(StudyPackage.updateOne).toHaveBeenCalledWith({ _id: "pkg1" }, expect.objectContaining({ status: "queued" }));
    expect(enqueue).toHaveBeenCalledTimes(1);
    // The enqueued job, when run, must call runFilesRetry with this package's saved sources/checkpoints.
    const [jobFn] = enqueue.mock.calls[0];
    await jobFn();
    expect(runFilesRetry).toHaveBeenCalledWith(
      "pkg1",
      "owner1",
      expect.objectContaining({ sources: doc.sources, generationCheckpoints: doc.generationCheckpoints })
    );
  });

  it("marks a stranded package failed when it has no checkpoints to resume from (e.g. died during extraction)", async () => {
    const doc = strandedDoc({ generationCheckpoints: [] });
    mockFind([doc]);

    await reconcileStrandedJobs();

    expect(StudyPackage.updateOne).toHaveBeenCalledWith(
      { _id: "pkg1" },
      expect.objectContaining({ status: "failed", generationError: expect.stringContaining("interrupted") })
    );
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("marks a stranded package failed when it has checkpoints but no saved sources (e.g. YouTube/single-call path)", async () => {
    const doc = strandedDoc({
      sources: undefined,
      generationCheckpoints: [{ sourceOrder: 0, status: "completed", chapters: [{ topic_title: "X" }] }],
    });
    mockFind([doc]);

    await reconcileStrandedJobs();

    expect(StudyPackage.updateOne).toHaveBeenCalledWith({ _id: "pkg1" }, expect.objectContaining({ status: "failed" }));
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("marks a stranded package failed when every source's checkpoint is only pending/failed, never completed", async () => {
    const doc = strandedDoc({ generationCheckpoints: [{ sourceOrder: 0, status: "pending", attempts: 2 }] });
    mockFind([doc]);

    await reconcileStrandedJobs();

    expect(StudyPackage.updateOne).toHaveBeenCalledWith({ _id: "pkg1" }, expect.objectContaining({ status: "failed" }));
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("handles a mix of resumable and non-resumable stranded packages independently", async () => {
    const resumable = strandedDoc({ _id: "pkg1", generationCheckpoints: [{ sourceOrder: 0, status: "completed", chapters: [] }] });
    const notResumable = strandedDoc({ _id: "pkg2", generationCheckpoints: [] });
    mockFind([resumable, notResumable]);

    await reconcileStrandedJobs();

    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(StudyPackage.updateOne).toHaveBeenCalledWith({ _id: "pkg1" }, expect.objectContaining({ status: "queued" }));
    expect(StudyPackage.updateOne).toHaveBeenCalledWith({ _id: "pkg2" }, expect.objectContaining({ status: "failed" }));
  });
});
