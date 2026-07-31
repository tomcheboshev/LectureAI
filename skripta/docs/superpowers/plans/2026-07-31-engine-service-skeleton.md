# Engine Service Skeleton + Inter-Service Job Contract Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stand up the new Python `engine` service (FastAPI) as its own top-level project — job submission, in-memory job store, an in-process pub/sub event bus (Redis-swappable interface), shared-secret auth, and an SSE events endpoint — plus a Node-side HTTP client so the contract is implemented and tested from both ends. This is Delivery Step 1 of `docs/superpowers/specs/2026-07-31-generation-engine-redesign-architecture.md` — no pipeline stages (extraction/parsing/AI/formatting) yet; those are separate later sub-projects.

**Architecture:** `engine/` is a new top-level Python project (sibling to `client/` and `server/`), package `lectureai_engine`, FastAPI app with request-scoped access to an `InMemoryJobStore` and `EventBus` held on `app.state` (not module-level globals, so tests can inject fresh instances). `server/src/engine/client.js` is a thin Node HTTP client implementing the same contract (submit a job, stream its events) for later wiring into the real upload flow.

**Tech Stack:** Python 3.12, FastAPI, Pydantic v2, pydantic-settings, uvicorn, pytest + pytest-asyncio + httpx (Python side); Node's native `fetch` (Node side, no new npm dependency).

## Global Constraints

- No pipeline logic (extraction, parsing, AI calls, formatting) in this sub-project — job creation only stores metadata and publishes a `queued` event; nothing processes a job yet.
- No real Redis/queue infrastructure provisioned — `EventBus`'s interface (`subscribe`/`unsubscribe`/`publish`) is designed so a Redis-pub/sub-backed implementation can replace the in-process one later without changing callers.
- JSON wire contract uses camelCase (`ownerId`, `packageId`, `mimeType`) to match the existing Node/`StudyPackage` API conventions; Python code uses idiomatic snake_case internally via Pydantic aliasing.
- Every internal engine request requires an `X-Internal-Secret` header matching server-side config — no unauthenticated route except `/health`.
- Node's client tests mock `fetch`, matching this codebase's existing pattern of never hitting real networks in tests (see `ai/generation/*.test.js`'s `callAi` mocking).

---

### Task 1: Python project scaffold

**Files:**
- Create: `engine/pyproject.toml`
- Create: `engine/src/lectureai_engine/__init__.py`
- Create: `engine/src/lectureai_engine/main.py`
- Create: `engine/tests/__init__.py`
- Create: `engine/tests/test_health.py`
- Create: `engine/.gitignore`

**Interfaces:**
- Produces: `create_app() -> FastAPI` (`lectureai_engine.main`), an importable, runnable FastAPI app with a `GET /health` route returning `{"status": "ok"}` — no auth required on this one route.

- [ ] **Step 1: Write `pyproject.toml`**

```toml
[project]
name = "lectureai-engine"
version = "0.1.0"
description = "LectureAI generation engine — extraction, structural parsing, AI generation, post-processing."
requires-python = ">=3.12"
dependencies = [
    "fastapi>=0.115",
    "uvicorn[standard]>=0.32",
    "pydantic>=2.9",
    "pydantic-settings>=2.6",
]

[project.optional-dependencies]
dev = [
    "pytest>=8.3",
    "pytest-asyncio>=0.24",
    "httpx>=0.27",
]

[build-system]
requires = ["setuptools>=68"]
build-backend = "setuptools.build_meta"

[tool.setuptools.packages.find]
where = ["src"]

[tool.pytest.ini_options]
asyncio_mode = "auto"
testpaths = ["tests"]
```

- [ ] **Step 2: Write the package `__init__.py` files**

`engine/src/lectureai_engine/__init__.py`:

```python
```

(empty — marks the directory as a package)

`engine/tests/__init__.py`:

```python
```

(empty)

- [ ] **Step 3: Write `main.py`**

```python
from fastapi import FastAPI


def create_app() -> FastAPI:
    app = FastAPI(title="LectureAI Generation Engine")

    @app.get("/health")
    async def health() -> dict:
        return {"status": "ok"}

    return app


app = create_app()
```

- [ ] **Step 4: Write the failing test**

`engine/tests/test_health.py`:

```python
from httpx import ASGITransport, AsyncClient

from lectureai_engine.main import create_app


async def test_health_returns_ok():
    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
```

- [ ] **Step 5: Write `.gitignore`**

```
.venv/
__pycache__/
*.egg-info/
.pytest_cache/
```

- [ ] **Step 6: Create a virtual environment and install the package**

Run (from `engine/`):
```bash
python -m venv .venv
```
Then (Windows Git Bash):
```bash
.venv/Scripts/python.exe -m pip install -e ".[dev]"
```
Expected: FastAPI, uvicorn, pydantic, pydantic-settings, pytest, pytest-asyncio, httpx all install cleanly; `lectureai-engine` installs in editable mode.

- [ ] **Step 7: Run the test to verify it passes**

Run: `.venv/Scripts/python.exe -m pytest tests/test_health.py -v` (from `engine/`)
Expected: PASS (1 test).

- [ ] **Step 8: Commit**

```bash
git add engine/pyproject.toml engine/src engine/tests engine/.gitignore
git commit -m "feat: scaffold the Python generation-engine service"
```

---

### Task 2: Job models

**Files:**
- Create: `engine/src/lectureai_engine/jobs/__init__.py`
- Create: `engine/src/lectureai_engine/jobs/models.py`
- Create: `engine/tests/jobs/__init__.py`
- Create: `engine/tests/jobs/test_models.py`

**Interfaces:**
- Produces: `SourceInput`, `JobOptions`, `JobRequest`, `JobCreatedResponse`, `JobSnapshot`, `JobEvent`, `JobStatus` (all in `lectureai_engine.jobs.models`) — the typed wire contract every later task builds on. `CamelModel` (base class, `alias_generator` to camelCase) also lives here since nothing else needs it yet.

- [ ] **Step 1: Write the failing tests**

`engine/tests/jobs/__init__.py`: (empty)

`engine/tests/jobs/test_models.py`:

```python
import pytest
from pydantic import ValidationError

from lectureai_engine.jobs.models import JobEvent, JobRequest, JobStatus, SourceInput


def test_source_input_accepts_camelcase_wire_format_with_bytes_field():
    source = SourceInput.model_validate({"filename": "lecture.pdf", "mimeType": "application/pdf", "bytes": "YWJj"})
    assert source.filename == "lecture.pdf"
    assert source.mime_type == "application/pdf"
    assert source.content_base64 == "YWJj"


def test_source_input_accepts_a_url_instead_of_bytes():
    source = SourceInput.model_validate({"filename": "video", "mimeType": "text/plain", "url": "https://youtube.com/watch?v=x"})
    assert source.url == "https://youtube.com/watch?v=x"
    assert source.content_base64 is None


def test_job_request_accepts_full_camelcase_payload():
    request = JobRequest.model_validate(
        {
            "ownerId": "u1",
            "packageId": "p1",
            "sources": [{"filename": "a.txt", "mimeType": "text/plain", "bytes": "YWJj"}],
            "options": {"videoTitle": "Intro to Stacks", "subject": "CS"},
        }
    )
    assert request.owner_id == "u1"
    assert request.package_id == "p1"
    assert request.sources[0].filename == "a.txt"
    assert request.options.video_title == "Intro to Stacks"


def test_job_request_defaults_options_when_omitted():
    request = JobRequest.model_validate({"ownerId": "u1", "packageId": "p1", "sources": []})
    assert request.options.video_title is None


def test_job_request_rejects_missing_required_fields():
    with pytest.raises(ValidationError):
        JobRequest.model_validate({"packageId": "p1", "sources": []})


def test_job_status_values():
    assert JobStatus.QUEUED == "queued"
    assert JobStatus.RUNNING == "running"
    assert JobStatus.DONE == "done"
    assert JobStatus.FAILED == "failed"


def test_job_event_defaults_payload_to_empty_dict():
    event = JobEvent(job_id="j1", event="queued")
    assert event.payload == {}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `.venv/Scripts/python.exe -m pytest tests/jobs/test_models.py -v` (from `engine/`)
Expected: FAIL — `ModuleNotFoundError: No module named 'lectureai_engine.jobs'`.

- [ ] **Step 3: Write `models.py`**

```python
from enum import Enum

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel


class CamelModel(BaseModel):
    """Base for every wire-facing model: Python attributes stay snake_case,
    JSON in/out uses camelCase, matching the rest of the app's API convention."""

    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class JobStatus(str, Enum):
    QUEUED = "queued"
    RUNNING = "running"
    DONE = "done"
    FAILED = "failed"


class SourceInput(CamelModel):
    filename: str
    mime_type: str
    # Explicit alias overrides the model's camelCase auto-alias — the wire
    # field is literally "bytes", not "bytesBase64"; `bytes` itself is a
    # Python builtin name, so the Python attribute is content_base64.
    content_base64: str | None = Field(default=None, alias="bytes")
    url: str | None = None


class JobOptions(CamelModel):
    video_title: str | None = None
    subject: str | None = None
    difficulty: str | None = None


class JobRequest(CamelModel):
    owner_id: str
    package_id: str
    sources: list[SourceInput]
    options: JobOptions = Field(default_factory=JobOptions)


class JobCreatedResponse(CamelModel):
    job_id: str


class JobSnapshot(CamelModel):
    job_id: str
    status: JobStatus
    owner_id: str
    package_id: str


class JobEvent(BaseModel):
    # Internal pub/sub shape, not sent over the wire as JSON directly (the
    # SSE router renders it into "event:"/"data:" lines itself) — plain
    # snake_case, no camelCase aliasing needed.
    job_id: str
    event: str
    payload: dict = Field(default_factory=dict)
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `.venv/Scripts/python.exe -m pytest tests/jobs/test_models.py -v` (from `engine/`)
Expected: PASS (7 tests).

- [ ] **Step 5: Commit**

```bash
git add engine/src/lectureai_engine/jobs/__init__.py engine/src/lectureai_engine/jobs/models.py engine/tests/jobs
git commit -m "feat: add engine job wire-contract models"
```

---

### Task 3: In-memory job store

**Files:**
- Create: `engine/src/lectureai_engine/jobs/store.py`
- Create: `engine/tests/jobs/test_store.py`

**Interfaces:**
- Consumes: `JobStatus`, `JobSnapshot` from `lectureai_engine.jobs.models` (Task 2).
- Produces: `InMemoryJobStore` with `create(owner_id: str, package_id: str) -> str`, `get(job_id: str) -> JobSnapshot | None`, `set_status(job_id: str, status: JobStatus) -> None`.

- [ ] **Step 1: Write the failing tests**

`engine/tests/jobs/test_store.py`:

```python
from lectureai_engine.jobs.models import JobStatus
from lectureai_engine.jobs.store import InMemoryJobStore


def test_create_returns_a_job_id_and_stores_a_queued_snapshot():
    store = InMemoryJobStore()
    job_id = store.create(owner_id="u1", package_id="p1")

    snapshot = store.get(job_id)
    assert snapshot is not None
    assert snapshot.job_id == job_id
    assert snapshot.status == JobStatus.QUEUED
    assert snapshot.owner_id == "u1"
    assert snapshot.package_id == "p1"


def test_get_returns_none_for_an_unknown_job_id():
    store = InMemoryJobStore()
    assert store.get("does-not-exist") is None


def test_set_status_updates_the_snapshot():
    store = InMemoryJobStore()
    job_id = store.create(owner_id="u1", package_id="p1")

    store.set_status(job_id, JobStatus.RUNNING)

    assert store.get(job_id).status == JobStatus.RUNNING


def test_set_status_on_an_unknown_job_id_is_a_safe_no_op():
    store = InMemoryJobStore()
    store.set_status("does-not-exist", JobStatus.RUNNING)  # must not raise


def test_two_created_jobs_get_distinct_ids():
    store = InMemoryJobStore()
    first = store.create(owner_id="u1", package_id="p1")
    second = store.create(owner_id="u1", package_id="p2")
    assert first != second
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `.venv/Scripts/python.exe -m pytest tests/jobs/test_store.py -v` (from `engine/`)
Expected: FAIL — `ModuleNotFoundError: No module named 'lectureai_engine.jobs.store'`.

- [ ] **Step 3: Write `store.py`**

```python
import threading
import uuid

from .models import JobSnapshot, JobStatus


class InMemoryJobStore:
    """The in-process placeholder for what a real deployment would back with
    Redis/a database — same three-method surface either way, so swapping the
    backing store later doesn't change any caller."""

    def __init__(self) -> None:
        self._jobs: dict[str, JobSnapshot] = {}
        self._lock = threading.Lock()

    def create(self, owner_id: str, package_id: str) -> str:
        job_id = str(uuid.uuid4())
        with self._lock:
            self._jobs[job_id] = JobSnapshot(job_id=job_id, status=JobStatus.QUEUED, owner_id=owner_id, package_id=package_id)
        return job_id

    def get(self, job_id: str) -> JobSnapshot | None:
        with self._lock:
            return self._jobs.get(job_id)

    def set_status(self, job_id: str, status: JobStatus) -> None:
        with self._lock:
            existing = self._jobs.get(job_id)
            if existing is not None:
                self._jobs[job_id] = existing.model_copy(update={"status": status})
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `.venv/Scripts/python.exe -m pytest tests/jobs/test_store.py -v` (from `engine/`)
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add engine/src/lectureai_engine/jobs/store.py engine/tests/jobs/test_store.py
git commit -m "feat: add in-memory job store"
```

---

### Task 4: Event bus

**Files:**
- Create: `engine/src/lectureai_engine/jobs/events.py`
- Create: `engine/tests/jobs/test_events.py`

**Interfaces:**
- Consumes: `JobEvent` from `lectureai_engine.jobs.models` (Task 2).
- Produces: `EventBus` with `async subscribe(job_id: str) -> asyncio.Queue`, `async unsubscribe(job_id: str, queue: asyncio.Queue) -> None`, `async publish(event: JobEvent) -> None`.

- [ ] **Step 1: Write the failing tests**

`engine/tests/jobs/test_events.py`:

```python
import asyncio

from lectureai_engine.jobs.events import EventBus
from lectureai_engine.jobs.models import JobEvent


async def test_a_subscriber_receives_a_published_event_for_its_job_id():
    bus = EventBus()
    queue = await bus.subscribe("job-1")

    await bus.publish(JobEvent(job_id="job-1", event="queued", payload={}))

    received = await asyncio.wait_for(queue.get(), timeout=1)
    assert received.event == "queued"


async def test_a_subscriber_does_not_receive_events_for_a_different_job_id():
    bus = EventBus()
    queue = await bus.subscribe("job-1")

    await bus.publish(JobEvent(job_id="job-2", event="queued", payload={}))

    assert queue.empty()


async def test_multiple_subscribers_to_the_same_job_id_each_receive_the_event():
    bus = EventBus()
    first = await bus.subscribe("job-1")
    second = await bus.subscribe("job-1")

    await bus.publish(JobEvent(job_id="job-1", event="chapter_ready", payload={"index": 1}))

    assert (await asyncio.wait_for(first.get(), timeout=1)).payload == {"index": 1}
    assert (await asyncio.wait_for(second.get(), timeout=1)).payload == {"index": 1}


async def test_unsubscribe_stops_further_delivery():
    bus = EventBus()
    queue = await bus.subscribe("job-1")
    await bus.unsubscribe("job-1", queue)

    await bus.publish(JobEvent(job_id="job-1", event="queued", payload={}))

    assert queue.empty()


async def test_publishing_with_no_subscribers_does_not_raise():
    bus = EventBus()
    await bus.publish(JobEvent(job_id="job-nobody-is-listening", event="queued", payload={}))
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `.venv/Scripts/python.exe -m pytest tests/jobs/test_events.py -v` (from `engine/`)
Expected: FAIL — `ModuleNotFoundError: No module named 'lectureai_engine.jobs.events'`.

- [ ] **Step 3: Write `events.py`**

```python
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
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `.venv/Scripts/python.exe -m pytest tests/jobs/test_events.py -v` (from `engine/`)
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add engine/src/lectureai_engine/jobs/events.py engine/tests/jobs/test_events.py
git commit -m "feat: add in-process pub/sub event bus for job progress"
```

---

### Task 5: Config + internal-secret auth

**Files:**
- Create: `engine/src/lectureai_engine/config.py`
- Create: `engine/src/lectureai_engine/auth.py`
- Create: `engine/tests/test_auth.py`

**Interfaces:**
- Produces: `settings` (a `Settings` instance, `lectureai_engine.config`) reading `ENGINE_INTERNAL_SHARED_SECRET`/`ENGINE_HOST`/`ENGINE_PORT` from the environment; `verify_internal_secret` (a FastAPI dependency, `lectureai_engine.auth`) raising `401` when the `X-Internal-Secret` header doesn't match `settings.internal_shared_secret`.

- [ ] **Step 1: Write the failing test**

`engine/tests/test_auth.py`:

```python
import pytest
from fastapi import FastAPI, Depends
from httpx import ASGITransport, AsyncClient

from lectureai_engine.auth import verify_internal_secret
from lectureai_engine import config


@pytest.fixture(autouse=True)
def fixed_secret(monkeypatch):
    monkeypatch.setattr(config.settings, "internal_shared_secret", "test-secret")


def _protected_app() -> FastAPI:
    app = FastAPI()

    @app.get("/protected", dependencies=[Depends(verify_internal_secret)])
    async def protected() -> dict:
        return {"ok": True}

    return app


async def test_rejects_a_request_with_no_secret_header():
    app = _protected_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/protected")
    assert response.status_code == 401


async def test_rejects_a_request_with_the_wrong_secret():
    app = _protected_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/protected", headers={"X-Internal-Secret": "wrong"})
    assert response.status_code == 401


async def test_accepts_a_request_with_the_correct_secret():
    app = _protected_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/protected", headers={"X-Internal-Secret": "test-secret"})
    assert response.status_code == 200
    assert response.json() == {"ok": True}
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `.venv/Scripts/python.exe -m pytest tests/test_auth.py -v` (from `engine/`)
Expected: FAIL — `ModuleNotFoundError: No module named 'lectureai_engine.auth'`.

- [ ] **Step 3: Write `config.py`**

```python
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="ENGINE_")

    internal_shared_secret: str = "dev-secret-change-me"
    host: str = "0.0.0.0"
    port: int = 8000


settings = Settings()
```

- [ ] **Step 4: Write `auth.py`**

```python
from fastapi import Header, HTTPException, status

from .config import settings


async def verify_internal_secret(x_internal_secret: str = Header(default="")) -> None:
    if x_internal_secret != settings.internal_shared_secret:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or missing internX-Internal-Secret header.")
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `.venv/Scripts/python.exe -m pytest tests/test_auth.py -v` (from `engine/`)
Expected: PASS (3 tests).

- [ ] **Step 6: Commit**

```bash
git add engine/src/lectureai_engine/config.py engine/src/lectureai_engine/auth.py engine/tests/test_auth.py
git commit -m "feat: add engine config and internal-secret auth dependency"
```

---

### Task 6: Jobs router — POST /jobs, GET /jobs/{id}, GET /jobs/{id}/events

**Files:**
- Create: `engine/src/lectureai_engine/jobs/router.py`
- Modify: `engine/src/lectureai_engine/main.py`
- Create: `engine/tests/jobs/test_router.py`

**Interfaces:**
- Consumes: `JobRequest`, `JobCreatedResponse`, `JobSnapshot`, `JobEvent`, `JobStatus` (Task 2); `InMemoryJobStore` (Task 3); `EventBus` (Task 4); `verify_internal_secret` (Task 5).
- Produces: `router` (`APIRouter`, `lectureai_engine.jobs.router`), mounted at `/jobs`. `create_app()` now sets `app.state.job_store`/`app.state.event_bus` — tests reach them via `app.state` directly instead of module-level globals.

- [ ] **Step 1: Write the failing tests**

`engine/tests/jobs/test_router.py`:

```python
import asyncio
import json

import pytest
from httpx import ASGITransport, AsyncClient

from lectureai_engine import config
from lectureai_engine.jobs.models import JobEvent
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


async def test_create_job_stores_a_queued_snapshot(app, client):
    async with client:
        response = await client.post("/jobs", json=VALID_PAYLOAD, headers=HEADERS)
        job_id = response.json()["jobId"]

    snapshot = app.state.job_store.get(job_id)
    assert snapshot.status.value == "queued"
    assert snapshot.owner_id == "u1"


async def test_get_job_returns_the_snapshot(app, client):
    async with client:
        create_response = await client.post("/jobs", json=VALID_PAYLOAD, headers=HEADERS)
        job_id = create_response.json()["jobId"]

        response = await client.get(f"/jobs/{job_id}", headers=HEADERS)

    assert response.status_code == 200
    body = response.json()
    assert body["jobId"] == job_id
    assert body["status"] == "queued"
    assert body["ownerId"] == "u1"


async def test_get_job_returns_404_for_an_unknown_id(client):
    async with client:
        response = await client.get("/jobs/does-not-exist", headers=HEADERS)
    assert response.status_code == 404


async def test_events_stream_delivers_a_published_event(app):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        create_response = await client.post("/jobs", json=VALID_PAYLOAD, headers=HEADERS)
        job_id = create_response.json()["jobId"]

        async with client.stream("GET", f"/jobs/{job_id}/events", headers=HEADERS) as response:
            assert response.status_code == 200
            lines = response.aiter_lines()

            # First event is the "queued" one the create handler already
            # published — a late subscriber to a fresh job reliably catches
            # it because the handler awaits event_bus.publish() (which
            # itself awaits queue.put()) before returning the HTTP response,
            # but this stream only opens AFTER that response is received, so
            # we publish a second, distinguishable event to assert against
            # instead of racing the first one.
            await app.state.event_bus.publish(JobEvent(job_id=job_id, event="chapter_ready", payload={"index": 1}))

            event_line = await asyncio.wait_for(lines.__anext__(), timeout=2)
            data_line = await asyncio.wait_for(lines.__anext__(), timeout=2)

    assert event_line == "event: chapter_ready"
    assert json.loads(data_line.removeprefix("data: ")) == {"index": 1}


async def test_events_stream_returns_404_for_an_unknown_job_id(client):
    async with client:
        response = await client.get("/jobs/does-not-exist/events", headers=HEADERS)
    assert response.status_code == 404
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `.venv/Scripts/python.exe -m pytest tests/jobs/test_router.py -v` (from `engine/`)
Expected: FAIL — `ModuleNotFoundError: No module named 'lectureai_engine.jobs.router'`.

- [ ] **Step 3: Write `router.py`**

```python
import json

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse

from ..auth import verify_internal_secret
from .events import EventBus
from .models import JobCreatedResponse, JobEvent, JobRequest, JobSnapshot
from .store import InMemoryJobStore

router = APIRouter(prefix="/jobs", tags=["jobs"], dependencies=[Depends(verify_internal_secret)])


def get_job_store(request: Request) -> InMemoryJobStore:
    return request.app.state.job_store


def get_event_bus(request: Request) -> EventBus:
    return request.app.state.event_bus


@router.post("", status_code=202, response_model=JobCreatedResponse)
async def create_job(
    request: JobRequest,
    job_store: InMemoryJobStore = Depends(get_job_store),
    event_bus: EventBus = Depends(get_event_bus),
) -> JobCreatedResponse:
    for source in request.sources:
        if not source.content_base64 and not source.url:
            raise HTTPException(status_code=422, detail=f"Source '{source.filename}' has neither content nor a url.")

    job_id = job_store.create(owner_id=request.owner_id, package_id=request.package_id)
    await event_bus.publish(JobEvent(job_id=job_id, event="queued", payload={}))
    return JobCreatedResponse(job_id=job_id)


@router.get("/{job_id}", response_model=JobSnapshot)
async def get_job(job_id: str, job_store: InMemoryJobStore = Depends(get_job_store)) -> JobSnapshot:
    snapshot = job_store.get(job_id)
    if snapshot is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    return snapshot


@router.get("/{job_id}/events")
async def stream_job_events(
    job_id: str,
    job_store: InMemoryJobStore = Depends(get_job_store),
    event_bus: EventBus = Depends(get_event_bus),
) -> StreamingResponse:
    if job_store.get(job_id) is None:
        raise HTTPException(status_code=404, detail="Job not found.")

    queue = await event_bus.subscribe(job_id)

    async def event_generator():
        try:
            while True:
                event = await queue.get()
                yield f"event: {event.event}\ndata: {json.dumps(event.payload)}\n\n"
        finally:
            await event_bus.unsubscribe(job_id, queue)

    return StreamingResponse(event_generator(), media_type="text/event-stream")
```

- [ ] **Step 4: Wire the router and per-app state into `main.py`**

Replace the entire contents of `engine/src/lectureai_engine/main.py` with:

```python
from fastapi import FastAPI

from .jobs.events import EventBus
from .jobs.router import router as jobs_router
from .jobs.store import InMemoryJobStore


def create_app() -> FastAPI:
    app = FastAPI(title="LectureAI Generation Engine")
    app.state.job_store = InMemoryJobStore()
    app.state.event_bus = EventBus()
    app.include_router(jobs_router)

    @app.get("/health")
    async def health() -> dict:
        return {"status": "ok"}

    return app


app = create_app()
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `.venv/Scripts/python.exe -m pytest tests/jobs/test_router.py -v` (from `engine/`)
Expected: PASS (8 tests).

- [ ] **Step 6: Run the full engine test suite**

Run: `.venv/Scripts/python.exe -m pytest -v` (from `engine/`)
Expected: PASS (all tests from Tasks 1-6).

- [ ] **Step 7: Commit**

```bash
git add engine/src/lectureai_engine/jobs/router.py engine/src/lectureai_engine/main.py engine/tests/jobs/test_router.py
git commit -m "feat: add jobs router (create/get/stream events)"
```

---

### Task 7: Node-side engine client

**Files:**
- Create: `server/src/engine/client.js`
- Create: `server/src/engine/client.test.js`

**Interfaces:**
- Produces: `submitJob({ownerId, packageId, sources, options}) -> Promise<string>` (returns `jobId`), `getJob(jobId) -> Promise<object>`, `subscribeToJobEvents(jobId, onEvent) -> {close(): void}` (`onEvent` called with `{event: string, payload: object}` per SSE message) — all in `server/src/engine/client.js`. Not wired into any route yet (that's a later sub-project, per the architecture proposal's Delivery Step 6) — this task proves the contract is implemented correctly on the Node side, verified by its own tests against a mocked `fetch`.

- [ ] **Step 1: Write the failing tests**

`server/src/engine/client.test.js`:

```js
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

describe("engine client", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.ENGINE_BASE_URL = "http://engine.test";
    process.env.ENGINE_INTERNAL_SECRET = "test-secret";
    vi.resetModules();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe("submitJob", () => {
    it("posts to /jobs with the internal secret header and returns the jobId", async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ jobId: "job-123" }),
      });
      vi.stubGlobal("fetch", fetchMock);

      const { submitJob } = await import("./client.js");
      const jobId = await submitJob({ ownerId: "u1", packageId: "p1", sources: [{ filename: "a.txt", mimeType: "text/plain", bytes: "YWJj" }] });

      expect(jobId).toBe("job-123");
      expect(fetchMock).toHaveBeenCalledWith(
        "http://engine.test/jobs",
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({ "X-Internal-Secret": "test-secret", "Content-Type": "application/json" }),
        })
      );
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body).toEqual({ ownerId: "u1", packageId: "p1", sources: [{ filename: "a.txt", mimeType: "text/plain", bytes: "YWJj" }], options: undefined });
    });

    it("throws a descriptive error when the engine rejects the request", async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: false,
        status: 422,
        json: async () => ({ detail: "Source 'a.txt' has neither content nor a url." }),
      });
      vi.stubGlobal("fetch", fetchMock);

      const { submitJob } = await import("./client.js");
      await expect(submitJob({ ownerId: "u1", packageId: "p1", sources: [] })).rejects.toThrow(/neither content nor a url/);
    });
  });

  describe("getJob", () => {
    it("gets /jobs/:id with the internal secret header", async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ jobId: "job-123", status: "queued", ownerId: "u1", packageId: "p1" }),
      });
      vi.stubGlobal("fetch", fetchMock);

      const { getJob } = await import("./client.js");
      const snapshot = await getJob("job-123");

      expect(snapshot.status).toBe("queued");
      expect(fetchMock).toHaveBeenCalledWith("http://engine.test/jobs/job-123", expect.objectContaining({ headers: expect.objectContaining({ "X-Internal-Secret": "test-secret" }) }));
    });
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd server && npx vitest run src/engine/client.test.js`
Expected: FAIL — `Cannot find module './client.js'`.

- [ ] **Step 3: Write `client.js`**

```js
// HTTP client for the Python generation-engine service (see
// docs/superpowers/specs/2026-07-31-generation-engine-redesign-architecture.md).
// Not wired into any route yet — this is the contract's Node-side
// implementation, proven by its own tests; the real upload flow starts
// calling this once the engine's pipeline stages exist (Delivery Step 6).

function baseUrl() {
  return process.env.ENGINE_BASE_URL || "http://127.0.0.1:8000";
}

function authHeaders() {
  return { "X-Internal-Secret": process.env.ENGINE_INTERNAL_SECRET || "" };
}

export async function submitJob({ ownerId, packageId, sources, options }) {
  const res = await fetch(`${baseUrl()}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ ownerId, packageId, sources, options }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`engine job submission failed (${res.status}): ${body.detail || "unknown error"}`);
  }
  const data = await res.json();
  return data.jobId;
}

export async function getJob(jobId) {
  const res = await fetch(`${baseUrl()}/jobs/${jobId}`, { headers: authHeaders() });
  if (!res.ok) {
    throw new Error(`engine job lookup failed (${res.status})`);
  }
  return res.json();
}

// Hand-rolled SSE line parser over fetch's readable stream — Node has no
// built-in EventSource (that's a browser API) and this app's convention is
// to avoid a new dependency for something this small (see FRIENDLY_MESSAGES/
// jsonRepair.js's own precedent of hand-rolled parsing over pulling in a
// library for a narrow, well-understood text format).
export function subscribeToJobEvents(jobId, onEvent) {
  const controller = new AbortController();

  (async () => {
    const res = await fetch(`${baseUrl()}/jobs/${jobId}/events`, { headers: authHeaders(), signal: controller.signal });
    if (!res.ok || !res.body) return;

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    let pendingEvent = null;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffered += decoder.decode(value, { stream: true });
        const lines = buffered.split("\n");
        buffered = lines.pop() || "";
        for (const line of lines) {
          if (line.startsWith("event: ")) {
            pendingEvent = line.slice(7);
          } else if (line.startsWith("data: ") && pendingEvent) {
            onEvent({ event: pendingEvent, payload: JSON.parse(line.slice(6)) });
            pendingEvent = null;
          }
        }
      }
    } catch (err) {
      if (err.name !== "AbortError") throw err;
    }
  })();

  return { close: () => controller.abort() };
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd server && npx vitest run src/engine/client.test.js`
Expected: PASS (3 tests).

- [ ] **Step 5: Run the full backend suite to confirm no regressions**

Run: `cd server && npx vitest run`
Expected: PASS (all existing tests + 3 new ones).

- [ ] **Step 6: Commit**

```bash
git add server/src/engine/client.js server/src/engine/client.test.js
git commit -m "feat: add Node-side HTTP client for the engine service contract"
```

---

## Deviation From Plan (discovered during Task 6 execution)

The plan's original `stream_job_events` inlined its `event_generator()` closure and tested it by opening a
real HTTP stream through httpx's `ASGITransport` and publishing an event mid-stream. In practice this hung
indefinitely: `async with client.stream(...) as response:` never returned control at all (confirmed via a
standalone diagnostic script — the hang was before `response.status_code` was even reachable), a real
limitation of driving an infinite SSE generator through that transport in this environment, not a bug in the
endpoint logic. Fixed by extracting `format_sse_message()` (pure) and `job_event_generator()` (a plain async
generator taking `job_id`/`event_bus` directly) out of the route handler, tested directly as Python objects
— `asyncio.create_task` + `asyncio.sleep(0)` to prime the generator to its first await point, then publish
and await the pending task — with no HTTP/ASGI streaming involved. The route handler itself still returns a
`StreamingResponse(job_event_generator(...))` unchanged; only *how it's tested* changed. The 404 case is
still tested through the real HTTP client since it returns immediately (no streaming).

## Self-Review Notes (completed during plan writing)

- **Spec coverage**: Delivery Step 1 from the architecture proposal ("engine service skeleton + inter-service job contract") maps to Tasks 1-7 — service scaffold, wire-contract models, storage, eventing, auth, the router tying them together, and the Node-side contract implementation. No pipeline-stage logic is included, matching the proposal's own sequencing (Stage 1-4 are separate, later sub-projects).
- **Placeholder scan**: none found — every step has complete, runnable code.
- **Type consistency**: `JobStatus`/`JobSnapshot`/`JobEvent`/`JobRequest` field names are used identically across Tasks 2-6; `app.state.job_store`/`app.state.event_bus` (Task 6) match the `get_job_store`/`get_event_bus` dependency providers exactly; the Node client's wire shape (`ownerId`/`packageId`/`sources`/`options`, `bytes`/`mimeType` per source) matches `JobRequest`/`SourceInput`'s camelCase aliases exactly.
