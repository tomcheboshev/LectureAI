import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../models/User.js", () => ({
  default: { findById: vi.fn(), updateOne: vi.fn().mockResolvedValue({}) },
}));

import User from "../models/User.js";
import { assertAiActionAllowed } from "./aiQuota.js";
import { planLimits } from "./subscription.js";

function mockUser(aiActionUsage) {
  User.findById.mockReturnValue({ lean: vi.fn().mockResolvedValue(aiActionUsage ? { aiActionUsage } : {}) });
}

describe("assertAiActionAllowed", () => {
  beforeEach(() => vi.clearAllMocks());

  it("allows and initializes the window on a user's very first action", async () => {
    mockUser(null);
    await assertAiActionAllowed("u1", "free");
    expect(User.updateOne).toHaveBeenCalledWith(
      { _id: "u1" },
      expect.objectContaining({ aiActionUsage: expect.objectContaining({ count: 1 }) })
    );
  });

  it("increments the counter for a subsequent action within the same window, under the limit", async () => {
    mockUser({ count: 5, windowStart: new Date() });
    await assertAiActionAllowed("u1", "free"); // free limit is 20
    expect(User.updateOne).toHaveBeenCalledWith({ _id: "u1" }, { $inc: { "aiActionUsage.count": 1 } });
  });

  it("throws a 402 upgrade error once the plan's daily limit is reached", async () => {
    mockUser({ count: 20, windowStart: new Date() }); // free limit is 20
    let caught;
    try {
      await assertAiActionAllowed("u1", "free");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeTruthy();
    expect(caught.status).toBe(402);
    expect(caught.upgradeRequired).toBe(true);
    expect(caught.reason).toBe("ai_action_limit");
    expect(caught.limit).toBe(20);
    // Must NOT increment past the limit when rejecting.
    expect(User.updateOne).not.toHaveBeenCalled();
  });

  it("resets the window (not a permanent lockout) once 24h has elapsed since windowStart", async () => {
    const staleWindowStart = new Date(Date.now() - 25 * 60 * 60 * 1000); // 25h ago
    mockUser({ count: 20, windowStart: staleWindowStart }); // was at the limit, but window expired
    await assertAiActionAllowed("u1", "free");
    expect(User.updateOne).toHaveBeenCalledWith(
      { _id: "u1" },
      expect.objectContaining({ aiActionUsage: expect.objectContaining({ count: 1 }) })
    );
  });

  it("skips the DB entirely for a plan with an unmetered (Infinity) daily limit", async () => {
    const limits = planLimits("enterprise");
    const originalLimit = limits.maxAiActionsPerDay;
    limits.maxAiActionsPerDay = Infinity; // simulate a future unmetered tier without touching real config
    try {
      await assertAiActionAllowed("u1", "enterprise");
    } finally {
      limits.maxAiActionsPerDay = originalLimit;
    }
    expect(User.findById).not.toHaveBeenCalled();
    expect(User.updateOne).not.toHaveBeenCalled();
  });

  it("serializes concurrent calls for the same user so the count can't be raced past the limit", async () => {
    // Two concurrent calls both see count=19 (limit 20) if unlocked — only
    // one should be allowed to push past to 20; withLock (the real,
    // unmocked implementation) is what prevents this race.
    let currentCount = 19;
    User.findById.mockImplementation(() => ({ lean: vi.fn().mockResolvedValue({ aiActionUsage: { count: currentCount, windowStart: new Date() } }) }));
    User.updateOne.mockImplementation(async (_filter, update) => {
      if (update.$inc) currentCount += update.$inc["aiActionUsage.count"];
      return {};
    });

    const results = await Promise.allSettled([assertAiActionAllowed("u1", "free"), assertAiActionAllowed("u1", "free")]);
    const fulfilled = results.filter((r) => r.status === "fulfilled").length;
    const rejected = results.filter((r) => r.status === "rejected").length;
    // First call: count 19 -> allowed, increments to 20. Second call (run
    // strictly after, thanks to the lock): count 20 -> rejected.
    expect(fulfilled).toBe(1);
    expect(rejected).toBe(1);
  });
});
