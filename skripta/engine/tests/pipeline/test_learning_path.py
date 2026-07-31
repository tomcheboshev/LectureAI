from lectureai_engine.pipeline.learning_path import build_learning_path, estimate_difficulty, estimate_xp
from lectureai_engine.pipeline.structure import Block, Chapter, Section, StructuredDocument


def chapter_with(block_types):
    return Chapter(title="C", sections=[Section(title=None, blocks=[Block(type=t, text="x") for t in block_types])])


class TestEstimateDifficulty:
    def test_few_blocks_no_technical_content_is_easy(self):
        assert estimate_difficulty(chapter_with(["prose", "prose"])) == "easy"

    def test_moderate_block_count_is_medium(self):
        assert estimate_difficulty(chapter_with(["prose"] * 4)) == "medium"

    def test_many_blocks_is_hard(self):
        assert estimate_difficulty(chapter_with(["prose"] * 8)) == "hard"

    def test_any_code_or_equation_forces_hard_regardless_of_block_count(self):
        assert estimate_difficulty(chapter_with(["prose", "code"])) == "hard"
        assert estimate_difficulty(chapter_with(["prose", "equation"])) == "hard"


class TestEstimateXp:
    def test_scales_with_block_count(self):
        assert estimate_xp(chapter_with([])) == 10
        assert estimate_xp(chapter_with(["prose", "prose"])) == 20


class TestBuildLearningPath:
    def test_orders_nodes_sequentially_starting_at_zero(self):
        document = StructuredDocument(chapters=[chapter_with(["prose"]), chapter_with(["prose"])], keywords=[])
        document.chapters[0].title = "First"
        document.chapters[1].title = "Second"

        nodes = build_learning_path(document)

        assert [n.order for n in nodes] == [0, 1]
        assert [n.title for n in nodes] == ["First", "Second"]

    def test_the_first_chapter_has_no_prerequisite(self):
        document = StructuredDocument(chapters=[chapter_with(["prose"])], keywords=[])
        nodes = build_learning_path(document)
        assert nodes[0].prerequisite is None

    def test_each_later_chapter_depends_on_the_previous_ones_title(self):
        document = StructuredDocument(chapters=[chapter_with(["prose"]), chapter_with(["prose"]), chapter_with(["prose"])], keywords=[])
        document.chapters[0].title = "A"
        document.chapters[1].title = "B"
        document.chapters[2].title = "C"

        nodes = build_learning_path(document)

        assert nodes[1].prerequisite == "A"
        assert nodes[2].prerequisite == "B"

    def test_returns_an_empty_list_for_a_document_with_no_chapters(self):
        assert build_learning_path(StructuredDocument(chapters=[], keywords=[])) == []
