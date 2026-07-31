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
