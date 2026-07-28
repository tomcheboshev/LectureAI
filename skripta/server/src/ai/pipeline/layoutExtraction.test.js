import { describe, it, expect } from "vitest";
import {
  extractDocxStructure,
  sectionsFromHeadingHtml,
  sectionsFromPptxAst,
  sectionsFromPdfTextItems,
} from "./layoutExtraction.js";

// Minimal valid DOCX built by hand isn't practical inline — this test uses
// mammoth directly against a tiny in-memory buffer produced by mammoth's
// own test fixtures would be ideal, but this codebase has no existing DOCX
// test fixtures. Testing the pure-function half instead: the HTML-to-
// sections parser, exported separately so it's testable without a real
// .docx buffer.

describe("sectionsFromHeadingHtml", () => {
  it("splits HTML into sections at h1/h2 boundaries, using heading text as titles", () => {
    const html = "<h1>Intro</h1><p>Hello world.</p><h2>Details</h2><p>More text here.</p>";
    const sections = sectionsFromHeadingHtml(html);
    expect(sections).toEqual([
      { title: "Intro", order: 0, text: "Hello world." },
      { title: "Details", order: 1, text: "More text here." },
    ]);
  });

  it("returns an empty array when there are no headings", () => {
    expect(sectionsFromHeadingHtml("<p>Just a paragraph, no headings.</p>")).toEqual([]);
  });

  it("strips other tags and collapses whitespace within a section", () => {
    const html = "<h1>Title</h1><p>Line one.</p><ul><li>Item A</li><li>Item B</li></ul>";
    const sections = sectionsFromHeadingHtml(html);
    expect(sections[0].text).toBe("Line one. Item A Item B");
  });
});

describe("sectionsFromPptxAst", () => {
  it("uses each slide's title-placeholder heading as the section title", () => {
    // Matches officeparser's actual AST shape (verified by reading
    // node_modules/officeparser/dist/parsers/PowerPointParser.js directly):
    // one 'slide' node per slide with metadata.slideNumber, each with
    // children where a title placeholder becomes {type:'heading', text}
    // and body text becomes {type:'paragraph'|'list', text}.
    const ast = {
      content: [
        {
          type: "slide",
          metadata: { slideNumber: 1 },
          children: [
            { type: "heading", text: "Welcome", metadata: { level: 1 } },
            { type: "paragraph", text: "This course covers algorithms." },
          ],
        },
        {
          type: "slide",
          metadata: { slideNumber: 2 },
          children: [
            { type: "heading", text: "Big O Notation", metadata: { level: 1 } },
            { type: "list", text: "O(1)" },
            { type: "list", text: "O(n)" },
          ],
        },
      ],
    };
    expect(sectionsFromPptxAst(ast)).toEqual([
      { title: "Welcome", order: 0, text: "This course covers algorithms." },
      { title: "Big O Notation", order: 1, text: "O(1) O(n)" },
    ]);
  });

  it("uses a null title for a slide with no title placeholder", () => {
    const ast = {
      content: [{ type: "slide", metadata: { slideNumber: 1 }, children: [{ type: "paragraph", text: "No title here." }] }],
    };
    expect(sectionsFromPptxAst(ast)).toEqual([{ title: null, order: 0, text: "No title here." }]);
  });

  it("returns an empty array when no slide has any text", () => {
    const ast = { content: [{ type: "slide", metadata: { slideNumber: 1 }, children: [] }] };
    expect(sectionsFromPptxAst(ast)).toEqual([]);
  });
});

describe("sectionsFromPdfTextItems", () => {
  // transform[0] is the horizontal scale component pdfjs-dist's TextItem
  // exposes — confirmed against node_modules/pdfjs-dist/types/src/display/api.d.ts's
  // TextItem type (str, transform, width, height, fontName) directly rather
  // than assumed. A larger transform[0] means a larger rendered font size.
  const item = (str, fontSize, y = 700) => ({ str, transform: [fontSize, 0, 0, fontSize, 50, y], fontName: "F1" });

  it("treats a line at least 1.3x the body font size as a heading boundary", () => {
    const items = [
      // page 1: one large heading line, then two body-size lines
      item("Chapter One", 24, 700),
      item("This is the first body line.", 12, 680),
      item("This is the second body line.", 12, 660),
      // a second heading + body line establishes 12 as the modal body size
      item("Chapter Two", 24, 400),
      item("More body text here.", 12, 380),
    ];
    const sections = sectionsFromPdfTextItems([{ pageNumber: 1, items }]);
    expect(sections).toEqual([
      { title: "Chapter One", order: 0, text: "This is the first body line. This is the second body line." },
      { title: "Chapter Two", order: 1, text: "More body text here." },
    ]);
  });

  it("returns an empty array when every line is the same font size (no heading signal)", () => {
    const items = [item("Just body text.", 12, 700), item("More body text.", 12, 680)];
    expect(sectionsFromPdfTextItems([{ pageNumber: 1, items }])).toEqual([]);
  });

  it("does not treat an oversized long line as a heading (likely a body paragraph in a large base font)", () => {
    const longLine = "A".repeat(150);
    const items = [item(longLine, 24, 700), item("Body text.", 12, 680), item("Chapter One", 24, 400), item("Real body.", 12, 380)];
    const sections = sectionsFromPdfTextItems([{ pageNumber: 1, items }]);
    // The long oversized line is folded into the first (untitled) section's
    // text rather than treated as a heading — only "Chapter One" (short)
    // becomes a real section boundary.
    expect(sections[0].title).toBeNull();
    expect(sections[0].text).toContain(longLine);
    expect(sections[1]).toEqual({ title: "Chapter One", order: 1, text: "Real body." });
  });
});
