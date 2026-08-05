import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../models/StudyPackage.js", () => ({
  default: { updateOne: vi.fn() },
}));

import StudyPackage from "../models/StudyPackage.js";
import { saveCheckpoint, completedCheckpointsBySource, checkpointsBySource, MAX_CHECKPOINT_ATTEMPTS } from "./generationCheckpoints.js";

describe("saveCheckpoint", () => {
  beforeEach(() => vi.clearAllMocks());

  it("updates an existing checkpoint in place when one already exists for this source", async () => {
    StudyPackage.updateOne.mockResolvedValueOnce({ matchedCount: 1 });

    const checkpoint = { sourceOrder: 2, status: "completed", chapters: [{ topic_title: "X" }] };
    await saveCheckpoint("pkg1", checkpoint);

    expect(StudyPackage.updateOne).toHaveBeenCalledTimes(1);
    expect(StudyPackage.updateOne).toHaveBeenCalledWith(
      { _id: "pkg1", "generationCheckpoints.sourceOrder": 2 },
      { $set: { "generationCheckpoints.$": checkpoint } }
    );
  });

  it("pushes a new checkpoint when none exists yet for this source", async () => {
    StudyPackage.updateOne.mockResolvedValueOnce({ matchedCount: 0 }); // positional update found nothing
    StudyPackage.updateOne.mockResolvedValueOnce({ matchedCount: 1 }); // push succeeded

    const checkpoint = { sourceOrder: 3, status: "pending", attempts: 1, lastError: "timed out" };
    await saveCheckpoint("pkg1", checkpoint);

    expect(StudyPackage.updateOne).toHaveBeenCalledTimes(2);
    expect(StudyPackage.updateOne).toHaveBeenNthCalledWith(2, { _id: "pkg1" }, { $push: { generationCheckpoints: checkpoint } });
  });
});

describe("completedCheckpointsBySource", () => {
  it("returns a Map of only the completed checkpoints, keyed by sourceOrder", () => {
    const doc = {
      generationCheckpoints: [
        { sourceOrder: 0, status: "completed", chapters: [{ topic_title: "A" }] },
        { sourceOrder: 1, status: "pending" },
        { sourceOrder: 2, status: "failed" },
        { sourceOrder: 3, status: "completed", chapters: [{ topic_title: "D" }] },
      ],
    };
    const map = completedCheckpointsBySource(doc);
    expect(map.size).toBe(2);
    expect(map.get(0).chapters).toEqual([{ topic_title: "A" }]);
    expect(map.get(3).chapters).toEqual([{ topic_title: "D" }]);
    expect(map.has(1)).toBe(false);
    expect(map.has(2)).toBe(false);
  });

  it("returns an empty Map for a package with no checkpoints at all", () => {
    expect(completedCheckpointsBySource({}).size).toBe(0);
    expect(completedCheckpointsBySource(null).size).toBe(0);
  });
});

describe("checkpointsBySource", () => {
  it("returns every checkpoint regardless of status, keyed by sourceOrder", () => {
    const doc = {
      generationCheckpoints: [
        { sourceOrder: 0, status: "completed", chapters: [{ topic_title: "A" }] },
        { sourceOrder: 1, status: "pending", attempts: 2, lastError: "timed out" },
        { sourceOrder: 2, status: "failed", attempts: 5 },
      ],
    };
    const map = checkpointsBySource(doc);
    expect(map.size).toBe(3);
    expect(map.get(1).attempts).toBe(2);
    expect(map.get(2).status).toBe("failed");
  });

  it("returns an empty Map for a package with no checkpoints", () => {
    expect(checkpointsBySource({}).size).toBe(0);
    expect(checkpointsBySource(null).size).toBe(0);
  });
});

describe("MAX_CHECKPOINT_ATTEMPTS", () => {
  it("is a small, finite ceiling — pending sections don't retry forever", () => {
    expect(MAX_CHECKPOINT_ATTEMPTS).toBeGreaterThan(0);
    expect(MAX_CHECKPOINT_ATTEMPTS).toBeLessThanOrEqual(10);
  });
});
