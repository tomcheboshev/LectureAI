// Chunk Manager — sizing/splitting policy for the chunked generation path
// (large multi-file / large single-source inputs). See prompt/builders.js's
// comment above SUMMARY_CHUNK_SYSTEM_PROMPT for why chunking exists at all:
// a single call asking the model to both read everything and write
// everything reliably times out once the input/expected-output grows large
// enough — a provider-agnostic risk, not specific to any one model.

// Token-based chunk budget (mirrors the ~4-chars/token heuristic used for
// input-token estimation throughout ai/). Env-configurable so a deployment
// can tune it without a code change; the default keeps a dense
// chapter-per-section summary comfortably under the chunk call's own output
// ceiling. Sized in TOKENS (not a flat char count) so a text-light-but-
// image-heavy source is judged by its real request cost, not just character
// count blind to what images actually add — see IMAGE_TOKEN_ESTIMATE below.
export const CHUNK_MAX_INPUT_TOKENS = Number(process.env.AI_CHUNK_MAX_TOKENS) || 4000;
export const CHARS_PER_TOKEN = 4;
export const CHUNK_MAX_CHARS = CHUNK_MAX_INPUT_TOKENS * CHARS_PER_TOKEN;

// Matches generateContent's own per-image token floor (see
// ai/generation/sectionGeneration.js's estimateTokens) — used here to fold
// a source's embedded images into its chunk-sizing budget.
export const IMAGE_TOKEN_ESTIMATE = 258;

// A chunk gets this many attempts and NEVER recursively splits on failure —
// a chunk that still fails after every attempt is far more likely hitting a
// real, non-transient problem (persistently malformed content, or the
// account being out of quota) than "too dense", and split-and-retry used to
// multiply one failing chunk into dozens of further calls for a single
// source. jsonrepair-based partial-response salvage already recovers most
// truncation cases without needing a retry at all, let alone a re-split.
export const MAX_CHUNK_ATTEMPTS = Number(process.env.AI_CHUNK_MAX_RETRIES) || 2;

// Recursive splitting is deliberately disabled (see MAX_CHUNK_ATTEMPTS
// above) — this is exposed as an explicit, documented 0 rather than left
// silently absent, so "configurable max split depth" is a real, honest knob
// instead of a missing feature. A future need for real recursive splitting
// would raise this value and add the recursion in generateChunkChapters.
export const AI_CHUNK_MAX_SPLIT_DEPTH = 0;

// Predictable throughput > aggressive parallel requests that exhaust quota
// (see docs/adr or the "never fail" reliability work) — env-configurable so
// a deployment with real headroom (a paid tier, a generous RPM/TPM budget)
// can raise it, but the out-of-the-box default is conservative rather than
// tuned for raw speed. Previously a flat, non-configurable 3; every chunk
// still funnels through the SAME acquireRateLimitSlot queue regardless of
// this value, so raising it just changes how many requests can be
// in-flight waiting on that queue at once, not how many can bypass it.
export const CHUNK_CONCURRENCY = Number(process.env.AI_GENERATION_CONCURRENCY) || 2;

// A fenced code block spans multiple "paragraphs" under naive \n{2,}
// splitting (blank lines are common inside a function body), so without
// this it can be cut mid-block by ordinary paragraph accumulation or by the
// hard-slice fallback. Extracting fences first and re-inserting them as a
// single atomic unit means ordinary paragraph splitting never runs inside
// one — it can still be hard-sliced later if it alone exceeds maxChars (no
// way around that without unbounded growth), but that's now the rare edge
// case instead of the common one for any source with fenced code (mainly
// .md/.txt uploads — extracted PDF/DOCX/PPTX text essentially never
// contains literal ``` fences).
const CODE_FENCE_RE = /```[\s\S]*?```/g;

function splitIntoParagraphUnits(text) {
  const units = [];
  let lastIndex = 0;
  for (const match of text.matchAll(CODE_FENCE_RE)) {
    const before = text.slice(lastIndex, match.index);
    if (before) units.push(...before.split(/\n{2,}/).filter(Boolean));
    units.push(match[0]);
    lastIndex = match.index + match[0].length;
  }
  const rest = text.slice(lastIndex);
  if (rest) units.push(...rest.split(/\n{2,}/).filter(Boolean));
  return units;
}

// Splits `text` into pieces no larger than `maxChars`, breaking at
// paragraph boundaries where possible (never mid-sentence unless a single
// paragraph itself exceeds maxChars, in which case it's hard-split). A
// large single PDF/PPTX source is the exact case that still risks
// truncation under simple one-call-per-file chunking: a dense 100-slide
// deck can need 20-40 chapters on its own, which can exceed even a single
// chunk call's output ceiling. Proactively splitting the SOURCE TEXT before
// ever calling the model — rather than reactively detecting truncation
// after the fact — is what actually fixes that, not a bigger timeout.
export function splitTextIntoChunks(text, maxChars) {
  if (text.length <= maxChars) return [text];
  const paragraphs = splitIntoParagraphUnits(text);
  const chunks = [];
  let current = "";
  for (const p of paragraphs) {
    const candidate = current ? `${current}\n\n${p}` : p;
    if (candidate.length > maxChars && current) {
      chunks.push(current);
      current = p;
    } else {
      current = candidate;
    }
    while (current.length > maxChars) {
      chunks.push(current.slice(0, maxChars));
      current = current.slice(maxChars);
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

// Small trailing-context overlap between consecutive PIECES OF THE SAME
// SOURCE only (never applied across different sources — those are
// independent documents; overlap between them would be actively
// misleading). Prepends the previous piece's tail to each later piece,
// wrapped in explicit markers so the model treats it as background
// continuity rather than new content to summarize itself (each chunk call's
// ONLY job is summarizing ITS OWN piece — see SUMMARY_CHUNK_SYSTEM_PROMPT —
// an unlabeled overlap would risk being duplicated into that piece's own
// output). ~400 chars (~100 tokens) by default: enough to restore immediate
// lead-in context for a topic cut off right at a chunk boundary, small
// enough to be a negligible addition to input-token cost.
export const CHUNK_OVERLAP_CHARS = Number(process.env.AI_CHUNK_OVERLAP_CHARS) || 400;

export function addOverlapContext(pieces, overlapChars = CHUNK_OVERLAP_CHARS) {
  if (pieces.length <= 1 || overlapChars <= 0) return pieces;
  return pieces.map((piece, i) => {
    if (i === 0) return piece;
    const tail = pieces[i - 1].slice(-overlapChars);
    return `[CONTEXT CARRIED OVER FROM THE PREVIOUS PART OF THIS SOURCE — for continuity only, do not summarize this excerpt itself]\n${tail}\n[END CARRIED-OVER CONTEXT — the material to summarize starts below]\n\n${piece}`;
  });
}

// Groups an ORDERED list of already-detected {title, text} sections (see
// ai/pipeline/layoutExtraction.js / StructuredLecture) into pieces no larger
// than maxChars — the structure-aware alternative to splitTextIntoChunks'
// blind character-count slicing (see chunkedGeneration.js's own comment on
// why: a rule-based heading detector already knows the document's real
// section boundaries; splitting blind to them risks cutting a chunk
// mid-topic even though the real boundary was known all along). Consecutive
// small sections are packed into one piece together (never one AI call per
// tiny detected heading — that would multiply request count for no benefit,
// directly against the "minimize AI calls" goal); a single section that
// alone exceeds maxChars is hard-split via splitTextIntoChunks, the same
// fallback slicer used elsewhere, so no text is ever dropped. Each section's
// text is prefixed with a "### <title>" marker so the model sees exactly
// where the source's own real boundaries are — see SUMMARY_CHUNK_SYSTEM_PROMPT's
// instruction to preserve these titles/order rather than inventing new ones.
export function groupSectionsIntoChunks(sections, maxChars) {
  const pieces = [];
  let current = [];
  let currentChars = 0;

  const sectionMarkerText = (section, text) => `### ${section.title || "Untitled section"}\n${text}`;

  const flush = () => {
    if (!current.length) return;
    pieces.push({
      text: current.map((s) => sectionMarkerText(s, s.text)).join("\n\n"),
      titles: current.map((s) => s.title).filter(Boolean),
    });
    current = [];
    currentChars = 0;
  };

  for (const section of sections) {
    // +10 for the "### \n" marker overhead itself, so a section right at
    // the boundary doesn't silently push a piece slightly over maxChars.
    const sectionChars = section.text.length + (section.title?.length || 0) + 10;
    if (sectionChars > maxChars) {
      flush();
      for (const sub of splitTextIntoChunks(section.text, maxChars)) {
        pieces.push({ text: sectionMarkerText(section, sub), titles: section.title ? [section.title] : [] });
      }
      continue;
    }
    if (currentChars + sectionChars > maxChars && current.length) flush();
    current.push(section);
    currentChars += sectionChars;
  }
  flush();
  return pieces;
}

// Images are extracted in document order, so an image's index relative to
// the source's total image count approximates where in the document it
// appeared. Mapping that proportionally onto piece index keeps each piece's
// images contiguous and in the same relative document region as its text —
// unlike `index % pieceCount` (round-robin), which scatters every
// pieceCount-th image into the same piece regardless of extraction order.
export function assignImageToChunk(imageIndex, totalImages, pieceCount) {
  if (pieceCount <= 1) return 0;
  return Math.min(pieceCount - 1, Math.floor((imageIndex / totalImages) * pieceCount));
}
