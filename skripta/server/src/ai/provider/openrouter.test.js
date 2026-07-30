import { describe, it, expect, vi } from "vitest";
import { withRetry } from "./openrouter.js";

function statusError(status, message = "err") {
  const e = new Error(message);
  e.status = status;
  if (![429, 500, 502, 503, 504].includes(status)) e.permanent = true;
  return e;
}

function networkError(message = "fetch failed") {
  const e = new Error(message);
  e.networkError = true;
  return e;
}

function timeoutError() {
  const e = new Error("timed out");
  e.timedOut = true;
  return e;
}

describe("withRetry", () => {
  it("retries a network error (no HTTP status at all) and returns the eventual success", async () => {
    let calls = 0;
    const fn = vi.fn(async () => {
      calls++;
      if (calls < 2) throw networkError();
      return "ok";
    });

    const result = await withRetry(fn, { retries: 2, baseDelayMs: 1 });

    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("gives up on a network error once retries are exhausted", async () => {
    const fn = vi.fn(async () => {
      throw networkError();
    });

    await expect(withRetry(fn, { retries: 1, baseDelayMs: 1 })).rejects.toThrow("fetch failed");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("retries a retryable HTTP status (e.g. 503) with backoff", async () => {
    let calls = 0;
    const fn = vi.fn(async () => {
      calls++;
      if (calls < 2) throw statusError(503);
      return "ok";
    });

    const result = await withRetry(fn, { retries: 2, baseDelayMs: 1 });
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("never retries a non-retryable HTTP status (e.g. 400)", async () => {
    const fn = vi.fn(async () => {
      throw statusError(400);
    });

    await expect(withRetry(fn, { retries: 2, baseDelayMs: 1 })).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("never retries a timeout", async () => {
    const fn = vi.fn(async () => {
      throw timeoutError();
    });

    await expect(withRetry(fn, { retries: 2, baseDelayMs: 1 })).rejects.toThrow("timed out");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("never retries a permanent error (e.g. quota exhaustion)", async () => {
    const fn = vi.fn(async () => {
      const e = new Error("quota exhausted");
      e.permanent = true;
      e.quotaExhausted = true;
      throw e;
    });

    await expect(withRetry(fn, { retries: 2, baseDelayMs: 1 })).rejects.toThrow("quota exhausted");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("honors retryAfterMs over exponential backoff when present on a retryable error", async () => {
    let calls = 0;
    const fn = vi.fn(async () => {
      calls++;
      if (calls < 2) {
        const e = statusError(429);
        e.retryAfterMs = 5;
        throw e;
      }
      return "ok";
    });

    const start = Date.now();
    const result = await withRetry(fn, { retries: 2, baseDelayMs: 10000 });
    const elapsed = Date.now() - start;

    expect(result).toBe("ok");
    expect(elapsed).toBeLessThan(1000); // used the 5ms retryAfterMs, not the 10s base delay
  });
});
