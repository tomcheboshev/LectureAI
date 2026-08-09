import { describe, it, expect } from "vitest";
import { fixInvalidJsonEscapes, extractJsonSubstring, extractJson } from "./jsonRepair.js";

describe("fixInvalidJsonEscapes", () => {
  it("doubles a lone invalid backslash escape (LaTeX macro under-escaped by the model)", () => {
    // \d is not a valid JSON escape — the model emitted a LaTeX command
    // (\delta) without doubling the backslash as instructed.
    expect(fixInvalidJsonEscapes('"\\delta"')).toBe('"\\\\delta"');
  });

  it("leaves an already-valid escape sequence untouched", () => {
    expect(fixInvalidJsonEscapes('"\\n"')).toBe('"\\n"');
    expect(fixInvalidJsonEscapes('"\\t"')).toBe('"\\t"');
    expect(fixInvalidJsonEscapes('"\\u00e9"')).toBe('"\\u00e9"');
  });

  it("does not re-double the second half of an already-correct double backslash", () => {
    // This is the exact regression the function's own comment describes:
    // a naive one-backslash-at-a-time regex would mangle a correct "\\log"
    // into "\\\\log" by re-examining the second backslash as if it were its
    // own dangling one.
    expect(fixInvalidJsonEscapes('"\\\\log"')).toBe('"\\\\log"');
  });

  it("handles multiple invalid escapes in the same string independently", () => {
    expect(fixInvalidJsonEscapes('"\\Sigma \\times \\nabla"')).toBe('"\\\\Sigma \\\\times \\\\nabla"');
  });

  // \t/\n/\r/\b/\f are each simultaneously (a) a valid single-char JSON
  // escape AND (b) the first letter of extremely common LaTeX macros
  // (\times, \to, \tan, \nabla, \newcommand, \begin, \bar, \frac, \forall,
  // \rightarrow). A bare regex can't tell these apart from the character
  // alone — but a real intentional tab/newline/etc. is never followed by
  // more letters continuing a word (this content is either LaTeX or plain
  // description text, never literal control characters mid-word — see
  // validateFormula's own rejection of raw control chars for why). So: a
  // JSON-valid single-char escape immediately followed by another letter is
  // treated as an under-escaped macro and doubled instead of trusted.
  it("treats \\t/\\n/\\r/\\b/\\f as an under-escaped LaTeX macro when followed by another letter", () => {
    expect(fixInvalidJsonEscapes('"\\times"')).toBe('"\\\\times"'); // \t + "imes" looks like tab, is actually \times
    expect(fixInvalidJsonEscapes('"\\to"')).toBe('"\\\\to"'); // \t + "o"
    expect(fixInvalidJsonEscapes('"\\nabla"')).toBe('"\\\\nabla"'); // \n + "abla"
    expect(fixInvalidJsonEscapes('"\\frac{a}{b}"')).toBe('"\\\\frac{a}{b}"'); // \f + "rac"
    expect(fixInvalidJsonEscapes('"\\begin{matrix}"')).toBe('"\\\\begin{matrix}"'); // \b + "egin"
  });

  it("still treats \\t/\\n/\\r/\\b/\\f as a genuine escape when NOT followed by a letter", () => {
    // Not immediately followed by more letters (a digit, punctuation, or
    // end-of-string) reads as an intentional control-character escape, not
    // a truncated macro name — left untouched.
    expect(fixInvalidJsonEscapes('"a\\t3"')).toBe('"a\\t3"');
    expect(fixInvalidJsonEscapes('"end\\n"')).toBe('"end\\n"');
  });

  it("handles a mix of valid and invalid escapes without cross-contamination", () => {
    // \S (invalid, no following-letter ambiguity) must double; a genuine
    // \n not followed by a letter must stay untouched.
    expect(fixInvalidJsonEscapes('"line1\\n\\Sigma"')).toBe('"line1\\n\\\\Sigma"');
  });

  // Regression coverage for a real production bug: a genuine \n paragraph
  // break is routinely followed by the capital letter starting the next
  // sentence, and a genuine \n before a code line is routinely followed by
  // a lowercase identifier — both were misidentified as an under-escaped
  // LaTeX macro by the old "any following letter" heuristic and doubled,
  // which JSON.parse then decoded into the literal two-character text "\n"
  // showing up verbatim in rendered output (reported by a real user:
  // garbled prose, a paragraph swallowed into one giant uppercase heading,
  // mangled C code, a broken Mermaid block).
  it("leaves a genuine \\n untouched when followed by a capital letter starting a new sentence", () => {
    expect(fixInvalidJsonEscapes('"A graph has vertices.\\nDirected edges connect them."')).toBe(
      '"A graph has vertices.\\nDirected edges connect them."'
    );
  });

  it("leaves a genuine \\n untouched when followed by a lowercase code identifier", () => {
    expect(fixInvalidJsonEscapes('"void f(void *p) {\\npthread_mutex_lock(&m);\\n}"')).toBe(
      '"void f(void *p) {\\npthread_mutex_lock(&m);\\n}"'
    );
  });

  it("leaves a genuine \\n untouched before a markdown heading or mermaid keyword", () => {
    expect(fixInvalidJsonEscapes('"```mermaid\\ngraph TD\\nA-->B\\n```"')).toBe('"```mermaid\\ngraph TD\\nA-->B\\n```"');
  });

  it("still doubles \\nabla/\\times/\\to even when adjacent to ordinary sentence text", () => {
    expect(fixInvalidJsonEscapes('"Apply \\nabla to get the gradient."')).toBe('"Apply \\\\nabla to get the gradient."');
  });
});

describe("extractJsonSubstring", () => {
  it("returns the object as-is when the whole string is already a clean JSON object", () => {
    expect(extractJsonSubstring('{"a":1}')).toBe('{"a":1}');
  });

  it("strips a fence that wraps the entire response", () => {
    expect(extractJsonSubstring('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(extractJsonSubstring('```\n{"a":1}\n```')).toBe('{"a":1}');
  });

  it("does NOT misfire on a ```mermaid fence embedded as string content inside the JSON", () => {
    // This is the exact bug the function's own comment warns about: an
    // unanchored fence search would match the first ```mermaid...``` pair
    // nested inside a string value and discard the real outer JSON.
    const withEmbeddedFence = '{"diagrams_or_tables_explained":["```mermaid\\ngraph TD\\nA-->B\\n```"],"other":"field"}';
    const result = extractJsonSubstring(withEmbeddedFence);
    expect(result).toBe(withEmbeddedFence);
  });

  it("extracts a balanced JSON object out of surrounding prose", () => {
    const withProse = 'Here is the study package:\n{"a":1,"b":2}\nHope this helps!';
    expect(extractJsonSubstring(withProse)).toBe('{"a":1,"b":2}');
  });

  it("does not miscount braces inside a quoted string value", () => {
    const withBracesInString = '{"code":"function() { return {}; }","done":true}';
    expect(extractJsonSubstring(withBracesInString)).toBe(withBracesInString);
  });

  it("does not miscount an escaped quote inside a string as ending the string", () => {
    const withEscapedQuote = '{"text":"she said \\"hi\\"","n":1}';
    expect(extractJsonSubstring(withEscapedQuote)).toBe(withEscapedQuote);
  });

  it("returns everything from the opening brace onward for a truncated/unbalanced response", () => {
    const truncated = '{"a":1,"b":[1,2,3';
    expect(extractJsonSubstring(truncated)).toBe(truncated);
  });

  it("returns the trimmed candidate when there is no opening brace at all", () => {
    expect(extractJsonSubstring("  not json at all  ")).toBe("not json at all");
  });
});

describe("extractJson (end-to-end)", () => {
  it("parses already-valid JSON without invoking the repair fallback", () => {
    expect(extractJson('{"a":1,"b":"two"}')).toEqual({ a: 1, b: "two" });
  });

  it("repairs an under-escaped LaTeX backslash and still parses correctly", () => {
    const raw = '{"formula":"\\delta: Q \\times \\Sigma \\to Q"}';
    const result = extractJson(raw);
    expect(result.formula).toBe("\\delta: Q \\times \\Sigma \\to Q");
  });

  it("strips an emoji from a parsed field via the outputFormatter wiring", () => {
    const raw = '{"title":"Great job! \\ud83c\\udf89 Keep going."}';
    const result = extractJson(raw);
    expect(result.title).toBe("Great job! Keep going.");
  });

  it("does not corrupt \\times/\\to into a tab character + truncated word (the bug this pipeline exists to prevent)", () => {
    // Before the letter-lookahead fix, \times and \to (both starting with
    // the JSON-valid \t escape) survived fixInvalidJsonEscapes unchanged as
    // single-backslash sequences, and JSON.parse then silently consumed
    // "\t" as a real tab character, corrupting "\times" into a literal TAB
    // followed by "imes" — exactly the corruption validateFormula's own
    // comment describes and rejects downstream. This asserts it never
    // reaches that stage at all.
    const raw = '{"formula":"\\times \\to \\nabla"}';
    const result = extractJson(raw);
    expect(result.formula).toBe("\\times \\to \\nabla");
    expect(result.formula).not.toContain("\t");
  });

  it("repairs a trailing comma via the jsonrepair fallback", () => {
    const withTrailingComma = '{"a":1,"b":2,}';
    expect(extractJson(withTrailingComma)).toEqual({ a: 1, b: 2 });
  });

  it("strips a full-response code fence before parsing", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it("throws a descriptive error for an empty response", () => {
    expect(() => extractJson("")).toThrow("The AI returned an empty response.");
    expect(() => extractJson(null)).toThrow("The AI returned an empty response.");
  });

  it("throws a descriptive error for genuinely unrecoverable garbage", () => {
    // Prose with no braces at all is actually NOT a good adversarial case
    // here — jsonrepair is lenient enough to wrap bare comma-separated text
    // into a JSON array. A run of unbalanced open braces with nothing
    // resembling key/value structure is something even jsonrepair can't fix.
    expect(() => extractJson("{{{{{{{{")).toThrow(/did not return valid JSON/);
  });
});
