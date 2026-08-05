import { describe, it, expect, vi, beforeEach } from "vitest";

const chatCompleteMock = vi.fn();
vi.mock("../provider/index.js", () => ({
  getProvider: () => ({ chatComplete: (...args) => chatCompleteMock(...args), getModel: () => "test-model" }),
}));

const acquireRateLimitSlotMock = vi.fn().mockResolvedValue(undefined);
vi.mock("../rateLimiter.js", () => ({ acquireRateLimitSlot: (...args) => acquireRateLimitSlotMock(...args) }));

const getCachedResponseMock = vi.fn().mockResolvedValue(null);
const saveCachedResponseMock = vi.fn().mockResolvedValue(undefined);
vi.mock("../pipeline/responseCache.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, getCachedResponse: (...args) => getCachedResponseMock(...args), saveCachedResponse: (...args) => saveCachedResponseMock(...args) };
});

const { callAi } = await import("./callAi.js");

function fakeResponse(text, finishReason = "stop") {
  return { text, finishReason, usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 }, model: "test-model", provider: "test", durationMs: 42 };
}

beforeEach(() => {
  chatCompleteMock.mockReset();
  acquireRateLimitSlotMock.mockClear();
  getCachedResponseMock.mockReset().mockResolvedValue(null);
  saveCachedResponseMock.mockClear();
});

describe("callAi — response caching", () => {
  it("calls the provider and the rate limiter on a cache miss, then saves the successful result", async () => {
    chatCompleteMock.mockResolvedValue(fakeResponse('{"ok":true}'));

    const result = await callAi({ system: "sys", messages: [{ role: "user", text: "hi" }], maxTokens: 100, timeoutMs: 1000, label: "test call", json: true });

    expect(acquireRateLimitSlotMock).toHaveBeenCalledTimes(1);
    expect(chatCompleteMock).toHaveBeenCalledTimes(1);
    expect(result.text).toBe('{"ok":true}');
    expect(saveCachedResponseMock).toHaveBeenCalledTimes(1);
    expect(saveCachedResponseMock.mock.calls[0][1]).toEqual({ text: '{"ok":true}', model: "test-model" });
  });

  it("returns the cached response and skips both the rate limiter and the provider entirely on a hit", async () => {
    getCachedResponseMock.mockResolvedValue({ text: '{"cached":true}', model: "test-model" });

    const result = await callAi({ system: "sys", messages: [{ role: "user", text: "hi" }], maxTokens: 100, timeoutMs: 1000, label: "test call", json: true });

    expect(result.text).toBe('{"cached":true}');
    expect(result.cacheHit).toBe(true);
    expect(chatCompleteMock).not.toHaveBeenCalled();
    expect(acquireRateLimitSlotMock).not.toHaveBeenCalled(); // a cache hit costs no rate-limit budget
  });

  it("does not cache a truncated response", async () => {
    chatCompleteMock.mockResolvedValue(fakeResponse('{"partial":', "length"));

    await callAi({ system: "sys", messages: [{ role: "user", text: "hi" }], maxTokens: 100, timeoutMs: 1000, label: "test call", json: true });

    expect(saveCachedResponseMock).not.toHaveBeenCalled();
  });

  it("does not cache a content-filtered (empty) response", async () => {
    chatCompleteMock.mockResolvedValue(fakeResponse("", "content_filter"));

    await callAi({ system: "sys", messages: [{ role: "user", text: "hi" }], maxTokens: 100, timeoutMs: 1000, label: "test call", json: true });

    expect(saveCachedResponseMock).not.toHaveBeenCalled();
  });

  it("proceeds normally (no crash) when the cache lookup itself fails", async () => {
    getCachedResponseMock.mockRejectedValue(new Error("mongo down"));
    chatCompleteMock.mockResolvedValue(fakeResponse('{"ok":true}'));

    const result = await callAi({ system: "sys", messages: [{ role: "user", text: "hi" }], maxTokens: 100, timeoutMs: 1000, label: "test call", json: true });
    expect(result.text).toBe('{"ok":true}');
    expect(chatCompleteMock).toHaveBeenCalledTimes(1);
  });
});
