// Single source of truth for the AI pipeline's retry ladder. Every retry
// loop in ai/ — the provider-level HTTP retry (provider/openrouter.js's
// withRetry, shared by gemini.js) and the app-level JSON-validation retry
// (ai/pipeline/retryLoop.js, used by chunkedGeneration.js/fullGeneration.js/
// sectionGeneration.js) — pulls its delay from here instead of each
// independently hardcoding its own backoff formula (previously six
// near-identical `2000 * 2 ** n` expressions scattered across five files).
//
// 2s -> 5s -> 10s between attempts (4 attempts total, counting the first) —
// long enough to ride out a genuinely transient blip (a per-minute rate
// limit window rolling over, a brief upstream 503) without hammering the
// provider, short enough that a real generation isn't stuck for minutes on
// a section that's going to succeed on retry anyway. A section that still
// fails after this ladder is marked pending for later automatic recovery
// (see services/generationCheckpoints.js), not failed outright.
export const RETRY_DELAYS_MS = [2000, 5000, 10000];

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
