import mongoose from "mongoose";

const { Schema } = mongoose;

// The AI output is validated in the service layer; here we keep the schema
// flexible (Mixed) for nested structures so a slightly different shape
// never crashes a save, while still indexing the fields we query on.
const StudyPackageSchema = new Schema(
  {
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },

    // Soft-delete: null while active. DELETE /api/packages/:id sets this
    // instead of actually deleting — mirrors User's own
    // deletionScheduledAt-with-reactivate pattern (services/auth/deletion.js)
    // rather than the previous immediate, unrecoverable hard delete. Every
    // normal list/get query filters `deletedAt: null`; the trash-list route
    // is the one place that queries the opposite. services/packageDeletion.js's
    // purgeDeletedPackages() hard-deletes (with the same QuizAttempt/
    // FlashcardReview/AiUsage cascade the old immediate-delete used to do
    // inline) once 30 days have passed.
    deletedAt: { type: Date, default: null, index: true },

    // Generation runs asynchronously (extract -> generate -> save); the
    // frontend polls GET /:id/status while this progresses.
    status: {
      type: String,
      enum: ["queued", "extracting", "generating", "saving", "completed", "failed"],
      default: "completed", // legacy/synchronous creation paths default to already-done
      index: true,
    },
    progress: { type: Number, default: 100, min: 0, max: 100 },
    // Human-readable detail shown alongside the progress bar during
    // multi-file/chunked generation, e.g. "Summarizing lecture2.pptx (2/4)…"
    // — not set for the single-call path, which has no meaningful
    // per-document breakdown to report.
    progressDetail: String,
    generationError: String,

    // UX_AI_OPTIMIZATION_PLAN.md Section 7 — quiz/flashcards/practice
    // tasks/true-false are no longer generated at upload time. `status`
    // becomes "completed" as soon as the TEACHING half
    // (summary/core_concepts/study_notes) is ready — the user can start
    // reading immediately — while this field tracks the separate,
    // on-demand generation of the assessment half, triggered the first
    // time the user opens one of those tabs (POST /:id/generate-assessment).
    // "completed" is the default so every package created before this field
    // existed, and any current-path package that still generates both
    // halves at once (the chunked path, see chunkedGeneration.js's own
    // note), is correctly treated as already having its assessment content
    // rather than incorrectly prompting for generation that already ran.
    assessmentStatus: {
      type: String,
      enum: ["completed", "pending", "generating", "failed"],
      default: "completed",
    },
    assessmentError: String,

    // Set once structure detection (Tasks 4-9) has run for this package's
    // input — null for packages created before this sub-project existed, or
    // for a package whose structure-detection step itself failed in a way
    // that couldn't even produce the safe single-block fallback (never
    // blocks package generation either way — see services/structuredLecture.js).
    structuredLectureId: { type: Schema.Types.ObjectId, ref: "StructuredLecture", default: null },

    metadata: {
      video_title: { type: String, default: "Generating…", index: true },
      subject: { type: String, index: true },
      material_category: { type: String, index: true },
      estimated_level: String,
      estimated_duration_minutes: Number,
      content_type: String,
      language_detected: String,
      transcript_quality: String,
      short_description: String,
    },
    summary: { type: [Schema.Types.Mixed], default: [] },
    full_lecture_summary: String,
    core_concepts: { type: [Schema.Types.Mixed], default: [] },
    study_notes: { type: Schema.Types.Mixed, default: {} },
    quiz: { type: [Schema.Types.Mixed], default: [] },
    flashcards: { type: [Schema.Types.Mixed], default: [] },
    // Each entry's expected_answer/key_terms power deterministic (non-AI)
    // answer checking — see client/src/composables/useAnswerChecking.js.
    practice_tasks: { type: [Schema.Types.Mixed], default: [] },
    true_false_questions: { type: [Schema.Types.Mixed], default: [] },
    learning_objectives: { type: [String], default: [] },
    prerequisites: { type: [String], default: [] },
    recommended_next_steps: { type: [String], default: [] },
    // Auditable log of phonetic/homophone transcription errors the AI healed
    // (e.g. "vortex" -> "vertex") — keeps that correction visible instead of
    // a silent, untraceable rewrite of the source material.
    transcription_corrections: { type: [Schema.Types.Mixed], default: [] },
    source: {
      type: {
        type: String,
        enum: ["transcript", "youtube", "pdf", "docx", "pptx", "txt", "md", "srt", "vtt", "image", "mixed"],
        default: "transcript",
      },
      url: String,
      thumbnail: String,
      channel: String,
      duration_seconds: Number,
      filename: String,
    },
    // Per-source progress checkpoint for the chunked generation path (see
    // ai/generation/chunkedGeneration.js and services/generationCheckpoints.js)
    // — persisted the moment each source's chapters are ready, not held in
    // memory until one final save at the end of the whole generation. This
    // is what makes a mid-generation crash/restart recoverable:
    // reconcileStrandedJobs can resume from whichever sources already
    // completed instead of losing that (real, billed) AI work and
    // regenerating the entire package from scratch. "pending" means every
    // retry attempt so far failed but more remain (see MAX_CHECKPOINT_ATTEMPTS
    // in generationCheckpoints.js); "failed" is terminal — the automatic
    // recovery sweep stops retrying it, though a user-triggered retry of the
    // whole package still tries again. Absent/empty for the single-call path
    // (nothing to checkpoint mid-flight — one call either succeeds or
    // doesn't) and for packages generated before this existed.
    generationCheckpoints: {
      type: [
        {
          sourceOrder: { type: Number, required: true },
          status: { type: String, enum: ["completed", "pending", "failed"], required: true },
          chapters: { type: [Schema.Types.Mixed], default: undefined },
          corrections: { type: [Schema.Types.Mixed], default: undefined },
          attempts: { type: Number, default: 0 },
          lastError: String,
        },
      ],
      default: undefined,
    },

    // Present when generated from one or more uploaded files (multi-file
    // upload); each entry is one source document, in upload order.
    sources: {
      type: [
        {
          filename: String,
          file_type: String,
          order: Number,
          extracted_text: { type: String, select: false },
          metadata: Schema.Types.Mixed,
        },
      ],
      default: undefined,
    },
    raw_transcript: { type: String, select: false }, // kept for regeneration, not sent to client by default
  },
  { timestamps: true }
);

// GET /api/packages queries find({owner, deletedAt: null}).sort({createdAt:
// -1}) — deletedAt included in the compound index (not just a separate
// index on it) since it's an equality filter on every normal list/get
// query now that soft-delete exists; the owner-prefix still covers plain
// owner-only lookups too, so the old single-field index on owner stays
// redundant.
StudyPackageSchema.index({ owner: 1, deletedAt: 1, createdAt: -1 });

export default mongoose.model("StudyPackage", StudyPackageSchema);
