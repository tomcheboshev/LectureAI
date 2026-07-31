from lectureai_engine.ai.prompt import build_chapter_user_message, render_block
from lectureai_engine.pipeline.structure import Block, Chapter, Section


class TestRenderBlock:
    def test_renders_a_heading_with_the_right_number_of_hashes(self):
        block = Block(type="heading", text="Stacks", level=3)
        assert render_block(block) == "### Stacks"

    def test_renders_a_heading_with_no_level_as_h2(self):
        block = Block(type="heading", text="Untitled")
        assert render_block(block) == "## Untitled"

    def test_renders_a_code_block_with_its_language_fence(self):
        block = Block(type="code", text="x = 1", language="python")
        assert render_block(block) == "```python\nx = 1\n```"

    def test_renders_a_code_block_with_no_language_as_a_bare_fence(self):
        block = Block(type="code", text="x = 1")
        assert render_block(block) == "```\nx = 1\n```"

    def test_renders_prose_table_list_and_equation_blocks_as_their_raw_text(self):
        assert render_block(Block(type="prose", text="Some prose.")) == "Some prose."
        assert render_block(Block(type="table", text="| a | b |")) == "| a | b |"
        assert render_block(Block(type="list", text="- item")) == "- item"
        assert render_block(Block(type="equation", text="$$E=mc^2$$")) == "$$E=mc^2$$"


class TestBuildChapterUserMessage:
    def test_includes_the_chapter_title_and_every_block_across_sections(self):
        chapter = Chapter(
            title="Stacks and Queues",
            sections=[
                Section(title=None, blocks=[Block(type="prose", text="Intro text.")]),
                Section(
                    title="Implementation",
                    blocks=[Block(type="code", text="push(x)", language="python")],
                ),
            ],
        )
        message = build_chapter_user_message(chapter)

        assert "CHAPTER: Stacks and Queues" in message
        assert "Intro text." in message
        assert "## Implementation" in message
        assert "```python\npush(x)\n```" in message

    def test_omits_a_section_heading_when_the_section_has_no_title(self):
        chapter = Chapter(title="C", sections=[Section(title=None, blocks=[Block(type="prose", text="text")])])
        message = build_chapter_user_message(chapter)
        assert message.count("##") == 0
