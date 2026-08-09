// Per-user AI action quota — PRODUCTION_AUDIT.md BUG-02: explain/regenerate/
// generate-assessment all fire real, billed AI calls with no per-user
// accounting anywhere (AiUsage is logged but only ever read by admin
// reporting, never enforced). A single authenticated user looping one of
// these endpoints could otherwise drive unbounded provider cost. Deliberately
// separate from `AiUsage` (an append-only per-call log with no per-owner
// aggregate) — a single small counter on `User`, read/incremented under a
// per-user lock, is enough to enforce a coarse daily budget without an
// aggregation query on every request. This is an abuse guardrail, not a
// precision billing meter — AiUsage remains the source of truth for cost
// analytics.
import User from "../models/User.js";
import { planLimits, upgradeError } from "./subscription.js";
import { withLock } from "../utils/mutex.js";

const WINDOW_MS = 24 * 60 * 60 * 1000;

// Own lock namespace, deliberately distinct from the `String(userId)` key
// assertPackageLimit's create-flow already locks on (routes/packages.js) —
// an explain/regenerate call has no reason to serialize behind an unrelated
// package-creation request from the same user.
function lockKey(userId) {
  return `ai-quota:${userId}`;
}

/**
 * Throws a 402 upgradeError if this user has exhausted their daily AI-action
 * budget; otherwise atomically records this action and returns. Call this
 * BEFORE making the actual AI call (explain/regenerate/generate-assessment),
 * not after — the whole point is to stop the call from happening at all once
 * the budget is spent.
 */
export async function assertAiActionAllowed(userId, plan) {
  const limit = planLimits(plan).maxAiActionsPerDay;
  if (!Number.isFinite(limit)) return; // Infinity or unset -> unmetered plan

  await withLock(lockKey(userId), async () => {
    const user = await User.findById(userId, "aiActionUsage").lean();
    const usage = user?.aiActionUsage;
    const now = Date.now();
    const windowStartMs = usage?.windowStart ? new Date(usage.windowStart).getTime() : 0;
    const windowExpired = !usage?.windowStart || now - windowStartMs >= WINDOW_MS;

    if (windowExpired) {
      // First action of a fresh window is always allowed — reset and count it.
      await User.updateOne({ _id: userId }, { aiActionUsage: { count: 1, windowStart: new Date(now) } });
      return;
    }

    const currentCount = usage.count || 0;
    if (currentCount >= limit) {
      const resetAt = new Date(windowStartMs + WINDOW_MS);
      throw upgradeError(
        "ai_action_limit",
        `You've reached today's limit of ${limit} AI-assisted actions (explain/regenerate/assessment) on the ${plan} plan. This resets ${resetAt.toISOString()}, or upgrade for a higher limit.`,
        { limit, plan, resetAt }
      );
    }

    await User.updateOne({ _id: userId }, { $inc: { "aiActionUsage.count": 1 } });
  });
}
