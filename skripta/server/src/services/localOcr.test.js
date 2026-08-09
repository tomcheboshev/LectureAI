import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Never spin up the real WASM engine in tests — slow, and its first run
// downloads language data over the network, which tests must never do
// (see AI_PIPELINE_AUDIT.md's "environment safety" requirement, same
// reasoning as never calling a real AI provider in a test).
const recognizeMock = vi.fn();
const terminateMock = vi.fn();
const createWorkerMock = vi.fn().mockResolvedValue({ recognize: recognizeMock, terminate: terminateMock });
vi.mock("tesseract.js", () => ({ createWorker: (...args) => createWorkerMock(...args) }));

describe("localOcr", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    recognizeMock.mockReset();
    createWorkerMock.mockClear();
    delete process.env.LOCAL_OCR_MIN_CHARS;
    delete process.env.LOCAL_OCR_MIN_CONFIDENCE;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("extractLocalImageText returns trimmed text and confidence from tesseract", async () => {
    recognizeMock.mockResolvedValue({ data: { text: "  Deadlock Prevention  \n", confidence: 88 } });
    const { extractLocalImageText } = await import("./localOcr.js");

    const result = await extractLocalImageText(Buffer.from("fake-image"));

    expect(result).toEqual({ text: "Deadlock Prevention", confidence: 88 });
  });

  it("extractLocalImageText returns null (never throws) when the worker/recognition fails", async () => {
    recognizeMock.mockRejectedValue(new Error("worker crashed"));
    const { extractLocalImageText } = await import("./localOcr.js");

    const result = await extractLocalImageText(Buffer.from("fake-image"));

    expect(result).toBeNull();
  });

  it("reuses a single worker across multiple calls instead of spawning one per image", async () => {
    recognizeMock.mockResolvedValue({ data: { text: "Some text here that is long enough", confidence: 90 } });
    const { extractLocalImageText } = await import("./localOcr.js");

    await extractLocalImageText(Buffer.from("a"));
    await extractLocalImageText(Buffer.from("b"));
    await extractLocalImageText(Buffer.from("c"));

    expect(createWorkerMock).toHaveBeenCalledTimes(1);
    expect(recognizeMock).toHaveBeenCalledTimes(3);
  });

  it("isLocalOcrSufficient is false for a null result", async () => {
    const { isLocalOcrSufficient } = await import("./localOcr.js");
    expect(isLocalOcrSufficient(null)).toBe(false);
  });

  it("isLocalOcrSufficient is false when there isn't enough legible text, even at high confidence", async () => {
    process.env.LOCAL_OCR_MIN_CHARS = "40";
    const { isLocalOcrSufficient } = await import("./localOcr.js");
    expect(isLocalOcrSufficient({ text: "Fig 3", confidence: 99 })).toBe(false);
  });

  it("isLocalOcrSufficient is false when confidence is too low, even with plenty of text", async () => {
    process.env.LOCAL_OCR_MIN_CONFIDENCE = "60";
    const { isLocalOcrSufficient } = await import("./localOcr.js");
    expect(isLocalOcrSufficient({ text: "A long line of garbled-looking OCR output text here", confidence: 20 })).toBe(false);
  });

  it("isLocalOcrSufficient is true once both thresholds are cleared", async () => {
    process.env.LOCAL_OCR_MIN_CHARS = "10";
    process.env.LOCAL_OCR_MIN_CONFIDENCE = "50";
    const { isLocalOcrSufficient } = await import("./localOcr.js");
    expect(isLocalOcrSufficient({ text: "Plenty of legible slide text right here", confidence: 75 })).toBe(true);
  });

  it("counts only non-whitespace characters toward the length threshold", async () => {
    process.env.LOCAL_OCR_MIN_CHARS = "10";
    process.env.LOCAL_OCR_MIN_CONFIDENCE = "50";
    const { isLocalOcrSufficient } = await import("./localOcr.js");
    // 9 non-whitespace chars padded out with whitespace to look longer than it is.
    expect(isLocalOcrSufficient({ text: "a b c d e", confidence: 90 })).toBe(false);
  });
});
