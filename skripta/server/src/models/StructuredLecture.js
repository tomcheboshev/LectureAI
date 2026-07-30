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
    // Which path produced `chapters` — "layout" (rule-based extraction
    // succeeded) or "heuristic" (no usable layout signal, single-block
    // fallback used) — kept for debugging/QA, not used in any decision
    // logic. "ai" is kept in this enum only so documents written before
    // the structure-detection AI call was removed (see
    // docs/superpowers/specs/2026-07-30-remove-structure-detection-ai-call-design.md)
    // remain valid on read/re-save; no code path writes "ai" anymore.
    detectionMethod: { type: String, enum: ["layout", "ai", "heuristic"], required: true },
    // true whenever detectionMethod !== "layout" — i.e. the single-block
    // heuristic path was used because no layout signal was available.
    detectionFallback: { type: Boolean, default: false },
  },
  { timestamps: true }
);

// The actual per-user dedup lookup — see decision 1 in the design spec.
// unique:true also acts as a safety net against a rare double-write race
// (two concurrent uploads of identical content by the same user).
StructuredLectureSchema.index({ owner: 1, contentHash: 1 }, { unique: true });

export default mongoose.model("StructuredLecture", StructuredLectureSchema);
