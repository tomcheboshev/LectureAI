// Deterministic (zero-AI-call) practice-task answer checking —
// UX_AI_OPTIMIZATION_PLAN.md Section 2. The AI generates `key_terms` once,
// at package-generation time, alongside `expected_answer` (see
// server/src/prompt/schema.js's practice_tasks field); everything below is
// plain, reusable code that runs entirely client-side every time a student
// clicks "Check answer" — no request, no cost, no latency.
//
// Why not exact/keyword string equality: a student who answers correctly
// but in their own words would be marked wrong by strict matching, which is
// worse than not having the feature at all. Instead we score what fraction
// of the task's key_terms are actually present (in some inflected form) in
// the student's answer, and treat >=60% as correct — generous enough to
// tolerate paraphrasing, strict enough to catch a genuinely wrong or empty
// answer.

const STOPWORDS = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "being",
  "of", "to", "in", "on", "for", "and", "or", "with", "that", "this",
  "it", "as", "at", "by", "from", "into", "than", "then", "so", "but",
]);

// Strips a handful of the most common English inflectional suffixes so
// "returns"/"returning"/"returned" all collapse to a shared "return"-ish
// stem — a light stemmer, not a linguistically complete one (that's
// overkill for scoring short technical answers), and deliberately
// conservative (only strips when the remaining stem stays >= 3 chars) so it
// doesn't mangle short technical terms like "is" or "set".
function stemWord(word) {
  if (word.length <= 3) return word;
  const suffixes = ["ing", "edly", "ies", "ied", "ed", "es", "ly", "s"];
  for (const suf of suffixes) {
    if (word.endsWith(suf) && word.length - suf.length >= 3) {
      if (suf === "ies") return word.slice(0, -3) + "y";
      return word.slice(0, -suf.length);
    }
  }
  return word;
}

// lowercase -> strip punctuation -> collapse whitespace -> stem each word,
// dropping stopwords (they never carry the meaning a key_term is checking
// for, and including them would let a long-but-empty answer dilute the
// match ratio in its own favor).
function significantStems(text) {
  const normalized = String(text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return new Set();
  return new Set(
    normalized
      .split(" ")
      .filter((w) => w && !STOPWORDS.has(w))
      .map(stemWord)
  );
}

export const CORRECT_THRESHOLD = 0.65;

/**
 * Scores a student's typed answer against a practice task's key_terms.
 * A key_term counts as "matched" when every one of its own significant
 * words appears (in some stemmed form) somewhere in the student's answer —
 * order-independent, so "left child of 3" and "3's left child" both match
 * the key_term "3 as left child".
 *
 * Returns { correct, ratio, matchedCount, totalCount } — ratio is always a
 * finite number in [0,1] even when key_terms is empty (see the guard
 * below), so callers never need a NaN check of their own.
 */
export function scoreAnswer(userAnswer, keyTerms) {
  const terms = Array.isArray(keyTerms) ? keyTerms.filter(Boolean) : [];
  if (terms.length === 0) {
    // No key_terms to check against (an older package generated before this
    // field existed, or the AI genuinely returned none) — there's nothing
    // deterministic to score, so this task falls back to the plain
    // hint/solution disclosure in the UI rather than claiming a verdict it
    // can't actually back up.
    return { correct: false, ratio: 0, matchedCount: 0, totalCount: 0, scorable: false };
  }

  const answerStems = significantStems(userAnswer);
  let matchedCount = 0;
  for (const term of terms) {
    const termStems = significantStems(term);
    if (termStems.size === 0) continue;
    let allPresent = true;
    for (const stem of termStems) {
      if (!answerStems.has(stem)) {
        allPresent = false;
        break;
      }
    }
    if (allPresent) matchedCount++;
  }

  const ratio = matchedCount / terms.length;
  return { correct: ratio >= CORRECT_THRESHOLD, ratio, matchedCount, totalCount: terms.length, scorable: true };
}
