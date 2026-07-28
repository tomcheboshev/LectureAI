import { describe, it, expect, vi, beforeEach } from "vitest";

// Preserve the real assertNotTruncated/buildMessages/MAX_OUTPUT_TOKENS/
// CALL_TIMEOUT_MS exports (importOriginal + spread) and only replace callAi
// itself — a full-replacement factory here would leave assertNotTruncated
// undefined, so the "not truncated" path would throw a TypeError instead of
// running the real success path. Same pattern already used by
// ai/generation/fullGeneration.test.js to mock this same module.
vi.mock("../generation/callAi.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, callAi: vi.fn() };
});
vi.mock("../usageLogger.js", () => ({ logAiUsage: vi.fn() }));

import { callAi } from "../generation/callAi.js";
import { detectStructureAndClassify } from "./structureDetectionAi.js";

describe("detectStructureAndClassify", () => {
  beforeEach(() => vi.clearAllMocks());

  it("full mode: parses a chapters+keywords response with no knownSections given", async () => {
    callAi.mockResolvedValue({
      text: JSON.stringify({
        chapters: [{ title: "Intro", sections: [{ title: null, blocks: [{ type: "prose", text: "Hello." }] }] }],
        keywords: ["intro"],
      }),
      finishReason: "stop",
      model: "test-model",
      usage: { promptTokens: 10, completionTokens: 10 },
    });

    const result = await detectStructureAndClassify(
      { text: "Hello. This is a lecture.", knownSections: null, sourceType: "txt" },
      { ownerId: "u1", packageId: "p1" }
    );

    expect(result.chapters).toEqual([{ title: "Intro", sections: [{ title: null, blocks: [{ type: "prose", text: "Hello." }] }] }]);
    expect(result.keywords).toEqual(["intro"]);
  });

  it("classification-only mode: merges classified blocks back onto the given known section titles", async () => {
    callAi.mockResolvedValue({
      text: JSON.stringify({
        sections: [{ order: 0, blocks: [{ type: "definition", text: "A stack is LIFO." }] }],
        keywords: ["stack"],
      }),
      finishReason: "stop",
      model: "test-model",
      usage: { promptTokens: 10, completionTokens: 10 },
    });

    const result = await detectStructureAndClassify(
      { text: null, knownSections: [{ title: "Stacks", order: 0, text: "A stack is LIFO." }], sourceType: "pdf" },
      { ownerId: "u1", packageId: "p1" }
    );

    expect(result.chapters).toEqual([{ title: "Stacks", sections: [{ title: "Stacks", blocks: [{ type: "definition", text: "A stack is LIFO." }] }] }]);
    expect(result.keywords).toEqual(["stack"]);
  });

  it("throws when the AI response is truncated", async () => {
    callAi.mockResolvedValue({ text: "", finishReason: "length", model: "test-model", usage: {} });
    await expect(
      detectStructureAndClassify({ text: "x", knownSections: null, sourceType: "txt" }, { ownerId: "u1", packageId: "p1" })
    ).rejects.toThrow();
  });
});
