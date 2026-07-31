"""Ties the pipeline stages together into one end-to-end job — Phase 1 scope
only, per the redesign brief: Study Notes + Learning Path. Quiz/flashcards/
practice/true-false/tutor/glossary/exam-prep/chat are deliberately NOT part
of this flow yet (ai/generation.py's generate_assessment stays implemented
and tested for that later phase, just not called here).

extract -> clean -> parse structure (Stages 1-2, zero AI) -> deterministic
Study Notes per chapter (zero AI) -> AI enhancement of each chapter's prose
in parallel, falling back to the deterministic notes on any failure ->
deterministic Learning Path from the chapter hierarchy (zero AI).

Reliability, per the brief's Step 16: a chapter's study notes ALWAYS exist
(the deterministic builder can't fail) — AI enhancement is best-effort
polish on top, never the only source of a chapter's content. This is a
strictly stronger guarantee than the old "AI authors the chapter, and if
that fails the chapter has nothing" design: the whole job now only fails
when there's genuinely nothing to work with at all (extraction/parsing
itself failed, or the document has zero chapters).
"""

import asyncio
import base64
import logging

from ..ai.gemini_provider import GeminiProvider
from ..ai.generation import StudyNotesEnhancementError, enhance_chapter_prose
from ..ai.retry import AiProviderError
from ..pipeline.extraction import extract_source_text
from ..pipeline.learning_path import build_learning_path
from ..pipeline.structure import Chapter, parse_document
from ..pipeline.study_notes import render_chapter_markdown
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


async def _process_chapter(
    job_id: str, index: int, chapter: Chapter, provider: GeminiProvider, event_bus: EventBus, semaphore: asyncio.Semaphore, abort_state: dict
) -> dict:
    """Always publishes usable study notes for this chapter — the
    deterministic markdown is computed first and used as the fallback for
    every failure path (an in-flight abort, a JSON/validation problem, or a
    raw provider error). `abort_state` mirrors chunkedGeneration.js's shared
    abortState pattern: once one chapter hits a genuinely PERMANENT provider
    error (missing API key, quota exhaustion — something every other
    chapter would fail identically against), every other not-yet-started
    chapter skips its AI call immediately (still publishing its
    deterministic notes) instead of each independently burning a call
    against a problem already known to be unrecoverable."""
    async with semaphore:
        deterministic_markdown = render_chapter_markdown(chapter)

        if abort_state.get("reason"):
            payload = {"index": index, "title": chapter.title, "markdown": deterministic_markdown, "enhanced": False}
            await event_bus.publish(JobEvent(job_id=job_id, event="study_notes_ready", payload=payload))
            return payload

        try:
            enhanced_chapter = await enhance_chapter_prose(chapter, provider=provider)
            payload = {"index": index, "title": chapter.title, "markdown": render_chapter_markdown(enhanced_chapter), "enhanced": True}
        except (StudyNotesEnhancementError, AiProviderError) as err:
            if isinstance(err, AiProviderError) and err.permanent:
                abort_state["reason"] = str(err)
            logger.warning(f"[job {job_id}] chapter {index} ('{chapter.title}') enhancement failed, keeping deterministic notes: {err}")
            payload = {"index": index, "title": chapter.title, "markdown": deterministic_markdown, "enhanced": False}

        await event_bus.publish(JobEvent(job_id=job_id, event="study_notes_ready", payload=payload))
        return payload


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
        if not document.chapters:
            raise RuntimeError("No content could be extracted from the uploaded source(s).")

        semaphore = asyncio.Semaphore(CHAPTER_CONCURRENCY)
        abort_state: dict = {}
        chapter_results = await asyncio.gather(
            *(_process_chapter(job_id, i, chapter, provider, event_bus, semaphore, abort_state) for i, chapter in enumerate(document.chapters))
        )

        # Deterministic — built directly from the chapter hierarchy Stage 2
        # already produced, zero AI, never re-analyzes the source document.
        learning_path = [node.model_dump() for node in build_learning_path(document)]
        await event_bus.publish(JobEvent(job_id=job_id, event="learning_path_ready", payload={"nodes": learning_path}))

        job_store.set_status(job_id, JobStatus.DONE)
        await event_bus.publish(
            JobEvent(job_id=job_id, event="done", payload={"chapters": chapter_results, "keywords": document.keywords, "learning_path": learning_path})
        )
    except Exception as err:
        logger.error(f"[job {job_id}] failed: {err}")
        job_store.set_status(job_id, JobStatus.FAILED)
        await event_bus.publish(JobEvent(job_id=job_id, event="failed", payload={"error": str(err)}))
