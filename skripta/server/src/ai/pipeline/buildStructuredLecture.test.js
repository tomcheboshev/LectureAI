import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./layoutExtraction.js", () => ({
  extractDocxStructure: vi.fn(),
  extractPptxStructure: vi.fn(),
  extractPdfStructure: vi.fn(),
}));
vi.mock("./structureDetectionAi.js", () => ({ detectStructureAndClassify: vi.fn() }));
vi.mock("../../models/StructuredLecture.js", () => ({
  default: { create: vi.fn((doc) => Promise.resolve({ _id: "sl1", ...doc })) },
}));

import { extractDocxStructure, extractPptxStructure, extractPdfStructure } from "./layoutExtraction.js";
import { detectStructureAndClassify } from "./structureDetectionAi.js";
import StructuredLecture from "../../models/StructuredLecture.js";
import { buildStructuredLecture } from "./buildStructuredLecture.js";

describe("buildStructuredLecture", () => {
  beforeEach(() => vi.clearAllMocks());

  it("uses the layout path + classification-only AI call for a single-file DOCX with usable headings", async () => {
    extractDocxStructure.mockResolvedValue([{ title: "Ch1", order: 0, text: "Some text." }]);
    detectStructureAndClassify.mockResolvedValue({ chapters: [{ title: "Ch1", sections: [] }], keywords: ["ch1"] });

    const doc = await buildStructuredLecture(
      { owner: "u1", cleanedText: "Some text.", sourceType: "docx", fileBuffer: Buffer.from("x"), isSingleFile: true },
      { ownerId: "u1" }
    );

    expect(extractDocxStructure).toHaveBeenCalled();
    expect(detectStructureAndClassify).toHaveBeenCalledWith(expect.objectContaining({ knownSections: expect.any(Array) }), expect.anything());
    expect(StructuredLecture.create).toHaveBeenCalledWith(expect.objectContaining({ detectionMethod: "layout" }));
    expect(doc._id).toBe("sl1");
  });

  it("falls through to the full AI path when the layout extractor finds no usable headings", async () => {
    extractDocxStructure.mockResolvedValue(null);
    detectStructureAndClassify.mockResolvedValue({ chapters: [{ title: "Whole doc", sections: [] }], keywords: [] });

    await buildStructuredLecture(
      { owner: "u1", cleanedText: "Flat text with no headings.", sourceType: "docx", fileBuffer: Buffer.from("x"), isSingleFile: true },
      { ownerId: "u1" }
    );

    expect(detectStructureAndClassify).toHaveBeenCalledWith(expect.objectContaining({ knownSections: null }), expect.anything());
    expect(StructuredLecture.create).toHaveBeenCalledWith(expect.objectContaining({ detectionMethod: "ai" }));
  });

  it("falls through to the full AI path when the layout extractor throws (corrupted file buffer), never rejecting", async () => {
    extractDocxStructure.mockRejectedValue(new Error("mammoth: corrupted zip"));
    detectStructureAndClassify.mockResolvedValue({ chapters: [{ title: "Whole doc", sections: [] }], keywords: [] });

    const doc = await buildStructuredLecture(
      { owner: "u1", cleanedText: "Some text.", sourceType: "docx", fileBuffer: Buffer.from("x"), isSingleFile: true },
      { ownerId: "u1" }
    );

    expect(extractDocxStructure).toHaveBeenCalled();
    expect(detectStructureAndClassify).toHaveBeenCalledWith(expect.objectContaining({ knownSections: null }), expect.anything());
    expect(StructuredLecture.create).toHaveBeenCalledWith(expect.objectContaining({ detectionMethod: "ai" }));
    expect(doc._id).toBe("sl1");
  });

  it("uses the full AI path directly for plain text input (no layout extractor exists for txt)", async () => {
    detectStructureAndClassify.mockResolvedValue({ chapters: [], keywords: [] });
    await buildStructuredLecture({ owner: "u1", cleanedText: "Plain text.", sourceType: "txt", fileBuffer: null, isSingleFile: true }, { ownerId: "u1" });
    expect(extractDocxStructure).not.toHaveBeenCalled();
    expect(extractPptxStructure).not.toHaveBeenCalled();
    expect(extractPdfStructure).not.toHaveBeenCalled();
    expect(detectStructureAndClassify).toHaveBeenCalledWith(expect.objectContaining({ knownSections: null }), expect.anything());
  });

  it("uses the full AI path directly for a single-image upload (no layout extractor exists for image)", async () => {
    detectStructureAndClassify.mockResolvedValue({ chapters: [], keywords: [] });
    await buildStructuredLecture(
      { owner: "u1", cleanedText: "OCR'd text.", sourceType: "image", fileBuffer: null, isSingleFile: true },
      { ownerId: "u1" }
    );
    expect(extractDocxStructure).not.toHaveBeenCalled();
    expect(extractPptxStructure).not.toHaveBeenCalled();
    expect(extractPdfStructure).not.toHaveBeenCalled();
    expect(detectStructureAndClassify).toHaveBeenCalledWith(expect.objectContaining({ knownSections: null }), expect.anything());
  });

  it("falls back to a single unstructured block when the AI call throws, never rejecting", async () => {
    detectStructureAndClassify.mockRejectedValue(new Error("AI timed out"));
    const doc = await buildStructuredLecture({ owner: "u1", cleanedText: "Some text.", sourceType: "txt", fileBuffer: null, isSingleFile: true }, { ownerId: "u1" });
    expect(StructuredLecture.create).toHaveBeenCalledWith(
      expect.objectContaining({
        detectionFallback: true,
        chapters: [{ title: "Full material", order: 0, sections: [{ title: null, order: 0, blocks: [{ type: "prose", text: "Some text." }] }] }],
      })
    );
    expect(doc._id).toBe("sl1");
  });

  it("skips the layout path entirely for a multi-file upload, even if sourceType is a single known type", async () => {
    detectStructureAndClassify.mockResolvedValue({ chapters: [], keywords: [] });
    await buildStructuredLecture({ owner: "u1", cleanedText: "Combined text.", sourceType: "mixed", fileBuffer: null, isSingleFile: false }, { ownerId: "u1" });
    expect(extractDocxStructure).not.toHaveBeenCalled();
    expect(extractPptxStructure).not.toHaveBeenCalled();
    expect(extractPdfStructure).not.toHaveBeenCalled();
  });
});
