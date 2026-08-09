import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";

process.env.JWT_ACCESS_SECRET = "test-access-secret-do-not-use-in-real-deployments";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-do-not-use-in-real-deployments";
// explain/generate-assessment are phase-gated off by default
// (AI_PIPELINE_AUDIT.md P1-1, see packages.js's ASSESSMENT_GENERATION_ENABLED) —
// this file specifically tests the per-user AI-action quota gate on those
// two routes, which sits behind the phase flag, so it must force the flag
// on to reach the code under test. packages.assessmentFlag.test.js covers
// the flag-off behavior itself.
process.env.ASSESSMENT_GENERATION_ENABLED = "true";

// Real route-level integration test for PRODUCTION_AUDIT.md BUG-02/P0-1 —
// explain/regenerate/generate-assessment must be gated by a per-user daily
// AI-action quota. The AI calls themselves are stubbed (this test is about
// the quota gate, not the generation pipeline) so it never needs a real or
// mock provider — a rejected request should never even reach these mocks.
const explainConceptMock = vi.fn().mockResolvedValue("An explanation.");
const regenerateSectionCoreMock = vi.fn().mockResolvedValue({ key: "study_notes", value: { main_ideas: ["x"] } });
const generateAssessmentForPackageMock = vi.fn().mockResolvedValue({ quiz: [] });
vi.mock("../ai/index.js", () => ({
  generateTeachingOnly: vi.fn(),
  generateAssessmentForPackage: (...args) => generateAssessmentForPackageMock(...args),
  generateStudyPackageChunked: vi.fn(),
  extractImageText: vi.fn(),
  regenerateSectionCore: (...args) => regenerateSectionCoreMock(...args),
  explainConcept: (...args) => explainConceptMock(...args),
}));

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
  explainConceptMock.mockClear();
  regenerateSectionCoreMock.mockClear();
  generateAssessmentForPackageMock.mockClear();
});

async function makeUserAndToken(overrides = {}) {
  const user = await User.create({ firstName: "A", lastName: "B", email: `quota-${Date.now()}-${Math.random()}@example.com`, passwordHash: "x", plan: "free", ...overrides });
  return { user, token: signAccessToken(user._id) };
}

describe("AI action quota gate (explain/regenerate/generate-assessment)", () => {
  it("POST /:id/explain succeeds under the limit and increments the user's daily counter", async () => {
    const { user, token } = await makeUserAndToken();
    const pkg = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "T" } });

    const res = await request(app)
      .post(`/api/packages/${pkg._id}/explain`)
      .set("Authorization", `Bearer ${token}`)
      .send({ term: "Deadlock", action: "simpler" });

    expect(res.status).toBe(200);
    expect(explainConceptMock).toHaveBeenCalledTimes(1);
    expect((await User.findById(user._id).lean()).aiActionUsage.count).toBe(1);
  });

  it("POST /:id/explain returns 402 upgradeRequired once the free plan's daily limit is reached, without calling the AI", async () => {
    const { user, token } = await makeUserAndToken({ aiActionUsage: { count: 20, windowStart: new Date() } }); // free limit is 20
    const pkg = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "T" } });

    const res = await request(app)
      .post(`/api/packages/${pkg._id}/explain`)
      .set("Authorization", `Bearer ${token}`)
      .send({ term: "Deadlock", action: "simpler" });

    expect(res.status).toBe(402);
    expect(res.body.upgradeRequired).toBe(true);
    expect(res.body.reason).toBe("ai_action_limit");
    expect(explainConceptMock).not.toHaveBeenCalled();
  });

  it("POST /:id/regenerate returns 402 at the limit, without calling regenerateSectionCore", async () => {
    const { user, token } = await makeUserAndToken({ aiActionUsage: { count: 20, windowStart: new Date() } });
    const pkg = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "T" }, raw_transcript: "some transcript" });

    const res = await request(app)
      .post(`/api/packages/${pkg._id}/regenerate`)
      .set("Authorization", `Bearer ${token}`)
      .send({ section: "study_notes" });

    expect(res.status).toBe(402);
    expect(res.body.upgradeRequired).toBe(true);
    expect(regenerateSectionCoreMock).not.toHaveBeenCalled();
  });

  it("POST /:id/generate-assessment returns 402 at the limit, without enqueueing a job or flipping assessmentStatus", async () => {
    const { user, token } = await makeUserAndToken({ aiActionUsage: { count: 20, windowStart: new Date() } });
    const pkg = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "T" }, summary: [{ topic_title: "X", description: "Y" }], assessmentStatus: "pending" });

    const res = await request(app).post(`/api/packages/${pkg._id}/generate-assessment`).set("Authorization", `Bearer ${token}`).send({});

    expect(res.status).toBe(402);
    expect(res.body.upgradeRequired).toBe(true);
    const stored = await StudyPackage.findById(pkg._id).lean();
    expect(stored.assessmentStatus).toBe("pending"); // never flipped to "generating"
  });

  it("does NOT charge the quota for an idempotent re-poll while assessment is genuinely still in flight (fresh assessmentStartedAt)", async () => {
    const { user, token } = await makeUserAndToken();
    const pkg = await StudyPackage.create({
      owner: user._id,
      status: "completed",
      metadata: { video_title: "T" },
      summary: [{ topic_title: "X", description: "Y" }],
      assessmentStatus: "generating",
      assessmentStartedAt: new Date(), // just started — not stale (see BUG-01's staleness guard)
    });

    const res = await request(app).post(`/api/packages/${pkg._id}/generate-assessment`).set("Authorization", `Bearer ${token}`).send({});

    expect(res.status).toBe(202);
    expect((await User.findById(user._id).lean()).aiActionUsage?.count || 0).toBe(0); // quota untouched — no new work started
    expect(generateAssessmentForPackageMock).not.toHaveBeenCalled();
  });

  it("BUG-01: treats a stranded assessment (assessmentStartedAt far in the past) as dead and re-triggers instead of swallowing the request forever", async () => {
    const { user, token } = await makeUserAndToken();
    const pkg = await StudyPackage.create({
      owner: user._id,
      status: "completed",
      metadata: { video_title: "T" },
      summary: [{ topic_title: "X", description: "Y" }],
      assessmentStatus: "generating",
      assessmentStartedAt: new Date(Date.now() - 15 * 60 * 1000), // 15 minutes ago — well past the 10-minute staleness threshold
    });

    const res = await request(app).post(`/api/packages/${pkg._id}/generate-assessment`).set("Authorization", `Bearer ${token}`).send({});

    // Re-triggers a genuinely new attempt: charges quota (a real new AI
    // action) and 202s exactly like a fresh trigger would, instead of the
    // pre-BUG-01-fix behavior of silently returning 202 forever with no job
    // ever actually running again. Deliberately does NOT re-query the
    // package afterward to inspect assessmentStatus — the mocked
    // generateAssessmentForPackage resolves near-instantly, so the real
    // (unmocked) job queue can complete the whole background job before
    // this assertion runs, racing assessmentStatus back to "completed"
    // legitimately. The response body and quota counter are what the route
    // itself sets synchronously, before enqueueing — those are safe to
    // assert on without a race.
    expect(res.status).toBe(202);
    expect(res.body.assessmentStatus).toBe("generating");
    expect((await User.findById(user._id).lean()).aiActionUsage.count).toBe(1);
  });

  it("pro plan gets a materially higher daily limit than free", async () => {
    // subscriptionStatus:"active" is required too — syncEffectivePlan()
    // (middleware/auth.js, every authenticated request) downgrades a "pro"
    // user back to "free" unless Stripe actually shows an active
    // subscription (or an unexpired grace period) backing it.
    const { user, token } = await makeUserAndToken({ plan: "pro", subscriptionStatus: "active", aiActionUsage: { count: 20, windowStart: new Date() } }); // would 402 on free
    const pkg = await StudyPackage.create({ owner: user._id, status: "completed", metadata: { video_title: "T" } });

    const res = await request(app)
      .post(`/api/packages/${pkg._id}/explain`)
      .set("Authorization", `Bearer ${token}`)
      .send({ term: "Deadlock", action: "simpler" });

    expect(res.status).toBe(200); // pro's limit (200) is nowhere near reached
  });
});
