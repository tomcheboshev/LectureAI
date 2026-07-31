import { describe, it, expect, vi, beforeEach } from "vitest";
import { hashCleanedText } from "./structuredLecture.js";

describe("hashCleanedText", () => {
  it("returns a stable 64-char hex SHA-256 digest", () => {
    const h1 = hashCleanedText("Hello world");
    const h2 = hashCleanedText("Hello world");
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
  });

  it("returns different hashes for different text", () => {
    expect(hashCleanedText("Hello world")).not.toBe(hashCleanedText("Hello there"));
  });
});

vi.mock("../models/StructuredLecture.js", () => ({ default: { findOne: vi.fn() } }));
vi.mock("../models/StudyPackage.js", () => ({
  default: {
    findOne: vi.fn(() => ({ select: vi.fn().mockReturnThis(), sort: vi.fn().mockReturnThis(), lean: vi.fn() })),
    updateOne: vi.fn(),
  },
}));

import StructuredLecture from "../models/StructuredLecture.js";
import StudyPackage from "../models/StudyPackage.js";
import { findDuplicateStructuredLecture, findClonablePackage, updatePackageWithClonedContent } from "./structuredLecture.js";

describe("findDuplicateStructuredLecture", () => {
  it("queries by owner + contentHash", async () => {
    StructuredLecture.findOne.mockResolvedValue({ _id: "sl1" });
    const result = await findDuplicateStructuredLecture({ owner: "u1", contentHash: "abc" });
    expect(StructuredLecture.findOne).toHaveBeenCalledWith({ owner: "u1", contentHash: "abc" });
    expect(result).toEqual({ _id: "sl1" });
  });
});

describe("findClonablePackage", () => {
  it("only matches a completed, non-deleted sibling package", async () => {
    const lean = vi.fn().mockResolvedValue({ _id: "p1", status: "completed" });
    const sort = vi.fn(() => ({ lean }));
    const select = vi.fn(() => ({ sort }));
    StudyPackage.findOne.mockReturnValue({ select });

    const result = await findClonablePackage({ owner: "u1", structuredLectureId: "sl1" });
    expect(StudyPackage.findOne).toHaveBeenCalledWith({ owner: "u1", structuredLectureId: "sl1", status: "completed", deletedAt: null });
    expect(result).toEqual({ _id: "p1", status: "completed" });
  });
});

describe("updatePackageWithClonedContent", () => {
  it("updates the existing placeholder doc in place, dropping _id/createdAt/updatedAt/owner from the $set", async () => {
    const original = { _id: "sibling1", createdAt: new Date(), updatedAt: new Date(), owner: "u1", summary: [{ x: 1 }], status: "completed" };

    await updatePackageWithClonedContent({ id: "placeholder1", original });

    // The id updated is the PLACEHOLDER's id (already sent to the client),
    // never the sibling's id — this is the entire point of the fix: the
    // client's id never changes. owner is excluded from the $set so the
    // placeholder's own ownership is never touched by content that came
    // from (necessarily) the same owner's sibling package.
    expect(StudyPackage.updateOne).toHaveBeenCalledWith({ _id: "placeholder1" }, { $set: { summary: [{ x: 1 }], status: "completed" } });
  });
});
