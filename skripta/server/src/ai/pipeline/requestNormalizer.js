// Centralized request normalization — the one place every AI call's
// {system, messages, maxTokens, responseFormat} shape is validated and
// cleaned BEFORE it reaches a provider's chatComplete(). Wired into
// callAi.js (see that file) so it runs for every caller (fullGeneration,
// chunkedGeneration, sectionGeneration, chatAndExplain) and every provider
// (openrouter/gemini/mock) without any of them needing to remember to call
// it themselves. Provider-agnostic — operates on the neutral
// {role, text, images?} "turn" shape every provider file already works with
// (see provider/openrouter.js's own header comment).
//
// Exists specifically to catch structurally-broken requests (an empty
// messages array, a corrupted/truncated extracted image, a missing
// maxTokens) HERE, with a clear, immediate, internal error — instead of
// letting them reach the provider and bounce back as an opaque "malformed
// request" three network hops later with no indication of which field was
// actually the problem.

// A genuine (even tiny) image is at minimum this many base64 characters —
// shorter is almost certainly a corrupted/truncated extraction, not real
// image data, and would either be rejected by the provider or silently
// waste a request slot on garbage.
const MIN_BASE64_IMAGE_LENGTH = 100;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

// Matches the largest existing MAX_OUTPUT_TOKENS entry (callAi.js: 9000)
// with generous headroom — guards against a caller-side bug requesting an
// absurd budget, not a realistic legitimate use.
const DEFAULT_MAX_TOKENS = 2048;
const MAX_ALLOWED_TOKENS = 16000;

function validationError(field, detail) {
  const err = new Error(`Request normalization: invalid ${field} — ${detail}`);
  err.validationError = true;
  err.permanent = true;
  err.field = field;
  return err;
}

function normalizeImage(img, turnIndex, imgIndex, label) {
  if (!img || typeof img !== "object") return null;
  const mimeType = typeof img.mimeType === "string" ? img.mimeType.trim() : "";
  const base64 = typeof img.base64 === "string" ? img.base64.trim() : "";
  if (!mimeType.startsWith("image/")) {
    console.warn(`[normalizer] "${label}": dropping messages[${turnIndex}].images[${imgIndex}] — mimeType "${mimeType || "(missing)"}" is not a supported image type.`);
    return null;
  }
  if (base64.length < MIN_BASE64_IMAGE_LENGTH || !BASE64_PATTERN.test(base64)) {
    console.warn(`[normalizer] "${label}": dropping messages[${turnIndex}].images[${imgIndex}] — base64 payload is missing, too short, or not valid base64.`);
    return null;
  }
  const result = { mimeType, base64 };
  // Preserved verbatim — this is the id the prompt's image manifest promised
  // ("IMG<n>"), which chapters cite back to; dropping it would silently
  // break that reference even though the image bytes themselves are fine.
  if (img.id) result.id = img.id;
  return result;
}

function normalizeTurn(turn, index, label) {
  if (!turn || typeof turn !== "object") return null;
  const role = turn.role === "assistant" ? "assistant" : "user";
  const text = typeof turn.text === "string" ? turn.text : "";
  const images = Array.isArray(turn.images) ? turn.images.map((img, i) => normalizeImage(img, index, i, label)).filter(Boolean) : [];
  if (!text.trim() && images.length === 0) return null; // an entirely empty turn is never valid content for any provider
  return images.length ? { role, text, images } : { role, text };
}

function normalizeMaxTokens(maxTokens, label) {
  const n = Number(maxTokens);
  if (!Number.isFinite(n) || n <= 0) {
    console.warn(`[normalizer] "${label}": maxTokens (${maxTokens}) is missing or invalid — defaulting to ${DEFAULT_MAX_TOKENS}.`);
    return DEFAULT_MAX_TOKENS;
  }
  if (n > MAX_ALLOWED_TOKENS) {
    console.warn(`[normalizer] "${label}": maxTokens (${maxTokens}) exceeds the safe ceiling — clamping to ${MAX_ALLOWED_TOKENS}.`);
    return MAX_ALLOWED_TOKENS;
  }
  return Math.floor(n);
}

/**
 * @param {object} opts
 * @param {string} [opts.system]
 * @param {Array<{role?: string, text?: string, images?: Array<{mimeType?: string, base64?: string, id?: string}>}>} opts.messages
 * @param {number} [opts.maxTokens]
 * @param {"json"} [opts.responseFormat]
 * @param {string} [opts.label] - for diagnostics only.
 * @returns {{system: string|undefined, messages: Array, maxTokens: number, responseFormat: "json"|undefined}}
 * @throws an error tagged {validationError:true, permanent:true, field} if no usable message content survives normalization.
 */
export function normalizeChatRequest({ system, messages, maxTokens, responseFormat, label = "AI request" }) {
  const normalizedMessages = Array.isArray(messages) ? messages.map((turn, i) => normalizeTurn(turn, i, label)).filter(Boolean) : [];
  if (normalizedMessages.length === 0) {
    throw validationError("messages", `"${label}" produced no valid message content — every turn was empty, malformed, or (for image-only turns) had no usable images`);
  }

  return {
    system: typeof system === "string" && system.trim() ? system : undefined,
    messages: normalizedMessages,
    maxTokens: normalizeMaxTokens(maxTokens, label),
    responseFormat: responseFormat === "json" ? "json" : undefined,
  };
}
