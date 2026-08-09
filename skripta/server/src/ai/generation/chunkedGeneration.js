// Chunked generation path — for large multi-file / large single-source
// inputs. See prompt/builders.js's comment above SUMMARY_CHUNK_SYSTEM_PROMPT
// for why this exists: a single call asking the model to both read
// everything and write everything reliably times out once the
// input/expected-output grows large enough. This splits into small calls
// (one per source, or several per source once the source itself is large —
// see chunking.js's splitTextIntoChunks) each producing only summary
// chapters, plus one synthesis call (everything else, working from the now-
// compact merged summary instead of raw transcripts) — every individual
// call's input and output stays bounded regardless of how many files or how
// large the material is. The final merge flows through the same
// packageValidator + recoveryManager pipeline as the full-generation path —
// no duplicated validation logic between the two.

import {
  suggestedCounts,
  buildSummaryChunkSystemPrompt,
  buildSummaryChunkUserMessage,
  buildTeachingSynthesisSystemPrompt,
  buildSynthesisUserMessage,
  buildDistilledSummaryText,
} from "../../prompt/index.js";
import { extractJson } from "../pipeline/jsonRepair.js";
import { isNonEmptyString, sanitizeChapterImages, sanitizeChapterFormulas } from "../pipeline/sectionValidators.js";
import { validateSections, logValidationWarnings } from "../pipeline/packageValidator.js";
import { recoverInvalidSections } from "../pipeline/recoveryManager.js";
import {
  CHARS_PER_TOKEN,
  CHUNK_MAX_INPUT_TOKENS,
  CHUNK_MAX_CHARS,
  IMAGE_TOKEN_ESTIMATE,
  MAX_CHUNK_ATTEMPTS,
  CHUNK_CONCURRENCY,
  splitTextIntoChunks,
  addOverlapContext,
  assignImageToChunk,
  groupSectionsIntoChunks,
} from "../pipeline/chunking.js";
import { runWithConcurrency } from "../pipeline/concurrency.js";
import { callAi, buildMessages, MAX_OUTPUT_TOKENS, CALL_TIMEOUT_MS, isTruncated, JSON_RETRY_CORRECTION } from "./callAi.js";
import { withAppLevelRetry } from "../pipeline/retryLoop.js";
import { logAiUsage, logAiFailure } from "../usageLogger.js";
import { saveCheckpoint, MAX_CHECKPOINT_ATTEMPTS } from "../../services/generationCheckpoints.js";
import { classifyError } from "../errorClassification.js";

// Generates summary chapters for one piece of source text.
//  1. Try to parse the response even when finishReason="length" (truncated)
//     — jsonrepair frequently recovers a valid partial array by dropping
//     only the incomplete trailing entry, so a "truncated" response often
//     still yields several perfectly good chapters rather than zero.
//  2. If that yields nothing usable, retry the identical request once more.
//     A permanent failure (wrong model config, quota exhaustion, a
//     content-safety block) skips straight to giving up — no amount of
//     retrying fixes those, and there is no split-and-recurse fallback: a
//     chunk that fails every attempt is given up on, not fed back in
//     progressively smaller pieces (see chunking.js's AI_CHUNK_MAX_SPLIT_DEPTH).
// `abortState` is shared across every chunk of the same generation — once
// any one of them hits a genuine quota exhaustion, every other queued/
// in-flight chunk sees it and stops immediately instead of independently
// re-discovering the same account-wide problem.
async function generateChunkChapters(source, chunkText, label, ctx, chunkImages, abortState) {
  if (abortState?.stopped) throw Object.assign(new Error(`${label}: skipped — generation already aborted (${abortState.reason})`), { aborted: true });

  try {
    return await withAppLevelRetry(
      async (attempt, lastErr) => {
        // Only added once the PREVIOUS attempt genuinely failed to parse (not
        // a truncation, not an HTTP/network/timeout failure) — see
        // JSON_RETRY_CORRECTION's own comment in callAi.js.
        const correction = lastErr?.invalidJson ? JSON_RETRY_CORRECTION : "";
        const response = await callAi({
          system: buildSummaryChunkSystemPrompt(),
          messages: buildMessages(
            buildSummaryChunkUserMessage({ video_title: ctx.video_title, subject: ctx.subject, source: { ...source, extracted_text: chunkText }, images: chunkImages }) + correction,
            chunkImages
          ),
          maxTokens: MAX_OUTPUT_TOKENS.chunk,
          timeoutMs: CALL_TIMEOUT_MS.chunk,
          label: `summarizing ${label}`,
          json: true,
        });
        console.log(
          `[chunk] ${label} model=${response.model} attempt=${attempt}/${MAX_CHUNK_ATTEMPTS} promptChars=${chunkText.length} responseChars=${response.text.length} finishReason=${response.finishReason} durationMs=${response.durationMs}`
        );
        logAiUsage(response, { ...ctx, kind: "generate_chunk", retryCount: attempt - 1, label });

        let data;
        try {
          data = extractJson(response.text);
        } catch (parseErr) {
          throw Object.assign(new Error(`${label}: ${isTruncated(response) ? "truncated and unparseable" : `invalid JSON (${parseErr.message})`}`), {
            truncated: isTruncated(response),
            invalidJson: !isTruncated(response),
          });
        }

        const validImageIds = new Set(chunkImages.map((img) => img.id));
        const chapters = (Array.isArray(data.summary) ? data.summary : [])
          .filter((c) => isNonEmptyString(c?.topic_title) && isNonEmptyString(c?.description))
          .map((c) => ({
            ...c,
            source_index: source.order,
            source_title: source.filename.replace(/\.[^.]+$/, ""),
            images: sanitizeChapterImages(c.images, validImageIds, []),
            formulas: sanitizeChapterFormulas(c.formulas, []),
          }));

        if (chapters.length === 0) throw new Error(`${label}: response parsed but contained no usable chapters`);

        if (isTruncated(response)) {
          console.warn(`[chunk] ${label} was truncated but salvaged ${chapters.length} chapter(s) via jsonrepair.`);
        }
        return { chapters, corrections: Array.isArray(data.transcription_corrections) ? data.transcription_corrections : [] };
      },
      { maxAttempts: MAX_CHUNK_ATTEMPTS, label: `summarizing ${label}` }
    );
  } catch (err) {
    // Logged once, here, at the point this chunk is genuinely given up on
    // (every withAppLevelRetry attempt exhausted) — not per-attempt, which
    // would conflate "hit a transient blip mid-retry" with "actually
    // failed." See usageLogger.js's logAiFailure for why a failed call is
    // worth recording at all (requirement: audit token usage AND failures).
    logAiFailure(err, { ...ctx, kind: "generate_chunk", label: `summarizing ${label}` });
    // AI_PIPELINE_AUDIT.md P1-3/P1-4 follow-up: a spent GLOBAL daily budget
    // (globalBudget.js) is, from this call site's point of view, exactly as
    // "stop everything now, resume automatically later" as a genuine
    // provider quota exhaustion — originally only quotaExhausted tripped
    // this abort, so a global-budget-exceeded run fell through to the
    // generic "no sources succeeded" branch below and was wrongly marked a
    // terminal failure instead of pausing into waiting_for_ai.
    if ((err.quotaExhausted || err.globalBudgetExceeded) && abortState) {
      abortState.stopped = true;
      abortState.reason = err.message;
      abortState.failureCategory = err.failureCategory || "quota_exhausted";
      // Carried through to the final abort throw below so routes/packages.js
      // can build a genuinely useful "waiting for AI" state — which provider
      // model was actually exhausted, and (when the provider supplied one) how
      // long until it's worth trying again — instead of just a bare message.
      abortState.retryAfterMs = err.retryAfterMs;
      abortState.model = err.model;
    }
    throw err;
  }
}

// One half (teaching or assessment) of the synthesis step, with its own
// retry loop — same salvage-first philosophy as generateChunkChapters:
// jsonrepair can often recover a partial object (e.g. quiz intact,
// flashcards array truncated) by dropping only the incomplete trailing
// entry, and the soft validator downstream already tolerates missing/
// malformed sections gracefully (and recovers them), so a partial result is
// still worth using rather than discarding outright.
async function generateSynthesisHalf(half, systemPrompt, { video_title, subject, difficulty, distilledSummary, counts }, ctx) {
  return withAppLevelRetry(
    async (attempt, lastErr) => {
      const correction = lastErr?.invalidJson ? JSON_RETRY_CORRECTION : "";
      const response = await callAi({
        system: systemPrompt,
        messages: [{ role: "user", text: buildSynthesisUserMessage({ video_title, subject, difficulty, distilledSummary, counts }) + correction }],
        maxTokens: MAX_OUTPUT_TOKENS[half],
        timeoutMs: CALL_TIMEOUT_MS[half],
        label: `study package synthesis (${half})`,
        json: true,
      });
      console.log(
        `[synthesis:${half}] model=${response.model} attempt=${attempt}/${MAX_CHUNK_ATTEMPTS} promptChars=${distilledSummary.length} responseChars=${response.text.length} finishReason=${response.finishReason} durationMs=${response.durationMs}`
      );
      logAiUsage(response, { ...ctx, kind: "generate_synthesis", retryCount: attempt - 1, label: `study package synthesis (${half})` });

      try {
        return extractJson(response.text);
      } catch (parseErr) {
        throw Object.assign(new Error(`synthesis (${half}): ${isTruncated(response) ? "truncated and unparseable" : `invalid JSON (${parseErr.message})`}`), {
          truncated: isTruncated(response),
          invalidJson: !isTruncated(response),
        });
      }
    },
    { maxAttempts: MAX_CHUNK_ATTEMPTS, label: `study package synthesis (${half})` }
  );
}

// UX_AI_OPTIMIZATION_PLAN.md Section 7: the synthesis step used to fire
// TEACHING (core_concepts/study_notes) and ASSESSMENT
// (quiz/flashcards/practice/etc.) as two parallel calls. Only TEACHING
// runs here now — ASSESSMENT is generated separately, on demand, the
// first time the user opens a tab that needs it (see fullGeneration.js's
// generateAssessmentForPackage, which this package's summary feeds into
// exactly the same way regardless of whether that summary came from this
// chunked path or the single-call path).
async function generateTeachingSynthesis(args, ctx) {
  return generateSynthesisHalf("teaching", buildTeachingSynthesisSystemPrompt(), args, ctx);
}

// Flattens a StructuredLecture's already-detected {title -> section text}
// list into the ordered [{title, text}] shape groupSectionsIntoChunks
// expects. Only meaningful for the single-file layout-detection path (see
// buildStructuredLecture.js's own scoping comment — multi-file layout
// merging is out of scope) — each "chapter" there IS one detected section
// (chaptersFromKnownSections wraps one heading-bounded region per chapter,
// with exactly one section/one prose block each), so this is a flatten, not
// a real hierarchy walk. Blank-bodied sections (a title-only slide) are
// dropped rather than emitted as an empty chunk.
function flattenStructuredSections(structuredLecture) {
  return (structuredLecture?.chapters || [])
    .map((chapter) => ({
      title: chapter.title,
      text: (chapter.sections || []).flatMap((s) => (s.blocks || []).map((b) => b.text)).join("\n\n"),
    }))
    .filter((s) => s.text.trim());
}

/**
 * Chunked alternative to generateStudyPackage for large inputs. `images` is
 * the full manifest across all sources (each entry tagged with sourceIndex,
 * matching source.order). `onSourceDone(source, ok, detail)` is called once
 * per SOURCE (aggregating across however many sub-chunks that source was
 * split into) as soon as all its sub-chunks have settled, for progress
 * reporting — a source that was large enough to need multiple sub-chunks
 * still reports as one unit to the caller. `structuredLecture` (optional —
 * see routes/packages.js's dedupOrBuildStructure) carries the already-
 * detected chapter/section boundaries for a single-file upload; when its
 * layout detection succeeded, chunk boundaries follow those REAL section
 * boundaries instead of blind character-count slicing (see
 * STUDY_NOTES_REDESIGN_SPEC.md §4) — the single most direct fix for
 * generated content not resembling the source document's own organization.
 */
export async function generateStudyPackageChunked({ sources, video_title, subject, difficulty }, ctx = {}, images = [], onSourceDone, existingCheckpoints = new Map(), structuredLecture = null) {
  const totalChars = sources.reduce((sum, s) => sum + (s.extracted_text?.length || 0), 0);
  const counts = suggestedCounts(totalChars);

  // Resuming a generation (after a crash/restart, or a manual retry) must
  // never re-generate — and re-bill — a source whose chapters were already
  // successfully produced and persisted in a previous attempt. Only sources
  // without a "completed" checkpoint go through work-item splitting/AI
  // calls below; already-completed sources contribute their saved chapters
  // directly, further down.
  const alreadyDone = sources.filter((s) => existingCheckpoints.get(s.order)?.status === "completed");
  const toProcess = sources.filter((s) => existingCheckpoints.get(s.order)?.status !== "completed");
  if (alreadyDone.length) {
    console.log(`[chunked-generation] Resuming: ${alreadyDone.length}/${sources.length} source(s) already completed in a previous attempt, skipping regeneration.`);
    // Reported as done immediately so progress% (computed from the total
    // source count) reflects previously-completed work right away, instead
    // of only once this round's newly-processed sources finish.
    for (const source of alreadyDone) onSourceDone?.(source, true, undefined);
  }

  // Structure-aware chunk boundaries (STUDY_NOTES_REDESIGN_SPEC.md §4):
  // when layout detection (layoutExtraction.js) found the source document's
  // REAL heading/section boundaries, use them instead of blind character-
  // count splitting — a chunk boundary chosen this way can never land
  // mid-topic, and the model is told (see SUMMARY_CHUNK_SYSTEM_PROMPT) to
  // preserve these titles/order rather than re-inventing its own. Only
  // applies to a genuinely single-file upload with successful layout
  // detection — multi-file structure merging is explicitly out of scope
  // (see buildStructuredLecture.js), and the heuristic single-block
  // fallback has no real section signal to use here anyway.
  const useStructuredSplit = sources.length === 1 && structuredLecture?.detectionMethod === "layout";
  const structuredSections = useStructuredSplit ? flattenStructuredSections(structuredLecture) : [];
  if (structuredSections.length) {
    console.log(`[chunked-generation] Using ${structuredSections.length} detected document section(s) for chunk boundaries instead of blind character-count splitting.`);
  }

  // Flatten into (source, sub-chunk) work items — most sources are small
  // enough to produce exactly one item; only a genuinely large single
  // source (a dense 100-slide deck, a long PDF) gets split into several.
  //
  // Sized by a single TOKEN budget covering both text and images together —
  // not a flat character count blind to image cost. A source with light
  // text but several embedded diagrams has a real request cost dominated by
  // the images (each ≈258+ tokens), which a char-only budget would
  // completely miss and pack them all into one oversized call anyway.
  const workItems = toProcess.flatMap((source) => {
    const sourceImages = images.filter((img) => img.sourceIndex === source.order);
    const textTokens = Math.ceil(source.extracted_text.length / CHARS_PER_TOKEN);
    const imageTokens = sourceImages.length * IMAGE_TOKEN_ESTIMATE;
    const totalTokens = textTokens + imageTokens;
    const minPieces = Math.max(1, Math.ceil(totalTokens / CHUNK_MAX_INPUT_TOKENS));
    const effectiveMaxChars = minPieces > 1 ? Math.min(CHUNK_MAX_CHARS, Math.ceil(source.extracted_text.length / minPieces) || CHUNK_MAX_CHARS) : CHUNK_MAX_CHARS;
    // addOverlapContext gives each piece after the first a small trailing-
    // context excerpt from the previous piece of the SAME source (never
    // across different sources) — skipped for the structure-aware path
    // since each piece there is already a clean set of whole detected
    // sections, not an arbitrary character cut that needs repair context.
    // assignImageToChunk keeps a source's images in the same relative
    // document region as its text instead of scattering them round-robin
    // (see chunking.js for both).
    const pieces = structuredSections.length
      ? groupSectionsIntoChunks(structuredSections, effectiveMaxChars).map((g) => g.text)
      : addOverlapContext(splitTextIntoChunks(source.extracted_text, effectiveMaxChars));
    return pieces.map((text, chunkIndex) => ({
      source,
      text,
      chunkIndex,
      chunkCount: pieces.length,
      images: sourceImages.filter((_, i) => assignImageToChunk(i, sourceImages.length, pieces.length) === chunkIndex),
    }));
  });
  console.log(
    `[chunked-generation] ${sources.length} source(s) split into ${workItems.length} work item(s): ${workItems
      .map((w) => `${w.source.filename}[${w.chunkIndex + 1}/${w.chunkCount}]${w.images.length ? ` +${w.images.length}img` : ""}`)
      .join(", ")}`
  );

  // Shared across every work item in this generation — the moment one hits
  // a genuine quota exhaustion, every other item (already in flight or
  // still queued) stops immediately instead of each independently burning
  // its own attempts against an account already known to be out of quota.
  const abortState = { stopped: false, reason: null };

  const results = await runWithConcurrency(workItems, CHUNK_CONCURRENCY, async (item) => {
    const label = item.chunkCount > 1 ? `"${item.source.filename}" (part ${item.chunkIndex + 1}/${item.chunkCount})` : `"${item.source.filename}"`;
    try {
      // generateChunkChapters itself checks abortState.stopped first thing
      // and throws immediately if another chunk already hit a genuine quota
      // exhaustion — no separate "already aborted" fast path needed here.
      const r = await generateChunkChapters(item.source, item.text, label, { ...ctx, video_title, subject }, item.images, abortState);
      return { ok: true, source: item.source, ...r };
    } catch (err) {
      // category/status/model are for internal diagnostics only (server
      // logs + ErrorLog via markFailed, see routes/packages.js) — never
      // shown to the end user verbatim. See errorClassification.js.
      const category = classifyError(err);
      console.warn(
        `[chunked-generation] Giving up on ${label} — every recovery attempt failed (category=${category}, status=${err.status ?? "n/a"}, model=${err.model ?? "n/a"}): ${err.message}`
      );
      return {
        ok: false,
        source: item.source,
        error: err.message,
        chunkLabel: label,
        status: err.status,
        model: err.model,
        category,
        aborted: Boolean(err.quotaExhausted || err.globalBudgetExceeded || err.aborted),
      };
    }
  });

  // Report per-source (not per-sub-chunk) once all of a source's pieces
  // have settled, matching the extraction-stage policy (routes/packages.js)
  // of skipping one bad unit rather than failing everything — here that
  // policy applies at sub-chunk granularity: a source that partially
  // succeeded (some pieces failed, others didn't) still contributes
  // whatever chapters its successful pieces produced. Each source's outcome
  // is ALSO persisted as a checkpoint immediately (not held until the final
  // package save below) — completed sources become resumable/skippable on
  // a future retry; sources that failed every attempt this round become
  // "pending" (still eligible for the automatic recovery sweep) or
  // "failed" (terminal — MAX_CHECKPOINT_ATTEMPTS exhausted) rather than
  // silently dropped with no way to recover just that one piece later.
  //
  // Deliberately runs BEFORE the abortState.stopped check below: a quota
  // exhaustion partway through must not discard sources that already
  // succeeded before it hit — those are real, billed AI calls, and losing
  // their checkpoint would force redoing (and re-billing) them once quota
  // resets. A source whose every item was pre-emptively skipped BECAUSE of
  // the abort (never got a fair attempt at all) doesn't burn a checkpoint
  // attempt — it's left exactly as it was, so the next try starts fresh.
  const bySource = new Map();
  for (const r of results) {
    if (!bySource.has(r.source.order)) bySource.set(r.source.order, { source: r.source, items: [] });
    bySource.get(r.source.order).items.push(r);
  }
  const newlySucceeded = [];
  for (const { source, items } of bySource.values()) {
    const anyOk = items.some((r) => r.ok);
    const failedCount = items.filter((r) => !r.ok).length;
    const detail = failedCount > 0 && items.length > 1 ? `${failedCount}/${items.length} part(s) failed` : items[0]?.error;
    onSourceDone?.(source, anyOk, detail);

    const priorAttempts = existingCheckpoints.get(source.order)?.attempts ?? 0;
    const allSkippedByAbort = !anyOk && items.every((r) => r.aborted);
    if (anyOk) {
      const chapters = items.filter((r) => r.ok).flatMap((r) => r.chapters);
      const corrections = items.filter((r) => r.ok).flatMap((r) => r.corrections);
      newlySucceeded.push({ source, chapters, corrections });
      if (ctx.packageId) {
        await saveCheckpoint(ctx.packageId, { sourceOrder: source.order, status: "completed", chapters, corrections, attempts: priorAttempts + 1 }).catch((err) =>
          console.error(`[chunked-generation] Failed to persist checkpoint for source ${source.order}:`, err)
        );
      }
    } else if (ctx.packageId && !allSkippedByAbort) {
      const attempts = priorAttempts + 1;
      const status = attempts >= MAX_CHECKPOINT_ATTEMPTS ? "failed" : "pending";
      await saveCheckpoint(ctx.packageId, { sourceOrder: source.order, status, attempts, lastError: detail || "Unknown error" }).catch((err) =>
        console.error(`[chunked-generation] Failed to persist checkpoint for source ${source.order}:`, err)
      );
    }
  }

  // A quota exhaustion overrides everything else below — per the product
  // requirement, stop immediately rather than burning further attempts
  // against an account that's already known to be out of capacity.
  // Whatever succeeded before the exhaustion hit is already checkpointed
  // above, so the next attempt (once quota resets) resumes instead of
  // redoing that work. waitingForAi:true is what tells the route layer
  // (routes/packages.js's runFilesGeneration/runFilesRetry) to set
  // status:"waiting_for_ai" — a recoverable, auto-resuming pause — instead
  // of status:"failed"; see services/recoverySweep.js for the resume side.
  if (abortState.stopped) {
    throw Object.assign(new Error(abortState.reason || "AI quota temporarily exhausted. Please try again later."), {
      userFacing: true,
      waitingForAi: true,
      failureCategory: abortState.failureCategory || "quota_exhausted",
      retryAfterMs: abortState.retryAfterMs,
      model: abortState.model,
    });
  }

  // "Succeeded" now spans two origins: sources this round actually
  // generated, plus sources already completed in a previous attempt and
  // skipped above — both are equally valid, real content.
  const succeeded = [...alreadyDone.map((source) => ({ source, ...existingCheckpoints.get(source.order) })), ...newlySucceeded];
  if (succeeded.length === 0) {
    // internalDiagnostics is deliberately NOT part of the thrown Error's
    // .message (that stays the short, friendly, userFacing string below) —
    // routes/packages.js's markFailed reads it separately and passes it to
    // logError's ErrorLog context, so an admin/developer can see exactly
    // which chunk, provider, model, status, and error category failed
    // instead of only the vague message a normal user sees. Never includes
    // secrets — just the same status/category/model tags already used for
    // retry/fallback decisions above.
    const internalDiagnostics = results
      .filter((r) => !r.ok)
      .map((r) => ({ chunk: r.chunkLabel, sourceOrder: r.source.order, filename: r.source.filename, status: r.status ?? null, model: r.model ?? null, category: r.category, message: r.error }));
    throw Object.assign(
      new Error("Could not generate content for any of the uploaded sources after multiple retries. Please try again."),
      { userFacing: true, internalDiagnostics }
    );
  }
  if (succeeded.length < sources.length) {
    console.warn(`[chunked-generation] Proceeding with ${succeeded.length}/${sources.length} source(s); the rest are pending automatic recovery.`);
  }

  const allChapters = succeeded.flatMap((r) => r.chapters);
  const allCorrections = succeeded.flatMap((r) => r.corrections);
  const distilledSummary = buildDistilledSummaryText(allChapters);

  // A synthesis failure here (most commonly AI quota exhaustion — see the
  // production incident this comment documents) used to be treated as fatal
  // to the WHOLE package: every chapter generated above (real, already-
  // billed AI calls, already checkpointed to survive a crash) was thrown
  // away and the package marked "failed". But synthesis only ever
  // contributes study_notes/core_concepts/study_scaffolding/etc. — never
  // `summary` (the chapters), which comes entirely from the per-source work
  // above and is already guaranteed non-empty here (an all-sources-failed
  // generation would have thrown earlier, before synthesis ever ran). So a
  // failed synthesis call is treated exactly like packageValidator.js
  // already treats any other non-critical missing/malformed section: default
  // it to a safe empty value and let the package complete — `synthesis`
  // simply stays `{}` and validateSections below fills in the defaults.
  // teachingSynthesisStatus records this so services/recoverySweep.js can
  // retry just the synthesis call later, and the frontend can show it
  // honestly instead of silently rendering an empty Study Notes/Core
  // Concepts tab as if the source material just had nothing to say.
  let synthesis = {};
  let synthesisFailure = null;
  try {
    synthesis = await generateTeachingSynthesis({ video_title, subject, difficulty, distilledSummary, counts }, ctx);
  } catch (err) {
    console.error(
      `[chunked-generation] Teaching synthesis failed after generating ${allChapters.length} summary chapter(s) across ${succeeded.length}/${results.length} work item(s) — continuing with chapters only; study_notes/core_concepts will be recovered separately: ${err.message}`
    );
    logAiFailure(err, { ...ctx, kind: "generate_synthesis", label: "study package synthesis (teaching)" });
    synthesisFailure = { message: err.message, quotaExhausted: Boolean(err.quotaExhausted || err.globalBudgetExceeded) };
  }

  const rawPkg = { ...synthesis, summary: allChapters, transcription_corrections: allCorrections };
  if (!rawPkg.metadata) rawPkg.metadata = {};
  if (!isNonEmptyString(rawPkg.metadata.video_title)) rawPkg.metadata.video_title = video_title || "Untitled Lecture";

  // scope: "teaching" — quiz/flashcards/practice_tasks/etc. are
  // deliberately absent here (Section 7, see fullGeneration.js's header
  // comment); generateAssessmentForPackage fills them in later, on demand,
  // working from `pkg.summary` regardless of which path produced it.
  const { pkg, sections, warnings } = validateSections(rawPkg, counts, images, { scope: "teaching" });
  logValidationWarnings(warnings, ctx);
  const isMultiSource = sources.length > 1;

  if (synthesisFailure) {
    pkg.teachingSynthesisStatus = "degraded";
    pkg.teachingSynthesisError = synthesisFailure.message;
    // Every synthesis-owned field (study_notes, core_concepts, ...) would
    // hit the exact same exhausted quota if recovery tried to regenerate
    // them individually right now — skip straight to their safe defaults
    // (already applied by validateSections above) instead of burning more
    // attempts against a provider already known to be out of capacity this
    // round. The background recovery sweep retries the whole synthesis call
    // together later, once quota has had time to reset.
    if (synthesisFailure.quotaExhausted) {
      const stillFailed = Object.entries(sections).filter(([, s]) => !s.ok).map(([name]) => name);
      if (stillFailed.length) {
        console.warn(`[chunked-generation] Skipping recovery for ${stillFailed.join(", ")} — synthesis already failed on quota exhaustion this round; left at safe defaults.`);
      }
      return pkg;
    }
  } else {
    pkg.teachingSynthesisStatus = "completed";
    // Explicit `null` (not `undefined`/omitted) — this object is spread
    // wholesale into a Mongoose updateOne() at every call site, and an
    // `undefined`-valued key is silently dropped by that serialization
    // rather than clearing the field, which would leave a stale error
    // message from a previous failed attempt visible after a successful
    // retry. `null` is valid BSON and actually overwrites it.
    pkg.teachingSynthesisError = null;
  }

  // The distilled summary (already built above for the synthesis call
  // itself) is what recovery should re-derive study_notes/core_concepts
  // from too — it's the same compact, already-extracted material synthesis
  // itself works from, not the full raw transcript regenerateSectionCore's
  // JSDoc default assumes. `summary` (the chapters) never needs recovery
  // here (see above), so nothing that reads real per-source detail off the
  // full transcript is ever actually regenerated through this path — using
  // the cheap distilled text instead of re-sending the whole document is a
  // straightforward, bounded-cost win, not a quality tradeoff.
  return await recoverInvalidSections({ pkg, sections, counts, video_title, subject, transcript: distilledSummary, isMultiSource }, ctx);
}
