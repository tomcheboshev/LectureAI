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
