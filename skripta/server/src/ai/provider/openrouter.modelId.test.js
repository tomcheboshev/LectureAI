import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// PRODUCTION_AUDIT.md BUG-03/P1-1 — MODEL/FALLBACK_MODEL and the boot-time
// validation are all computed at module load time, so (matching
// openrouter.chatComplete.test.js's own established pattern) each test
// sets env vars then vi.resetModules() + a fresh dynamic import to pick up
// that specific config.
vi.mock("../../utils/logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

describe("openrouter.js — MODEL/FALLBACK_MODEL resolution and boot validation (BUG-03)", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.OPENROUTER_MODEL;
    delete process.env.OPENROUTER_FALLBACK_MODEL;
    delete process.env.GEMINI_MODEL;
    delete process.env.GEMINI_FALLBACK_MODEL;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("reads OPENROUTER_MODEL, never GEMINI_MODEL, even when GEMINI_MODEL is set (the exact reported bug)", async () => {
    // The default, recommended configuration: AI_PROVIDER=gemini (so
    // GEMINI_MODEL is set for the primary provider) with OpenRouter
    // configured only as the cross-provider fallback tier.
    process.env.GEMINI_MODEL = "gemini-2.5-flash"; // bare, correct FOR GEMINI, invalid for OpenRouter
    process.env.OPENROUTER_API_KEY = "test-key";
    process.env.OPENROUTER_MODEL = "google/gemma-4-26b-a4b-it:free";

    const { getConfiguredModel } = await import("./openrouter.js");
    expect(getConfiguredModel()).toBe("google/gemma-4-26b-a4b-it:free");
    expect(getConfiguredModel()).not.toBe("gemini-2.5-flash");
  });

  it("same for FALLBACK_MODEL — never reads GEMINI_FALLBACK_MODEL", async () => {
    process.env.GEMINI_FALLBACK_MODEL = "gemini-2.5-flash-lite";
    process.env.OPENROUTER_API_KEY = "test-key";
    process.env.OPENROUTER_MODEL = "google/gemma-4-26b-a4b-it:free";
    process.env.OPENROUTER_FALLBACK_MODEL = "google/gemma-4-31b-it:free";

    const { getFallbackModel } = await import("./openrouter.js");
    expect(getFallbackModel()).toBe("google/gemma-4-31b-it:free");
  });

  it("throws at import time when OPENROUTER_API_KEY is set and OPENROUTER_MODEL is a bare (non-provider-prefixed) id", async () => {
    process.env.OPENROUTER_API_KEY = "test-key";
    process.env.OPENROUTER_MODEL = "gemini-2.5-flash"; // no "/" — exactly the leaked-Gemini-id shape

    await expect(import("./openrouter.js")).rejects.toThrow(/not a valid OpenRouter model id/);
  });

  it("throws for a bare OPENROUTER_FALLBACK_MODEL too", async () => {
    process.env.OPENROUTER_API_KEY = "test-key";
    process.env.OPENROUTER_MODEL = "google/gemma-4-26b-a4b-it:free";
    process.env.OPENROUTER_FALLBACK_MODEL = "gemini-2.5-flash-lite";

    await expect(import("./openrouter.js")).rejects.toThrow(/OPENROUTER_FALLBACK_MODEL.*not a valid OpenRouter model id/);
  });

  it("does NOT throw for a bare model id when OPENROUTER_API_KEY is unset (this provider could never actually be invoked)", async () => {
    // No OPENROUTER_API_KEY at all — e.g. a Gemini-only deployment with a
    // stray/leftover OPENROUTER_MODEL value nobody ever cleaned up.
    process.env.OPENROUTER_MODEL = "gemini-2.5-flash";

    await expect(import("./openrouter.js")).resolves.toBeTruthy();
  });

  it("allows the documented openrouter/auto alias without a provider prefix", async () => {
    process.env.OPENROUTER_API_KEY = "test-key";
    process.env.OPENROUTER_MODEL = "openrouter/auto";

    await expect(import("./openrouter.js")).resolves.toBeTruthy();
  });
});
