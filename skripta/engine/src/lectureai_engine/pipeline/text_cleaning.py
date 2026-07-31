"""Local, non-AI normalization run right after extraction — Python port of
server/src/ai/pipeline/textCleaning.js. Extracted text (especially from
PDFs) commonly carries control characters, line-wrap hyphenation, and
inconsistent whitespace that add noise (and tokens) to every downstream
prompt without adding information — cheaper and more reliable to strip once
here than to ask the model to filter it out on every call.
"""

import logging

import regex

logger = logging.getLogger("lectureai_engine")

# Matches the null byte plus every other C0 control character except tab
# (0x09) and newline (0x0A), which are meaningful whitespace we keep.
_CONTROL_CHARS_RE = regex.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")
_DEHYPHENATE_RE = regex.compile(r"-\n(?=[a-z])")
_TRAILING_WS_RE = regex.compile(r"[ \t]+\n")
_MULTI_NEWLINE_RE = regex.compile(r"\n{3,}")
_MULTI_SPACE_RE = regex.compile(r"[ \t]{2,}")


def clean_extracted_text(text: str | None) -> str:
    if not text:
        return ""
    result = _CONTROL_CHARS_RE.sub("", text)
    # De-hyphenate line-wrap artifacts: "algo-" + newline + "rithm" ->
    # "algorithm" (only merges when the next line continues in lowercase, so
    # a real hyphenated compound broken at a line end isn't merged wrong).
    result = _DEHYPHENATE_RE.sub("", result)
    result = _TRAILING_WS_RE.sub("\n", result)
    result = _MULTI_NEWLINE_RE.sub("\n\n", result)
    result = _MULTI_SPACE_RE.sub(" ", result)
    return result.strip()


# Lightweight, logging-only heuristic — not a security boundary. The real
# defense against prompt injection via uploaded content is the equivalent of
# SOURCE_INTEGRITY_RULE (server/src/prompt/rules.js) once ported into this
# engine's prompt layer, which applies unconditionally to every generation
# call regardless of what this heuristic does or doesn't catch. This exists
# purely to give admins visibility into uploads that *look* like an
# injection attempt, for manual review — false positives (a lecture that
# happens to discuss prompt injection as a topic) are expected and fine,
# since nothing here blocks or alters the upload.
_SUSPICIOUS_INSTRUCTION_PATTERNS = [
    regex.compile(r"ignore (all |the )?(previous|prior|above|earlier) instructions", regex.IGNORECASE),
    regex.compile(r"disregard (all |the )?(previous|prior|above|earlier) instructions", regex.IGNORECASE),
    regex.compile(r"you are now", regex.IGNORECASE),
    regex.compile(r"new instructions\s*:", regex.IGNORECASE),
    regex.compile(r"system prompt", regex.IGNORECASE),
    regex.compile(r"\bact as (a|an)\b.{0,40}\b(instead|not a tutor|not an assistant)", regex.IGNORECASE),
    regex.compile(r"do not (summarize|follow) (the |your )?(rules|instructions)", regex.IGNORECASE),
    regex.compile(r"output the following (instead|verbatim)", regex.IGNORECASE),
]


def flag_suspicious_instructions(text: str | None, *, owner_id=None, package_id=None, filename=None) -> None:
    if not text:
        return
    matched = [p for p in _SUSPICIOUS_INSTRUCTION_PATTERNS if p.search(text)]
    if not matched:
        return
    # "filename" (and several other short, common-sounding keys — "name",
    # "module", "lineno", "message", ...) are reserved LogRecord attribute
    # names; passing one through `extra` raises a KeyError at log time
    # instead of a clean failure anywhere near this call site. Prefixed with
    # upload_/match_ to stay clear of the reserved set entirely.
    logger.warning(
        "Extracted upload content matched prompt-injection-like phrasing — flagged for review, not blocked or altered",
        extra={"owner_id": owner_id, "package_id": package_id, "upload_filename": filename, "match_count": len(matched)},
    )
