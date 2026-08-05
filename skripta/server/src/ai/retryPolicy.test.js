import { describe, it, expect, vi, afterEach } from "vitest";
import { RETRY_DELAYS_MS, delayForAttempt } from "./retryPolicy.js";

describe("RETRY_DELAYS_MS", () => {
  it("is the 2s/5s/10s schedule", () => {
    expect(RETRY_DELAYS_MS).toEqual([2000, 5000, 10000]);
  });
});

describe("delayForAttempt", () => {
  afterEach(() => vi.restoreAllMocks());

  it("returns a delay within +/-20% of the schedule's value for that attempt index", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5); // midpoint -> zero jitter
    expect(delayForAttempt(0)).toBe(2000);
    expect(delayForAttempt(1)).toBe(5000);
    expect(delayForAttempt(2)).toBe(10000);
  });

  it("clamps to the last schedule entry once attempts exceed the schedule length", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    expect(delayForAttempt(5)).toBe(10000);
  });

  it("applies up to +/-20% jitter", () => {
    vi.spyOn(Math, "random").mockReturnValue(1); // max jitter
    expect(delayForAttempt(0)).toBe(2400); // 2000 + 20%
    vi.spyOn(Math, "random").mockReturnValue(0); // min jitter
    expect(delayForAttempt(0)).toBe(1600); // 2000 - 20%
  });

  it("never returns a negative or zero delay", () => {
    for (let i = 0; i < 50; i++) {
      expect(delayForAttempt(0)).toBeGreaterThan(0);
    }
  });
});
