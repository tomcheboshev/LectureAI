import base64
from unittest.mock import AsyncMock

from lectureai_engine.ai.retry import AiProviderError
from lectureai_engine.jobs.events import EventBus
from lectureai_engine.jobs.models import JobStatus, SourceInput
from lectureai_engine.jobs.pipeline import run_job
from lectureai_engine.jobs.store import InMemoryJobStore


class FakeResponse:
    def __init__(self, text):
        self.text = text
        self.finish_reason = "stop"
        self.model = "test-model"
        self.usage = {}


def txt_source(filename: str, text: str) -> SourceInput:
    return SourceInput(filename=filename, mime_type="text/plain", bytes=base64.b64encode(text.encode("utf-8")).decode("ascii"))


class TestRunJob:
    async def test_runs_extraction_through_explanation_and_marks_the_job_done(self):
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")

        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse('{"title": "Stacks", "explanation": "A stack is LIFO.", "key_points": ["LIFO"]}')

        source = txt_source("lecture.txt", "# Stacks\n\nA stack is a LIFO data structure.")
        await run_job(job_id, [source], job_store=job_store, event_bus=event_bus, provider=provider)

        assert job_store.get(job_id).status == JobStatus.DONE
        # One call for the chapter explanation, one for assessment generation.
        assert provider.chat_complete.call_count == 2

    async def test_publishes_running_chapter_ready_and_done_events_in_order(self):
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")
        queue = await event_bus.subscribe(job_id)

        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse('{"title": "Stacks", "explanation": "...", "key_points": ["a"]}')

        source = txt_source("lecture.txt", "# Stacks\n\nSome content about stacks.")
        await run_job(job_id, [source], job_store=job_store, event_bus=event_bus, provider=provider)

        events = []
        while not queue.empty():
            events.append(queue.get_nowait().event)
        # The mock's chapter-shaped response also stands in for the
        # assessment call (same AsyncMock.return_value for every call) — it
        # parses as valid JSON with none of the assessment fields, which
        # soft-validates to an empty-but-"ok" assessment rather than an
        # error, so assessment_ready (not assessment_failed) lands before done.
        assert events == ["running", "chapter_ready", "assessment_ready", "done"]

    async def test_combines_multiple_sources_and_processes_all_resulting_chapters(self):
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")

        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse('{"title": "T", "explanation": "E", "key_points": ["k"]}')

        sources = [
            txt_source("a.txt", "# Chapter A\n\nContent A."),
            txt_source("b.txt", "# Chapter B\n\nContent B."),
        ]
        await run_job(job_id, sources, job_store=job_store, event_bus=event_bus, provider=provider)

        # 2 chapters + 1 assessment call.
        assert provider.chat_complete.call_count == 3

    async def test_one_chapter_failing_does_not_fail_the_whole_job(self):
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")
        queue = await event_bus.subscribe(job_id)

        provider = AsyncMock()
        provider.chat_complete.side_effect = [
            FakeResponse("not valid json"),
            FakeResponse('{"title": "B", "explanation": "E", "key_points": ["k"]}'),
            FakeResponse("{}"),  # the assessment call, made after both chapters settle
        ]

        sources = [
            txt_source("a.txt", "# Chapter A\n\nContent A."),
            txt_source("b.txt", "# Chapter B\n\nContent B."),
        ]
        await run_job(job_id, sources, job_store=job_store, event_bus=event_bus, provider=provider)

        assert job_store.get(job_id).status == JobStatus.DONE
        events = []
        while not queue.empty():
            events.append(queue.get_nowait().event)
        assert "chapter_failed" in events
        assert "chapter_ready" in events
        assert events[-1] == "done"

    async def test_marks_the_job_failed_when_extraction_itself_fails(self):
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")
        queue = await event_bus.subscribe(job_id)

        provider = AsyncMock()
        bad_source = SourceInput(filename="a.pdf", mime_type="application/pdf", bytes="not-valid-base64-pdf-bytes!!!")

        await run_job(job_id, [bad_source], job_store=job_store, event_bus=event_bus, provider=provider)

        assert job_store.get(job_id).status == JobStatus.FAILED
        provider.chat_complete.assert_not_called()
        events = []
        while not queue.empty():
            events.append(queue.get_nowait().event)
        assert events[-1] == "failed"

    async def test_a_raw_provider_error_on_one_chapter_does_not_cascade_to_the_whole_job(self):
        # Regression test: asyncio.gather without return_exceptions
        # propagates the FIRST exception and cancels every other in-flight
        # task — a raw AiProviderError (network/timeout/quota/auth, as
        # opposed to ChapterExplanationError's JSON/validation failures)
        # used to do exactly that, silently failing the whole job over one
        # chapter's transient provider hiccup. Caught via live testing.
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")

        provider = AsyncMock()
        provider.chat_complete.side_effect = [
            AiProviderError("temporarily overloaded", status=503),
            FakeResponse('{"title": "B", "explanation": "E", "key_points": ["k"]}'),
            FakeResponse("{}"),  # the assessment call, made after both chapters settle
        ]

        sources = [txt_source("a.txt", "# Chapter A\n\nContent A."), txt_source("b.txt", "# Chapter B\n\nContent B.")]
        await run_job(job_id, sources, job_store=job_store, event_bus=event_bus, provider=provider)

        assert job_store.get(job_id).status == JobStatus.DONE

    async def test_a_permanent_provider_error_aborts_remaining_chapters_immediately(self):
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")

        provider = AsyncMock()
        # Every call fails identically (e.g. a missing API key) — the second
        # chapter should be skipped via abort_state rather than redundantly
        # calling the provider again against a known-permanent problem.
        provider.chat_complete.side_effect = AiProviderError("API key missing", permanent=True)

        sources = [txt_source("a.txt", "# Chapter A\n\nContent A."), txt_source("b.txt", "# Chapter B\n\nContent B.")]
        await run_job(job_id, sources, job_store=job_store, event_bus=event_bus, provider=provider)

        # Both chapters "failed" overall (job has no usable content), but
        # the provider should have been called far fewer times than if every
        # chapter independently retried the same permanent failure — bounded
        # concurrency (2) means both may already be in flight before the
        # first one sets abort_state, so this asserts the ceiling, not an
        # exact count.
        assert job_store.get(job_id).status == JobStatus.FAILED
        assert provider.chat_complete.call_count <= 2

    async def test_marks_the_job_failed_when_every_chapter_fails(self):
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")

        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse("not valid json")

        source = txt_source("a.txt", "# Chapter A\n\nContent A.")
        await run_job(job_id, [source], job_store=job_store, event_bus=event_bus, provider=provider)

        assert job_store.get(job_id).status == JobStatus.FAILED

    async def test_generates_a_real_assessment_from_the_successful_chapters(self):
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")
        queue = await event_bus.subscribe(job_id)

        assessment_json = (
            '{"quiz": [{"question": "Q?", "options": ["a", "b"], "correctAnswer": "a", "explanation": "e"}], '
            '"flashcards": [], "practice_tasks": [], "true_false_questions": []}'
        )
        provider = AsyncMock()
        provider.chat_complete.side_effect = [
            FakeResponse('{"title": "Stacks", "explanation": "E", "key_points": ["k"]}'),
            FakeResponse(assessment_json),
        ]

        source = txt_source("lecture.txt", "# Stacks\n\nContent.")
        await run_job(job_id, [source], job_store=job_store, event_bus=event_bus, provider=provider)

        events = []
        while not queue.empty():
            events.append(queue.get_nowait())

        assessment_event = next(e for e in events if e.event == "assessment_ready")
        assert len(assessment_event.payload["quiz"]) == 1

        done_event = next(e for e in events if e.event == "done")
        assert done_event.payload["assessment"]["quiz"][0]["question"] == "Q?"

    async def test_raises_a_clear_error_for_a_source_with_no_content(self):
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")

        provider = AsyncMock()
        url_only_source = SourceInput(filename="video", mime_type="text/plain", url="https://youtube.com/watch?v=x")

        await run_job(job_id, [url_only_source], job_store=job_store, event_bus=event_bus, provider=provider)

        assert job_store.get(job_id).status == JobStatus.FAILED
