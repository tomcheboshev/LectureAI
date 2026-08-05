import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../models/AiResponseCache.js", () => ({
  default: { findOne: vi.fn(), updateOne: vi.fn().mockResolvedValue({}) },
}));

import AiResponseCache from "../../models/AiResponseCache.js";
import { hashPrompt, getCachedResponse, saveCachedResponse } from "./responseCache.js";

describe("hashPrompt", () => {
  it("is stable for identical input", () => {
    const args = { model: "m1", system: "sys", messages: [{ role: "user", text: "hi" }], json: true };
    expect(hashPrompt(args)).toBe(hashPrompt({ ...args }));
  });

  it("differs when the model differs", () => {
    const base = { system: "sys", messages: [{ role: "user", text: "hi" }], json: true };
    expect(hashPrompt({ ...base, model: "m1" })).not.toBe(hashPrompt({ ...base, model: "m2" }));
  });

  it("differs when the message text differs", () => {
    const base = { model: "m1", system: "sys", json: true };
    expect(hashPrompt({ ...base, messages: [{ role: "user", text: "hi" }] })).not.toBe(hashPrompt({ ...base, messages: [{ role: "user", text: "bye" }] }));
  });

  it("differs when embedded image data differs (never cache-collide on different images with identical text)", () => {
    const base = { model: "m1", system: "sys", json: true };
    const a = hashPrompt({ ...base, messages: [{ role: "user", text: "hi", images: [{ mimeType: "image/png", base64: "AAAA" }] }] });
    const b = hashPrompt({ ...base, messages: [{ role: "user", text: "hi", images: [{ mimeType: "image/png", base64: "BBBB" }] }] });
    expect(a).not.toBe(b);
  });

  it("differs when json mode differs", () => {
    const base = { model: "m1", system: "sys", messages: [{ role: "user", text: "hi" }] };
    expect(hashPrompt({ ...base, json: true })).not.toBe(hashPrompt({ ...base, json: false }));
  });
});

describe("getCachedResponse", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns the cached text/model on a hit", async () => {
    AiResponseCache.findOne.mockReturnValue({ lean: vi.fn().mockResolvedValue({ responseText: '{"a":1}', model: "m1" }) });
    const result = await getCachedResponse("hash1");
    expect(result).toEqual({ text: '{"a":1}', model: "m1" });
  });

  it("returns null on a miss", async () => {
    AiResponseCache.findOne.mockReturnValue({ lean: vi.fn().mockResolvedValue(null) });
    expect(await getCachedResponse("hash1")).toBeNull();
  });
});

describe("saveCachedResponse", () => {
  it("upserts by promptHash", async () => {
    await saveCachedResponse("hash1", { text: '{"a":1}', model: "m1" });
    expect(AiResponseCache.updateOne).toHaveBeenCalledWith(
      { promptHash: "hash1" },
      { $set: { responseText: '{"a":1}', model: "m1" } },
      { upsert: true }
    );
  });
});
