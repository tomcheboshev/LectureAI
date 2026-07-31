"""Stage 3 orchestration — the ONLY AI-touching stage in the whole
pipeline. Per the redesign brief: AI improves already-assembled study
notes, it does not author them. enhance_chapter_prose() is the one call
per chapter; the job orchestrator (not this module) runs these in parallel
across a document's chapters, enabling independent retry and incremental
streaming per chapter instead of one all-or-nothing package-wide call.
"""

from ..pipeline.json_repair_pipeline import JsonExtractionError, extract_json
from ..pipeline.package_validator import PackageValidationError, validate_sections
from ..pipeline.structure import Chapter
from ..pipeline.study_notes import extract_prose_texts, with_enhanced_prose
from .gemini_provider import GeminiProvider
from .prompt import ASSESSMENT_SYSTEM_PROMPT, ENHANCEMENT_SYSTEM_PROMPT, build_assessment_user_message, build_enhancement_user_message

DEFAULT_ASSESSMENT_COUNTS = {"quiz": 5, "flashcards": 5, "practice": 5, "trueFalse": 5}


class StudyNotesEnhancementError(Exception):
    pass


class AssessmentGenerationError(Exception):
    pass


async def enhance_chapter_prose(chapter: Chapter, *, provider: GeminiProvider, max_tokens: int = 2500, timeout_s: float = 60) -> Chapter:
    """Returns a NEW Chapter (the input is never mutated) with its prose
    enhanced by AI. Code/table/list/equation blocks are never sent to the
    model at all — see study_notes.py's extract_prose_texts — so they
    cannot be rewritten even if the model ignores its instructions,
    a deterministic guarantee rather than a prompt-level hope. Raises
    StudyNotesEnhancementError on any failure (parse error, wrong paragraph
    count); the caller (jobs/pipeline.py) decides whether to fall back to
    the unenhanced, deterministically-built chapter rather than lose it."""
    paragraphs = extract_prose_texts(chapter)
    if not paragraphs:
        return chapter  # nothing to enhance (e.g. a chapter that's all code/tables) — no AI call needed at all

    response = await provider.chat_complete(
        system=ENHANCEMENT_SYSTEM_PROMPT,
        user_text=build_enhancement_user_message(paragraphs),
        max_tokens=max_tokens,
        timeout_s=timeout_s,
        json_mode=True,
        label=f"enhance chapter '{chapter.title}'",
    )

    try:
        data = extract_json(response.text)
    except JsonExtractionError as err:
        raise StudyNotesEnhancementError(f"Chapter '{chapter.title}': {err}") from err

    enhanced = data.get("paragraphs")
    if not isinstance(enhanced, list):
        raise StudyNotesEnhancementError(f"Chapter '{chapter.title}': response missing a 'paragraphs' array")

    try:
        return with_enhanced_prose(chapter, enhanced)
    except ValueError as err:
        raise StudyNotesEnhancementError(f"Chapter '{chapter.title}': {err}") from err


# ---------------------------------------------------------------------------
# Assessment generation — NOT part of the Phase 1 default job flow (see
# jobs/pipeline.py and prompt.py's own header comment). Kept implemented
# and tested for the later phase the redesign brief defers it to.
# ---------------------------------------------------------------------------


async def generate_assessment(
    chapter_explanations: list[dict],
    *,
    provider: GeminiProvider,
    counts: dict | None = None,
    max_tokens: int = 3000,
    timeout_s: float = 90,
) -> dict:
    """Derives quiz/flashcards/practice_tasks/true_false_questions from
    already-generated chapter explanations (never raw text) — one call for
    the whole document. Reuses package_validator.validate_sections'
    scope="assessment" path (the exact same soft-validation/repair logic
    the Node app's packageValidator.js proved out) rather than
    re-implementing count-range/item-repair checks here."""
    counts = counts or DEFAULT_ASSESSMENT_COUNTS
    response = await provider.chat_complete(
        system=ASSESSMENT_SYSTEM_PROMPT,
        user_text=build_assessment_user_message(chapter_explanations, counts),
        max_tokens=max_tokens,
        timeout_s=timeout_s,
        json_mode=True,
        label="generate assessment",
    )

    try:
        data = extract_json(response.text)
    except JsonExtractionError as err:
        raise AssessmentGenerationError(str(err)) from err

    try:
        result = validate_sections(data, counts, scope="assessment")
    except PackageValidationError as err:
        raise AssessmentGenerationError(str(err)) from err

    pkg = result["pkg"]
    return {
        "quiz": pkg.get("quiz", []),
        "flashcards": pkg.get("flashcards", []),
        "practice_tasks": pkg.get("practice_tasks", []),
        "true_false_questions": pkg.get("true_false_questions", []),
        "sections": result["sections"],
    }
