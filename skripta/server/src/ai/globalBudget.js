// Global (whole-application, every user combined) daily AI call budget —
// AI_PIPELINE_AUDIT.md P0-4/P0-7. services/aiQuota.js already caps what one
// USER can spend; nothing previously capped the AGGREGATE across every
// user (or a dev session sharing the same key) combined — "Never allow one
// development session or one user to accidentally consume the entire
// project's AI quota" is only half-satisfied by a per-user limit alone.
// Checked once, at the same choke point as ai/quotaCooldown.js
// (ai/generation/callAi.js), so it applies uniformly to every call type —
// generation, chunk, synthesis, recovery, explain, image OCR — with no
// per-call-site opt-in required.
//
// In-memory / single-process (see DEPLOYMENT.md's single-instance
// constraint and quotaCooldown.js's identical reasoning) — resets when the
// UTC calendar day rolls over, checked lazily on each call rather than a
// timer. AI_GLOBAL_DAILY_CALL_LIMIT is a call-COUNT budget (simple, cheap,
// easy to reason about) rather than a token budget — AiUsage already
// records the authoritative token/cost figures for real analytics; this is
// a coarse circuit breaker, not a billing meter.
const DEFAULT_GLOBAL_DAILY_CALL_LIMIT = 500;
const GLOBAL_DAILY_CALL_LIMIT = Number(process.env.AI_GLOBAL_DAILY_CALL_LIMIT) || DEFAULT_GLOBAL_DAILY_CALL_LIMIT;

function currentDayKey() {
  return new Date().toISOString().slice(0, 10); // UTC calendar day, e.g. "2026-08-09"
}

let dayKey = currentDayKey();
let callsToday = 0;

function rollDayIfNeeded() {
  const key = currentDayKey();
  if (key !== dayKey) {
    dayKey = key;
    callsToday = 0;
  }
}

/**
 * Throws if today's global call budget is already spent. Call this BEFORE
 * making the request, not after — the whole point is to never place the
 * call at all once the budget is gone.
 */
export function assertGlobalBudget(label = "AI request") {
  rollDayIfNeeded();
  if (callsToday >= GLOBAL_DAILY_CALL_LIMIT) {
    const err = new Error(
      `The application's shared daily AI budget (${GLOBAL_DAILY_CALL_LIMIT} calls) has been reached. Please try again after the daily reset, or raise AI_GLOBAL_DAILY_CALL_LIMIT.`
    );
    err.userFacing = true;
    err.permanent = true;
    err.globalBudgetExceeded = true;
    // Reuses the existing recoverable-pause semantics (routes/packages.js's
    // markWaitingForAi, chunkedGeneration.js's abortState) — a spent global
    // budget is conceptually identical to a spent provider quota from the
    // caller's point of view: stop now, resume automatically once budget is
    // available again (tomorrow), no different code path needed.
    err.waitingForAi = true;
    err.failureCategory = "global_budget_exceeded";
    console.warn(`[global-budget] Rejecting "${label}" — daily budget exhausted (${callsToday}/${GLOBAL_DAILY_CALL_LIMIT}).`);
    throw err;
  }
}

/** Records one attempted logical call against today's budget. Call once budget has already been checked and the call is actually about to be made. */
export function recordGlobalCall() {
  rollDayIfNeeded();
  callsToday++;
}

export function getGlobalBudgetStatus() {
  rollDayIfNeeded();
  return { callsToday, limit: GLOBAL_DAILY_CALL_LIMIT, dayKey, remaining: Math.max(0, GLOBAL_DAILY_CALL_LIMIT - callsToday) };
}
