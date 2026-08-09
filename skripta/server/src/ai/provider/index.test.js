import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const geminiConfigured = vi.fn();
const openrouterConfigured = vi.fn();
vi.mock("./gemini.js", () => ({
  chatComplete: vi.fn(),
  chatCompleteStream: vi.fn(),
  isConfigured: () => geminiConfigured(),
  getConfiguredModel: () => "gemini-model",
  getFallbackModel: () => "gemini-fallback",
}));
vi.mock("./openrouter.js", () => ({
  chatComplete: vi.fn(),
  chatCompleteStream: vi.fn(),
  isConfigured: () => openrouterConfigured(),
  getConfiguredModel: () => "or-model",
  getFallbackModel: () => "or-fallback",
  estimateTokensFromChars: vi.fn(),
  withRetry: vi.fn(),
}));

describe("provider/index.js — getFallbackProvider", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    geminiConfigured.mockReset();
    openrouterConfigured.mockReset();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("returns the other provider (gemini) when the active one is openrouter and gemini has a configured key", async () => {
    process.env.AI_PROVIDER = "openrouter";
    delete process.env.AI_SECONDARY_PROVIDER;
    geminiConfigured.mockReturnValue(true);
    const { getFallbackProvider } = await import("./index.js");
    expect(getFallbackProvider()?.name).toBe("gemini");
  });

  it("returns null when the only other provider has no configured key", async () => {
    process.env.AI_PROVIDER = "openrouter";
    delete process.env.AI_SECONDARY_PROVIDER;
    geminiConfigured.mockReturnValue(false);
    const { getFallbackProvider } = await import("./index.js");
    expect(getFallbackProvider()).toBeNull();
  });

  it("returns the other provider (openrouter) when the active one is gemini and openrouter has a configured key", async () => {
    process.env.AI_PROVIDER = "gemini";
    delete process.env.AI_SECONDARY_PROVIDER;
    openrouterConfigured.mockReturnValue(true);
    const { getFallbackProvider } = await import("./index.js");
    expect(getFallbackProvider()?.name).toBe("openrouter");
  });

  it("respects an explicit AI_SECONDARY_PROVIDER override", async () => {
    process.env.AI_PROVIDER = "openrouter";
    process.env.AI_SECONDARY_PROVIDER = "gemini";
    geminiConfigured.mockReturnValue(true);
    const { getFallbackProvider } = await import("./index.js");
    expect(getFallbackProvider()?.name).toBe("gemini");
  });

  it("never returns 'mock' as a fallback provider, even via an explicit override", async () => {
    process.env.AI_PROVIDER = "openrouter";
    process.env.AI_SECONDARY_PROVIDER = "mock";
    const { getFallbackProvider } = await import("./index.js");
    expect(getFallbackProvider()).toBeNull();
  });

  it("never returns the currently-active provider as its own fallback, even via a (redundant) override", async () => {
    process.env.AI_PROVIDER = "openrouter";
    process.env.AI_SECONDARY_PROVIDER = "openrouter";
    openrouterConfigured.mockReturnValue(true);
    const { getFallbackProvider } = await import("./index.js");
    expect(getFallbackProvider()).toBeNull();
  });

  it("returns an object exposing chatComplete/getModel/getFallbackModel for the fallback provider", async () => {
    process.env.AI_PROVIDER = "openrouter";
    delete process.env.AI_SECONDARY_PROVIDER;
    geminiConfigured.mockReturnValue(true);
    const { getFallbackProvider } = await import("./index.js");
    const fallback = getFallbackProvider();
    expect(typeof fallback.chatComplete).toBe("function");
    expect(fallback.getModel()).toBe("gemini-model");
    expect(fallback.getFallbackModel()).toBe("gemini-fallback");
  });

  it("returns null when an unknown provider name is given as the override", async () => {
    process.env.AI_PROVIDER = "openrouter";
    process.env.AI_SECONDARY_PROVIDER = "not-a-real-provider";
    const { getFallbackProvider } = await import("./index.js");
    expect(getFallbackProvider()).toBeNull();
  });
});
