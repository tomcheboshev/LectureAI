import StructuredLecture from "../../models/StructuredLecture.js";
import { hashCleanedText } from "../../services/structuredLecture.js";
import { extractDocxStructure, extractPptxStructure, extractPdfStructure } from "./layoutExtraction.js";

// Simple frequency/casing heuristic, code-only — the only keyword source
// now that structure detection never calls AI (see
// docs/superpowers/specs/2026-07-30-remove-structure-detection-ai-call-design.md).
// Picks capitalized or 6+ char words appearing 2+ times, excluding a small
// stopword list, capped at 20.
const STOPWORDS = new Set([
  "the", "and", "that", "with", "this", "from", "have", "which", "will", "your",
  "into", "their", "about", "these", "those", "there", "where", "when", "what",
]);
function extractKeywordsFallback(text) {
  const counts = new Map();
  for (const raw of text.match(/[A-Za-z][A-Za-z-]{2,}/g) || []) {
    const word = raw.toLowerCase();
    if (STOPWORDS.has(word)) continue;
    if (word.length < 4 && raw[0] !== raw[0].toUpperCase()) continue;
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([word]) => word);
}

// Wraps already-known, titled sections (from rule-based layout extraction)
// as one chapter per section, each holding a single "prose" block with
// that section's full text — a direct, code-only port of what the
// removed classify-only AI call used to produce structurally, minus
// per-block type classification (nothing downstream reads block type
// today; see the design spec's Decision 1).
// A layout-extracted section can legitimately have no body text at all — a
// title-only slide, two headings with nothing between them, a section
// divider — and StructuredLectureSchema's Block.text is `required: true`
// (an empty string still fails Mongoose's required check). Only emit a
// block when there's real content; an empty `blocks: []` is schema-valid
// and honestly represents "this section has a title but no body," rather
// than crashing the whole save over one contentless section among possibly
// hundreds (a dense slide deck/PDF easily has 100+ layout-detected
// sections — this failed in practice on exactly that kind of document).
function chaptersFromKnownSections(knownSections) {
  return knownSections.map((section) => ({
    // ChapterSchema.title is required — but a layout-extracted section can
    // legitimately have no title: sectionsFromPdfTextItems emits title:null
    // for body text appearing before the document's first detected heading
    // (a preamble/intro paragraph), and sectionsFromPptxAst emits title:null
    // for a slide with body text but no title placeholder. Both are honest,
    // expected outputs of those extractors, not bugs — SectionSchema.title
    // (one level down) is deliberately NOT required and stays the section's
    // real (possibly null) title; only the chapter-level field, which must
    // always be a real string, gets this fallback. Same fallback string
    // chunking.js's groupSectionsIntoChunks already uses for the identical
    // "no detected title" case, for consistency.
    title: section.title || "Untitled section",
    order: section.order,
    sections: [{ title: section.title, order: 0, blocks: section.text?.trim() ? [{ type: "prose", text: section.text }] : [] }],
  }));
}

// Wraps the whole cleaned text as one chapter/section/prose block — the
// deterministic path whenever no rule-based layout signal is available
// (txt/md/srt/vtt/youtube, multi-file uploads, or a single-file layout
// extractor that found no usable headings/threw). Never blocks the upload.
// Same empty-text guard as chaptersFromKnownSections above, for the same
// reason — defensive here since cleanedText should always be non-empty by
// the time this is called, but never worth risking a save failure over.
function singleBlockFallback(cleanedText) {
  return {
    title: "Full material",
    order: 0,
    sections: [{ title: null, order: 0, blocks: cleanedText?.trim() ? [{ type: "prose", text: cleanedText }] : [] }],
  };
}

const LAYOUT_EXTRACTORS = { docx: extractDocxStructure, pptx: extractPptxStructure, pdf: extractPdfStructure };

export async function buildStructuredLecture({ owner, cleanedText, sourceType, fileBuffer, isSingleFile }) {
  const contentHash = hashCleanedText(cleanedText);

  let knownSections = null;
  // Rule-based layout path only applies to single-file PDF/DOCX/PPTX
  // uploads — merging heterogeneous per-file layouts for a multi-file
  // upload is out of scope (matches the original design spec's Global
  // Constraints).
  const layoutExtractor = isSingleFile ? LAYOUT_EXTRACTORS[sourceType] : null;
  if (layoutExtractor && fileBuffer) {
    // The extractors have no internal error handling, and a corrupted/
    // malformed single-file buffer can make mammoth/officeparser/pdfjs-dist
    // throw. Treat a thrown error exactly like a null return (no usable
    // layout signal) so it falls through to the single-block path below
    // instead of propagating out of this function.
    try {
      knownSections = await layoutExtractor(fileBuffer);
    } catch (err) {
      console.warn(`[structure] layout extraction failed, using single-block fallback: ${err.message}`);
      knownSections = null;
    }
  }

  const chapters = knownSections ? chaptersFromKnownSections(knownSections) : [singleBlockFallback(cleanedText)];
  const detectionMethod = knownSections ? "layout" : "heuristic";

  try {
    return await StructuredLecture.create({
      owner,
      contentHash,
      sourceType,
      chapters,
      keywords: extractKeywordsFallback(cleanedText),
      detectionMethod,
      detectionFallback: detectionMethod !== "layout",
    });
  } catch (err) {
    // Two concurrent uploads of identical content by the same user (e.g. a
    // double-click, or two tabs) can both pass the caller's "no existing
    // StructuredLecture" check before either has written one — only one
    // create() wins the {owner,contentHash} unique index, the other gets
    // E11000. That index's own comment calls this race out as expected; this
    // is the actual recovery for it; without it, the losing request's whole
    // generation crashed instead of just reusing the winner's document
    // (equally valid — same owner, same content, same computed chapters).
    if (err.code === 11000) {
      const existing = await StructuredLecture.findOne({ owner, contentHash });
      if (existing) return existing;
    }
    throw err;
  }
}
