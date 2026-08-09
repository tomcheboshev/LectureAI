import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Same rationale/pattern as openrouter.chatComplete.test.js — see that
// file's header comment. Kept intentionally lighter: the model-fallback and
// error-classification LOGIC is shared (errorClassification.js) and already
// covered exhaustively there; this file only confirms gemini.js wires that
// same shared logic in correctly, for parity between the two providers.
vi.mock("../../utils/logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

describe("gemini chatComplete — model fallback", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    process.env.GEMINI_API_KEY = "test-key";
    process.env.GEMINI_BASE_URL = "https://gemini.test/v1beta";
    process.env.GEMINI_MODEL = "gemini-primary";
    process.env.GEMINI_FALLBACK_MODEL = "gemini-fallback";
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    process.env = { ...originalEnv };
  });

  function jsonResponse(status, body) {
    return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) };
  }

  it("falls back to the fallback model when the primary model id is not found (404)", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (url.includes("gemini-primary")) return jsonResponse(404, { error: { message: "models/gemini-primary is not found for API version v1beta" } });
      return jsonResponse(200, { candidates: [{ content: { parts: [{ text: "fallback worked" }] }, finishReason: "STOP" }], usageMetadata: {} });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { chatComplete } = await import("./gemini.js");

    const promise = chatComplete({ messages: [{ role: "user", text: "hi" }], maxTokens: 50, label: "test" });
    await vi.runAllTimersAsync();
    const result = await promise;

    expect(result.text).toBe("fallback worked");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not fall back on a generic malformed 400 unrelated to model identity", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(400, { error: { message: "invalid argument in request body" } }));
    vi.stubGlobal("fetch", fetchMock);
    const { chatComplete } = await import("./gemini.js");

    const promise = chatComplete({ messages: [{ role: "user", text: "hi" }], maxTokens: 50, label: "test" });
    const assertion = expect(promise).rejects.toThrow();
    await vi.runAllTimersAsync();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // AI_PIPELINE_AUDIT.md P0-2 parity check (full coverage lives in
  // openrouter.chatComplete.test.js — this confirms gemini.js's own
  // chatComplete wires the same "no fallback on quota" rule, not just
  // openrouter.js's).
  it("does NOT fall back to gemini-fallback on RESOURCE_EXHAUSTED — flash-lite draws from the same exhausted project/day quota as flash", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(429, { error: { status: "RESOURCE_EXHAUSTED", message: "Quota exceeded" } }));
    vi.stubGlobal("fetch", fetchMock);
    const { chatComplete } = await import("./gemini.js");

    const promise = chatComplete({ messages: [{ role: "user", text: "hi" }], maxTokens: 50, label: "test" });
    const assertion = expect(promise).rejects.toMatchObject({ quotaExhausted: true });
    await vi.runAllTimersAsync();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(1); // only the primary model was ever touched
    expect(fetchMock.mock.calls[0][0]).toContain("gemini-primary");
  });
});
