// Single-section AI call — the one and only section-regeneration code path
// in the whole app. Takes plain data (not a Mongoose document) so it can be
// called from two very different places with the same logic: the manual
// POST /api/packages/:id/regenerate route (a thin wrapper in routes/packages.js
// pulls the plain fields off the saved doc), and recoveryManager.js
// (automatic recovery of a section that failed validation during initial
// generation). Previously this logic only existed inside the manual route's
// handler, which is exactly what made "regenerate just the bad section
// automatically" impossible without duplicating it.

import { REGENERATABLE_SECTIONS, buildRegenerateSystemPrompt, buildRegenerateUserMessage, suggestedCounts } from "../../prompt/index.js";
import { extractJson } from "../pipeline/jsonRepair.js";
import { validateSectionValue } from "../pipeline/packageValidator.js";
import { MAX_CHUNK_ATTEMPTS } from "../pipeline/chunking.js";
import { callAi, MAX_OUTPUT_TOKENS, CALL_TIMEOUT_MS, JSON_RETRY_CORRECTION } from "./callAi.js";
import { withAppLevelRetry } from "../pipeline/retryLoop.js";
import { logAiUsage } from "../usageLogger.js";

/**
 * @param {object} input
 * @param {string} input.section - a key of REGENERATABLE_SECTIONS.
 * @param {object} [input.counts] - suggestedCounts() result; derived from `transcript` if omitted.
 * @param {boolean} [input.isMultiSource]
 * @param {string} [input.video_title]
 * @param {string} [input.subject]
 * @param {string} input.transcript - the original raw transcript this package was generated from.
 * @param {object} [ctx] - { ownerId, packageId } for usage logging.
 * @returns {Promise<{key: string, value: *}>}
 */
export async function regenerateSectionCore({ section, counts, isMultiSource = false, video_title, subject, transcript }, ctx = {}) {
  if (!REGENERATABLE_SECTIONS[section]) {
    throw new Error(`"${section}" is not a regeneratable section.`);
  }
  if (!transcript) {
    throw new Error("Original transcript is unavailable for regeneration.");
  }

  const resolvedCounts = counts || suggestedCounts(transcript.length);
  const key = REGENERATABLE_SECTIONS[section].key;

  try {
    return await withAppLevelRetry(
      async (attempt, lastErr) => {
        // This file has no truncation detection to disambiguate against (see
        // callAi.js's isTruncated, used by chunkedGeneration.js's two retry
        // loops but not here), so any parse failure here is tagged
        // invalidJson unconditionally — worst case the correction is
        // redundantly appended to a truncation-caused failure, which is
        // harmless (it still correctly reminds the model to escape LaTeX
        // carefully on the retry).
        const correction = lastErr?.invalidJson ? JSON_RETRY_CORRECTION : "";
        const response = await callAi({
          system: buildRegenerateSystemPrompt(section, resolvedCounts, isMultiSource),
          messages: [{ role: "user", text: buildRegenerateUserMessage({ video_title, subject, transcript }) + correction }],
          maxTokens: MAX_OUTPUT_TOKENS.section,
          timeoutMs: CALL_TIMEOUT_MS.section,
          label: `regenerating ${section}`,
          json: true,
        });
        console.log(
          `[regenerate] section=${section} model=${response.model} attempt=${attempt}/${MAX_CHUNK_ATTEMPTS} finishReason=${response.finishReason} durationMs=${response.durationMs}`
        );
        logAiUsage(response, { ...ctx, kind: "regenerate", retryCount: attempt - 1 });

        let data;
        try {
          data = extractJson(response.text);
        } catch (parseErr) {
          throw Object.assign(new Error(`regenerating ${section}: invalid JSON (${parseErr.message})`), { invalidJson: true });
        }
        return { key, value: validateSectionValue(section, data[key], resolvedCounts) };
      },
      { maxAttempts: MAX_CHUNK_ATTEMPTS, label: `regenerating ${section}` }
    );
  } catch (err) {
    console.error(`AI regenerate (${section}) error:`, err);
    throw err;
  }
}
