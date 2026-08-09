import { describe, it, expect, vi, beforeEach } from "vitest";

const callAiMock = vi.fn();
vi.mock("./callAi.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, callAi: (...args) => callAiMock(...args) };
});

const extractLocalImageTextMock = vi.fn();
const isLocalOcrSufficientMock = vi.fn();
vi.mock("../../services/localOcr.js", () => ({
  extractLocalImageText: (...args) => extractLocalImageTextMock(...args),
  isLocalOcrSufficient: (...args) => isLocalOcrSufficientMock(...args),
}));

vi.mock("../usageLogger.js", () => ({ logAiUsage: vi.fn() }));

const { extractImageText } = await import("./chatAndExplain.js");

describe("extractImageText — local-OCR-first (AI_PIPELINE_AUDIT.md P1-2)", () => {
  beforeEach(() => {
    callAiMock.mockReset();
    extractLocalImageTextMock.mockReset();
    isLocalOcrSufficientMock.mockReset();
  });

  it("returns the local OCR text directly and never calls the AI when local OCR is sufficient", async () => {
    extractLocalImageTextMock.mockResolvedValue({ text: "Deadlock Prevention: Resource ordering.", confidence: 92 });
    isLocalOcrSufficientMock.mockReturnValue(true);

    const result = await extractImageText(Buffer.from("fake"), "image/png");

    expect(result).toBe("Deadlock Prevention: Resource ordering.");
    expect(callAiMock).not.toHaveBeenCalled();
  });

  it("falls back to AI vision when local OCR found too little (e.g. a diagram-heavy image)", async () => {
    extractLocalImageTextMock.mockResolvedValue({ text: "Fig 2", confidence: 95 });
    isLocalOcrSufficientMock.mockReturnValue(false);
    callAiMock.mockResolvedValue({ text: "A detailed AI description of the diagram.", model: "m", finishReason: "STOP", durationMs: 10 });

    const result = await extractImageText(Buffer.from("fake"), "image/png");

    expect(result).toBe("A detailed AI description of the diagram.");
    expect(callAiMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to AI vision when local OCR itself failed (returned null)", async () => {
    extractLocalImageTextMock.mockResolvedValue(null);
    isLocalOcrSufficientMock.mockReturnValue(false);
    callAiMock.mockResolvedValue({ text: "AI description.", model: "m", finishReason: "STOP", durationMs: 10 });

    const result = await extractImageText(Buffer.from("fake"), "image/png");

    expect(result).toBe("AI description.");
    expect(callAiMock).toHaveBeenCalledTimes(1);
  });
});
