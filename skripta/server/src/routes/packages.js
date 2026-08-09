import { Router } from "express";
import multer from "multer";
import { fileTypeFromBuffer } from "file-type";
import StudyPackage from "../models/StudyPackage.js";
import { requireAuth } from "../middleware/auth.js";
import { respondError } from "../utils/httpError.js";
import { PLAN_LIMITS, planLimits, upgradeError } from "../services/subscription.js";
import { enqueue } from "../services/jobQueue.js";
import {
  generateTeachingOnly,
  generateAssessmentForPackage,
  generateStudyPackageChunked,
  extractImageText,
  regenerateSectionCore,
  explainConcept,
} from "../ai/index.js";
import { REGENERATABLE_SECTIONS, EXPLAIN_ACTIONS, buildCombinedSourceText } from "../prompt/index.js";
import { cleanExtractedText, flagSuspiciousInstructions } from "../ai/pipeline/textCleaning.js";
import { filterRelevantImages } from "../ai/pipeline/imageFilter.js";
import { hashCleanedText, findDuplicateStructuredLecture, findClonablePackage, updatePackageWithClonedContent } from "../services/structuredLecture.js";
import { checkpointsBySource } from "../services/generationCheckpoints.js";
import { assertAiActionAllowed } from "../services/aiQuota.js";
import { buildStructuredLecture } from "../ai/pipeline/buildStructuredLecture.js";
import {
  extractYoutubeVideoId,
  fetchYoutubeMetadata,
  fetchYoutubeTranscript,
  extractPdfText,
  extractDocxText,
  extractPptxText,
  extractDocxImages,
  extractPptxImages,
  extractPdfImages,
  extractSubtitleText,
} from "../services/extract.js";
import QuizAttempt from "../models/QuizAttempt.js";
import FlashcardReview from "../models/FlashcardReview.js";
import { recordActivity } from "../services/analytics/activity.js";
import { withTimeout } from "../utils/withTimeout.js";
import { logError } from "../utils/logger.js";
import { withLock } from "../utils/mutex.js";
import { uploadConcurrencyGate } from "../middleware/uploadConcurrencyGate.js";

const router = Router();
router.use(requireAuth);

// Multer's own cap must cover the highest plan tier (enterprise) — the
// actual per-plan limit is enforced in the route body below, where we can
// give a plan-aware upgrade message instead of multer's generic one. Files
// are buffered in memory (no object storage is wired up), so this is also
// the practical ceiling on how much a single request can hold in RAM.
const HARD_FILE_COUNT_CAP = 50;
const HARD_FILE_SIZE_CAP_MB = 250;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: HARD_FILE_SIZE_CAP_MB * 1024 * 1024 } });
const IMAGE_MIMETYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg" };

// See the generate-assessment route's staleness guard below (PRODUCTION_AUDIT.md
// BUG-01) — a real in-flight assessment call never legitimately takes this
// long (CALL_TIMEOUT_MS.assessment=120s + a handful of retries/recovery
// attempts, comfortably under this).
const ASSESSMENT_STALE_MS = 10 * 60 * 1000;

// AI_PIPELINE_AUDIT.md P1-1: phase-gate every "secondary" AI feature off —
// the deferred ASSESSMENT half (quiz/flashcards/practice_tasks/true_false/
// learning_path, a whole extra ~9000-token call per package) AND
// explain/"chat" (chatAndExplain.js's explainConcept) — the product
// requirement right now is zero AI spend on anything beyond the core
// TEACHING generation. One flag for both: the audit groups them together
// (§17/§37 "quiz / flashcards / practice / true-false / learning-path /
// chat — defer/disable to save quota this phase") and they're both
// optional, on-demand, user-initiated calls rather than the core product
// (summary/notes), so there's no reason to gate them independently.
// Deliberately a runtime flag, not a code deletion: generateAssessmentForPackage,
// explainConcept, the routes, and the client UI all stay intact — this is a
// one-line revert once these are wanted again. Defaults OFF (must opt in
// with "true") so a forgotten/missing env var fails toward "no AI spend",
// not the opposite. Checked in three places: this route, the /explain
// route below, and runAssessmentGeneration (covers the reconcile-sweep
// resume path for jobs that were already "generating" before this flag was
// turned off).
const ASSESSMENT_GENERATION_ENABLED = process.env.ASSESSMENT_GENERATION_ENABLED === "true";
const ASSESSMENT_DISABLED_MESSAGE =
  "Quiz, flashcards, and practice questions are temporarily unavailable while we optimize study package generation. Your summary and study notes are still fully available.";
const EXPLAIN_DISABLED_MESSAGE = "The AI concept explainer is temporarily unavailable while we optimize study package generation.";

function validateTranscript(transcript) {
  if (!transcript || typeof transcript !== "string" || transcript.trim().length < 50) {
    return "Transcript is required (min 50 characters).";
  }
  if (transcript.length > 400000) {
    return "Transcript is too long (max 400k characters).";
  }
  return null;
}

function validateTitleAndSubject(video_title, subject) {
  if (video_title !== undefined && (typeof video_title !== "string" || video_title.length > 300)) {
    return "video_title must be a string up to 300 characters.";
  }
  if (subject !== undefined && (typeof subject !== "string" || subject.length > 150)) {
    return "subject must be a string up to 150 characters.";
  }
  return null;
}

async function assertPackageLimit(ownerId, plan) {
  const limits = planLimits(plan);
  if (limits.maxPackages === Infinity) return;
  // Failed generations don't count against the quota — a package that never
  // produced usable content shouldn't permanently occupy one of the user's
  // limited slots. Soft-deleted packages don't either — deleting a package
  // is supposed to free up the slot immediately, not just after the
  // 30-day trash window (services/packageDeletion.js) actually purges it.
  const count = await StudyPackage.countDocuments({ owner: ownerId, status: { $ne: "failed" }, deletedAt: null });
  if (count >= limits.maxPackages) {
    throw upgradeError(
      "package_limit",
      `You've reached the ${limits.maxPackages}-package limit on the ${plan} plan. Upgrade to Pro for unlimited study packages.`,
      { limit: limits.maxPackages, plan }
    );
  }
}

function fileExt(originalname) {
  return (originalname.split(".").pop() || "").toLowerCase();
}

// Binary formats file-type can positively verify via magic bytes, keyed to
// the file_type value each branch below already uses.
const SIGNATURE_EXTENSIONS = { pdf: ["pdf"], docx: ["docx"], pptx: ["pptx"], png: ["png"], jpg: ["jpg"] };

function signatureError(originalname, detail) {
  const e = new Error(`"${originalname}" doesn't look like a valid file — ${detail}.`);
  e.status = 400;
  e.userFacing = true;
  return e;
}

// Rejects a file whose actual binary content doesn't match what its
// filename extension and client-supplied mimetype claim — both are
// attacker-controlled strings, not proof of what the buffer actually
// contains. Runs before any format-specific parser (pdf-parse, mammoth,
// officeparser, sharp) ever touches the buffer.
export async function verifyFileSignature(file, kind) {
  const detected = await fileTypeFromBuffer(file.buffer);
  const expected = SIGNATURE_EXTENSIONS[kind];

  if (expected) {
    if (!detected || !expected.includes(detected.ext)) {
      throw signatureError(file.originalname, `its content doesn't match its ${kind.toUpperCase()} extension`);
    }
    return;
  }

  // Plain-text formats (txt/md/srt/vtt) have no magic bytes of their own to
  // positively match — but a genuine text file also has none for file-type
  // to detect. If file-type DOES detect a binary signature here, the
  // upload is something else (an executable, an image, an archive)
  // renamed to look like text — exactly what this check exists to catch.
  if (detected) {
    throw signatureError(file.originalname, "its content doesn't match a plain text file");
  }
}

// Extracts text and embedded images from one uploaded file based on its
// extension/mimetype. Every text result passes through cleanExtractedText
// (the pipeline's "Clean Text" stage) and every image list through
// filterRelevantImages ("Extract Images" stage's local relevance filter) —
// both run once, here, so nothing downstream needs to repeat them.
// Named export (alongside the route's default export) so the magic-byte
// signature gate can be unit-tested directly — extraction itself runs
// inside an enqueued background job, not the request/response cycle, so
// there's no HTTP response to assert against for this specific check.
export async function extractFileText(file, ctx) {
  const ext = fileExt(file.originalname);
  // Logging-only — see textCleaning.js's own comment for why this doesn't
  // block or alter anything, and why the real defense lives in the system
  // prompt instead (SOURCE_INTEGRITY_RULE, prompt/rules.js).
  const clean = (text) => {
    const cleaned = cleanExtractedText(text);
    flagSuspiciousInstructions(cleaned, { ...ctx, filename: file.originalname });
    return cleaned;
  };

  if (ext === "pdf" || file.mimetype === "application/pdf") {
    await verifyFileSignature(file, "pdf");
    const [text, rawImages] = await Promise.all([extractPdfText(file.buffer), extractPdfImages(file.buffer)]);
    return { text: clean(text), file_type: "pdf", images: await filterRelevantImages(rawImages) };
  }
  if (ext === "docx" || file.mimetype.includes("wordprocessingml.document")) {
    await verifyFileSignature(file, "docx");
    const [text, rawImages] = await Promise.all([extractDocxText(file.buffer), extractDocxImages(file.buffer)]);
    return { text: clean(text), file_type: "docx", images: await filterRelevantImages(rawImages) };
  }
  if (ext === "pptx" || file.mimetype.includes("presentationml.presentation")) {
    await verifyFileSignature(file, "pptx");
    const [text, rawImages] = await Promise.all([extractPptxText(file.buffer), extractPptxImages(file.buffer)]);
    return { text: clean(text), file_type: "pptx", images: await filterRelevantImages(rawImages) };
  }
  if (ext === "srt" || ext === "vtt") {
    await verifyFileSignature(file, ext);
    return { text: clean(extractSubtitleText(file.buffer)), file_type: ext, images: [] };
  }
  if (ext === "txt" || file.mimetype === "text/plain") {
    await verifyFileSignature(file, "txt");
    return { text: clean(file.buffer.toString("utf-8")), file_type: "txt", images: [] };
  }
  if (ext === "md" || file.mimetype === "text/markdown") {
    await verifyFileSignature(file, "md");
    return { text: clean(file.buffer.toString("utf-8")), file_type: "md", images: [] };
  }
  if (IMAGE_MIMETYPES[ext]) {
    await verifyFileSignature(file, ext === "jpeg" ? "jpg" : ext);
    return { text: await extractImageText(file.buffer, IMAGE_MIMETYPES[ext], ctx), file_type: "image", images: [] };
  }

  const e = new Error(`"${file.originalname}" has an unsupported file type. Supported: PDF, PPTX, DOCX, TXT, MD, SRT, VTT, PNG, JPG.`);
  e.status = 400;
  e.userFacing = true;
  throw e;
}

// Caps the total number of images sent to the AI provider as inline
// multimodal data across an entire (possibly multi-file) upload — bounds
// request payload size and per-generation image-token cost even if several
// image-heavy decks are uploaded together.
const MAX_TOTAL_IMAGES = 30;

// Assigns global "IMG<n>" ids across every source's extracted images (in
// source order), producing the manifest shape ai/ and prompt/ expect:
// {id, mimeType, base64, sourceIndex, label} for the AI call, kept
// alongside the original buffer so a referenced image can be persisted
// as a data URI after generation without re-deriving it.
function buildImageManifest(extractedSources) {
  const manifest = [];
  outer: for (const source of extractedSources) {
    for (const img of source.images || []) {
      if (manifest.length >= MAX_TOTAL_IMAGES) break outer;
      manifest.push({
        id: `IMG${manifest.length}`,
        mimeType: img.mimeType,
        base64: img.buffer.toString("base64"),
        sourceIndex: source.order,
        label: img.label,
      });
    }
  }
  return manifest;
}

// After generation, the model only echoed back {id, caption, explanation}
// for each referenced image (it never sees or repeats raw image bytes) —
// this attaches the actual base64 data URI from the manifest so the
// frontend has something to render, and drops the id (no longer needed
// once the byte data is inlined).
function attachImageData(pkg, manifest) {
  const byId = new Map(manifest.map((img) => [img.id, img]));
  for (const chapter of pkg.summary || []) {
    chapter.images = (chapter.images || [])
      .map((ref) => {
        const source = byId.get(ref.id);
        if (!source) return null;
        return { caption: ref.caption, explanation: ref.explanation, data: `data:${source.mimeType};base64,${source.base64}` };
      })
      .filter(Boolean);
  }
}

function userFacingMessage(err, fallback) {
  return err?.userFacing ? err.message : fallback;
}

// One consistent, greppable prefix for every stage transition in the
// generation pipeline (Upload -> Extract -> Clean -> Build prompt -> Call
// AI provider -> Receive response -> Validate JSON -> Repair JSON -> Save ->
// Update status -> Completed/Failed) — the actual AI-call stages
// (building the prompt, calling the provider, receiving/validating/
// repairing its response) are logged inside ai/ itself, since that's where
// they actually happen; this file logs the stages around them.
function logStage(id, message) {
  console.log(`[pipeline:${id}] ${message}`);
}

// Every background job MUST end in "completed" or "failed" — the frontend
// polls indefinitely and has no other way to learn a job is done. If the
// Mongo write that RECORDS the failure itself throws (a transient
// connection blip at exactly the wrong moment), the job would otherwise be
// stuck showing "generating" forever until the next server restart (the
// stranded-job reconciliation in index.js only runs at startup) — retry
// this specific write before giving up, and log loudly if even that fails.
async function markFailed(id, err, fallback) {
  // internalDiagnostics (see chunkedGeneration.js — provider/model/status/
  // error-category per failed chunk) is intentionally never part of
  // generationError below (that stays the short, friendly, userFacing
  // string a real user sees) — it's attached here to the ErrorLog context
  // instead, so an admin/developer investigating a failed generation gets
  // useful specifics instead of having to grep server logs by timestamp.
  logError(err, { packageId: id, stage: "generation", ...(err?.internalDiagnostics ? { diagnostics: err.internalDiagnostics } : {}) });
  const update = { status: "failed", progress: 0, generationError: userFacingMessage(err, fallback), $unset: { progressDetail: "" } };
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await StudyPackage.updateOne({ _id: id }, update);
      logStage(id, `Failed: ${update.generationError}`);
      return;
    } catch (writeErr) {
      console.error(`[pipeline:${id}] Could not write "failed" status (attempt ${attempt}/3):`, writeErr);
      if (attempt < 3) await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
  console.error(
    `[pipeline:${id}] Giving up on marking this package as failed after 3 attempts — it will stay stuck on its current status until the next server restart's stranded-job reconciliation.`
  );
}

// A quota-exhaustion pause (chunkedGeneration.js tags its abort throw
// waitingForAi:true — see that file's comment) is NOT a failure: whatever
// sources already succeeded are already checkpointed, and
// services/recoverySweep.js resumes this package automatically once quota
// is expected to have reset, no user action required. Deliberately does
// NOT call logError/write to ErrorLog the way markFailed does — this is an
// expected, self-resolving condition an admin doesn't need paged on, not a
// bug to investigate.
async function markWaitingForAi(id, err) {
  const message = "Study Notes are waiting for AI capacity. Your generated sections are saved and generation will continue automatically.";
  logStage(id, `Waiting for AI capacity (${err.failureCategory || "quota_exhausted"}, model=${err.model || "n/a"}): ${err.message}`);
  const update = {
    status: "waiting_for_ai",
    progressDetail: message,
    waitingForAi: {
      since: new Date(),
      failureCategory: err.failureCategory || "quota_exhausted",
      model: err.model || undefined,
      retryAfterMs: err.retryAfterMs || undefined,
    },
    $unset: { generationError: "" },
  };
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await StudyPackage.updateOne({ _id: id }, update);
      return;
    } catch (writeErr) {
      console.error(`[pipeline:${id}] Could not write "waiting_for_ai" status (attempt ${attempt}/3):`, writeErr);
      if (attempt < 3) await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
  // Even this write failing 3x in a row would otherwise leave the package
  // silently stuck on its previous status forever — fall back to the
  // already-hardened markFailed path rather than inventing a second retry
  // loop for the same problem.
  console.error(`[pipeline:${id}] Giving up on marking "waiting_for_ai" after 3 attempts — falling back to markFailed so the job isn't stuck silently.`);
  await markFailed(id, err, "Could not process these files.");
}

// --- Background generation jobs ------------------------------------------

// Runs right after text has been extracted AND cleaned (never before — the
// dedup hash is of CLEANED text specifically, so two uploads that clean
// down to identical text dedup even from different source bytes; see
// services/structuredLecture.js). Returns { cloned: true } if an identical
// upload by this owner already has a completed sibling package (the caller
// must then return early instead of proceeding to generation) — or
// { cloned: false } once a fresh StructuredLecture has been built and
// attached to this package (via structuredLectureId) so generation
// continues as normal.
//
// A dedup match reuses the SIBLING's StructuredLecture (no rebuild needed)
// and copies its completed content ONTO the placeholder "queued" doc
// already created for THIS request, in place — the id already sent to the
// client (and already being polled/displayed) never changes. This used to
// create a genuinely new StudyPackage document and delete the placeholder,
// which orphaned the id the client had already navigated to with nothing
// telling it to follow the new one — a real bug (packages 404ing right
// after upload whenever the same content was uploaded twice), not a
// deliberate design choice.
//
// Returns `structuredLecture` (the built/found document, or null on a dedup
// clone — nothing left to generate) so the caller can feed its detected
// chapter/section boundaries into chunked generation instead of discarding
// them right after they're built (see STUDY_NOTES_REDESIGN_SPEC.md §1 —
// this used to be the exact gap: a real, working structure detector whose
// output was never read back for generation).
async function dedupOrBuildStructure(id, ownerId, { cleanedText, sourceType, fileBuffer, isSingleFile }) {
  const contentHash = hashCleanedText(cleanedText);
  const existing = await findDuplicateStructuredLecture({ owner: ownerId, contentHash });
  if (existing) {
    const clonable = await findClonablePackage({ owner: ownerId, structuredLectureId: existing._id });
    if (clonable) {
      logStage(id, "Duplicate content detected — reusing existing study package instead of regenerating");
      await updatePackageWithClonedContent({ id, original: clonable });
      recordActivity(ownerId, "packagesGenerated");
      return { cloned: true, structuredLecture: null };
    }
  }

  logStage(id, "Detecting structure...");
  const structured = await buildStructuredLecture({ owner: ownerId, cleanedText, sourceType, fileBuffer, isSingleFile });
  await StudyPackage.updateOne({ _id: id }, { structuredLectureId: structured._id });
  logStage(id, `Structure detected (${structured.detectionMethod}${structured.detectionFallback ? ", fallback" : ""}): ${structured.chapters.length} chapter(s)`);
  return { cloned: false, structuredLecture: structured };
}

async function runTranscriptGeneration(id, ownerId, { video_title, subject, difficulty, transcript }) {
  try {
    const cleanedTranscript = cleanExtractedText(transcript);
    flagSuspiciousInstructions(cleanedTranscript, { ownerId, packageId: id, filename: "pasted transcript" });
    logStage(id, `Cleaning: transcript is ${cleanedTranscript.length} chars, ready to generate`);

    const dedup = await dedupOrBuildStructure(id, ownerId, { cleanedText: cleanedTranscript, sourceType: "txt", fileBuffer: null, isSingleFile: true });
    if (dedup.cloned) return;

    await StudyPackage.updateOne({ _id: id }, { status: "generating", progress: 35 });
    logStage(id, "Updating status: generating");
    const pkg = await generateTeachingOnly({ video_title, subject, difficulty, transcript: cleanedTranscript }, { ownerId, packageId: id });
    logStage(id, "Saving to MongoDB...");
    await StudyPackage.updateOne(
      { _id: id },
      { ...pkg, raw_transcript: cleanedTranscript, status: "completed", assessmentStatus: "pending", progress: 100, $unset: { generationError: "" } }
    );
    recordActivity(ownerId, "packagesGenerated");
    logStage(id, "Completed.");
  } catch (err) {
    console.error("Background generation failed:", err);
    await markFailed(id, err, "Generation failed. Please try again.");
  }
}

async function runYoutubeGeneration(id, ownerId, { url, subject, difficulty, video_title }) {
  try {
    logStage(id, "Extracting: fetching YouTube metadata + transcript...");
    await StudyPackage.updateOne({ _id: id }, { status: "extracting", progress: 10 });
    // Both calls hit YouTube directly via plain fetch(), which — unlike a
    // browser — has no default timeout in Node; a stalled (not failed)
    // connection would otherwise hang this job forever and permanently
    // occupy one of the background queue's only 2 concurrency slots.
    const [metadata, transcriptData] = await withTimeout(
      Promise.all([fetchYoutubeMetadata(url).catch(() => ({})), fetchYoutubeTranscript(url)]),
      45000,
      "fetching YouTube video data"
    );

    const cleanedText = cleanExtractedText(transcriptData.text);
    const transcriptError = validateTranscript(cleanedText);
    if (transcriptError) throw Object.assign(new Error(transcriptError), { userFacing: true });
    flagSuspiciousInstructions(cleanedText, { ownerId, packageId: id, filename: "YouTube transcript" });
    logStage(id, `Cleaning: transcript is ${cleanedText.length} chars, ready to generate`);

    const dedup = await dedupOrBuildStructure(id, ownerId, { cleanedText, sourceType: "youtube", fileBuffer: null, isSingleFile: true });
    if (dedup.cloned) return;

    const resolvedTitle = video_title || metadata.title || "Untitled Lecture";
    await StudyPackage.updateOne(
      { _id: id },
      {
        status: "generating",
        progress: 35,
        "metadata.video_title": resolvedTitle,
        "source.thumbnail": metadata.thumbnail,
        "source.channel": metadata.channel,
        "source.duration_seconds": transcriptData.durationSeconds,
      }
    );
    logStage(id, "Updating status: generating");

    const pkg = await generateTeachingOnly(
      { video_title: resolvedTitle, subject, difficulty, transcript: cleanedText },
      { ownerId, packageId: id }
    );
    logStage(id, "Saving to MongoDB...");
    await StudyPackage.updateOne(
      { _id: id },
      { ...pkg, raw_transcript: cleanedText, status: "completed", assessmentStatus: "pending", progress: 100, $unset: { generationError: "" } }
    );
    recordActivity(ownerId, "packagesGenerated");
    logStage(id, "Completed.");
  } catch (err) {
    console.error("Background YouTube generation failed:", err);
    await markFailed(id, err, "Could not process this YouTube video.");
  }
}

// Shared by the initial upload flow and by /retry: once text (and, for
// docx/pptx/pdf, images) are in hand for every source, the rest of
// generation is identical regardless of whether that text was just
// extracted from freshly uploaded files or reloaded from a previously
// failed package's already-saved `sources[].extracted_text`.
//
// A source that produced too little text (a slide that's all images, a
// scanned page OCR couldn't read, ...) is dropped rather than failing the
// whole generation — but only when at least one OTHER source has usable
// content. A single-file upload with no usable text is still a real error;
// there's nothing left to generate from.
async function generateFromExtractedSources(id, ownerId, { extracted, video_title, subject, difficulty }, existingCheckpoints = new Map()) {
  logStage(id, `Cleaning: checking ${extracted.length} extracted source(s) for usable text...`);
  const usable = extracted.filter((s) => s.extracted_text && s.extracted_text.trim().length >= 20);
  const droppedForContent = extracted.filter((s) => !usable.includes(s));
  if (droppedForContent.length) {
    console.warn(
      `Dropping ${droppedForContent.length} source(s) with insufficient extracted text: ${droppedForContent.map((s) => s.filename).join(", ")}`
    );
    logStage(id, `Cleaning: dropped ${droppedForContent.length}/${extracted.length} source(s) with insufficient text`);
  }
  if (usable.length === 0) {
    const names = extracted.map((s) => s.filename).join(", ");
    throw Object.assign(new Error(`Could not extract meaningful text from ${extracted.length > 1 ? `any of: ${names}` : `"${names}"`}.`), {
      userFacing: true,
    });
  }
  extracted = usable;

  const combinedText = buildCombinedSourceText(extracted);
  const transcriptError = validateTranscript(combinedText);
  if (transcriptError) throw Object.assign(new Error(transcriptError), { userFacing: true });

  const sourceType = extracted.length === 1 ? extracted[0].file_type : "mixed";
  const dedup = await dedupOrBuildStructure(id, ownerId, {
    cleanedText: combinedText,
    sourceType,
    fileBuffer: extracted.length === 1 ? extracted[0].fileBuffer : null,
    isSingleFile: extracted.length === 1,
  });
  if (dedup.cloned) return;
  const structuredLecture = dedup.structuredLecture;

  const titleFromFile = extracted.length === 1 ? extracted[0].filename.replace(/\.[^.]+$/, "") : undefined;
  const resolvedTitle = video_title || titleFromFile;
  const imageManifest = buildImageManifest(extracted);

  await StudyPackage.updateOne(
    { _id: id },
    {
      status: "generating",
      progress: 40,
      $unset: { progressDetail: "" },
      sources: extracted.map(({ images, fileBuffer, ...s }) => s),
      "source.type": sourceType,
      "source.filename": extracted.length === 1 ? extracted[0].filename : undefined,
      ...(resolvedTitle ? { "metadata.video_title": resolvedTitle } : {}),
    }
  );
  logStage(id, "Updating status: generating");

  // A single call asking the AI to read everything and write everything
  // reliably times out once there's enough material — not a fluke, a direct
  // consequence of how much one request is asking it to read and produce.
  // Multiple files always use the chunked pipeline (one small call per
  // file, then a synthesis call over the merged — much more compact —
  // summaries); a single large source uses it too once past a size where
  // the single-call path is at real risk. Small/typical inputs keep the
  // single call, which is simpler and slightly higher quality since the
  // model sees everything at once.
  //
  // This threshold MUST also account for embedded image payload size, not
  // just extracted text length: a single PDF can carry up to
  // MAX_TOTAL_IMAGES (30) embedded diagrams/figures sent as inline base64
  // multimodal data, which is added to the actual request on top of the
  // text below. A source with well under 40,000 chars of text but several
  // hundred KB of embedded images was previously staying on the single-call
  // path — its real request size (visible in ai/generation/callAi.js's
  // "content chars" log) could be many times what the char threshold implied, which is
  // exactly the kind of oversized single request that blows through a
  // per-request/per-minute token budget on the very first call.
  const imageCharsEquivalent = imageManifest.reduce((sum, img) => sum + img.base64.length, 0);
  const CHUNKED_THRESHOLD_CHARS = 40000;
  const useChunked = extracted.length > 1 || combinedText.length + imageCharsEquivalent > CHUNKED_THRESHOLD_CHARS;

  logStage(
    id,
    `Building prompt: ${useChunked ? "chunked" : "single-call"} path for ${extracted.length} source(s), ${combinedText.length} text chars + ${imageManifest.length} image(s) (~${imageCharsEquivalent} base64 chars) total`
  );

  let pkg;
  if (!useChunked) {
    pkg = await generateTeachingOnly(
      { video_title: resolvedTitle, subject, difficulty, transcript: extracted[0].extracted_text },
      { ownerId, packageId: id },
      imageManifest
    );
  } else {
    // Progress climbs from 40% (extraction done) to 85% across the
    // per-source summary calls, then 85-100% covers the final synthesis
    // call + save — reported best-effort (a progress-update failure must
    // never fail the actual generation it's decorating).
    let completedSources = 0;
    const onSourceDone = (source, ok, errorMessage) => {
      completedSources++;
      const progress = 40 + Math.round((completedSources / extracted.length) * 45);
      const detail = ok
        ? `Summarized "${source.filename}" (${completedSources}/${extracted.length})`
        : `Skipped "${source.filename}" — ${errorMessage} (${completedSources}/${extracted.length})`;
      StudyPackage.updateOne({ _id: id }, { progress, progressDetail: detail }).catch((err) =>
        console.error("Progress update failed:", err)
      );
    };
    pkg = await generateStudyPackageChunked(
      { sources: extracted, video_title: resolvedTitle, subject, difficulty },
      { ownerId, packageId: id },
      imageManifest,
      onSourceDone,
      existingCheckpoints,
      structuredLecture
    );
  }
  attachImageData(pkg, imageManifest);

  logStage(id, "Saving to MongoDB...");
  await StudyPackage.updateOne(
    { _id: id },
    { ...pkg, raw_transcript: combinedText, status: "completed", assessmentStatus: "pending", progress: 100, $unset: { generationError: "", progressDetail: "" } }
  );
  recordActivity(ownerId, "packagesGenerated");
  logStage(id, "Completed.");
}

async function runFilesGeneration(id, ownerId, { files, video_title, subject, difficulty }) {
  try {
    logStage(id, `Uploading: received ${files.length} file(s): ${files.map((f) => f.originalname).join(", ")}`);
    await StudyPackage.updateOne({ _id: id }, { status: "extracting", progress: 10 });
    logStage(id, "Updating status: extracting");

    // Extracted one at a time rather than in parallel — image files call
    // the AI provider for OCR/description, and firing several of those
    // concurrently is a fast way to blow through the API key's per-minute
    // rate limit on its own, before generation even starts.
    //
    // Each file gets its own timeout wrapper as a last line of defense: this
    // job holds one of the background queue's only 2 concurrency slots, so
    // any unbounded hang inside a parser (PDF/PPTX/DOCX text or image
    // extraction) — including ones not yet discovered — would otherwise
    // stall generation for every user on the server, not just fail this one
    // upload.
    // A file that throws during extraction (a corrupt/unsupported-content
    // PPTX slide, a malformed PDF page, ...) is skipped rather than failing
    // every other file in the same upload — generateFromExtractedSources
    // below only fails the whole generation if NO file produced anything
    // usable, matching how it already handles a file that extracts too
    // little text.
    const extracted = [];
    const failedFiles = [];
    for (let order = 0; order < files.length; order++) {
      logStage(id, `Extracting: "${files[order].originalname}" (${order + 1}/${files.length})...`);
      try {
        const { text, file_type, images } = await withTimeout(
          extractFileText(files[order], { ownerId, packageId: id }),
          120000,
          `extracting "${files[order].originalname}"`
        );
        extracted.push({ filename: files[order].originalname, file_type, order, extracted_text: text, images, fileBuffer: files[order].buffer });
        logStage(id, `Extracting: "${files[order].originalname}" done — ${text.length} chars, ${images.length} image(s)`);
      } catch (err) {
        console.warn(`Skipping "${files[order].originalname}" — extraction failed:`, err.message);
        logStage(id, `Extracting: "${files[order].originalname}" FAILED — ${err.message}`);
        failedFiles.push({ filename: files[order].originalname, error: userFacingMessage(err, "extraction failed") });
      }
    }

    if (extracted.length === 0) {
      const names = failedFiles.map((f) => `"${f.filename}" (${f.error})`).join(", ");
      throw Object.assign(new Error(`Could not process any of the uploaded files: ${names}`), { userFacing: true });
    }

    await generateFromExtractedSources(id, ownerId, { extracted, video_title, subject, difficulty });
  } catch (err) {
    if (err.waitingForAi) {
      await markWaitingForAi(id, err);
      return;
    }
    console.error("Background multi-file generation failed:", err);
    await markFailed(id, err, "Could not process these files.");
  }
}

// Retry path for a failed file-based package: re-uses the text already
// saved to `sources[].extracted_text` during the original attempt (saved
// before the AI call, so it survives a generation-stage failure)
// instead of asking the user to re-upload. Raw image bytes are never
// persisted (no object storage in this app), so a retried package won't
// re-attempt image extraction — an accepted degradation; a fresh upload is
// the only way to get images back.
//
// Exported (not just used by the /retry route below) — services/reconcileJobs.js's
// boot-time recovery sweep calls this directly to resume a package stranded
// mid-generation by a server restart, the same way a user-triggered retry
// does. Reusing this one function for both keeps "resume a files-based
// generation" as a single code path rather than two implementations that
// could drift.
export async function runFilesRetry(id, ownerId, { sources, video_title, subject, generationCheckpoints }) {
  try {
    logStage(id, `Extracting: reusing ${sources.length} previously-saved source(s), no re-upload needed`);
    const extracted = sources.map((s) => ({ filename: s.filename, file_type: s.file_type, order: s.order, extracted_text: s.extracted_text, images: [] }));
    // Resume from checkpoints: a source with a "completed" checkpoint from
    // the failed attempt this is retrying gets reused as-is instead of
    // being regenerated (and re-billed) — see chunkedGeneration.js's
    // generateStudyPackageChunked and services/generationCheckpoints.js.
    const existingCheckpoints = checkpointsBySource({ generationCheckpoints });
    if (existingCheckpoints.size) {
      logStage(id, `Resuming: ${[...existingCheckpoints.values()].filter((c) => c.status === "completed").length} source(s) already completed previously`);
    }
    await generateFromExtractedSources(id, ownerId, { extracted, video_title, subject, difficulty: "auto" }, existingCheckpoints);
  } catch (err) {
    if (err.waitingForAi) {
      await markWaitingForAi(id, err);
      return;
    }
    console.error("Background file-retry generation failed:", err);
    await markFailed(id, err, "Could not process these files.");
  }
}

// UX_AI_OPTIMIZATION_PLAN.md Section 7 — the deferred assessment half,
// triggered by POST /:id/generate-assessment the first time the user opens
// a tab that needs it, not at upload time. Only touches the specific
// assessment-owned fields on save (never `{...pkg}` wholesale) so a
// concurrent edit to teaching-owned fields (e.g. a chapter rename) can
// never be clobbered by this job, which only ever reasons about the
// assessment half.
const ASSESSMENT_RESULT_FIELDS = [
  "quiz",
  "flashcards",
  "practice_tasks",
  "true_false_questions",
  "learning_objectives",
  "prerequisites",
  "recommended_next_steps",
];

// Exported so services/reconcileJobs.js can re-enqueue this exact function
// for a package stranded with assessmentStatus:"generating" after a
// restart (PRODUCTION_AUDIT.md BUG-01) — the same "reuse the real job
// function, don't reimplement a resume path" pattern runFilesRetry already
// follows for the main generation pipeline.
export async function runAssessmentGeneration(id, ownerId) {
  try {
    const doc = await StudyPackage.findById(id).select("+raw_transcript");
    if (!doc) return; // deleted mid-flight — nothing to do
    if (!ASSESSMENT_GENERATION_ENABLED) {
      // Covers reconcileJobs.js re-enqueuing a package that was already
      // "generating" from before this flag was turned off (server
      // restart/redeploy) — without this, a stranded pre-flag job would
      // still make a real AI call once resumed.
      await StudyPackage.updateOne(
        { _id: id },
        { assessmentStatus: "failed", assessmentError: ASSESSMENT_DISABLED_MESSAGE, $unset: { assessmentStartedAt: "" } }
      );
      return;
    }
    const result = await generateAssessmentForPackage(
      {
        summary: doc.summary,
        video_title: doc.metadata?.video_title,
        subject: doc.metadata?.subject,
        material_category: doc.metadata?.material_category,
        transcript: doc.raw_transcript,
      },
      { ownerId, packageId: id }
    );
    const update = { assessmentStatus: "completed", $unset: { assessmentError: "", assessmentStartedAt: "" } };
    for (const field of ASSESSMENT_RESULT_FIELDS) update[field] = result[field];
    await StudyPackage.updateOne({ _id: id }, update);
    recordActivity(ownerId, "packagesGenerated");
  } catch (err) {
    console.error("Background assessment generation failed:", err);
    await StudyPackage.updateOne(
      { _id: id },
      {
        assessmentStatus: "failed",
        assessmentError: err.userFacing ? err.message : "Could not generate the quiz/flashcards/practice tasks. Please try again.",
        $unset: { assessmentStartedAt: "" },
      }
    );
  }
}

// --- Routes ----------------------------------------------------------------

// POST /api/packages/generate  { video_title, subject, difficulty, transcript }
router.post("/generate", async (req, res) => {
  try {
    const { video_title, subject, difficulty, transcript } = req.body;
    const transcriptError = validateTranscript(transcript);
    if (transcriptError) return res.status(400).json({ error: transcriptError });
    const titleError = validateTitleAndSubject(video_title, subject);
    if (titleError) return res.status(400).json({ error: titleError });

    // assertPackageLimit + create are wrapped in a per-user lock so two
    // concurrent requests (multi-tab, or a scripted burst) can't both pass
    // the count check before either commits — see utils/mutex.js.
    const doc = await withLock(String(req.userId), async () => {
      await assertPackageLimit(req.userId, req.user.plan);
      return StudyPackage.create({
        owner: req.userId,
        status: "queued",
        progress: 0,
        metadata: { video_title: video_title || "Generating…", subject },
        source: { type: "transcript" },
      });
    });

    enqueue(() => runTranscriptGeneration(doc._id, req.userId, { video_title, subject, difficulty, transcript }), {
      priority: planLimits(req.user.plan).priority,
      meta: { ownerId: req.userId, packageId: doc._id, label: "transcript" },
    });
    res.status(202).json({ _id: doc._id, status: doc.status });
  } catch (err) {
    console.error("Generation failed:", err);
    respondError(res, err, "Generation failed. Check the server logs and try again.");
  }
});

// POST /api/packages/from-youtube  { url, subject, difficulty, video_title? }
router.post("/from-youtube", async (req, res) => {
  try {
    const { url, subject, difficulty, video_title } = req.body;
    const videoId = extractYoutubeVideoId(url);
    if (!videoId) return res.status(400).json({ error: "That doesn't look like a valid YouTube video URL." });
    const titleError = validateTitleAndSubject(video_title, subject);
    if (titleError) return res.status(400).json({ error: titleError });

    const doc = await withLock(String(req.userId), async () => {
      await assertPackageLimit(req.userId, req.user.plan);
      return StudyPackage.create({
        owner: req.userId,
        status: "queued",
        progress: 0,
        metadata: { video_title: video_title || "Generating…", subject },
        source: { type: "youtube", url },
      });
    });

    enqueue(() => runYoutubeGeneration(doc._id, req.userId, { url, subject, difficulty, video_title }), {
      priority: planLimits(req.user.plan).priority,
      meta: { ownerId: req.userId, packageId: doc._id, label: "youtube" },
    });
    res.status(202).json({ _id: doc._id, status: doc.status });
  } catch (err) {
    console.error("YouTube generation failed:", err);
    respondError(res, err, "Could not process this YouTube video.");
  }
});

// POST /api/packages/from-files  multipart: files[] (1-N, plan-limited), video_title?, subject?, difficulty?
router.post("/from-files", uploadConcurrencyGate, upload.array("files", HARD_FILE_COUNT_CAP), async (req, res) => {
  try {
    const files = req.files || [];
    console.log(`[pipeline] Uploading: ${files.length} file(s) received from user ${req.userId} (${files.map((f) => f.originalname).join(", ")})`);
    if (files.length === 0) return res.status(400).json({ error: "At least one file is required." });

    const limits = planLimits(req.user.plan);
    if (files.length > limits.maxFilesPerPackage) {
      return respondError(
        res,
        upgradeError(
          "file_count",
          `Your ${req.user.plan} plan allows up to ${limits.maxFilesPerPackage} files per package (Pro allows up to ${PLAN_LIMITS.pro.maxFilesPerPackage}).`,
          { limit: limits.maxFilesPerPackage, plan: req.user.plan }
        ),
        "Too many files for your plan."
      );
    }
    const maxBytes = limits.maxFileSizeMB * 1024 * 1024;
    const tooBig = files.find((f) => f.size > maxBytes);
    if (tooBig) {
      return respondError(
        res,
        upgradeError(
          "file_size",
          `"${tooBig.originalname}" exceeds your ${req.user.plan} plan's ${limits.maxFileSizeMB}MB per-file limit (Pro allows up to ${PLAN_LIMITS.pro.maxFileSizeMB}MB).`,
          { limit: limits.maxFileSizeMB, plan: req.user.plan }
        ),
        "File too large for your plan."
      );
    }

    const { video_title, subject, difficulty } = req.body;
    const titleError = validateTitleAndSubject(video_title, subject);
    if (titleError) return res.status(400).json({ error: titleError });

    const doc = await withLock(String(req.userId), async () => {
      await assertPackageLimit(req.userId, req.user.plan);
      return StudyPackage.create({
        owner: req.userId,
        status: "queued",
        progress: 0,
        metadata: { video_title: video_title || files[0].originalname.replace(/\.[^.]+$/, ""), subject },
        source: { type: "mixed" },
      });
    });

    enqueue(() => runFilesGeneration(doc._id, req.userId, { files, video_title, subject, difficulty }), {
      priority: limits.priority,
      meta: { ownerId: req.userId, packageId: doc._id, label: "files" },
    });
    res.status(202).json({ _id: doc._id, status: doc.status });
  } catch (err) {
    console.error("Multi-file generation failed:", err);
    respondError(res, err, "Could not process these files.");
  }
});

const PACKAGES_PAGE_SIZE_DEFAULT = 60;
const PACKAGES_PAGE_SIZE_MAX = 200;

// GET /api/packages?limit=&cursor=  — light list for the home page (this
// user's packages only). Cursor-based (not offset-based) so a page stays
// stable even if packages are created/deleted between requests — the
// cursor is the createdAt of the last item on the previous page, paired
// with the {owner, createdAt} compound index. `cursor` is optional (first
// page); the response's `nextCursor` is null once there's nothing more.
router.get("/", async (req, res) => {
  const limit = Math.min(PACKAGES_PAGE_SIZE_MAX, Math.max(1, Number(req.query.limit) || PACKAGES_PAGE_SIZE_DEFAULT));
  const cursorDate = req.query.cursor ? new Date(req.query.cursor) : null;
  const query = { owner: req.userId, deletedAt: null };
  if (cursorDate && !Number.isNaN(cursorDate.getTime())) {
    query.createdAt = { $lt: cursorDate };
  }

  const docs = await StudyPackage.find(query, {
    metadata: 1,
    createdAt: 1,
    source: 1,
    status: 1,
    progress: 1,
    "sources.filename": 1,
    "sources.file_type": 1,
    "sources.order": 1,
    "quiz.question": 1,
    "flashcards.front": 1,
  })
    .sort({ createdAt: -1 })
    .limit(limit + 1) // fetch one extra to know whether a next page exists, without a separate count query
    .lean();

  const hasMore = docs.length > limit;
  const page = hasMore ? docs.slice(0, limit) : docs;

  res.json({
    items: page.map((d) => ({
      _id: d._id,
      metadata: d.metadata,
      createdAt: d.createdAt,
      source: d.source,
      sources: d.sources,
      status: d.status,
      progress: d.progress,
      quizCount: d.quiz?.length || 0,
      flashcardCount: d.flashcards?.length || 0,
    })),
    nextCursor: hasMore ? page[page.length - 1].createdAt.toISOString() : null,
  });
});

// GET /api/packages/stats — lightweight aggregate counters for the
// dashboard's stats cards (total quiz questions/flashcards, distinct
// subjects), computed server-side via a Mongo aggregation instead of
// requiring the client to have fetched every package to sum them itself —
// this is what makes the paginated list above safe to actually page
// through instead of just being unbounded-with-extra-steps.
router.get("/stats", async (req, res) => {
  const [agg] = await StudyPackage.aggregate([
    { $match: { owner: req.userId, deletedAt: null } },
    {
      $group: {
        _id: null,
        totalPackages: { $sum: 1 },
        totalQuiz: { $sum: { $size: { $ifNull: ["$quiz", []] } } },
        totalFlashcards: { $sum: { $size: { $ifNull: ["$flashcards", []] } } },
        subjects: { $addToSet: "$metadata.subject" },
      },
    },
  ]);

  res.json({
    totalPackages: agg?.totalPackages || 0,
    totalQuiz: agg?.totalQuiz || 0,
    totalFlashcards: agg?.totalFlashcards || 0,
    subjects: (agg?.subjects || []).filter(Boolean).sort(),
  });
});

// GET /api/packages/trash — soft-deleted packages still within their
// 30-day recovery window (see StudyPackage.deletedAt's own comment).
// Registered before /:id so "trash" is never matched as an :id param.
router.get("/trash", async (req, res) => {
  const docs = await StudyPackage.find(
    { owner: req.userId, deletedAt: { $ne: null } },
    { metadata: 1, createdAt: 1, deletedAt: 1, source: 1, status: 1 }
  )
    .sort({ deletedAt: -1 })
    .lean();
  res.json({ items: docs });
});

// GET /api/packages/:id — deletedAt: null so a soft-deleted package 404s
// for normal access, same as if it didn't exist; only the /trash route
// above and /:id/restore below can see or act on it.
router.get("/:id", async (req, res) => {
  try {
    const doc = await StudyPackage.findOne({ _id: req.params.id, owner: req.userId, deletedAt: null }).lean();
    if (!doc) return res.status(404).json({ error: "Study package not found." });
    res.json(doc);
  } catch {
    res.status(400).json({ error: "Invalid id." });
  }
});

// PATCH /api/packages/:id  { video_title } — rename
router.patch("/:id", async (req, res) => {
  try {
    const { video_title } = req.body;
    if (!video_title || typeof video_title !== "string" || !video_title.trim() || video_title.length > 300) {
      return res.status(400).json({ error: "video_title is required (max 300 characters)." });
    }
    const doc = await StudyPackage.findOneAndUpdate(
      { _id: req.params.id, owner: req.userId },
      { "metadata.video_title": video_title.trim() },
      { new: true }
    ).lean();
    if (!doc) return res.status(404).json({ error: "Study package not found." });
    res.json(doc);
  } catch {
    res.status(400).json({ error: "Invalid id." });
  }
});

// POST /api/packages/:id/duplicate — instant copy of already-generated content
router.post("/:id/duplicate", async (req, res) => {
  try {
    const original = await StudyPackage.findOne({ _id: req.params.id, owner: req.userId })
      .select("+raw_transcript +sources.extracted_text")
      .lean();
    if (!original) return res.status(404).json({ error: "Study package not found." });
    if (original.status !== "completed") {
      return res.status(400).json({ error: "Only a fully generated study package can be duplicated." });
    }

    const { _id, createdAt, updatedAt, ...rest } = original;
    const copy = await withLock(String(req.userId), async () => {
      await assertPackageLimit(req.userId, req.user.plan);
      return StudyPackage.create({
        ...rest,
        owner: req.userId,
        metadata: { ...original.metadata, video_title: `${original.metadata?.video_title || "Untitled"} (copy)` },
      });
    });
    res.status(201).json(copy);
  } catch (err) {
    console.error("Duplicate failed:", err);
    respondError(res, err, "Could not duplicate this study package.");
  }
});

// POST /api/packages/:id/retry — re-attempt a failed package's generation.
// Unlike /duplicate (which requires a completed package and creates a new
// one), this reuses the SAME document and whatever input its original
// attempt already managed to save before failing:
//  - youtube: source.url is saved at creation time, before generation ever
//    starts, so this is always retryable — the transcript is just re-fetched.
//  - file uploads: sources[].extracted_text is saved once extraction
//    succeeds, before the AI call — retryable if that got far enough
//    (i.e. the original failure was in generation, not extraction itself).
//  - plain transcript paste: the transcript is only ever persisted on a
//    SUCCESSFUL generation (see runTranscriptGeneration), so a failed one
//    has genuinely lost the input — not retryable, by design, not a bug.
router.post("/:id/retry", async (req, res) => {
  try {
    const doc = await StudyPackage.findOne({ _id: req.params.id, owner: req.userId })
      .select("+sources.extracted_text")
      .lean();
    if (!doc) return res.status(404).json({ error: "Study package not found." });
    if (doc.status !== "failed") {
      return res.status(400).json({ error: "Only a failed study package can be retried." });
    }

    const hasStoredSources = Array.isArray(doc.sources) && doc.sources.length > 0 && doc.sources.every((s) => s.extracted_text);

    if (doc.source?.type === "youtube" && doc.source?.url) {
      // "queued" (not "extracting"/"generating") until the job actually
      // starts running — both concurrency slots may currently be busy with
      // other users' jobs, and jumping straight to a later-stage status
      // here would show progress that hasn't happened yet.
      await StudyPackage.updateOne({ _id: doc._id }, { status: "queued", progress: 0, $unset: { generationError: "", progressDetail: "" } });
      enqueue(
        () =>
          runYoutubeGeneration(doc._id, req.userId, {
            url: doc.source.url,
            subject: doc.metadata?.subject,
            difficulty: "auto",
            video_title: doc.metadata?.video_title !== "Generating…" ? doc.metadata?.video_title : undefined,
          }),
        { priority: planLimits(req.user.plan).priority, meta: { ownerId: req.userId, packageId: doc._id, label: "retry-youtube" } }
      );
    } else if (hasStoredSources) {
      await StudyPackage.updateOne({ _id: doc._id }, { status: "queued", progress: 0, $unset: { generationError: "", progressDetail: "" } });
      enqueue(
        () =>
          runFilesRetry(doc._id, req.userId, {
            sources: doc.sources,
            video_title: doc.metadata?.video_title,
            subject: doc.metadata?.subject,
            generationCheckpoints: doc.generationCheckpoints,
          }),
        { priority: planLimits(req.user.plan).priority, meta: { ownerId: req.userId, packageId: doc._id, label: "retry-files" } }
      );
    } else {
      return res.status(400).json({
        error: "This package's original content wasn't saved, so it can't be automatically retried — please start a new one.",
        retryable: false,
      });
    }

    res.status(202).json({ _id: doc._id, status: "queued" });
  } catch (err) {
    console.error("Retry failed:", err);
    respondError(res, err, "Could not retry this study package.");
  }
});

// POST /api/packages/:id/regenerate  { section }
router.post("/:id/regenerate", async (req, res) => {
  try {
    const { section } = req.body;
    if (!REGENERATABLE_SECTIONS[section]) {
      return res.status(400).json({ error: `Unknown section "${section}".` });
    }

    const doc = await StudyPackage.findOne({ _id: req.params.id, owner: req.userId }).select("+raw_transcript");
    if (!doc) return res.status(404).json({ error: "Study package not found." });
    if (doc.status !== "completed") {
      return res.status(409).json({ error: "This study package is still generating." });
    }
    if (!doc.raw_transcript) {
      return res.status(400).json({ error: "Original transcript is unavailable for regeneration." });
    }
    await assertAiActionAllowed(req.userId, req.user.plan);

    const { key, value } = await regenerateSectionCore(
      {
        section,
        isMultiSource: (doc.sources?.length || 0) > 1,
        video_title: doc.metadata?.video_title,
        subject: doc.metadata?.subject,
        transcript: doc.raw_transcript,
      },
      { ownerId: doc.owner, packageId: doc._id }
    );
    doc.set(key, value);
    await doc.save();

    res.json({ [key]: value });
  } catch (err) {
    console.error("Regeneration failed:", err);
    respondError(res, err, "Regeneration failed. Check the server logs and try again.");
  }
});

// POST /api/packages/:id/generate-assessment — triggers the deferred
// quiz/flashcards/practice-tasks/etc. half (UX_AI_OPTIMIZATION_PLAN.md
// Section 7), the first time the user opens a tab that needs it. Async
// (202 + poll GET /:id for assessmentStatus), same pattern as the main
// generation routes above — this is a full generation call in its own
// right (comparable cost/time to the original combined call), not a quick
// single-section regenerate.
router.post("/:id/generate-assessment", async (req, res) => {
  try {
    const doc = await StudyPackage.findOne({ _id: req.params.id, owner: req.userId, deletedAt: null });
    if (!doc) return res.status(404).json({ error: "Study package not found." });
    if (doc.status !== "completed") {
      return res.status(409).json({ error: "This study package is still generating." });
    }
    if (!ASSESSMENT_GENERATION_ENABLED && doc.assessmentStatus !== "completed") {
      // No AI call, no quota consumed, no job enqueued — reuses the
      // existing "failed" UI state (retry button + message) so the client
      // needs zero changes to show this cleanly.
      doc.assessmentStatus = "failed";
      doc.assessmentError = ASSESSMENT_DISABLED_MESSAGE;
      doc.assessmentStartedAt = undefined;
      await doc.save();
      return res.status(200).json({ assessmentStatus: "failed", assessmentError: ASSESSMENT_DISABLED_MESSAGE });
    }
    if (doc.assessmentStatus === "generating") {
      // A genuinely in-flight job is never older than a couple of minutes
      // (CALL_TIMEOUT_MS.assessment=120s + a few retries/recovery attempts,
      // callAi.js) — ASSESSMENT_STALE_MS is a generous multiple of that. If
      // it's been longer, the job that would have cleared this status is
      // gone (server restart dropped the in-process queue entry — see
      // PRODUCTION_AUDIT.md BUG-01) and this "idempotent, already in
      // flight" guard would otherwise swallow every future retry forever.
      // Boot-time reconciliation (reconcileJobs.js) already re-enqueues a
      // stranded job automatically; this is the belt-and-suspenders path
      // for the (much rarer) case where nothing has restarted but the job
      // was still somehow lost.
      const startedAt = doc.assessmentStartedAt ? doc.assessmentStartedAt.getTime() : 0;
      const isStale = !startedAt || Date.now() - startedAt > ASSESSMENT_STALE_MS;
      if (!isStale) {
        return res.status(202).json({ assessmentStatus: "generating" }); // already in flight — not an error, just idempotent
      }
      console.warn(`Assessment for package ${doc._id} was stuck "generating" since ${doc.assessmentStartedAt?.toISOString() || "unknown"} — treating as stranded and re-triggering.`);
    }
    if (doc.assessmentStatus === "completed") {
      return res.status(409).json({ error: "The quiz/flashcards/practice tasks have already been generated for this package." });
    }
    if (!doc.summary?.length) {
      return res.status(400).json({ error: "This package has no summary content to generate the assessment from yet." });
    }
    await assertAiActionAllowed(req.userId, req.user.plan);

    doc.assessmentStatus = "generating";
    doc.assessmentStartedAt = new Date();
    await doc.save();

    enqueue(() => runAssessmentGeneration(doc._id, req.userId), {
      priority: planLimits(req.user.plan).priority,
      meta: { ownerId: req.userId, packageId: doc._id, label: "assessment" },
    });
    res.status(202).json({ assessmentStatus: "generating" });
  } catch (err) {
    console.error("Triggering assessment generation failed:", err);
    respondError(res, err, "Could not start generating the quiz/flashcards/practice tasks.");
  }
});

// POST /api/packages/:id/explain  { term, definition, action, compareWith? }
router.post("/:id/explain", async (req, res) => {
  try {
    const { term, definition, action, compareWith } = req.body;
    if (!term || typeof term !== "string") {
      return res.status(400).json({ error: "term is required." });
    }
    if (!EXPLAIN_ACTIONS[action]) {
      return res.status(400).json({ error: `Unknown action "${action}".` });
    }

    const doc = await StudyPackage.findOne({ _id: req.params.id, owner: req.userId }).lean();
    if (!doc) return res.status(404).json({ error: "Study package not found." });
    // AI_PIPELINE_AUDIT.md P1-1 — "chat"/explain is phase-gated off
    // alongside assessment (same env var, same reasoning: no AI spend on
    // secondary features this phase). Checked after the ownership-scoped
    // lookup (not before) so a non-owner still gets an indistinguishable
    // 404, never a 503 that would leak "this id exists" — see
    // ownershipScoping.test.js.
    if (!ASSESSMENT_GENERATION_ENABLED) {
      return res.status(503).json({ error: EXPLAIN_DISABLED_MESSAGE });
    }
    await assertAiActionAllowed(req.userId, req.user.plan);

    const result = await explainConcept(doc, { term, definition, action, compareWith });
    res.json({ result });
  } catch (err) {
    console.error("Explain failed:", err);
    respondError(res, err, "Explain failed. Check the server logs and try again.");
  }
});

// POST /api/packages/:id/quiz-attempts  { answers: [{ questionIndex, selected, correct }] }
// Records a completed quiz run (QuizPlayer.vue submits once, at the finish
// screen). The client already computed correctness locally for instant
// feedback — there's no secret to protect here — so this recomputes against
// the server's own quiz copy as a data-quality check, not a security gate,
// and doesn't hard-reject a client/server mismatch.
router.post("/:id/quiz-attempts", async (req, res) => {
  try {
    const { answers } = req.body;
    if (!Array.isArray(answers) || answers.length === 0) {
      return res.status(400).json({ error: "answers array is required." });
    }

    const doc = await StudyPackage.findOne({ _id: req.params.id, owner: req.userId }, "quiz status").lean();
    if (!doc) return res.status(404).json({ error: "Study package not found." });
    if (doc.status !== "completed") return res.status(409).json({ error: "This study package is still generating." });

    const quiz = doc.quiz || [];
    const built = answers
      .filter((a) => Number.isInteger(a.questionIndex) && quiz[a.questionIndex])
      .map((a) => {
        const q = quiz[a.questionIndex];
        return {
          questionIndex: a.questionIndex,
          question: q.question,
          concept_tested: q.concept_tested,
          difficulty: q.difficulty,
          selected: a.selected,
          correct: a.selected === q.correctAnswer,
        };
      });
    if (built.length === 0) return res.status(400).json({ error: "No answers matched this package's current quiz." });

    const score = built.filter((a) => a.correct).length;
    const total = built.length;
    const attempt = await QuizAttempt.create({
      owner: req.userId,
      package: req.params.id,
      answers: built,
      score,
      total,
      scorePct: Math.round((score / total) * 100),
    });
    recordActivity(req.userId, "quizAttempts");

    res.status(201).json({ _id: attempt._id, score, total, scorePct: attempt.scorePct });
  } catch (err) {
    console.error("Recording quiz attempt failed:", err);
    respondError(res, err, "Could not record this quiz attempt.");
  }
});

// POST /api/packages/:id/flashcard-reviews  { cardIndex, known }
router.post("/:id/flashcard-reviews", async (req, res) => {
  try {
    const { cardIndex, known } = req.body;
    if (!Number.isInteger(cardIndex) || typeof known !== "boolean") {
      return res.status(400).json({ error: "cardIndex (integer) and known (boolean) are required." });
    }

    const doc = await StudyPackage.findOne({ _id: req.params.id, owner: req.userId }, "flashcards status").lean();
    if (!doc) return res.status(404).json({ error: "Study package not found." });
    const card = doc.flashcards?.[cardIndex];
    if (!card) return res.status(400).json({ error: "cardIndex is out of range for this package's current flashcards." });

    const updated = await FlashcardReview.findOneAndUpdate(
      { owner: req.userId, package: req.params.id, cardIndex },
      { $set: { known, front: card.front, lastReviewedAt: new Date() }, $inc: { reviewCount: 1 } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    recordActivity(req.userId, "flashcardReviews");

    res.json({ ok: true, reviewCount: updated.reviewCount });
  } catch (err) {
    console.error("Recording flashcard review failed:", err);
    respondError(res, err, "Could not record this flashcard review.");
  }
});

// DELETE /api/packages/:id — soft-delete (sets deletedAt), not an
// immediate hard delete. The package (and its QuizAttempt/FlashcardReview/
// AiUsage records, left intact for now — a real restore should bring
// study progress back too, not just the package shell) stays recoverable
// via POST /:id/restore for 30 days; services/packageDeletion.js's
// purgeDeletedPackages() does the actual cascade-delete once that window
// elapses. `deletedAt: null` in the filter makes an already-deleted
// package 404 here too, rather than letting a second DELETE silently
// reset its deletion timestamp.
router.delete("/:id", async (req, res) => {
  try {
    const doc = await StudyPackage.findOneAndUpdate(
      { _id: req.params.id, owner: req.userId, deletedAt: null },
      { deletedAt: new Date() }
    );
    if (!doc) return res.status(404).json({ error: "Study package not found." });
    res.json({ ok: true });
  } catch {
    res.status(400).json({ error: "Invalid id." });
  }
});

// POST /api/packages/:id/restore — undoes a soft-delete within the
// 30-day window. Once purgeDeletedPackages() has actually hard-deleted a
// package, this 404s same as any other unknown id.
router.post("/:id/restore", async (req, res) => {
  try {
    const doc = await StudyPackage.findOneAndUpdate(
      { _id: req.params.id, owner: req.userId, deletedAt: { $ne: null } },
      { deletedAt: null },
      { new: true }
    ).lean();
    if (!doc) return res.status(404).json({ error: "Study package not found in trash." });
    res.json({ ok: true });
  } catch {
    res.status(400).json({ error: "Invalid id." });
  }
});

export default router;
