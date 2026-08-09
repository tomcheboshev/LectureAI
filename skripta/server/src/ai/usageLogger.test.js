import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../models/AiUsage.js", () => ({ default: { create: vi.fn().mockResolvedValue({}) } }));
vi.mock("../services/analytics/pricing.js", () => ({ estimateCostUsd: vi.fn().mockReturnValue(0.001) }));

import AiUsage from "../models/AiUsage.js";
import { logAiUsage, logAiFailure } from "./usageLogger.js";

function fakeResponse(overrides = {}) {
  return {
    model: "test-model",
    usage: { promptTokens: 10, completionTokens: 5 },
    durationMs: 1234,
    cacheHit: false,
    ...overrides,
  };
}

describe("logAiUsage", () => {
  beforeEach(() => vi.clearAllMocks());

  it("logs durationMs and cacheHit from the response", async () => {
    logAiUsage(fakeResponse({ durationMs: 999, cacheHit: false }), { ownerId: "u1", packageId: "p1", kind: "generate" });
    await vi.waitFor(() => expect(AiUsage.create).toHaveBeenCalled());
    expect(AiUsage.create).toHaveBeenCalledWith(expect.objectContaining({ durationMs: 999, cacheHit: false }));
  });

  it("logs cacheHit: true for a cached response", async () => {
    logAiUsage(fakeResponse({ cacheHit: true, durationMs: 0 }), { ownerId: "u1", packageId: "p1", kind: "generate" });
    await vi.waitFor(() => expect(AiUsage.create).toHaveBeenCalled());
    expect(AiUsage.create).toHaveBeenCalledWith(expect.objectContaining({ cacheHit: true }));
  });

  it("defaults cacheHit to false when the response doesn't specify it", async () => {
    const response = fakeResponse();
    delete response.cacheHit;
    logAiUsage(response, { ownerId: "u1", packageId: "p1", kind: "generate" });
    await vi.waitFor(() => expect(AiUsage.create).toHaveBeenCalled());
    expect(AiUsage.create).toHaveBeenCalledWith(expect.objectContaining({ cacheHit: false }));
  });

  it("logs retryCount from ctx, defaulting to 0 when not provided", async () => {
    logAiUsage(fakeResponse(), { ownerId: "u1", packageId: "p1", kind: "generate", retryCount: 2 });
    await vi.waitFor(() => expect(AiUsage.create).toHaveBeenCalled());
    expect(AiUsage.create).toHaveBeenCalledWith(expect.objectContaining({ retryCount: 2 }));

    AiUsage.create.mockClear();
    logAiUsage(fakeResponse(), { ownerId: "u1", packageId: "p1", kind: "generate" });
    await vi.waitFor(() => expect(AiUsage.create).toHaveBeenCalled());
    expect(AiUsage.create).toHaveBeenCalledWith(expect.objectContaining({ retryCount: 0 }));
  });

  it("does nothing when ownerId is absent", () => {
    logAiUsage(fakeResponse(), { kind: "generate" });
    expect(AiUsage.create).not.toHaveBeenCalled();
  });

  it("logs the call-site label when provided", async () => {
    logAiUsage(fakeResponse(), { ownerId: "u1", packageId: "p1", kind: "generate_chunk", label: 'summarizing "file.pdf" (part 2/5)' });
    await vi.waitFor(() => expect(AiUsage.create).toHaveBeenCalled());
    expect(AiUsage.create).toHaveBeenCalledWith(expect.objectContaining({ label: 'summarizing "file.pdf" (part 2/5)' }));
  });
});

describe("logAiFailure", () => {
  beforeEach(() => vi.clearAllMocks());

  it("logs a quota-exhausted failure with success:false and the classified category", async () => {
    const err = Object.assign(new Error("quota exhausted"), { quotaExhausted: true, permanent: true, model: "google/some-model" });
    logAiFailure(err, { ownerId: "u1", packageId: "p1", kind: "generate_chunk", label: 'summarizing "file.pdf" (part 3/5)' });
    await vi.waitFor(() => expect(AiUsage.create).toHaveBeenCalled());
    expect(AiUsage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        failureCategory: "quota_exhausted",
        model: "google/some-model",
        label: 'summarizing "file.pdf" (part 3/5)',
        kind: "generate_chunk",
        owner: "u1",
        package: "p1",
      })
    );
  });

  it("classifies a different failure category correctly (e.g. timeout)", async () => {
    const err = Object.assign(new Error("timed out"), { timedOut: true });
    logAiFailure(err, { ownerId: "u1", packageId: "p1", kind: "generate_chunk" });
    await vi.waitFor(() => expect(AiUsage.create).toHaveBeenCalled());
    expect(AiUsage.create).toHaveBeenCalledWith(expect.objectContaining({ failureCategory: "timeout" }));
  });

  it("does nothing when ownerId is absent", () => {
    const err = Object.assign(new Error("quota exhausted"), { quotaExhausted: true });
    logAiFailure(err, { kind: "generate_chunk" });
    expect(AiUsage.create).not.toHaveBeenCalled();
  });

  it("never throws even if AiUsage.create rejects (fire-and-forget)", async () => {
    AiUsage.create.mockRejectedValueOnce(new Error("mongo down"));
    const err = Object.assign(new Error("quota exhausted"), { quotaExhausted: true });
    expect(() => logAiFailure(err, { ownerId: "u1", packageId: "p1", kind: "generate_chunk" })).not.toThrow();
  });
});
