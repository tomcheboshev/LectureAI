import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// chatComplete()/attemptModel() read MODEL/FALLBACK_MODEL/API_KEY from
// process.env at module load time — each test sets env then vi.resetModules()
// + a fresh dynamic import so the module picks up that test's config (same
// pattern used by openrouter.modelId.test.js in this same directory).
//
// logger.js is mocked because it imports the ErrorLog Mongoose model at
// module load time — re-importing it fresh on every vi.resetModules() call
// (below) makes Mongoose throw OverwriteModelError on the second and later
// resets, which has nothing to do with what these tests actually verify.
vi.mock("../../utils/logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

describe("openrouter chatComplete — model fallback and error classification", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    process.env.OPENROUTER_API_KEY = "test-key";
    process.env.OPENROUTER_BASE_URL = "https://openrouter.test/api/v1";
    process.env.OPENROUTER_MODEL = "google/primary-model";
    process.env.OPENROUTER_FALLBACK_MODEL = "google/fallback-model";
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    process.env = { ...originalEnv };
  });

  function jsonResponse(status, body, headers = {}) {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (k) => headers[k.toLowerCase()] ?? null },
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  }

  function chatBody(text = "hi") {
    return { choices: [{ message: { content: text }, finish_reason: "stop" }], model: "google/primary-model", usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
  }

  async function importModule() {
    return import("./openrouter.js");
  }

  it("succeeds on the primary model without ever touching the fallback (happy path — normal text-only call)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, chatBody("normal response")));
    vi.stubGlobal("fetch", fetchMock);
    const { chatComplete } = await importModule();

    const result = await chatComplete({ messages: [{ role: "user", text: "hello" }], maxTokens: 50, label: "test" });

    expect(result.text).toBe("normal response");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe("google/primary-model");
  });

  it("reproduces the reported bug: an invalid/unrecognized model id returns the exact live-confirmed 400 shape, classified malformed (not silently retried 4x)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse(400, { error: { message: "google/primary-model is not a valid model ID", code: 400 } }));
    vi.stubGlobal("fetch", fetchMock);
    // Same as primary — chatComplete's own `FALLBACK_MODEL !== MODEL` guard
    // correctly skips a pointless self-fallback, isolating the raw
    // single-model failure mode this test is about (note: with the fixed
    // hardcoded defaults, a genuinely unconfigured env now always falls
    // back to a *different*, valid model — this line exists only to force
    // the "no fallback available" branch for this specific assertion).
    process.env.OPENROUTER_FALLBACK_MODEL = process.env.OPENROUTER_MODEL;
    const { chatComplete } = await importModule();

    const promise = chatComplete({ messages: [{ role: "user", text: "hello" }], maxTokens: 50, label: "test" });
    const assertion = expect(promise).rejects.toThrow("The request sent to the AI model was malformed.");
    await vi.runAllTimersAsync();
    await assertion;
    // Permanent + model-incompatible -> withRetry gives up after exactly one
    // attempt against this model, never blindly retries the identical
    // malformed payload.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to the fallback model on a model-incompatible 400 (invalid model id) and succeeds", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url, opts) => {
      const model = JSON.parse(opts.body).model;
      if (model === "google/primary-model") return jsonResponse(400, { error: { message: "google/primary-model is not a valid model ID", code: 400 } });
      return jsonResponse(200, { choices: [{ message: { content: "fallback worked" }, finish_reason: "stop" }], model: "google/fallback-model", usage: {} });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { chatComplete } = await importModule();

    const promise = chatComplete({ messages: [{ role: "user", text: "hello" }], maxTokens: 50, label: "test" });
    await vi.runAllTimersAsync();
    const result = await promise;

    expect(result.text).toBe("fallback worked");
    expect(result.model).toBe("google/fallback-model");
    expect(fetchMock).toHaveBeenCalledTimes(2); // one failed primary attempt, one fallback attempt — never 4x on either
  });

  it("falls back on a 403 (no permission for this model)", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url, opts) => {
      const model = JSON.parse(opts.body).model;
      if (model === "google/primary-model") return jsonResponse(403, { error: { message: "no access to this model" } });
      return jsonResponse(200, chatBody("fallback ok"));
    });
    vi.stubGlobal("fetch", fetchMock);
    const { chatComplete } = await importModule();

    const promise = chatComplete({ messages: [{ role: "user", text: "hello" }], maxTokens: 50, label: "test" });
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(result.text).toBe("fallback ok");
  });

  it("falls back on a 404 (no endpoints found that support the requested parameters — the unsupported-parameter case)", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url, opts) => {
      const model = JSON.parse(opts.body).model;
      if (model === "google/primary-model") return jsonResponse(404, { error: { message: "No endpoints found that can handle the requested parameters." } });
      return jsonResponse(200, chatBody("fallback ok"));
    });
    vi.stubGlobal("fetch", fetchMock);
    const { chatComplete } = await importModule();

    const promise = chatComplete({ messages: [{ role: "user", text: "hello" }], maxTokens: 50, label: "test", responseFormat: "json" });
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(result.text).toBe("fallback ok");
  });

  it("AI_PIPELINE_AUDIT.md P0-2: does NOT fall back to the fallback model on a 402 quota-exhausted primary — quota errors get zero same-provider model fallback", async () => {
    // Previously fell back to a different model on quota exhaustion — for a
    // day/project-level quota, primary and fallback draw from the SAME
    // exhausted pool, so probing a second model never helps and only wastes
    // a real request. Removed: the fallback model must never even be
    // attempted on a quotaExhausted primary.
    const fetchMock = vi.fn().mockImplementation(async (url, opts) => {
      const model = JSON.parse(opts.body).model;
      if (model === "google/primary-model") return jsonResponse(402, { error: { message: "insufficient credits", code: 402 } });
      return jsonResponse(200, chatBody("fallback had quota")); // must never be reached
    });
    vi.stubGlobal("fetch", fetchMock);
    const { chatComplete } = await importModule();

    const promise = chatComplete({ messages: [{ role: "user", text: "hello" }], maxTokens: 50, label: "test" });
    const assertion = expect(promise).rejects.toMatchObject({ quotaExhausted: true });
    await vi.runAllTimersAsync();
    await assertion;
    // Exactly one attempt total: quotaExhausted is permanent (no HTTP
    // retry inside withRetry) AND no longer triggers model fallback.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe("google/primary-model");
  });

  it("reports quotaExhausted after exactly ONE attempt against ONLY the primary model — never probes the fallback model at all", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(429, { error: { code: "insufficient_quota", message: "quota exceeded" } }));
    vi.stubGlobal("fetch", fetchMock);
    const { chatComplete } = await importModule();

    const promise = chatComplete({ messages: [{ role: "user", text: "hello" }], maxTokens: 50, label: "test" });
    const assertion = expect(promise).rejects.toMatchObject({ quotaExhausted: true });
    await vi.runAllTimersAsync();
    await assertion;
    // AI_PIPELINE_AUDIT.md P0-2/P0-3: one HTTP attempt, full stop — no
    // provider-level retry (permanent), no same-provider model fallback
    // (removed), no bothModelsFailed diagnostic (the fallback model was
    // never even touched).
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does NOT fall back on a plain malformed 400 unrelated to model identity (a different model would fail on the same broken payload)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(400, { error: { message: "messages: array is too short", code: 400 } }));
    vi.stubGlobal("fetch", fetchMock);
    const { chatComplete } = await importModule();

    const promise = chatComplete({ messages: [{ role: "user", text: "hello" }], maxTokens: 50, label: "test" });
    const assertion = expect(promise).rejects.toThrow();
    await vi.runAllTimersAsync();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(1); // never even tried the fallback model
  });

  it("throws with bothModelsFailed/primaryModel/fallbackModel diagnostics when both models are invalid", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url, opts) => {
      const model = JSON.parse(opts.body).model;
      return jsonResponse(400, { error: { message: `${model} is not a valid model ID`, code: 400 } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { chatComplete } = await importModule();

    const promise = chatComplete({ messages: [{ role: "user", text: "hello" }], maxTokens: 50, label: "test" });
    const assertion = expect(promise).rejects.toMatchObject({
      bothModelsFailed: true,
      primaryModel: "google/primary-model",
      fallbackModel: "google/fallback-model",
    });
    await vi.runAllTimersAsync();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries a 429 against the SAME model (transient, not model-incompatible) then succeeds", async () => {
    let call = 0;
    const fetchMock = vi.fn().mockImplementation(async () => {
      call++;
      if (call === 1) return jsonResponse(429, { error: { message: "rate limited" } }, { "retry-after": "0.01" });
      return jsonResponse(200, chatBody("recovered after 429"));
    });
    vi.stubGlobal("fetch", fetchMock);
    const { chatComplete } = await importModule();

    const promise = chatComplete({ messages: [{ role: "user", text: "hello" }], maxTokens: 50, label: "test" });
    await vi.runAllTimersAsync();
    const result = await promise;

    expect(result.text).toBe("recovered after 429");
    expect(call).toBe(2);
  });

  it("retries a 500 (provider temporary failure) against the same model then succeeds", async () => {
    let call = 0;
    const fetchMock = vi.fn().mockImplementation(async () => {
      call++;
      if (call === 1) return jsonResponse(500, { error: { message: "internal error" } });
      return jsonResponse(200, chatBody("recovered after 500"));
    });
    vi.stubGlobal("fetch", fetchMock);
    const { chatComplete } = await importModule();

    const promise = chatComplete({ messages: [{ role: "user", text: "hello" }], maxTokens: 50, label: "test" });
    await vi.runAllTimersAsync();
    const result = await promise;

    expect(result.text).toBe("recovered after 500");
    expect(call).toBe(2);
  });

  it("falls back to the fallback model on a timeout (pre-existing behavior, preserved)", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url, opts) => {
      const model = JSON.parse(opts.body).model;
      if (model === "google/primary-model") {
        const err = new DOMException("aborted", "TimeoutError");
        throw err;
      }
      return jsonResponse(200, chatBody("fallback after timeout"));
    });
    vi.stubGlobal("fetch", fetchMock);
    const { chatComplete } = await importModule();

    const promise = chatComplete({ messages: [{ role: "user", text: "hello" }], maxTokens: 50, timeoutMs: 100, label: "test" });
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(result.text).toBe("fallback after timeout");
  });

  it("propagates a network-level failure as retryable, not permanent", async () => {
    let call = 0;
    const fetchMock = vi.fn().mockImplementation(async () => {
      call++;
      if (call === 1) throw new TypeError("fetch failed");
      return jsonResponse(200, chatBody("recovered after network blip"));
    });
    vi.stubGlobal("fetch", fetchMock);
    const { chatComplete } = await importModule();

    const promise = chatComplete({ messages: [{ role: "user", text: "hello" }], maxTokens: 50, label: "test" });
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(result.text).toBe("recovered after network blip");
  });

  it("handles image content correctly (PDF-with-images call shape) without triggering normalization/model errors", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, chatBody("described the image")));
    vi.stubGlobal("fetch", fetchMock);
    const { chatComplete } = await importModule();

    const result = await chatComplete({
      messages: [{ role: "user", text: "describe this diagram", images: [{ mimeType: "image/png", base64: "A".repeat(200) }] }],
      maxTokens: 50,
      label: "test",
    });

    expect(result.text).toBe("described the image");
    const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sentBody.messages[0].content).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "text" }), expect.objectContaining({ type: "image_url" })])
    );
  });
});
