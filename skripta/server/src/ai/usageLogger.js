import AiUsage from "../models/AiUsage.js";
import { estimateCostUsd } from "../services/analytics/pricing.js";
import { classifyError } from "./errorClassification.js";

// Fire-and-forget usage logging — a logging failure must never fail the
// actual generation/chat call it's attached to. `response.model` is the
// model the provider actually served the request with, which can differ
// from the configured alias (e.g. an auto-router id routes to whichever
// underlying model is available) — logging the real served model is what
// makes cost/usage analytics meaningful.
export function logAiUsage(response, { ownerId, packageId, kind, retryCount = 0, label }) {
  if (!ownerId) return;
  const { promptTokens, completionTokens } = response?.usage || {};
  AiUsage.create({
    owner: ownerId,
    package: packageId,
    kind,
    model: response?.model,
    label,
    promptTokens,
    candidatesTokens: completionTokens,
    totalTokens: Number.isFinite(promptTokens) && Number.isFinite(completionTokens) ? promptTokens + completionTokens : undefined,
    estimatedCostUsd: estimateCostUsd({ model: response?.model, promptTokens, candidatesTokens: completionTokens }),
    durationMs: response?.durationMs,
    retryCount,
    cacheHit: Boolean(response?.cacheHit),
  }).catch((err) => console.error("AI usage log failed:", err));
}

// Companion to logAiUsage for a call that never produced a response at all
// (see errorClassification.js's classifyError) — previously a failed call
// (quota exhaustion, timeout, malformed request, ...) left zero trace in
// AiUsage, making "how often are we failing, and why" impossible to answer
// from usage data alone. No tokens/cost to log (nothing was billed), but
// model/category/label are exactly what's needed to see, e.g., "this
// package burned 5 quota_exhausted attempts across 3 chunks before pausing."
export function logAiFailure(err, { ownerId, packageId, kind, label }) {
  if (!ownerId) return;
  AiUsage.create({
    owner: ownerId,
    package: packageId,
    kind,
    model: err?.model,
    label,
    success: false,
    failureCategory: classifyError(err),
  }).catch((logErr) => console.error("AI failure log failed:", logErr));
}
