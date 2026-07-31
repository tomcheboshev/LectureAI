"""Ties Stages 1-4 together into one end-to-end job: extract -> clean ->
parse structure -> explain each chapter in parallel -> publish an event as
each one completes. Everything up to this file is reusable stage logic;
this is the orchestrator that actually runs when a job is submitted.

Graceful degradation matches the proven Node soft-validation philosophy
(packageValidator.js/recoveryManager.js): one chapter's explanation failing
— whether a JSON/validation problem or a raw provider error — never fails
the whole job on its own; it's reported via a chapter_failed event and the
job still completes with whatever chapters succeeded. The whole job only
fails when there's genuinely nothing to salvage: extraction/parsing itself
failed (no usable document at all), or every single chapter failed.
"""

import asyncio
import base64
import logging

from ..ai.gemini_provider import GeminiProvider
from ..ai.generation import AssessmentGenerationError, ChapterExplanationError, explain_chapter, generate_assessment
from ..ai.retry import AiProviderError
from ..pipeline.extraction import extract_source_text
from ..pipeline.structure import parse_document
from ..pipeline.text_cleaning import clean_extracted_text
from .events import EventBus
from .models import JobEvent, JobStatus, SourceInput
from .store import InMemoryJobStore

logger = logging.getLogger("lectureai_engine")

# Matches chunking.js's CHUNK_CONCURRENCY reasoning: bounded (not unbounded)
# so a large multi-chapter document doesn't fire dozens of AI calls at once
# and blow through provider rate limits before any finish.
CHAPTER_CONCURRENCY = 3

_EXTENSION_TO_SOURCE_TYPE = {"docx": "docx", "pptx": "pptx", "pdf": "pdf", "txt": "txt", "md": "md", "srt": "srt", "vtt": "vtt"}
_MIME_TO_SOURCE_TYPE = {"text/plain": "txt", "text/markdown": "md"}


def _resolve_source_type(filename: str, mime_type: str) -> str:
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext in _EXTENSION_TO_SOURCE_TYPE:
        return _EXTENSION_TO_SOURCE_TYPE[ext]
    if mime_type in _MIME_TO_SOURCE_TYPE:
        return _MIME_TO_SOURCE_TYPE[mime_type]
    raise ValueError(f"Cannot determine source type for '{filename}' ({mime_type})")


async def _process_chapter(job_id: str, index: int, chapter, provider: GeminiProvider, event_bus: EventBus, semaphore: asyncio.Semaphore, abort_state: dict) -> dict:
    """A chapter-level failure (bad JSON, missing fields, *or* a raw
    provider error — network/timeout/quota/auth) must never cascade into
    the whole job failing (asyncio.gather without return_exceptions would
    otherwise propagate the first exception and cancel every other
    in-flight chapter, exactly contradicting this pipeline's stated
    graceful-degradation design). `abort_state` mirrors chunkedGeneration.js's
    shared abortState pattern: once one chapter hits a genuinely PERMANENT
    provider error (missing API key, quota exhaustion — something every
    other chapter would fail identically against), every other
    not-yet-started chapter skips immediately instead of each independently
    burning a call against a problem already known to be unrecoverable."""
    async with semaphore:
        if abort_state.get("reason"):
            return {"ok": False, "index": index, "error": f"skipped — {abort_state['reason']}"}

        try:
            explanation = await explain_chapter(chapter, provider=provider)
            payload = {"index": index, **explanation}
            await event_bus.publish(JobEvent(job_id=job_id, event="chapter_ready", payload=payload))
            return {"ok": True, "index": index, **explanation}
        except (ChapterExplanationError, AiProviderError) as err:
            if isinstance(err, AiProviderError) and err.permanent:
                abort_state["reason"] = str(err)
            logger.warning(f"[job {job_id}] chapter {index} ('{chapter.title}') failed: {err}")
            await event_bus.publish(JobEvent(job_id=job_id, event="chapter_failed", payload={"index": index, "error": str(err)}))
            return {"ok": False, "index": index, "error": str(err)}


async def run_job(
    job_id: str,
    sources: list[SourceInput],
    *,
    job_store: InMemoryJobStore,
    event_bus: EventBus,
    provider: GeminiProvider,
) -> None:
    job_store.set_status(job_id, JobStatus.RUNNING)
    await event_bus.publish(JobEvent(job_id=job_id, event="running", payload={}))

    try:
        cleaned_parts = []
        for source in sources:
            if not source.content_base64:
                raise ValueError(f"Source '{source.filename}': URL sources are not supported yet.")
            source_type = _resolve_source_type(source.filename, source.mime_type)
            raw_bytes = base64.b64decode(source.content_base64)
            text = extract_source_text(source_type, raw_bytes)
            cleaned_parts.append(clean_extracted_text(text))

        document = parse_document("\n\n".join(cleaned_parts))

        semaphore = asyncio.Semaphore(CHAPTER_CONCURRENCY)
        abort_state: dict = {}
        chapter_results = await asyncio.gather(
            *(_process_chapter(job_id, i, chapter, provider, event_bus, semaphore, abort_state) for i, chapter in enumerate(document.chapters))
        )

        # Matches recoveryManager.js's philosophy for its one always-critical
        # section: if literally nothing usable came out (every chapter
        # failed), the job has no content worth shipping and should be
        # reported as failed, not "done" with an empty package. Any partial
        # success — even one working chapter — still completes normally,
        # the same graceful-degradation principle applied at the whole-job
        # level instead of just the per-chapter level.
        if not any(r["ok"] for r in chapter_results):
            raise RuntimeError(abort_state.get("reason") or "Every chapter failed to generate.")

        # Assessment is derived from the successful chapter explanations
        # only — never raw text again (see prompt.py's build_distilled_summary).
        # Matches the Node app's own deferred-assessment philosophy: teaching
        # content alone is already a complete, useful package, so an
        # assessment failure is reported but never fails the whole job.
        assessment = None
        successful_explanations = [r for r in chapter_results if r["ok"]]
        try:
            assessment = await generate_assessment(successful_explanations, provider=provider)
            await event_bus.publish(JobEvent(job_id=job_id, event="assessment_ready", payload=assessment))
        except (AssessmentGenerationError, AiProviderError) as err:
            logger.warning(f"[job {job_id}] assessment generation failed: {err}")
            await event_bus.publish(JobEvent(job_id=job_id, event="assessment_failed", payload={"error": str(err)}))

        job_store.set_status(job_id, JobStatus.DONE)
        await event_bus.publish(
            JobEvent(job_id=job_id, event="done", payload={"chapters": chapter_results, "keywords": document.keywords, "assessment": assessment})
        )
    except Exception as err:
        logger.error(f"[job {job_id}] failed: {err}")
        job_store.set_status(job_id, JobStatus.FAILED)
        await event_bus.publish(JobEvent(job_id=job_id, event="failed", payload={"error": str(err)}))
