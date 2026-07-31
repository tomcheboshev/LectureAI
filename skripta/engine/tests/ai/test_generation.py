from unittest.mock import AsyncMock

import pytest

from lectureai_engine.ai.generation import ChapterExplanationError, explain_chapter
from lectureai_engine.ai.prompt import CHAPTER_EXPLANATION_SYSTEM_PROMPT
from lectureai_engine.pipeline.structure import Block, Chapter, Section


class FakeResponse:
    def __init__(self, text, finish_reason="stop"):
        self.text = text
        self.finish_reason = finish_reason
        self.model = "test-model"
        self.usage = {}


def make_chapter():
    return Chapter(title="Stacks", sections=[Section(title=None, blocks=[Block(type="prose", text="A stack is LIFO.")])])


class TestExplainChapter:
    async def test_calls_the_provider_with_the_structure_aware_prompt(self):
        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse(
            '{"title": "Stacks", "explanation": "A stack...", "key_points": ["LIFO order"]}'
        )

        await explain_chapter(make_chapter(), provider=provider)

        call_kwargs = provider.chat_complete.call_args.kwargs
        assert call_kwargs["system"] == CHAPTER_EXPLANATION_SYSTEM_PROMPT
        assert "CHAPTER: Stacks" in call_kwargs["user_text"]
        assert "A stack is LIFO." in call_kwargs["user_text"]
        assert call_kwargs["json_mode"] is True

    async def test_returns_the_parsed_and_formatted_response(self):
        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse(
            '{"title": "Stacks \\ud83d\\ude80", "explanation": "A stack...", "key_points": ["LIFO order"]}'
        )

        result = await explain_chapter(make_chapter(), provider=provider)

        # The emoji is stripped by the deterministic output formatter, which
        # extract_json applies automatically — proving Stage 4's formatter
        # is wired into Stage 3's output, not just unit-tested in isolation.
        assert result["title"] == "Stacks"
        assert result["key_points"] == ["LIFO order"]

    async def test_raises_a_chapter_explanation_error_for_invalid_json(self):
        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse("not json at all {{{{")

        with pytest.raises(ChapterExplanationError, match="Stacks"):
            await explain_chapter(make_chapter(), provider=provider)

    async def test_raises_a_chapter_explanation_error_when_a_required_field_is_missing(self):
        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse('{"title": "Stacks", "explanation": "text"}')  # no key_points

        with pytest.raises(ChapterExplanationError, match="key_points"):
            await explain_chapter(make_chapter(), provider=provider)
