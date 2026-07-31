import asyncio

from .models import JobEvent


class EventBus:
    """In-process pub/sub for job progress/results. The interface
    (subscribe/unsubscribe/publish) is deliberately the whole surface a
    caller ever touches — a Redis-pub/sub-backed implementation can replace
    this one later, for real multi-instance deployment, without any caller
    changing (see docs/superpowers/specs/2026-07-31-generation-engine-redesign-architecture.md,
    "architect for it, don't provision it")."""

    def __init__(self) -> None:
        self._subscribers: dict[str, list[asyncio.Queue]] = {}
        self._lock = asyncio.Lock()

    async def subscribe(self, job_id: str) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue()
        async with self._lock:
            self._subscribers.setdefault(job_id, []).append(queue)
        return queue

    async def unsubscribe(self, job_id: str, queue: asyncio.Queue) -> None:
        async with self._lock:
            subscribers = self._subscribers.get(job_id, [])
            if queue in subscribers:
                subscribers.remove(queue)
            if not subscribers:
                self._subscribers.pop(job_id, None)

    async def publish(self, event: JobEvent) -> None:
        async with self._lock:
            subscribers = list(self._subscribers.get(event.job_id, []))
        for queue in subscribers:
            await queue.put(event)
