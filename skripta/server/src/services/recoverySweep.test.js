import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../models/StudyPackage.js", () => ({
  default: { find: vi.fn(), findById: vi.fn(), updateOne: vi.fn() },
}));
vi.mock("../ai/index.js", () => ({ generateStudyPackageChunked: vi.fn() }));
vi.mock("./jobQueue.js", () => ({ enqueue: vi.fn() })); // NOT auto-run — tests explicitly await the captured job fn when they need its effects
vi.mock("../routes/packages.js", () => ({ runFilesRetry: vi.fn() }));

import StudyPackage from "../models/StudyPackage.js";
import { enqueue } from "./jobQueue.js";
import { generateStudyPackageChunked } from "../ai/index.js";
import { runFilesRetry } from "../routes/packages.js";
import { sweepPendingRecovery } from "./recoverySweep.js";

// The sweep's own candidate query (restricted projection — see
// recoverySweep.js) vs. the full re-fetch each resume path does once it
// actually claims and runs a candidate.
function candidateDoc(overrides) {
  return {
    _id: "pkg1",
    owner: "owner1",
    status: "completed",
    sources: [{ filename: "a.pdf", file_type: "pdf", order: 0, extracted_text: "some text" }],
    ...overrides,
  };
}

function fullDoc(overrides) {
  return {
    _id: "pkg1",
    owner: "owner1",
    status: "completed",
    sources: [{ filename: "a.pdf", file_type: "pdf", order: 0, extracted_text: "some text" }],
    metadata: { video_title: "Title", subject: "Subject" },
    generationCheckpoints: [{ sourceOrder: 0, status: "completed", chapters: [{ topic_title: "X" }], attempts: 1 }],
    ...overrides,
  };
}

function mockFind(docs) {
  StudyPackage.find.mockReturnValue({ select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(docs) });
}

function mockFindById(doc) {
  StudyPackage.findById.mockReturnValue({ select: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(doc) });
}

// Runs whatever job(s) sweepPendingRecovery() enqueued this tick — the real
// enqueue() is fire-and-forget (doesn't block the sweep tick on job
// completion), so this test double is NOT auto-run; tests that care about
// the job's own effects (not just "was it enqueued") call this afterward.
async function runEnqueuedJobs() {
  const jobFns = enqueue.mock.calls.map(([fn]) => fn);
  for (const fn of jobFns) await fn();
}

describe("sweepPendingRecovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    generateStudyPackageChunked.mockResolvedValue({ summary: [{ topic_title: "X" }], teachingSynthesisStatus: "completed" });
    StudyPackage.updateOne.mockResolvedValue({ modifiedCount: 1 }); // claims succeed by default
  });

  it("does nothing when there are no candidates", async () => {
    mockFind([]);
    await sweepPendingRecovery();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("queries for completed+pending-checkpoint, completed+degraded-synthesis, and waiting_for_ai packages", async () => {
    mockFind([]);
    await sweepPendingRecovery();
    const queryArg = StudyPackage.find.mock.calls[0][0];
    expect(queryArg.$or).toEqual([
      { status: "completed", "generationCheckpoints.status": "pending" },
      { status: "completed", teachingSynthesisStatus: "degraded" },
      { status: "waiting_for_ai" },
    ]);
  });

  it("resumes a package with a degraded teaching synthesis by re-running generateStudyPackageChunked with every source's checkpoint marked completed (skips straight to re-attempting synthesis)", async () => {
    mockFind([candidateDoc({ status: "completed" })]);
    mockFindById(fullDoc({ generationCheckpoints: [{ sourceOrder: 0, status: "completed", chapters: [{ topic_title: "X" }] }] }));

    await sweepPendingRecovery();
    expect(enqueue).toHaveBeenCalledTimes(1);
    await runEnqueuedJobs();

    expect(generateStudyPackageChunked).toHaveBeenCalledTimes(1);
    const [, , , , existingCheckpoints] = generateStudyPackageChunked.mock.calls[0];
    expect(existingCheckpoints.get(0).status).toBe("completed");
    expect(StudyPackage.updateOne).toHaveBeenCalledWith(
      { _id: "pkg1" },
      expect.objectContaining({ teachingSynthesisStatus: "completed" })
    );
  });

  it("still resumes a package with a source left pending (pre-existing behavior, unaffected by the new query branch)", async () => {
    mockFind([candidateDoc()]);
    mockFindById(fullDoc({ generationCheckpoints: [{ sourceOrder: 0, status: "pending", attempts: 2 }] }));

    await sweepPendingRecovery();
    await runEnqueuedJobs();

    expect(generateStudyPackageChunked).toHaveBeenCalledTimes(1);
    expect(runFilesRetry).not.toHaveBeenCalled();
  });

  it("still routes a whole-package waiting_for_ai pause through runFilesRetry, not generateStudyPackageChunked directly", async () => {
    mockFind([candidateDoc({ status: "waiting_for_ai", waitingForAi: { since: new Date(), retryAfterMs: undefined } })]);
    mockFindById(fullDoc({ status: "queued" })); // claim already flipped status by the time the resume path re-fetches

    await sweepPendingRecovery();
    await runEnqueuedJobs();

    expect(runFilesRetry).toHaveBeenCalledTimes(1);
    expect(generateStudyPackageChunked).not.toHaveBeenCalled();
  });

  it("skips a waiting_for_ai package whose provider-supplied retryAfterMs hasn't elapsed yet", async () => {
    mockFind([candidateDoc({ status: "waiting_for_ai", waitingForAi: { since: new Date(), retryAfterMs: 60 * 60 * 1000 } })]);

    await sweepPendingRecovery();

    expect(enqueue).not.toHaveBeenCalled();
    expect(StudyPackage.updateOne).not.toHaveBeenCalled(); // never even attempts the claim
  });

  it("skips a candidate with no saved sources/extracted_text (nothing to resume from)", async () => {
    mockFind([candidateDoc({ status: "completed", sources: [] })]);

    await sweepPendingRecovery();

    expect(enqueue).not.toHaveBeenCalled();
    expect(StudyPackage.updateOne).not.toHaveBeenCalled();
  });

  // --- PRODUCTION_AUDIT.md BUG-04: atomic claim prevents double-enqueue ---

  it("does NOT enqueue a resume job when the atomic claim fails (another tick already claimed it)", async () => {
    mockFind([candidateDoc({ status: "completed" })]);
    StudyPackage.updateOne.mockResolvedValue({ modifiedCount: 0 }); // claim lost the race

    await sweepPendingRecovery();

    expect(enqueue).not.toHaveBeenCalled();
    expect(StudyPackage.findById).not.toHaveBeenCalled();
  });

  it("does NOT enqueue a waiting_for_ai resume when its claim (the status:'waiting_for_ai'->'queued' flip) fails", async () => {
    mockFind([candidateDoc({ status: "waiting_for_ai", waitingForAi: { since: new Date() } })]);
    StudyPackage.updateOne.mockResolvedValue({ modifiedCount: 0 });

    await sweepPendingRecovery();

    expect(enqueue).not.toHaveBeenCalled();
  });

  it("issues the claim as a conditional updateOne scoped to this exact package and its expected pre-claim state", async () => {
    mockFind([candidateDoc({ status: "completed" })]);
    mockFindById(fullDoc());

    await sweepPendingRecovery();

    const claimCall = StudyPackage.updateOne.mock.calls[0];
    expect(claimCall[0]).toMatchObject({ _id: "pkg1", status: "completed" });
    expect(claimCall[1]).toEqual({ $set: { recoveryClaimedAt: expect.any(Date) } });
  });

  it("clears recoveryClaimedAt on successful recovery (so a stale claim never lingers after success)", async () => {
    mockFind([candidateDoc({ status: "completed" })]);
    mockFindById(fullDoc());

    await sweepPendingRecovery();
    await runEnqueuedJobs();

    const saveCall = StudyPackage.updateOne.mock.calls.find(([, update]) => update.$unset?.recoveryClaimedAt !== undefined && update.summary);
    expect(saveCall).toBeTruthy();
  });

  it("clears recoveryClaimedAt even when the recovery attempt itself fails, so the next sweep tick can retry promptly", async () => {
    mockFind([candidateDoc({ status: "completed" })]);
    mockFindById(fullDoc());
    generateStudyPackageChunked.mockRejectedValue(new Error("still no luck"));

    await sweepPendingRecovery();
    await runEnqueuedJobs();

    const clearCall = StudyPackage.updateOne.mock.calls.find(([filter, update]) => filter._id === "pkg1" && update.$unset?.recoveryClaimedAt === "");
    expect(clearCall).toBeTruthy();
  });

  it("re-checks status:'completed' inside resumePendingSections after re-fetching (defends against a doc that changed between claim and fetch)", async () => {
    mockFind([candidateDoc({ status: "completed" })]);
    mockFindById(fullDoc({ status: "failed" })); // changed underneath us somehow

    await sweepPendingRecovery();
    await runEnqueuedJobs();

    expect(generateStudyPackageChunked).not.toHaveBeenCalled();
  });
});
