import { describe, it, expect } from "vitest";
import { PLAN_LIMITS, planLimits, planLimitsForClient, upgradeError } from "./subscription.js";

describe("planLimits", () => {
  it("returns the exact limits object for a known plan", () => {
    expect(planLimits("free")).toBe(PLAN_LIMITS.free);
    expect(planLimits("pro")).toBe(PLAN_LIMITS.pro);
    expect(planLimits("enterprise")).toBe(PLAN_LIMITS.enterprise);
  });

  it("falls back to the free plan for an unknown/missing plan value", () => {
    expect(planLimits("nonexistent-plan")).toBe(PLAN_LIMITS.free);
    expect(planLimits(undefined)).toBe(PLAN_LIMITS.free);
    expect(planLimits(null)).toBe(PLAN_LIMITS.free);
    expect(planLimits("")).toBe(PLAN_LIMITS.free);
  });

  // Falling back to "free" on a typo'd/unrecognized plan string is the
  // deliberately-safe default (the most restrictive plan), never "pro" or
  // "enterprise" — a bug here would mean a malformed plan value silently
  // grants unlimited access instead of the free-tier cap.
  it("never falls back to a plan with higher limits than free", () => {
    const fallback = planLimits("misspelled-pro");
    expect(fallback.maxPackages).toBe(PLAN_LIMITS.free.maxPackages);
    expect(fallback.maxPackages).not.toBe(Infinity);
  });
});

describe("planLimitsForClient", () => {
  it("serializes Infinity to null so it survives JSON.stringify/parse", () => {
    const client = planLimitsForClient("pro");
    expect(client.maxPackages).toBeNull();
    expect(client.maxChatMessagesPerPackage).toBeNull();
    // Confirm it actually round-trips through JSON (Infinity itself would
    // silently become `null` via JSON.stringify too, but only by accident —
    // this asserts the explicit conversion, not that behavior).
    const roundTripped = JSON.parse(JSON.stringify(client));
    expect(roundTripped.maxPackages).toBeNull();
  });

  it("preserves finite numeric limits unchanged", () => {
    const client = planLimitsForClient("free");
    expect(client.maxPackages).toBe(10);
    expect(client.maxFilesPerPackage).toBe(3);
    expect(client.maxFileSizeMB).toBe(25);
  });

  it("preserves boolean fields (does not mistake them for numeric limits)", () => {
    expect(planLimitsForClient("free").watermark).toBe(true);
    expect(planLimitsForClient("pro").watermark).toBe(false);
  });
});

describe("upgradeError", () => {
  it("builds a 402, user-facing, upgrade-flagged Error with the given reason/message", () => {
    const err = upgradeError("package_limit", "You've reached your limit.", { limit: 10, plan: "free" });
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe("You've reached your limit.");
    expect(err.status).toBe(402);
    expect(err.userFacing).toBe(true);
    expect(err.upgradeRequired).toBe(true);
    expect(err.reason).toBe("package_limit");
    expect(err.limit).toBe(10);
    expect(err.plan).toBe("free");
  });

  it("works with no extra fields", () => {
    const err = upgradeError("chat_limit", "Limit reached.");
    expect(err.reason).toBe("chat_limit");
    expect(err.limit).toBeUndefined();
  });
});
