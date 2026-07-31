"""Per-file-type text extraction — the Python-native replacement for
server/src/services/extract.js's pdf-parse/mammoth/officeparser stack (see
docs/superpowers/specs/2026-07-31-generation-engine-redesign-architecture.md).
Every function takes raw file bytes (never touches disk — matches the
existing app's memory-only upload handling) and returns plain extracted
text; downstream cleaning/structuring is a separate stage.
"""

import io

import pdfplumber
import srt as srt_lib
import webvtt
from docx import Document as DocxDocument
from pptx import Presentation

# Matches extract.js's own MAX_PAGES guard for the same reason: an
# unreasonably large PDF shouldn't make one upload block the pipeline
# indefinitely.
MAX_PDF_PAGES = 60


class UnsupportedSourceTypeError(ValueError):
    pass


def extract_docx_text(buffer: bytes) -> str:
    doc = DocxDocument(io.BytesIO(buffer))
    return "\n\n".join(p.text for p in doc.paragraphs if p.text.strip())


def extract_pptx_text(buffer: bytes) -> str:
    """One paragraph per slide (its shapes' text joined by newlines),
    slides separated by a blank line — mirrors extract.js's per-slide
    grouping so downstream chunk-boundary logic sees the same shape."""
    prs = Presentation(io.BytesIO(buffer))
    slide_texts = []
    for slide in prs.slides:
        parts = [
            shape.text_frame.text.strip()
            for shape in slide.shapes
            if getattr(shape, "has_text_frame", False) and shape.text_frame.text.strip()
        ]
        if parts:
            slide_texts.append("\n".join(parts))
    return "\n\n".join(slide_texts)


def extract_pdf_text(buffer: bytes) -> str:
    texts = []
    with pdfplumber.open(io.BytesIO(buffer)) as pdf:
        for page in pdf.pages[:MAX_PDF_PAGES]:
            text = page.extract_text() or ""
            if text.strip():
                texts.append(text)
    return "\n\n".join(texts)


def extract_txt_text(buffer: bytes) -> str:
    return buffer.decode("utf-8", errors="replace")


def extract_srt_text(buffer: bytes) -> str:
    subtitles = srt_lib.parse(buffer.decode("utf-8", errors="replace"))
    return " ".join(sub.content.replace("\n", " ").strip() for sub in subtitles)


def extract_vtt_text(buffer: bytes) -> str:
    parsed = webvtt.from_string(buffer.decode("utf-8", errors="replace"))
    return " ".join(caption.text.replace("\n", " ").strip() for caption in parsed.captions)


_EXTRACTORS = {
    "docx": extract_docx_text,
    "pptx": extract_pptx_text,
    "pdf": extract_pdf_text,
    "txt": extract_txt_text,
    "md": extract_txt_text,
    "srt": extract_srt_text,
    "vtt": extract_vtt_text,
}


def extract_source_text(source_type: str, buffer: bytes) -> str:
    extractor = _EXTRACTORS.get(source_type)
    if extractor is None:
        raise UnsupportedSourceTypeError(f"Unsupported source type: {source_type}")
    return extractor(buffer)
