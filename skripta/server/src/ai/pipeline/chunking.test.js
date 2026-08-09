import { describe, it, expect, vi, afterEach } from "vitest";
import { splitTextIntoChunks, addOverlapContext, assignImageToChunk, groupSectionsIntoChunks } from "./chunking.js";

describe("CHUNK_CONCURRENCY", () => {
  const originalEnv = { ...process.env };
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.resetModules();
  });

  it("defaults to a conservative value (2) when AI_GENERATION_CONCURRENCY is unset", async () => {
    delete process.env.AI_GENERATION_CONCURRENCY;
    vi.resetModules();
    const { CHUNK_CONCURRENCY } = await import("./chunking.js");
    expect(CHUNK_CONCURRENCY).toBe(2);
  });

  it("respects AI_GENERATION_CONCURRENCY when set", async () => {
    process.env.AI_GENERATION_CONCURRENCY = "5";
    vi.resetModules();
    const { CHUNK_CONCURRENCY } = await import("./chunking.js");
    expect(CHUNK_CONCURRENCY).toBe(5);
  });
});

describe("splitTextIntoChunks", () => {
  it("returns the whole text as one piece when under the limit", () => {
    expect(splitTextIntoChunks("short text", 1000)).toEqual(["short text"]);
  });

  it("accumulates paragraphs until the next one would exceed maxChars", () => {
    const text = "Para one.\n\nPara two.\n\nPara three.";
    const result = splitTextIntoChunks(text, 20);
    expect(result).toEqual(["Para one.\n\nPara two.", "Para three."]);
  });

  it("hard-slices a single paragraph that alone exceeds maxChars", () => {
    const longParagraph = "x".repeat(25);
    const result = splitTextIntoChunks(longParagraph, 10);
    expect(result).toEqual(["x".repeat(10), "x".repeat(10), "x".repeat(5)]);
  });

  it("keeps a fenced code block intact instead of splitting it at a blank line inside it", () => {
    // The blank line inside the fence body is the point naive \n{2,}
    // splitting would (wrongly) treat as a paragraph boundary, breaking the
    // fence into two separate pieces. maxChars=50 is bigger than the fence
    // alone (~43 chars, so it's never hard-sliced) but smaller than the
    // whole text (~81 chars, so splitting definitely happens).
    const code = "```python\ndef f(x):\n\n    return x + 1\n```";
    const text = `Intro paragraph.\n\n${code}\n\nOutro paragraph.`;
    const result = splitTextIntoChunks(text, 50);
    const fenceContainingPiece = result.find((p) => p.includes("```python"));
    expect(fenceContainingPiece).toBe(code);
  });

  it("still hard-slices a fenced code block that alone exceeds maxChars (last resort)", () => {
    const hugeCode = "```\n" + "y".repeat(50) + "\n```";
    const result = splitTextIntoChunks(hugeCode, 10);
    // No single piece can exceed maxChars, even for an atomic fence.
    for (const piece of result) expect(piece.length).toBeLessThanOrEqual(10);
    // Reassembling the pieces recovers the original content.
    expect(result.join("")).toBe(hugeCode);
  });
});

describe("addOverlapContext", () => {
  it("leaves a single-piece array unchanged", () => {
    expect(addOverlapContext(["only piece"], 400)).toEqual(["only piece"]);
  });

  it("leaves the first piece unchanged and prefixes later pieces with the previous piece's tail", () => {
    const pieces = ["a".repeat(500), "b".repeat(500), "c".repeat(500)];
    const result = addOverlapContext(pieces, 50);

    expect(result[0]).toBe(pieces[0]);
    expect(result[1]).toContain("a".repeat(50));
    expect(result[1]).toContain(pieces[1]);
    expect(result[2]).toContain("b".repeat(50));
    expect(result[2]).toContain(pieces[2]);
  });

  it("is a no-op when overlapChars is 0", () => {
    const pieces = ["first", "second"];
    expect(addOverlapContext(pieces, 0)).toEqual(pieces);
  });

  it("marks the overlap clearly so it reads as context, not new content", () => {
    const pieces = ["a".repeat(100), "b".repeat(100)];
    const result = addOverlapContext(pieces, 20);
    expect(result[1].toLowerCase()).toContain("context");
    expect(result[1].toLowerCase()).toContain("do not summarize");
  });
});

describe("assignImageToChunk", () => {
  it("always assigns to chunk 0 when there is only one piece", () => {
    for (let i = 0; i < 5; i++) expect(assignImageToChunk(i, 5, 1)).toBe(0);
  });

  it("assigns images proportionally, keeping each piece's images contiguous in document order", () => {
    // 7 images across 3 pieces.
    const assignments = Array.from({ length: 7 }, (_, i) => assignImageToChunk(i, 7, 3));
    expect(assignments).toEqual([0, 0, 0, 1, 1, 2, 2]);
  });

  it("never assigns beyond the last piece index", () => {
    for (let i = 0; i < 10; i++) {
      expect(assignImageToChunk(i, 10, 4)).toBeLessThanOrEqual(3);
      expect(assignImageToChunk(i, 10, 4)).toBeGreaterThanOrEqual(0);
    }
  });

  it("handles more pieces than images without throwing or assigning out of range", () => {
    expect(assignImageToChunk(0, 2, 5)).toBe(0);
    expect(assignImageToChunk(1, 2, 5)).toBeGreaterThanOrEqual(0);
  });
});

describe("groupSectionsIntoChunks", () => {
  it("groups multiple small consecutive sections into one piece", () => {
    const sections = [
      { title: "Intro", text: "short intro text" },
      { title: "Background", text: "short background text" },
      { title: "Scope", text: "short scope text" },
    ];
    const pieces = groupSectionsIntoChunks(sections, 500);
    expect(pieces).toHaveLength(1);
    expect(pieces[0].titles).toEqual(["Intro", "Background", "Scope"]);
    expect(pieces[0].text).toContain("### Intro");
    expect(pieces[0].text).toContain("### Background");
    expect(pieces[0].text).toContain("### Scope");
  });

  it("never splits a single section's text across two pieces when it fits within the budget", () => {
    const sections = [
      { title: "A", text: "x".repeat(80) },
      { title: "B", text: "y".repeat(80) },
    ];
    const pieces = groupSectionsIntoChunks(sections, 100); // each section alone fits, but not both together
    expect(pieces).toHaveLength(2);
    expect(pieces[0].titles).toEqual(["A"]);
    expect(pieces[1].titles).toEqual(["B"]);
  });

  it("preserves section order across piece boundaries", () => {
    const sections = [
      { title: "First", text: "a".repeat(60) },
      { title: "Second", text: "b".repeat(60) },
      { title: "Third", text: "c".repeat(60) },
    ];
    const pieces = groupSectionsIntoChunks(sections, 100);
    expect(pieces.flatMap((p) => p.titles)).toEqual(["First", "Second", "Third"]);
  });

  it("hard-splits a single section that alone exceeds the budget, without losing any of its text", () => {
    const bigText = "z".repeat(250);
    const sections = [{ title: "Huge Section", text: bigText }];
    const pieces = groupSectionsIntoChunks(sections, 100);
    expect(pieces.length).toBeGreaterThan(1);
    const recombined = pieces.map((p) => p.text.replace(/^### Huge Section\n/, "")).join("");
    expect(recombined).toBe(bigText);
  });

  it("labels a titleless section with a fallback heading but keeps titles[] empty for it", () => {
    const pieces = groupSectionsIntoChunks([{ title: null, text: "some content" }], 500);
    expect(pieces[0].text).toContain("### Untitled section");
    expect(pieces[0].titles).toEqual([]);
  });

  it("returns an empty array for an empty section list", () => {
    expect(groupSectionsIntoChunks([], 500)).toEqual([]);
  });
});
