// Shared low-level "make one AI call" helper — every generation file
// (fullGeneration, chunkedGeneration, sectionGeneration, chatAndExplain)
// goes through this instead of each hand-rolling its own
// estimate-then-rate-limit-then-call sequence. Centralizes: input-token
// estimation (to feed the rate limiter's TPM budget), routing the call
// through the AIProvider abstraction (never a concrete provider directly),
// and the per-call-type output ceilings/timeouts every caller needs.

import { getProvider, getFallbackProvider, getProviderName } from "../provider/index.js";
import { estimateTokensFromChars } from "../provider/openrouter.js";
import { hashPrompt, getCachedResponse, saveCachedResponse } from "../pipeline/responseCache.js";
import { normalizeChatRequest } from "../pipeline/requestNormalizer.js";
import { isInCooldown, getCooldown, activateCooldown } from "../quotaCooldown.js";
import { assertGlobalBudget, recordGlobalCall } from "../globalBudget.js";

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

// Builds the same quotaExhausted-shaped error whether it came from a real
// provider response or from this module short-circuiting a call that would
// have been pointless — every downstream consumer (chunkedGeneration.js's
// abortState, routes/packages.js's markWaitingForAi, generationCheckpoints)
// already keys off `err.quotaExhausted`/`err.waitingForAi`, so a
// cooldown-blocked call is indistinguishable from a real one to them, with
// zero changes needed on that side.
function cooldownError(providerName, cooldown) {
  const err = new Error(`AI quota temporarily exhausted (${providerName}). Please try again later.`);
  err.quotaExhausted = true;
  err.permanent = true;
  err.userFacing = true;
  err.waitingForAi = true;
  err.failureCategory = "quota_exhausted";
  err.retryAfterMs = Math.max(0, cooldown.until - Date.now());
  err.model = cooldown.model;
  err.fromCooldown = true; // diagnostic: "we already knew", not "the provider just told us"
  return err;
}

export async function callAi({ system, messages, maxTokens, timeoutMs, label, json }) {
  const provider = getProvider();
  const providerName = getProviderName();
  const model = provider.getModel();

  // Every request is validated/cleaned here BEFORE it's hashed for the
  // cache or sent anywhere — a caller-side bug (an empty messages array, a
  // corrupted extracted image, a missing maxTokens) becomes a clear,
  // immediate, internal error instead of an opaque "malformed request" from
  // the provider three network hops later. See requestNormalizer.js.
  const normalized = normalizeChatRequest({ system, messages, maxTokens, responseFormat: json ? "json" : undefined, label });

  // Content-addressed cache check, before the cooldown/budget gates and
  // before any network call — see pipeline/responseCache.js for why this is
  // safely cross-user (no owner/package in the key at all). A cache hit
  // costs zero rate-limit/budget cost and works even DURING a cooldown
  // (it's not a real request), so it deliberately runs first. Hashes the
  // NORMALIZED request (not the raw input) so the cache key always reflects
  // what would actually be sent.
  const promptHash = hashPrompt({ model, system: normalized.system, messages: normalized.messages, json: normalized.responseFormat === "json" });
  const cached = await getCachedResponse(promptHash).catch((err) => {
    console.warn(`[pipeline] Cache lookup failed for ${label}, proceeding without it: ${err.message}`);
    return null;
  });
  if (cached) {
    console.log(`[pipeline] Cache hit for ${label} — reusing a previous response instead of calling the AI provider.`);
    return { text: cached.text, finishReason: "stop", usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, model: cached.model, provider: "cache", durationMs: 0, cacheHit: true };
  }

  // AI_PIPELINE_AUDIT.md P0-2 — checked BEFORE any network call. If the
  // active provider already reported genuine quota exhaustion (this call or
  // any other, anywhere in the process) within the cooldown window, stop
  // here instead of re-discovering the same exhaustion with a wasted real
  // HTTP request. This is what makes "chunk 1 → quota error, chunk 2 →
  // quota error, chunk 3 → quota error..." impossible — the FIRST failure
  // protects every call after it, immediately, process-wide.
  const activeCooldown = getCooldown(providerName);
  if (activeCooldown) {
    console.warn(`[pipeline] ${label}: "${providerName}" is in a quota cooldown (${Math.round((activeCooldown.until - Date.now()) / 1000)}s remaining) — skipping the request entirely.`);
    throw cooldownError(providerName, activeCooldown);
  }

  // AI_PIPELINE_AUDIT.md P0-4/P0-7 — the shared, whole-application daily
  // call budget. Independent of any single user's own limit
  // (services/aiQuota.js) or the provider's own quota — this protects the
  // PROJECT's key from the aggregate of every user (or a dev session)
  // combined. Throws (no HTTP call made) once exhausted; see
  // ai/globalBudget.js.
  assertGlobalBudget(label);

  const payloadChars = JSON.stringify(normalized.messages).length;
  const estimatedInputTokens = estimateTokens(normalized.messages, normalized.system);
  const estimatedTokens = estimatedInputTokens + normalized.maxTokens;
  console.log(
    `[pipeline] Building prompt: ${label} (${normalized.system ? normalized.system.length : 0} system chars, ${payloadChars} content chars, ~${estimatedInputTokens} est. input tokens)`
  );

  // AI_PIPELINE_AUDIT.md P0-1 — acquireRateLimitSlot is deliberately NOT
  // called here anymore. It used to be called exactly once, right here,
  // before provider.chatComplete() — but every retry attempt and every
  // same-provider model-fallback attempt happens BELOW that single call,
  // firing real HTTP requests the limiter never knew about (up to ~8x
  // undercount for a sustained transient-error storm). The slot is now
  // acquired inside provider/openrouter.js's withRetry, immediately before
  // EVERY real HTTP attempt (shared by gemini.js) — so this function is
  // charged nothing directly; `estimatedTokens` is threaded through
  // callOpts so each of those per-attempt acquisitions uses the same
  // pre-computed estimate instead of recomputing it.
  recordGlobalCall();
  const callOpts = { system: normalized.system, messages: normalized.messages, maxTokens: normalized.maxTokens, timeoutMs, label, responseFormat: normalized.responseFormat, estimatedTokens };

  let response;
  try {
    response = await provider.chatComplete(callOpts);
  } catch (err) {
    if (!err.quotaExhausted) throw err;
    // Activate the cooldown for the provider that just proved it's
    // exhausted — every OTHER pending/future call to THIS provider
    // (sibling chunks already past their own cooldown check, a different
    // user's explain, the very next upload) sees it immediately from here
    // on, without each one having to independently rediscover it.
    activateCooldown(providerName, { retryAfterMs: err.retryAfterMs, model: err.model });

    // Cross-provider fallback — the LAST resort tier, tried only when the
    // active provider is confirmed exhausted. A quota/credit limit is
    // normally scoped to one provider account; a genuinely different
    // provider (separate API key, separate billing) is a real, separate
    // resource pool — unlike same-provider model fallback (removed on
    // quota, see gemini.js/openrouter.js), this is worth one try. Skips
    // entirely (no wasted call) if the fallback provider is unconfigured OR
    // already in its own cooldown.
    const fallbackProvider = getFallbackProvider();
    if (!fallbackProvider) throw err; // no second provider configured -> quotaExhausted propagates as-is, which is what tells the pipeline to pause into "waiting_for_ai" instead of failing
    const fallbackCooldown = getCooldown(fallbackProvider.name);
    if (fallbackCooldown) {
      console.warn(`[pipeline] ${label}: fallback provider "${fallbackProvider.name}" is also in cooldown — not attempting it.`);
      throw err;
    }
    console.warn(`[pipeline] ${label}: primary provider's quota is exhausted — trying secondary provider "${fallbackProvider.name}".`);
    recordGlobalCall();
    try {
      response = await fallbackProvider.chatComplete(callOpts);
    } catch (fallbackErr) {
      if (fallbackErr.quotaExhausted) {
        activateCooldown(fallbackProvider.name, { retryAfterMs: fallbackErr.retryAfterMs, model: fallbackErr.model });
      }
      fallbackErr.primaryProviderQuotaExhausted = true;
      fallbackErr.attemptedFallbackProvider = fallbackProvider.name;
      throw fallbackErr;
    }
  }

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
