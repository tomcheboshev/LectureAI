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

// Goes through the real HTTP routes (not a reimplementation of their query
// logic) — this is what actually proves the route handlers themselves
// behave correctly, not just that the underlying Mongoose queries work in
// isolation. DELETE is a soft-delete (sets deletedAt) since the "add a
// soft-delete/recycle-bin option for study packages" task — the actual
// cascade-delete of QuizAttempt/FlashcardReview/AiUsage now happens later,
// in services/packageDeletion.test.js, once the 30-day trash window
// elapses, not immediately here.
describe("DELETE /api/packages/:id — soft delete", () => {
  it("sets deletedAt instead of removing the package or its child records", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "softdel@example.com", passwordHash: "x" });
    const token = signAccessToken(user._id);
    const pkg = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "T" } });
    await QuizAttempt.create({ owner: user._id, package: pkg._id, answers: [], score: 1, total: 1, scorePct: 100 });

    const res = await request(app).delete(`/api/packages/${pkg._id}`).set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);

    const stored = await StudyPackage.findById(pkg._id).lean();
    expect(stored).not.toBeNull();
    expect(stored.deletedAt).toBeInstanceOf(Date);
    expect(await QuizAttempt.countDocuments({ package: pkg._id })).toBe(1); // untouched — deferred to purge
  });

  it("404s (and changes nothing) for a non-owned package", async () => {
    const owner = await User.create({ firstName: "Owner", lastName: "X", email: "owner2@example.com", passwordHash: "x" });
    const intruder = await User.create({ firstName: "Intruder", lastName: "X", email: "intruder2@example.com", passwordHash: "x" });
    const pkg = await StudyPackage.create({ owner: owner._id, status: "completed", metadata: { video_title: "T" } });

    const res = await request(app).delete(`/api/packages/${pkg._id}`).set("Authorization", `Bearer ${signAccessToken(intruder._id)}`);
    expect(res.status).toBe(404);
    expect((await StudyPackage.findById(pkg._id).lean()).deletedAt).toBeNull();
  });

  it("404s on a second delete of an already-deleted package, rather than resetting its deletedAt timestamp", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "softdel2@example.com", passwordHash: "x" });
    const token = signAccessToken(user._id);
    const pkg = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "T" }, deletedAt: new Date(Date.now() - 60000) });

    const res = await request(app).delete(`/api/packages/${pkg._id}`).set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(404);
  });
});

describe("Soft-deleted packages are excluded from normal list/get, visible only in trash", () => {
  it("GET /api/packages excludes soft-deleted packages", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "list1@example.com", passwordHash: "x" });
    const token = signAccessToken(user._id);
    await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "Active" } });
    await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "Deleted" }, deletedAt: new Date() });

    const res = await request(app).get("/api/packages").set("Authorization", `Bearer ${token}`);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].metadata.video_title).toBe("Active");
  });

  it("GET /api/packages/stats excludes soft-deleted packages from every count", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "stats3@example.com", passwordHash: "x" });
    const token = signAccessToken(user._id);
    await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "Active" }, quiz: [{ question: "Q" }] });
    await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "Deleted" }, quiz: [{ question: "Q1" }, { question: "Q2" }], deletedAt: new Date() });

    const res = await request(app).get("/api/packages/stats").set("Authorization", `Bearer ${token}`);
    expect(res.body.totalPackages).toBe(1);
    expect(res.body.totalQuiz).toBe(1);
  });

  it("GET /api/packages/:id 404s for a soft-deleted package, same as if it didn't exist", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "get1@example.com", passwordHash: "x" });
    const token = signAccessToken(user._id);
    const pkg = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "T" }, deletedAt: new Date() });

    const res = await request(app).get(`/api/packages/${pkg._id}`).set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(404);
  });

  it("GET /api/packages/trash lists only soft-deleted packages, newest-deleted first", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "trash1@example.com", passwordHash: "x" });
    const token = signAccessToken(user._id);
    await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "Active" } });
    await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "Older delete" }, deletedAt: new Date(Date.now() - 60000) });
    await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "Newer delete" }, deletedAt: new Date() });

    const res = await request(app).get("/api/packages/trash").set("Authorization", `Bearer ${token}`);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.items[0].metadata.video_title).toBe("Newer delete");
    expect(res.body.items[1].metadata.video_title).toBe("Older delete");
  });

  it("GET /api/packages/trash never returns another user's deleted packages", async () => {
    const owner = await User.create({ firstName: "Owner", lastName: "X", email: "trashowner@example.com", passwordHash: "x" });
    const intruder = await User.create({ firstName: "Intruder", lastName: "X", email: "trashintruder@example.com", passwordHash: "x" });
    await StudyPackage.create({ owner: owner._id, status: "completed", metadata: { video_title: "T" }, deletedAt: new Date() });

    const res = await request(app).get("/api/packages/trash").set("Authorization", `Bearer ${signAccessToken(intruder._id)}`);
    expect(res.body.items).toHaveLength(0);
  });
});

describe("POST /api/packages/:id/restore", () => {
  it("clears deletedAt, making the package reappear in the normal list", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "restore1@example.com", passwordHash: "x" });
    const token = signAccessToken(user._id);
    const pkg = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "T" }, deletedAt: new Date() });

    const res = await request(app).post(`/api/packages/${pkg._id}/restore`).set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect((await StudyPackage.findById(pkg._id).lean()).deletedAt).toBeNull();

    const list = await request(app).get("/api/packages").set("Authorization", `Bearer ${token}`);
    expect(list.body.items).toHaveLength(1);
  });

  it("404s for a package that isn't actually deleted", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "restore2@example.com", passwordHash: "x" });
    const token = signAccessToken(user._id);
    const pkg = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "T" } });

    const res = await request(app).post(`/api/packages/${pkg._id}/restore`).set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(404);
  });

  it("404s for another user's deleted package", async () => {
    const owner = await User.create({ firstName: "Owner", lastName: "X", email: "restoreowner@example.com", passwordHash: "x" });
    const intruder = await User.create({ firstName: "Intruder", lastName: "X", email: "restoreintruder@example.com", passwordHash: "x" });
    const pkg = await StudyPackage.create({ owner: owner._id, status: "completed", metadata: { video_title: "T" }, deletedAt: new Date() });

    const res = await request(app).post(`/api/packages/${pkg._id}/restore`).set("Authorization", `Bearer ${signAccessToken(intruder._id)}`);
    expect(res.status).toBe(404);
    expect((await StudyPackage.findById(pkg._id).lean()).deletedAt).not.toBeNull();
  });
});
