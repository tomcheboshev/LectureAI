// Background auto-recovery — requirement 11: "when the provider becomes
// available again, continue pending sections automatically, no user action
// required." reconcileJobs.js's boot-time reconciliation only fires once,
// after a restart; this handles the more common case where the server
// never restarted at all and a package just has one or two sources still
// "pending" from a transient provider outage that has since cleared —
// nothing else would ever come back and retry those on its own.
//
// Deliberately reuses generateStudyPackageChunked wholesale (not a
// hand-rolled "regenerate just one source" path) — existingCheckpoints
// already makes it skip every completed source and only retry pending
// ones, and re-running teaching synthesis over the now-complete chapter set
// produces a genuinely consistent package (core_concepts/study_notes
// reflecting the recovered chapter too) rather than an append-only patch
// that would leave those distillation fields stale. The extra synthesis
// call only happens once per successful recovery, not per sweep tick.
import StudyPackage from "../models/StudyPackage.js";
import { generateStudyPackageChunked } from "../ai/index.js";
import { checkpointsBySource } from "./generationCheckpoints.js";
import { enqueue } from "./jobQueue.js";

const SWEEP_INTERVAL_MS = Number(process.env.RECOVERY_SWEEP_INTERVAL_MS) || 10 * 60 * 1000; // 10 minutes

async function resumePendingSections(doc) {
  const existingCheckpoints = checkpointsBySource(doc);
  // A "failed" (terminal — MAX_CHECKPOINT_ATTEMPTS exhausted) source is
  // deliberately excluded from the source list entirely, not merely left
  // out of `toProcess` — generateStudyPackageChunked's own skip logic only
  // distinguishes "completed" (skip, reuse) from "everything else" (retry),
  // and a terminal source retried automatically forever would defeat the
  // whole point of the attempt ceiling. A user-triggered manual retry of
  // the whole package is a different, separate path that still gives a
  // terminal source a fresh chance.
  const sources = doc.sources.filter((s) => existingCheckpoints.get(s.order)?.status !== "failed");

  try {
    const pkg = await generateStudyPackageChunked(
      { sources, video_title: doc.metadata?.video_title, subject: doc.metadata?.subject, difficulty: "auto" },
      { ownerId: doc.owner, packageId: doc._id },
      [], // no image manifest on resume — same accepted degradation as the manual /retry route (raw image bytes aren't persisted)
      undefined,
      existingCheckpoints
    );
    await StudyPackage.updateOne({ _id: doc._id }, { ...pkg, $unset: { progressDetail: "" } });
    console.log(`[recovery-sweep] Package ${doc._id}: pending section(s) recovered.`);
  } catch (err) {
    // Never let a background sweep crash the process, and never mark the
    // package failed either — it's already `status: "completed"` and
    // usable; this attempt just didn't manage to fill in the rest. The
    // checkpoint's own attempt count (bumped inside generateStudyPackageChunked)
    // is what eventually turns a persistently-failing source terminal.
    console.warn(`[recovery-sweep] Package ${doc._id}: still could not recover pending section(s): ${err.message}`);
  }
}

// Finds every completed package with at least one source still "pending"
// (not yet exhausted — see generationCheckpoints.js's MAX_CHECKPOINT_ATTEMPTS)
// and queues a recovery attempt for each, through the same bounded
// in-process job queue every other generation job runs through, so a sweep
// tick can never fire more concurrent AI work than the queue already caps.
export async function sweepPendingRecovery() {
  const candidates = await StudyPackage.find({ status: "completed", "generationCheckpoints.status": "pending" })
    .select("+sources.extracted_text")
    .lean();
  if (!candidates.length) return;

  console.log(`[recovery-sweep] Found ${candidates.length} package(s) with pending section(s) to retry.`);
  for (const doc of candidates) {
    if (!Array.isArray(doc.sources) || doc.sources.length === 0 || !doc.sources.every((s) => s.extracted_text)) continue; // nothing saved to resume from
    enqueue(() => resumePendingSections(doc), { priority: 0, meta: { ownerId: doc.owner, packageId: doc._id, label: "auto-recovery" } });
  }
}

let sweepTimer = null;

// Started once at boot (see src/index.js), alongside reconcileStrandedJobs()
// and purgeExpiredDeletions() — the same "recurring background maintenance"
// pattern this app already uses, not a new architectural layer.
export function startRecoverySweep() {
  if (sweepTimer) return;
  sweepTimer = setInterval(() => {
    sweepPendingRecovery().catch((err) => console.error("[recovery-sweep] Sweep failed:", err));
  }, SWEEP_INTERVAL_MS);
  sweepTimer.unref?.(); // a pending sweep timer must never be the reason the process won't exit
}

export function stopRecoverySweep() {
  clearInterval(sweepTimer);
  sweepTimer = null;
}
