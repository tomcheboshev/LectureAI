import { describe, it, expect } from "vitest";
import { stripEmojis, normalizeMarkdown, formatAiContent } from "./outputFormatter.js";

describe("stripEmojis", () => {
  it("removes a simple emoji and collapses the resulting double space", () => {
    expect(stripEmojis("Great job! 🎉 Keep going.")).toBe("Great job! Keep going.");
  });

  it("removes a ZWJ sequence emoji (e.g. family emoji) with no orphaned joiner left behind", () => {
    // Man + ZWJ + Woman + ZWJ + Girl
    const withFamily = "The team \u{1F468}‍\u{1F469}‍\u{1F467} worked together.";
    const result = stripEmojis(withFamily);
    expect(result).toBe("The team worked together.");
    expect(result).not.toContain("‍");
  });

  it("removes a skin-tone modified emoji fully", () => {
    const withSkinTone = "Nice work \u{1F44D}\u{1F3FD} everyone.";
    expect(stripEmojis(withSkinTone)).toBe("Nice work everyone.");
  });

  it("removes a keycap sequence (e.g. digit emoji) fully", () => {
    const withKeycap = "Step 1️⃣ is the first step.";
    expect(stripEmojis(withKeycap)).toBe("Step is the first step.");
  });

  it("leaves non-emoji Unicode (accents, non-Latin scripts) untouched", () => {
    expect(stripEmojis("Café, naïve, Über — 日本語のテスト — Ω, π")).toBe("Café, naïve, Über — 日本語のテスト — Ω, π");
  });

  it("trims leading/trailing whitespace left behind by a leading/trailing emoji", () => {
    expect(stripEmojis("🎉 Great job!")).toBe("Great job!");
    expect(stripEmojis("Great job! 🎉")).toBe("Great job!");
  });

  it("does not collapse whitespace inside a fenced code block", () => {
    const withCode = "Explanation:\n```python\ndef f(x):\n    return x  +  1\n```\nDone.";
    expect(stripEmojis(withCode)).toBe(withCode);
  });

  it("still removes an emoji that appears inside a fenced code block, without touching surrounding indentation", () => {
    const withEmojiInCode = "```python\n# 🎉 comment\ndef f():\n    pass\n```";
    const result = stripEmojis(withEmojiInCode);
    expect(result).toContain("    pass"); // indentation preserved
    expect(result).not.toContain("🎉");
  });
});

describe("normalizeMarkdown", () => {
  it("downgrades #### through ###### headings to ###", () => {
    expect(normalizeMarkdown("#### Deep Heading\ntext")).toBe("### Deep Heading\ntext");
    expect(normalizeMarkdown("##### Deeper\ntext")).toBe("### Deeper\ntext");
    expect(normalizeMarkdown("###### Deepest\ntext")).toBe("### Deepest\ntext");
  });

  it("leaves #, ##, ### headings untouched", () => {
    expect(normalizeMarkdown("# H1\n## H2\n### H3")).toBe("# H1\n## H2\n### H3");
  });

  it("collapses 3+ consecutive newlines to 2", () => {
    expect(normalizeMarkdown("Para one.\n\n\n\nPara two.")).toBe("Para one.\n\nPara two.");
  });

  it("does not touch a #### -looking line or extra blank lines inside a fenced code block", () => {
    const withCode = "text\n```\n#### not a heading\n\n\n\nstill code\n```\nmore text";
    expect(normalizeMarkdown(withCode)).toBe(withCode);
  });
});

describe("formatAiContent", () => {
  it("recurses through a nested chapter-shaped object and formats every string leaf", () => {
    const input = {
      metadata: { material_category: "Programming", video_title: "Intro 🚀" },
      summary: [
        {
          topic_title: "Stacks",
          description: "A stack is LIFO. ✨\n\n\n\nUse it wisely.",
          key_points: ["Push adds 🔴 to the top", "Pop removes from the top"],
          formulas: [{ formula: "O(1)", example: "éé no emoji here" }],
        },
      ],
      quiz: [{ question: "What is a stack?", options: ["LIFO", "FIFO"], correctAnswer: "LIFO" }],
    };

    const result = formatAiContent(input);

    expect(result.metadata.video_title).toBe("Intro");
    expect(result.summary[0].description).toBe("A stack is LIFO. \n\nUse it wisely.");
    expect(result.summary[0].key_points[0]).toBe("Push adds to the top");
    expect(result.quiz[0].correctAnswer).toBe("LIFO");
  });

  it("leaves numbers, booleans, and null unchanged", () => {
    const input = { count: 5, active: true, missing: null };
    expect(formatAiContent(input)).toEqual({ count: 5, active: true, missing: null });
  });

  it("does not mutate the input object", () => {
    const input = { text: "Hello 👋 world" };
    const result = formatAiContent(input);
    expect(input.text).toBe("Hello 👋 world");
    expect(result.text).toBe("Hello world");
    expect(result).not.toBe(input);
  });

  it("formats strings inside arrays of arrays", () => {
    const input = { table: [["Header ⭐", "Value"], ["Row 🔥", "1"]] };
    const result = formatAiContent(input);
    expect(result.table).toEqual([["Header", "Value"], ["Row", "1"]]);
  });
});
