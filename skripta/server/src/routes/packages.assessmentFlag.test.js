import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";

process.env.JWT_ACCESS_SECRET = "test-access-secret-do-not-use-in-real-deployments";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-do-not-use-in-real-deployments";
// Deliberately NOT setting ASSESSMENT_GENERATION_ENABLED — this file tests
// the default (unset/off) state, i.e. what every real deployment gets
// unless someone opts back in. packages.aiQuota.test.js sets it to "true"
// to test the quota gate that sits behind this flag.

// AI_PIPELINE_AUDIT.md P1-1 — deferred ASSESSMENT (quiz/flashcards/
// practice_tasks/true_false/learning_path) and explain/"chat" are
// phase-gated off by default so no AI call happens for either, at all.
const explainConceptMock = vi.fn().mockResolvedValue("An explanation.");
const generateAssessmentForPackageMock = vi.fn().mockResolvedValue({ quiz: [{ q: 1 }] });
vi.mock("../ai/index.js", () => ({
  generateTeachingOnly: vi.fn(),
  generateAssessmentForPackage: (...args) => generateAssessmentForPackageMock(...args),
  generateStudyPackageChunked: vi.fn(),
  extractImageText: vi.fn(),
  regenerateSectionCore: vi.fn(),
  explainConcept: (...args) => explainConceptMock(...args),
}));

const { default: app } = await import("../app.js");
const { default: User } = await import("../models/User.js");
const { default: StudyPackage } = await import("../models/StudyPackage.js");
const { signAccessToken } = await import("../services/auth/tokens.js");
const { runAssessmentGeneration } = await import("./packages.js");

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
  explainConceptMock.mockClear();
  generateAssessmentForPackageMock.mockClear();
});

async function makeUserAndToken(overrides = {}) {
  const user = await User.create({ firstName: "A", lastName: "B", email: `flag-${Date.now()}-${Math.random()}@example.com`, passwordHash: "x", plan: "free", ...overrides });
  return { user, token: signAccessToken(user._id) };
}

describe("Assessment/explain phase gate (ASSESSMENT_GENERATION_ENABLED unset — default OFF)", () => {
  it("POST /:id/generate-assessment does not enqueue or call the AI, marks assessmentStatus 'failed' with a clean message, and charges no quota", async () => {
    const { user, token } = await makeUserAndToken();
    const pkg = await StudyPackage.create({
      owner: user._id,
      status: "completed",
      metadata: { video_title: "T" },
      summary: [{ topic_title: "X", description: "Y" }],
      assessmentStatus: "pending",
    });

    const res = await request(app).post(`/api/packages/${pkg._id}/generate-assessment`).set("Authorization", `Bearer ${token}`).send({});

    expect(res.status).toBe(200);
    expect(res.body.assessmentStatus).toBe("failed");
    expect(res.body.assessmentError).toMatch(/temporarily unavailable/i);
    expect(generateAssessmentForPackageMock).not.toHaveBeenCalled();
    const stored = await StudyPackage.findById(pkg._id).lean();
    expect(stored.assessmentStatus).toBe("failed");
    expect((await User.findById(user._id).lean()).aiActionUsage?.count || 0).toBe(0);
  });

  it("does not touch an assessment that already completed before the flag was turned off", async () => {
    const { user, token } = await makeUserAndToken();
    const pkg = await StudyPackage.create({
      owner: user._id,
      status: "completed",
      metadata: { video_title: "T" },
      summary: [{ topic_title: "X", description: "Y" }],
      assessmentStatus: "completed",
      quiz: [{ q: 1 }],
    });

    const res = await request(app).post(`/api/packages/${pkg._id}/generate-assessment`).set("Authorization", `Bearer ${token}`).send({});

    expect(res.status).toBe(409); // pre-existing "already generated" guard, unaffected by the flag
    const stored = await StudyPackage.findById(pkg._id).lean();
    expect(stored.assessmentStatus).toBe("completed");
  });

  it("POST /:id/explain returns 503 without calling the AI or consuming quota", async () => {
    const { user, token } = await makeUserAndToken();
    const pkg = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "T" } });

    const res = await request(app)
      .post(`/api/packages/${pkg._id}/explain`)
      .set("Authorization", `Bearer ${token}`)
      .send({ term: "Deadlock", action: "simpler" });

    expect(res.status).toBe(503);
    expect(explainConceptMock).not.toHaveBeenCalled();
    expect((await User.findById(user._id).lean()).aiActionUsage?.count || 0).toBe(0);
  });

  it("POST /:id/explain for a non-owner still returns 404, not 503 — ownership is checked before the feature gate", async () => {
    const { token: tokenA } = await makeUserAndToken();
    const { user: userB } = await makeUserAndToken();
    const pkg = await StudyPackage.create({ owner: userB._id, status: "completed", metadata: { video_title: "Someone else's package" } });

    const res = await request(app)
      .post(`/api/packages/${pkg._id}/explain`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ term: "x", action: "simpler" });

    expect(res.status).toBe(404);
  });

  it("runAssessmentGeneration (the reconcile-sweep resume path for a stranded pre-flag job) also honors the flag", async () => {
    const { user } = await makeUserAndToken();
    const pkg = await StudyPackage.create({
      owner: user._id,
      status: "completed",
      metadata: { video_title: "T" },
      summary: [{ topic_title: "X", description: "Y" }],
      assessmentStatus: "generating",
      assessmentStartedAt: new Date(),
    });

    await runAssessmentGeneration(pkg._id, user._id);

    expect(generateAssessmentForPackageMock).not.toHaveBeenCalled();
    const stored = await StudyPackage.findById(pkg._id).lean();
    expect(stored.assessmentStatus).toBe("failed");
    expect(stored.assessmentError).toMatch(/temporarily unavailable/i);
  });
});
