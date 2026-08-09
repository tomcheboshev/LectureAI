// ============================================================================
// Google Gemini provider client — same neutral interface as openrouter.js
// (chatComplete/chatCompleteStream/isConfigured/getModel/getFallbackModel),
// talking to Google's Generative Language API directly via plain `fetch` —
// no vendor SDK, matching this app's existing no-SDK convention. Reuses
// openrouter.js's `withRetry`/`estimateTokensFromChars` rather than
// duplicating them — those were deliberately written generic enough for
// exactly this (see that file's own header comment).
// ============================================================================

import { withRetry } from "./openrouter.js";
import { logger } from "../../utils/logger.js";
import { isModelIncompatible } from "../errorClassification.js";

const BASE_URL = process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta";
const API_KEY = process.env.GEMINI_API_KEY;

// gemini-2.5-flash: fast, cheap, and (unlike OpenRouter's rotating free
// auto-router) a single pinned model id with consistent latency/capability —
// same reasoning as openrouter.js's own MODEL comment. Both primary and
// fallback are env-overridable; these are only the out-of-the-box defaults.
// AI_PIPELINE_AUDIT.md section 5 — restores a safe hardcoded default
// (previously `process.env.GEMINI_MODEL` with NO fallback at all — an
// uncommitted, unintentional-looking regression found while implementing
// this audit: MODEL/FALLBACK_MODEL would silently resolve to `undefined`
// in any environment that didn't explicitly set these two vars, sending
// requests to `/models/undefined:generateContent` instead of failing at
// boot with a clear message). Unlike openrouter.js's MODEL (deliberately
// has NO fallback, see that file's BUG-03 comment — a wrong hardcoded
// OpenRouter id silently shadowed the real one), a hardcoded Gemini default
// here is safe: "gemini-2.5-flash" is Google's own current model id, not a
// guess, and unlike the OpenRouter bug this isn't reading a DIFFERENT
// provider's env var by mistake — it's this file's own, correctly-scoped
// env var with a sane fallback if unset.
const MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || "gemini-2.5-flash-lite";

export function getConfiguredModel() {
  return MODEL;
}

export function getFallbackModel() {
  return FALLBACK_MODEL;
}

export function isConfigured() {
  return Boolean(API_KEY);
}

// ----------------------------------------------------------------------------
// Request/response shape conversion — Gemini-specific. Everything else in
// this file (and every caller) works with the neutral {role, text, images?}
// "turn" shape and the neutral response shape below.
// ----------------------------------------------------------------------------

// Gemini uses "user"/"model" roles (not "assistant"), and images are inline
// base64 with no data-URI prefix (unlike OpenRouter's OpenAI-style
// image_url data URI).
function turnToContent({ role, text, images }) {
  const parts = [{ text }];
  for (const img of images || []) parts.push({ inlineData: { mimeType: img.mimeType, data: img.base64 } });
  return { role: role === "assistant" ? "model" : "user", parts };
}

function buildRequestBody({ system, messages, maxTokens, responseFormat }) {
  return {
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents: messages.map(turnToContent),
    generationConfig: {
      maxOutputTokens: maxTokens,
      ...(responseFormat === "json" ? { responseMimeType: "application/json" } : {}),
    },
  };
}

// Gemini's finishReason values: STOP, MAX_TOKENS, SAFETY, RECITATION,
// LANGUAGE, OTHER — normalized to the same neutral vocabulary
// openrouter.js uses ("stop"/"length"/"content_filter"/...) so callers
// never need to branch on which provider actually served the request.
function normalizeFinishReason(raw) {
  switch (raw) {
    case "MAX_TOKENS":
      return "length";
    case "SAFETY":
    case "RECITATION":
      return "content_filter";
    case "STOP":
    case undefined:
    case null:
      return "stop";
    default:
      return "stop";
  }
}

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

const FRIENDLY_MESSAGES = {
  400: "The request sent to the AI model was malformed. This is likely a bug — please report it.",
  401: "The AI service's API key is invalid or missing. Check the server's GEMINI_API_KEY configuration.",
  403: "The AI service's API key doesn't have permission for this model.",
  404: "The configured model was not found. Check the server's GEMINI_MODEL configuration.",
  413: "This request was too large for the AI model to process, even after splitting. Please try a smaller file.",
  429: "The AI model hit a rate limit. Please wait a moment and try again.",
  500: "The AI service is temporarily unavailable. Please try again shortly.",
  502: "The AI service's upstream model is temporarily unavailable. Please try again shortly.",
  503: "The AI model is currently overloaded with requests. Please try again in a minute.",
  504: "The AI service timed out upstream. Please try again shortly.",
};

// Mirrors openrouter.js's isQuotaExhaustion: a 429 can mean a per-minute
// limit (clears in seconds, worth retrying) or genuine quota exhaustion
// (retrying can never fix it) — Gemini's machine-readable signal for the
// second case is status "RESOURCE_EXHAUSTED" in the error body.
function isQuotaExhaustion(status, body) {
  if (status !== 429) return false;
  const apiStatus = String(body?.error?.status || "").toUpperCase();
  const message = String(body?.error?.message || "").toLowerCase();
  if (apiStatus === "RESOURCE_EXHAUSTED") return true;
  return /quota|billing/i.test(message);
}

async function parseErrorBody(res) {
  try {
    return await res.json();
  } catch {
    try {
      return { error: { message: await res.text() } };
    } catch {
      return { error: { message: res.statusText || "Unknown error" } };
    }
  }
}

async function throwForResponse(res) {
  const body = await parseErrorBody(res);
  const status = res.status;
  const message = body?.error?.message || `HTTP ${status}`;

  if (isQuotaExhaustion(status, body)) {
    const e = new Error("AI quota temporarily exhausted. Please try again later.");
    e.status = status;
    e.userFacing = true;
    e.permanent = true;
    e.quotaExhausted = true;
    throw e;
  }

  const friendly = FRIENDLY_MESSAGES[status];
  const e = new Error(friendly || message);
  e.status = status;
  e.rawMessage = message;
  if (friendly) e.userFacing = true;
  if (!RETRYABLE_STATUSES.has(status)) e.permanent = true;
  // Same model-vs-payload distinction as openrouter.js's throwForResponse —
  // see errorClassification.js and that file's comment for the reasoning.
  if (isModelIncompatible(status, message)) e.modelIncompatible = true;
  const retryAfterHeader = res.headers.get("retry-after");
  const retryAfterSecs = parseFloat(retryAfterHeader || "");
  if (Number.isFinite(retryAfterSecs)) e.retryAfterMs = retryAfterSecs * 1000;
  throw e;
}

// Same real-abort-not-just-a-race timeout pattern as openrouter.js's
// fetchJson — see that file's comment for why this matters.
async function fetchJson(url, body, timeoutMs) {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": API_KEY },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) await throwForResponse(res);
    return await res.json();
  } catch (err) {
    if (err.name === "TimeoutError" || err.name === "AbortError") {
      const e = new Error(`The AI service did not respond within ${Math.round(timeoutMs / 1000)}s.`);
      e.timedOut = true;
      e.userFacing = true;
      throw e;
    }
    // Same network-error tagging as openrouter.js's fetchJson — see that
    // file's comment. withRetry (shared from openrouter.js) is what actually
    // acts on this tag.
    if (err instanceof TypeError || err.cause) {
      const e = new Error(`Could not reach the AI service: ${err.message}`);
      e.networkError = true;
      e.userFacing = true;
      throw e;
    }
    throw err;
  }
}

async function attemptModel(model, { system, messages, maxTokens, timeoutMs, responseFormat, label, estimatedTokens }) {
  const body = buildRequestBody({ system, messages, maxTokens, responseFormat });
  const payloadChars = JSON.stringify(body).length;
  logger.info(`[gemini] ${label}: model=${model} maxTokens=${maxTokens} payloadChars=${payloadChars}`);

  const startedAt = Date.now();
  let data;
  try {
    data = await withRetry(() => fetchJson(`${BASE_URL}/models/${model}:generateContent`, body, timeoutMs), { label, estimatedTokens });
  } catch (err) {
    err.model = model;
    throw err;
  }
  const durationMs = Date.now() - startedAt;

  const candidate = data.candidates?.[0];
  // Gemini splits text across one-or-more `parts` per candidate (rare for a
  // single-turn JSON response, but not guaranteed) — join defensively
  // rather than assuming exactly one part like OpenRouter's single content
  // string.
  const text = (candidate?.content?.parts || []).map((p) => p.text || "").join("");
  const finishReason = normalizeFinishReason(candidate?.finishReason);
  const usage = {
    promptTokens: data.usageMetadata?.promptTokenCount,
    completionTokens: data.usageMetadata?.candidatesTokenCount,
    totalTokens: data.usageMetadata?.totalTokenCount,
  };

  logger.info(
    `[gemini] ${label} done: model=${model} durationMs=${durationMs} finishReason=${finishReason} nativeFinishReason=${candidate?.finishReason || "n/a"} inputTokens=${usage.promptTokens ?? "?"} outputTokens=${usage.completionTokens ?? "?"} totalTokens=${usage.totalTokens ?? "?"}`
  );

  return { text, finishReason, usage, model, provider: "google", durationMs };
}

/**
 * @param {object} opts
 * @param {string} [opts.system] - system prompt.
 * @param {Array<{role: "user"|"assistant", text: string, images?: Array<{mimeType:string, base64:string}>}>} opts.messages
 * @param {number} opts.maxTokens
 * @param {number} [opts.timeoutMs]
 * @param {"json"} [opts.responseFormat] - request JSON-mode output.
 * @param {string} [opts.label] - for logging.
 * @param {number} [opts.estimatedTokens] - pre-computed per-request token estimate (callAi.js), forwarded to every real HTTP attempt for rate-limit budgeting.
 * @returns {Promise<{text: string, finishReason: string, usage: {promptTokens:number, completionTokens:number, totalTokens:number}, model: string, provider: string, durationMs: number}>}
 */
export async function chatComplete({ system, messages, maxTokens, timeoutMs = 120000, responseFormat, label = "AI request", estimatedTokens = 0 } = {}) {
  if (!API_KEY) {
    const e = new Error("The AI service's API key is invalid or missing. Check the server's GEMINI_API_KEY configuration.");
    e.userFacing = true;
    e.permanent = true;
    throw e;
  }

  const callOpts = { system, messages, maxTokens, timeoutMs, responseFormat, label, estimatedTokens };
  try {
    return await attemptModel(MODEL, callOpts);
  } catch (err) {
    // Same policy as openrouter.js's chatComplete — fall back once, to a
    // different configured model, ONLY on a timeout or a model-incompatible
    // error (invalid/deprecated model id, no permission, model not found —
    // see errorClassification.js). AI_PIPELINE_AUDIT.md P0-2 explicitly
    // REMOVES quotaExhausted from this trigger (previously here): for a
    // day/project-level free-tier quota, flash and flash-lite draw from the
    // SAME exhausted pool, so probing the fallback model never helps and
    // only spends a second real request against an account already known
    // to be out of capacity. callAi.js now reacts to quotaExhausted
    // directly — activating the shared cooldown (ai/quotaCooldown.js) so
    // every other pending/future call sees it immediately. A structurally
    // malformed payload or a transient 5xx/429 (already retried against the
    // same model above) does NOT trigger this either.
    if ((err.timedOut || err.modelIncompatible) && FALLBACK_MODEL && FALLBACK_MODEL !== MODEL) {
      const reason = err.timedOut ? `timed out after ${timeoutMs}ms` : `model incompatibility (${err.message})`;
      logger.warn(`[gemini] ${label} failed on primary model "${MODEL}" (${reason}) — retrying once with fallback model "${FALLBACK_MODEL}".`);
      try {
        return await attemptModel(FALLBACK_MODEL, callOpts);
      } catch (fallbackErr) {
        fallbackErr.primaryModel = MODEL;
        fallbackErr.fallbackModel = FALLBACK_MODEL;
        fallbackErr.bothModelsFailed = true;
        throw fallbackErr;
      }
    }
    throw err;
  }
}

// ----------------------------------------------------------------------------
// Streaming variant. Not currently wired into any generation call site
// (same as openrouter.js's — this app's pipeline polls, it doesn't stream),
// kept as a first-class capability for the same reason.
// ----------------------------------------------------------------------------

async function streamModel(model, { system, messages, maxTokens, timeoutMs, label }, onDelta) {
  const body = buildRequestBody({ system, messages, maxTokens });
  logger.info(`[gemini] ${label} (streaming): model=${model} maxTokens=${maxTokens}`);

  const startedAt = Date.now();
  const result = await withRetry(
    () =>
      (async () => {
        let res;
        try {
          res = await fetch(`${BASE_URL}/models/${model}:streamGenerateContent?alt=sse`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": API_KEY },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (err) {
          if (err.name === "TimeoutError" || err.name === "AbortError") {
            const e = new Error(`The AI service did not respond within ${Math.round(timeoutMs / 1000)}s.`);
            e.timedOut = true;
            e.userFacing = true;
            throw e;
          }
          throw err;
        }
        if (!res.ok) await throwForResponse(res);

        let text = "";
        let finishReason = "stop";
        let usage = { promptTokens: undefined, completionTokens: undefined, totalTokens: undefined };
        let buffered = "";

        for await (const chunk of res.body) {
          buffered += Buffer.isBuffer(chunk) ? chunk.toString("utf-8") : chunk;
          const lines = buffered.split("\n");
          buffered = lines.pop() || "";
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            const payload = trimmed.slice(5).trim();
            if (!payload) continue;
            let event;
            try {
              event = JSON.parse(payload);
            } catch {
              continue;
            }
            const candidate = event.candidates?.[0];
            const delta = (candidate?.content?.parts || []).map((p) => p.text || "").join("");
            if (delta) {
              text += delta;
              onDelta?.(delta);
            }
            if (candidate?.finishReason) finishReason = normalizeFinishReason(candidate.finishReason);
            if (event.usageMetadata) {
              usage = {
                promptTokens: event.usageMetadata.promptTokenCount,
                completionTokens: event.usageMetadata.candidatesTokenCount,
                totalTokens: event.usageMetadata.totalTokenCount,
              };
            }
          }
        }

        return { text, finishReason, usage, model };
      })(),
    { label }
  );
  const durationMs = Date.now() - startedAt;

  logger.info(
    `[gemini] ${label} done (streaming): model=${result.model} durationMs=${durationMs} finishReason=${result.finishReason} inputTokens=${result.usage.promptTokens ?? "?"} outputTokens=${result.usage.completionTokens ?? "?"} totalTokens=${result.usage.totalTokens ?? "?"}`
  );

  return { ...result, provider: "google", durationMs };
}

/**
 * @param {object} opts - same as chatComplete, minus `responseFormat`.
 * @param {(deltaText: string) => void} [onDelta] - called once per streamed token/chunk.
 * @returns {Promise<{text: string, finishReason: string, usage: object, model: string, provider: string, durationMs: number}>}
 */
export async function chatCompleteStream({ system, messages, maxTokens, timeoutMs = 120000, label = "AI streaming request" } = {}, onDelta) {
  if (!API_KEY) {
    const e = new Error("The AI service's API key is invalid or missing. Check the server's GEMINI_API_KEY configuration.");
    e.userFacing = true;
    e.permanent = true;
    throw e;
  }

  const callOpts = { system, messages, maxTokens, timeoutMs, label };
  try {
    return await streamModel(MODEL, callOpts, onDelta);
  } catch (err) {
    if (err.timedOut && FALLBACK_MODEL && FALLBACK_MODEL !== MODEL) {
      logger.warn(`[gemini] ${label} timed out on primary model "${MODEL}" after ${timeoutMs}ms — retrying once with fallback model "${FALLBACK_MODEL}".`);
      return streamModel(FALLBACK_MODEL, callOpts, onDelta);
    }
    throw err;
  }
}
