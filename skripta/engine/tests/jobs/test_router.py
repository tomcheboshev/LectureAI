import asyncio

import pytest
from httpx import ASGITransport, AsyncClient

from lectureai_engine import config
from lectureai_engine.jobs.events import EventBus
from lectureai_engine.jobs.models import JobEvent
from lectureai_engine.jobs.router import format_sse_message, job_event_generator
from lectureai_engine.main import create_app

HEADERS = {"X-Internal-Secret": "test-secret"}


@pytest.fixture(autouse=True)
def fixed_secret(monkeypatch):
    monkeypatch.setattr(config.settings, "internal_shared_secret", "test-secret")


@pytest.fixture
def app():
    return create_app()


@pytest.fixture
def client(app):
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


VALID_PAYLOAD = {
    "ownerId": "u1",
    "packageId": "p1",
    "sources": [{"filename": "a.txt", "mimeType": "text/plain", "bytes": "YWJj"}],
}


async def test_create_job_requires_the_internal_secret(client):
    async with client:
        response = await client.post("/jobs", json=VALID_PAYLOAD)
    assert response.status_code == 401


async def test_create_job_returns_202_and_a_job_id(client):
    async with client:
        response = await client.post("/jobs", json=VALID_PAYLOAD, headers=HEADERS)

    assert response.status_code == 202
    assert "jobId" in response.json()


async def test_create_job_rejects_a_source_with_neither_bytes_nor_url(client):
    payload = {**VALID_PAYLOAD, "sources": [{"filename": "a.txt", "mimeType": "text/plain"}]}
    async with client:
        response = await client.post("/jobs", json=payload, headers=HEADERS)
    assert response.status_code == 422


async def test_create_job_stores_a_snapshot_with_the_right_owner(app, client):
    async with client:
        response = await client.post("/jobs", json=VALID_PAYLOAD, headers=HEADERS)
        job_id = response.json()["jobId"]

    # Not asserting status == "queued": create_job fires the real pipeline
    # as a background task, which can race ahead before this assertion runs
    # (see test_get_job_returns_the_snapshot's comment for the full reasoning).
    snapshot = app.state.job_store.get(job_id)
    assert snapshot.status.value in {"queued", "running", "done", "failed"}
    assert snapshot.owner_id == "u1"


async def test_get_job_returns_the_snapshot(app, client):
    async with client:
        create_response = await client.post("/jobs", json=VALID_PAYLOAD, headers=HEADERS)
        job_id = create_response.json()["jobId"]

        response = await client.get(f"/jobs/{job_id}", headers=HEADERS)

    assert response.status_code == 200
    body = response.json()
    assert body["jobId"] == job_id
    # Not asserting an exact status: create_job fires the real pipeline as a
    # background task (see router.py), which can legitimately race ahead to
    # "failed" (no GEMINI_API_KEY in this test environment) or even "done"
    # before this GET runs — this test's job is the endpoint's shape, not
    # background-task timing (that's test_pipeline.py's job).
    assert body["status"] in {"queued", "running", "done", "failed"}
    assert body["ownerId"] == "u1"


async def test_get_job_returns_404_for_an_unknown_id(client):
    async with client:
        response = await client.get("/jobs/does-not-exist", headers=HEADERS)
    assert response.status_code == 404


async def test_events_stream_returns_404_for_an_unknown_job_id(client):
    async with client:
        response = await client.get("/jobs/does-not-exist/events", headers=HEADERS)
    assert response.status_code == 404


def test_format_sse_message_renders_event_name_and_json_payload():
    message = format_sse_message(JobEvent(job_id="j1", event="chapter_ready", payload={"index": 1}))
    assert message == 'event: chapter_ready\ndata: {"index": 1}\n\n'


async def test_job_event_generator_yields_a_formatted_message_when_published():
    bus = EventBus()
    gen = job_event_generator("job-1", bus)

    # Prime the generator up to its first await point (inside subscribe())
    # by scheduling __anext__() as a task and yielding control once, so
    # publish() below has an actual registered subscriber to deliver to.
    next_message = asyncio.create_task(gen.__anext__())
    await asyncio.sleep(0)
    await bus.publish(JobEvent(job_id="job-1", event="chapter_ready", payload={"index": 1}))

    message = await asyncio.wait_for(next_message, timeout=1)

    assert message == 'event: chapter_ready\ndata: {"index": 1}\n\n'
    await gen.aclose()


async def test_job_event_generator_unsubscribes_on_close():
    bus = EventBus()
    gen = job_event_generator("job-1", bus)
    next_message = asyncio.create_task(gen.__anext__())
    await asyncio.sleep(0)
    await bus.publish(JobEvent(job_id="job-1", event="queued", payload={}))
    # Let the first yield complete so the generator is cleanly suspended
    # again at `await queue.get()` before closing it — calling aclose() while
    # a __anext__() call is still concurrently pending on the same generator
    # raises RuntimeError ("already running").
    await asyncio.wait_for(next_message, timeout=1)

    await gen.aclose()

    # The bus should have no subscribers left for this job once the
    # generator's finally block ran.
    assert bus._subscribers.get("job-1") in (None, [])
