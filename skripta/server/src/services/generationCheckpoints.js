import StudyPackage from "../models/StudyPackage.js";

// A pending source stops being auto-retried by the background recovery
// sweep (jobs/recoverySweep.js) after this many checkpoint-level attempts —
// a source that's failed this many times is far more likely hitting a real,
// non-transient problem (unreadable content, a persistently malformed
// prompt) than bad luck, and retrying it forever would spend real API
// budget on something that was never going to succeed. It becomes "failed"
// (terminal for automatic recovery) rather than staying "pending" forever;
// a user-triggered retry of the whole package still gets a fresh attempt.
export const MAX_CHECKPOINT_ATTEMPTS = 5;

// Persists ONE source's checkpoint (completed with its generated chapters,
// or pending/failed with the error blocking it) the moment that source's
// work settles — not held in memory until the whole package's final save.
// Tries a positional update first (the common "retry" case, where a
// checkpoint for this sourceOrder already exists from an earlier attempt);
// falls back to pushing a new entry when none exists yet. Safe under this
// pipeline's bounded concurrency: CHUNK_CONCURRENCY workers each own a
// distinct sourceOrder within one generation run, so two workers never
// write the same array element concurrently.
export async function saveCheckpoint(packageId, checkpoint) {
  const res = await StudyPackage.updateOne(
    { _id: packageId, "generationCheckpoints.sourceOrder": checkpoint.sourceOrder },
    { $set: { "generationCheckpoints.$": checkpoint } }
  );
  if (res.matchedCount === 0) {
    await StudyPackage.updateOne({ _id: packageId }, { $push: { generationCheckpoints: checkpoint } });
  }
}

// Returns a Map<sourceOrder, checkpoint> of EVERY checkpoint (any status)
// from a previous attempt — the input generateStudyPackageChunked() needs
// to both skip already-completed sources AND know a pending source's prior
// attempt count (so retries accumulate toward MAX_CHECKPOINT_ATTEMPTS
// instead of resetting to zero every time).
export function checkpointsBySource(doc) {
  const map = new Map();
  for (const cp of doc?.generationCheckpoints || []) {
    map.set(cp.sourceOrder, cp);
  }
  return map;
}

// Returns a Map<sourceOrder, checkpoint> of already-COMPLETED sources from
// a previous attempt, if any — used to skip re-generating (and re-billing)
// work that already succeeded when a generation resumes after a crash or
// retry. Pending/failed checkpoints are deliberately NOT included — those
// sources still need a fresh attempt.
export function completedCheckpointsBySource(doc) {
  const map = new Map();
  for (const [order, cp] of checkpointsBySource(doc)) {
    if (cp.status === "completed") map.set(order, cp);
  }
  return map;
}
