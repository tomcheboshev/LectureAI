import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// PRODUCTION_AUDIT.md P1-4 — RPM_LIMIT/TPM_LIMIT (and therefore
// usingDefaultRateLimits()'s result) are resolved once, at module load
// time, from process.env — same pattern as openrouter.modelId.test.js:
// set env, vi.resetModules(), then a fresh dynamic import per test.
describe("usingDefaultRateLimits", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    delete process.env.OPENROUTER_RPM_LIMIT;
    delete process.env.OPENROUTER_TPM_LIMIT;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("is true when neither limit is set (both fall back to the default)", async () => {
    const { usingDefaultRateLimits } = await import("./rateLimiter.js");
    expect(usingDefaultRateLimits()).toBe(true);
  });

  it("is true when both are explicitly set but to the SAME value as the default (e.g. .env.example copied verbatim)", async () => {
    process.env.OPENROUTER_RPM_LIMIT = "10";
    process.env.OPENROUTER_TPM_LIMIT = "250000";
    const { usingDefaultRateLimits } = await import("./rateLimiter.js");
    expect(usingDefaultRateLimits()).toBe(true);
  });

  it("is true when only RPM was changed but TPM is still the default", async () => {
    process.env.OPENROUTER_RPM_LIMIT = "60";
    process.env.OPENROUTER_TPM_LIMIT = "250000";
    const { usingDefaultRateLimits } = await import("./rateLimiter.js");
    expect(usingDefaultRateLimits()).toBe(true);
  });

  it("is false once both are changed away from the defaults", async () => {
    process.env.OPENROUTER_RPM_LIMIT = "60";
    process.env.OPENROUTER_TPM_LIMIT = "1000000";
    const { usingDefaultRateLimits } = await import("./rateLimiter.js");
    expect(usingDefaultRateLimits()).toBe(false);
  });
});
