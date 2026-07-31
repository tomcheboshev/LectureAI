import asyncio
import json

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse

from ..ai.gemini_provider import GeminiProvider
from ..auth import verify_internal_secret
from .events import EventBus
from .models import JobCreatedResponse, JobEvent, JobRequest, JobSnapshot
from .pipeline import run_job
from .store import InMemoryJobStore

router = APIRouter(prefix="/jobs", tags=["jobs"], dependencies=[Depends(verify_internal_secret)])


def get_job_store(request: Request) -> InMemoryJobStore:
    return request.app.state.job_store


def get_event_bus(request: Request) -> EventBus:
    return request.app.state.event_bus


def get_provider(request: Request) -> GeminiProvider:
    return request.app.state.provider


@router.post("", status_code=202, response_model=JobCreatedResponse)
async def create_job(
    request: JobRequest,
    job_store: InMemoryJobStore = Depends(get_job_store),
    event_bus: EventBus = Depends(get_event_bus),
    provider: GeminiProvider = Depends(get_provider),
) -> JobCreatedResponse:
    for source in request.sources:
        if not source.content_base64 and not source.url:
            raise HTTPException(status_code=422, detail=f"Source '{source.filename}' has neither content nor a url.")

    job_id = job_store.create(owner_id=request.owner_id, package_id=request.package_id)
    await event_bus.publish(JobEvent(job_id=job_id, event="queued", payload={}))

    # Fire-and-forget: the API rule this mirrors from the Node app
    # ("Generation is async, not request/response... never make a
    # generation endpoint block until the AI call finishes") — the caller
    # gets the jobId immediately and polls/streams progress separately.
    asyncio.create_task(run_job(job_id, request.sources, job_store=job_store, event_bus=event_bus, provider=provider))

    return JobCreatedResponse(job_id=job_id)


@router.get("/{job_id}", response_model=JobSnapshot)
async def get_job(job_id: str, job_store: InMemoryJobStore = Depends(get_job_store)) -> JobSnapshot:
    snapshot = job_store.get(job_id)
    if snapshot is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    return snapshot


def format_sse_message(event: JobEvent) -> str:
    return f"event: {event.event}\ndata: {json.dumps(event.payload)}\n\n"


async def job_event_generator(job_id: str, event_bus: EventBus):
    """Split out from the route handler so it's testable as a plain async
    generator (subscribe, wait, format, yield, unsubscribe-on-close) without
    needing to drive it through the HTTP/ASGI streaming stack — an infinite
    generator like this one can't be exercised end-to-end through httpx's
    ASGI transport in a test without the test itself hanging waiting for a
    body chunk that never comes until something publishes to it, which is
    exactly the deadlock this split avoids."""
    queue = await event_bus.subscribe(job_id)
    try:
        while True:
            event = await queue.get()
            yield format_sse_message(event)
    finally:
        await event_bus.unsubscribe(job_id, queue)


@router.get("/{job_id}/events")
async def stream_job_events(
    job_id: str,
    job_store: InMemoryJobStore = Depends(get_job_store),
    event_bus: EventBus = Depends(get_event_bus),
) -> StreamingResponse:
    if job_store.get(job_id) is None:
        raise HTTPException(status_code=404, detail="Job not found.")

    return StreamingResponse(job_event_generator(job_id, event_bus), media_type="text/event-stream")
