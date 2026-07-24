import mongoose from "mongoose";

const { Schema } = mongoose;

const ErrorLogSchema = new Schema(
  {
    level: { type: String, enum: ["error", "warn"], default: "error", index: true },
    message: { type: String, required: true },
    stack: String,
    context: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

// TTL index: ErrorLog has no long-term value past a debugging window (see
// docs/gdpr-compliance.md's retention table), so entries auto-expire after
// 90 days instead of growing forever. A TTL index also serves as a normal
// index for the admin panel's recent-errors query, so no separate
// {createdAt: -1} index is needed alongside it.
ErrorLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 90 });

export default mongoose.model("ErrorLog", ErrorLogSchema);
