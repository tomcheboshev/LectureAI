"""Deterministic structural parsing — Stage 2 of the redesigned pipeline
(see docs/superpowers/specs/2026-07-31-generation-engine-redesign-architecture.md).
Detects headings, code blocks, tables, lists, and standalone display
equations from already-extracted, already-cleaned text, with ZERO AI calls.

Heading detection is markdown-syntax-based only (`#` through `######`) —
real layout-based heading detection for PDF/DOCX/PPTX (font size/style,
matching server/src/ai/pipeline/layoutExtraction.js's approach) needs
richer per-run metadata than the plain-text Stage 1 extractors currently
return, and is deliberately left as a documented follow-up rather than a
shaky guess dressed up as deterministic structure. When no markdown
headings are found at all, the whole document becomes one implicit
chapter, with each blank-line-separated paragraph as its own block —
honest, not "smart", but never silently wrong.
"""

import regex
from pydantic import BaseModel


class Block(BaseModel):
    type: str  # "heading" | "prose" | "code" | "table" | "list" | "equation"
    text: str
    level: int | None = None
    language: str | None = None


class Section(BaseModel):
    title: str | None
    blocks: list[Block]


class Chapter(BaseModel):
    title: str
    sections: list[Section]


class StructuredDocument(BaseModel):
    chapters: list[Chapter]
    keywords: list[str]


_HEADING_RE = regex.compile(r"^(#{1,6})\s+(.+)$")
_CODE_FENCE_RE = regex.compile(r"^```(\w*)\n(.*?)\n```$", regex.DOTALL)
_TABLE_ROW_RE = regex.compile(r"^\|.+\|$")
_TABLE_SEPARATOR_RE = regex.compile(r"^\|[\s:|-]+\|$")
_LIST_ITEM_RE = regex.compile(r"^\s*([-*+]|\d+\.)\s+")
_DISPLAY_EQUATION_RE = regex.compile(r"^\$\$.*\$\$$", regex.DOTALL)


def _paragraphs(text: str) -> list[str]:
    return [p.strip() for p in regex.split(r"\n{2,}", text) if p.strip()]


def classify_paragraph(paragraph: str) -> Block:
    """Classifies one blank-line-delimited paragraph into exactly one block
    type. Inline `$...$` equations inside ordinary prose are left as part of
    the prose block (splitting them out would fragment the surrounding
    meaning) — only a paragraph that is ENTIRELY a `$$...$$` display
    equation becomes its own equation block."""
    heading_match = _HEADING_RE.match(paragraph)
    if heading_match:
        return Block(type="heading", text=heading_match.group(2).strip(), level=len(heading_match.group(1)))

    code_match = _CODE_FENCE_RE.match(paragraph)
    if code_match:
        language = code_match.group(1) or None
        return Block(type="code", text=code_match.group(2), language=language)

    lines = paragraph.split("\n")
    if len(lines) >= 2 and all(_TABLE_ROW_RE.match(line) for line in lines) and any(_TABLE_SEPARATOR_RE.match(line) for line in lines):
        return Block(type="table", text=paragraph)

    non_blank_lines = [line for line in lines if line.strip()]
    if non_blank_lines and all(_LIST_ITEM_RE.match(line) for line in non_blank_lines):
        return Block(type="list", text=paragraph)

    if _DISPLAY_EQUATION_RE.match(paragraph):
        return Block(type="equation", text=paragraph)

    return Block(type="prose", text=paragraph)


def detect_blocks(text: str) -> list[Block]:
    return [classify_paragraph(p) for p in _paragraphs(text)]


def build_chapters(blocks: list[Block]) -> list[Chapter]:
    """Groups blocks under heading blocks: a level-1 heading starts a new
    chapter, a level-2+ heading starts a new section within the current
    chapter, everything else joins the current section. When no heading
    exists at all, the whole document is one implicit "Full material"
    chapter holding every block as a single titleless section."""
    if not any(b.type == "heading" for b in blocks):
        return [Chapter(title="Full material", sections=[Section(title=None, blocks=blocks)])]

    chapters: list[Chapter] = []
    current_chapter: Chapter | None = None
    current_section: Section | None = None

    def ensure_chapter(title: str) -> None:
        nonlocal current_chapter, current_section
        current_chapter = Chapter(title=title, sections=[])
        chapters.append(current_chapter)
        current_section = None

    def ensure_section(title: str | None) -> None:
        nonlocal current_section
        if current_chapter is None:
            ensure_chapter("Full material")
        current_section = Section(title=title, blocks=[])
        current_chapter.sections.append(current_section)

    for block in blocks:
        if block.type == "heading" and block.level == 1:
            ensure_chapter(block.text)
            continue
        if block.type == "heading":
            ensure_section(block.text)
            continue
        if current_section is None:
            ensure_section(None)
        current_section.blocks.append(block)

    return chapters


# Simple frequency/casing heuristic — the same one already proven in the
# Node pipeline (server/src/ai/pipeline/buildStructuredLecture.js's
# extractKeywordsFallback, kept as the sole keyword source after Phase 1 of
# this session's earlier redesign work removed the AI classification call
# it used to be a fallback for). Kept byte-for-byte identical in behavior
# rather than "upgraded" here, so results stay predictable and comparable
# across both services during the transition.
_WORD_RE = regex.compile(r"[A-Za-z][A-Za-z-]{2,}")
_STOPWORDS = {
    "the", "and", "that", "with", "this", "from", "have", "which", "will", "your",
    "into", "their", "about", "these", "those", "there", "where", "when", "what",
}


def extract_keywords(text: str) -> list[str]:
    counts: dict[str, int] = {}
    for raw in _WORD_RE.findall(text):
        word = raw.lower()
        if word in _STOPWORDS:
            continue
        if len(word) < 4 and not raw[0].isupper():
            continue
        counts[word] = counts.get(word, 0) + 1
    filtered = [(w, c) for w, c in counts.items() if c >= 2]
    filtered.sort(key=lambda wc: wc[1], reverse=True)
    return [w for w, _ in filtered[:20]]


def parse_document(text: str) -> StructuredDocument:
    blocks = detect_blocks(text)
    chapters = build_chapters(blocks)
    keywords = extract_keywords(text)
    return StructuredDocument(chapters=chapters, keywords=keywords)
