import { describe, it, expect } from "vitest";
import jwt from "jsonwebtoken";
import request from "supertest";

process.env.JWT_ACCESS_SECRET = "test-access-secret-do-not-use-in-real-deployments";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-do-not-use-in-real-deployments";

const { default: app } = await import("../app.js");

function tokenWithPlan(plan) {
  return jwt.sign({ sub: "000000000000000000000000", plan }, process.env.JWT_ACCESS_SECRET, { expiresIn: "15m" });
}

// Asserts against the real RateLimit-Limit response header (standardHeaders:
// true) rather than reaching into the middleware's internals — this is what
// actually proves the ceiling differs per plan for a real request, not just
// that the plan-reading function returns the right string in isolation.
describe("planAwareLimiter — global /api rate limit ceiling", () => {
  it("gives an anonymous request the Free-tier ceiling", async () => {
    const res = await request(app).get("/api/health");
    expect(res.headers["ratelimit-limit"]).toBe("600");
  });

  it("gives a Free-plan token the Free-tier ceiling", async () => {
    const res = await request(app).get("/api/health").set("Authorization", `Bearer ${tokenWithPlan("free")}`);
    expect(res.headers["ratelimit-limit"]).toBe("600");
  });

  it("gives a Pro-plan token a higher ceiling than Free", async () => {
    const res = await request(app).get("/api/health").set("Authorization", `Bearer ${tokenWithPlan("pro")}`);
    expect(res.headers["ratelimit-limit"]).toBe("1500");
  });

  it("gives an Enterprise-plan token the highest ceiling", async () => {
    const res = await request(app).get("/api/health").set("Authorization", `Bearer ${tokenWithPlan("enterprise")}`);
    expect(res.headers["ratelimit-limit"]).toBe("3000");
  });

  it("falls back to the Free-tier ceiling for a malformed/invalid token rather than throwing", async () => {
    const res = await request(app).get("/api/health").set("Authorization", "Bearer not-a-real-jwt");
    expect(res.status).not.toBe(500);
    expect(res.headers["ratelimit-limit"]).toBe("600");
  });

  it("falls back to the Free-tier ceiling for a valid token with no plan claim", async () => {
    const noPlanToken = jwt.sign({ sub: "000000000000000000000000" }, process.env.JWT_ACCESS_SECRET, { expiresIn: "15m" });
    const res = await request(app).get("/api/health").set("Authorization", `Bearer ${noPlanToken}`);
    expect(res.headers["ratelimit-limit"]).toBe("600");
  });
});
