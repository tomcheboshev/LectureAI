import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../models/StudyPackage.js", () => ({
  default: { find: vi.fn(), updateOne: vi.fn().mockResolvedValue({}) },
}));
vi.mock("./jobQueue.js", () => ({ enqueue: vi.fn() }));
vi.mock("../routes/packages.js", () => ({ runFilesRetry: vi.fn(), runAssessmentGeneration: vi.fn() }));

import StudyPackage from "../models/StudyPackage.js";
import { enqueue } from "./jobQueue.js";
import { runFilesRetry, runAssessmentGeneration } from "../routes/packages.js";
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

// reconcileStrandedJobs() now issues TWO independent StudyPackage.find()
// calls (see reconcileJobs.js: reconcileStrandedAssessments() runs first,
// unconditionally, before the main status:{$in:[...]} query) — this mock
// must discriminate by the filter argument so the two query results don't
// bleed into each other, exactly like the real query would.
function mockFinds({ mainDocs = [], assessmentDocs = [] } = {}) {
  StudyPackage.find.mockImplementation((filter) => {
    const docs = filter?.assessmentStatus === "generating" ? assessmentDocs : mainDocs;
    return { select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(docs) };
  });
}

describe("reconcileStrandedJobs — main generation status", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFinds(); // default: nothing stranded on either track unless a test overrides
  });

  it("does nothing when there are no stranded packages", async () => {
    mockFinds({ mainDocs: [] });
    await reconcileStrandedJobs();
    expect(StudyPackage.updateOne).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("resumes a stranded package that has at least one completed checkpoint and saved sources", async () => {
    const doc = strandedDoc({ generationCheckpoints: [{ sourceOrder: 0, status: "completed", chapters: [{ topic_title: "X" }], attempts: 1 }] });
    mockFinds({ mainDocs: [doc] });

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
    mockFinds({ mainDocs: [doc] });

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
    mockFinds({ mainDocs: [doc] });

    await reconcileStrandedJobs();

    expect(StudyPackage.updateOne).toHaveBeenCalledWith({ _id: "pkg1" }, expect.objectContaining({ status: "failed" }));
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("marks a stranded package failed when every source's checkpoint is only pending/failed, never completed", async () => {
    const doc = strandedDoc({ generationCheckpoints: [{ sourceOrder: 0, status: "pending", attempts: 2 }] });
    mockFinds({ mainDocs: [doc] });

    await reconcileStrandedJobs();

    expect(StudyPackage.updateOne).toHaveBeenCalledWith({ _id: "pkg1" }, expect.objectContaining({ status: "failed" }));
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("handles a mix of resumable and non-resumable stranded packages independently", async () => {
    const resumable = strandedDoc({ _id: "pkg1", generationCheckpoints: [{ sourceOrder: 0, status: "completed", chapters: [] }] });
    const notResumable = strandedDoc({ _id: "pkg2", generationCheckpoints: [] });
    mockFinds({ mainDocs: [resumable, notResumable] });

    await reconcileStrandedJobs();

    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(StudyPackage.updateOne).toHaveBeenCalledWith({ _id: "pkg1" }, expect.objectContaining({ status: "queued" }));
    expect(StudyPackage.updateOne).toHaveBeenCalledWith({ _id: "pkg2" }, expect.objectContaining({ status: "failed" }));
  });
});

// PRODUCTION_AUDIT.md BUG-01 — a package can be status:"completed" (never
// matched by the main query above) while assessmentStatus is stuck
// "generating" from a restart mid-assessment-call. reconcileStrandedJobs()
// must catch this independently.
describe("reconcileStrandedJobs — stranded assessment generation (BUG-01)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFinds();
  });

  it("does nothing when no package has a stranded assessment", async () => {
    mockFinds({ assessmentDocs: [] });
    await reconcileStrandedJobs();
    expect(runAssessmentGeneration).not.toHaveBeenCalled();
  });

  it("re-enqueues runAssessmentGeneration for a package stuck on assessmentStatus:'generating', independent of the main status field", async () => {
    const doc = { _id: "pkg7", owner: "owner7", status: "completed", assessmentStatus: "generating" };
    mockFinds({ mainDocs: [], assessmentDocs: [doc] }); // zero stranded MAIN generations, one stranded ASSESSMENT

    await reconcileStrandedJobs();

    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ meta: expect.objectContaining({ packageId: "pkg7", label: "resume-stranded-assessment" }) }));
    const [jobFn] = enqueue.mock.calls[0];
    await jobFn();
    expect(runAssessmentGeneration).toHaveBeenCalledWith("pkg7", "owner7");
  });

  it("reconciles a stranded assessment even when the main generation query finds nothing at all (proves it isn't skipped by the early return)", async () => {
    const doc = { _id: "pkg9", owner: "owner9", status: "completed", assessmentStatus: "generating" };
    mockFinds({ mainDocs: [], assessmentDocs: [doc] });

    await reconcileStrandedJobs();

    expect(runAssessmentGeneration).not.toHaveBeenCalled(); // not called directly — only via the enqueued closure
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it("handles multiple stranded assessments independently", async () => {
    mockFinds({
      assessmentDocs: [
        { _id: "a1", owner: "o1", status: "completed", assessmentStatus: "generating" },
        { _id: "a2", owner: "o2", status: "completed", assessmentStatus: "generating" },
      ],
    });

    await reconcileStrandedJobs();

    expect(enqueue).toHaveBeenCalledTimes(2);
  });
});
