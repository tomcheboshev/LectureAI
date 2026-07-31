import base64
from unittest.mock import AsyncMock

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
        provider.chat_complete.assert_called_once()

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
        assert events == ["running", "chapter_ready", "done"]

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

        assert provider.chat_complete.call_count == 2

    async def test_one_chapter_failing_does_not_fail_the_whole_job(self):
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")
        queue = await event_bus.subscribe(job_id)

        provider = AsyncMock()
        provider.chat_complete.side_effect = [
            FakeResponse("not valid json"),
            FakeResponse('{"title": "B", "explanation": "E", "key_points": ["k"]}'),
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

    async def test_raises_a_clear_error_for_a_source_with_no_content(self):
        job_store = InMemoryJobStore()
        event_bus = EventBus()
        job_id = job_store.create(owner_id="u1", package_id="p1")

        provider = AsyncMock()
        url_only_source = SourceInput(filename="video", mime_type="text/plain", url="https://youtube.com/watch?v=x")

        await run_job(job_id, [url_only_source], job_store=job_store, event_bus=event_bus, provider=provider)

        assert job_store.get(job_id).status == JobStatus.FAILED
