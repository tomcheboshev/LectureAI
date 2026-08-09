import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// AI_GLOBAL_DAILY_CALL_LIMIT is read once at module load — each test that
// needs a specific limit sets the env var, resets the module registry, and
// re-imports, matching the established pattern in
// openrouter.modelId.test.js/rateLimiter.test.js.
describe("globalBudget", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    delete process.env.AI_GLOBAL_DAILY_CALL_LIMIT;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("allows calls under the limit and reports accurate status", async () => {
    process.env.AI_GLOBAL_DAILY_CALL_LIMIT = "5";
    const { assertGlobalBudget, recordGlobalCall, getGlobalBudgetStatus } = await import("./globalBudget.js");

    expect(() => assertGlobalBudget("test")).not.toThrow();
    recordGlobalCall();
    recordGlobalCall();

    const status = getGlobalBudgetStatus();
    expect(status.callsToday).toBe(2);
    expect(status.limit).toBe(5);
    expect(status.remaining).toBe(3);
  });

  it("throws a userFacing, waitingForAi-tagged error once the limit is reached, and never lets a caller silently exceed it", async () => {
    process.env.AI_GLOBAL_DAILY_CALL_LIMIT = "2";
    const { assertGlobalBudget, recordGlobalCall } = await import("./globalBudget.js");

    assertGlobalBudget("call 1");
    recordGlobalCall();
    assertGlobalBudget("call 2");
    recordGlobalCall();

    let caught;
    try {
      assertGlobalBudget("call 3");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeTruthy();
    expect(caught.globalBudgetExceeded).toBe(true);
    expect(caught.waitingForAi).toBe(true);
    expect(caught.userFacing).toBe(true);
    expect(caught.permanent).toBe(true);
  });

  it("defaults to a real, finite limit (500) when AI_GLOBAL_DAILY_CALL_LIMIT is unset — never unlimited by accident", async () => {
    const { getGlobalBudgetStatus } = await import("./globalBudget.js");
    expect(getGlobalBudgetStatus().limit).toBe(500);
  });

  it("recordGlobalCall alone (without a prior assertGlobalBudget check) still increments the counter — callers must check-then-record in order", async () => {
    process.env.AI_GLOBAL_DAILY_CALL_LIMIT = "3";
    const { recordGlobalCall, getGlobalBudgetStatus } = await import("./globalBudget.js");
    recordGlobalCall();
    expect(getGlobalBudgetStatus().callsToday).toBe(1);
  });
});
