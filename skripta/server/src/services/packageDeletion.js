import StudyPackage from "../models/StudyPackage.js";
import QuizAttempt from "../models/QuizAttempt.js";
import FlashcardReview from "../models/FlashcardReview.js";
import AiUsage from "../models/AiUsage.js";
import { logger } from "../utils/logger.js";

const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // matches User's own 30-day deletionScheduledAt window

// Same periodic-in-process-job posture as services/auth/deletion.js's
// purgeExpiredDeletions() — a soft-deleted package must actually get
// hard-deleted eventually even if the owner never looks at their trash
// again, so this can't be a lazy per-request check. Runs the cascade
// delete DELETE /api/packages/:id used to do inline before soft-delete
// existed (routes/packages.js), just deferred until the recovery window
// has actually elapsed.
export async function purgeDeletedPackages() {
  const cutoff = new Date(Date.now() - TRASH_RETENTION_MS);
  const due = await StudyPackage.find({ deletedAt: { $lte: cutoff } }).select("_id owner");
  if (!due.length) return { purged: 0 };

  for (const pkg of due) {
    await Promise.all([
      QuizAttempt.deleteMany({ package: pkg._id, owner: pkg.owner }),
      FlashcardReview.deleteMany({ package: pkg._id, owner: pkg.owner }),
      AiUsage.deleteMany({ package: pkg._id, owner: pkg.owner }),
    ]);
    await StudyPackage.deleteOne({ _id: pkg._id });
    logger.info({ packageId: pkg._id }, "Purged soft-deleted study package (30-day trash window elapsed)");
  }
  return { purged: due.length };
}
