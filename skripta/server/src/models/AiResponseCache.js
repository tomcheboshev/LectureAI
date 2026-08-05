import mongoose from "mongoose";

const { Schema } = mongoose;

// Cross-user, content-addressed cache of AI provider responses — see
// ai/pipeline/responseCache.js for the hashing/lookup logic that uses this.
// Deliberately has NO owner/package field: the whole point is that two
// different users whose input happens to produce a byte-identical prompt
// get the same cached response, with no per-user scoping at all.
const AiResponseCacheSchema = new Schema(
  {
    promptHash: { type: String, required: true, unique: true },
    responseText: { type: String, required: true },
    model: String,
  },
  { timestamps: true }
);

// 30-day TTL — long enough that a genuinely repeated prompt (the same
// lecture re-uploaded, the same section regenerated) still hits, short
// enough that entries don't accumulate forever alongside prompt/schema
// changes that would make an old cached response no longer match what the
// current pipeline expects.
AiResponseCacheSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 30 });

export default mongoose.model("AiResponseCache", AiResponseCacheSchema);
