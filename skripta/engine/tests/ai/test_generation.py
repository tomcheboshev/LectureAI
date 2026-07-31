from unittest.mock import AsyncMock

import pytest

from lectureai_engine.ai.generation import StudyNotesEnhancementError, enhance_chapter_prose
from lectureai_engine.ai.prompt import ENHANCEMENT_SYSTEM_PROMPT
from lectureai_engine.pipeline.structure import Block, Chapter, Section


class FakeResponse:
    def __init__(self, text, finish_reason="stop"):
        self.text = text
        self.finish_reason = finish_reason
        self.model = "test-model"
        self.usage = {}


def make_chapter(prose_texts=("A stack is LIFO.",)):
    blocks = [Block(type="prose", text=t) for t in prose_texts]
    return Chapter(title="Stacks", sections=[Section(title=None, blocks=blocks)])


class TestEnhanceChapterProse:
    async def test_calls_the_provider_with_the_enhancement_prompt_and_numbered_paragraphs(self):
        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse('{"paragraphs": ["A stack follows LIFO ordering."]}')

        await enhance_chapter_prose(make_chapter(), provider=provider)

        call_kwargs = provider.chat_complete.call_args.kwargs
        assert call_kwargs["system"] == ENHANCEMENT_SYSTEM_PROMPT
        assert "[0] A stack is LIFO." in call_kwargs["user_text"]
        assert call_kwargs["json_mode"] is True

    async def test_never_sends_code_table_or_equation_blocks_to_the_model(self):
        chapter = Chapter(
            title="Stacks",
            sections=[
                Section(
                    title=None,
                    blocks=[
                        Block(type="prose", text="Intro prose."),
                        Block(type="code", text="def push(x): ..."),
                        Block(type="table", text="| a | b |"),
                        Block(type="equation", text="$$O(1)$$"),
                    ],
                )
            ],
        )
        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse('{"paragraphs": ["Improved intro prose."]}')

        await enhance_chapter_prose(chapter, provider=provider)

        sent_text = provider.chat_complete.call_args.kwargs["user_text"]
        assert "def push" not in sent_text
        assert "| a | b |" not in sent_text
        assert "$$O(1)$$" not in sent_text

    async def test_returns_a_chapter_with_prose_replaced_and_everything_else_untouched(self):
        chapter = Chapter(
            title="Stacks",
            sections=[Section(title=None, blocks=[Block(type="prose", text="old"), Block(type="code", text="x=1", language="python")])],
        )
        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse('{"paragraphs": ["improved"]}')

        result = await enhance_chapter_prose(chapter, provider=provider)

        assert result.sections[0].blocks[0].text == "improved"
        assert result.sections[0].blocks[1].text == "x=1"  # code untouched
        assert result.sections[0].blocks[1].language == "python"

    async def test_does_not_call_the_provider_at_all_when_the_chapter_has_no_prose(self):
        chapter = Chapter(title="Code Only", sections=[Section(title=None, blocks=[Block(type="code", text="x=1")])])
        provider = AsyncMock()

        result = await enhance_chapter_prose(chapter, provider=provider)

        provider.chat_complete.assert_not_called()
        assert result == chapter

    async def test_raises_for_invalid_json(self):
        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse("not json {{{{")

        with pytest.raises(StudyNotesEnhancementError, match="Stacks"):
            await enhance_chapter_prose(make_chapter(), provider=provider)

    async def test_raises_when_the_paragraphs_field_is_missing(self):
        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse('{"wrong_key": []}')

        with pytest.raises(StudyNotesEnhancementError, match="paragraphs"):
            await enhance_chapter_prose(make_chapter(), provider=provider)

    async def test_raises_when_the_returned_paragraph_count_does_not_match(self):
        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse('{"paragraphs": ["one", "two"]}')  # chapter only has 1

        with pytest.raises(StudyNotesEnhancementError, match="expected 1"):
            await enhance_chapter_prose(make_chapter(), provider=provider)

    async def test_strips_an_emoji_via_the_output_formatter_wiring(self):
        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse('{"paragraphs": ["Great stuff \\ud83c\\udf89 here."]}')

        result = await enhance_chapter_prose(make_chapter(), provider=provider)

        assert result.sections[0].blocks[0].text == "Great stuff here."
