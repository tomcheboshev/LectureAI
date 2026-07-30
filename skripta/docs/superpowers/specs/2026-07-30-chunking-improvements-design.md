# Chunking Improvements — Design Spec

## Context

Phase 4 of the AI Pipeline Optimization redesign. Phases 1-3 (dead AI call removal, prompt compression,
deterministic output post-processor) are complete on branch `ai-pipeline-optimization`.

## Goal

`chunking.js`'s `splitTextIntoChunks` (verified in Phase 1's research) splits purely on paragraph boundaries
plus a hard character-count fallback, with no protection for fenced code blocks and no overlap between
consecutive pieces of the same source; `chunkedGeneration.js` distributes a source's images across its pieces
by `index % pieceCount` (round-robin), which scatters images with no relation to where in the source they
actually appeared. This phase fixes all three without touching the chunk-sizing budget itself
(`CHUNK_MAX_INPUT_TOKENS`/`CHUNK_MAX_CHARS`) or `MAX_CHUNK_ATTEMPTS`/`AI_CHUNK_MAX_SPLIT_DEPTH`, which stay
as-is (their own comments already explain why recursive splitting is deliberately disabled).

## Current State (verified against actual code)

- `splitTextIntoChunks(text, maxChars)` (`chunking.js:55-75`): splits on `text.split(/\n{2,}/)`, accumulates
  paragraphs until the next one would exceed `maxChars`, flushes, and hard-slices with
  `current.slice(0, maxChars)` in a loop whenever a single paragraph alone exceeds `maxChars`. No fence
  detection — a fenced code block that spans multiple paragraphs, or one that alone exceeds `maxChars`, can
  be cut mid-block.
- No overlap between consecutive pieces of the same source — a disjoint partition with no shared context.
- `chunkedGeneration.js:199`: `images: sourceImages.filter((_, i) => i % pieces.length === chunkIndex)` —
  image 0 always goes to piece 0, image `pieces.length` also goes to piece 0, etc., regardless of extraction
  order, scattering a source's images across pieces with no relation to their actual position.

## Decisions

**1. Fenced code blocks become atomic units during paragraph splitting.**
Before splitting on blank-line paragraph boundaries, extract every fenced code block
(`` ```...``` ``) as a single indivisible unit and splice it back in at its original position, so ordinary
paragraph splitting never runs *inside* a fence. A fence is still hard-sliced as an absolute last resort if
it alone exceeds `maxChars` (matching the existing hard-slice fallback for an oversized plain paragraph) —
unbounded growth isn't an option, but this is now the rare edge case instead of the common one for any
source with fenced code (mainly `.md`/`.txt` uploads).

**2. A small trailing-context overlap between consecutive pieces of the same source.**
`addOverlapContext(pieces, overlapChars)` (default `AI_CHUNK_OVERLAP_CHARS` env, 400 chars) prepends the
last `overlapChars` of piece *N* to the start of piece *N+1*, wrapped in explicit markers telling the model
it's background continuity, not new content to summarize — so a topic mid-explanation right at a chunk
boundary doesn't lose its immediate lead-in, without the model duplicating the overlapping text into its own
output. Only applies across pieces of the *same* source (different sources are independent documents; overlap
between them would be actively misleading). ~400 chars (~100 tokens) is a small, bounded addition to each
non-first piece's input cost.

**3. Proportional (not round-robin) image-to-chunk assignment.**
`assignImageToChunk(imageIndex, totalImages, pieceCount)` maps an image's extraction-order index onto piece
index proportionally (`floor((imageIndex / totalImages) * pieceCount)`, clamped) instead of `index %
pieceCount` — since images are extracted in document order, this keeps each piece's images contiguous and in
the same relative document region as its text, instead of scattering every `pieceCount`-th image into the
same piece regardless of where in the document it actually appeared.

## Non-Goals

- Changing `CHUNK_MAX_INPUT_TOKENS`/`CHUNK_MAX_CHARS`/`MAX_CHUNK_ATTEMPTS`/`AI_CHUNK_MAX_SPLIT_DEPTH` or
  `CHUNK_CONCURRENCY` — sizing/retry/concurrency policy is untouched.
- Table or LaTeX-formula-aware splitting — raw extracted source text (PDF/DOCX/PPTX/txt/srt/vtt/youtube)
  essentially never contains literal Markdown table syntax or fenced LaTeX the way *generated* content does;
  a table in a PDF extracts as plain rows of text with no reliable delimiter to detect, and there's no safe
  way to identify "this run of plain text is a table" without risking false positives on ordinary prose.
  Fenced code blocks are the one construct with an unambiguous, cheap-to-detect delimiter (`` ``` ``),
  which is why they're the one addressed here.
- True position-based image association (matching an image to the exact paragraph it appeared next to) —
  would require extraction-layer changes (real text-offset tracking per image), out of scope for a chunking-
  policy-only phase. The proportional approximation is a real improvement over round-robin using only the
  ordinal data already available.

## Testing / Verification Approach

New `server/src/ai/pipeline/chunking.test.js` (this file has no existing tests):
- `splitTextIntoChunks`: existing paragraph-accumulation and hard-slice behavior (regression coverage that
  didn't exist before); a fenced code block that would otherwise straddle a split point stays intact in one
  piece; a fenced block that alone exceeds `maxChars` still gets hard-sliced (documented last resort).
- `addOverlapContext`: first piece is unchanged; each later piece is prefixed with the previous piece's tail
  wrapped in the context markers; a single-piece input is returned unchanged; `overlapChars: 0` is a no-op.
- `assignImageToChunk`: monotonic, contiguous assignment across a range of `(imageIndex, totalImages,
  pieceCount)` combinations, including the single-piece case (always chunk 0) and more pieces than images.

## Impact Summary

- Fenced code blocks in `.md`/`.txt` uploads survive chunking intact instead of risking a mid-block split.
- Chunk work-items for a multi-piece source carry a small amount of lead-in context from the previous piece,
  reducing lost-context risk right at a chunk boundary.
- A source's images land in the chunk piece that actually covers roughly where they appeared in the
  document, instead of being scattered by an arithmetic accident of `index % pieceCount`.
