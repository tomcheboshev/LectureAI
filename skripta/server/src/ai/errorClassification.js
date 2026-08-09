// Central error taxonomy for AI provider failures — one place both provider
// files (openrouter.js, gemini.js) tag errors from, and one place any
// caller (chunkedGeneration.js, diagnostics/logging) can read to decide
// "is this actually about model choice, or just transient/malformed?"
// instead of re-deriving it from raw status/message text at every call site.
//
// isModelIncompatible's patterns are evidence-based, not guessed — derived
// from hitting the live OpenRouter API directly during the investigation
// that led to this file (see git history / incident notes):
//   - a bare/deprecated model id ("gemini-1.5-flash", no provider prefix)
//     -> 400 {"error":{"message":"gemini-1.5-flash is not a valid model ID"}}
//   - an empty/missing model field       -> 400 {"error":{"message":"No models provided"}}
//   - a model that can't satisfy a requested parameter (e.g. response_format
//     with provider.require_parameters)  -> 404 {"error":{"message":"No endpoints found that can handle the requested parameters..."}}
//   - a syntactically valid but nonexistent model id -> 400 "is not a valid model ID"
// A 400 caused by a genuinely malformed PAYLOAD (bad message shape, broken
// image data) does not match any of these patterns and is deliberately left
// out of this bucket — a different model would fail on the same malformed
// payload too, so retrying with a fallback model would just waste a call.
const MODEL_IDENTITY_MESSAGE_PATTERN = /not a valid model|no models? (provided|found)|model.*(not found|does not exist)/i;

/**
 * @param {number} status - HTTP status code from the provider response.
 * @param {string} [message] - the provider's raw error message.
 * @returns {boolean} true if switching to a different (fallback) model is a
 *   plausible fix — false if the same failure would occur on any model.
 */
export function isModelIncompatible(status, message) {
  // 403 ("API key doesn't have permission for this model") and 404 ("model
  // not found" / "no endpoints found that can handle the requested
  // parameters") are unconditionally about THIS model/route specifically —
  // a different model is genuinely worth trying.
  if (status === 403 || status === 404) return true;
  if (status === 400) return MODEL_IDENTITY_MESSAGE_PATTERN.test(String(message || ""));
  return false;
}

// Ordered so the most specific/actionable tag wins when an error carries
// several (e.g. a timeout is never also quotaExhausted in practice, but
// being defensive about tag combinations costs nothing here).
const CATEGORY_RULES = [
  ["quota_exhausted", (err) => Boolean(err.quotaExhausted)],
  ["timeout", (err) => Boolean(err.timedOut)],
  ["network", (err) => Boolean(err.networkError)],
  ["model_incompatible", (err) => Boolean(err.modelIncompatible)],
  ["content_filter", (err) => err.status === undefined && /content filter|safety/i.test(err.message || "") && err.permanent],
  ["truncated", (err) => Boolean(err.truncated)],
  ["invalid_json", (err) => Boolean(err.invalidJson)],
  ["rate_limited", (err) => err.status === 429],
  ["provider_error", (err) => typeof err.status === "number" && err.status >= 500],
  ["malformed_request", (err) => err.status === 400],
  ["validation_error", (err) => Boolean(err.validationError)],
  ["permanent", (err) => Boolean(err.permanent)],
];

/**
 * Normalizes any error this pipeline can throw into one short, stable,
 * loggable category string — for diagnostics only (see chunkedGeneration.js
 * and routes/packages.js's markFailed), never shown verbatim to end users.
 * @param {Error & Record<string, unknown>} [err]
 * @returns {string}
 */
export function classifyError(err) {
  if (!err) return "unknown";
  for (const [category, test] of CATEGORY_RULES) {
    if (test(err)) return category;
  }
  return "unknown";
}
