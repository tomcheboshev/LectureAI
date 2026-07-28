import { describe, it, expect } from "vitest";
import { extractDocxStructure } from "./layoutExtraction.js";

// Minimal valid DOCX built by hand isn't practical inline — this test uses
// mammoth directly against a tiny in-memory buffer produced by mammoth's
// own test fixtures would be ideal, but this codebase has no existing DOCX
// test fixtures. Testing the pure-function half instead: the HTML-to-
// sections parser, exported separately so it's testable without a real
// .docx buffer.
import { sectionsFromHeadingHtml } from "./layoutExtraction.js";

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

import { sectionsFromPptxAst } from "./layoutExtraction.js";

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
