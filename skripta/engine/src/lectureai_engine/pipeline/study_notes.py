"""Deterministic Study Notes builder — Step 7 of the redesigned pipeline.
Assembles each chapter's already-detected blocks (Stage 2, structure.py)
into clean Markdown, with ZERO AI involvement. This is the textual
foundation Stage 3's AI enhancement pass edits — the AI never authors
content from scratch, it only clarifies what this module already built.
"""

from pydantic import BaseModel

from .structure import Block, Chapter, Section, StructuredDocument


class ChapterStudyNotes(BaseModel):
    title: str
    markdown: str


def render_block_markdown(block: Block) -> str:
    if block.type == "code":
        language = block.language or ""
        return f"```{language}\n{block.text}\n```"
    if block.type == "heading":
        # Never actually present inside a Section.blocks list (build_chapters
        # consumes heading blocks into chapter/section titles instead), but
        # handled defensively rather than silently dropped if that ever changes.
        level = "#" * min(max(block.level or 2, 1), 6)
        return f"{level} {block.text}"
    # table/list/equation blocks are already valid Markdown/LaTeX text as
    # detected by Stage 2 (pipe-table syntax, list syntax, $$...$$) — and
    # prose is just prose. Never rewritten here, only carried through.
    return block.text


def render_section_markdown(section: Section) -> str:
    parts = [f"### {section.title}"] if section.title else []
    parts.extend(render_block_markdown(b) for b in section.blocks)
    return "\n\n".join(parts)


def render_chapter_markdown(chapter: Chapter) -> str:
    parts = [f"## {chapter.title}"]
    parts.extend(md for s in chapter.sections if (md := render_section_markdown(s)))
    return "\n\n".join(parts)


def build_study_notes(document: StructuredDocument) -> list[ChapterStudyNotes]:
    return [ChapterStudyNotes(title=chapter.title, markdown=render_chapter_markdown(chapter)) for chapter in document.chapters]


def extract_prose_texts(chapter: Chapter) -> list[str]:
    """Every prose block's text, in document order, flattened across
    sections — the ONLY part of a chapter Stage 3's AI enhancement pass
    ever sees. Code/table/list/equation blocks are never included here and
    therefore never sent to the model at all."""
    return [block.text for section in chapter.sections for block in section.blocks if block.type == "prose"]


def with_enhanced_prose(chapter: Chapter, enhanced_paragraphs: list[str]) -> Chapter:
    """Returns a NEW Chapter (never mutates the input) with every prose
    block's text replaced by the corresponding entry in
    enhanced_paragraphs, in the same order extract_prose_texts produced
    them — every non-prose block is copied through completely unchanged.
    Raises ValueError if the count doesn't match what this chapter actually
    has, so a caller can detect a malformed AI response before applying it
    rather than silently misaligning paragraphs to the wrong blocks."""
    original_count = sum(1 for section in chapter.sections for block in section.blocks if block.type == "prose")
    if len(enhanced_paragraphs) != original_count:
        raise ValueError(f"expected {original_count} enhanced paragraph(s), got {len(enhanced_paragraphs)}")

    remaining = iter(enhanced_paragraphs)
    new_sections = []
    for section in chapter.sections:
        new_blocks = [block.model_copy(update={"text": next(remaining)}) if block.type == "prose" else block for block in section.blocks]
        new_sections.append(section.model_copy(update={"blocks": new_blocks}))
    return chapter.model_copy(update={"sections": new_sections})
