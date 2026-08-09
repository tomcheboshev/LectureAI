import { describe, it, expect, beforeEach, vi } from "vitest";
import { activateCooldown, getCooldown, isInCooldown, clearCooldown, getAllCooldowns } from "./quotaCooldown.js";

describe("quotaCooldown", () => {
  beforeEach(() => {
    // Clear any state left by a previous test — this module is
    // process-global by design, so tests must reset it explicitly.
    clearCooldown("gemini");
    clearCooldown("openrouter");
  });

  it("is not in cooldown before anything activates it", () => {
    expect(isInCooldown("gemini")).toBe(false);
    expect(getCooldown("gemini")).toBeNull();
  });

  it("activates a cooldown with the given retryAfterMs and reports it via isInCooldown/getCooldown", () => {
    activateCooldown("gemini", { retryAfterMs: 60000, reason: "quota_exhausted", model: "gemini-2.5-flash" });

    expect(isInCooldown("gemini")).toBe(true);
    const record = getCooldown("gemini");
    expect(record.reason).toBe("quota_exhausted");
    expect(record.model).toBe("gemini-2.5-flash");
    expect(record.until).toBeGreaterThan(Date.now());
  });

  it("cooldowns are scoped per provider — activating gemini's does not affect openrouter's", () => {
    activateCooldown("gemini", { retryAfterMs: 60000 });
    expect(isInCooldown("gemini")).toBe(true);
    expect(isInCooldown("openrouter")).toBe(false);
  });

  it("falls back to the default cooldown duration when no retryAfterMs is given", () => {
    const record = activateCooldown("gemini", {});
    expect(record.until).toBeGreaterThan(Date.now());
  });

  it("never SHORTENS an already-active cooldown — a second, smaller retryAfterMs doesn't reset the clock backwards", () => {
    activateCooldown("gemini", { retryAfterMs: 60000 });
    const first = getCooldown("gemini");

    activateCooldown("gemini", { retryAfterMs: 1000 }); // much shorter — should be ignored
    const second = getCooldown("gemini");

    expect(second.until).toBe(first.until);
  });

  it("DOES extend the cooldown if the new one would last longer", () => {
    activateCooldown("gemini", { retryAfterMs: 1000 });
    const first = getCooldown("gemini");

    activateCooldown("gemini", { retryAfterMs: 120000 });
    const second = getCooldown("gemini");

    expect(second.until).toBeGreaterThan(first.until);
  });

  it("caps the cooldown duration at a sane ceiling even if retryAfterMs is absurdly large", () => {
    activateCooldown("gemini", { retryAfterMs: 24 * 60 * 60 * 1000 }); // 24h — way past the 1h ceiling
    const record = getCooldown("gemini");
    expect(record.until - Date.now()).toBeLessThanOrEqual(60 * 60 * 1000 + 100); // 1h ceiling, +100ms slack for test execution time
  });

  it("expires on its own once the duration elapses", async () => {
    activateCooldown("gemini", { retryAfterMs: 10 });
    expect(isInCooldown("gemini")).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(isInCooldown("gemini")).toBe(false);
    expect(getCooldown("gemini")).toBeNull();
  });

  it("clearCooldown removes an active cooldown immediately (manual override)", () => {
    activateCooldown("gemini", { retryAfterMs: 60000 });
    expect(isInCooldown("gemini")).toBe(true);
    clearCooldown("gemini");
    expect(isInCooldown("gemini")).toBe(false);
  });

  it("getAllCooldowns lists every active provider cooldown and prunes expired ones", async () => {
    activateCooldown("gemini", { retryAfterMs: 60000 });
    activateCooldown("openrouter", { retryAfterMs: 10 });
    await new Promise((r) => setTimeout(r, 30));

    const all = getAllCooldowns();
    expect(all.gemini).toBeTruthy();
    expect(all.openrouter).toBeUndefined(); // expired, pruned
  });
});
