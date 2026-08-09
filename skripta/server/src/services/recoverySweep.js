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
//
// PRODUCTION_AUDIT.md BUG-04: enqueue() only pushes a closure onto an
// in-process array — the actual work doesn't start until the queue's
// bounded concurrency (jobQueue.js, CONCURRENCY=2) gets around to it, which
// can be a while if it's busy with other generations. Both resume paths
// below atomically CLAIM a package (a conditional updateOne that only
// proceeds if it actually changed something) before ever calling enqueue()
// — a second sweep tick firing while the first claim's job is still queued
// (not yet started) now sees the claim and skips it, instead of
// re-selecting and re-enqueueing the same package for duplicate, double-
// billed generation.
import StudyPackage from "../models/StudyPackage.js";
import { generateStudyPackageChunked } from "../ai/index.js";
import { checkpointsBySource } from "./generationCheckpoints.js";
import { enqueue } from "./jobQueue.js";
import { runFilesRetry } from "../routes/packages.js";

const SWEEP_INTERVAL_MS = Number(process.env.RECOVERY_SWEEP_INTERVAL_MS) || 10 * 60 * 1000; // 10 minutes

// A claimed-but-never-cleared recoveryClaimedAt (e.g. the process crashed
// mid-job, after claiming but before the job's own try/catch could clear
// it) must eventually become eligible again — otherwise that one package's
// pending/degraded state is stuck forever. Generous multiple of the sweep
// interval: long enough that a legitimately slow recovery job's claim is
// never prematurely stolen by a concurrent tick, short enough that a truly
// orphaned claim doesn't block for an unreasonable time.
const CLAIM_STALE_MS = SWEEP_INTERVAL_MS * 3;

// Atomically claims a `completed` package for the pending-checkpoint /
// degraded-synthesis resume path — returns true only if THIS call is the
// one that set the claim (i.e., it's safe to enqueue). Re-checks
// status:"completed" as part of the same query (not just presence in the
// original candidate list) so a package that changed state between the
// sweep's initial find() and this claim attempt is naturally excluded.
async function claimForPendingRecovery(packageId) {
  const staleThreshold = new Date(Date.now() - CLAIM_STALE_MS);
  const res = await StudyPackage.updateOne(
    { _id: packageId, status: "completed", $or: [{ recoveryClaimedAt: null }, { recoveryClaimedAt: { $lt: staleThreshold } }] },
    { $set: { recoveryClaimedAt: new Date() } }
  );
  return res.modifiedCount === 1;
}

// Same idea for the whole-generation "waiting_for_ai" pause — the claim
// step here is a genuine, meaningful state transition (waiting_for_ai ->
// queued) rather than a separate marker field, since that status flip IS
// the natural, already-existing "this is now spoken for" signal; no
// additional recoveryClaimedAt bookkeeping needed for this path.
async function claimWaitingForAi(packageId) {
  const res = await StudyPackage.updateOne(
    { _id: packageId, status: "waiting_for_ai" },
    { status: "queued", progress: 40, progressDetail: "Resuming automatically…", $unset: { waitingForAi: "" } }
  );
  return res.modifiedCount === 1;
}

// Handles two distinct "completed, but something's still outstanding"
// cases with the same call — generateStudyPackageChunked's existingCheckpoints
// skip logic makes both fall out naturally with no branching needed here:
//  - a source or two still "pending" (every chapter-generation retry failed
//    last round) — toProcess includes those sources, retried as normal.
//  - every source "completed" but teachingSynthesisStatus is "degraded"
//    (the synthesis call itself failed, most commonly quota exhaustion —
//    see chunkedGeneration.js) — toProcess ends up empty (every source is
//    already checkpointed complete), so generateStudyPackageChunked skips
//    straight to re-attempting ONLY the synthesis call, exactly what this
//    case needs, without a second "resume just synthesis" implementation.
//
// Takes a packageId (not the doc snapshot from the sweep's find()) and
// re-fetches fresh — by the time this actually runs, it may have sat queued
// for a while behind other work, so the sweep-tick-old checkpoint/status
// snapshot could already be stale.
async function resumePendingSections(packageId) {
  const doc = await StudyPackage.findById(packageId).select("+sources.extracted_text").lean();
  // Deleted mid-flight, or already resolved by something else between the
  // claim and this fetch (shouldn't happen given the atomic claim above,
  // but a re-check costs nothing and avoids acting on stale/missing data).
  if (!doc || doc.status !== "completed") return;

  const existingCheckpoints = checkpointsBySource(doc);
  // A "failed" (terminal — MAX_CHECKPOINT_ATTEMPTS exhausted) source is
  // deliberately excluded from the source list entirely, not merely left
  // out of `toProcess` — generateStudyPackageChunked's own skip logic only
  // distinguishes "completed" (skip, reuse) from "everything else" (retry),
  // and a terminal source retried automatically forever would defeat the
  // whole point of the attempt ceiling. A user-triggered manual retry of
  // the whole package is a different, separate path that still gives a
  // terminal source a fresh chance.
  const sources = (doc.sources || []).filter((s) => existingCheckpoints.get(s.order)?.status !== "failed");

  try {
    const pkg = await generateStudyPackageChunked(
      { sources, video_title: doc.metadata?.video_title, subject: doc.metadata?.subject, difficulty: "auto" },
      { ownerId: doc.owner, packageId: doc._id },
      [], // no image manifest on resume — same accepted degradation as the manual /retry route (raw image bytes aren't persisted)
      undefined,
      existingCheckpoints
    );
    await StudyPackage.updateOne({ _id: doc._id }, { ...pkg, $unset: { progressDetail: "", recoveryClaimedAt: "" } });
    console.log(`[recovery-sweep] Package ${doc._id}: pending section(s) recovered.`);
  } catch (err) {
    // Never let a background sweep crash the process, and never mark the
    // package failed either — it's already `status: "completed"` and
    // usable; this attempt just didn't manage to fill in the rest. The
    // checkpoint's own attempt count (bumped inside generateStudyPackageChunked)
    // is what eventually turns a persistently-failing source terminal.
    // Clearing the claim here (not just on success) lets the NEXT normal
    // sweep tick retry promptly instead of waiting out CLAIM_STALE_MS.
    console.warn(`[recovery-sweep] Package ${doc._id}: still could not recover pending section(s): ${err.message}`);
    await StudyPackage.updateOne({ _id: doc._id }, { $unset: { recoveryClaimedAt: "" } }).catch((updateErr) =>
      console.error(`[recovery-sweep] Failed to clear recoveryClaimedAt for ${doc._id}:`, updateErr)
    );
  }
}

// Resumes a package that paused entirely into "waiting_for_ai" (chunked
// generation never finished at all — see chunkedGeneration.js's
// waitingForAi tag and routes/packages.js's markWaitingForAi), as opposed
// to resumePendingSections above, which only tops up a couple of trailing
// sources on an already-`completed` package. Reuses runFilesRetry — the
// same resume path a user-triggered manual retry and the boot-time
// reconcileStrandedJobs() both already use — rather than a third
// implementation of "resume a files-based generation." A source whose
// checkpoint is terminally "failed" (MAX_CHECKPOINT_ATTEMPTS exhausted) is
// excluded here the same way resumePendingSections excludes it — without
// this, a recurring sweep (unlike the one-time boot reconciliation) would
// retry a known-permanently-broken source forever, defeating the whole
// point of the attempt ceiling.
async function resumeWaitingForAi(packageId) {
  // Re-fetch fresh for the same reason resumePendingSections does — this
  // may run well after the sweep tick that claimed it. The claim step
  // (claimWaitingForAi) already flipped status to "queued" in the DB, so
  // this read naturally picks up that fresher state too.
  const doc = await StudyPackage.findById(packageId).select("+sources.extracted_text").lean();
  if (!doc) return;
  const existingCheckpoints = checkpointsBySource(doc);
  const sources = (doc.sources || []).filter((s) => existingCheckpoints.get(s.order)?.status !== "failed");
  // runFilesRetry never throws to its caller — any failure (including
  // hitting quota again immediately) is handled internally via its own
  // markFailed/markWaitingForAi branching, so no try/catch is needed here.
  await runFilesRetry(doc._id, doc.owner, {
    sources,
    video_title: doc.metadata?.video_title,
    subject: doc.metadata?.subject,
    generationCheckpoints: doc.generationCheckpoints,
  });
}

// Finds every package worth an automatic recovery attempt right now — a
// `completed` package with at least one source still "pending" (top-up
// case) or a degraded teaching synthesis, or a package fully paused in
// "waiting_for_ai" (whole-generation resume case) — atomically claims each
// one (see the claim* functions above) and only enqueues a job for the
// claims that actually succeeded, through the same bounded in-process job
// queue every other generation job runs through, so a sweep tick can never
// fire more concurrent AI work than the queue already caps.
export async function sweepPendingRecovery() {
  const candidates = await StudyPackage.find({
    $or: [
      { status: "completed", "generationCheckpoints.status": "pending" },
      { status: "completed", teachingSynthesisStatus: "degraded" },
      { status: "waiting_for_ai" },
    ],
  })
    .select("owner sources.extracted_text status waitingForAi")
    .lean();
  if (!candidates.length) return;

  console.log(`[recovery-sweep] Found ${candidates.length} package(s) to check for automatic recovery.`);
  for (const doc of candidates) {
    if (!Array.isArray(doc.sources) || doc.sources.length === 0 || !doc.sources.every((s) => s.extracted_text)) continue; // nothing saved to resume from

    if (doc.status === "waiting_for_ai") {
      // Respects an explicit provider-supplied Retry-After when present —
      // skip this tick entirely rather than immediately re-hitting a quota
      // known to still be exhausted. No signal available (retryAfterMs
      // absent) simply means "eligible on every sweep tick", same as the
      // pending-section case below.
      const sinceMs = doc.waitingForAi?.since ? new Date(doc.waitingForAi.since).getTime() : 0;
      const retryAfterMs = doc.waitingForAi?.retryAfterMs;
      if (Number.isFinite(retryAfterMs) && Date.now() - sinceMs < retryAfterMs) continue;

      const claimed = await claimWaitingForAi(doc._id);
      if (!claimed) continue; // another tick's job already claimed/started this one
      enqueue(() => resumeWaitingForAi(doc._id), { priority: 0, meta: { ownerId: doc.owner, packageId: doc._id, label: "auto-recovery-waiting" } });
    } else {
      const claimed = await claimForPendingRecovery(doc._id);
      if (!claimed) continue;
      enqueue(() => resumePendingSections(doc._id), { priority: 0, meta: { ownerId: doc.owner, packageId: doc._id, label: "auto-recovery" } });
    }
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
