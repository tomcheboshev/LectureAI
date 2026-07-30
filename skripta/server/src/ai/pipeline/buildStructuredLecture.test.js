import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./layoutExtraction.js", () => ({
  extractDocxStructure: vi.fn(),
  extractPptxStructure: vi.fn(),
  extractPdfStructure: vi.fn(),
}));
vi.mock("../../models/StructuredLecture.js", () => ({
  default: { create: vi.fn((doc) => Promise.resolve({ _id: "sl1", ...doc })) },
}));

import { extractDocxStructure, extractPptxStructure, extractPdfStructure } from "./layoutExtraction.js";
import StructuredLecture from "../../models/StructuredLecture.js";
import { buildStructuredLecture } from "./buildStructuredLecture.js";

describe("buildStructuredLecture", () => {
  beforeEach(() => vi.clearAllMocks());

  it("builds one chapter per known section directly from layout extraction, with no AI call", async () => {
    extractDocxStructure.mockResolvedValue([
      { title: "Intro", order: 0, text: "Stacks are LIFO structures." },
      { title: "Queues", order: 1, text: "Queues are FIFO structures." },
    ]);

    const doc = await buildStructuredLecture({
      owner: "u1",
      cleanedText: "Stacks are LIFO structures. Queues are FIFO structures.",
      sourceType: "docx",
      fileBuffer: Buffer.from("x"),
      isSingleFile: true,
    });

    expect(extractDocxStructure).toHaveBeenCalled();
    expect(StructuredLecture.create).toHaveBeenCalledWith(
      expect.objectContaining({
        detectionMethod: "layout",
        detectionFallback: false,
        chapters: [
          {
            title: "Intro",
            order: 0,
            sections: [{ title: "Intro", order: 0, blocks: [{ type: "prose", text: "Stacks are LIFO structures." }] }],
          },
          {
            title: "Queues",
            order: 1,
            sections: [{ title: "Queues", order: 0, blocks: [{ type: "prose", text: "Queues are FIFO structures." }] }],
          },
        ],
      })
    );
    expect(doc._id).toBe("sl1");
  });

  it("falls back to a single unstructured block when the layout extractor finds no usable headings", async () => {
    extractDocxStructure.mockResolvedValue(null);

    await buildStructuredLecture({
      owner: "u1",
      cleanedText: "Flat text with no headings.",
      sourceType: "docx",
      fileBuffer: Buffer.from("x"),
      isSingleFile: true,
    });

    expect(StructuredLecture.create).toHaveBeenCalledWith(
      expect.objectContaining({
        detectionMethod: "heuristic",
        detectionFallback: true,
        chapters: [
          {
            title: "Full material",
            order: 0,
            sections: [{ title: null, order: 0, blocks: [{ type: "prose", text: "Flat text with no headings." }] }],
          },
        ],
      })
    );
  });

  it("falls back to a single unstructured block when the layout extractor throws (corrupted file buffer), never rejecting", async () => {
    extractDocxStructure.mockRejectedValue(new Error("mammoth: corrupted zip"));

    const doc = await buildStructuredLecture({
      owner: "u1",
      cleanedText: "Some text.",
      sourceType: "docx",
      fileBuffer: Buffer.from("x"),
      isSingleFile: true,
    });

    expect(StructuredLecture.create).toHaveBeenCalledWith(
      expect.objectContaining({ detectionMethod: "heuristic", detectionFallback: true })
    );
    expect(doc._id).toBe("sl1");
  });

  it("uses the single-block path directly for plain text input (no layout extractor exists for txt)", async () => {
    await buildStructuredLecture({
      owner: "u1",
      cleanedText: "Plain text with no structure signal.",
      sourceType: "txt",
      fileBuffer: null,
      isSingleFile: true,
    });

    expect(extractDocxStructure).not.toHaveBeenCalled();
    expect(extractPptxStructure).not.toHaveBeenCalled();
    expect(extractPdfStructure).not.toHaveBeenCalled();
    expect(StructuredLecture.create).toHaveBeenCalledWith(expect.objectContaining({ detectionMethod: "heuristic" }));
  });

  it("skips the layout path entirely for a multi-file upload, even if sourceType is a single known type", async () => {
    await buildStructuredLecture({
      owner: "u1",
      cleanedText: "Combined text.",
      sourceType: "docx",
      fileBuffer: Buffer.from("x"),
      isSingleFile: false,
    });

    expect(extractDocxStructure).not.toHaveBeenCalled();
    expect(StructuredLecture.create).toHaveBeenCalledWith(expect.objectContaining({ detectionMethod: "heuristic" }));
  });

  it("derives keywords deterministically via the frequency/casing heuristic, not AI", async () => {
    extractDocxStructure.mockResolvedValue(null);
    const text = "Binary Trees are used often. Binary Trees have nodes. Nodes have Children.";

    await buildStructuredLecture({
      owner: "u1",
      cleanedText: text,
      sourceType: "docx",
      fileBuffer: Buffer.from("x"),
      isSingleFile: true,
    });

    const savedDoc = StructuredLecture.create.mock.calls[0][0];
    expect(savedDoc.keywords).toEqual(expect.arrayContaining(["binary", "trees", "nodes"]));
  });
});
