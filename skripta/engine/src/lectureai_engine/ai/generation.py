"""Stage 3 orchestration — the ONLY AI-touching stage in the whole
pipeline. Takes one Chapter from Stage 2's structural parse, asks the model
to explain it, and returns a validated result. One call per chapter — the
job orchestrator (not this module) is what runs these in parallel across a
document's chapters, enabling independent retry and incremental streaming
per chapter instead of one all-or-nothing package-wide call.
"""

from ..pipeline.json_repair_pipeline import JsonExtractionError, extract_json
from ..pipeline.structure import Chapter
from .gemini_provider import GeminiProvider
from .prompt import CHAPTER_EXPLANATION_SYSTEM_PROMPT, build_chapter_user_message

REQUIRED_FIELDS = ["title", "explanation", "key_points"]


class ChapterExplanationError(Exception):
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
