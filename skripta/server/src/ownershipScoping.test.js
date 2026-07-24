import { describe, it, expect, beforeAll, afterAll } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";

// The single most important security property in this app (per
// production_tasks.md's Authorization category): user A must never be able
// to reach user B's data through an ID-based route, no matter which route.
// Every handler this suite covers is verified correct today by manual
// reading (they all key their first DB lookup off `{_id, owner: req.userId}`
// — see each route file), but that correctness depends entirely on every
// future route author remembering to repeat the same pattern. This
// suite exists so a regression here fails a test, not just a future manual
// re-read.
process.env.JWT_ACCESS_SECRET = "test-access-secret-do-not-use-in-real-deployments";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-do-not-use-in-real-deployments";

const { default: app } = await import("./app.js");
const { default: User } = await import("./models/User.js");
const { default: StudyPackage } = await import("./models/StudyPackage.js");
const { default: SupportTicket } = await import("./models/SupportTicket.js");
const { signAccessToken } = await import("./services/auth/tokens.js");

let mongod;
let userA, userB, tokenA, tokenB, pkg, ticket;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());

  userA = await User.create({ firstName: "Alice", lastName: "Owner", email: "alice@example.com", passwordHash: "irrelevant" });
  userB = await User.create({ firstName: "Bob", lastName: "Intruder", email: "bob@example.com", passwordHash: "irrelevant" });
  tokenA = signAccessToken(userA._id);
  tokenB = signAccessToken(userB._id);

  pkg = await StudyPackage.create({
    owner: userA._id,
    status: "completed",
    progress: 100,
    metadata: { video_title: "Alice's private package" },
    quiz: [{ question: "Q?", options: ["a", "b"], correctAnswer: "a", explanation: "because", difficulty: "easy", concept_tested: "x" }],
    flashcards: [{ front: "F", back: "B" }],
    raw_transcript: "some transcript text",
  });

  ticket = await SupportTicket.create({ owner: userA._id, subject: "Alice's private ticket", body: "help", priority: "normal" });
}, 60000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

function auth(token) {
  return { Authorization: `Bearer ${token}` };
}

// [method, static label for the test title, path-builder, body] — every
// ID-scoped route in packages.js, chat.js, and support.js as of this audit.
// Each entry's ownership check is the FIRST thing its handler does
// (verified by reading every one of these route files directly before
// writing this suite), so a 404 here means the ownership boundary held —
// none of these should ever need to reach the route's downstream business
// logic (AI calls, quiz scoring, etc.) for a non-owner, and this suite
// confirms that's still true.
//
// pathFn is a closure over the module-level `pkg`/`ticket`, deliberately
// only called from inside each `it`'s async body (after beforeAll has
// populated them) — NOT from the test title, which vitest evaluates during
// collection, before beforeAll runs.
const ROUTES = [
  ["get", "/api/packages/:id", () => `/api/packages/${pkg._id}`, undefined],
  ["patch", "/api/packages/:id", () => `/api/packages/${pkg._id}`, { video_title: "Hijacked title" }],
  ["post", "/api/packages/:id/duplicate", () => `/api/packages/${pkg._id}/duplicate`, {}],
  ["post", "/api/packages/:id/retry", () => `/api/packages/${pkg._id}/retry`, {}],
  ["post", "/api/packages/:id/regenerate", () => `/api/packages/${pkg._id}/regenerate`, { section: "quiz" }],
  ["post", "/api/packages/:id/explain", () => `/api/packages/${pkg._id}/explain`, { term: "x", action: "simpler" }],
  ["post", "/api/packages/:id/quiz-attempts", () => `/api/packages/${pkg._id}/quiz-attempts`, { answers: [{ questionIndex: 0, selected: "a" }] }],
  ["post", "/api/packages/:id/flashcard-reviews", () => `/api/packages/${pkg._id}/flashcard-reviews`, { cardIndex: 0, known: true }],
  ["delete", "/api/packages/:id", () => `/api/packages/${pkg._id}`, undefined],
  ["get", "/api/chat/:id", () => `/api/chat/${pkg._id}`, undefined],
  ["post", "/api/chat/:id", () => `/api/chat/${pkg._id}`, { messages: [{ role: "user", content: "hi" }] }],
  ["delete", "/api/chat/:id", () => `/api/chat/${pkg._id}`, undefined],
  ["get", "/api/support/:id", () => `/api/support/${ticket._id}`, undefined],
];

describe("Ownership scoping: user B can never reach user A's resources", () => {
  for (const [method, label, pathFn, body] of ROUTES) {
    it(`${method.toUpperCase()} ${label} returns 404 for a non-owner`, async () => {
      let req = request(app)[method](pathFn()).set(auth(tokenB));
      if (body !== undefined) req = req.send(body);
      const res = await req;
      expect(res.status).toBe(404);
      // Never leak the resource's existence/content in the error body either.
      expect(JSON.stringify(res.body)).not.toContain("Alice's private");
    });
  }

  it("sanity check: the owner CAN reach their own package (proves the route isn't just broken/always-404)", async () => {
    const res = await request(app).get(`/api/packages/${pkg._id}`).set(auth(tokenA));
    expect(res.status).toBe(200);
    expect(res.body.metadata.video_title).toBe("Alice's private package");
  });

  it("sanity check: the owner CAN reach their own support ticket", async () => {
    const res = await request(app).get(`/api/support/${ticket._id}`).set(auth(tokenA));
    expect(res.status).toBe(200);
    expect(res.body.ticket.subject).toBe("Alice's private ticket");
  });

  it("rejects a completely unauthenticated request the same way (401, before ownership is even checked)", async () => {
    const res = await request(app).get(`/api/packages/${pkg._id}`);
    expect(res.status).toBe(401);
  });
});
