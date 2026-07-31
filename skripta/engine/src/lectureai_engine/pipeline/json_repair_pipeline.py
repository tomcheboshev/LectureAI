"""JSON validator + fallback parser stage — Python port of
server/src/ai/pipeline/jsonRepair.js. Turns whatever text the provider
returned into a real Python object, tolerating the ways a model's "JSON" can
still be malformed even in JSON mode (raw newlines inside strings, unescaped
LaTeX backslashes, a stray fence or trailing character, a response cut off
mid-stream). Every successfully parsed object is also run through
output_formatter.format_ai_content() before being returned, so every caller
gets the deterministic emoji/markdown backstop automatically.
"""

import json

import regex
from json_repair import repair_json

from .output_formatter import format_ai_content


class JsonExtractionError(Exception):
    """Raised when the AI's response can't be turned into usable JSON even
    after every repair strategy this module knows about."""


# LaTeX (requested in prompts for formulas/math) is full of single
# backslashes — \delta, \times, \Sigma — which are invalid inside a JSON
# string unless doubled, and the model doesn't always escape them correctly.
# The repair library fixes most malformed-JSON issues but *drops*
# unrecognized escapes like "\S" rather than preserving them, which would
# silently mangle LaTeX commands — so any invalid backslash escape is
# doubled here first (preserving the backslash), then handed to the repair
# library for everything else.
#
# Matching each *complete* valid escape sequence as one atomic unit first
# (so the regex engine's match cursor jumps past both characters instead of
# re-visiting the second one) avoids re-doubling the second half of an
# already-correct "\\log" pair. \t/\n/\r/\b/\f are each simultaneously (a) a
# valid single-char JSON escape AND (b) the first letter of extremely common
# LaTeX macros (\times, \to, \tan, \nabla, \begin, \frac, \forall,
# \rightarrow) — a genuine, intentional control-character escape is never
# immediately followed by another letter continuing a word, so that's the
# signal used to tell the two apart: \[bfnrt] followed by another letter is
# treated as an under-escaped macro and doubled; not followed by a letter is
# trusted as a real intentional escape and left alone.
_VALID_ESCAPE_OR_BACKSLASH_RE = regex.compile(r'\\(?:["\\/]|u[0-9a-fA-F]{4}|[bfnrt](?![a-zA-Z]))|\\')


def fix_invalid_json_escapes(text: str) -> str:
    def replace(match: regex.Match) -> str:
        matched = match.group(0)
        return matched if len(matched) > 1 else "\\\\"

    return _VALID_ESCAPE_OR_BACKSLASH_RE.sub(replace, text)


# Anchored to the START and END of the whole response — NOT a bare fence
# search. The prompt asks the model to embed literal ```mermaid ... ```
# fenced code blocks as *string content*, and an unanchored regex matches
# that first embedded fence pair instead of an actual outer wrapper. Only
# strip a fence when it wraps the whole thing.
_FENCE_WRAP_RE = regex.compile(r"^```(?:json)?\s*\n?(.*?)\n?```$", regex.DOTALL)


def extract_json_substring(text: str) -> str:
    """Even in JSON mode, keep this extraction pass as a safety net — a
    truncated response can still arrive wrapped in a fence or with a stray
    trailing character. Tracks string/escape state so a "{" or "}" inside a
    quoted string value doesn't miscount brace depth."""
    fence_match = _FENCE_WRAP_RE.match(text)
    candidate = fence_match.group(1) if fence_match else text

    start = candidate.find("{")
    if start == -1:
        return candidate.strip()

    depth = 0
    in_string = False
    escape_next = False
    for i in range(start, len(candidate)):
        ch = candidate[i]
        if escape_next:
            escape_next = False
            continue
        if ch == "\\":
            escape_next = True
            continue
        if ch == '"':
            in_string = not in_string
            continue
        if in_string:
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return candidate[start : i + 1]
    # Unbalanced — most likely a truncated response. Return everything from
    # the opening brace onward and let the repair library close it.
    return candidate[start:]


def extract_json(text: str | None) -> dict:
    if not text:
        raise JsonExtractionError("The AI returned an empty response.")

    json_substring = extract_json_substring(text.strip())
    cleaned = fix_invalid_json_escapes(json_substring)

    # Try the plain, un-repaired text first — the repair library is a safety
    # net for genuinely malformed JSON, not something that should run
    # unconditionally on every response.
    try:
        parsed = json.loads(cleaned)
        return format_ai_content(parsed)
    except json.JSONDecodeError:
        pass

    try:
        parsed = repair_json(cleaned, return_objects=True)
        if not isinstance(parsed, dict):
            raise JsonExtractionError("The AI did not return valid JSON: repaired result is not an object.")
        return format_ai_content(parsed)
    except JsonExtractionError:
        raise
    except Exception as err:
        raise JsonExtractionError(f"The AI did not return valid JSON: {err}") from err
