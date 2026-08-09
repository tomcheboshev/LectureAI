// ============================================================================
// OpenRouter provider client — a single, provider-neutral chat-completions
// client (streaming + non-streaming, retry, timeout, JSON mode, image
// inputs, centralized error handling, usage/latency/model logging) that the
// rest of the app talks to instead of any one AI vendor's SDK. Everything
// here is plain `fetch` against OpenRouter's OpenAI-compatible REST API
// (https://openrouter.ai/docs/api-reference/chat-completion) — no vendor
// SDK dependency. The generic pieces (HTTP status classification,
// retry-with-backoff, token estimation) are exported on their own so a
// future provider (e.g. a direct OpenAI or Anthropic client) can reuse them
// instead of re-implementing the same retry/error logic.
// ============================================================================

import { sleep } from "../../utils/sleep.js";
import { logger } from "../../utils/logger.js";
import { delayForAttempt, PROVIDER_HTTP_RETRIES } from "../retryPolicy.js";
import { isModelIncompatible } from "../errorClassification.js";
import { acquireRateLimitSlot } from "../rateLimiter.js";

const BASE_URL = process.env.OPENROUTER_BASE_URL;
const API_KEY = process.env.OPENROUTER_API_KEY;

// Deliberately NOT "openrouter/free" — that id is OpenRouter's auto-router,
// which randomly selects a different underlying free model per request
// (announced Feb 2026). Model quality/speed/parameter-support then varies
// call to call, which is exactly what was producing unpredictable 300s
// timeouts: a request could land on a slow or overloaded model with no way
// to tell which one until it already hung. A single, specific, pinned model
// id has consistent latency and capability. Both the primary and fallback
// are configurable via .env — these code-level values are only the
// out-of-the-box default, not something callers should rely on staying the
// same.
//
// IMPORTANT: an OpenRouter model id MUST be provider-prefixed
// ("google/gemini-3.5-flash", not "gemini-3.5-flash") — a previous version
// of this file hardcoded bare, unprefixed, since-deprecated ids
// ("gemini-1.5-flash"/"gemini-1.5-flash-lite"). Those silently kicked in
// whenever OPENROUTER_MODEL/OPENROUTER_FALLBACK_MODEL was unset or blank in
// .env, and OpenRouter rejected every single request with a live-confirmed
// 400 `{"error":{"message":"gemini-1.5-flash is not a valid model ID"}}` —
// which this file's own FRIENDLY_MESSAGES[400] then reported as "The
// request sent to the AI model was malformed," identically on every chunk
// (not a rate-limit symptom at all). Re-verified live against
// GET /api/v1/models (not guessed) as of this fix: both ids below exist,
// are free, and support "response_format" (every generation call requests
// JSON mode) and image input (embedded diagrams are sent as inline images)
// — a model missing either would silently degrade output quality or reject
// requests outright once `provider.require_parameters` is set below.
// Free-tier model availability rotates on OpenRouter's end; re-check
// https://openrouter.ai/models before assuming these stay valid forever —
// and note that chatComplete() below now also falls back to
// FALLBACK_MODEL automatically if the primary one ever becomes invalid
// again (see isModelIncompatible), not just on a timeout, specifically so
// this exact failure mode degrades gracefully instead of hard-failing.
//
// PRODUCTION_AUDIT.md BUG-03: this used to read `process.env.GEMINI_MODEL ||
// process.env.OPENROUTER_MODEL` — with the default AI_PROVIDER=gemini
// configuration, GEMINI_MODEL is set (e.g. "gemini-2.5-flash", a bare,
// non-provider-prefixed id) and that `||` made it win, SILENTLY SHADOWING a
// correctly-configured, provider-prefixed OPENROUTER_MODEL
// (.env.example documents "google/gemma-4-26b-a4b-it:free"). That's
// precisely the "bare, unprefixed model id" failure mode the paragraph
// above already warns about — just reintroduced through a different path.
// This provider must only ever read its OWN env vars: OpenRouter is the
// cross-provider fallback tier (ai/provider/index.js's getFallbackProvider,
// used by callAi.js only after Gemini's own quota is exhausted), so this is
// exactly the moment resilience matters most and was silently broken.
const MODEL = process.env.OPENROUTER_MODEL;
const FALLBACK_MODEL = process.env.OPENROUTER_FALLBACK_MODEL;

// Same class of bug, one layer earlier: fail loudly at boot (once, cheap)
// rather than silently 400ing on the first real fallback attempt — which,
// by definition, only happens during an actual provider outage/quota
// exhaustion, the worst possible moment to discover a config mistake.
// Gated on API_KEY being set: this file is always imported (provider/index.js
// unconditionally imports every provider so getFallbackProvider() can probe
// each one), regardless of which provider is actually active — validating
// unconditionally would hard-crash boot over a stray/leftover
// OPENROUTER_MODEL value in an environment that never intends to use
// OpenRouter at all (OPENROUTER_API_KEY unset -> isConfigured() is false ->
// this provider can never actually be invoked, by getProvider() or
// getFallbackProvider() either one). Also skips the empty string (unset) and
// the known OpenRouter auto-router alias, which is deliberately NOT
// provider-prefixed.
function validateModelId(id, envVarName) {
  if (!id || id === "openrouter/auto") return;
  if (!id.includes("/")) {
    throw new Error(
      `${envVarName}="${id}" is not a valid OpenRouter model id — it must be provider-prefixed (e.g. "google/gemini-2.5-flash", not "gemini-2.5-flash"). See server/.env.example.`
    );
  }
}
if (API_KEY) {
  validateModelId(MODEL, "OPENROUTER_MODEL");
  validateModelId(FALLBACK_MODEL, "OPENROUTER_FALLBACK_MODEL");
}

// Sent per OpenRouter's own documented convention — used for their public
// rankings/analytics, not required for the API to function. Harmless if
// CLIENT_URL is unset.
const APP_REFERER = process.env.CLIENT_URL || "http://localhost:5173";
const APP_TITLE = "LectureAI";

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
// REUSABLE HELPERS — generic enough to be lifted into a future
// provider/<otherProvider>.js without change.
// ----------------------------------------------------------------------------

// Rough, deliberately conservative token estimate (~4 chars/token, the
// standard rule-of-thumb for English/code text) used only for local
// rate-limiter budgeting and diagnostic logging — the authoritative figure
// is always the `usage` object a completed response reports back.
export function estimateTokensFromChars(charCount) {
  return Math.ceil((Number(charCount) || 0) / 4);
}

// A 429 (rate limit) can mean two very different things: a per-minute limit
// that clears on its own in seconds, or the account being genuinely out of
// credits/quota, which retrying can never fix. OpenRouter and the models it
// proxies don't use one consistent error code for the second case, so this
// checks both the handful of machine-readable codes that do exist and the
// message text as a fallback.
function isQuotaExhaustion(status, body) {
  if (status !== 429 && status !== 402) return false;
  const code = String(body?.error?.code || "").toLowerCase();
  const message = String(body?.error?.message || "").toLowerCase();
  if (code.includes("insufficient_quota") || code.includes("insufficient_credits") || code === "402") return true;
  return /credit|quota|balance|insufficient.{0,10}(funds|credits)/i.test(message);
}

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

const FRIENDLY_MESSAGES = {
  400: "The request sent to the AI model was malformed. This is likely a bug — please report it.",
  401: "The AI service's API key is invalid or missing. Check the server's OPENROUTER_API_KEY configuration.",
  402: "The AI service requires additional credits to continue. Add credits at https://openrouter.ai/credits, then try again.",
  403: "The AI service's API key doesn't have permission for this model.",
  404: "The configured model was not found on OpenRouter. Check the server's OPENROUTER_MODEL configuration.",
  413: "This request was too large for the AI model to process, even after splitting. Please try a smaller file.",
  429: "The AI model hit a rate limit. Please wait a moment and try again.",
  500: "The AI service is temporarily unavailable. Please try again shortly.",
  502: "The AI service's upstream model is temporarily unavailable. Please try again shortly.",
  503: "The AI model is currently overloaded with requests. Please try again in a minute.",
  504: "The AI service timed out upstream. Please try again shortly.",
};

// Generic "call this, retry transient failures, give up on permanent ones"
// wrapper — not specific to OpenRouter's request shape, just its error
// classification. `retries` is additional attempts beyond the first; the
// default (PROVIDER_HTTP_RETRIES, retryPolicy.js — see AI_PIPELINE_AUDIT.md
// P0-3) backs off on the shared 2s/5s/10s schedule from retryPolicy.js —
// long enough to ride out a genuinely transient blip (a per-minute
// rate-limit window rolling over, a brief upstream 503) without hammering
// the provider, and a section that still fails after its attempts is
// handed to the checkpoint layer as pending for later automatic recovery
// rather than failing outright. A timeout (no HTTP status at all — the
// request never got a response) is NEVER retried here: retrying the exact
// same model that just took longer than `timeoutMs` to answer is unlikely
// to be fast the second time either. That case is handled one level up, by
// chatComplete falling back to a DIFFERENT model instead of repeating this
// one.
//
// AI_PIPELINE_AUDIT.md P0-1 ("the rate limiter must account for REAL
// outbound AI HTTP attempts"): `acquireRateLimitSlot` used to be called
// exactly ONCE per logical call, in callAi.js, before `provider.chatComplete()`
// — every retry attempt inside this loop (and every same-provider model
// fallback attempt, itself a fresh call into this same function) fired a
// real HTTP request WITHOUT ever re-acquiring a slot, so the limiter's
// belief about real request volume could undercount actual usage by up to
// ~8x. Acquiring a slot HERE, immediately before every single `fn(attempt)`
// call, means every real HTTP attempt — first try, every retry, every
// model-fallback attempt (each is its own withRetry() call) — consumes
// exactly one unit of budget, no exceptions, no hidden attempts underneath.
// `estimatedTokens` is the same per-request estimate callAi.js already
// computed for its (now-removed) single call site — threaded through here
// via callOpts so it doesn't need recomputing per attempt.
export async function withRetry(fn, { retries = PROVIDER_HTTP_RETRIES, label = "AI request", estimatedTokens = 0 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    await acquireRateLimitSlot(estimatedTokens, label);
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;

      if (err.permanent || err.timedOut) {
        logger.error(`[openrouter] ${label} failed permanently (attempt ${attempt + 1}/${retries + 1}): ${err.message} — not retrying.`);
        break;
      }
      // A network-level failure (DNS/connection/TLS — never got an HTTP
      // response at all) is just as transient as a 5xx and deserves the same
      // retry treatment; without this check, RETRYABLE_STATUSES.has(undefined)
      // silently evaluates to "not retryable" and a plain connection blip
      // gives up after a single attempt (see fetchJson's networkError tag in
      // this file and gemini.js).
      const isRetryable = err.networkError || RETRYABLE_STATUSES.has(err.status);
      if (!isRetryable || attempt === retries) {
        logger.error(`[openrouter] ${label} failed (${err.status ? `status ${err.status}` : "network error"}, attempt ${attempt + 1}/${retries + 1}): ${err.message} — giving up.`);
        break;
      }

      const delay = Number.isFinite(err.retryAfterMs) ? Math.min(err.retryAfterMs, 60000) : delayForAttempt(attempt);
      const reason = Number.isFinite(err.retryAfterMs) ? "honoring the API's Retry-After header" : "exponential backoff";
      logger.warn(`[openrouter] ${label} failed (${err.status ? `status ${err.status}` : "network error"}): ${err.message} — retrying in ${delay}ms (${reason}, attempt ${attempt + 1}/${retries})...`);
      await sleep(delay);
    }
  }
  throw lastErr;
}

// ----------------------------------------------------------------------------
// Request/response shape conversion — the only OpenRouter-specific part.
// Everything else in this file (and every caller) works with the neutral
// {role, text, images?} "turn" shape and the neutral response shape below.
// ----------------------------------------------------------------------------

function turnToMessage({ role, text, images }) {
  if (!images?.length) return { role, content: text };
  return {
    role,
    content: [
      { type: "text", text },
      ...images.map((img) => ({ type: "image_url", image_url: { url: `data:${img.mimeType};base64,${img.base64}` } })),
    ],
  };
}

// https://openrouter.ai/docs/api-reference/chat-completion — `model`,
// `messages`, `max_tokens`, `stream`, and `response_format` are the
// documented request fields this app needs. `provider.require_parameters`
// restricts routing to providers that actually support every parameter in
// this request (notably `response_format`) — without it, OpenRouter can
// silently route a JSON-mode request to a provider that ignores
// response_format entirely, which produces prose instead of JSON rather
// than an error, and was a second, independent source of unreliable output
// alongside the auto-router model-selection problem.
function buildRequestBody({ model, system, messages, maxTokens, responseFormat, stream }) {
  const chatMessages = [...(system ? [{ role: "system", content: system }] : []), ...messages.map(turnToMessage)];
  return {
    model,
    messages: chatMessages,
    max_tokens: maxTokens,
    stream: Boolean(stream),
    ...(responseFormat === "json" ? { response_format: { type: "json_object" }, provider: { require_parameters: true } } : {}),
  };
}

// OpenRouter normalizes finish_reason to: stop, length, content_filter,
// tool_calls, error (see docs) — "length" (hit max_tokens) and
// "content_filter" (safety block) are the two values calling code needs to
// react to specially. `native_finish_reason` (the raw, provider-specific
// value) is kept alongside for logging since it's often more informative
// for debugging a specific model's behavior.
function normalizeFinishReason(raw) {
  return raw || "stop";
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
  // Tags errors where the MODEL CHOICE itself is the problem (invalid/
  // deprecated id, no permission, no route supports a requested parameter)
  // as opposed to a structurally malformed payload that would fail
  // identically on any model — chatComplete() below uses this to decide
  // whether trying FALLBACK_MODEL is actually worth doing. See
  // errorClassification.js for the evidence behind each pattern.
  if (isModelIncompatible(status, message)) e.modelIncompatible = true;
  const retryAfterHeader = res.headers.get("retry-after");
  const retryAfterSecs = parseFloat(retryAfterHeader || "");
  if (Number.isFinite(retryAfterSecs)) e.retryAfterMs = retryAfterSecs * 1000;
  throw e;
}

function requestHeaders() {
  return {
    Authorization: `Bearer ${API_KEY}`,
    "Content-Type": "application/json",
    "HTTP-Referer": APP_REFERER,
    "X-Title": APP_TITLE,
  };
}

// Turns a plain "the call took too long" situation into an ACTUALLY
// cancelled request. The previous implementation raced the fetch against a
// separate timer (via a generic withTimeout helper) — that reports failure
// to the caller when the timer wins, but never touches the underlying
// connection, so the real HTTP request keeps running in the background
// until the model eventually answers or the OS/undici's own (much longer,
// or absent) socket timeout kicks in. AbortSignal.timeout() ties an actual
// abort to the fetch itself, so a "timeout" here means the connection is
// really torn down, not just ignored. Node/undici surfaces this as a
// DOMException named "TimeoutError", which is how the caller distinguishes
// "this attempt timed out" from every other failure mode.
async function fetchJson(url, body, timeoutMs) {
  try {
    const res = await fetch(url, { method: "POST", headers: requestHeaders(), body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) await throwForResponse(res);
    return await res.json();
  } catch (err) {
    if (err.name === "TimeoutError" || err.name === "AbortError") {
      const e = new Error(`The AI service did not respond within ${Math.round(timeoutMs / 1000)}s.`);
      e.timedOut = true;
      e.userFacing = true;
      throw e;
    }
    // A connection-level failure (DNS resolution failed, connection reset,
    // ECONNREFUSED, TLS handshake failure, ...) never gets an HTTP response
    // at all — Node/undici surface this as a plain TypeError with a `.cause`
    // chain, distinct from both a timeout (request sent, no answer in time)
    // and an HTTP error response (request completed, server said no).
    // Classically transient, worth retrying — tagged here so withRetry can
    // tell it apart from a genuinely permanent failure.
    if (err instanceof TypeError || err.cause) {
      const e = new Error(`Could not reach the AI service: ${err.message}`);
      e.networkError = true;
      e.userFacing = true;
      throw e;
    }
    throw err;
  }
}

// ----------------------------------------------------------------------------
// CORE: non-streaming chat completion.
// ----------------------------------------------------------------------------

async function attemptModel(model, { system, messages, maxTokens, timeoutMs, responseFormat, label, estimatedTokens }) {
  const body = buildRequestBody({ model, system, messages, maxTokens, responseFormat, stream: false });
  const payloadChars = JSON.stringify(body).length;
  logger.info(`[openrouter] ${label}: model=${model} maxTokens=${maxTokens} payloadChars=${payloadChars}`);

  const startedAt = Date.now();
  let data;
  try {
    data = await withRetry(() => fetchJson(`${BASE_URL}/chat/completions`, body, timeoutMs), { label, estimatedTokens });
  } catch (err) {
    // Tagged unconditionally (even if already set) so a caller — the
    // fallback-attempt catch in chatComplete, or chunkedGeneration.js's
    // diagnostics — always knows exactly which model actually produced this
    // failure, not just which one was configured as primary.
    err.model = model;
    throw err;
  }
  const durationMs = Date.now() - startedAt;

  const choice = data.choices?.[0];
  const text = choice?.message?.content || "";
  const finishReason = normalizeFinishReason(choice?.finish_reason);
  const usage = {
    promptTokens: data.usage?.prompt_tokens,
    completionTokens: data.usage?.completion_tokens,
    totalTokens: data.usage?.total_tokens,
  };
  const servedModel = data.model || model;
  // Confirmed live (not assumed from docs) that OpenRouter's chat completion
  // body does include a top-level "provider" field naming the actual
  // upstream inference provider that served the request (e.g. "Darkbloom",
  // "Google AI Studio") — genuinely more useful than the model id's org
  // slug, since one model can be served by several different providers.
  // Fall back to deriving from the model id only on the off chance a
  // response is missing it.
  const provider = data.provider || servedModel.split("/")[0];

  logger.info(
    `[openrouter] ${label} done: model=${servedModel} provider=${provider} durationMs=${durationMs} finishReason=${finishReason} nativeFinishReason=${choice?.native_finish_reason || "n/a"} inputTokens=${usage.promptTokens ?? "?"} outputTokens=${usage.completionTokens ?? "?"} totalTokens=${usage.totalTokens ?? "?"}`
  );

  return { text, finishReason, usage, model: servedModel, provider, durationMs };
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
    const e = new Error("The AI service's API key is invalid or missing. Check the server's OPENROUTER_API_KEY configuration.");
    e.userFacing = true;
    e.permanent = true;
    throw e;
  }

  const callOpts = { system, messages, maxTokens, timeoutMs, responseFormat, label, estimatedTokens };
  try {
    return await attemptModel(MODEL, callOpts);
  } catch (err) {
    // Automatic model fallback, tried once against a different configured
    // model — ONLY for a timeout or modelIncompatible (see
    // errorClassification.js: the PRIMARY model's id/route is the actual
    // problem — invalid/deprecated id, no permission, no route supports a
    // requested parameter — a different model plausibly fixes it; this is
    // the case that used to hard-fail every single chunk identically when
    // MODEL was invalid).
    //
    // AI_PIPELINE_AUDIT.md P0-2/BUG explicitly REMOVES quotaExhausted from
    // this trigger (it used to be here) — for a day/project-level quota
    // (the normal shape of a free tier), the primary and fallback models
    // draw from the SAME exhausted pool, so probing a second model never
    // helps and only spends another real request against an account
    // already known to be out of capacity. callAi.js is what now reacts to
    // quotaExhausted: it activates the shared cooldown (ai/quotaCooldown.js)
    // so every OTHER pending/future call — this one's sibling chunks, a
    // different user's request, everything — sees it immediately instead of
    // each independently re-discovering the same exhaustion.
    //
    // A structurally malformed payload (not model-related) or a transient
    // 5xx/429 (already retried against the same model inside
    // attemptModel/withRetry above) do NOT trigger this either — a
    // different model would fail on the same malformed payload too, and
    // blindly cycling models on every transient blip would just double the
    // retry storm.
    if ((err.timedOut || err.modelIncompatible) && FALLBACK_MODEL && FALLBACK_MODEL !== MODEL) {
      const reason = err.timedOut ? `timed out after ${timeoutMs}ms` : `model incompatibility (${err.message})`;
      logger.warn(`[openrouter] ${label} failed on primary model "${MODEL}" (${reason}) — retrying once with fallback model "${FALLBACK_MODEL}".`);
      try {
        return await attemptModel(FALLBACK_MODEL, callOpts);
      } catch (fallbackErr) {
        // Both models tried and both failed — annotate so logs/diagnostics
        // (chunkedGeneration.js, markFailed) show the full picture instead
        // of just whichever model happened to fail last.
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
// Streaming variant — same neutral response shape once the stream
// completes, plus an optional per-token callback for live consumption.
// Not currently wired into any generation call site (this app's generation
// pipeline is a polling background job, not a live connection), but kept as
// a first-class capability since a future feature (e.g. live chat replies)
// can use it as-is.
// ----------------------------------------------------------------------------

async function streamModel(model, { system, messages, maxTokens, timeoutMs, label }, onDelta) {
  const body = buildRequestBody({ model, system, messages, maxTokens, stream: true });
  logger.info(`[openrouter] ${label} (streaming): model=${model} maxTokens=${maxTokens}`);

  const startedAt = Date.now();
  const result = await withRetry(
    () =>
      (async () => {
        let res;
        try {
          res = await fetch(`${BASE_URL}/chat/completions`, { method: "POST", headers: requestHeaders(), body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
        } catch (err) {
          if (err.name === "TimeoutError" || err.name === "AbortError") {
            const e = new Error(`The AI service did not respond within ${Math.round(timeoutMs / 1000)}s.`);
            e.timedOut = true;
            e.userFacing = true;
            throw e;
          }
          // Same network-error tagging as fetchJson above, so a streaming
          // caller (once wired up) gets the same retry treatment.
          if (err instanceof TypeError || err.cause) {
            const e = new Error(`Could not reach the AI service: ${err.message}`);
            e.networkError = true;
            e.userFacing = true;
            throw e;
          }
          throw err;
        }
        if (!res.ok) await throwForResponse(res);

        let text = "";
        let finishReason = "stop";
        let usage = { promptTokens: undefined, completionTokens: undefined, totalTokens: undefined };
        let servedModel = model;
        let servedProvider = null;
        let buffered = "";

        for await (const chunk of res.body) {
          buffered += Buffer.isBuffer(chunk) ? chunk.toString("utf-8") : chunk;
          const lines = buffered.split("\n");
          buffered = lines.pop() || "";
          for (const line of lines) {
            const trimmed = line.trim();
            // SSE comment lines (leading ":") are a documented keep-alive
            // OpenRouter sends periodically — not data, safe to ignore
            // alongside anything else that isn't a "data:" line.
            if (!trimmed.startsWith("data:")) continue;
            const payload = trimmed.slice(5).trim();
            if (payload === "[DONE]") continue;
            let event;
            try {
              event = JSON.parse(payload);
            } catch {
              continue;
            }
            servedModel = event.model || servedModel;
            servedProvider = event.provider || servedProvider;
            const delta = event.choices?.[0]?.delta?.content;
            if (delta) {
              text += delta;
              onDelta?.(delta);
            }
            if (event.choices?.[0]?.finish_reason) finishReason = normalizeFinishReason(event.choices[0].finish_reason);
            if (event.usage) {
              usage = {
                promptTokens: event.usage.prompt_tokens,
                completionTokens: event.usage.completion_tokens,
                totalTokens: event.usage.total_tokens,
              };
            }
          }
        }

        return { text, finishReason, usage, model: servedModel, provider: servedProvider };
      })(),
    { label }
  );
  const durationMs = Date.now() - startedAt;
  const provider = result.provider || result.model.split("/")[0];

  logger.info(
    `[openrouter] ${label} done (streaming): model=${result.model} provider=${provider} durationMs=${durationMs} finishReason=${result.finishReason} inputTokens=${result.usage.promptTokens ?? "?"} outputTokens=${result.usage.completionTokens ?? "?"} totalTokens=${result.usage.totalTokens ?? "?"}`
  );

  return { ...result, provider, durationMs };
}

/**
 * @param {object} opts - same as chatComplete, minus `responseFormat` (OpenRouter's
 *   JSON mode and streaming aren't reliably combinable across every routed model).
 * @param {(deltaText: string) => void} [onDelta] - called once per streamed token/chunk.
 * @returns {Promise<{text: string, finishReason: string, usage: object, model: string, provider: string, durationMs: number}>}
 */
export async function chatCompleteStream({ system, messages, maxTokens, timeoutMs = 120000, label = "AI streaming request" } = {}, onDelta) {
  if (!API_KEY) {
    const e = new Error("The AI service's API key is invalid or missing. Check the server's OPENROUTER_API_KEY configuration.");
    e.userFacing = true;
    e.permanent = true;
    throw e;
  }

  const callOpts = { system, messages, maxTokens, timeoutMs, label };
  try {
    return await streamModel(MODEL, callOpts, onDelta);
  } catch (err) {
    if (err.timedOut && FALLBACK_MODEL && FALLBACK_MODEL !== MODEL) {
      logger.warn(`[openrouter] ${label} timed out on primary model "${MODEL}" after ${timeoutMs}ms — retrying once with fallback model "${FALLBACK_MODEL}".`);
      return streamModel(FALLBACK_MODEL, callOpts, onDelta);
    }
    throw err;
  }
}
