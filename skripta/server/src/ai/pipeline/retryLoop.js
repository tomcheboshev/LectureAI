// Shared "try up to N times, back off on the shared schedule between
// attempts, give up immediately on a permanent error" loop — the app-level
// retry concern (bad/truncated JSON output from an otherwise-successful
// HTTP call, as opposed to provider/openrouter.js's withRetry, which
// handles the HTTP-transport-level 429/5xx/network retry one layer below
// this). Previously duplicated, byte-for-byte identical except for the
// call inside the try block, across chunkedGeneration.js (x2),
// fullGeneration.js (x2), and sectionGeneration.js (x1) — each with its own
// independently-hardcoded `2000 * 2 ** n` backoff formula. One
// implementation now, pulling delays from retryPolicy.js so the whole
// pipeline has exactly one retry schedule, not six that happen to agree.
import { sleep } from "../../utils/sleep.js";
import { delayForAttempt } from "../retryPolicy.js";

/**
 * @param {(attempt: number, lastErr: Error|undefined) => Promise<T>} fn - `attempt` is
 *   1-indexed; `lastErr` is whatever the previous attempt threw (undefined on the
 *   first), so a caller can decide whether to append a correction like
 *   JSON_RETRY_CORRECTION when the previous failure was specifically a JSON parse error.
 * @param {{maxAttempts: number, label: string}} opts
 * @returns {Promise<T>}
 */
export async function withAppLevelRetry(fn, { maxAttempts, label }) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn(attempt, lastErr);
    } catch (err) {
      lastErr = err;
      console.warn(`[retry] ${label} attempt ${attempt}/${maxAttempts} failed: ${err.message}`);
      if (err.permanent) break;
      if (attempt < maxAttempts) await sleep(delayForAttempt(attempt - 1));
    }
  }
  throw lastErr;
}
