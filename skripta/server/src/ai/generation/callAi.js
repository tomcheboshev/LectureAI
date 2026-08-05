// Shared low-level "make one AI call" helper — every generation file
// (fullGeneration, chunkedGeneration, sectionGeneration, chatAndExplain)
// goes through this instead of each hand-rolling its own
// estimate-then-rate-limit-then-call sequence. Centralizes: input-token
// estimation (to feed the rate limiter's TPM budget), routing the call
// through the AIProvider abstraction (never a concrete provider directly),
// and the per-call-type output ceilings/timeouts every caller needs.

import { getProvider } from "../provider/index.js";
import { acquireRateLimitSlot } from "../rateLimiter.js";
import { estimateTokensFromChars } from "../provider/openrouter.js";
import { hashPrompt, getCachedResponse, saveCachedResponse } from "../pipeline/responseCache.js";

// Per-call-type output ceilings and timeouts. Without an explicit maxTokens,
// a large package (many quiz/flashcard items, full worked solutions) has no
// ceiling and no detection of truncation; without a timeout, a single hung
// call can occupy one of the job queue's only concurrency slots
// indefinitely. Background job queue calls, not blocking HTTP requests, so
// a long-running call doesn't tie up a client — but meaningfully bounded so
// one call can't both run long AND have unlimited room to make that worse.
//
// SPEED: `teaching` and `assessment` replace an old monolithic `full`/
// `synthesis` ceiling (16000 tokens, generated serially in one response) —
// each half now only needs to cover its own, smaller share of the total
// content, which is a real per-call speedup on its own regardless of
// whether the two halves run together. They do NOT currently run in
// parallel: `fullGeneration.js` fires TEACHING at upload time and defers
// ASSESSMENT to its own on-demand call later (see that file's header
// comment) — deferring the whole second call, not running it concurrently,
// is the actual current speed lever. `chunk` generates only a handful of
// summary chapters for one piece of source text; `section` regenerates
// exactly one section.
export const MAX_OUTPUT_TOKENS = { teaching: 9000, assessment: 9000, section: 8000, explain: 1536, image: 2048, chunk: 7000 };
export const CALL_TIMEOUT_MS = { teaching: 120000, assessment: 120000, section: 90000, explain: 30000, image: 60000, chunk: 120000 };

export function isTruncated(response) {
  return response?.finishReason === "length";
}

// Appended to a retry's user message only when the PREVIOUS attempt failed
// with a genuine JSON parse error (not a truncation — that needs more output
// room, not a format reminder — and not an HTTP/network/timeout failure —
// those need no prompt change at all). Resending a byte-identical prompt
// after a parse failure has a real chance of reproducing the same failure
// mode (e.g. a systematic under-escaped LaTeX macro); this at least
// acknowledges the previous attempt failed and restates the format contract
// once, cheaply, instead of hoping identical input produces different output.
export const JSON_RETRY_CORRECTION =
  "\n\n### YOUR PREVIOUS RESPONSE WAS NOT VALID JSON\nThis is a retry after a parse failure (not a length cutoff). This time: return ONLY one raw JSON object — first character `{`, last character `}` — with every backslash in a LaTeX command doubled (\\\\), no markdown code fences, no trailing commas, and no text before or after the object.";

// "length" means the response was cut off mid-stream by hitting maxTokens —
// left unchecked, this surfaces as a generic "did not return valid JSON"
// error with no indication of the actual cause. "content_filter" means the
// model declined or blocked the response outright — parsing an empty
// response as JSON would otherwise fail with an equally unhelpful message.
export function assertNotTruncated(response, label) {
  if (response?.finishReason === "length") {
    const err = new Error(`The AI's response for ${label} was cut off before it finished. Please try again.`);
    err.truncated = true;
    err.userFacing = true;
    throw err;
  }
  if (response?.finishReason === "content_filter") {
    const err = new Error(`The AI declined to generate ${label} for this material (safety/content filter). Try different source material.`);
    err.userFacing = true;
    // Non-transient by nature — an identical retry hits the same safety
    // filter on the same content every time, so callers with a retry loop
    // (fullGeneration.js) should give up immediately rather than burn an
    // attempt + backoff delay on a guaranteed repeat.
    err.permanent = true;
    throw err;
  }
}

// Builds a single provider-neutral "turn": the text prompt plus each
// extracted image (in manifest order, matching the "IMG<n>" ids the
// prompt's image manifest promised) — the model can only ground an
// "images[].id" reference in a chapter if it actually received the
// corresponding bytes.
export function buildMessages(promptText, images) {
  return [{ role: "user", text: promptText, images }];
}

// Rough, deliberately conservative input-token estimate used only to feed
// the rate limiter's TPM budget and for diagnostic logging — NOT a billing
// figure (usageLogger.js logs the real prompt token count the API reports
// back after the call, which is authoritative). Images have no cheap way to
// know their exact token cost without decoding dimensions, so this
// approximates from the base64 payload size, floored at the documented
// ~258-token minimum per image (matching most vision models' per-tile floor).
function estimateTokens(messages, systemText) {
  let chars = systemText ? systemText.length : 0;
  let imageBytesTotal = 0;
  let imageCount = 0;
  for (const turn of messages || []) {
    if (typeof turn.text === "string") chars += turn.text.length;
    for (const img of turn.images || []) {
      imageCount++;
      imageBytesTotal += img.base64.length * 0.75; // base64 -> raw bytes
    }
  }
  const textTokens = estimateTokensFromChars(chars);
  const imageTokens = imageCount * 258 + Math.ceil(imageBytesTotal / 2000);
  return textTokens + imageTokens;
}

export async function callAi({ system, messages, maxTokens, timeoutMs, label, json }) {
  const provider = getProvider();
  const model = provider.getModel();

  // Content-addressed cache check, before the rate limiter and before any
  // network call — see pipeline/responseCache.js for why this is safely
  // cross-user (no owner/package in the key at all). A cache hit costs zero
  // rate-limit budget and zero tokens, so it deliberately skips
  // acquireRateLimitSlot entirely rather than "winning" a slot for free.
  const promptHash = hashPrompt({ model, system, messages, json });
  const cached = await getCachedResponse(promptHash).catch((err) => {
    console.warn(`[pipeline] Cache lookup failed for ${label}, proceeding without it: ${err.message}`);
    return null;
  });
  if (cached) {
    console.log(`[pipeline] Cache hit for ${label} — reusing a previous response instead of calling the AI provider.`);
    return { text: cached.text, finishReason: "stop", usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, model: cached.model, provider: "cache", durationMs: 0, cacheHit: true };
  }

  const payloadChars = JSON.stringify(messages).length;
  const estimatedInputTokens = estimateTokens(messages, system);
  console.log(
    `[pipeline] Building prompt: ${label} (${system ? system.length : 0} system chars, ${payloadChars} content chars, ~${estimatedInputTokens} est. input tokens)`
  );

  // Blocks here (potentially for seconds) until the process-wide rate
  // limiter has RPM/TPM budget for this call — see rateLimiter.js for why
  // per-generation concurrency caps alone aren't enough.
  await acquireRateLimitSlot(estimatedInputTokens + maxTokens, label);

  const response = await provider.chatComplete({
    system,
    messages,
    maxTokens,
    timeoutMs,
    label,
    responseFormat: json ? "json" : undefined,
  });

  // Never cache a truncated ("length") or blocked ("content_filter")
  // response — see responseCache.js's saveCachedResponse comment on why
  // that would poison every future identical prompt with the same bad
  // result. Fire-and-forget: a caching failure must never fail the actual
  // generation it's decorating.
  if (response.finishReason === "stop" && response.text) {
    saveCachedResponse(promptHash, { text: response.text, model: response.model }).catch((err) =>
      console.warn(`[pipeline] Failed to cache response for ${label}: ${err.message}`)
    );
  }

  return response;
}
