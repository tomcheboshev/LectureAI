"""Section-level and item-level repair/validation helpers — Python port of
server/src/ai/pipeline/sectionValidators.js. Shared by the full-package
validator and single-section regeneration, so there's one set of rules used
everywhere a section can be checked, instead of the same checks
hand-duplicated per call site.
"""

import math

import regex


def is_non_empty_string(v) -> bool:
    return isinstance(v, str) and len(v.strip()) > 0


def _round_half_up(x: float) -> int:
    """Python's builtin round() uses banker's rounding (round-half-to-even:
    round(2.5) == 2), but the ported JS source uses Math.round(), which
    always rounds .5 up (Math.round(2.5) === 3) — a real, silent divergence
    for exactly the common default target of 5 (5*0.5 == 2.5). Only
    non-negative inputs are ever passed here (counts/targets), so a plain
    floor(x + 0.5) is a correct, minimal JS-compatible replacement."""
    return math.floor(x + 0.5)


def within_range(actual: int, target: int) -> bool:
    """Content counts (quiz, flashcards, ...) scale with material size, so
    we can't check for one exact number. Instead check the count is within a
    generous range around the target — this still catches a genuinely
    broken response (empty array, wildly off) without failing over the
    model producing 7 questions instead of the suggested 6."""
    minimum = max(2, _round_half_up(target * 0.5))
    maximum = _round_half_up(target * 1.6) + 3
    return minimum <= actual <= maximum


# Maps each count-scaled section to its key in the suggested-counts result.
SCALED_SECTIONS = {
    "quiz": "quiz",
    "flashcards": "flashcards",
    "practice_tasks": "practice",
    "true_false_questions": "trueFalse",
}


def repair_items(items, fields_required=None, repair=None):
    """Repairs/prunes a list of items rather than failing the whole section
    over one malformed entry. Returns (items, warnings). `repair`, if given,
    is called as repair(item, warnings, index) — matching every repair
    function's shared signature in this module, even the ones that only use
    `item`, so repair_items can call any of them uniformly."""
    fields_required = fields_required or []
    warnings = []
    kept = []
    for i, item in enumerate(items or []):
        repaired = repair(item, warnings, i) if repair else item
        if not repaired:
            warnings.append(f"Item {i} dropped: failed validation.")
            continue
        missing = [f for f in fields_required if not is_non_empty_string(repaired.get(f))]
        if missing:
            warnings.append(f"Item {i} dropped: missing/empty field(s) {', '.join(missing)}.")
            continue
        kept.append(repaired)
    return kept, warnings


def repair_quiz_item(item, warnings, i):
    """A quiz item is useless to the frontend unless correctAnswer matches
    one of the options verbatim. The model sometimes paraphrases it
    slightly — repair via a case/whitespace-insensitive match before giving
    up on the item."""
    options = item.get("options") if isinstance(item, dict) else None
    if not isinstance(options, list) or len(options) < 2 or not is_non_empty_string(item.get("question")):
        return None
    correct_answer = item.get("correctAnswer")
    if correct_answer in options:
        return item

    def norm(s):
        return str(s if s is not None else "").strip().lower()

    match = next((o for o in options if norm(o) == norm(correct_answer)), None)
    if match is not None:
        warnings.append(f"Quiz item {i}: correctAnswer repaired to match option text exactly.")
        return {**item, "correctAnswer": match}
    warnings.append(f'Quiz item {i}: correctAnswer "{correct_answer}" matches no option — dropped.')
    return None


def repair_true_false_item(item, warnings, i):
    if not isinstance(item, dict) or not is_non_empty_string(item.get("statement")):
        return None
    answer = item.get("answer")
    if not isinstance(answer, bool):
        answer = str(answer).strip().lower() == "true"
    return {**item, "answer": answer}


def sanitize_chapter_images(images, valid_ids, warnings):
    """The model can only legitimately reference an image id we actually
    sent it — anything else is either a hallucinated id or a stale one,
    and letting it through would mean the frontend renders a broken/missing
    image."""
    if not isinstance(images, list) or len(images) == 0:
        return []
    kept = [
        img
        for img in images
        if isinstance(img, dict)
        and is_non_empty_string(img.get("id"))
        and img["id"] in valid_ids
        and is_non_empty_string(img.get("caption"))
        and is_non_empty_string(img.get("explanation"))
    ]
    if len(kept) != len(images):
        warnings.append(f"summary chapter images: {len(images) - len(kept)} invalid/hallucinated reference(s) dropped.")
    return kept


_CONTROL_CHAR_RE = regex.compile(r"[\t\n\r\b\f]")
_TRAILING_BACKSLASH_RE = regex.compile(r"\\$")


def validate_formula(formula) -> bool:
    """Regex-based local sanity check for one formula's LaTeX source string
    — catches the cheap, purely structural ways generated LaTeX breaks KaTeX
    rendering (unbalanced braces, a trailing dangling backslash, a stray
    literal '$') without needing a KaTeX dependency. Structural, not a full
    LaTeX grammar validator."""
    if not is_non_empty_string(formula):
        return False

    # A real control character has no legitimate place in a formula string.
    # Its most likely cause is upstream JSON-escape repair: an under-escaped
    # LaTeX macro (\times, \nabla, \frac, \rightarrow, \begin) gets its
    # leading letter silently consumed as a control-character escape by the
    # JSON parser — no parse error, just quietly broken LaTeX. Rejecting any
    # formula containing one catches that corruption before it reaches KaTeX.
    if _CONTROL_CHAR_RE.search(formula):
        return False

    depth = 0
    i = 0
    while i < len(formula):
        ch = formula[i]
        if ch == "\\":
            i += 2  # skip the escaped character, whatever it is
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth < 0:
                return False
        i += 1
    if depth != 0:
        return False
    if _TRAILING_BACKSLASH_RE.search(formula):
        return False
    if "$" in formula:
        return False

    return True


def sanitize_chapter_formulas(formulas, warnings):
    """Drops any formula entry whose LaTeX fails validate_formula — one
    malformed formula shouldn't cost the whole chapter, the same principle
    sanitize_chapter_images applies to image references."""
    if not isinstance(formulas, list) or len(formulas) == 0:
        return []
    kept = [f for f in formulas if isinstance(f, dict) and validate_formula(f.get("formula"))]
    dropped = len(formulas) - len(kept)
    if dropped > 0:
        warnings.append(f"chapter formulas: {dropped} entr{'y' if dropped == 1 else 'ies'} with malformed LaTeX dropped.")
    return kept
