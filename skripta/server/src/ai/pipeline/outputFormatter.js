// Deterministic post-processing on already-parsed AI output — the code-level
// backstop for formatting rules the prompt only ASKS for (see
// docs/superpowers/specs/2026-07-30-deterministic-output-formatter-design.md).
// Deliberately narrow: emoji removal + two safe Markdown normalizations, not
// a content-level "quality" rewrite. Every transform is fence-aware so code
// blocks, ASCII diagrams, and Mermaid syntax are never touched.

// Built from numeric code points, not literal invisible characters, so the
// source stays reviewable/diffable instead of hiding zero-width codepoints
// inline where an editor or diff viewer could silently corrupt them.
const ZERO_WIDTH_JOINER = String.fromCodePoint(0x200d); // joins multi-part emoji (e.g. family/profession combos)
const VARIATION_SELECTOR_16 = String.fromCodePoint(0xfe0f); // forces emoji (vs. text) presentation
const COMBINING_ENCLOSING_KEYCAP = String.fromCodePoint(0x20e3); // the "keycap" in digit-in-a-box emoji

// Extended_Pictographic covers essentially the full emoji repertoire without
// a hand-maintained range list going stale; Emoji_Modifier catches skin-tone
// modifiers (their own Unicode property, not Extended_Pictographic itself).
// ZWJ/variation-selector-16 are included in the main class so no orphaned
// joiner/modifier survives after the visible glyphs are removed. Digit-in-
// a-box "keycap" emoji are matched as a separate alternative — they're an
// ordinary digit/#/* PLUS a combining keycap mark, so the bare base
// character must never be stripped on its own (that would eat every plain
// digit in the text) outside this specific sequence.
const EMOJI_RE = new RegExp(
  `[0-9#*]${VARIATION_SELECTOR_16}?${COMBINING_ENCLOSING_KEYCAP}|[\\p{Extended_Pictographic}\\p{Emoji_Modifier}${ZERO_WIDTH_JOINER}${VARIATION_SELECTOR_16}]`,
  "gu"
);

// Captures fenced code blocks so callers can skip them — code indentation,
// ASCII diagrams, and Mermaid syntax are semantically significant whitespace
// that must never be touched by a formatting pass meant for prose.
const CODE_FENCE_RE = /(```[\s\S]*?```)/g;

function applyOutsideCodeFences(text, transform) {
  return text
    .split(CODE_FENCE_RE)
    .map((part, i) => (i % 2 === 1 ? part : transform(part)))
    .join("");
}

// Removes emoji everywhere (including inside code fences — an emoji has no
// legitimate reason to exist in generated code either), then collapses the
// stray double space an inline emoji removal can leave behind — but only
// outside code fences, since that "extra whitespace" is exactly what
// indentation inside a fence actually is.
export function stripEmojis(text) {
  const withoutEmoji = text.replace(EMOJI_RE, "");
  return applyOutsideCodeFences(withoutEmoji, (part) => part.replace(/[ \t]{2,}/g, " ")).trim();
}

// Two narrow, safe transforms, both skipped inside fenced code blocks:
// downgrade #### -###### headings to ### (enforcing MARKDOWN_RULES's "no
// headings deeper than ###" at the code level), and collapse 3+ consecutive
// newlines to one blank line.
export function normalizeMarkdown(text) {
  return applyOutsideCodeFences(text, (part) => part.replace(/^#{4,6}(?=\s)/gm, "###").replace(/\n{3,}/g, "\n\n"));
}

// Recursively walks a parsed AI response (arbitrary nested object/array
// shape — every StudyPackage section is Schema.Types.Mixed) and applies both
// transforms to every string leaf. Non-string leaves pass through unchanged.
// Pure — never mutates the input, so callers can't accidentally rely on
// aliasing.
export function formatAiContent(value) {
  if (typeof value === "string") return normalizeMarkdown(stripEmojis(value));
  if (Array.isArray(value)) return value.map(formatAiContent);
  if (value && typeof value === "object") {
    const result = {};
    for (const [key, v] of Object.entries(value)) result[key] = formatAiContent(v);
    return result;
  }
  return value;
}
