// Single source of truth for the AI pipeline's retry ladder. Every retry
// loop in ai/ — the provider-level HTTP retry (provider/openrouter.js's
// withRetry, shared by gemini.js) and the app-level JSON-validation retry
// (ai/pipeline/retryLoop.js, used by chunkedGeneration.js/fullGeneration.js/
// sectionGeneration.js) — pulls its delay from here instead of each
// independently hardcoding its own backoff formula (previously six
// near-identical `2000 * 2 ** n` expressions scattered across five files).
//
// 2s -> 5s -> 10s between attempts — the full backoff SHAPE (used by the
// app-level retry loop, ai/pipeline/retryLoop.js, whose maxAttempts is
// controlled separately by MAX_CHUNK_ATTEMPTS in ai/pipeline/chunking.js).
// A section that still fails after its retry budget is marked pending for
// later automatic recovery (see services/generationCheckpoints.js), not
// failed outright.
export const RETRY_DELAYS_MS = [2000, 5000, 10000];

// AI_PIPELINE_AUDIT.md P0-3 ("collapse nested retries into ONE total
// attempt budget") — the provider-transport-level HTTP retry
// (provider/openrouter.js's withRetry, shared by gemini.js) previously
// defaulted to RETRY_DELAYS_MS.length (3 retries = 4 total HTTP attempts).
// Combined with the app-level retry loop's own attempts (MAX_CHUNK_ATTEMPTS,
// currently 2) and same-provider model fallback (up to 2 models), one
// logical call could fire up to ~8 real HTTP requests for a sustained
// transient error before giving up — all admitted through the rate limiter
// as if it were a single request (the exact bug the rate-limiter fix
// addresses separately). 1 retry (2 total attempts) at THIS layer, combined
// with the app level's own 2 attempts, caps a sustained-transient-error
// storm at 2×2=4 real HTTP requests per model instead of 2×4=8 — still
// enough to ride out a genuine one-off blip, without amplifying a real
// outage into dozens of wasted requests.
export const PROVIDER_HTTP_RETRIES = Number(process.env.AI_PROVIDER_HTTP_RETRIES) || 1;

// +/-20% jitter. Many generations retrying in lockstep against the same
// shared provider outage would otherwise all retry at the exact same
// instant once the delay elapses — turning "the provider just recovered"
// into an immediate second wave of simultaneous requests thick enough to
// trip the rate limit right back into the same failure. `attempt` is
// 0-indexed (0 = the delay before the second attempt).
export function delayForAttempt(attempt) {
  const base = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
  const jitter = base * 0.2 * (Math.random() * 2 - 1);
  return Math.round(base + jitter);
}
