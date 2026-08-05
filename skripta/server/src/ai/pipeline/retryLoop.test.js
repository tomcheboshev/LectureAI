import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { withAppLevelRetry } from "./retryLoop.js";

describe("withAppLevelRetry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the result on the first successful attempt, no retry", async () => {
    const fn = vi.fn().mockResolvedValue("ok");
    const result = await withAppLevelRetry(fn, { maxAttempts: 3, label: "test" });
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith(1, undefined);
  });

  it("retries up to maxAttempts, passing the attempt number and previous error to fn", async () => {
    const err1 = new Error("first failure");
    const fn = vi.fn().mockRejectedValueOnce(err1).mockResolvedValueOnce("recovered");

    const promise = withAppLevelRetry(fn, { maxAttempts: 3, label: "test" });
    await vi.runAllTimersAsync();
    const result = await promise;

    expect(result).toBe("recovered");
    expect(fn).toHaveBeenCalledTimes(2);
    expect(fn).toHaveBeenNthCalledWith(1, 1, undefined);
    expect(fn).toHaveBeenNthCalledWith(2, 2, err1);
  });

  it("throws the last error once maxAttempts is exhausted", async () => {
    const err = new Error("always fails");
    const fn = vi.fn().mockRejectedValue(err);

    const promise = withAppLevelRetry(fn, { maxAttempts: 3, label: "test" });
    const assertion = expect(promise).rejects.toThrow("always fails");
    await vi.runAllTimersAsync();
    await assertion;
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("stops immediately on a permanent error, without exhausting maxAttempts", async () => {
    const err = Object.assign(new Error("quota exhausted"), { permanent: true });
    const fn = vi.fn().mockRejectedValue(err);

    await expect(withAppLevelRetry(fn, { maxAttempts: 5, label: "test" })).rejects.toThrow("quota exhausted");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("waits using the shared retry schedule between attempts", async () => {
    const err = new Error("transient");
    const fn = vi.fn().mockRejectedValueOnce(err).mockResolvedValueOnce("ok");

    const promise = withAppLevelRetry(fn, { maxAttempts: 2, label: "test" });
    await vi.advanceTimersByTimeAsync(1500);
    expect(fn).toHaveBeenCalledTimes(1); // hasn't retried yet — schedule[0] is ~2000ms +/- jitter
    await vi.advanceTimersByTimeAsync(1000);
    expect(fn).toHaveBeenCalledTimes(2);

    await promise;
  });
});
