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
