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

// Copies a completed sibling package's full generated content ONTO an
// existing document (the "queued" placeholder already created for the
// current request, whose id the client already has and is already
// polling/displaying) — an in-place update, not a new document. This used
// to create a brand-new StudyPackage via StudyPackage.create() and delete
// the placeholder, which silently orphaned the id the client had already
// navigated to (see the 2026-08 "package 404s right after upload"
// incident) — nothing ever told the client to follow the new id. Updating
// in place means the client's next status poll just sees the SAME id
// transition from generating to completed, exactly like the normal
// (non-deduped) generation path.
export async function updatePackageWithClonedContent({ id, original }) {
  const { _id, createdAt, updatedAt, owner, ...rest } = original;
  await StudyPackage.updateOne({ _id: id }, { $set: rest });
}
