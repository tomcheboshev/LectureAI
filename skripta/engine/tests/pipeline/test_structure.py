from lectureai_engine.pipeline.structure import (
    build_chapters,
    classify_paragraph,
    detect_blocks,
    extract_keywords,
    parse_document,
)


class TestClassifyParagraph:
    def test_classifies_a_markdown_heading_with_its_level(self):
        block = classify_paragraph("## Stacks and Queues")
        assert block.type == "heading"
        assert block.level == 2
        assert block.text == "Stacks and Queues"

    def test_classifies_a_fenced_code_block_with_its_language(self):
        block = classify_paragraph("```python\ndef f(x):\n    return x + 1\n```")
        assert block.type == "code"
        assert block.language == "python"
        assert block.text == "def f(x):\n    return x + 1"

    def test_classifies_a_fenced_code_block_with_no_language_tag(self):
        block = classify_paragraph("```\nplain code\n```")
        assert block.type == "code"
        assert block.language is None

    def test_classifies_a_markdown_pipe_table(self):
        table = "| Name | Value |\n|------|-------|\n| a | 1 |\n| b | 2 |"
        block = classify_paragraph(table)
        assert block.type == "table"
        assert block.text == table

    def test_classifies_a_bullet_list(self):
        block = classify_paragraph("- First item\n- Second item\n- Third item")
        assert block.type == "list"

    def test_classifies_a_numbered_list(self):
        block = classify_paragraph("1. First step\n2. Second step")
        assert block.type == "list"

    def test_classifies_a_standalone_display_equation(self):
        block = classify_paragraph("$$E = mc^2$$")
        assert block.type == "equation"

    def test_leaves_an_inline_equation_inside_prose_as_prose(self):
        # Splitting an inline $...$ out of surrounding prose would fragment
        # the sentence's meaning — only a whole-paragraph $$...$$ display
        # equation gets its own block.
        block = classify_paragraph("The formula $E=mc^2$ relates energy and mass.")
        assert block.type == "prose"

    def test_classifies_ordinary_text_as_prose(self):
        block = classify_paragraph("This is just a regular paragraph of explanatory text.")
        assert block.type == "prose"


class TestDetectBlocks:
    def test_splits_text_into_one_block_per_paragraph(self):
        text = "# Intro\n\nSome prose here.\n\n```python\nx = 1\n```"
        blocks = detect_blocks(text)
        assert [b.type for b in blocks] == ["heading", "prose", "code"]

    def test_ignores_extra_blank_lines_between_paragraphs(self):
        text = "First paragraph.\n\n\n\nSecond paragraph."
        blocks = detect_blocks(text)
        assert len(blocks) == 2


class TestBuildChapters:
    def test_falls_back_to_one_implicit_chapter_when_there_are_no_headings(self):
        blocks = detect_blocks("Just some prose.\n\nMore prose.")
        chapters = build_chapters(blocks)
        assert len(chapters) == 1
        assert chapters[0].title == "Full material"
        assert len(chapters[0].sections) == 1
        assert chapters[0].sections[0].title is None
        assert len(chapters[0].sections[0].blocks) == 2

    def test_groups_content_under_a_level_1_heading_into_one_chapter(self):
        text = "# Chapter One\n\nIntro text.\n\n## Section A\n\nSection A content."
        chapters = build_chapters(detect_blocks(text))
        assert len(chapters) == 1
        assert chapters[0].title == "Chapter One"
        # Content between the H1 and the first H2 lands in a titleless section.
        assert chapters[0].sections[0].title is None
        assert chapters[0].sections[0].blocks[0].text == "Intro text."
        assert chapters[0].sections[1].title == "Section A"
        assert chapters[0].sections[1].blocks[0].text == "Section A content."

    def test_splits_into_multiple_chapters_at_each_level_1_heading(self):
        text = "# Chapter One\n\nContent one.\n\n# Chapter Two\n\nContent two."
        chapters = build_chapters(detect_blocks(text))
        assert [c.title for c in chapters] == ["Chapter One", "Chapter Two"]
        assert chapters[0].sections[0].blocks[0].text == "Content one."
        assert chapters[1].sections[0].blocks[0].text == "Content two."

    def test_a_heading_deeper_than_level_1_before_any_level_1_heading_still_gets_a_chapter(self):
        text = "## Orphan Section\n\nSome content."
        chapters = build_chapters(detect_blocks(text))
        assert len(chapters) == 1
        assert chapters[0].title == "Full material"
        assert chapters[0].sections[0].title == "Orphan Section"


class TestExtractKeywords:
    def test_picks_words_appearing_at_least_twice(self):
        text = "Binary Trees are used often. Binary Trees have nodes. Nodes have Children."
        keywords = extract_keywords(text)
        assert "binary" in keywords
        assert "trees" in keywords
        assert "nodes" in keywords

    def test_excludes_stopwords_and_short_lowercase_words(self):
        text = "The cat and the cat and the cat."
        keywords = extract_keywords(text)
        assert "the" not in keywords
        assert "and" not in keywords

    def test_caps_at_20_keywords(self):
        words = " ".join(f"UniqueWord{i} UniqueWord{i}" for i in range(30))
        keywords = extract_keywords(words)
        assert len(keywords) <= 20


class TestParseDocument:
    def test_produces_chapters_and_keywords_together(self):
        text = "# Stacks\n\nA stack is a LIFO structure. A stack is simple."
        doc = parse_document(text)
        assert doc.chapters[0].title == "Stacks"
        assert "stack" in doc.keywords
