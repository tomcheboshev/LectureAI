import mongoose from "mongoose";

const { Schema } = mongoose;

// One reusable, deterministic-representation document per unique
// {owner, contentHash} — NOT embedded in StudyPackage, because it needs to
// be looked up independent of any specific package for per-user dedup (see
// services/structuredLecture.js), and future sub-projects (chapter-level
// regeneration, chat context retrieval) will query it directly without
// loading a full StudyPackage. See
// docs/superpowers/specs/2026-07-28-structured-lecture-json-design.md.
const BlockSchema = new Schema(
  {
    type: {
      type: String,
      enum: [
        "prose",
        "definition",
        "formula",
        "example",
        "algorithm",
        "procedure",
        "table",
        "code",
        "warning",
        "important_note",
      ],
      required: true,
    },
    text: { type: String, required: true },
    tableData: {
      headers: [String],
      rows: [[String]],
    },
  },
  { _id: false }
);

const SectionSchema = new Schema(
  {
    title: { type: String, default: null },
    order: { type: Number, required: true },
    blocks: { type: [BlockSchema], default: [] },
  },
  { _id: false }
);

const ChapterSchema = new Schema(
  {
    title: { type: String, required: true },
    order: { type: Number, required: true },
    sections: { type: [SectionSchema], default: [] },
  },
  { _id: false }
);

const StructuredLectureSchema = new Schema(
  {
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    // SHA-256 hex digest of the cleaned text this was built from — the
    // per-user dedup key (services/structuredLecture.js).
    contentHash: { type: String, required: true },
    sourceType: {
      type: String,
      enum: ["pdf", "docx", "pptx", "image", "txt", "md", "srt", "vtt", "youtube", "mixed"],
      required: true,
    },
    chapters: { type: [ChapterSchema], default: [] },
    keywords: { type: [String], default: [] },
    // Which path produced `chapters` — "layout" (rule-based, Tasks 4-6) or
    // "ai" (the narrow structure-detection call, Task 7) — kept for
    // debugging/QA, not used in any decision logic.
    detectionMethod: { type: String, enum: ["layout", "ai"], required: true },
    // true only when the AI structure call failed/timed out and the safe
    // single-block fallback (see Task 8) was used instead.
    detectionFallback: { type: Boolean, default: false },
  },
  { timestamps: true }
);

// The actual per-user dedup lookup — see decision 1 in the design spec.
// unique:true also acts as a safety net against a rare double-write race
// (two concurrent uploads of identical content by the same user).
StructuredLectureSchema.index({ owner: 1, contentHash: 1 }, { unique: true });

export default mongoose.model("StructuredLecture", StructuredLectureSchema);
