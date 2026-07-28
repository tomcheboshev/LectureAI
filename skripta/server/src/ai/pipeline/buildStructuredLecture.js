import StructuredLecture from "../../models/StructuredLecture.js";
import { hashCleanedText } from "../../services/structuredLecture.js";
import { extractDocxStructure, extractPptxStructure, extractPdfStructure } from "./layoutExtraction.js";
import { detectStructureAndClassify } from "./structureDetectionAi.js";

// Simple frequency/casing heuristic, code-only (design spec: "keywords:
// code-only, simple frequency/casing heuristics — no AI") — used only as a
// fallback when the AI call itself failed (the AI path's own "keywords"
// output, Task 7, is preferred whenever available since it's genuinely
// better). Picks capitalized or 6+ char words appearing 2+ times, excluding
// a small stopword list, capped at 20.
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

// Wraps the whole cleaned text as one chapter/section/prose block — the
// safe fallback shape when the AI structure call fails (design spec's Error
// Handling section). Never blocks the upload.
function singleBlockFallback(cleanedText) {
  return {
    chapters: [
      {
        title: "Full material",
        order: 0,
        sections: [{ title: null, order: 0, blocks: [{ type: "prose", text: cleanedText }] }],
      },
    ],
    keywords: extractKeywordsFallback(cleanedText),
  };
}

// Normalizes detectStructureAndClassify's {chapters: [{title, sections}]}
// (no `order` on chapters/sections in that shape — Task 7's AI response
// schema doesn't ask the model for explicit order integers, since JSON
// array position already IS the order) into the StructuredLecture model's
// shape, which does store explicit `order` fields (so a later
// chapter/section can be independently regenerated and re-inserted at the
// right position — a future sub-project's concern, but the schema needs
// the field now since Task 1 already declared it as required).
function withOrder(chapters) {
  return chapters.map((ch, ci) => ({
    title: ch.title,
    order: ci,
    sections: (ch.sections || []).map((s, si) => ({
      title: s.title ?? null,
      order: si,
      blocks: s.blocks || [],
    })),
  }));
}

const LAYOUT_EXTRACTORS = { docx: extractDocxStructure, pptx: extractPptxStructure, pdf: extractPdfStructure };

export async function buildStructuredLecture({ owner, cleanedText, sourceType, fileBuffer, isSingleFile }, ctx) {
  const contentHash = hashCleanedText(cleanedText);

  let knownSections = null;
  let detectionMethod = "ai";
  // Rule-based layout path only applies to single-file PDF/DOCX/PPTX
  // uploads (plan's Global Constraints — merging heterogeneous per-file
  // layouts for a multi-file upload is out of scope for this sub-project).
  const layoutExtractor = isSingleFile ? LAYOUT_EXTRACTORS[sourceType] : null;
  if (layoutExtractor && fileBuffer) {
    // The extractors have no internal error handling, and a corrupted/malformed
    // single-file buffer can make mammoth/officeparser/pdfjs-dist throw. Treat a
    // thrown error exactly like a null return (no usable layout signal) so it
    // falls through to the full AI-mode call below instead of propagating out of
    // this function — same "never blocks upload" reasoning as the AI-call
    // fallback further down.
    try {
      knownSections = await layoutExtractor(fileBuffer);
    } catch (err) {
      console.warn(`[structure] layout extraction failed, falling back to full AI detection: ${err.message}`);
      knownSections = null;
    }
    if (knownSections) detectionMethod = "layout";
  }

  let result;
  let detectionFallback = false;
  try {
    result = await detectStructureAndClassify({ text: knownSections ? null : cleanedText, knownSections, sourceType }, ctx);
  } catch (err) {
    console.warn(`[structure] AI structure detection failed, using single-block fallback: ${err.message}`);
    result = singleBlockFallback(cleanedText);
    detectionFallback = true;
  }

  return StructuredLecture.create({
    owner,
    contentHash,
    sourceType,
    chapters: withOrder(result.chapters),
    keywords: result.keywords,
    detectionMethod: detectionFallback ? "ai" : detectionMethod,
    detectionFallback,
  });
}
