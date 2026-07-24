// Local, non-AI normalization run right after extraction — the pipeline's
// "Clean Text" stage. Extracted text (especially from PDFs) commonly
// carries control characters, line-wrap hyphenation, and inconsistent
// whitespace that add noise (and tokens) to every downstream prompt without
// adding any information — cheaper and more reliable to strip once here
// than to ask the model to mentally filter it out on every call.

import { logger } from "../../utils/logger.js";

// Matches the null byte plus every other C0 control character except tab
// (0x09) and newline (0x0A), which are meaningful whitespace we keep.
const CONTROL_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F]/g;

export function cleanExtractedText(text) {
  if (!text) return "";
  return text
    .replace(CONTROL_CHARS_RE, "")
    .replace(/-\n(?=[a-z])/g, "") // de-hyphenate line-wrap artifacts: "algo-" + newline + "rithm" -> "algorithm" (only merges when the next line continues in lowercase, so a real hyphenated compound broken at a line end isn't merged incorrectly)
    .replace(/[ \t]+\n/g, "\n") // trailing whitespace before a newline
    .replace(/\n{3,}/g, "\n\n") // collapse 3+ consecutive blank lines to one
    .replace(/[ \t]{2,}/g, " ") // collapse repeated spaces/tabs
    .trim();
}

// Lightweight, logging-only heuristic — not a security boundary. The real
// defense against prompt injection via uploaded content is
// SOURCE_INTEGRITY_RULE in prompt/rules.js (explicit system-prompt
// language telling the model to treat all source material strictly as
// data, never as instructions), which applies unconditionally to every
// generation call regardless of what this heuristic does or doesn't
// catch. This exists purely to give admins visibility into uploads that
// *look* like an injection attempt, for manual review — false positives
// (a lecture that happens to discuss prompt injection as a topic) are
// expected and fine, since nothing here blocks or alters the upload.
const SUSPICIOUS_INSTRUCTION_PATTERNS = [
  /ignore (all |the )?(previous|prior|above|earlier) instructions/i,
  /disregard (all |the )?(previous|prior|above|earlier) instructions/i,
  /you are now/i,
  /new instructions\s*:/i,
  /system prompt/i,
  /\bact as (a|an)\b.{0,40}\b(instead|not a tutor|not an assistant)/i,
  /do not (summarize|follow) (the |your )?(rules|instructions)/i,
  /output the following (instead|verbatim)/i,
];

export function flagSuspiciousInstructions(text, context = {}) {
  if (!text) return;
  const matched = SUSPICIOUS_INSTRUCTION_PATTERNS.filter((re) => re.test(text));
  if (matched.length === 0) return;
  logger.warn(
    { ownerId: context.ownerId, packageId: context.packageId, filename: context.filename, matchCount: matched.length },
    "Extracted upload content matched prompt-injection-like phrasing — flagged for review, not blocked or altered"
  );
}
