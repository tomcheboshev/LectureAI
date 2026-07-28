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
    create: vi.fn(),
  },
}));

import StructuredLecture from "../models/StructuredLecture.js";
import StudyPackage from "../models/StudyPackage.js";
import { findDuplicateStructuredLecture, findClonablePackage, cloneCompletedPackage } from "./structuredLecture.js";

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

describe("cloneCompletedPackage", () => {
  it("spreads the original's fields onto a new document for the new owner, dropping _id/createdAt/updatedAt", async () => {
    StudyPackage.create.mockResolvedValue({ _id: "new1" });
    const original = { _id: "old1", createdAt: new Date(), updatedAt: new Date(), owner: "u1", summary: [{ x: 1 }], status: "completed" };

    await cloneCompletedPackage({ original, owner: "u2" });

    expect(StudyPackage.create).toHaveBeenCalledWith({ owner: "u2", summary: [{ x: 1 }], status: "completed" });
  });
});
