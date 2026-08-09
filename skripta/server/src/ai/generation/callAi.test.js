import { describe, it, expect, vi, beforeEach } from "vitest";

const chatCompleteMock = vi.fn();
const fallbackChatCompleteMock = vi.fn();
const getFallbackProviderMock = vi.fn(() => null); // no secondary provider configured by default
vi.mock("../provider/index.js", () => ({
  getProvider: () => ({ chatComplete: (...args) => chatCompleteMock(...args), getModel: () => "test-model" }),
  getFallbackProvider: (...args) => getFallbackProviderMock(...args),
  getProviderName: () => "test-provider",
}));

// AI_PIPELINE_AUDIT.md P0-1: acquireRateLimitSlot is no longer called from
// callAi.js at all — it moved to provider/openrouter.js's withRetry (per
// real HTTP attempt), which is itself mocked out here via
// getProvider()/getFallbackProvider() above, so this module is never
// reached in these tests. Kept mocked (unused) only so nothing in the
// require graph accidentally hits the real rate limiter's module state.
vi.mock("../rateLimiter.js", () => ({ acquireRateLimitSlot: vi.fn().mockResolvedValue(undefined) }));

// Cooldown/global-budget are real, in-memory, module-scoped state — mocked
// here so one test's quotaExhausted scenario can never leak into another
// test's expectations (a real cooldown activated by an earlier test would
// otherwise make a LATER, unrelated test see a bogus "in cooldown" error).
const isInCooldownMock = vi.fn(() => false);
const getCooldownMock = vi.fn(() => null);
const activateCooldownMock = vi.fn();
vi.mock("../quotaCooldown.js", () => ({
  isInCooldown: (...args) => isInCooldownMock(...args),
  getCooldown: (...args) => getCooldownMock(...args),
  activateCooldown: (...args) => activateCooldownMock(...args),
  clearCooldown: vi.fn(),
}));

const assertGlobalBudgetMock = vi.fn();
const recordGlobalCallMock = vi.fn();
vi.mock("../globalBudget.js", () => ({
  assertGlobalBudget: (...args) => assertGlobalBudgetMock(...args),
  recordGlobalCall: (...args) => recordGlobalCallMock(...args),
}));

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
  fallbackChatCompleteMock.mockReset();
  getFallbackProviderMock.mockReset().mockReturnValue(null);
  getCachedResponseMock.mockReset().mockResolvedValue(null);
  saveCachedResponseMock.mockClear();
  isInCooldownMock.mockReset().mockReturnValue(false);
  getCooldownMock.mockReset().mockReturnValue(null);
  activateCooldownMock.mockClear();
  assertGlobalBudgetMock.mockReset();
  recordGlobalCallMock.mockClear();
});

function quotaExhaustedError() {
  return Object.assign(new Error("AI quota temporarily exhausted. Please try again later."), { quotaExhausted: true, permanent: true, status: 429 });
}

describe("callAi — response caching", () => {
  it("calls the provider on a cache miss, records it against the global budget, then saves the successful result", async () => {
    chatCompleteMock.mockResolvedValue(fakeResponse('{"ok":true}'));

    const result = await callAi({ system: "sys", messages: [{ role: "user", text: "hi" }], maxTokens: 100, timeoutMs: 1000, label: "test call", json: true });

    expect(chatCompleteMock).toHaveBeenCalledTimes(1);
    expect(result.text).toBe('{"ok":true}');
    expect(saveCachedResponseMock).toHaveBeenCalledTimes(1);
    expect(saveCachedResponseMock.mock.calls[0][1]).toEqual({ text: '{"ok":true}', model: "test-model" });
    // Cooldown/budget are checked before the call, and this one attempt is
    // recorded against the global daily budget (ai/globalBudget.js) — see
    // AI_PIPELINE_AUDIT.md P0-4. Real per-HTTP-attempt rate-limiting now
    // lives one layer down, inside provider/openrouter.js's withRetry (see
    // openrouter.test.js), not here — this mocked provider never reaches it.
    expect(getCooldownMock).toHaveBeenCalledWith("test-provider");
    expect(assertGlobalBudgetMock).toHaveBeenCalledWith("test call");
    expect(recordGlobalCallMock).toHaveBeenCalledTimes(1);
  });

  it("returns the cached response and skips the cooldown/budget checks and the provider entirely on a hit", async () => {
    getCachedResponseMock.mockResolvedValue({ text: '{"cached":true}', model: "test-model" });

    const result = await callAi({ system: "sys", messages: [{ role: "user", text: "hi" }], maxTokens: 100, timeoutMs: 1000, label: "test call", json: true });

    expect(result.text).toBe('{"cached":true}');
    expect(result.cacheHit).toBe(true);
    expect(chatCompleteMock).not.toHaveBeenCalled();
    // A cache hit is free — it must never be gated by cooldown/budget
    // (those exist to protect real provider spend, and this spends none).
    expect(getCooldownMock).not.toHaveBeenCalled();
    expect(assertGlobalBudgetMock).not.toHaveBeenCalled();
    expect(recordGlobalCallMock).not.toHaveBeenCalled();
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

describe("callAi — request normalization", () => {
  it("rejects with a validationError BEFORE ever touching the cooldown/budget checks or the provider when every message is empty", async () => {
    await expect(callAi({ system: "sys", messages: [{ role: "user", text: "" }], maxTokens: 100, timeoutMs: 1000, label: "test call", json: true })).rejects.toMatchObject({
      validationError: true,
      field: "messages",
    });
    expect(assertGlobalBudgetMock).not.toHaveBeenCalled();
    expect(chatCompleteMock).not.toHaveBeenCalled();
  });

  it("drops a corrupted embedded image but still sends the call with the remaining valid content", async () => {
    chatCompleteMock.mockResolvedValue(fakeResponse('{"ok":true}'));

    await callAi({
      system: "sys",
      messages: [{ role: "user", text: "describe this", images: [{ mimeType: "image/png", base64: "x" }] }], // base64 far too short to be real
      maxTokens: 100,
      timeoutMs: 1000,
      label: "test call",
      json: true,
    });

    expect(chatCompleteMock).toHaveBeenCalledTimes(1);
    const sentMessages = chatCompleteMock.mock.calls[0][0].messages;
    expect(sentMessages[0].images).toBeUndefined();
    expect(sentMessages[0].text).toBe("describe this");
  });

  it("defaults an invalid maxTokens instead of sending it through unchanged", async () => {
    chatCompleteMock.mockResolvedValue(fakeResponse('{"ok":true}'));

    await callAi({ system: "sys", messages: [{ role: "user", text: "hi" }], maxTokens: -1, timeoutMs: 1000, label: "test call", json: true });

    expect(chatCompleteMock.mock.calls[0][0].maxTokens).toBeGreaterThan(0);
  });
});

describe("callAi — cross-provider fallback on quota exhaustion", () => {
  it("does not touch the fallback provider on a non-quota error", async () => {
    const err = Object.assign(new Error("bad request"), { status: 400, permanent: true });
    chatCompleteMock.mockRejectedValue(err);
    getFallbackProviderMock.mockReturnValue({ name: "secondary", chatComplete: fallbackChatCompleteMock });

    await expect(callAi({ system: "sys", messages: [{ role: "user", text: "hi" }], maxTokens: 100, timeoutMs: 1000, label: "test call", json: true })).rejects.toThrow(
      "bad request"
    );
    expect(fallbackChatCompleteMock).not.toHaveBeenCalled();
    expect(getFallbackProviderMock).not.toHaveBeenCalled();
  });

  it("re-throws quotaExhausted unchanged when no secondary provider is configured (lets the pipeline decide to wait), and activates the cooldown for the primary provider", async () => {
    chatCompleteMock.mockRejectedValue(quotaExhaustedError());
    getFallbackProviderMock.mockReturnValue(null);

    await expect(callAi({ system: "sys", messages: [{ role: "user", text: "hi" }], maxTokens: 100, timeoutMs: 1000, label: "test call", json: true })).rejects.toMatchObject({
      quotaExhausted: true,
    });
    expect(fallbackChatCompleteMock).not.toHaveBeenCalled();
    // AI_PIPELINE_AUDIT.md P0-2 — the first quota failure must arm the
    // shared cooldown so every OTHER pending/future call sees it.
    expect(activateCooldownMock).toHaveBeenCalledWith("test-provider", expect.objectContaining({}));
  });

  it("tries the secondary provider once when the primary is quota-exhausted, and returns its result on success", async () => {
    chatCompleteMock.mockRejectedValue(quotaExhaustedError());
    fallbackChatCompleteMock.mockResolvedValue(fakeResponse('{"fromSecondary":true}'));
    getFallbackProviderMock.mockReturnValue({ name: "secondary", chatComplete: fallbackChatCompleteMock });

    const result = await callAi({ system: "sys", messages: [{ role: "user", text: "hi" }], maxTokens: 100, timeoutMs: 1000, label: "test call", json: true });

    expect(result.text).toBe('{"fromSecondary":true}');
    expect(chatCompleteMock).toHaveBeenCalledTimes(1);
    expect(fallbackChatCompleteMock).toHaveBeenCalledTimes(1);
  });

  it("annotates primaryProviderQuotaExhausted/attemptedFallbackProvider when the secondary provider ALSO fails", async () => {
    chatCompleteMock.mockRejectedValue(quotaExhaustedError());
    fallbackChatCompleteMock.mockRejectedValue(quotaExhaustedError());
    getFallbackProviderMock.mockReturnValue({ name: "secondary", chatComplete: fallbackChatCompleteMock });

    await expect(callAi({ system: "sys", messages: [{ role: "user", text: "hi" }], maxTokens: 100, timeoutMs: 1000, label: "test call", json: true })).rejects.toMatchObject({
      primaryProviderQuotaExhausted: true,
      attemptedFallbackProvider: "secondary",
      quotaExhausted: true,
    });
  });

  it("caches a successful secondary-provider response the same as a primary one", async () => {
    chatCompleteMock.mockRejectedValue(quotaExhaustedError());
    fallbackChatCompleteMock.mockResolvedValue(fakeResponse('{"fromSecondary":true}'));
    getFallbackProviderMock.mockReturnValue({ name: "secondary", chatComplete: fallbackChatCompleteMock });

    await callAi({ system: "sys", messages: [{ role: "user", text: "hi" }], maxTokens: 100, timeoutMs: 1000, label: "test call", json: true });

    expect(saveCachedResponseMock).toHaveBeenCalledTimes(1);
  });

  it("activates the fallback provider's own cooldown when IT also fails with quotaExhausted", async () => {
    chatCompleteMock.mockRejectedValue(quotaExhaustedError());
    fallbackChatCompleteMock.mockRejectedValue(quotaExhaustedError());
    getFallbackProviderMock.mockReturnValue({ name: "secondary", chatComplete: fallbackChatCompleteMock });

    await expect(callAi({ system: "sys", messages: [{ role: "user", text: "hi" }], maxTokens: 100, timeoutMs: 1000, label: "test call", json: true })).rejects.toBeTruthy();

    expect(activateCooldownMock).toHaveBeenCalledWith("test-provider", expect.anything());
    expect(activateCooldownMock).toHaveBeenCalledWith("secondary", expect.anything());
  });

  it("does not attempt the fallback provider at all when it's already in its own cooldown (no wasted call)", async () => {
    chatCompleteMock.mockRejectedValue(quotaExhaustedError());
    getFallbackProviderMock.mockReturnValue({ name: "secondary", chatComplete: fallbackChatCompleteMock });
    getCooldownMock.mockImplementation((name) => (name === "secondary" ? { until: Date.now() + 60000, reason: "quota_exhausted" } : null));

    await expect(callAi({ system: "sys", messages: [{ role: "user", text: "hi" }], maxTokens: 100, timeoutMs: 1000, label: "test call", json: true })).rejects.toMatchObject({
      quotaExhausted: true,
    });
    expect(fallbackChatCompleteMock).not.toHaveBeenCalled();
  });
});

describe("callAi — quota cooldown gate", () => {
  it("short-circuits with a quotaExhausted-shaped error, WITHOUT calling the provider, when the active provider is already in cooldown", async () => {
    getCooldownMock.mockImplementation((name) => (name === "test-provider" ? { until: Date.now() + 30000, reason: "quota_exhausted", model: "some-model" } : null));

    await expect(callAi({ system: "sys", messages: [{ role: "user", text: "hi" }], maxTokens: 100, timeoutMs: 1000, label: "test call", json: true })).rejects.toMatchObject({
      quotaExhausted: true,
      waitingForAi: true,
      fromCooldown: true,
    });
    expect(chatCompleteMock).not.toHaveBeenCalled();
    expect(assertGlobalBudgetMock).not.toHaveBeenCalled(); // never even reaches the budget check
  });

  it("still serves a cache hit even while the provider is in cooldown (a cache hit makes no real request)", async () => {
    getCooldownMock.mockImplementation((name) => (name === "test-provider" ? { until: Date.now() + 30000, reason: "quota_exhausted" } : null));
    getCachedResponseMock.mockResolvedValue({ text: '{"cached":true}', model: "test-model" });

    const result = await callAi({ system: "sys", messages: [{ role: "user", text: "hi" }], maxTokens: 100, timeoutMs: 1000, label: "test call", json: true });

    expect(result.cacheHit).toBe(true);
    expect(chatCompleteMock).not.toHaveBeenCalled();
  });
});

describe("callAi — global daily budget gate", () => {
  it("propagates the global-budget error and never calls the provider once the budget is exhausted", async () => {
    const budgetErr = Object.assign(new Error("daily budget reached"), { globalBudgetExceeded: true, waitingForAi: true, permanent: true, userFacing: true });
    assertGlobalBudgetMock.mockImplementation(() => {
      throw budgetErr;
    });

    await expect(callAi({ system: "sys", messages: [{ role: "user", text: "hi" }], maxTokens: 100, timeoutMs: 1000, label: "test call", json: true })).rejects.toMatchObject({
      globalBudgetExceeded: true,
    });
    expect(chatCompleteMock).not.toHaveBeenCalled();
    expect(recordGlobalCallMock).not.toHaveBeenCalled();
  });
});
