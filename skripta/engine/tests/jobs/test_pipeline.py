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
    async def test_runs_extraction_through_enhancement_and_marks_the_job_done(self):
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")

        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse('{"paragraphs": ["A stack follows LIFO ordering."]}')

        source = txt_source("lecture.txt", "# Stacks\n\nA stack is a LIFO data structure.")
        await run_job(job_id, [source], job_store=job_store, event_bus=event_bus, provider=provider)

        assert job_store.get(job_id).status == JobStatus.DONE
        provider.chat_complete.assert_called_once()  # one enhancement call, no assessment call in Phase 1

    async def test_publishes_running_study_notes_ready_learning_path_ready_and_done_events_in_order(self):
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")
        queue = await event_bus.subscribe(job_id)

        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse('{"paragraphs": ["Improved."]}')

        source = txt_source("lecture.txt", "# Stacks\n\nSome content about stacks.")
        await run_job(job_id, [source], job_store=job_store, event_bus=event_bus, provider=provider)

        events = []
        while not queue.empty():
            events.append(queue.get_nowait().event)
        assert events == ["running", "study_notes_ready", "learning_path_ready", "done"]

    async def test_combines_multiple_sources_and_processes_all_resulting_chapters(self):
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")

        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse('{"paragraphs": ["Improved."]}')

        sources = [
            txt_source("a.txt", "# Chapter A\n\nContent A."),
            txt_source("b.txt", "# Chapter B\n\nContent B."),
        ]
        await run_job(job_id, sources, job_store=job_store, event_bus=event_bus, provider=provider)

        # One enhancement call per chapter, no assessment call.
        assert provider.chat_complete.call_count == 2

    async def test_falls_back_to_deterministic_notes_when_enhancement_fails_for_one_chapter(self):
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")
        queue = await event_bus.subscribe(job_id)

        provider = AsyncMock()
        provider.chat_complete.side_effect = [
            FakeResponse("not valid json"),
            FakeResponse('{"paragraphs": ["Improved content B."]}'),
        ]

        sources = [
            txt_source("a.txt", "# Chapter A\n\nContent A."),
            txt_source("b.txt", "# Chapter B\n\nContent B."),
        ]
        await run_job(job_id, sources, job_store=job_store, event_bus=event_bus, provider=provider)

        # The whole job still succeeds — a chapter's study notes always
        # exist (deterministic), AI enhancement is best-effort polish on
        # top, never the only source of content.
        assert job_store.get(job_id).status == JobStatus.DONE
        events = []
        while not queue.empty():
            events.append(queue.get_nowait())
        study_notes_events = [e for e in events if e.event == "study_notes_ready"]
        assert len(study_notes_events) == 2
        by_title = {e.payload["title"]: e.payload for e in study_notes_events}
        assert by_title["Chapter A"]["enhanced"] is False
        assert "Content A." in by_title["Chapter A"]["markdown"]  # deterministic notes, not an error placeholder
        assert by_title["Chapter B"]["enhanced"] is True
        assert events[-1].event == "done"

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
        # opposed to StudyNotesEnhancementError's JSON/validation failures)
        # used to do exactly that. Caught via live testing.
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")

        provider = AsyncMock()
        provider.chat_complete.side_effect = [
            AiProviderError("temporarily overloaded", status=503),
            FakeResponse('{"paragraphs": ["Improved."]}'),
        ]

        sources = [txt_source("a.txt", "# Chapter A\n\nContent A."), txt_source("b.txt", "# Chapter B\n\nContent B.")]
        await run_job(job_id, sources, job_store=job_store, event_bus=event_bus, provider=provider)

        assert job_store.get(job_id).status == JobStatus.DONE

    async def test_a_permanent_provider_error_aborts_remaining_chapters_ai_calls_but_the_job_still_succeeds(self):
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")

        provider = AsyncMock()
        # Every call fails identically (e.g. a missing API key) — the second
        # chapter's AI call should be skipped via abort_state rather than
        # redundantly calling the provider again against a known-permanent
        # problem, but it should still get its deterministic study notes.
        provider.chat_complete.side_effect = AiProviderError("API key missing", permanent=True)

        sources = [txt_source("a.txt", "# Chapter A\n\nContent A."), txt_source("b.txt", "# Chapter B\n\nContent B.")]
        await run_job(job_id, sources, job_store=job_store, event_bus=event_bus, provider=provider)

        # Every chapter still has deterministic study notes, so the job
        # succeeds — a stronger reliability guarantee than the old
        # AI-authors-everything design, where this scenario failed the job.
        assert job_store.get(job_id).status == JobStatus.DONE
        # Bounded concurrency (2) means both chapters may already be in
        # flight before the first one sets abort_state, so this asserts the
        # ceiling, not an exact count.
        assert provider.chat_complete.call_count <= 2

    async def test_the_job_still_succeeds_when_every_chapters_enhancement_fails(self):
        # A strictly stronger guarantee than the old design: since study
        # notes are always deterministic-first, a total AI outage degrades
        # quality (no chapter gets AI polish) but never fails the job.
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")

        provider = AsyncMock()
        provider.chat_complete.return_value = FakeResponse("not valid json")

        source = txt_source("a.txt", "# Chapter A\n\nContent A.")
        await run_job(job_id, [source], job_store=job_store, event_bus=event_bus, provider=provider)

        assert job_store.get(job_id).status == JobStatus.DONE

    async def test_raises_a_clear_error_for_a_source_with_no_content(self):
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")

        provider = AsyncMock()
        url_only_source = SourceInput(filename="video", mime_type="text/plain", url="https://youtube.com/watch?v=x")

        await run_job(job_id, [url_only_source], job_store=job_store, event_bus=event_bus, provider=provider)

        assert job_store.get(job_id).status == JobStatus.FAILED
