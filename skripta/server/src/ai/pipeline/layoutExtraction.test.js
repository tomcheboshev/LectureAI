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
