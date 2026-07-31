from unittest.mock import AsyncMock

import pytest

from lectureai_engine.ai.generation import AssessmentGenerationError, DEFAULT_ASSESSMENT_COUNTS, generate_assessment
from lectureai_engine.ai.prompt import ASSESSMENT_SYSTEM_PROMPT, build_assessment_user_message, build_distilled_summary


class FakeResponse:
    def __init__(self, text):
        self.text = text
        self.finish_reason = "stop"
        self.model = "test-model"
        self.usage = {}


CHAPTER_EXPLANATIONS = [
    {"title": "Stacks", "explanation": "A stack is LIFO.", "key_points": ["LIFO order", "push/pop are O(1)"]},
    {"title": "Queues", "explanation": "A queue is FIFO.", "key_points": ["FIFO order"]},
]


def valid_assessment_json(quiz=3, flashcards=3, practice=3, true_false=3):
    import json

    return json.dumps(
        {
            "quiz": [
                {"question": f"Q{i}?", "options": ["a", "b", "c", "d"], "correctAnswer": "a", "explanation": "Because a."}
                for i in range(quiz)
            ],
            "flashcards": [{"front": f"F{i}", "back": f"B{i}"} for i in range(flashcards)],
            "practice_tasks": [
                {"task": f"T{i}", "solution": f"S{i}", "expected_answer": f"A{i}", "key_terms": [f"term{i}"]} for i in range(practice)
            ],
            "true_false_questions": [{"statement": f"S{i}", "answer": True, "explanation": "why"} for i in range(true_false)],
        }
    )


class TestBuildDistilledSummary:
    def test_includes_each_chapters_title_explanation_and_key_points(self):
        summary = build_distilled_summary(CHAPTER_EXPLANATIONS)
        assert "### Stacks" in summary
        assert "A stack is LIFO." in summary
        assert "- LIFO order" in summary
        assert "### Queues" in summary

    def test_omits_the_key_points_line_when_there_are_none(self):
        summary = build_distilled_summary([{"title": "T", "explanation": "E", "key_points": []}])
        assert summary == "### T\nE"


class TestBuildAssessmentUserMessage:
    def test_includes_target_counts_and_the_distilled_summary(self):
        message = build_assessment_user_message(CHAPTER_EXPLANATIONS, {"quiz": 8, "flashcards": 6, "practice": 4, "trueFalse": 5})
        assert "quiz=8" in message
        assert "flashcards=6" in message
        assert "practice_tasks=4" in message
        assert "true_false_questions=5" in message
        assert "### Stacks" in message


class TestGenerateAssessment:
    async def test_calls_the_provider_with_the_assessment_prompt(self):
        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse(valid_assessment_json())

        await generate_assessment(CHAPTER_EXPLANATIONS, provider=provider)

        call_kwargs = provider.chat_complete.call_args.kwargs
        assert call_kwargs["system"] == ASSESSMENT_SYSTEM_PROMPT
        assert call_kwargs["json_mode"] is True

    async def test_returns_all_four_sections_from_a_well_formed_response(self):
        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse(valid_assessment_json(quiz=5, flashcards=5, practice=5, true_false=5))

        result = await generate_assessment(CHAPTER_EXPLANATIONS, provider=provider, counts=DEFAULT_ASSESSMENT_COUNTS)

        assert len(result["quiz"]) == 5
        assert len(result["flashcards"]) == 5
        assert len(result["practice_tasks"]) == 5
        assert len(result["true_false_questions"]) == 5
        assert result["sections"]["quiz"]["ok"] is True

    async def test_soft_validates_via_the_shared_package_validator_not_a_separate_check(self):
        # One malformed quiz item (no options) should be dropped by the
        # shared repair logic, not fail the whole call — proves this reuses
        # package_validator.validate_sections rather than re-implementing
        # its own, possibly-diverging repair rules.
        provider = AsyncMock()
        import json

        payload = json.loads(valid_assessment_json())
        payload["quiz"].append({"question": "broken, no options"})
        provider.chat_complete.return_value = FakeResponse(json.dumps(payload))

        result = await generate_assessment(CHAPTER_EXPLANATIONS, provider=provider, counts={"quiz": 3, "flashcards": 3, "practice": 3, "trueFalse": 3})

        assert len(result["quiz"]) == 3  # the malformed 4th item was dropped

    async def test_raises_an_assessment_generation_error_for_invalid_json(self):
        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse("not json {{{{")

        with pytest.raises(AssessmentGenerationError):
            await generate_assessment(CHAPTER_EXPLANATIONS, provider=provider)

    async def test_does_not_require_core_concepts_or_summary_fields(self):
        # scope="assessment" must not demand teaching-owned fields — this
        # would break if generate_assessment called validate_sections with
        # the wrong scope.
        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse(valid_assessment_json())

        result = await generate_assessment(CHAPTER_EXPLANATIONS, provider=provider)

        assert "core_concepts" not in result
        assert "summary" not in result
