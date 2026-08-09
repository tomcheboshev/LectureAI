import { describe, it, expect } from "vitest";
import { isModelIncompatible, classifyError } from "./errorClassification.js";

describe("isModelIncompatible", () => {
  it("flags a 400 with 'is not a valid model ID' (confirmed live OpenRouter response for a bare/deprecated model id)", () => {
    expect(isModelIncompatible(400, "gemini-1.5-flash is not a valid model ID")).toBe(true);
  });

  it("flags a 400 with 'No models provided' (confirmed live OpenRouter response for an empty model field)", () => {
    expect(isModelIncompatible(400, "No models provided")).toBe(true);
  });

  it("flags a 403 unconditionally (API key lacks permission for this specific model)", () => {
    expect(isModelIncompatible(403, "some message")).toBe(true);
  });

  it("flags a 404 unconditionally (covers both 'model not found' and 'No endpoints found that can handle the requested parameters', confirmed live)", () => {
    expect(isModelIncompatible(404, "No endpoints found that can handle the requested parameters.")).toBe(true);
  });

  it("does NOT flag a generic 400 that isn't about model identity (a genuinely malformed payload would fail on any model)", () => {
    expect(isModelIncompatible(400, "messages: array is too short")).toBe(false);
  });

  it("does NOT flag a 401 (invalid API key — model-agnostic, switching models never fixes it)", () => {
    expect(isModelIncompatible(401, "Invalid API key")).toBe(false);
  });

  it("does NOT flag a 429 or 5xx (transient — the existing retry-on-same-model path already handles these)", () => {
    expect(isModelIncompatible(429, "rate limited")).toBe(false);
    expect(isModelIncompatible(503, "overloaded")).toBe(false);
  });
});

describe("classifyError", () => {
  const tag = (props) => Object.assign(new Error(props.message || "err"), props);

  it("classifies undefined/null as unknown", () => {
    expect(classifyError(undefined)).toBe("unknown");
  });

  it("classifies quota exhaustion", () => {
    expect(classifyError(tag({ quotaExhausted: true, permanent: true }))).toBe("quota_exhausted");
  });

  it("classifies a timeout", () => {
    expect(classifyError(tag({ timedOut: true }))).toBe("timeout");
  });

  it("classifies a network error", () => {
    expect(classifyError(tag({ networkError: true }))).toBe("network");
  });

  it("classifies a model-incompatible error over a generic permanent/400 tag", () => {
    expect(classifyError(tag({ modelIncompatible: true, permanent: true, status: 400 }))).toBe("model_incompatible");
  });

  it("classifies a rate limit (429)", () => {
    expect(classifyError(tag({ status: 429 }))).toBe("rate_limited");
  });

  it("classifies a provider 5xx", () => {
    expect(classifyError(tag({ status: 503 }))).toBe("provider_error");
  });

  it("classifies a plain malformed 400 (not model-related)", () => {
    expect(classifyError(tag({ status: 400, permanent: true }))).toBe("malformed_request");
  });

  it("classifies a request-normalization validation error", () => {
    expect(classifyError(tag({ validationError: true, permanent: true }))).toBe("validation_error");
  });

  it("classifies truncation", () => {
    expect(classifyError(tag({ truncated: true }))).toBe("truncated");
  });

  it("classifies an invalid-JSON parse failure", () => {
    expect(classifyError(tag({ invalidJson: true }))).toBe("invalid_json");
  });

  it("falls back to 'permanent' for a tagged-permanent error with no more specific match", () => {
    expect(classifyError(tag({ permanent: true }))).toBe("permanent");
  });

  it("falls back to 'unknown' for a plain error with no tags at all", () => {
    expect(classifyError(new Error("mystery"))).toBe("unknown");
  });
});
