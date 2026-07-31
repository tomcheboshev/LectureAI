"""Stage 3 orchestration — the ONLY AI-touching stage in the whole
pipeline. Takes one Chapter from Stage 2's structural parse, asks the model
to explain it, and returns a validated result. One call per chapter — the
job orchestrator (not this module) is what runs these in parallel across a
document's chapters, enabling independent retry and incremental streaming
per chapter instead of one all-or-nothing package-wide call.
"""

from ..pipeline.json_repair_pipeline import JsonExtractionError, extract_json
from ..pipeline.package_validator import PackageValidationError, validate_sections
from ..pipeline.structure import Chapter
from .gemini_provider import GeminiProvider
from .prompt import ASSESSMENT_SYSTEM_PROMPT, CHAPTER_EXPLANATION_SYSTEM_PROMPT, build_assessment_user_message, build_chapter_user_message

REQUIRED_FIELDS = ["title", "explanation", "key_points"]

DEFAULT_ASSESSMENT_COUNTS = {"quiz": 5, "flashcards": 5, "practice": 5, "trueFalse": 5}


class ChapterExplanationError(Exception):
    pass


class AssessmentGenerationError(Exception):
    pass


async def explain_chapter(chapter: Chapter, *, provider: GeminiProvider, max_tokens: int = 2000, timeout_s: float = 60) -> dict:
    user_text = build_chapter_user_message(chapter)
    response = await provider.chat_complete(
        system=CHAPTER_EXPLANATION_SYSTEM_PROMPT,
        user_text=user_text,
        max_tokens=max_tokens,
        timeout_s=timeout_s,
        json_mode=True,
        label=f"explain chapter '{chapter.title}'",
    )

    try:
        data = extract_json(response.text)
    except JsonExtractionError as err:
        raise ChapterExplanationError(f"Chapter '{chapter.title}': {err}") from err

    missing = [f for f in REQUIRED_FIELDS if not data.get(f)]
    if missing:
        raise ChapterExplanationError(f"Chapter '{chapter.title}': response missing field(s) {', '.join(missing)}")

    return data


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
