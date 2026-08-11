import { describe, it, expect } from "vitest";
import {
  isNonEmptyString,
  withinRange,
  repairItems,
  repairQuizItem,
  repairTrueFalseItem,
  sanitizeChapterImages,
  validateFormula,
  sanitizeChapterFormulas,
  sanitizeChapterDataVisualizations,
} from "./sectionValidators.js";

describe("isNonEmptyString", () => {
  it("rejects non-strings, empty strings, and whitespace-only strings", () => {
    expect(isNonEmptyString("real content")).toBe(true);
    expect(isNonEmptyString("")).toBe(false);
    expect(isNonEmptyString("   ")).toBe(false);
    expect(isNonEmptyString(null)).toBe(false);
    expect(isNonEmptyString(undefined)).toBe(false);
    expect(isNonEmptyString(42)).toBe(false);
    expect(isNonEmptyString({})).toBe(false);
  });
});

describe("withinRange", () => {
  it("accepts the exact target", () => {
    expect(withinRange(10, 10)).toBe(true);
  });

  it("accepts reasonable variance around the target", () => {
    expect(withinRange(7, 10)).toBe(true); // 70%, above the 50% floor
    expect(withinRange(15, 10)).toBe(true); // within the 1.6x + 3 ceiling
  });

  it("rejects an empty or wildly-undershooting result", () => {
    expect(withinRange(0, 10)).toBe(false);
    expect(withinRange(1, 10)).toBe(false);
  });

  it("rejects a wildly-overshooting result", () => {
    expect(withinRange(100, 10)).toBe(false);
  });

  it("never lets the minimum drop below 2, even for a tiny target", () => {
    // target=1 -> naive 50% would be 0.5, which would wrongly accept an
    // empty-ish result; the function enforces a floor of 2.
    expect(withinRange(1, 1)).toBe(false);
    expect(withinRange(2, 1)).toBe(true);
  });
});

describe("repairItems", () => {
  it("keeps items that satisfy every required field", () => {
    const { items, warnings } = repairItems([{ term: "API", meaning: "Application Programming Interface" }], {
      fieldsRequired: ["term", "meaning"],
    });
    expect(items).toHaveLength(1);
    expect(warnings).toHaveLength(0);
  });

  it("drops an item missing a required field and warns why", () => {
    const { items, warnings } = repairItems([{ term: "API", meaning: "" }, { term: "SDK", meaning: "Software Dev Kit" }], {
      fieldsRequired: ["term", "meaning"],
    });
    expect(items).toEqual([{ term: "SDK", meaning: "Software Dev Kit" }]);
    expect(warnings[0]).toMatch(/Item 0 dropped/);
  });

  it("does not let one malformed item discard the rest of an otherwise-good array", () => {
    const arr = [{ term: "A", meaning: "a" }, {}, { term: "B", meaning: "b" }, null, { term: "C", meaning: "c" }];
    const { items } = repairItems(arr, { fieldsRequired: ["term", "meaning"] });
    expect(items.map((i) => i.term)).toEqual(["A", "B", "C"]);
  });

  it("applies a per-item repair function before checking required fields", () => {
    const repair = (item) => (item.raw ? { term: item.raw, meaning: "repaired" } : null);
    const { items } = repairItems([{ raw: "X" }, {}], { fieldsRequired: ["term", "meaning"], repair });
    expect(items).toEqual([{ term: "X", meaning: "repaired" }]);
  });

  it("handles null/undefined input gracefully (no source array)", () => {
    expect(repairItems(undefined, { fieldsRequired: ["a"] })).toEqual({ items: [], warnings: [] });
    expect(repairItems(null, { fieldsRequired: ["a"] })).toEqual({ items: [], warnings: [] });
  });
});

describe("repairQuizItem", () => {
  const base = { question: "What is 2+2?", options: ["3", "4", "5", "6"], correctAnswer: "4" };

  it("keeps an item whose correctAnswer matches an option exactly", () => {
    expect(repairQuizItem(base, [], 0)).toBe(base);
  });

  it("repairs a case/whitespace-mismatched correctAnswer to the exact option text", () => {
    const item = { ...base, correctAnswer: "  4 " };
    const warnings = [];
    const repaired = repairQuizItem(item, warnings, 0);
    expect(repaired.correctAnswer).toBe("4");
    expect(warnings[0]).toMatch(/repaired to match option text/);
  });

  it("drops an item whose correctAnswer matches no option at all, even loosely", () => {
    const item = { ...base, correctAnswer: "42" };
    const warnings = [];
    expect(repairQuizItem(item, warnings, 0)).toBeNull();
    expect(warnings[0]).toMatch(/matches no option/);
  });

  it("rejects an item with fewer than 2 options", () => {
    expect(repairQuizItem({ question: "Q?", options: ["only one"], correctAnswer: "only one" }, [], 0)).toBeNull();
  });

  it("rejects an item with no question text", () => {
    expect(repairQuizItem({ options: ["a", "b"], correctAnswer: "a" }, [], 0)).toBeNull();
  });
});

describe("repairTrueFalseItem", () => {
  it("passes through a real boolean answer unchanged", () => {
    expect(repairTrueFalseItem({ statement: "The sky is blue.", answer: true })).toEqual({
      statement: "The sky is blue.",
      answer: true,
    });
  });

  it("coerces a stringified boolean into a real boolean", () => {
    expect(repairTrueFalseItem({ statement: "S", answer: "true" }).answer).toBe(true);
    expect(repairTrueFalseItem({ statement: "S", answer: "false" }).answer).toBe(false);
    expect(repairTrueFalseItem({ statement: "S", answer: "TRUE" }).answer).toBe(true);
  });

  it("coerces any non-'true' string to false rather than throwing", () => {
    expect(repairTrueFalseItem({ statement: "S", answer: "yes" }).answer).toBe(false);
  });

  it("rejects an item with no statement", () => {
    expect(repairTrueFalseItem({ answer: true })).toBeNull();
  });
});

describe("sanitizeChapterImages", () => {
  const validIds = new Set(["IMG0", "IMG1"]);

  it("keeps an image whose id was actually offered and has caption+explanation", () => {
    const images = [{ id: "IMG0", caption: "A diagram", explanation: "Shows the pipeline" }];
    expect(sanitizeChapterImages(images, validIds, [])).toEqual(images);
  });

  it("drops a hallucinated image id not present in validIds", () => {
    const warnings = [];
    const result = sanitizeChapterImages([{ id: "IMG99", caption: "x", explanation: "y" }], validIds, warnings);
    expect(result).toEqual([]);
    expect(warnings[0]).toMatch(/invalid\/hallucinated reference/);
  });

  it("drops an image missing caption or explanation even with a valid id", () => {
    const result = sanitizeChapterImages([{ id: "IMG0", caption: "", explanation: "y" }], validIds, []);
    expect(result).toEqual([]);
  });

  it("returns an empty array for non-array/empty input without throwing", () => {
    expect(sanitizeChapterImages(undefined, validIds, [])).toEqual([]);
    expect(sanitizeChapterImages([], validIds, [])).toEqual([]);
  });
});

describe("validateFormula", () => {
  it("accepts well-formed LaTeX with balanced braces", () => {
    expect(validateFormula("\\frac{a}{b} = \\sqrt{c}")).toBe(true);
  });

  it("rejects unbalanced braces", () => {
    expect(validateFormula("\\frac{a}{b")).toBe(false);
    expect(validateFormula("a}b")).toBe(false);
  });

  it("rejects a dangling trailing backslash", () => {
    expect(validateFormula("x + y\\")).toBe(false);
  });

  it("rejects a literal '$' inside the formula (frontend wraps it, so one here is always a mistake)", () => {
    expect(validateFormula("$x + y$")).toBe(false);
  });

  it("rejects raw control characters (tab/newline) — the JSON-escape-corruption signature", () => {
    // This is the exact corruption path documented in the source: an
    // under-escaped "\times" gets misread as "\t" + "imes" by JSON.parse,
    // leaving a literal tab character in the parsed string.
    expect(validateFormula("x\times y")).toBe(false); // "\t" here is a real literal tab char, not the LaTeX macro \times
    expect(validateFormula("line1\nline2")).toBe(false);
  });

  it("does not mistake an escaped brace for an unbalanced one", () => {
    expect(validateFormula("\\{a, b\\}")).toBe(true);
  });

  it("rejects empty/non-string input", () => {
    expect(validateFormula("")).toBe(false);
    expect(validateFormula(null)).toBe(false);
    expect(validateFormula(undefined)).toBe(false);
  });
});

describe("sanitizeChapterFormulas", () => {
  it("drops only the malformed entries, keeping valid ones", () => {
    const formulas = [{ formula: "\\frac{a}{b}" }, { formula: "\\frac{a}{b" }, { formula: "x^2" }];
    const warnings = [];
    const result = sanitizeChapterFormulas(formulas, warnings);
    expect(result.map((f) => f.formula)).toEqual(["\\frac{a}{b}", "x^2"]);
    expect(warnings[0]).toMatch(/1 entry with malformed LaTeX dropped/);
  });

  it("returns an empty array for non-array/empty input", () => {
    expect(sanitizeChapterFormulas(undefined, [])).toEqual([]);
  });
});

describe("sanitizeChapterDataVisualizations", () => {
  it("keeps a valid entry, normalizing type/unit and coercing numeric values", () => {
    const input = [{ title: "Population by continent", unit: "million", items: [{ label: "Asia", value: 4700 }, { label: "Africa", value: "1400" }] }];
    const warnings = [];
    const result = sanitizeChapterDataVisualizations(input, warnings);
    expect(result).toEqual([{ type: "bar", title: "Population by continent", unit: "million", items: [{ label: "Asia", value: 4700 }, { label: "Africa", value: 1400 }] }]);
    expect(warnings).toEqual([]);
  });

  it("drops items with a non-finite value, keeping the rest of the same chart", () => {
    const input = [{ title: "Scores", unit: "", items: [{ label: "A", value: 10 }, { label: "B", value: "not a number" }] }];
    const warnings = [];
    const result = sanitizeChapterDataVisualizations(input, warnings);
    expect(result).toEqual([{ type: "bar", title: "Scores", unit: "", items: [{ label: "A", value: 10 }] }]);
  });

  it("drops a whole chart entry if it has no title or no items left after filtering", () => {
    const input = [
      { title: "", unit: "", items: [{ label: "A", value: 1 }] },
      { title: "Empty after filtering", unit: "", items: [{ label: "A", value: "bad" }] },
      { title: "No items array", unit: "" },
    ];
    const warnings = [];
    const result = sanitizeChapterDataVisualizations(input, warnings);
    expect(result).toEqual([]);
    expect(warnings.length).toBeGreaterThan(0);
  });

  it("returns an empty array for non-array/empty input", () => {
    expect(sanitizeChapterDataVisualizations(undefined, [])).toEqual([]);
  });
});
