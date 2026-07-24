import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

const { default: User } = await import("../models/User.js");
const { default: StudyPackage } = await import("../models/StudyPackage.js");
const { default: QuizAttempt } = await import("../models/QuizAttempt.js");
const { default: FlashcardReview } = await import("../models/FlashcardReview.js");
const { default: AiUsage } = await import("../models/AiUsage.js");
const { purgeDeletedPackages } = await import("./packageDeletion.js");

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
  await Promise.all([User.deleteMany({}), StudyPackage.deleteMany({}), QuizAttempt.deleteMany({}), FlashcardReview.deleteMany({}), AiUsage.deleteMany({})]);
});

const THIRTY_ONE_DAYS_AGO = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
const ONE_DAY_AGO = new Date(Date.now() - 24 * 60 * 60 * 1000);

describe("purgeDeletedPackages", () => {
  it("hard-deletes a package (and its QuizAttempt/FlashcardReview/AiUsage) once past the 30-day trash window", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "purgepkg@example.com", passwordHash: "x" });
    const pkg = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "T" }, deletedAt: THIRTY_ONE_DAYS_AGO });
    await QuizAttempt.create({ owner: user._id, package: pkg._id, answers: [], score: 1, total: 1, scorePct: 100 });
    await FlashcardReview.create({ owner: user._id, package: pkg._id, cardIndex: 0, front: "F", known: true });
    await AiUsage.create({ owner: user._id, package: pkg._id, kind: "generate", model: "test-model", promptTokens: 1, candidatesTokens: 1, totalTokens: 2 });

    const result = await purgeDeletedPackages();
    expect(result.purged).toBe(1);

    expect(await StudyPackage.findById(pkg._id)).toBeNull();
    expect(await QuizAttempt.countDocuments({ package: pkg._id })).toBe(0);
    expect(await FlashcardReview.countDocuments({ package: pkg._id })).toBe(0);
    expect(await AiUsage.countDocuments({ package: pkg._id })).toBe(0);
  });

  it("leaves a package deleted less than 30 days ago alone — still restorable", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "purgepkg2@example.com", passwordHash: "x" });
    const pkg = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "T" }, deletedAt: ONE_DAY_AGO });

    const result = await purgeDeletedPackages();
    expect(result.purged).toBe(0);
    expect(await StudyPackage.findById(pkg._id)).not.toBeNull();
  });

  it("never touches an active (non-deleted) package", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "purgepkg3@example.com", passwordHash: "x" });
    const pkg = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "Active" } });

    await purgeDeletedPackages();
    expect(await StudyPackage.findById(pkg._id)).not.toBeNull();
  });

  it("only cascades child records belonging to the purged package, not a sibling package's", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "purgepkg4@example.com", passwordHash: "x" });
    const purged = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "Purged" }, deletedAt: THIRTY_ONE_DAYS_AGO });
    const kept = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "Kept" } });
    await QuizAttempt.create({ owner: user._id, package: purged._id, answers: [], score: 1, total: 1, scorePct: 100 });
    await QuizAttempt.create({ owner: user._id, package: kept._id, answers: [], score: 1, total: 1, scorePct: 100 });

    await purgeDeletedPackages();

    expect(await StudyPackage.findById(kept._id)).not.toBeNull();
    expect(await QuizAttempt.countDocuments({ package: kept._id })).toBe(1);
  });
});
