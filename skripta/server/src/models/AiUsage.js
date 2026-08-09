import mongoose from "mongoose";

const { Schema } = mongoose;

// Append-only log, one document per AI provider chat-completion call.
// Nothing read the response's usage data before this — there was zero
// AI-cost/usage visibility anywhere in the app.
const AiUsageSchema = new Schema(
  {
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    package: { type: Schema.Types.ObjectId, ref: "StudyPackage", index: true },
    kind: {
      type: String,
      enum: ["generate", "generate_chunk", "generate_synthesis", "regenerate", "explain", "image_extract", "structure"],
      required: true,
      index: true,
    },
    model: String,
    promptTokens: Number,
    candidatesTokens: Number,
    totalTokens: Number,
    estimatedCostUsd: Number,
    // Reliability/monitoring fields (requirement 12: detect bottlenecks
    // automatically) — durationMs is the real wall-clock time the call
    // took; retryCount is how many APP-LEVEL retries (see
    // ai/pipeline/retryLoop.js — bad/truncated JSON output, not the
    // provider-level HTTP retry inside a single attempt) it took to get
    // this successful result, 0 meaning it succeeded on the first try;
    // cacheHit means this "call" cost nothing at all — served from
    // ai/pipeline/responseCache.js without touching the provider or the
    // rate limiter.
    durationMs: Number,
    retryCount: { type: Number, default: 0 },
    cacheHit: { type: Boolean, default: false },
    // A failed call is now logged too (see usageLogger.js's logAiFailure),
    // not just successful ones — previously a quota-exhausted/malformed/
    // timed-out call left zero trace in AiUsage at all, making "how much of
    // our AI budget is being spent on failures, and why" unanswerable from
    // this collection alone. failureCategory mirrors ai/errorClassification.js's
    // classifyError() output (quota_exhausted, rate_limited, timeout, etc.);
    // absent/undefined on a successful row.
    success: { type: Boolean, default: true },
    failureCategory: String,
    // Free-text call-site label (e.g. `summarizing "file.pdf" (part 2/5)`) —
    // the same string already passed to callAi()'s own `label` option and
    // logged to stdout; persisting it here too means a chunk-level failure
    // is traceable straight from the database, not just from log-grepping
    // by timestamp.
    label: String,
  },
  { timestamps: true }
);

AiUsageSchema.index({ owner: 1, createdAt: -1 });

// Deliberately NOT TTL-indexed like ErrorLog — this has real long-term
// analytics value (cost/usage history), so the right move is periodic
// archival to cold storage, not deletion. Not implemented: that needs
// object storage, which doesn't exist yet (see
// docs/adr/0002-avatar-object-storage.md — the same gap, one level up).
// Tracked as an open item in production_tasks.md's Database category.

export default mongoose.model("AiUsage", AiUsageSchema);
