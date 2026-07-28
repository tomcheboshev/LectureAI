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
