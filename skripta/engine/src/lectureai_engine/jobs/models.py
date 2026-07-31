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
