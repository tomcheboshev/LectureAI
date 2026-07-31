"""Deterministic post-processing on already-parsed AI output — Python port of
server/src/ai/pipeline/outputFormatter.js (see
docs/superpowers/specs/2026-07-30-deterministic-output-formatter-design.md).
Deliberately narrow: emoji removal + two safe Markdown normalizations, not a
content-level "quality" rewrite. Every transform is fence-aware so code
blocks, ASCII diagrams, and Mermaid syntax are never touched. Uses the
`regex` module (not stdlib `re`) specifically for \\p{...} Unicode property
support, which `re` doesn't have.
"""

import regex

# Built from numeric code points, not literal invisible characters, so the
# source stays reviewable/diffable instead of hiding zero-width codepoints
# inline where an editor or diff viewer could silently corrupt them.
_ZERO_WIDTH_JOINER = "‍"  # joins multi-part emoji (e.g. family/profession combos)
_VARIATION_SELECTOR_16 = "️"  # forces emoji (vs. text) presentation
_COMBINING_ENCLOSING_KEYCAP = "⃣"  # the "keycap" in digit-in-a-box emoji

# Extended_Pictographic covers essentially the full emoji repertoire without
# a hand-maintained range list going stale; Emoji_Modifier catches skin-tone
# modifiers (their own Unicode property, not Extended_Pictographic itself).
# ZWJ/variation-selector-16 are included in the main class so no orphaned
# joiner/modifier survives after the visible glyphs are removed. Digit-in-
# a-box "keycap" emoji are matched as a separate alternative — they're an
# ordinary digit/#/* PLUS a combining keycap mark, so the bare base
# character must never be stripped on its own (that would eat every plain
# digit in the text) outside this specific sequence.
_EMOJI_RE = regex.compile(
    rf"[0-9#*]{_VARIATION_SELECTOR_16}?{_COMBINING_ENCLOSING_KEYCAP}"
    rf"|[\p{{Extended_Pictographic}}\p{{Emoji_Modifier}}{_ZERO_WIDTH_JOINER}{_VARIATION_SELECTOR_16}]"
)

# Captures fenced code blocks so callers can skip them — code indentation,
# ASCII diagrams, and Mermaid syntax are semantically significant whitespace
# that must never be touched by a formatting pass meant for prose.
_CODE_FENCE_RE = regex.compile(r"(```[\s\S]*?```)")

_MULTI_SPACE_RE = regex.compile(r"[ \t]{2,}")
_DEEP_HEADING_RE = regex.compile(r"^#{4,6}(?=\s)", regex.MULTILINE)
_MULTI_NEWLINE_RE = regex.compile(r"\n{3,}")


def _apply_outside_code_fences(text: str, transform) -> str:
    parts = _CODE_FENCE_RE.split(text)
    return "".join(part if i % 2 == 1 else transform(part) for i, part in enumerate(parts))


def strip_emojis(text: str) -> str:
    """Removes emoji everywhere (including inside code fences — an emoji has
    no legitimate reason to exist in generated code either), then collapses
    the stray double space an inline emoji removal can leave behind — but
    only outside code fences, since that "extra whitespace" is exactly what
    indentation inside a fence actually is."""
    without_emoji = _EMOJI_RE.sub("", text)
    collapsed = _apply_outside_code_fences(without_emoji, lambda part: _MULTI_SPACE_RE.sub(" ", part))
    return collapsed.strip()


def normalize_markdown(text: str) -> str:
    """Two narrow, safe transforms, both skipped inside fenced code blocks:
    downgrade #### -###### headings to ### (enforcing MARKDOWN_RULES's "no
    headings deeper than ###" at the code level), and collapse 3+
    consecutive newlines to one blank line."""

    def transform(part: str) -> str:
        capped = _DEEP_HEADING_RE.sub("###", part)
        return _MULTI_NEWLINE_RE.sub("\n\n", capped)

    return _apply_outside_code_fences(text, transform)


def format_ai_content(value):
    """Recursively walks a parsed AI response (arbitrary nested dict/list
    shape) and applies both transforms to every string leaf. Non-string
    leaves pass through unchanged. Pure — never mutates the input."""
    if isinstance(value, str):
        return normalize_markdown(strip_emojis(value))
    if isinstance(value, list):
        return [format_ai_content(v) for v in value]
    if isinstance(value, dict):
        return {key: format_ai_content(v) for key, v in value.items()}
    return value
