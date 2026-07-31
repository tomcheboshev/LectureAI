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
