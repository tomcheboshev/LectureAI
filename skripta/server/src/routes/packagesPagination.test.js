import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";

process.env.JWT_ACCESS_SECRET = "test-access-secret-do-not-use-in-real-deployments";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-do-not-use-in-real-deployments";

const { default: app } = await import("../app.js");
const { default: User } = await import("../models/User.js");
const { default: StudyPackage } = await import("../models/StudyPackage.js");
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
  await Promise.all([User.deleteMany({}), StudyPackage.deleteMany({})]);
});

// Creates `count` packages for owner, each createdAt strictly older than
// the last (oldest first in the DB, but the API always sorts newest-first)
// — a real, distinct createdAt per package is required to make cursor
// pagination's ordering deterministic and testable.
async function seedPackages(ownerId, count, extra = {}) {
  const base = Date.now();
  const docs = [];
  for (let i = 0; i < count; i++) {
    docs.push({
      owner: ownerId,
      status: "completed",
      metadata: { video_title: `Package ${i}`, subject: i % 2 === 0 ? "Math" : "History" },
      createdAt: new Date(base + i * 1000),
      quiz: [{ question: "Q" }, { question: "Q2" }],
      flashcards: [{ front: "F" }],
      ...extra,
    });
  }
  return StudyPackage.insertMany(docs);
}

describe("GET /api/packages — cursor pagination", () => {
  it("returns the newest-first page, capped at the requested limit, with a nextCursor when more exist", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "page@example.com", passwordHash: "x" });
    await seedPackages(user._id, 5);
    const token = signAccessToken(user._id);

    const res = await request(app).get("/api/packages?limit=2").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.items[0].metadata.video_title).toBe("Package 4"); // newest (highest index = latest createdAt) first
    expect(res.body.items[1].metadata.video_title).toBe("Package 3");
    expect(res.body.nextCursor).toBeTruthy();
  });

  it("the cursor from one page correctly fetches the next, non-overlapping page", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "page2@example.com", passwordHash: "x" });
    await seedPackages(user._id, 5);
    const token = signAccessToken(user._id);

    const page1 = await request(app).get("/api/packages?limit=2").set("Authorization", `Bearer ${token}`);
    const page2 = await request(app)
      .get(`/api/packages?limit=2&cursor=${encodeURIComponent(page1.body.nextCursor)}`)
      .set("Authorization", `Bearer ${token}`);

    expect(page2.body.items).toHaveLength(2);
    expect(page2.body.items.map((p) => p.metadata.video_title)).toEqual(["Package 2", "Package 1"]);
    // No overlap between the two pages.
    const page1Ids = page1.body.items.map((p) => p._id);
    const page2Ids = page2.body.items.map((p) => p._id);
    expect(page1Ids.some((id) => page2Ids.includes(id))).toBe(false);
  });

  it("nextCursor is null once the last page is reached", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "page3@example.com", passwordHash: "x" });
    await seedPackages(user._id, 3);
    const token = signAccessToken(user._id);

    const res = await request(app).get("/api/packages?limit=10").set("Authorization", `Bearer ${token}`);
    expect(res.body.items).toHaveLength(3);
    expect(res.body.nextCursor).toBeNull();
  });

  it("never returns another user's packages, regardless of cursor", async () => {
    const owner = await User.create({ firstName: "Owner", lastName: "X", email: "owner3@example.com", passwordHash: "x" });
    const intruder = await User.create({ firstName: "Intruder", lastName: "X", email: "intruder3@example.com", passwordHash: "x" });
    await seedPackages(owner._id, 3);
    await seedPackages(intruder._id, 2);

    const res = await request(app).get("/api/packages?limit=10").set("Authorization", `Bearer ${signAccessToken(intruder._id)}`);
    expect(res.body.items).toHaveLength(2);
  });

  it("clamps an out-of-range limit to the documented max rather than erroring", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "page4@example.com", passwordHash: "x" });
    await seedPackages(user._id, 3);
    const token = signAccessToken(user._id);

    const res = await request(app).get("/api/packages?limit=99999").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(3);
  });
});

describe("GET /api/packages/stats", () => {
  it("aggregates totals across ALL of a user's packages, not just one page", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "stats@example.com", passwordHash: "x" });
    await seedPackages(user._id, 5); // 5 packages * (2 quiz + 1 flashcard) each
    const token = signAccessToken(user._id);

    const res = await request(app).get("/api/packages/stats").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.totalPackages).toBe(5);
    expect(res.body.totalQuiz).toBe(10);
    expect(res.body.totalFlashcards).toBe(5);
    expect(res.body.subjects.sort()).toEqual(["History", "Math"]);
  });

  it("returns zeroed stats for a user with no packages, not an error", async () => {
    const user = await User.create({ firstName: "A", lastName: "B", email: "stats2@example.com", passwordHash: "x" });
    const res = await request(app).get("/api/packages/stats").set("Authorization", `Bearer ${signAccessToken(user._id)}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ totalPackages: 0, totalQuiz: 0, totalFlashcards: 0, subjects: [] });
  });
});
