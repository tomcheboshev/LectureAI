from fastapi import FastAPI

from .ai.gemini_provider import GeminiProvider
from .jobs.events import EventBus
from .jobs.router import router as jobs_router
from .jobs.store import InMemoryJobStore


def create_app() -> FastAPI:
    app = FastAPI(title="LectureAI Generation Engine")
    app.state.job_store = InMemoryJobStore()
    app.state.event_bus = EventBus()
    app.state.provider = GeminiProvider()
    app.include_router(jobs_router)

    @app.get("/health")
    async def health() -> dict:
        return {"status": "ok"}

    return app


app = create_app()
