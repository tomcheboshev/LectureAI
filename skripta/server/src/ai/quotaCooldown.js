// Centralized, provider-scoped, in-memory quota cooldown —
// AI_PIPELINE_AUDIT.md P0-2 ("The first quota failure should protect the
// entire application from wasting more requests"). Before this, a genuine
// RESOURCE_EXHAUSTED from Gemini only stopped the ONE chunk that hit it
// (chunkedGeneration.js's own `abortState`, scoped to a single generation's
// sibling chunks) — a concurrent generation for a DIFFERENT package, a
// different user's explain/regenerate, or the next upload started 10
// seconds later would all independently re-discover the exact same
// account-wide exhaustion, each burning a real HTTP request to find out
// something already known. This module is checked once, at the single
// choke point every AI call already goes through (ai/generation/callAi.js),
// so every caller — generation, chunk, synthesis, recovery, explain, image
// OCR — sees the SAME answer instantly, before making any network request.
//
// Deliberately separate from ai/rateLimiter.js (throughput: how FAST calls
// may go out) and ai/globalBudget.js (how MANY calls total per day) — this
// is a reactive circuit breaker (a call just failed with a specific,
// unambiguous signal that retrying is pointless), not a proactive throttle.
// Three complementary mechanisms, one integration point (callAi.js), not
// three competing ones.
//
// In-memory / single-process by design (see DEPLOYMENT.md's single-instance
// constraint) — get/set keyed by provider name, storing a plain
// {until, reason, model, since} record, is intentionally the same shape a
// Redis-backed replacement (`SET quota-cooldown:<provider> <json> PX <ms>`)
// would use, so swapping the backing store later is an implementation
// change inside this file, not an API change for callAi.js or any other
// caller.

const DEFAULT_COOLDOWN_MS = Number(process.env.AI_QUOTA_COOLDOWN_MS) || 5 * 60 * 1000; // used when the provider gave no Retry-After
const MAX_COOLDOWN_MS = 60 * 60 * 1000; // 1h ceiling — never silently pause "forever" on a bad/huge Retry-After reading

const cooldowns = new Map(); // provider name -> { until, reason, model, since }

/**
 * Records that `providerName` just reported genuine quota exhaustion.
 * Idempotent-safe under concurrent callers (e.g. 2 sibling chunks both
 * hitting RESOURCE_EXHAUSTED within milliseconds of each other): never
 * SHORTENS an already-active cooldown, so the second caller's own
 * (possibly smaller, possibly absent) Retry-After can't reset the clock
 * backwards.
 */
export function activateCooldown(providerName, { retryAfterMs, reason = "quota_exhausted", model } = {}) {
  const durationMs = Math.min(Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : DEFAULT_COOLDOWN_MS, MAX_COOLDOWN_MS);
  const until = Date.now() + durationMs;
  const existing = cooldowns.get(providerName);
  if (existing && existing.until > until) return existing;
  const record = { until, reason, model, since: new Date() };
  cooldowns.set(providerName, record);
  console.warn(`[quota-cooldown] "${providerName}" entering cooldown for ${Math.round(durationMs / 1000)}s (${reason}${model ? `, model=${model}` : ""}) — every pending/future call to this provider will short-circuit until it clears.`);
  return record;
}

/** Returns the active cooldown record for `providerName`, or null if none/expired (and clears an expired one). */
export function getCooldown(providerName) {
  const record = cooldowns.get(providerName);
  if (!record) return null;
  if (Date.now() >= record.until) {
    cooldowns.delete(providerName);
    return null;
  }
  return record;
}

export function isInCooldown(providerName) {
  return getCooldown(providerName) !== null;
}

/** Manual override (e.g. a user-triggered retry deciding to try anyway) — not currently called automatically. */
export function clearCooldown(providerName) {
  cooldowns.delete(providerName);
}

/** Diagnostics/admin surfacing — every currently-active cooldown, pruning expired ones as a side effect. */
export function getAllCooldowns() {
  const now = Date.now();
  const active = {};
  for (const [name, record] of cooldowns) {
    if (record.until > now) active[name] = record;
    else cooldowns.delete(name);
  }
  return active;
}
