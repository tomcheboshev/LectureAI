import StudyPackage from "../models/StudyPackage.js";
import { enqueue } from "./jobQueue.js";
import { runFilesRetry, runAssessmentGeneration } from "../routes/packages.js";

// jobQueue.js is a pure in-process array — a server restart drops every
// in-flight background job with no state to resume from (see its own
// comment). Left alone, any StudyPackage stuck in a non-terminal status from
// before the restart would poll forever on the frontend (StudyPackagePage.vue
// keeps polling while status is queued/extracting/generating/saving) since
// nothing will ever move it forward again.
//
// A stranded package with at least one COMPLETED source checkpoint (see
// services/generationCheckpoints.js) represents real, already-billed AI
// work that a blanket "mark failed" would otherwise throw away, forcing the
// user to pay for regenerating it from scratch — that's exactly the kind of
// loss this whole checkpoint mechanism exists to prevent. Those packages are
// automatically re-queued to resume from where they left off, no user
// action required (requirement 11: "when the provider becomes available
// again, continue pending sections automatically"). A stranded package with
// no resumable checkpoints (died before any source completed, or used the
// single-call/YouTube path, which has no per-source checkpointing to resume
// from) falls back to the original mark-as-failed behavior — there's
// nothing safe to resume.
//
// Single-instance caveat: this assumes one server process owns the whole
// queue. If this ever runs behind a load balancer with multiple instances,
// this reconciliation would also touch jobs genuinely in-flight on a
// *different*, still-running instance — it would need to be scoped by a
// worker/instance id first.
export async function reconcileStrandedJobs() {
  // Runs unconditionally, before the early-return below — assessmentStatus
  // is an independent track from the main `status` field this function's
  // own query filters on, so a package that's `status:"completed"` (never
  // matched by that query) but stranded mid-assessment must still be
  // reconciled even when there happen to be zero stranded MAIN generations.
  await reconcileStrandedAssessments();

  const stranded = await StudyPackage.find({ status: { $in: ["queued", "extracting", "generating", "saving"] } })
    .select("+sources.extracted_text")
    .lean();
  if (!stranded.length) return;

  let resumedCount = 0;
  let failedCount = 0;

  for (const doc of stranded) {
    const hasSavedSources = Array.isArray(doc.sources) && doc.sources.length > 0 && doc.sources.every((s) => s.extracted_text);
    const hasCompletedCheckpoint = Array.isArray(doc.generationCheckpoints) && doc.generationCheckpoints.some((c) => c.status === "completed");

    if (hasSavedSources && hasCompletedCheckpoint) {
      await StudyPackage.updateOne(
        { _id: doc._id },
        { status: "queued", progress: 40, progressDetail: "Resuming after an interruption…", $unset: { generationError: "" } }
      );
      // Priority intentionally flat (0) here rather than looked up from the
      // owner's plan — this only runs at boot, for whatever small number of
      // jobs were genuinely in-flight during a restart; not worth an extra
      // per-package User lookup for a rare, one-time reconciliation pass.
      enqueue(
        () =>
          runFilesRetry(doc._id, doc.owner, {
            sources: doc.sources,
            video_title: doc.metadata?.video_title,
            subject: doc.metadata?.subject,
            generationCheckpoints: doc.generationCheckpoints,
          }),
        { priority: 0, meta: { ownerId: doc.owner, packageId: doc._id, label: "resume-stranded" } }
      );
      resumedCount++;
    } else {
      await StudyPackage.updateOne(
        { _id: doc._id },
        { status: "failed", progress: 0, generationError: "Generation was interrupted by a server restart. Please try again." }
      );
      failedCount++;
    }
  }

  if (resumedCount) console.log(`Resumed ${resumedCount} stranded generation job(s) from checkpoints.`);
  if (failedCount) console.warn(`Reconciled ${failedCount} stranded generation job(s) with no resumable checkpoints — marked failed.`);
}

// PRODUCTION_AUDIT.md BUG-01: assessmentStatus runs on its own independent
// status track from the main `status` field above (see StudyPackage.js's
// comment on assessmentStatus) — a package can be `status:"completed"`
// (long past the loop above's query) while its assessment half is still
// `"generating"` when the process dies. Nothing previously looked at this
// field at boot at all, so a restart mid-assessment left it stuck forever —
// the client polls, the "already generating" guard in the route silently
// swallows every retry, and there is no way to tell "still genuinely running
// on some other worker" from "orphaned by this exact crash" without a
// timestamp (see assessmentStartedAt). Every one of these candidates is by
// definition orphaned: this only runs once, at boot, before this process has
// enqueued anything, so ANY row matching "generating" here was left behind
// by the PREVIOUS process's death, not a job actually still in flight.
async function reconcileStrandedAssessments() {
  const stranded = await StudyPackage.find({ assessmentStatus: "generating" }).select("+raw_transcript").lean();
  if (!stranded.length) return;

  for (const doc of stranded) {
    enqueue(() => runAssessmentGeneration(doc._id, doc.owner), { priority: 0, meta: { ownerId: doc.owner, packageId: doc._id, label: "resume-stranded-assessment" } });
  }
  console.log(`Resumed ${stranded.length} stranded assessment generation job(s).`);
}
