import { createHash } from "node:crypto";
import StructuredLecture from "../models/StructuredLecture.js";
import StudyPackage from "../models/StudyPackage.js";

// SHA-256 of the CLEANED text (not raw file bytes) — two uploads that
// extract to identical cleaned text dedup even if the source files differ
// byte-for-byte (e.g. a re-saved PDF). See design spec Decision 1.
export function hashCleanedText(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// Per-user only (design spec Decision 1) — a different owner uploading
// identical content gets their own independent StructuredLecture; no
// cross-user matching, no privacy questions.
export async function findDuplicateStructuredLecture({ owner, contentHash }) {
  return StructuredLecture.findOne({ owner, contentHash });
}

// A StructuredLecture can exist without any COMPLETED StudyPackage
// referencing it yet (e.g. the package that first built it is still
// generating, or failed) — only a completed, non-deleted sibling is
// actually clonable content. Picks the most recent if more than one exists.
export async function findClonablePackage({ owner, structuredLectureId }) {
  return StudyPackage.findOne({ owner, structuredLectureId, status: "completed", deletedAt: null })
    .select("+raw_transcript +sources.extracted_text")
    .sort({ createdAt: -1 })
    .lean();
}

// Clones a completed sibling package's full generated content into a new
// document for `owner` — same field-spread pattern the existing
// POST /:id/duplicate route already uses (routes/packages.js), reused here
// instead of re-implemented, since "reuse an existing package's content" is
// exactly what that route already does for a different trigger (manual
// duplicate vs. automatic dedup match).
export async function cloneCompletedPackage({ original, owner }) {
  const { _id, createdAt, updatedAt, ...rest } = original;
  return StudyPackage.create({
    ...rest,
    owner,
  });
}
