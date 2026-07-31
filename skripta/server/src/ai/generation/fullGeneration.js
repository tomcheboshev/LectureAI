// Single-call generation path — for small/typical inputs (the chunked path,
// chunkedGeneration.js, exists for large multi-file/large single-source
// inputs). UX_AI_OPTIMIZATION_PLAN.md Section 7: quiz/flashcards/practice
// tasks/true-false are no longer generated at upload time at all — only the
// TEACHING half (summary/core_concepts/study_notes)
// runs here, so a package reaches `status: "completed"` (readable) as soon
// as that one call finishes. The ASSESSMENT half is generated separately,
// on demand, the first time the user opens a tab that needs it — see
// generateAssessmentForPackage below and routes/packages.js's
// POST /:id/generate-assessment.
//
// This also folds in Section 5 (reuse generated data, don't re-ask): by the
// time ASSESSMENT ever runs, TEACHING's summary is always already
// generated and saved — there is no longer a "duplicate the raw transcript
// across two parallel calls" tradeoff to weigh, since the two halves are
// never in flight at the same time anymore. ASSESSMENT always derives from
// the saved summary (via buildDistilledSummaryText, the same pattern
// chunkedGeneration.js's synthesis step already used), never the raw
// transcript again, unconditionally rather than threshold-gated — the
// threshold-based parallel/sequential split this file used to have before
// Section 7 landed is gone because there is no longer a second call
// running in parallel to weigh it against.

import {
  TEACHING_SYSTEM_PROMPT,
  buildUserMessage,
  buildAssessmentSynthesisSystemPrompt,
  buildSynthesisUserMessage,
  buildDistilledSummaryText,
  suggestedCounts,
} from "../../prompt/index.js";
import { extractJson } from "../pipeline/jsonRepair.js";
import { validateSections } from "../pipeline/packageValidator.js";
import { recoverInvalidSections } from "../pipeline/recoveryManager.js";
import { callAi, buildMessages, MAX_OUTPUT_TOKENS, CALL_TIMEOUT_MS, assertNotTruncated, JSON_RETRY_CORRECTION } from "./callAi.js";
import { MAX_CHUNK_ATTEMPTS } from "../pipeline/chunking.js";
import { logAiUsage } from "../usageLogger.js";
import { sleep } from "../../utils/sleep.js";

// Runs the teaching half only. `images` is only ever attached here — the
// assessment half (see generateAssessmentForPackage) never references
// images, so it never needs them at all now, not just omitted from one
// side of a parallel pair.
//
// Retries up to MAX_CHUNK_ATTEMPTS (matching chunkedGeneration.js/
// sectionGeneration.js's pattern) — this single-call path handles the
// majority of typical/small uploads, and previously had NO retry at all: a
// single truncation or malformed-JSON response failed the whole upload
// immediately. A JSON-invalid retry gets JSON_RETRY_CORRECTION appended
// (see callAi.js); a permanent failure (bad API key, content-filter block,
// quota exhaustion) still breaks immediately, never retried.
async function generateTeachingHalf(input, ctx, images) {
  let lastErr;
  for (let attempt = 1; attempt <= MAX_CHUNK_ATTEMPTS; attempt++) {
    try {
      const correction = lastErr?.invalidJson ? JSON_RETRY_CORRECTION : "";
      const response = await callAi({
        system: TEACHING_SYSTEM_PROMPT,
        messages: buildMessages(buildUserMessage({ ...input, images }) + correction, images),
        maxTokens: MAX_OUTPUT_TOKENS.teaching,
        timeoutMs: CALL_TIMEOUT_MS.teaching,
        label: "study package generation (teaching)",
        json: true,
      });
      console.log(
        `[generate:teaching] model=${response.model} attempt=${attempt}/${MAX_CHUNK_ATTEMPTS} promptChars=${input.transcript.length} responseChars=${response.text.length} finishReason=${response.finishReason} durationMs=${response.durationMs}`
      );
      // Logged unconditionally, BEFORE the truncation/content-filter check
      // below — previously this ran after assertNotTruncated, so a
      // truncated (but still billed) response silently never reached
      // AiUsage at all.
      logAiUsage(response, { ...ctx, kind: "generate" });
      assertNotTruncated(response, "the teaching half of the study package");

      try {
        return extractJson(response.text);
      } catch (parseErr) {
        throw Object.assign(new Error(`teaching generation: invalid JSON (${parseErr.message})`), { invalidJson: true });
      }
    } catch (err) {
      lastErr = err;
      console.warn(`[generate:teaching] attempt ${attempt}/${MAX_CHUNK_ATTEMPTS} failed: ${err.message}`);
      if (err.permanent) break;
      if (attempt < MAX_CHUNK_ATTEMPTS) await sleep(2000 * 2 ** (attempt - 1));
    }
  }
  throw lastErr;
}

/**
 * Generates and saves-ready-shapes ONLY the teaching half of a study
 * package (summary/core_concepts/study_notes/etc.) — the assessment half
 * (quiz/flashcards/practice_tasks/true_false/learning_path) is deliberately
 * absent, not a validation failure; see generateAssessmentForPackage for
 * how it gets filled in later, on demand.
 */
export async function generateTeachingOnly(input, ctx = {}, images = []) {
  try {
    const counts = suggestedCounts(input.transcript.length);
    const rawPkg = await generateTeachingHalf(input, ctx, images);
    const { pkg, sections } = validateSections(rawPkg, counts, images, { scope: "teaching" });

    return await recoverInvalidSections(
      {
        pkg,
        sections,
        counts,
        video_title: input.video_title,
        subject: input.subject,
        transcript: input.transcript,
        isMultiSource: false,
      },
      ctx
    );
  } catch (err) {
    console.error("AI generation error (teaching-only):", err);
    throw err;
  }
}

/**
 * Generates the assessment half for a package whose teaching half already
 * exists (either from generateTeachingOnly above, or from
 * chunkedGeneration.js's own teaching-only synthesis) — deriving from that
 * saved summary via the exact same distilled-summary pattern and prompt
 * (ASSESSMENT_SYNTHESIS_SYSTEM_PROMPT) chunkedGeneration.js's synthesis
 * step already uses, never the raw transcript again. `transcript` is still
 * required, but only as the recovery fallback if a returned section fails
 * validation (recoverInvalidSections' per-section regeneration re-sends
 * the raw transcript for just that one section, same as every other
 * recovery path in this pipeline — unrelated to how the bulk of this call
 * itself is generated).
 *
 * @param {object} pkgInput
 * @param {Array} pkgInput.summary - the package's already-generated summary chapters.
 * @param {string} [pkgInput.video_title]
 * @param {string} [pkgInput.subject]
 * @param {string} [pkgInput.material_category] - already classified by the teaching call; handed
 *   to the model directly (see ADAPTIVE_PRACTICE_RULE) instead of re-deriving it a second time.
 * @param {string} pkgInput.transcript - the original raw transcript, for recovery fallback only.
 * @returns {Promise<object>} the assessment-only fields (quiz, flashcards, ...).
 */
// Same retry pattern as generateTeachingHalf above — see that function's
// comment for why this exists (this path previously had no retry at all).
async function generateAssessmentHalf({ video_title, subject, distilledSummary, counts, material_category }, ctx) {
  let lastErr;
  for (let attempt = 1; attempt <= MAX_CHUNK_ATTEMPTS; attempt++) {
    try {
      const correction = lastErr?.invalidJson ? JSON_RETRY_CORRECTION : "";
      const response = await callAi({
        system: buildAssessmentSynthesisSystemPrompt(),
        messages: [{ role: "user", text: buildSynthesisUserMessage({ video_title, subject, distilledSummary, counts, materialCategory: material_category }) + correction }],
        maxTokens: MAX_OUTPUT_TOKENS.assessment,
        timeoutMs: CALL_TIMEOUT_MS.assessment,
        label: "study package generation (assessment, derived from teaching summary)",
        json: true,
      });
      console.log(
        `[generate:assessment] model=${response.model} attempt=${attempt}/${MAX_CHUNK_ATTEMPTS} promptChars=${distilledSummary.length} responseChars=${response.text.length} finishReason=${response.finishReason} durationMs=${response.durationMs}`
      );
      logAiUsage(response, { ...ctx, kind: "generate" });
      assertNotTruncated(response, "the assessment half of the study package");

      try {
        return extractJson(response.text);
      } catch (parseErr) {
        throw Object.assign(new Error(`assessment generation: invalid JSON (${parseErr.message})`), { invalidJson: true });
      }
    } catch (err) {
      lastErr = err;
      console.warn(`[generate:assessment] attempt ${attempt}/${MAX_CHUNK_ATTEMPTS} failed: ${err.message}`);
      if (err.permanent) break;
      if (attempt < MAX_CHUNK_ATTEMPTS) await sleep(2000 * 2 ** (attempt - 1));
    }
  }
  throw lastErr;
}

export async function generateAssessmentForPackage({ summary, video_title, subject, material_category, transcript }, ctx = {}) {
  if (!Array.isArray(summary) || summary.length === 0) {
    throw Object.assign(new Error("This package has no summary content to generate the assessment from yet."), { userFacing: true });
  }

  try {
    const counts = suggestedCounts(transcript?.length || 0);
    const distilledSummary = buildDistilledSummaryText(summary);
    const rawPkg = await generateAssessmentHalf({ video_title, subject, distilledSummary, counts, material_category }, ctx);
    const { pkg, sections } = validateSections(rawPkg, counts, [], { scope: "assessment" });

    const recovered = await recoverInvalidSections(
      { pkg, sections, counts, video_title, subject, transcript, isMultiSource: false },
      ctx
    );
    return recovered;
  } catch (err) {
    console.error("AI generation error (assessment):", err);
    throw err;
  }
}
