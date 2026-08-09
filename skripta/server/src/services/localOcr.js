// AI_PIPELINE_AUDIT.md P1-2: local-OCR-first for image uploads (PNG/JPG) —
// tesseract.js runs entirely in-process (WASM, no network call), so it's
// free AI-cost-wise. extractImageText (chatAndExplain.js) only falls back
// to real AI vision when local OCR yields too little text to be useful —
// e.g. a diagram/chart/photo with little or no legible text, where
// tesseract has nothing to work with and only AI can actually describe
// what's shown.
//
// One shared worker, created lazily on first use and reused for the life of
// the process — spawning a fresh worker per image would re-pay tesseract's
// language-data load cost (a few hundred ms to a few seconds) on every
// single image, for no benefit, since recognize() calls already queue
// safely on one worker.
import { createWorker } from "tesseract.js";

// Below this many non-whitespace characters, local OCR is treated as
// "nothing useful found" — too short to be a real substitute for AI vision
// (a stray watermark or page number shouldn't count as a successful local
// extraction). Below this average confidence (tesseract's own 0-100 score),
// the text it did find is unreliable enough that AI vision is worth the
// cost instead of risking garbled transcription reaching the study package.
const MIN_USABLE_CHARS = Number(process.env.LOCAL_OCR_MIN_CHARS) || 40;
const MIN_CONFIDENCE = Number(process.env.LOCAL_OCR_MIN_CONFIDENCE) || 60;

let workerPromise = null;

function getWorker() {
  if (!workerPromise) workerPromise = createWorker("eng");
  return workerPromise;
}

/**
 * Runs local OCR on an image buffer. Never throws — a local OCR failure
 * (corrupt image, worker crash) should always fall back to AI vision, never
 * abort the whole extraction; the caller treats a null return the same way
 * it treats "too little text found".
 *
 * @returns {Promise<{text: string, confidence: number} | null>}
 */
export async function extractLocalImageText(buffer) {
  try {
    const worker = await getWorker();
    const {
      data: { text, confidence },
    } = await worker.recognize(buffer);
    return { text: (text || "").trim(), confidence: confidence ?? 0 };
  } catch (err) {
    console.warn("[local-ocr] Recognition failed, will fall back to AI vision:", err.message);
    return null;
  }
}

/** Whether a local OCR result is good enough to use instead of AI vision. */
export function isLocalOcrSufficient(result) {
  if (!result) return false;
  const nonWhitespaceChars = result.text.replace(/\s/g, "").length;
  return nonWhitespaceChars >= MIN_USABLE_CHARS && result.confidence >= MIN_CONFIDENCE;
}

// Not called anywhere yet — no clean shutdown hook exists for this module
// (the worker is cheap to leave running for process lifetime, same as any
// other long-lived in-process resource here) — exported so a future graceful-
// shutdown path (or a test) can terminate it explicitly if ever needed.
export async function terminateLocalOcr() {
  if (!workerPromise) return;
  const worker = await workerPromise;
  workerPromise = null;
  await worker.terminate();
}
