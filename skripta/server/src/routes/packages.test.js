import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";

process.env.JWT_ACCESS_SECRET = "test-access-secret-do-not-use-in-real-deployments";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-do-not-use-in-real-deployments";

const { default: app } = await import("../app.js");
const { default: User } = await import("../models/User.js");
const { default: StudyPackage } = await import("../models/StudyPackage.js");
const { default: QuizAttempt } = await import("../models/QuizAttempt.js");
const { default: FlashcardReview } = await import("../models/FlashcardReview.js");
const { default: AiUsage } = await import("../models/AiUsage.js");
const { signAccessToken } = await import("../services/auth/tokens.js");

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

// Goes through the real DELETE /api/packages/:id HTTP route (not a
// reimplementation of its query logic) — this is what actually proves the
// route handler itself cascades correctly, not just that the underlying
// Mongoose queries work in isolation.
describe("DELETE /api/packages/:id cascades to related records", () => {
  it("deletes QuizAttempt/FlashcardReview/AiUsage rows that referenced the deleted package, and nothing else's", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "cascade@example.com", passwordHash: "x" });
    const token = signAccessToken(user._id);

    const pkg = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "T" } });
    const otherPkg = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "Other" } });

    await QuizAttempt.create({ owner: user._id, package: pkg._id, answers: [], score: 1, total: 1, scorePct: 100 });
    await FlashcardReview.create({ owner: user._id, package: pkg._id, cardIndex: 0, front: "F", known: true });
    await AiUsage.create({ owner: user._id, package: pkg._id, kind: "generate", model: "test-model", promptTokens: 1, candidatesTokens: 1, totalTokens: 2 });
    // A record referencing a DIFFERENT package must survive the delete —
    // proves the cascade is scoped to the deleted package's id, not a blind
    // "delete everything this user owns."
    await QuizAttempt.create({ owner: user._id, package: otherPkg._id, answers: [], score: 1, total: 1, scorePct: 100 });

    const res = await request(app).delete(`/api/packages/${pkg._id}`).set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);

    expect(await StudyPackage.findById(pkg._id)).toBeNull();
    expect(await QuizAttempt.countDocuments({ package: pkg._id })).toBe(0);
    expect(await FlashcardReview.countDocuments({ package: pkg._id })).toBe(0);
    expect(await AiUsage.countDocuments({ package: pkg._id })).toBe(0);
    // The other package and its own record are untouched.
    expect(await StudyPackage.findById(otherPkg._id)).toBeTruthy();
    expect(await QuizAttempt.countDocuments({ package: otherPkg._id })).toBe(1);
  });

  it("404s (and cascades nothing) for a non-owned package", async () => {
    const owner = await User.create({ firstName: "Owner", lastName: "X", email: "owner2@example.com", passwordHash: "x" });
    const intruder = await User.create({ firstName: "Intruder", lastName: "X", email: "intruder2@example.com", passwordHash: "x" });
    const pkg = await StudyPackage.create({ owner: owner._id, status: "completed", metadata: { video_title: "T" } });
    await QuizAttempt.create({ owner: owner._id, package: pkg._id, answers: [], score: 1, total: 1, scorePct: 100 });

    const res = await request(app).delete(`/api/packages/${pkg._id}`).set("Authorization", `Bearer ${signAccessToken(intruder._id)}`);
    expect(res.status).toBe(404);
    expect(await StudyPackage.findById(pkg._id)).toBeTruthy();
    expect(await QuizAttempt.countDocuments({ package: pkg._id })).toBe(1);
  });
});
