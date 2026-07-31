import io

import pytest
from docx import Document as DocxDocument
from pptx import Presentation
from pptx.util import Inches
from reportlab.pdfgen import canvas

from lectureai_engine.pipeline.extraction import (
    UnsupportedSourceTypeError,
    extract_docx_text,
    extract_pdf_text,
    extract_pptx_text,
    extract_source_text,
    extract_srt_text,
    extract_txt_text,
    extract_vtt_text,
)


def _make_docx_bytes(paragraphs: list[str]) -> bytes:
    doc = DocxDocument()
    for p in paragraphs:
        doc.add_paragraph(p)
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def _make_pptx_bytes(slides: list[list[str]]) -> bytes:
    prs = Presentation()
    blank_layout = prs.slide_layouts[6]  # blank layout, no placeholders to fight with
    for slide_lines in slides:
        slide = prs.slides.add_slide(blank_layout)
        for i, line in enumerate(slide_lines):
            box = slide.shapes.add_textbox(Inches(1), Inches(1 + i), Inches(4), Inches(1))
            box.text_frame.text = line
    buf = io.BytesIO()
    prs.save(buf)
    return buf.getvalue()


def _make_pdf_bytes(lines: list[str]) -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf)
    y = 700
    for line in lines:
        c.drawString(50, y, line)
        y -= 20
    c.showPage()
    c.save()
    return buf.getvalue()


class TestExtractDocxText:
    def test_extracts_paragraphs_joined_by_blank_lines(self):
        buffer = _make_docx_bytes(["First paragraph.", "Second paragraph."])
        assert extract_docx_text(buffer) == "First paragraph.\n\nSecond paragraph."

    def test_skips_empty_paragraphs(self):
        buffer = _make_docx_bytes(["Real content.", "", "More content."])
        assert extract_docx_text(buffer) == "Real content.\n\nMore content."


class TestExtractPptxText:
    def test_extracts_one_group_per_slide(self):
        buffer = _make_pptx_bytes([["Slide 1 Title", "Slide 1 body"], ["Slide 2 Title"]])
        result = extract_pptx_text(buffer)
        assert "Slide 1 Title\nSlide 1 body" in result
        assert "Slide 2 Title" in result
        # Two slides, separated by a blank line.
        assert result.count("\n\n") == 1

    def test_skips_slides_with_no_text(self):
        buffer = _make_pptx_bytes([["Only slide with text"], []])
        assert extract_pptx_text(buffer) == "Only slide with text"


class TestExtractPdfText:
    def test_extracts_text_from_a_single_page(self):
        buffer = _make_pdf_bytes(["Hello PDF World.", "Second line of text."])
        result = extract_pdf_text(buffer)
        assert "Hello PDF World." in result
        assert "Second line of text." in result

    def test_joins_multiple_pages_with_blank_line(self):
        buf = io.BytesIO()
        c = canvas.Canvas(buf)
        c.drawString(50, 700, "Page one content.")
        c.showPage()
        c.drawString(50, 700, "Page two content.")
        c.showPage()
        c.save()
        result = extract_pdf_text(buf.getvalue())
        assert "Page one content." in result
        assert "Page two content." in result
        assert "\n\n" in result


class TestExtractTxtText:
    def test_decodes_utf8_bytes(self):
        assert extract_txt_text("Plain text, café.".encode("utf-8")) == "Plain text, café."

    def test_replaces_invalid_bytes_instead_of_raising(self):
        result = extract_txt_text(b"valid \xff\xfe invalid")
        assert "valid" in result
        assert "invalid" in result


class TestExtractSrtText:
    def test_joins_subtitle_content_with_spaces(self):
        srt_text = (
            "1\n00:00:00,000 --> 00:00:02,000\nHello world.\n\n"
            "2\n00:00:02,000 --> 00:00:04,000\nSecond line.\n\n"
        )
        assert extract_srt_text(srt_text.encode("utf-8")) == "Hello world. Second line."

    def test_flattens_multi_line_captions(self):
        srt_text = "1\n00:00:00,000 --> 00:00:02,000\nLine one\nLine two\n\n"
        assert extract_srt_text(srt_text.encode("utf-8")) == "Line one Line two"


class TestExtractVttText:
    def test_joins_caption_text_with_spaces(self):
        vtt_text = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello world.\n\n00:00:02.000 --> 00:00:04.000\nSecond line.\n"
        assert extract_vtt_text(vtt_text.encode("utf-8")) == "Hello world. Second line."


class TestExtractSourceText:
    def test_dispatches_to_the_right_extractor_by_source_type(self):
        assert extract_source_text("txt", b"hello") == "hello"
        assert extract_source_text("md", b"# heading") == "# heading"

    def test_raises_for_an_unsupported_source_type(self):
        with pytest.raises(UnsupportedSourceTypeError):
            extract_source_text("exe", b"whatever")
