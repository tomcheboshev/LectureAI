"""Deterministic Learning Path builder — Step 9 of the redesigned pipeline.
Builds an ordered roadmap directly from Stage 2's chapter hierarchy, with
ZERO AI involvement — no re-analysis of the source document, no separate AI
call. Sequential prerequisites (chapter N depends on chapter N-1) is the
simplest honest dependency model available without real prerequisite
detection; difficulty/XP are deterministic heuristics off content volume
and the presence of code/equations, not a judgment call an AI would need
to make.
"""

from pydantic import BaseModel

from .structure import Chapter, StructuredDocument

_DIFFICULTY_HARD_BLOCK_THRESHOLD = 8
_DIFFICULTY_MEDIUM_BLOCK_THRESHOLD = 4
_XP_BASE = 10
_XP_PER_BLOCK = 5


class LearningPathNode(BaseModel):
    title: str
    order: int
    prerequisite: str | None
    difficulty: str  # "easy" | "medium" | "hard"
    xp: int


def _block_count(chapter: Chapter) -> int:
    return sum(len(section.blocks) for section in chapter.sections)


def _has_technical_content(chapter: Chapter) -> bool:
    return any(block.type in ("code", "equation") for section in chapter.sections for block in section.blocks)


def estimate_difficulty(chapter: Chapter) -> str:
    if _block_count(chapter) >= _DIFFICULTY_HARD_BLOCK_THRESHOLD or _has_technical_content(chapter):
        return "hard"
    if _block_count(chapter) >= _DIFFICULTY_MEDIUM_BLOCK_THRESHOLD:
        return "medium"
    return "easy"


def estimate_xp(chapter: Chapter) -> int:
    return _XP_BASE + _block_count(chapter) * _XP_PER_BLOCK


def build_learning_path(document: StructuredDocument) -> list[LearningPathNode]:
    nodes = []
    previous_title = None
    for order, chapter in enumerate(document.chapters):
        nodes.append(
            LearningPathNode(
                title=chapter.title,
                order=order,
                prerequisite=previous_title,
                difficulty=estimate_difficulty(chapter),
                xp=estimate_xp(chapter),
            )
        )
        previous_title = chapter.title
    return nodes
