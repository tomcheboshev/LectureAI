import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./layoutExtraction.js", () => ({
  extractDocxStructure: vi.fn(),
  extractPptxStructure: vi.fn(),
  extractPdfStructure: vi.fn(),
}));
vi.mock("../../models/StructuredLecture.js", () => ({
  default: { create: vi.fn((doc) => Promise.resolve({ _id: "sl1", ...doc })), findOne: vi.fn() },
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

  it("gives a section with no body text an empty blocks array instead of a block with empty text", async () => {
    // Regression: a title-only slide / a heading with nothing before the
    // next one produces a knownSection with text: "" — StructuredLecture's
    // Block.text schema field is required:true, and an empty string still
    // fails that check, so a document with many such sections (a dense
    // slide deck/PDF easily has 100+) failed to save entirely.
    extractDocxStructure.mockResolvedValue([
      { title: "Section Divider", order: 0, text: "" },
      { title: "Real Content", order: 1, text: "Actual body text here." },
    ]);

    const doc = await buildStructuredLecture({
      owner: "u1",
      cleanedText: "Actual body text here.",
      sourceType: "docx",
      fileBuffer: Buffer.from("x"),
      isSingleFile: true,
    });

    expect(StructuredLecture.create).toHaveBeenCalledWith(
      expect.objectContaining({
        chapters: [
          { title: "Section Divider", order: 0, sections: [{ title: "Section Divider", order: 0, blocks: [] }] },
          {
            title: "Real Content",
            order: 1,
            sections: [{ title: "Real Content", order: 0, blocks: [{ type: "prose", text: "Actual body text here." }] }],
          },
        ],
      })
    );
    expect(doc._id).toBe("sl1");
  });

  it("gives a whitespace-only section an empty blocks array too, not a block with whitespace text", async () => {
    extractDocxStructure.mockResolvedValue([{ title: "Blank", order: 0, text: "   \n  " }]);

    await buildStructuredLecture({
      owner: "u1",
      cleanedText: "content",
      sourceType: "docx",
      fileBuffer: Buffer.from("x"),
      isSingleFile: true,
    });

    expect(StructuredLecture.create).toHaveBeenCalledWith(
      expect.objectContaining({
        chapters: [{ title: "Blank", order: 0, sections: [{ title: "Blank", order: 0, blocks: [] }] }],
      })
    );
  });

  it("gives a section with a null title (body text before the document's first detected heading) a fallback chapter title instead of failing to save", async () => {
    // Reproduces a real production crash: sectionsFromPdfTextItems (and
    // sectionsFromPptxAst) legitimately emit title:null for a section that
    // has body text but no detected heading before it (a PDF's opening
    // paragraph before its first real heading; a PPTX slide with body text
    // but no title placeholder) — ChapterSchema.title is required:true, so
    // passing that null straight through made the whole upload fail with
    // "StructuredLecture validation failed: chapters.0.title: Path `title`
    // is required." SectionSchema.title (one level down) is deliberately
    // NOT required and must stay the section's real (null) title — only the
    // chapter-level field needs the fallback.
    extractPdfStructure.mockResolvedValue([
      { title: null, order: 0, text: "Intro paragraph before any heading." },
      { title: "Formal Definition", order: 1, text: "An NFA is a 5-tuple..." },
    ]);

    const doc = await buildStructuredLecture({
      owner: "u1",
      cleanedText: "Intro paragraph before any heading. An NFA is a 5-tuple...",
      sourceType: "pdf",
      fileBuffer: Buffer.from("x"),
      isSingleFile: true,
    });

    expect(StructuredLecture.create).toHaveBeenCalledWith(
      expect.objectContaining({
        chapters: [
          {
            title: "Untitled section",
            order: 0,
            sections: [{ title: null, order: 0, blocks: [{ type: "prose", text: "Intro paragraph before any heading." }] }],
          },
          {
            title: "Formal Definition",
            order: 1,
            sections: [{ title: "Formal Definition", order: 0, blocks: [{ type: "prose", text: "An NFA is a 5-tuple..." }] }],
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

  it("recovers by reusing the winning document when a concurrent request already created one for this owner+content", async () => {
    // Regression: two concurrent uploads of identical content can both pass
    // the caller's "no existing StructuredLecture" check before either has
    // written one; the loser's create() hits the {owner,contentHash} unique
    // index and used to crash the whole generation instead of just reusing
    // the winner's document.
    extractDocxStructure.mockResolvedValue(null);
    const duplicateKeyError = Object.assign(new Error("E11000 duplicate key error"), { code: 11000 });
    StructuredLecture.create.mockRejectedValueOnce(duplicateKeyError);
    StructuredLecture.findOne.mockResolvedValue({ _id: "sl-winner", chapters: [] });

    const doc = await buildStructuredLecture({
      owner: "u1",
      cleanedText: "Same content uploaded twice.",
      sourceType: "docx",
      fileBuffer: Buffer.from("x"),
      isSingleFile: true,
    });

    expect(StructuredLecture.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ owner: "u1", contentHash: expect.any(String) })
    );
    expect(doc._id).toBe("sl-winner");
  });

  it("still throws a non-duplicate-key error instead of swallowing it", async () => {
    extractDocxStructure.mockResolvedValue(null);
    StructuredLecture.create.mockRejectedValueOnce(new Error("connection reset"));

    await expect(
      buildStructuredLecture({
        owner: "u1",
        cleanedText: "content",
        sourceType: "docx",
        fileBuffer: Buffer.from("x"),
        isSingleFile: true,
      })
    ).rejects.toThrow("connection reset");
    expect(StructuredLecture.findOne).not.toHaveBeenCalled();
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
