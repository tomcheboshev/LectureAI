import pytest

from lectureai_engine.pipeline.structure import Block, Chapter, Section, StructuredDocument
from lectureai_engine.pipeline.study_notes import (
    build_study_notes,
    extract_prose_texts,
    render_block_markdown,
    render_chapter_markdown,
    render_section_markdown,
    with_enhanced_prose,
)


class TestRenderBlockMarkdown:
    def test_renders_a_code_block_with_language_as_a_fenced_block(self):
        block = Block(type="code", text="x = 1", language="python")
        assert render_block_markdown(block) == "```python\nx = 1\n```"

    def test_renders_a_code_block_with_no_language_as_a_bare_fence(self):
        block = Block(type="code", text="x = 1")
        assert render_block_markdown(block) == "```\nx = 1\n```"

    def test_carries_a_table_block_through_unchanged(self):
        table_text = "| A | B |\n|---|---|\n| 1 | 2 |"
        block = Block(type="table", text=table_text)
        assert render_block_markdown(block) == table_text

    def test_carries_prose_through_unchanged(self):
        block = Block(type="prose", text="Just a plain sentence.")
        assert render_block_markdown(block) == "Just a plain sentence."

    def test_carries_an_equation_block_through_unchanged(self):
        block = Block(type="equation", text="$$E = mc^2$$")
        assert render_block_markdown(block) == "$$E = mc^2$$"


class TestRenderSectionMarkdown:
    def test_prefixes_with_an_h3_when_the_section_has_a_title(self):
        section = Section(title="Intro", blocks=[Block(type="prose", text="Body text.")])
        assert render_section_markdown(section) == "### Intro\n\nBody text."

    def test_omits_the_heading_when_the_section_has_no_title(self):
        section = Section(title=None, blocks=[Block(type="prose", text="Body text.")])
        assert render_section_markdown(section) == "Body text."

    def test_joins_multiple_blocks_with_blank_lines(self):
        section = Section(title=None, blocks=[Block(type="prose", text="One."), Block(type="prose", text="Two.")])
        assert render_section_markdown(section) == "One.\n\nTwo."


class TestRenderChapterMarkdown:
    def test_prefixes_with_an_h2_chapter_title(self):
        chapter = Chapter(title="Stacks", sections=[Section(title=None, blocks=[Block(type="prose", text="Content.")])])
        assert render_chapter_markdown(chapter) == "## Stacks\n\nContent."

    def test_skips_a_section_that_renders_to_nothing(self):
        chapter = Chapter(
            title="Stacks",
            sections=[Section(title=None, blocks=[]), Section(title=None, blocks=[Block(type="prose", text="Real content.")])],
        )
        assert render_chapter_markdown(chapter) == "## Stacks\n\nReal content."


class TestExtractProseTexts:
    def test_returns_only_prose_block_text_in_document_order(self):
        chapter = Chapter(
            title="C",
            sections=[
                Section(title=None, blocks=[Block(type="prose", text="First."), Block(type="code", text="x=1")]),
                Section(title="S2", blocks=[Block(type="table", text="| a |"), Block(type="prose", text="Second.")]),
            ],
        )
        assert extract_prose_texts(chapter) == ["First.", "Second."]

    def test_returns_an_empty_list_when_the_chapter_has_no_prose(self):
        chapter = Chapter(title="C", sections=[Section(title=None, blocks=[Block(type="code", text="x=1")])])
        assert extract_prose_texts(chapter) == []


class TestWithEnhancedProse:
    def test_replaces_every_prose_blocks_text_in_order(self):
        chapter = Chapter(
            title="C",
            sections=[Section(title=None, blocks=[Block(type="prose", text="old1"), Block(type="prose", text="old2")])],
        )
        result = with_enhanced_prose(chapter, ["new1", "new2"])
        assert [b.text for b in result.sections[0].blocks] == ["new1", "new2"]

    def test_leaves_non_prose_blocks_completely_untouched(self):
        code_block = Block(type="code", text="x=1", language="python")
        chapter = Chapter(title="C", sections=[Section(title=None, blocks=[code_block, Block(type="prose", text="old")])])

        result = with_enhanced_prose(chapter, ["new"])

        assert result.sections[0].blocks[0] == code_block
        assert result.sections[0].blocks[1].text == "new"

    def test_does_not_mutate_the_original_chapter(self):
        chapter = Chapter(title="C", sections=[Section(title=None, blocks=[Block(type="prose", text="old")])])
        with_enhanced_prose(chapter, ["new"])
        assert chapter.sections[0].blocks[0].text == "old"

    def test_raises_value_error_when_the_paragraph_count_does_not_match(self):
        chapter = Chapter(title="C", sections=[Section(title=None, blocks=[Block(type="prose", text="old")])])
        with pytest.raises(ValueError, match="expected 1"):
            with_enhanced_prose(chapter, ["new1", "new2"])


class TestBuildStudyNotes:
    def test_produces_one_entry_per_chapter(self):
        document = StructuredDocument(
            chapters=[
                Chapter(title="A", sections=[Section(title=None, blocks=[Block(type="prose", text="a")])]),
                Chapter(title="B", sections=[Section(title=None, blocks=[Block(type="prose", text="b")])]),
            ],
            keywords=[],
        )
        notes = build_study_notes(document)
        assert [n.title for n in notes] == ["A", "B"]
        assert notes[0].markdown == "## A\n\na"
        assert notes[1].markdown == "## B\n\nb"
